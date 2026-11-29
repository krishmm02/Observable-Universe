import * as THREE from 'three';
import { KM_PER_AU, splitDouble } from '../core/constants.js';
import { ECL2GAL } from './orbits.js';

// Same point-spread function + glare as the star field (see StarField.js).
const PSF_VERT_TAIL = /* glsl */ `
  // depth-test is off for sprites: keep them mid-range so float rounding never clips them at the far plane
  gl_Position.z = 0.0;
  if (peak < uThreshold) { gl_PointSize = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float core = min(peak, 6e4);
  float rCore = uSigma * sqrt(2.0 * log(max(core / uThreshold, 1.0001)));
  float glare = min(peak * uGlare, 6e4);
  float r0 = 2.0 * uSigma;
  float rGlare = glare > uThreshold ? r0 * pow(glare / uThreshold, 1.0 / 3.0) : 0.0;
  float r = clamp(max(rCore, rGlare), 1.0, uMaxRadius);
  gl_PointSize = 2.0 * r + 1.0;
  vSize = gl_PointSize; vPeak = core; vGlare = glare;
`;
const PSF_FRAG = /* glsl */ `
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
  v += vGlare / (h * sqrt(h));
  v *= 1.0 - smoothstep(0.8, 1.0, sqrt(r2) / (0.5 * vSize));
  if (v < uThreshold * 0.25) discard;
  gl_FragColor = vec4(vColor * min(v, 6e4), 1.0);
}`;
const PSF_UNIFORMS_DECL = /* glsl */ `
uniform float uFluxToPixel;
uniform float uExposure;
uniform float uSigma;
uniform float uThreshold;
uniform float uMaxRadius;
uniform float uGlare;
varying vec3 vColor;
varying float vPeak;
varying float vSize;
varying float vGlare;
`;

function psfUniforms(ctx) {
  return {
    uFluxToPixel: ctx.fluxToPixel,
    uExposure: ctx.exposure,
    uSigma: ctx.pixelSigma,
    uThreshold: { value: 0.004 },
    uMaxRadius: { value: 160 },
    uGlare: { value: 0.0025 },
  };
}

