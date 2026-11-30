import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { Pass } from 'three/addons/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { AutoExposure } from './Exposure.js';
import { KM_PER_PC, splitDouble } from './constants.js';

/**
 * Two layers, both rendered with the camera at the origin ("relative to eye"):
 *   far  scene — units of parsecs: stars, nebulae, galaxies, Milky Way background
 *   near scene — units of km: the star system the camera is in (Sun, planets, moons)
 * The near scene is drawn after the far one with a cleared depth buffer, so local bodies
 * always occlude distant ones and each layer keeps full depth precision.
 */
class UniverseRenderPass extends Pass {
  constructor(engine) {
    super();
    this.engine = engine;
    this.needsSwap = false;
  }

  render(renderer, writeBuffer, readBuffer) {
    const e = this.engine;
    renderer.autoClear = false;
    renderer.setRenderTarget(readBuffer);
    renderer.setClearColor(0x000000, 1);
    renderer.clear(true, true, true);
    renderer.render(e.farScene, e.farCamera);
    renderer.clearDepth();
    renderer.render(e.nearScene, e.nearCamera);
    if (!e.bh?.active) e.exposure.measure(readBuffer.texture, readBuffer.width, readBuffer.height);
  }
}

export class Engine {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      logarithmicDepthBuffer: true,
      powerPreference: 'high-performance',
    });
    const r = this.renderer;
    // render resolution: the screen's native sharpness (device pixels), as set by the quality preset
    this.renderScale = Math.min(window.devicePixelRatio, 2);
    r.setPixelRatio(this.renderScale);
    r.toneMapping = THREE.NeutralToneMapping;   // Khronos PBR Neutral: keeps photographed colours faithful
    r.toneMappingExposure = 1.0;   // exposure is applied as pre-exposure in every material
    r.outputColorSpace = THREE.SRGBColorSpace;

    this.farScene = new THREE.Scene();
    this.nearScene = new THREE.Scene();
    this.fov = 60;
    this.camera = new THREE.PerspectiveCamera(this.fov, 1, 1, 2); // orientation holder
    this.farCamera = new THREE.PerspectiveCamera(this.fov, 1, 1e-9, 1e12);   // pc
    this.nearCamera = new THREE.PerspectiveCamera(this.fov, 1, 1e-4, 1e12);  // km
    this.camera.up.set(0, 0, 1);

    this.exposure = new AutoExposure(r);

    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: true, samples: 0 });   // MSAA set by quality
    this.composer = new EffectComposer(r, rt);
    this.composer.addPass(new UniverseRenderPass(this));
    // Point-source glare is modelled per star (StarField); bloom only softens extended bright
    // surfaces, so cap input brightness (hue-preserving) to keep a 2-px sun from flooding the frame.
    this.composer.addPass(new ShaderPass({
      uniforms: { tDiffuse: { value: null }, uMax: { value: 24 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform sampler2D tDiffuse; uniform float uMax; varying vec2 vUv;
        void main(){ vec3 c = texture2D(tDiffuse, vUv).rgb; float m = max(max(c.r, c.g), c.b);
          gl_FragColor = vec4(c * min(1.0, uMax / max(m, 1e-6)), 1.0); }`,
    }));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.12, 0.25, 1.0);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    // Per-frame shared state handed to every updatable object
    this.ctx = {
      dt: 0,
      camKm: [0, 0, 0],              // camera position, km, heliocentric galactic frame (double)
      camPc: [0, 0, 0],
      camHi: new THREE.Vector3(),    // float32 split of camPc for relative-to-eye shaders
      camLo: new THREE.Vector3(),
      exposure: this.exposure.uniform,
      starExposure: { value: 2e-4 },   // exposure used for stars/Milky Way glow (may be floored so stars stay visible)
      keepStars: true,
      nebulaExposure: { value: 6e-4 },   // photographs are shown like long exposures (independent of glare)
      keepStarsEV: 3.5,
      fluxToPixel: { value: 1 },     // irradiance (mag-0 units) -> peak pixel radiance of a star sprite
      pixelSigma: { value: 1 },      // star PSF sigma in device pixels
      viewportHeight: { value: 1 },  // device pixels
      pixelRatio: 1,
      fovRad: THREE.MathUtils.degToRad(this.fov),
    };

    this.updatables = [];
    this.timer = new THREE.Timer();
    this.fps = 0;
    this._fpsAcc = 0;
    this._fpsFrames = 0;

    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  add(obj) {
    this.updatables.push(obj);
    return obj;
  }

  /** Change the render resolution (device pixels per CSS pixel). */
  setRenderScale(s) {
    s = Math.round(s * 100) / 100;
    if (Math.abs(s - this.renderScale) < 0.01) return;
    this.renderScale = s;
    this.renderer.setPixelRatio(s);
    this.resize();
  }

  /** Multisample anti-aliasing on the HDR target (0, 2 or 4 samples). */
  setMSAA(n) {
    for (const t of [this.composer.renderTarget1, this.composer.renderTarget2]) {
      if (t.samples === n) continue;
      t.samples = n;
      t.dispose();   // re-allocated with the new sample count on the next render
    }
  }

  /**
   * Quality preset.
   *  auto    — full quality; steps down only if the frame rate stays low (see _autoQuality)
   *  dynamic — full resolution when still, lighter while moving
   *  ultra / high / low — fixed
   */
  setQuality(q, apply) {
    this.quality = q;
    this._applyP = apply;
    const dpr = window.devicePixelRatio || 1;
    const native = Math.min(dpr, 2), css1 = Math.min(dpr, 1);
    const P = {
      auto:    { scale: native, msaa: 0, slices: 37, bloom: true },
      dynamic: { scale: native, msaa: 0, slices: 37, bloom: true },
      ultra:   { scale: native, msaa: 4, slices: 37, bloom: true },
      high:    { scale: native, msaa: 0, slices: 37, bloom: true },
      low:     { scale: css1,   msaa: 0, slices: 11, bloom: false },
    }[q] ?? { scale: native, msaa: 0, slices: 37, bloom: true };
    this._applyPreset(P);
    // auto: a ladder of progressively lighter settings (duplicates removed)
    const ladder = [
      { scale: native, slices: 37, bloom: true },
      { scale: Math.max(css1, native * 0.85), slices: 37, bloom: true },
      { scale: css1, slices: 21, bloom: true },
      { scale: css1 * 0.85, slices: 21, bloom: true },
      { scale: css1 * 0.7, slices: 11, bloom: false },
    ].filter((L, i, arr) => i === 0 || Math.abs(L.scale - arr[i - 1].scale) > 0.02 || L.slices !== arr[i - 1].slices || L.bloom !== arr[i - 1].bloom);
    this._auto = { ladder, level: 0, heavy: new Set(), win: [], winT: 0, smoothT: 0, quiet: 5, lastChange: -1e9, clock: 0 };
    this._adapt = { min: css1, max: native,
      // dynamic: resolution used while moving (adapted to the GPU), and how long we've been moving / still
      moveScale: Math.max(css1 * 0.8, native * 0.8), moveMin: css1 * 0.8, moving: 0, still: 0, t: 0, acc: 0, n: 0 };
  }

  _applyPreset(P) {
    this.setRenderScale(P.scale);
    this.setMSAA(P.msaa ?? 0);
    this.bloom.enabled = P.bloom;
    this._applyP?.(P);
  }

  _adaptQuality(dt) {
    if (document.hidden) return;
    if (this.quality === 'dynamic' && this._adapt && dt < 0.25) return this._dynamicRes(dt, this._adapt);
    if (this.quality === 'auto' && this._auto) this._autoQuality(dt);
  }

  /**
   * Auto quality: stay at full quality unless the site is genuinely lagging.
   *  - frame times are collected over a rolling 3 s window; the first seconds after start or after a
   *    change are ignored, and so are pauses (hidden tab, dt > 0.5 s);
   *  - lagging = typical (median) frame slower than 1/40 s: one slow frame (a photo arriving) can't trigger it;
   *  - one step lighter at a time, at most every 8 s; a level that lagged is never used again this visit;
   *  - each step is verified: if the frame rate didn't improve, the GPU wasn't the bottleneck (e.g. a
   *    browser's battery-saver 30 fps cap), so the step is undone and lowering stops;
   *  - after 30 s of smooth running it tries one step heavier (if that level hasn't lagged before).
   */
  _autoQuality(dt) {
    const a = this._auto;
    a.clock += dt;
    if (dt > 0.5) { a.win.length = 0; a.winT = 0; return; }
    if (a.quiet > 0) { a.quiet -= dt; return; }
    a.win.push(dt); a.winT += dt;
    while (a.winT > 3 && a.win.length > 1) a.winT -= a.win.shift();
    if (a.winT < 2.5) return;
    const sorted = a.win.slice().sort((x, y) => x - y);
    const median = sorted[sorted.length >> 1];
    const meanFps = a.win.length / a.winT;
    const fps = 1 / median;                         // typical frame rate (robust to single spikes)
    const lagging = median > 1 / 40 && meanFps < 42;
    const smooth = median < 1 / 57;
    a.smoothT = smooth ? a.smoothT + dt : 0;
    // verify the last step down: if the frame rate didn't improve, the graphics card wasn't the
    // limit (browser battery-saver 30 fps cap, busy CPU, ...) -> undo it and stop lowering
    if (a.trial) {
      const t = a.trial; a.trial = null;
      if (fps < t.fps * 1.12) {
        a.heavy.delete(t.from);
        this._setAutoLevel(t.from);
        a.capFps = t.fps;                            // frame rate we can't improve on by lowering quality
        return;
      }
      if (!a.noticed) { a.noticed = true; this.onQualityNotice?.('Lowered quality to keep things smooth', true); }
    }
    // when capped, only try again if the frame rate later drops well below that cap
    const capped = a.capFps && fps > a.capFps * 0.75;
    if (lagging && !capped && a.level < a.ladder.length - 1 && a.clock - a.lastChange > 8) {
      a.heavy.add(a.level);
      a.trial = { from: a.level, fps };
      this._setAutoLevel(a.level + 1);
    } else if (a.smoothT > 30 && a.level > 0 && !a.heavy.has(a.level - 1)) {
      this._setAutoLevel(a.level - 1);
    }
  }

  _setAutoLevel(i) {
    const a = this._auto;
    a.level = i;
    a.lastChange = a.clock;
    a.quiet = 3;                       // let the new setting settle before measuring again
    a.win.length = 0; a.winT = 0; a.smoothT = 0;
    this._applyPreset(a.ladder[i]);
  }

  /**
   * Dynamic resolution: native sharpness whenever the view is still; while it moves, a lower
   * resolution chosen from the measured frame rate (motion hides the difference). Switching costs
   * ~2 ms, so it can follow every start / stop.
   */
  _dynamicRes(dt, a) {
    const moving = this.motionProvider?.() ?? false;
    if (moving) { a.moving += dt; a.still = 0; } else { a.still += dt; a.moving = 0; }
    if (a.still > 0.25) { this.setRenderScale(a.max); a.t = 0; a.acc = 0; a.n = 0; return; }
    if (a.moving < 0.1) return;
    this.setRenderScale(a.moveScale);
    // learn the moving resolution: lower it if motion is still not smooth, raise it if there is headroom
    a.acc += dt; a.n++; a.t += dt;
    if (a.t < 1.0) return;
    const fps = a.n / a.acc;
    a.t = 0; a.acc = 0; a.n = 0;
    if (fps < 48) a.moveScale = Math.max(a.moveMin, a.moveScale - 0.1);
    else if (fps > 58) a.moveScale = Math.min(a.max, a.moveScale + 0.05);
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    const dpr = this.renderer.getPixelRatio();
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(w, h);
    this.exposure.setSize(Math.floor(w * dpr), Math.floor(h * dpr));
    for (const c of [this.camera, this.farCamera, this.nearCamera]) {
      c.aspect = w / h;
      c.updateProjectionMatrix();
    }
    const ctx = this.ctx;
    ctx.pixelRatio = dpr;
    ctx.viewportHeight.value = h * dpr;
    ctx.pixelSigma.value = 0.85 * dpr;
    // Solid angle of one CSS pixel; sprite sigma is in device px but brightness is calibrated per CSS px
    const omegaPx = Math.pow((2 * Math.tan(ctx.fovRad / 2)) / h, 2);
    ctx.fluxToPixel.value = 1 / (2 * Math.PI * Math.pow(0.85, 2) * omegaPx);
  }

  setFov(deg) {
    this.fov = deg;
    this.ctx.fovRad = THREE.MathUtils.degToRad(deg);
    for (const c of [this.camera, this.farCamera, this.nearCamera]) c.fov = deg;
    this.resize();
  }

  start(beforeFrame) {
    this.renderer.setAnimationLoop(() => {
      this.timer.update(); const dt = Math.min(this.timer.getDelta(), 0.1);
      const ctx = this.ctx;
      ctx.dt = dt;
      beforeFrame?.(dt, ctx);

      // Camera position -> parsecs, split for GPU
      for (let i = 0; i < 3; i++) ctx.camPc[i] = ctx.camKm[i] / KM_PER_PC;
      const [hx, lx] = splitDouble(ctx.camPc[0]);
      const [hy, ly] = splitDouble(ctx.camPc[1]);
      const [hz, lz] = splitDouble(ctx.camPc[2]);
      ctx.camHi.set(hx, hy, hz);
      ctx.camLo.set(lx, ly, lz);

      for (const c of [this.farCamera, this.nearCamera]) {
        c.position.set(0, 0, 0);
        c.quaternion.copy(this.camera.quaternion);
        c.updateMatrixWorld(true);
      }
      for (const u of this.updatables) u.update?.(ctx);

      this.exposure.update(dt);
      const E = this.exposure.value, Emax = this.exposure.max * Math.pow(2, this.exposure.compensationEV);
      ctx.starExposure.value = ctx.keepStars ? Math.max(E, Emax * Math.pow(2, -ctx.keepStarsEV)) : E;
      ctx.nebulaExposure.value = Math.max(E, Emax * Math.pow(2, this.exposure.sensitivityEV));
      this.composer.render(dt);
      this._adaptQuality(dt);

      this._fpsAcc += dt;
      this._fpsFrames++;
      if (this._fpsAcc > 0.5) {
        this.fps = this._fpsFrames / this._fpsAcc;
        this._fpsAcc = 0;
        this._fpsFrames = 0;
      }
    });
  }
}
