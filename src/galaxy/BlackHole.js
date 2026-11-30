import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { blackbodyRGB } from '../render/blackbody.js';
import { SUN_RADIANCE } from '../core/constants.js';

/**
 * Sagittarius A* — ray-traced Schwarzschild black hole (screen-space post-process).
 *
 * For every pixel near the hole, the light ray is traced *backwards* through curved spacetime
 * using the exact photon equation of motion in Schwarzschild geometry (units of r_s):
 *     d²x/dλ² = -(3/2) h² x / |x|⁵ ,   h = |x × dx/dλ|
 * Rays that fall inside r = r_s are captured (the shadow, ~2.6 r_s across). Rays that escape are
 * re-projected to the screen to fetch the already-rendered background → gravitational lensing and
 * Einstein rings. Rays that cross the accretion disc (ISCO 3 r_s … 14 r_s) pick up its emission:
 * thin-disc temperature profile T ∝ r^-3/4 (1-√(r_in/r))^1/4, Doppler beaming from Keplerian
 * orbital motion, and gravitational redshift; intensity scales as g⁴.
 *
 * NOTE: the real Sgr A* is extremely faint (radiatively inefficient flow, L ~ 10^-8 Eddington);
 * the disc here is drawn like a moderately active nucleus so its relativistic look is visible.
 */
export const SGR_A_RS_KM = 1.27e7;   // Schwarzschild radius for 4.30e6 M_sun

const FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tBB;
uniform vec2 uTanHalf;       // tan(fov/2) horizontally and vertically
uniform mat4 uProj;
uniform mat3 uCamRot;        // view -> world
uniform mat3 uViewRot;       // world -> view
uniform vec3 uBH;            // black hole position relative to the camera (units of r_s)
uniform vec3 uDiskN;
uniform float uRin;
uniform float uRout;
uniform float uTime;
uniform float uExposure;
uniform float uDiskRadiance;
uniform float uTmax;
varying vec2 vUv;

float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p *= 2.1; a *= 0.5; } return s; }

vec3 bbColor(float T) {
  float u = clamp(log(T / 1000.0) / log(40.0), 0.0, 1.0);   // 1000 K .. 40000 K
  return texture2D(tBB, vec2(u, 0.5)).rgb;
}

vec3 background(vec3 dirW) {
  vec4 clip = uProj * vec4(uViewRot * dirW, 1.0);
  if (clip.w <= 0.0) return vec3(0.0);
  vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
  return texture2D(tDiffuse, clamp(uv, vec2(0.001), vec2(0.999))).rgb;
}

