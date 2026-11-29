import * as THREE from 'three';
import { blackbodyRGB } from '../render/blackbody.js';

/**
 * Procedural Milky Way built from published structural parameters.
 *
 *  Frame: our world frame (heliocentric galactic, pc). Galactic centre = Sgr A* at GC below.
 *  Bar      half-length ~5 kpc, angle 27° to the Sun–GC line, near end at positive longitude
 *           (Wegg, Gerhard & Portail 2015); boxy/peanut bulge (scale heights growing along the bar).
 *  Disc     exponential, scale length 2.6 kpc, thin-disc scale height ~250 pc, thick disc ~900 pc
 *           (Bland-Hawthorn & Gerhard 2016).
 *  Arms     4 logarithmic arms, pitch 12.5° (Vallée 2017). At the Sun's azimuth they lie at
 *           R ≈ 5.0 (Scutum–Centaurus), 7.1 (Sagittarius–Carina), 10.0 (Perseus), 14.2 kpc (Norma–Outer),
 *           consistent with maser parallaxes (Reid et al. 2019); the Sun sits in the Local (Orion) spur.
 *  Dust     lanes along the inner (concave) edges of the arms + a thin diffuse dust layer.
 *  Each particle stands for ~10^4–10^5 stars and is drawn as a Gaussian glow whose *surface
 *  brightness* is conserved, so the galaxy looks right from any distance.
 */
export const GC_PC = new THREE.Vector3(8178, -8.2, -6.5);   // Sgr A* (GRAVITY 2019 distance)
const R_SUN = 8178;
const PITCH = THREE.MathUtils.degToRad(12.5);
const BAR_ANGLE = THREE.MathUtils.degToRad(27);
export const ARMS = [
  { name: 'Scutum–Centaurus arm', rSun: 5000, weight: 1.3 },
  { name: 'Sagittarius–Carina arm', rSun: 7100, weight: 0.8 },
  { name: 'Perseus arm', rSun: 10050, weight: 1.3 },
  { name: 'Norma–Outer arm', rSun: 14200, weight: 0.8 },
];
const F_SUN_10PC = Math.pow(10, -0.4 * 4.83);   // the Sun's irradiance at 10 pc in mag-0 units

// ---------------------------------------------------------------------------- shaders
const LIGHT_VERT = /* glsl */ `
uniform vec3 uCamHi;
uniform vec3 uCamLo;
uniform float uProj;           // device px per radian
uniform float uFluxToPixel;    // see Engine (PSF normalisation at sigma 0.85 px)
uniform float uSigmaPsf;
uniform float uExposure;
uniform float uFade;
attribute float aSize;         // Gaussian sigma (pc)
attribute float aLum;          // V-band luminosity (L_sun)
attribute vec3 aColor;
varying vec3 vColor;
varying float vPeak;
varying float vSigma;
varying float vSize;
void main() {
  vec3 rel = (position - uCamHi) - uCamLo;
  float d = max(length(rel), 1e-3);
  gl_Position = projectionMatrix * (viewMatrix * vec4(rel, 1.0));
  gl_Position.z = 0.0;
  float sigPx = aSize / d * uProj;
  float flux = aLum * ${F_SUN_10PC.toExponential(6)} * 100.0 / (d * d);      // mag-0 irradiance
  float s = max(sigPx, uSigmaPsf);
  // peak pixel value of a Gaussian carrying this flux (fluxToPixel is calibrated for sigma = uSigmaPsf)
  // = the blob's surface brightness, which is what matters for extended light
  float peak = flux * uFluxToPixel * (uSigmaPsf * uSigmaPsf) / (s * s) * uExposure * uFade;
  // only blobs the camera is practically inside are dropped (they would cover the whole view)
  peak *= smoothstep(0.6, 1.6, d / aSize);
  if (peak < 2e-4) { gl_PointSize = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  // very large blobs are drawn smaller (same surface brightness); neighbours overlap to fill the sky
  float sDraw = min(s, 55.0);
  gl_PointSize = 2.0 * clamp(sDraw * 2.6, 1.5, 150.0);
  vSize = gl_PointSize; vSigma = sDraw; vPeak = min(peak, 6e4); vColor = aColor;
}`;
const LIGHT_FRAG = /* glsl */ `
varying vec3 vColor;
varying float vPeak;
varying float vSigma;
varying float vSize;
void main() {
  vec2 c = (gl_PointCoord - 0.5) * vSize;
  float v = vPeak * exp(-dot(c, c) / (2.0 * vSigma * vSigma));
  if (v < 1e-4) discard;
  gl_FragColor = vec4(vColor * v, 1.0);
}`;