/** Planets, moons, dwarf planets seen as points of reflected sunlight (CPU-updated). */
export class BodySprites {
  constructor(ctx, capacity) {
    this.capacity = capacity;
    this.pos = new Float32Array(capacity * 3);
    this.flux = new Float32Array(capacity);
    this.color = new Float32Array(capacity * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('flux', new THREE.BufferAttribute(this.flux, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('pcolor', new THREE.BufferAttribute(this.color, 3).setUsage(THREE.DynamicDrawUsage));
    this.uniforms = psfUniforms(ctx);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: `${PSF_UNIFORMS_DECL}
        attribute float flux; attribute vec3 pcolor;
        void main() {
          vColor = pcolor;
          gl_Position = projectionMatrix * (viewMatrix * vec4(position, 1.0));
          float peak = flux * uFluxToPixel * uExposure;
          ${PSF_VERT_TAIL}
        }`,
      fragmentShader: PSF_FRAG,
      blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, transparent: true,
    });
    this.points = new THREE.Points(g, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    this.count = 0;
  }

  set(i, x, y, z, flux, rgb) {
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.flux[i] = flux;
    this.color[i * 3] = rgb[0]; this.color[i * 3 + 1] = rgb[1]; this.color[i * 3 + 2] = rgb[2];
  }

  commit(count) {
    const g = this.points.geometry;
    g.setDrawRange(0, count);
    g.attributes.position.needsUpdate = true;
    g.attributes.flux.needsUpdate = true;
    g.attributes.pcolor.needsUpdate = true;
  }
}

/** 22k real asteroids; orbits solved on the GPU each frame (Kepler + H-G magnitudes). */
export class Asteroids {
  constructor(ctx) {
    this.ctx = ctx;
    const m = new THREE.Matrix3().copy(ECL2GAL);
    this.uniforms = {
      ...psfUniforms(ctx),
      uDays: { value: 0 },
      uCamHi: { value: new THREE.Vector3() },
      uCamLo: { value: new THREE.Vector3() },
      uEcl2Gal: { value: m },
      uKmPerAu: { value: KM_PER_AU },
      uSunColor: { value: new THREE.Vector3(1, 1, 1) },
      uBoost: { value: 1 },
    };
    this.uniforms.uThreshold = { value: 0.006 };
  }

  async load(url) {
    const raw = new Float32Array(await (await fetch(url)).arrayBuffer());
    const n = raw.length / 8;
    const el1 = new Float32Array(n * 4), el2 = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      el1.set(raw.subarray(i * 8, i * 8 + 4), i * 4);
      el2.set(raw.subarray(i * 8 + 4, i * 8 + 8), i * 4);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('el1', new THREE.BufferAttribute(el1, 4));
    g.setAttribute('el2', new THREE.BufferAttribute(el2, 4));
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: `${PSF_UNIFORMS_DECL}
        attribute vec4 el1;   // a [AU], e, i, node
        attribute vec4 el2;   // peri, M0 [deg], epoch [d since J2000], H
        uniform float uDays;
        uniform vec3 uCamHi; uniform vec3 uCamLo;
        uniform mat3 uEcl2Gal;
        uniform float uKmPerAu;
        uniform vec3 uSunColor;
        uniform float uBoost;
        const float D2R = 0.017453292519943295;
        void main() {
          float a = el1.x, e = el1.y;
          float n = 0.9856076686 / (a * sqrt(a));
          float M = mod((el2.y + n * (uDays - el2.z)) * D2R, 6.283185307);
          float E = M + e * sin(M);
          for (int k = 0; k < 6; k++) E -= (E - e * sin(E) - M) / (1.0 - e * cos(E));
          float xp = a * (cos(E) - e), yp = a * sqrt(1.0 - e * e) * sin(E);
          float w = el2.x * D2R, O = el1.w * D2R, inc = el1.z * D2R;
          float cw = cos(w), sw = sin(w), cO = cos(O), sO = sin(O), ci = cos(inc), si = sin(inc);
          vec3 ecl = vec3((cw*cO - sw*sO*ci) * xp + (-sw*cO - cw*sO*ci) * yp,
                          (cw*sO + sw*cO*ci) * xp + (-sw*sO + cw*cO*ci) * yp,
                          sw*si*xp + cw*si*yp);
          vec3 helioKm = (uEcl2Gal * ecl) * uKmPerAu;
          vec3 rel = (helioKm - uCamHi) - uCamLo;
          gl_Position = projectionMatrix * (viewMatrix * vec4(rel, 1.0));
          float rAU = length(helioKm) / uKmPerAu;
          float delta = max(length(rel) / uKmPerAu, 1e-9);
          vec3 toSun = -normalize(helioKm), toObs = -normalize(rel);
          float alpha = acos(clamp(dot(toSun, toObs), -1.0, 1.0));
          float ta = tan(alpha * 0.5);
          float phi1 = exp(-3.33 * pow(ta, 0.63)), phi2 = exp(-1.87 * pow(ta, 1.22));
          float mag = el2.w + 5.0 * log2(rAU * delta) * 0.30103 - 2.5 * log2(max(0.85 * phi1 + 0.15 * phi2, 1e-6)) * 0.30103;
          float peak = exp2(-0.4 * mag * 3.3219281) * uFluxToPixel * uExposure;
          // optional enhancement: brightness as if dark-adapted × boost, capped so bright ones don't flare
          if (uBoost > 1.5) peak = max(peak, min(exp2(-0.4 * mag * 3.3219281) * uFluxToPixel * 2e-4 * uBoost, 2.0));
          vColor = uSunColor * vec3(1.0, 0.95, 0.88);
          ${PSF_VERT_TAIL}
        }`,
      fragmentShader: PSF_FRAG,
      blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, transparent: true,
    });
    this.points = new THREE.Points(g, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 4;
    this.count = n;
    return this;
  }

  update(ctx) {
    this.uniforms.uDays.value = ctx.days;
    const [hx, lx] = splitDouble(ctx.camKm[0]);
    const [hy, ly] = splitDouble(ctx.camKm[1]);
    const [hz, lz] = splitDouble(ctx.camKm[2]);
    this.uniforms.uCamHi.value.set(hx, hy, hz);
    this.uniforms.uCamLo.value.set(lx, ly, lz);
    this.uniforms.uMaxRadius.value = 160 * ctx.pixelRatio;
  }
}
