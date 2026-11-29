import * as THREE from 'three';
import { blackbodyRGB } from './blackbody.js';
import { SUN_ABS_MAG, SUN_TEFF, KM_PER_PC } from '../core/constants.js';

/**
 * Real stars (HYG catalogue) as point-spread-function sprites.
 * Per star on the GPU, every frame:
 *   distance to camera -> apparent magnitude m = M + 5 log10(d) - 5
 *   irradiance 10^(-0.4 m) -> peak pixel radiance (Gaussian PSF) -> pre-exposed
 * Sprite radius grows only as far as the Gaussian stays above the visibility threshold, so faint
 * stars are tiny dots and bright ones get a soft core; bloom adds the glare.
 * Stars move with their catalogued space velocities (proper motion + radial velocity).
 */
const VERT = /* glsl */ `
uniform vec3 uCamHi;
uniform vec3 uCamLo;
uniform float uYears;
uniform float uFluxToPixel;
uniform float uExposure;
uniform float uSigma;
uniform float uThreshold;
uniform float uMaxRadius;
uniform float uBrightness;
uniform float uGlare;
uniform int uNearIndex;       // the star currently drawn close up (-1: none)
uniform vec3 uNearRel;        // its exact camera-relative position (pc, computed in double precision)
attribute vec3 velocity;
attribute float absMag;
attribute vec3 starColor;
varying vec3 vColor;
varying float vPeak;
varying float vSize;
varying float vGlare;

void main() {
  vec3 p = position + velocity * uYears;
  vec3 rel = (p - uCamHi) - uCamLo;           // relative-to-eye, parsecs
  // float32 positions are ~0.05 AU coarse at a few parsecs: for the star we are visiting use the
  // exact position, so its point / glare sits precisely on its sphere
  if (gl_VertexID == uNearIndex) rel = uNearRel;
  float d = max(length(rel), 1e-12);
  float m = absMag + 5.0 * log2(d) * 0.30103 - 5.0;
  float flux = exp2(-0.4 * m * 3.3219281);    // 10^(-0.4 m)
  float peak = flux * uFluxToPixel * uExposure * uBrightness;
  gl_Position = projectionMatrix * (viewMatrix * vec4(rel, 1.0));
  if (peak < uThreshold) {
    gl_PointSize = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);    // outside clip space: skipped
    return;
  }
  // Core: Gaussian PSF.  Glare: halo ~ (1 + (r/r0)^2)^-1.5 carrying a small share of the light
  // (scattering in the eye / optics, cf. Spencer et al. 1995).
  float core = min(peak, 6e4);
  float rCore = uSigma * sqrt(2.0 * log(max(core / uThreshold, 1.0001)));
  float glare = min(peak * uGlare, 6e4);
  float r0 = 2.0 * uSigma;
  float rGlare = glare > uThreshold ? r0 * pow(glare / uThreshold, 1.0 / 3.0) : 0.0;
  float r = clamp(max(rCore, rGlare), 1.0, uMaxRadius);
  gl_PointSize = 2.0 * r + 1.0;
  vSize = gl_PointSize;
  vPeak = core;
  vGlare = glare;
  vColor = starColor;
}`;

const FRAG = /* glsl */ `
uniform float uSigma;
uniform float uThreshold;
varying vec3 vColor;
varying float vPeak;
varying float vSize;
varying float vGlare;
void main() {
  vec2 c = (gl_PointCoord - 0.5) * vSize;
  float r2 = dot(c, c);
  float r0 = 2.0 * uSigma;
  float v = vPeak * exp(-r2 / (2.0 * uSigma * uSigma));
  float h = 1.0 + r2 / (r0 * r0);
  // glare halo minus its value at the sprite edge: falls continuously to zero there, so even a
  // blindingly bright nearby star shows no circular cut-off
  float hE = 1.0 + (0.25 * vSize * vSize) / (r0 * r0);
  v += max(vGlare / (h * sqrt(h)) - vGlare / (hE * sqrt(hE)), 0.0);
  // fade to zero at the sprite edge so the square never shows
  float edge = 1.0 - smoothstep(0.8, 1.0, sqrt(r2) / (0.5 * vSize));
  v *= edge;
  if (v < uThreshold * 0.25) discard;
  gl_FragColor = vec4(vColor * min(v, 6e4), 1.0);
}`;

export class StarField {
  constructor(ctx) {
    this.ctx = ctx;
    this.count = 0;
    this.positions = null;   // Float32Array xyz (pc, J2000), for picking / nearest-star queries
    this.years = 0;          // simulation epoch, years since J2000
    this.info = null;
    this.uniforms = {
      uCamHi: { value: ctx.camHi },
      uCamLo: { value: ctx.camLo },
      uYears: { value: 0 },
      uFluxToPixel: ctx.fluxToPixel,
      uExposure: ctx.starExposure,
      uSigma: ctx.pixelSigma,
      uThreshold: { value: 0.004 },
      uMaxRadius: { value: 40 },
      uBrightness: { value: 1 },
      uGlare: { value: 0.0025 },
      uNearIndex: { value: -1 },
      uNearRel: { value: new THREE.Vector3() },
    };
  }