void main() {
  // view-space ray from the field of view (un-projecting the 1e12-km far plane overflows float32)
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 dir = normalize(uCamRot * normalize(vec3(ndc * uTanHalf, -1.0)));
  float dB = length(uBH);
  // outside the region where bending matters: pass the pixel through untouched
  float ang = acos(clamp(dot(dir, uBH / dB), -1.0, 1.0));
  if (dB > 60.0 && ang > 60.0 / dB) { gl_FragColor = texture2D(tDiffuse, vUv); return; }

  vec3 x = -uBH;                    // camera relative to the hole
  vec3 v = dir;
  if (dB > 60.0) {                  // fly straight to the r = 60 sphere (bending negligible outside)
    float b = dot(x, v), c = dot(x, x) - 3600.0, h = b * b - c;
    if (h < 0.0) { gl_FragColor = texture2D(tDiffuse, vUv); return; }
    x += v * (-b - sqrt(h));
  }
  vec3 hv = cross(x, v);
  float h2 = dot(hv, hv);
  vec3 col = vec3(0.0);
  bool done = false;
  vec3 e1 = normalize(cross(uDiskN, vec3(0.0, 0.0, 1.0) + vec3(0.31, 0.0, 0.0)));
  vec3 e2 = cross(uDiskN, e1);
  for (int i = 0; i < 500; i++) {
    float r = length(x);
    if (r < 1.0) { done = true; break; }                          // captured: inside the horizon
    float dt = clamp(0.035 * r * r / (r + 2.0), 0.01, 1.2);
    vec3 a = -1.5 * h2 * x / pow(r, 5.0);
    vec3 vn = v + a * dt;
    vec3 xn = x + vn * dt;
    float s0 = dot(x, uDiskN), s1 = dot(xn, uDiskN);
    if (s0 * s1 < 0.0) {                                          // crossed the disc plane
      vec3 p = mix(x, xn, s0 / (s0 - s1));
      float rp = length(p);
      if (rp > uRin && rp < uRout) {
        float T = uTmax * pow(rp / uRin, -0.75) * pow(max(1.0 - sqrt(uRin / rp), 0.0), 0.25) / 0.488;
        float beta = sqrt(0.5 / (rp - 1.0));
        vec3 phiDir = normalize(cross(uDiskN, p));
        float cosT = dot(phiDir, -normalize(vn));
        float gam = 1.0 / sqrt(1.0 - beta * beta);
        float g = sqrt(1.0 - 1.0 / rp) / (gam * (1.0 - beta * cosT));   // gravitational × Doppler shift
        float Tobs = T * g;
        float angle = atan(dot(p, e2), dot(p, e1));
        float omega = beta / rp;                                       // orbital angular speed (c/r_s units)
        // turbulence in co-rotating, seamless coordinates (an atan() angle jumps at ±pi and drew a seam)
        float a2 = angle - uTime * omega * 2.4;
        float turb = 0.55 + 0.9 * fbm(vec3(cos(a2) * 4.0, sin(a2) * 4.0, rp * 1.4 + uTime * 0.03));
        float edge = smoothstep(uRin, uRin * 1.12, rp) * (1.0 - smoothstep(uRout * 0.65, uRout, rp));
        col = bbColor(Tobs) * uDiskRadiance * pow(Tobs / 5772.0, 4.0) * turb * edge * uExposure;
        done = true;
        break;
      }
    }
    x = xn; v = vn;
    if (r > 70.0 && dot(x, v) > 0.0) break;                        // escaped
  }
  if (!done) col = background(normalize(v));
  gl_FragColor = vec4(min(col, vec3(6e4)), 1.0);
}`;

export class BlackHolePass extends Pass {
  constructor(engine, getPosKm) {
    super();
    this.engine = engine;
    this.getPosKm = getPosKm;
    this.needsSwap = true;
    const N = 256;
    const lut = new Float32Array(N * 4);
    for (let i = 0; i < N; i++) {
      const T = 1000 * Math.pow(40, i / (N - 1));
      const c = blackbodyRGB(T);
      lut.set([c[0], c[1], c[2], 1], i * 4);
    }
    const bb = new THREE.DataTexture(lut, N, 1, THREE.RGBAFormat, THREE.FloatType);
    bb.minFilter = bb.magFilter = THREE.NearestFilter;   // float-linear filtering isn't universally supported
    bb.needsUpdate = true;
    this.uniforms = {
      tDiffuse: { value: null }, tBB: { value: bb },
      uTanHalf: { value: new THREE.Vector2() }, uProj: { value: new THREE.Matrix4() },
      uCamRot: { value: new THREE.Matrix3() }, uViewRot: { value: new THREE.Matrix3() },
      uBH: { value: new THREE.Vector3() },
      // disc seen ~30° from face-on from the Sun's side (Sgr A*'s true orientation is uncertain;
      // EHT and GRAVITY flares favour a low inclination)
      uDiskN: { value: new THREE.Vector3(-0.85, 0.2, 0.48).normalize() },
      uRin: { value: 3.0 }, uRout: { value: 14.0 },
      uTime: { value: 0 }, uExposure: engine.ctx.exposure,
      uDiskRadiance: { value: SUN_RADIANCE * 0.01 }, uTmax: { value: 7000 },
    };
    this.quad = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: FRAG, depthTest: false, depthWrite: false,
    }));
    this._p = new THREE.Vector3();
    this._t0 = performance.now();
    this.active = false;
  }

  /** Decide each frame whether the hole is big enough on screen to be worth tracing. */
  prepare(ctx) {
    const p = this.getPosKm(this._p);
    p.x -= ctx.camKm[0]; p.y -= ctx.camKm[1]; p.z -= ctx.camKm[2];
    const distKm = p.length();
    const px = (SGR_A_RS_KM * 14 / distKm) / ctx.fovRad * ctx.viewportHeight.value;   // disc size in pixels
    this.active = px > 1.5;
    this.enabled = this.active;
    if (!this.active) return;
    this.uniforms.uBH.value.copy(p).divideScalar(SGR_A_RS_KM);
    const cam = this.engine.nearCamera;
    const tv = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
    this.uniforms.uTanHalf.value.set(tv * cam.aspect, tv);
    this.uniforms.uProj.value.copy(cam.projectionMatrix);
    this.uniforms.uCamRot.value.setFromMatrix4(cam.matrixWorld);
    this.uniforms.uViewRot.value.copy(this.uniforms.uCamRot.value).transpose();
    this.uniforms.uTime.value = (performance.now() - this._t0) / 1000;
  }

  render(renderer, writeBuffer, readBuffer) {
    this.uniforms.tDiffuse.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
    // meter the lensed image (the disc is the brightest thing here)
    this.engine.exposure.measure(writeBuffer.texture, writeBuffer.width, writeBuffer.height);
  }
}
