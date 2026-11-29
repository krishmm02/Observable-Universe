import * as THREE from 'three';
import { blackbodyRGB } from '../render/blackbody.js';
import { Buf, makeRng, createLightPoints, createDustPoints } from '../galaxy/MilkyWay.js';
import { buildPhotoGalaxy } from './PhotoGalaxy.js';

/**
 * 3-D particle models of the largest nearby galaxies (Andromeda, Triangulum, the Magellanic
 * Clouds, M81, M101, NGC 253 …), generated from their catalogue data:
 *   morphology  Hubble type (OpenNGC)  -> bulge fraction, bar, arm count & pitch, or elliptical / irregular
 *   size        major axis × distance  -> disc scale length (visible radius ≈ 3.5 scale lengths)
 *   orientation inclination = acos(minor/major), position angle on the sky
 *   brightness  V magnitude × distance² -> total luminosity (M31 comes out at ~2×10^10 L☉)
 * Structure is a plausible model (we only see these galaxies from one side), not a map.
 */
const F_1LSUN_1PC = Math.pow(10, -0.4 * 4.83) * 100;   // mag-0 irradiance of 1 L☉ at 1 pc
const FORCE = ['ESO056-115', 'NGC0292'];                  // LMC, SMC

function morphology(o) {
  if (o.id === 'ESO056-115') return { kind: 'magellanic', bulge: 0.08, bar: 0.35, arms: 1, pitch: 25 };
  if (o.id === 'NGC0292') return { kind: 'irregular', bulge: 0.0, bar: 0.25 };
  const h = o.hubble || 'Sb';
  if (/^E/.test(h)) return { kind: 'elliptical' };
  if (/^S0|^SA0|^SB0|^SAB0/.test(h)) return { kind: 'lenticular', bulge: 0.45 };
  if (/^I/.test(h)) return { kind: 'irregular', bulge: 0.0, bar: 0.0 };
  const barred = /^SB|^SAB/.test(h);
  const stage = (h.match(/^S[AB]{0,2}([abcdm])/) || [])[1] || 'b';
  const table = { a: [0.4, 9], b: [0.25, 14], c: [0.12, 21], d: [0.06, 26], m: [0.03, 28] };
  const [bulge, pitch] = table[stage];
  const flocc = stage === 'c' ? 0.6 : stage === 'd' || stage === 'm' ? 1 : 0;
  return { kind: 'spiral', bulge, pitch, arms: flocc > 0.8 ? 5 : flocc > 0 ? 3 : 2, flocc, bar: barred ? 0.45 : 0 };
}

export class GalaxyModels {
  constructor(ctx, dsos, excludeIds = new Set(), photoIds = []) {
    this.ctx = ctx;
    this.group = new THREE.Group();
    this.models = [];
    this.proj = { value: 1 };
    const gals = dsos.filter((o) => o.type === 'G' && o.majArcmin && o.distSrc !== 'estimated' && !excludeIds.has(o.id) && o.dist < 4e7);
    gals.sort((a, b) => b.majArcmin - a.majArcmin);
    const pick = gals.slice(0, 22);
    for (const id of [...FORCE, ...photoIds]) {
      const o = dsos.find((x) => x.id === id);
      if (o && !pick.includes(o)) pick.push(o);
    }
    pick.forEach((o, i) => this._build(o, i));
    this.ids = new Set(pick.map((o) => o.id));
  }