  async load(url, infoUrl, onProgress) {
    const buf = await (await fetch(url)).arrayBuffer();
    const raw = new Float32Array(buf);
    const n = raw.length / 8;
    const total = n + 1; // + the Sun
    const pos = new Float32Array(total * 3);
    const vel = new Float32Array(total * 3);
    const mag = new Float32Array(total);
    const col = new Float32Array(total * 3);
    const teff = new Float32Array(total);
    const rgb = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const o = i * 8;
      pos[i * 3] = raw[o]; pos[i * 3 + 1] = raw[o + 1]; pos[i * 3 + 2] = raw[o + 2];
      vel[i * 3] = raw[o + 3]; vel[i * 3 + 1] = raw[o + 4]; vel[i * 3 + 2] = raw[o + 5];
      mag[i] = raw[o + 6];
      teff[i] = raw[o + 7];
      blackbodyRGB(raw[o + 7], rgb);
      col.set(rgb, i * 3);
    }
    // The Sun, so it remains visible as a star from interstellar distances
    mag[n] = SUN_ABS_MAG;
    col.set(blackbodyRGB(SUN_TEFF, rgb), n * 3);
    onProgress?.(0.5);

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('velocity', new THREE.BufferAttribute(vel, 3));
    g.setAttribute('absMag', new THREE.BufferAttribute(mag, 1));
    g.setAttribute('starColor', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERT,
      fragmentShader: FRAG,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
    this.points = new THREE.Points(g, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 1;
    this.count = n;
    this.positions = pos;
    this.velocities = vel;
    this.teff = teff;
    this.absMag = mag;

    this.info = await (await fetch(infoUrl)).json();
    onProgress?.(1);
    return this;
  }

  update(ctx) {
    this.uniforms.uMaxRadius.value = 160 * ctx.pixelRatio;
    this.years = ctx.years ?? 0;
    this.uniforms.uYears.value = this.years;
  }

  /** Position of star i at the current simulation epoch (proper motion applied), in km. */
  positionKm(i, out) {
    const p = this.positions, v = this.velocities, y = this.years;
    return out.set(
      (p[i * 3] + v[i * 3] * y) * KM_PER_PC,
      (p[i * 3 + 1] + v[i * 3 + 1] * y) * KM_PER_PC,
      (p[i * 3 + 2] + v[i * 3 + 2] * y) * KM_PER_PC,
    );
  }

  /** Nearest catalogued star to a point (km), at the current epoch. Brute force, ~1 ms. */
  nearest(posKm) {
    const px = posKm.x / KM_PER_PC, py = posKm.y / KM_PER_PC, pz = posKm.z / KM_PER_PC;
    const p = this.positions, v = this.velocities, y = this.years;
    let best = Infinity, bi = -1;
    for (let i = 0, n = this.count; i < n; i++) {
      const dx = p[i * 3] + v[i * 3] * y - px;
      const dy = p[i * 3 + 1] + v[i * 3 + 1] * y - py;
      const dz = p[i * 3 + 2] + v[i * 3 + 2] * y - pz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < best) { best = d2; bi = i; }
    }
    return { index: bi, distKm: Math.sqrt(best) * KM_PER_PC, name: bi >= 0 ? this.info?.label[bi] : '' };
  }

  /** Draw star i at its exact position (camera position in km, double precision); -1 = none. */
  setNear(i, camKm) {
    this.uniforms.uNearIndex.value = i;
    if (i < 0) return;
    const p = this.positions, v = this.velocities, y = this.years;
    this.uniforms.uNearRel.value.set(
      ((p[i * 3] + v[i * 3] * y) * KM_PER_PC - camKm[0]) / KM_PER_PC,
      ((p[i * 3 + 1] + v[i * 3 + 1] * y) * KM_PER_PC - camKm[1]) / KM_PER_PC,
      ((p[i * 3 + 2] + v[i * 3 + 2] * y) * KM_PER_PC - camKm[2]) / KM_PER_PC);
  }

  /** Hide one star's sprite (while it is drawn as a sphere: float32 sprite positions are AU-coarse far away). */
  hideSprite(i) {
    if (this.hiddenIndex === i) return;
    this.showSprite();
    if (i < 0) return;
    this.hiddenIndex = i;
    this.hiddenMag = this.absMag[i];
    this.absMag[i] = 99;
    this.points.geometry.attributes.absMag.needsUpdate = true;
  }

  showSprite() {
    if (this.hiddenIndex == null || this.hiddenIndex < 0) return;
    this.absMag[this.hiddenIndex] = this.hiddenMag;
    this.points.geometry.attributes.absMag.needsUpdate = true;
    this.hiddenIndex = null;
  }

  /** Catalogue absolute magnitude (unaffected by hideSprite). */
  magOf(i) {
    return i === this.hiddenIndex ? this.hiddenMag : this.absMag[i];
  }

  label(i) {
    return this.info?.label[i] ?? `star ${i}`;
  }
}
