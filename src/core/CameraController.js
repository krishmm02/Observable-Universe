import * as THREE from 'three';
import { KM_PER_AU } from './constants.js';

// inside this distance from the Sun the wheel is gentle and only targets solar-system bodies
const SOLAR_KM = 300 * KM_PER_AU;

/**
 * Flight camera with two modes:
 *   fly   — free flight. Drag = look, W/A/S/D/R/F = move, Q/E = roll, wheel = speed.
 *   orbit — circle a target body. Drag = orbit, wheel / W/S = zoom (logarithmic).
 * Position is kept in double precision (JS numbers) in km, heliocentric galactic frame.
 * "Auto speed" scales velocity with the distance to the nearest object, so the same key press
 * crosses a room-sized gap near a moon and a light-year gap in interstellar space.
 */
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _m = new THREE.Matrix4();
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);

export class CameraController {
  constructor(camera, dom) {
    this.camera = camera;          // only its quaternion is used
    this.dom = dom;
    this.pos = new THREE.Vector3(); // km (double precision)
    this.vel = new THREE.Vector3();
    this.mode = 'fly';
    this.target = null;            // { name, radiusKm, getPositionKm(outVec3) }
    this.orbitDistance = 1;
    this.autoSpeed = true;
    this.autoFactor = 0.6;         // fraction of the distance to the nearest object covered per second
    this.manualSpeed = 1000;       // km/s
    this.speed = 0;                // current commanded speed (km/s), for the HUD
    this.nearest = { distKm: Infinity, name: '' };
    this.nearestProvider = null;   // (posKm) => { distKm (to surface), name }
    this.keys = new Set();
    this.lookSensitivity = 0.0035;
    this.flight = null;
    this.onTargetChange = null;
    this._drag = null;
    this._angVel = new THREE.Vector3();
    this.zoomTarget = null;      // orbit distance being eased toward (log space)
    this.dollyVel = 0;           // fly-mode wheel impulse (fraction of nearest distance per second)
    this.pickAt = null;          // (clientX, clientY, inSolarSystem) => body/star under the cursor, or null (set by Navigator)
    this.approach = null;        // wheel travel toward a hovered body: { target, log } (log = remaining ln(gap factor))
    this.stick = { x: 0, y: 0, z: 0, active: false };   // on-screen joystick, -1..1 (y > 0 = pushed up); z = ▲/▼ buttons
    this._bind();
  }