const DUST_VERT = /* glsl */ `
uniform vec3 uCamHi;
uniform vec3 uCamLo;
uniform float uProj;
uniform float uFade;
attribute float aSize;
attribute float aTau;
varying float vTau;
varying float vSize;
void main() {
  vec3 rel = (position - uCamHi) - uCamLo;
  float d = max(length(rel), 1e-3);
  gl_Position = projectionMatrix * (viewMatrix * vec4(rel, 1.0));
  gl_Position.z = 0.0;
  float sigPx = aSize / d * uProj;
  float tau = aTau * uFade * smoothstep(0.8, 2.0, d / aSize);
  if (tau < 0.004 || sigPx < 0.6) { gl_PointSize = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  gl_PointSize = clamp(sigPx * 5.0, 2.0, 220.0);
  vSize = gl_PointSize; vTau = tau;
}`;
const DUST_FRAG = /* glsl */ `
varying float vTau;
varying float vSize;
void main() {
  vec2 c = (gl_PointCoord - 0.5) * 2.0;
  float g = exp(-dot(c, c) * 3.0);
  // interstellar reddening: blue is absorbed more than red (≈ R_V = 3.1 law, B:V:R ≈ 1.32:1:0.75)
  vec3 T = exp(-vTau * g * vec3(0.75, 1.0, 1.32));
  gl_FragColor = vec4(T, 1.0);
}`;

// ---------------------------------------------------------------------------- generation helpers
export function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Buf {
  constructor(n, dust = false) {
    this.n = 0; this.cap = n; this.dust = dust;
    this.pos = new Float32Array(n * 3);
    this.size = new Float32Array(n);
    this.val = new Float32Array(n);          // luminosity or optical depth
    if (!dust) this.color = new Float32Array(n * 3);
  }
  push(x, y, z, size, val, rgb) {
    if (this.n >= this.cap) return;
    const i = this.n++;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.size[i] = size; this.val[i] = val;
    if (rgb) { this.color[i * 3] = rgb[0]; this.color[i * 3 + 1] = rgb[1]; this.color[i * 3 + 2] = rgb[2]; }
  }
}

/** Points object for star-light particles (surface-brightness Gaussians). */
export function createLightPoints(ctx, common, b, order) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(b.pos.subarray(0, b.n * 3), 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(b.size.subarray(0, b.n), 1));
  g.setAttribute('aLum', new THREE.BufferAttribute(b.val.subarray(0, b.n), 1));
  g.setAttribute('aColor', new THREE.BufferAttribute(b.color.subarray(0, b.n * 3), 3));
  const m = new THREE.ShaderMaterial({
    uniforms: { ...common, uFluxToPixel: ctx.fluxToPixel, uSigmaPsf: ctx.pixelSigma, uExposure: ctx.exposure },
    vertexShader: LIGHT_VERT, fragmentShader: LIGHT_FRAG,
    blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, transparent: true,
  });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  p.renderOrder = order;
  return p;
}

/** Points object for absorbing dust (multiplicative blending, reddening). */
export function createDustPoints(common, b, order) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(b.pos.subarray(0, b.n * 3), 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(b.size.subarray(0, b.n), 1));
  g.setAttribute('aTau', new THREE.BufferAttribute(b.val.subarray(0, b.n), 1));
  const m = new THREE.ShaderMaterial({
    uniforms: { ...common },
    vertexShader: DUST_VERT, fragmentShader: DUST_FRAG,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.DstColorFactor, blendDst: THREE.ZeroFactor,
    depthTest: false, depthWrite: false, transparent: true,
  });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  p.renderOrder = order;
  return p;
}

export class MilkyWay {
  constructor(ctx) {
    this.ctx = ctx;
    this.fade = { value: 0 };
    this.common = {
      uCamHi: { value: ctx.camHi }, uCamLo: { value: ctx.camLo },
      uProj: { value: 1 }, uFade: this.fade,
    };
    this.group = new THREE.Group();
    this.build();
  }

