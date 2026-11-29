import * as THREE from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/**
 * Automatic exposure ("eye adaptation") with pre-exposure.
 *
 * Every material multiplies its physical radiance by `exposure.value` before writing to the
 * half-float frame buffer, so values stay in a range half-floats can hold (the Sun's surface is
 * ~7e14 in our units). Each frame we:
 *   1. box-downsample the frame to a small grid (arithmetic mean per cell),
 *   2. reduce the grid to 1 texel holding the centre-weighted log-average and the max cell,
 *   3. read that texel back asynchronously and steer the exposure toward key / average.
 */
const VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const DOWNSAMPLE = /* glsl */ `
uniform sampler2D tSrc; uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  // 4 bilinear taps = 16-texel box average (each source texel counted once at 4x reduction)
  vec3 c = texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb
         + texture2D(tSrc, vUv + uTexel * vec2( 1.0, -1.0)).rgb
         + texture2D(tSrc, vUv + uTexel * vec2(-1.0,  1.0)).rgb
         + texture2D(tSrc, vUv + uTexel * vec2( 1.0,  1.0)).rgb;
  gl_FragColor = vec4(c * 0.25, 1.0);
}`;

const REDUCE = /* glsl */ `
uniform sampler2D tSrc; uniform ivec2 uSize; uniform float uEps;
void main() {
  float sumW = 0.0, sumL = 0.0, mx = 0.0;
  for (int y = 0; y < 64; y++) {
    if (y >= uSize.y) break;
    for (int x = 0; x < 64; x++) {
      if (x >= uSize.x) break;
      vec3 c = texelFetch(tSrc, ivec2(x, y), 0).rgb;
      float L = dot(c, vec3(0.2126, 0.7152, 0.0722));
      vec2 p = (vec2(x, y) + 0.5) / vec2(uSize) - 0.5;
      float w = exp(-dot(p, p) * 6.0);            // centre-weighted metering
      sumL += w * log(L + uEps);
      sumW += w;
      mx = max(mx, L);
    }
  }
  gl_FragColor = vec4(sumL / sumW, mx, 0.0, 1.0);
}`;

const _d = new THREE.Vector3();
const _qi = new THREE.Quaternion();