  _bind() {
    const d = this.dom;
    d.addEventListener('contextmenu', (e) => e.preventDefault());
    d.addEventListener('pointerdown', (e) => {
      d.setPointerCapture(e.pointerId);
      this._drag = { x: e.clientX, y: e.clientY, button: e.button, moved: 0 };
    });
    d.addEventListener('pointermove', (e) => {
      if (!this._drag) return;
      const dx = e.clientX - this._drag.x, dy = e.clientY - this._drag.y;
      this._drag.x = e.clientX; this._drag.y = e.clientY;
      this._drag.moved += Math.abs(dx) + Math.abs(dy);
      const s = this.lookSensitivity * (this.camera.fov / 60);
      if (this._drag.button === 2) this._angVel.z += dx * s; // right-drag = roll
      else { this._angVel.x += -dy * s; this._angVel.y += -dx * s; }
    });
    const end = (e) => {
      if (this._drag && this._drag.moved < 4 && e.type === 'pointerup') this.onClick?.(e);
      this._drag = null;
    };
    d.addEventListener('pointerup', end);
    d.addEventListener('pointercancel', end);
    // listen on the page: name labels sit on top of the canvas and must not swallow the wheel
    window.addEventListener('wheel', (e) => {
      const labelEl = e.target instanceof Element ? e.target.closest('#labels .label') : null;
      if (e.target !== d && !labelEl) return;     // other UI (settings, search results) scrolls normally
      e.preventDefault();
      // just arrived at a planet's viewing distance: swallow the rest of this scroll gesture
      const now = performance.now();
      if (now < (this._wheelHoldUntil ?? 0)) { if (e.deltaY < 0) { this._wheelHoldUntil = now + 700; return; } this._wheelHoldUntil = 0; }
      // normalise mouse wheels and trackpads; one notch ≈ 100 px
      const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      // one event is at most 2 notches, and at most 3 notches (9 with Shift) can be queued, so a fast
      // flick of the wheel cannot fling the camera past what it was aimed at
      const steps = THREE.MathUtils.clamp(px / 100, -2, 2) * (e.shiftKey ? 3 : 1);
      const maxQ = e.shiftKey ? 9 : 3;
      // scrolling in over another planet / moon / star: travel toward it
      if (steps < 0 && (this.mode === 'orbit' || this.mode === 'fly')) {
        const inSolar = this.inSolarSystem();
        let t = this.pickAt?.(e.clientX, e.clientY, inSolar);
        // scrolling over a name label: fly to that body (stars only when outside the solar system)
        const lt = labelEl?._target;
        const lOk = lt && lt.getPositionKm && (lt.radiusKm ?? 0) > 0 && !(inSolar && labelEl._kind === 'star');
        if (lOk) t = lt;
        // cursor held still (same gesture): things drifting under it don't change the target
        const lw = this._lastWheelXY;
        const still = lw && Math.hypot(e.clientX - lw[0], e.clientY - lw[1]) < 8;
        this._lastWheelXY = [e.clientX, e.clientY];
        // keep heading for the body we were already flying to while it is still near the cursor:
        // its moons spreading out under the cursor must not steal the target. Switch only when the
        // cursor is right on another body.
        const prev = this.approach?.target ?? (performance.now() - (this._lastApproachEnd ?? -1e9) < 2500 ? this._lastApproachTarget : null);
        if (prev && t !== prev && this.hoverTest?.(prev, e.clientX, e.clientY, inSolar ? 6 : 2.5)
            && (still || (!lOk && !(t && this.hoverTest?.(t, e.clientX, e.clientY, 0.5))))) t = prev;
        const current = this.mode === 'orbit' ? this.target : null;
        if (t && t !== current) {
          if (this.mode === 'orbit') this.setFly();
          const same = this.approach?.target === t;
          const R = Math.max(t.radiusKm ?? 0, 1e-6);
          const gap = Math.max(this.pos.distanceTo(t.getPositionKm(_v3)) - R, 1e-6);
          const lnF = Math.log(this._notch(gap / R));
          const log = (same ? this.approach.log : 0) + steps * lnF;
          // first stop: a viewing distance where the body fills about half the screen; once there,
          // further scrolling goes down toward the surface
          const viewGap = R * 2;
          const arrived = this._arrivedAt === t && gap < viewGap * 1.5;   // already stopped there once
          const stopGap = !arrived && gap > viewGap * 1.001 ? viewGap : Math.max(R * 0.12, 1e-3);
          this.approach = { target: t, log: Math.max(log, -maxQ * lnF), stopGap };
          this.dollyVel = 0;
          return;
        }
      }
      this.approach = null;
      if (this.mode === 'orbit') this._wheelZoom(steps, maxQ);
      else if (this.mode === 'fly') this.dollyVel = THREE.MathUtils.clamp(this.dollyVel - steps * 1.0, -maxQ * 1.0, maxQ * 1.0);
    }, { passive: false });
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  /**
   * Zoom factor of one wheel notch, by how far we are from the body (in its radii): gentle close up
   * (x1.15), brisk far away (x1.6), so crossing light-years is quick but a planet is not overshot.
   */
  /** Within ~300 AU of the Sun (heliocentric position). */
  inSolarSystem() { return this.pos.length() < SOLAR_KM; }

  /** Per-notch zoom factor here: never more than x1.25 inside the solar system. */
  _notch(distOverR) {
    const f = CameraController.notchFactor(distOverR);
    return this.inSolarSystem() ? Math.min(f, 1.25) : f;
  }

  static notchFactor(distOverR) {
    const x = THREE.MathUtils.clamp((Math.log10(Math.max(distOverR, 1)) - 1) / 3, 0, 1);   // 10 R .. 10^4 R
    return 1.15 + 0.45 * x * x * (3 - 2 * x);
  }

  /** Orbit zoom from the wheel: like zoom(), but never more than maxQ notches ahead of where we are. */
  _wheelZoom(steps, maxQ) {
    const cur = this.orbitDistance;
    const f = this._notch(cur / Math.max(this.target?.radiusKm ?? 1, 1e-6));
    const next = (this.zoomTarget ?? cur) * Math.pow(f, steps);
    this.zoomTarget = null;
    this.zoom(THREE.MathUtils.clamp(next, cur * Math.pow(f, -maxQ), cur * Math.pow(f, maxQ)) / cur);
  }

  /**
   * True while the user is actively moving the view (for dynamic resolution). Automatic flights
   * (search, presets) are not counted: they don't need quick response, so they stay sharp instead
   * of dropping resolution for the whole trip and snapping back on arrival.
   */
  isMoving() {
    const k = this.keys;
    if (this.mode === 'flight') return false;
    return !!this.approach || this.zoomTarget != null || this._drag != null
      || Math.abs(this.dollyVel) > 0.02 || this.vel.length() > 0.03 * Math.max(this.commandedSpeed ?? 0, 1e-9)
      || this._angVel.lengthSq() > 1e-8 || (this.stick.active && (this.stick.x || this.stick.y)) || !!this.stick.z
      || ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyR', 'KeyF', 'KeyQ', 'KeyE', 'Space', 'KeyC'].some((c) => k.has(c));
  }

  zoom(factor) {
    const min = this.target ? this.target.radiusKm * 1.02 + 0.001 : 1e-3;
    this.zoomTarget = Math.min(Math.max((this.zoomTarget ?? this.orbitDistance) * factor, min), 1e24);
  }

  /** Ease the orbit distance to an absolute value (scale presets). */
  zoomTo(distanceKm) {
    const min = this.target ? this.target.radiusKm * 1.02 : 1e-3;
    this.zoomTarget = Math.max(distanceKm, min);
  }

  /** Speed multiplier for keyboard flight (+ / - keys). */
  changeSpeed(f) {
    if (this.autoSpeed) this.autoFactor = THREE.MathUtils.clamp(this.autoFactor * f, 0.01, 50);
    else this.manualSpeed = THREE.MathUtils.clamp(this.manualSpeed * f, 1e-3, 1e24);
  }

  setFly() {
    this.mode = 'fly';
    this.vel.set(0, 0, 0);
  }

  /**
   * Wheel travel toward a hovered body: close a fraction of the gap to its surface, moving straight
   * at its centre with the view direction unchanged, so it stays under the cursor while it grows.
   */
  _updateApproach(dt) {
    const a = this.approach;
    const tp = a.target.getPositionKm(_v3);
    const toT = _v4.subVectors(tp, this.pos);
    const dist = toT.length();
    const R = a.target.radiusKm ?? 0;
    const gap = dist - R;
    const minGap = a.stopGap ?? Math.max(R * 0.12, 1e-3);   // viewing distance, or just above the surface
    const stepLog = a.log * (1 - Math.exp(-dt * 4));
    a.log -= stepLog;
    const newGap = Math.max(gap * Math.exp(stepLog), Math.min(minGap, gap));
    this.pos.addScaledVector(toT.divideScalar(dist), gap - newGap);
    this._approachSpeed = (gap - newGap) / Math.max(dt, 1e-6);
    if (newGap <= minGap && a.stopGap > R * 0.13) {
      // arrived at the viewing distance: hold here until the wheel has been still for a moment,
      // so a long scroll does not carry on past the planet
      this._wheelHoldUntil = performance.now() + 700;
      this._arrivedAt = a.target;
      this._lastApproachTarget = a.target; this._lastApproachEnd = performance.now();
      this.approach = null;
    } else if (Math.abs(a.log) < 1e-3 || newGap <= minGap) {
      this._lastApproachTarget = a.target; this._lastApproachEnd = performance.now();
      this.approach = null;
    }
  }

  /** Orbit around a target, keeping the current viewing direction. */
  setOrbit(target) {
    this.approach = null;
    this.target = target;
    this.mode = 'orbit';
    const tp = target.getPositionKm(_v);
    this.orbitDistance = Math.max(this.pos.distanceTo(tp), target.radiusKm * 1.05);
    this.zoomTarget = null;
    this.lookAt(tp, target.pole);
    this.onTargetChange?.(target);
  }

  lookAt(pointKm, upVec = Z) {
    _v2.subVectors(pointKm, this.pos).normalize();
    if (_v2.lengthSq() === 0) return;
    const up = Math.abs(_v2.dot(upVec)) > 0.999 ? (Math.abs(_v2.dot(Z)) > 0.999 ? Y : Z) : upVec;
    _m.lookAt(new THREE.Vector3(), _v2.clone(), up);
    this.camera.quaternion.setFromRotationMatrix(_m);
  }

  /** Smooth logarithmic flight to a target, ending in orbit at `finalDistanceKm`. */
  flyTo(target, finalDistanceKm, duration = 6, finalDir = null) {
    const tp = target.getPositionKm(new THREE.Vector3());
    const offset = new THREE.Vector3().subVectors(this.pos, tp);
    const d0 = Math.max(offset.length(), 1e-6);
    const dir0 = offset.clone().normalize();
    this.approach = null;
    this.flight = {
      target, t: 0, duration, d0, d1: finalDistanceKm,
      dir: dir0, dir0: dir0.clone(), dir1: finalDir ? finalDir.clone().normalize() : null,
      q0: this.camera.quaternion.clone(),
    };
    this.target = target;
    this.mode = 'flight';
    this.onTargetChange?.(target);
  }

  _updateFlight(dt) {
    const f = this.flight;
    f.t = Math.min(f.t + dt / f.duration, 1);
    const ease = f.t < 0.5 ? 4 * f.t ** 3 : 1 - Math.pow(-2 * f.t + 2, 3) / 2;
    const d = Math.exp(Math.log(f.d0) + (Math.log(f.d1) - Math.log(f.d0)) * ease);
    const tp = f.target.getPositionKm(_v);
    if (f.dir1) {   // swing round to the requested viewing direction while travelling
      const a = ease;
      f.dir.copy(f.dir0).multiplyScalar(1 - a).addScaledVector(f.dir1, a).normalize();
    }
    this.pos.copy(tp).addScaledVector(f.dir, d);
    // Turn to face the target during the first part of the flight
    _v2.subVectors(tp, this.pos).normalize();
    const pole = f.target.pole ?? Z;
    const up = Math.abs(_v2.dot(pole)) > 0.999 ? (Math.abs(_v2.dot(Z)) > 0.999 ? Y : Z) : pole;
    _m.lookAt(new THREE.Vector3(), _v2.clone(), up);
    _q.setFromRotationMatrix(_m);
    const turn = Math.min(f.t / 0.25, 1);
    this.camera.quaternion.slerpQuaternions(f.q0, _q, turn * turn * (3 - 2 * turn));
    this.speed = Math.abs(d - (f._lastD ?? d)) / Math.max(dt, 1e-6);
    f._lastD = d;
    if (f.t >= 1) {
      this.flight = null;
      this.mode = 'orbit';
      this.orbitDistance = d;
      this.zoomTarget = null;
    }
  }

  update(dt) {
    // Nearest object (for auto speed & HUD)
    if (this.nearestProvider) this.nearest = this.nearestProvider(this.pos);

    // Rotation from mouse with light inertia
    const av = this._angVel;
    const k = this.keys;
    if (k.has('KeyQ')) av.z += 1.6 * dt;
    if (k.has('KeyE')) av.z -= 1.6 * dt;

    const st = this.stick;
    const sx = st.active ? st.x * Math.abs(st.x) : 0, sy = st.active ? st.y * Math.abs(st.y) : 0;
    const sz = st.z || 0;
    if (this.mode !== 'flight' && ((st.active && (sx || sy)) || sz)) this.approach = null;

    if (this.mode === 'flight') {
      this._updateFlight(dt);
      av.set(0, 0, 0);
      return;
    }

    const cq = this.camera.quaternion;
    if (this.mode === 'orbit' && this.target) {
      const tp = this.target.getPositionKm(_v);
      // orbit: rotate camera orientation; position follows on a sphere around the target
      _q.setFromAxisAngle(Y, av.y); cq.multiply(_q);
      _q.setFromAxisAngle(X, av.x); cq.multiply(_q);
      _q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), av.z); cq.multiply(_q);
      if (sx) { _q.setFromAxisAngle(Y, -sx * 1.2 * dt); cq.multiply(_q); }
      if (sz) { _q.setFromAxisAngle(X, -sz * 0.6 * dt); cq.multiply(_q); }   // circle over / under (~35°/s)
      cq.normalize();
      if (sy) this.zoom(Math.exp(-sy * 1.8 * dt));
      // W/S zoom continuously in orbit mode
      if (k.has('KeyW')) this.zoom(Math.exp(-1.5 * dt));
      if (k.has('KeyS')) this.zoom(Math.exp(1.5 * dt));
      if (this.zoomTarget) {
        const a = 1 - Math.exp(-dt * 4);
        this.orbitDistance = Math.exp(Math.log(this.orbitDistance) + (Math.log(this.zoomTarget) - Math.log(this.orbitDistance)) * a);
        if (Math.abs(Math.log(this.orbitDistance / this.zoomTarget)) < 1e-4) { this.orbitDistance = this.zoomTarget; this.zoomTarget = null; }
      }
      const back = _v2.set(0, 0, 1).applyQuaternion(cq);
      this.pos.copy(tp).addScaledVector(back, this.orbitDistance);
      this.speed = 0;
      // Moving keys (A/D/R/F) leave orbit and switch to free flight
      if (['KeyA', 'KeyD', 'KeyR', 'KeyF'].some((c) => k.has(c))) this.setFly();
    } else {
      _q.setFromAxisAngle(Y, av.y); cq.multiply(_q);
      _q.setFromAxisAngle(X, av.x); cq.multiply(_q);
      _q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), av.z); cq.multiply(_q);
      if (sx) { _q.setFromAxisAngle(Y, -sx * 1.1 * dt); cq.multiply(_q); }
      cq.normalize();

      let speed = this.autoSpeed
        ? Math.max(this.nearest.distKm, 1e-3) * this.autoFactor
        : this.manualSpeed;
      if (k.has('ShiftLeft') || k.has('ShiftRight')) speed *= 10;
      if (k.has('ControlLeft') || k.has('ControlRight')) speed *= 0.1;
      const dir = _v2.set(0, 0, 0);
      if (k.has('KeyW')) dir.z -= 1;
      if (k.has('KeyS')) dir.z += 1;
      if (k.has('KeyA')) dir.x -= 1;
      if (k.has('KeyD')) dir.x += 1;
      if (k.has('KeyR') || k.has('Space')) dir.y += 1;
      if (k.has('KeyF') || k.has('KeyC')) dir.y -= 1;
      if (sy) dir.z -= sy;
      if (sz) dir.y += sz;
      if (dir.lengthSq() > 0) {
        if (!sy) this.approach = null;
        if (dir.lengthSq() > 1) dir.normalize();
        dir.applyQuaternion(cq).multiplyScalar(speed);
      }
      if (this.approach) this._updateApproach(dt);
      // wheel dolly: move along the view direction by a fraction of the distance to the nearest object
      if (Math.abs(this.dollyVel) > 1e-4) {
        const near = Math.max(this.nearest.distKm, 1e-3);
        const stepKm = this.dollyVel * near * dt * 1.6;
        this.pos.addScaledVector(_v.set(0, 0, -1).applyQuaternion(cq), Math.min(stepKm, near * 0.25));
        this.dollyVel *= Math.exp(-dt * 6);
      }
      // Exponential smoothing; never approach a surface faster than the remaining gap allows
      this.vel.lerp(dir, 1 - Math.exp(-dt * 6));
      const maxStep = this.autoSpeed ? Math.max(this.nearest.distKm * 0.5, 1e-4) : Infinity;
      const step = this.vel.length() * dt;
      this.pos.addScaledVector(this.vel, step > maxStep ? maxStep / step * dt : dt);
      this.speed = this.approach ? Math.max(this.vel.length(), this._approachSpeed ?? 0) : this.vel.length();
      this.commandedSpeed = speed;
    }
    av.multiplyScalar(Math.exp(-dt * 14));
  }
}