  /** Arm-density factor (0..1+) at galactocentric (R, φ), used to modulate the smooth disc. */
  static armProximity(R, phi) {
    let best = 0;
    for (const a of ARMS) {
      const phiArm = Math.PI + Math.log(R / a.rSun) / Math.tan(PITCH);
      let d = phi - phiArm;
      d = d - 2 * Math.PI * Math.round(d / (2 * Math.PI));
      const dist = Math.abs(d) * R * Math.sin(PITCH);   // perpendicular distance to the arm (pc)
      const w = 350 + 0.035 * R;
      best = Math.max(best, a.weight * Math.exp(-(dist * dist) / (2 * w * w)));
    }
    return best;
  }

  build() {
    const rnd = makeRng(20261129);
    const gauss = () => { let u = 0; while (u === 0) u = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); };
    const rgb = (T) => blackbodyRGB(T, [0, 0, 0]);
    const old = new Buf(330000), young = new Buf(210000), dust = new Buf(110000, true);
    const G = GC_PC;
    // galactocentric (X toward the Sun's opposite... i.e. aligned with world axes) -> world
    const W = (X, Y, Z, buf, size, val, col) => buf.push(G.x + X, G.y + Y, G.z + Z, size, val, col);
    const bx = -Math.cos(BAR_ANGLE), by = Math.sin(BAR_ANGLE);      // bar major axis (toward its near end)
    const barToGal = (u, v) => [u * bx - v * by, u * by + v * bx];

    // --- boxy/peanut bulge + long bar (old, orange-yellow), ~25% of the light
    for (let i = 0; i < 130000; i++) {
      const u = gauss() * 1700, v = gauss() * 420;
      const z = gauss() * (200 + 0.16 * Math.abs(u));
      const [X, Y] = barToGal(u, v);
      W(X, Y, z, old, 90, 4.6e4, rgb(4200 + 900 * rnd()));
    }
    for (let i = 0; i < 40000; i++) {
      const u = (rnd() * 2 - 1) * 4800 * Math.sqrt(rnd()), v = gauss() * 260;
      const [X, Y] = barToGal(u, v);
      W(X, Y, gauss() * 140, old, 100, 5.5e4, rgb(4600 + 800 * rnd()));
    }
    // nuclear star cluster around Sgr A* (r_eff ~ 4 pc) and the central molecular zone glow
    for (let i = 0; i < 9000; i++) {
      const r = Math.abs(gauss()) * 4.5 * Math.pow(rnd(), 0.5);
      const t = Math.acos(2 * rnd() - 1), p = 2 * Math.PI * rnd();
      W(r * Math.sin(t) * Math.cos(p), r * Math.sin(t) * Math.sin(p), r * Math.cos(t) * 0.7, old, 0.6, 1.2e3, rgb(4500 + 3000 * rnd()));
    }

    // --- thin disc (smooth, modulated by the arms), ~45% of the light
    let made = 0;
    while (made < 140000) {
      const R = (-Math.log(rnd() * rnd())) * 2600;   // Gamma(2) -> surface density ∝ exp(-R/h)
      if (R > 18000) continue;
      const hole = 1 - Math.exp(-Math.pow(R / 3200, 2));      // the bar has swept the inner disc
      const phi = 2 * Math.PI * rnd();
      if (rnd() > hole * (0.45 + 0.55 * Math.min(1, MilkyWay.armProximity(R, phi)))) continue;
      W(R * Math.cos(phi), R * Math.sin(phi), gauss() * 250, old, 130, 9.5e4, rgb(4800 + 2200 * rnd()));
      made++;
    }
    // thick disc
    for (let i = 0; i < 25000; i++) {
      const R = (-Math.log(rnd() * rnd())) * 2000;
      if (R > 16000) continue;
      const phi = 2 * Math.PI * rnd();
      W(R * Math.cos(phi), R * Math.sin(phi), gauss() * 900, old, 220, 3.5e4, rgb(4700 + 600 * rnd()));
    }
    // stellar halo (∝ r^-3.5), very faint
    for (let i = 0; i < 15000; i++) {
      const r = 1500 * Math.pow(1 - rnd(), -1 / 2.5);
      if (r > 45000) continue;
      const t = Math.acos(2 * rnd() - 1), p = 2 * Math.PI * rnd();
      W(r * Math.sin(t) * Math.cos(p), r * Math.sin(t) * Math.sin(p), r * Math.cos(t) * 0.8, old, 300, 5e3, rgb(4500));
    }