export class AutoExposure {
  constructor(renderer) {
    this.renderer = renderer;
    this.extraLum = 0;
    this.value = 6e-4;            // current pre-exposure multiplier
    this.max = 6e-4;              // dark-adapted limit: a photographic exposure ~1.6 stops beyond the naked eye
    // the eye cannot adapt to a stellar surface: floor keeps the Sun's disc ~2-3× brighter than white
    this.min = 2.5e-15;
    this.key = 0.16;              // target mid-grey
    this.glareCap = 0.7;          // brightest metering cell (≈25×15 px average) may not exceed this: expose for the lit subject
    this.compensationEV = 0;      // user offset
    this.sensitivityEV = 0;       // extra 'long exposure' allowed far from the Sun (set by main)
    this.adaptRate = 2.5;         // 1/s
    this.auto = true;
    this.epsRadiance = 300;       // radiance below this counts as "dark" for metering
    this.uniform = { value: this.value };

    this.downMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } },
      vertexShader: VERT, fragmentShader: DOWNSAMPLE, depthTest: false, depthWrite: false,
    });
    this.reduceMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uSize: { value: new THREE.Vector2() }, uEps: { value: 1 } },
      vertexShader: VERT, fragmentShader: REDUCE, depthTest: false, depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.downMat);
    this.chain = [];
    this.result = new THREE.WebGLRenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false });
    this.pixel = new Float32Array(4);
    this.pending = false;
    this.lastMeasure = null;
  }

  setSize(w, h) {
    this.chain.forEach((rt) => rt.dispose());
    this.chain = [];
    let cw = w, ch = h;
    while (cw > 64 || ch > 64) {
      cw = Math.max(1, Math.ceil(cw / 4));
      ch = Math.max(1, Math.ceil(ch / 4));
      this.chain.push(new THREE.WebGLRenderTarget(cw, ch, {
        type: THREE.HalfFloatType, depthBuffer: false,
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      }));
    }
  }

  /** Measure the just-rendered HDR frame (GPU) and kick off an async read of the result. */
  measure(srcTexture, srcW, srcH) {
    if (!this.auto || this.pending || this.chain.length === 0) return;
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    let src = srcTexture, sw = srcW, sh = srcH;
    this.quad.material = this.downMat;
    for (const rt of this.chain) {
      this.downMat.uniforms.tSrc.value = src;
      this.downMat.uniforms.uTexel.value.set(1 / sw, 1 / sh);
      r.setRenderTarget(rt);
      this.quad.render(r);
      src = rt.texture; sw = rt.width; sh = rt.height;
    }
    const usedExposure = this.value;
    this.reduceMat.uniforms.tSrc.value = src;
    this.reduceMat.uniforms.uSize.value.set(sw, sh);
    this.reduceMat.uniforms.uEps.value = this.epsRadiance * Math.pow(2, -this.sensitivityEV) * usedExposure;
    this.quad.material = this.reduceMat;
    r.setRenderTarget(this.result);
    this.quad.render(r);
    r.setRenderTarget(prevTarget);

    this.pending = true;
    r.readRenderTargetPixelsAsync(this.result, 0, 0, 1, 1, this.pixel)
      .then(() => {
        const avgTrue = Math.exp(this.pixel[0]) / usedExposure;
        const maxTrue = this.pixel[1] / usedExposure;
        this.lastMeasure = { avgTrue, maxTrue };
      })
      .catch(() => {})
      .finally(() => { this.pending = false; });
  }

  /**
   * Unresolved bright sources (a star seen as a few pixels) are clipped in the frame buffer, so
   * their light is added analytically: irradiance at the camera, centre-weighted like the meter,
   * spread over the metered solid angle -> equivalent average radiance.
   */
  addPointSource(irradiance, worldDir, camera) {
    _d.copy(worldDir).applyQuaternion(_qi.copy(camera.quaternion).invert());
    if (_d.z >= 0) return; // behind the viewer
    const tv = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const th = tv * camera.aspect;
    const x = (_d.x / -_d.z) / th, y = (_d.y / -_d.z) / tv; // NDC
    const edge = 1 - THREE.MathUtils.smoothstep(Math.max(Math.abs(x), Math.abs(y)), 1.0, 1.25);
    const w = Math.exp(-(x * x + y * y) * 0.25 * 6) * edge;
    const omega = 2 * th * 2 * tv * 0.55; // metered solid angle × mean weight
    this.extraLum += (irradiance * w) / omega;
  }

  /** Move exposure toward the target in log space. */
  update(dt) {
    const comp = Math.pow(2, this.compensationEV);
    const maxE = this.max * comp * Math.pow(2, this.sensitivityEV);
    let target = maxE;
    const extra = this.extraLum;
    this.extraLum = 0;
    if (this.auto && this.lastMeasure) {
      const { maxTrue } = this.lastMeasure;
      const avgTrue = this.lastMeasure.avgTrue + extra;
      target = this.key / Math.max(avgTrue, 1e-30);
      // in long-exposure mode, let bright cores burn out like an astrophotograph
      if (maxTrue > 0) target = Math.min(target, this.glareCap * Math.pow(2, this.sensitivityEV) / maxTrue);
      target = Math.min(Math.max(target * comp, this.min), maxE);
    }
    const k = 1 - Math.exp(-dt * this.adaptRate);
    this.value = Math.exp(Math.log(this.value) + (Math.log(target) - Math.log(this.value)) * k);
    this.uniform.value = this.value;
  }

  /** Exposure relative to dark-adapted, in photographic stops. */
  get ev() {
    return Math.log2(this.value / this.max);
  }
}