  _build(o, seed) {
    const rnd = makeRng(1000 + seed * 7919);
    const gauss = () => { let u = 0; while (u === 0) u = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); };
    const rgb = (T) => blackbodyRGB(T, [0, 0, 0]);
    const m = morphology(o);
    const Rvis = o.sizePc / 2;                  // visible radius (pc)
    const Rd = Rvis / 3.5;                      // disc scale length
    const mag = o.vmag ?? o.bmag ?? 10;
    const Ltot = Math.pow(10, -0.4 * mag) * o.dist * o.dist / F_1LSUN_1PC;
    const N = 16000;
    const light = new Buf(N + 2000), dust = new Buf(4000, true);
    // orientation: disc tilted about its major axis on the sky
    const d = new THREE.Vector3(...o.pos).normalize();
    const ncp = new THREE.Vector3(-0.8676661490, -0.1980763734, 0.4559837762);
    const north = ncp.clone().addScaledVector(d, -d.dot(ncp)).normalize();
    const east = new THREE.Vector3().crossVectors(north, d);
    const pa = THREE.MathUtils.degToRad(o.pa ?? 0);
    const e1 = north.clone().multiplyScalar(Math.cos(pa)).addScaledVector(east, Math.sin(pa));   // major axis
    const inc = Math.acos(THREE.MathUtils.clamp(o.axisRatio ?? 0.6, 0.12, 1));
    const minorSky = new THREE.Vector3().crossVectors(d, e1);
    const n = d.clone().multiplyScalar(-Math.cos(inc)).addScaledVector(minorSky, Math.sin(inc)).normalize();
    const e2 = new THREE.Vector3().crossVectors(n, e1).normalize();
    const C = o.pos;
    const put = (buf, x, y, z, size, val, col) => buf.push(
      C[0] + e1.x * x + e2.x * y + n.x * z, C[1] + e1.y * x + e2.y * y + n.y * z, C[2] + e1.z * x + e2.z * y + n.z * z,
      size, val, col);

