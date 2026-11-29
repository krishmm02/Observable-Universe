import * as THREE from 'three';
import { KM_PER_AU } from '../core/constants.js';
import { keplerEcliptic, ECL2GAL } from './orbits.js';

/**
 * Comet comae and tails.
 *  Dust tail: grains released at time t-τ from the nucleus are pushed away from the Sun by
 *  radiation pressure (acceleration β·GM/r², β = 0.05–1), so each grain sits at
 *  P(t-τ) + ½ β g τ² r̂  — the classic syndyne/synchrone model, which gives the curved,
 *  fanned dust tail lagging behind the orbit.
 *  Ion tail: plasma dragged by the solar wind, a narrow straight bluish streak pointing anti-sunward.
 *  Activity rises steeply inside ~3 AU (water-ice sublimation); a faint short trail remains further out.
 */
const GM_SUN = 1.32712440018e11;   // km³/s²
const DUST = 2200, ION = 900, SAMPLES = 48;

const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aSize;
attribute float aBright;
attribute vec3 aColor;
uniform float uProj;      // pixels per (km / km) at unit distance
varying vec3 vColor;
varying float vBright;
void main() {
  vec4 mv = viewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float d = max(-mv.z, 1e-3);
  float px = aSize / d * uProj;
  // keep the total light of a grain cloud roughly constant when it gets smaller than a pixel
  vBright = aBright * min(1.0, px * px / 4.0);
  gl_PointSize = clamp(px, 1.5, 160.0);
  vColor = aColor;
  #include <logdepthbuf_vertex>
}`;
const FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
varying vec3 vColor;
varying float vBright;
void main() {
  #include <logdepthbuf_fragment>
  vec2 c = gl_PointCoord - 0.5;
  float a = exp(-dot(c, c) * 14.0);
  if (a < 0.01) discard;
  gl_FragColor = vec4(vColor * vBright * a, 1.0);
}`;

export class Comets {
  constructor(ctx, bodies) {
    this.ctx = ctx;
    this.comets = bodies.filter((b) => b.kind === 'comet');
    const n = this.comets.length * (DUST + ION + 1);
    this.pos = new Float32Array(n * 3);
    this.size = new Float32Array(n);
    this.bright = new Float32Array(n);
    this.color = new Float32Array(n * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aBright', new THREE.BufferAttribute(this.bright, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aColor', new THREE.BufferAttribute(this.color, 3));
    this.uniforms = { uProj: { value: 1 } };
    this.points = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG,
      blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
    }));
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
    // per-particle random parameters (fixed), so the tail is stable from frame to frame
    // mulberry32: well-distributed, deterministic
    let s = 0x9e3779b9;
    const rnd = () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    this.params = this.comets.map(() => ({
      dust: Array.from({ length: DUST }, () => ({ u: rnd(), beta: 0.05 + 0.95 * Math.pow(rnd(), 2), off: [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5] })),
      ion: Array.from({ length: ION }, () => ({ u: Math.pow(rnd(), 1.3), off: [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5] })),
    }));
    const dustCol = [1.0, 0.92, 0.78], ionCol = [0.35, 0.6, 1.0], comaCol = [0.85, 0.95, 1.0];
    let k = 0;
    for (const _ of this.comets) {
      for (let i = 0; i < DUST; i++) this.color.set(dustCol, (k++) * 3);
      for (let i = 0; i < ION; i++) this.color.set(ionCol, (k++) * 3);
      this.color.set(comaCol, (k++) * 3);
    }
    this.boost = 1;
    this._p = Array.from({ length: SAMPLES }, () => new THREE.Vector3());
  }

  /** Activity 0..1: steep rise inside ~3 AU, small floor so a short trail is always visible. */
  static activity(rAU) {
    return THREE.MathUtils.clamp(Math.pow(2.8 / rAU, 3), 0.015, 1);
  }

  update(ctx) {
    const d = ctx.days;
    const cx = ctx.camKm[0], cy = ctx.camKm[1], cz = ctx.camKm[2];
    this.uniforms.uProj.value = ctx.viewportHeight.value / (2 * Math.tan(ctx.fovRad / 2));
    let k = 0;
    this.comets.forEach((c, ci) => {
      const r = c.pos.length();
      const rAU = r / KM_PER_AU;
      const act = Comets.activity(rAU);
      // display-referred brightness: comet tails are faint, so they are scaled to stay legible
      // (relative to the scene's exposure, brighter and longer near the Sun)
      const base = 0.06 * act * this.boost;
      const kep = c.data.kepler;
      // nucleus positions in the past for the dust synchrones
      const tauMax = 25 * (0.4 + act);                // days of dust history
      for (let j = 0; j < SAMPLES; j++) {
        keplerEcliptic(kep, d - (j / (SAMPLES - 1)) * tauMax, this._p[j]).applyMatrix3(ECL2GAL).multiplyScalar(KM_PER_AU);
      }
      const antiSun = c.pos.clone().divideScalar(r);
      const prm = this.params[ci];
      const spread = 1.5e5 + 2.5e6 * act;             // lateral fan (km) grows with activity
      for (const p of prm.dust) {
        const t = p.u * (SAMPLES - 1);
        const j = Math.min(Math.floor(t), SAMPLES - 2), f = t - j;
        const x = this._p[j].x + (this._p[j + 1].x - this._p[j].x) * f;
        const y = this._p[j].y + (this._p[j + 1].y - this._p[j].y) * f;
        const z = this._p[j].z + (this._p[j + 1].z - this._p[j].z) * f;
        const rr = Math.hypot(x, y, z);
        const tauS = p.u * tauMax * 86400;
        const push = 0.5 * p.beta * (GM_SUN / (rr * rr)) * tauS * tauS;
        const lat = spread * p.u;
        const o = k * 3;
        this.pos[o] = x + (x / rr) * push + p.off[0] * lat - cx;
        this.pos[o + 1] = y + (y / rr) * push + p.off[1] * lat - cy;
        this.pos[o + 2] = z + (z / rr) * push + p.off[2] * lat - cz;
        this.size[k] = (1.5e5 + 9e5 * act) * (0.6 + 0.6 * p.u);
        this.bright[k] = base * (1 - p.u) * (1 - p.u) * 0.22;
        k++;
      }
      const ionLen = (3e6 + 6e7 * act) * Math.min(1, 1.5 / rAU);
      for (const p of prm.ion) {
        const L = p.u * ionLen;
        const w = 3e4 + 1.5e-2 * L;
        const o = k * 3;
        this.pos[o] = c.pos.x + antiSun.x * L + p.off[0] * w - cx;
        this.pos[o + 1] = c.pos.y + antiSun.y * L + p.off[1] * w - cy;
        this.pos[o + 2] = c.pos.z + antiSun.z * L + p.off[2] * w - cz;
        this.size[k] = 1.2e5 + 4e-2 * L;
        this.bright[k] = base * 0.25 * (1 - p.u) * (act > 0.1 ? 1 : act * 10);
        k++;
      }
      // coma: a soft glow around the nucleus
      const o = k * 3;
      this.pos[o] = c.pos.x - cx; this.pos[o + 1] = c.pos.y - cy; this.pos[o + 2] = c.pos.z - cz;
      this.size[k] = 1e5 + 1.5e6 * act;
      this.bright[k] = base * 4;
      k++;
    });
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.aSize.needsUpdate = true;
    g.attributes.aBright.needsUpdate = true;
  }
}