    // --- spiral arms: young blue stars clumped in star-forming complexes, HII regions, dust lanes
    const tanP = Math.tan(PITCH);
    const armPoint = (a, R) => Math.PI + Math.log(R / a.rSun) / tanP;
    for (const a of ARMS) {
      const nComplex = Math.round(1300 * a.weight);
      for (let c = 0; c < nComplex; c++) {
        const R = 3400 + Math.pow(rnd(), 1.25) * 13500;
        const phi = armPoint(a, R);
        const w = 300 + 0.03 * R;
        const off = gauss() * w;                          // across the arm
        // unit vectors: radial and along-arm
        const er = [Math.cos(phi), Math.sin(phi)];
        const cx = (R + off) * er[0], cy = (R + off) * er[1];
        const nStars = 30 + Math.floor(rnd() * 70);
        const spread = 60 + rnd() * 140;
        const T0 = 9000 + rnd() * 16000;
        for (let s = 0; s < nStars; s++) {
          W(cx + gauss() * spread, cy + gauss() * spread, gauss() * 80, young, 28 + rnd() * 35, 0.8e4 * a.weight, rgb(T0 * (0.7 + 0.6 * rnd())));
        }
        // a glowing HII region in many complexes (Hα pink)
        if (rnd() < 0.55) W(cx + gauss() * 40, cy + gauss() * 40, gauss() * 40, young, 35 + rnd() * 70, 9e4, [1.25, 0.45, 0.6]);
        // dust lane on the inner (concave) edge of the arm
        for (let k = 0; k < 6; k++) {
          const dr = -(0.6 * w) + gauss() * 0.25 * w;
          const dp = gauss() * 0.02;
          const rr = R + dr;
          dust.push(G.x + rr * Math.cos(phi + dp), G.y + rr * Math.sin(phi + dp), G.z + gauss() * 70, 110 + rnd() * 140, 0.22 + 0.35 * rnd());
        }
      }
    }
    // the Local (Orion) spur through the Sun
    for (let c = 0; c < 260; c++) {
      const t = (rnd() - 0.5) * 0.7;                       // ±20° of azimuth around the Sun
      const phi = Math.PI + t;
      const R = R_SUN * Math.exp(t * Math.tan(THREE.MathUtils.degToRad(11))) + gauss() * 200;
      const cx = R * Math.cos(phi), cy = R * Math.sin(phi);
      const spread = 60 + rnd() * 100;
      for (let s = 0; s < 40; s++) W(cx + gauss() * spread, cy + gauss() * spread, gauss() * 70, young, 40, 9e3, rgb(10000 + 8000 * rnd()));
      if (rnd() < 0.4) W(cx, cy, 0, young, 50, 5e4, [1.25, 0.45, 0.6]);
    }
    // diffuse dust layer
    for (let i = 0; i < 26000; i++) {
      const R = (-Math.log(rnd() * rnd())) * 3200;
      if (R > 17000 || R < 1500) continue;
      const phi = 2 * Math.PI * rnd();
      dust.push(G.x + R * Math.cos(phi), G.y + R * Math.sin(phi), G.z + gauss() * 60, 220 + rnd() * 160, 0.05 + 0.08 * MilkyWay.armProximity(R, phi));
    }

    this.lightOld = createLightPoints(this.ctx, this.common, old, -6);
    this.dust = createDustPoints(this.common, dust, -5);
    this.lightYoung = createLightPoints(this.ctx, this.common, young, -4);
    this.group.add(this.lightOld, this.dust, this.lightYoung);
    this.counts = { old: old.n, young: young.n, dust: dust.n };
    // total luminosity check (L_sun)
    let L = 0;
    for (let i = 0; i < old.n; i++) L += old.val[i];
    for (let i = 0; i < young.n; i++) L += young.val[i];
    this.totalLum = L;
  }

  update(ctx) {
    this.common.uProj.value = ctx.viewportHeight.value / (2 * Math.tan(ctx.fovRad / 2));
    // near the Sun the real star catalogue + ESO panorama describe the sky; the model takes over beyond
    const r = Math.hypot(ctx.camPc[0], ctx.camPc[1], ctx.camPc[2]);
    this.fade.value = THREE.MathUtils.smoothstep(r, 300, 2500);
    this.group.visible = this.fade.value > 0.001;
  }
}