    if (m.kind === 'elliptical') {
      const q = o.axisRatio ?? 0.7;
      const each = Ltot / N;
      for (let i = 0; i < N; i++) {
        const r = Rd * 1.2 * Math.pow(-Math.log(1 - rnd() * 0.999), 1.8);   // de Vaucouleurs-like concentration
        const t = Math.acos(2 * rnd() - 1), p = 2 * Math.PI * rnd();
        put(light, r * Math.sin(t) * Math.cos(p), r * Math.sin(t) * Math.sin(p) * q, r * Math.cos(t) * q, Rd * 0.25 + r * 0.08, each, rgb(4300 + 700 * rnd()));
      }
    } else {
      const nBulge = Math.round(N * (m.bulge ?? 0.2)), nBar = Math.round(N * (m.bar ?? 0) * 0.3);
      const nArm = m.kind === 'spiral' || m.kind === 'magellanic' ? Math.round(N * 0.35) : 0;
      const nDisc = N - nBulge - nBar - nArm;
      const Lb = Ltot * (m.bulge ?? 0.2) * 1.3, La = Ltot * 0.25, Ld = Ltot - Lb - La;
      for (let i = 0; i < nBulge; i++) {
        const r = Rd * 0.35 * Math.pow(-Math.log(1 - rnd() * 0.999), 1.5);
        const t = Math.acos(2 * rnd() - 1), p = 2 * Math.PI * rnd();
        put(light, r * Math.sin(t) * Math.cos(p), r * Math.sin(t) * Math.sin(p), r * Math.cos(t) * 0.7, Rd * 0.12, Lb / Math.max(nBulge, 1), rgb(4300 + 800 * rnd()));
      }
      const barAng = rnd() * Math.PI;
      for (let i = 0; i < nBar; i++) {
        const u = (rnd() * 2 - 1) * Rd * 1.6 * Math.sqrt(rnd()), v = gauss() * Rd * 0.18;
        put(light, u * Math.cos(barAng) - v * Math.sin(barAng), u * Math.sin(barAng) + v * Math.cos(barAng), gauss() * Rd * 0.06,
          Rd * 0.12, Lb * 0.4 / Math.max(nBar, 1), rgb(4700 + 600 * rnd()));
      }
      const irregular = m.kind === 'irregular';
      for (let i = 0; i < nDisc; i++) {
        const R = (-Math.log(rnd() * rnd())) * Rd;
        if (R > Rvis * 1.3) { i--; continue; }
        const phi = 2 * Math.PI * rnd();
        let x = R * Math.cos(phi), y = R * Math.sin(phi);
        if (irregular) { x *= 1.4; y *= 0.8; x += gauss() * Rd * 0.3; }
        put(light, x, y, gauss() * Rd * 0.08, Rd * 0.18, Ld / nDisc, rgb(irregular ? 6500 + 6000 * rnd() : 5000 + 2500 * rnd()));
      }
      // spiral arms: star-forming complexes along log spirals (+ an HII glow and dust on the inner edge)
      if (nArm) {
        const tanP = Math.tan(THREE.MathUtils.degToRad(m.pitch));
        const per = 14;
        const nComplex = Math.round(nArm / per);
        for (let c = 0; c < nComplex; c++) {
          const arm = Math.floor(rnd() * m.arms);
          const R = Rd * (0.7 + Math.pow(rnd(), 0.8) * 2.4);
          // flocculent spirals: short, patchy arm segments instead of two clean arms
          const phi = arm * (2 * Math.PI / m.arms) + Math.log(R / Rd) / tanP + barAng + (m.flocc ? (rnd() - 0.5) * 0.9 * m.flocc : 0);
          const w = Rd * (0.09 + 0.08 * (m.flocc ?? 0));
          const cx = (R + gauss() * w) * Math.cos(phi), cy = (R + gauss() * w) * Math.sin(phi);
          const T0 = 9000 + 14000 * rnd();
          for (let s = 0; s < per; s++) {
            put(light, cx + gauss() * Rd * 0.035, cy + gauss() * Rd * 0.035, gauss() * Rd * 0.02, Rd * 0.016, La / nArm, rgb(T0 * (0.7 + 0.6 * rnd())));
          }
          if (rnd() < 0.35) put(light, cx, cy, 0, Rd * 0.02, La / nArm * 3, [1.25, 0.45, 0.6]);
          const rr = R - w * 0.8;
          for (let k = 0; k < 2; k++) {
            const pp = phi + gauss() * 0.03;
            dust.push(
              C[0] + e1.x * rr * Math.cos(pp) + e2.x * rr * Math.sin(pp), C[1] + e1.y * rr * Math.cos(pp) + e2.y * rr * Math.sin(pp),
              C[2] + e1.z * rr * Math.cos(pp) + e2.z * rr * Math.sin(pp), Rd * 0.045, 0.12 + 0.18 * rnd());
          }
        }
      }
      if (irregular) {   // scattered blue star-forming knots
        for (let c = 0; c < 60; c++) {
          const x = gauss() * Rd * 1.2, y = gauss() * Rd * 0.7;
          for (let s = 0; s < 20; s++) put(light, x + gauss() * Rd * 0.06, y + gauss() * Rd * 0.06, gauss() * Rd * 0.04, Rd * 0.03, Ltot * 0.15 / 1200, rgb(12000 + 8000 * rnd()));
          if (rnd() < 0.5) put(light, x, y, 0, Rd * 0.05, Ltot * 0.01, [1.25, 0.45, 0.6]);
        }
      }
    }
    const common = { uCamHi: { value: this.ctx.camHi }, uCamLo: { value: this.ctx.camLo }, uProj: this.proj, uFade: { value: 1 } };
    const g = new THREE.Group();
    g.add(createLightPoints(this.ctx, common, light, -3));
    if (dust.n) g.add(createDustPoints(common, dust, -3));
    g.children[0].renderOrder = -3.2;
    this.group.add(g);
    this.models.push({ o, group: g, Rvis, common });
  }

  /** Replace procedural models with photo-reconstructed ones where a whole-galaxy photo exists. */
  async loadPhotoModels(photos) {
    for (const ph of photos) {
      const m = this.models.find((x) => x.o.id === ph.dso);
      if (!m) continue;
      try {
        const pts = await buildPhotoGalaxy(this.ctx, m.o, ph, m.common);
        if (!pts) continue;
        this.group.remove(m.group);
        m.group.traverse((c) => { c.geometry?.dispose(); c.material?.dispose(); });
        m.group = new THREE.Group();
        m.group.add(pts);
        m.photo = ph;
        this.group.add(m.group);
      } catch (e) { console.warn('photo galaxy failed', ph.id, e); }
    }
  }

  update(ctx) {
    this.proj.value = ctx.viewportHeight.value / (2 * Math.tan(ctx.fovRad / 2));
  }
}
