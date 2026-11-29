import * as THREE from 'three';

/**
 * Deep-sky objects (OpenNGC, 12k nebulae / clusters / galaxies with SIMBAD distances).
 *
 *  Photographed objects: real Hubble / Webb images placed in 3-D. Each photo is a card in the
 *  plane of the sky at the object's distance, oriented exactly as on the sky (ESA metadata:
 *  centre, field of view, position angle), so from Earth it lines up with the real sky; three
 *  stacked layers give parallax depth when you fly around. Textures stream in when needed.
 *  Everything else: a procedural glow — an elliptical Gaussian with the catalogued size, axis
 *  ratio and position angle, colour by object type, and surface brightness from the measured
 *  magnitude (conserved with distance, like real extended objects).
 */
const NEBULA_SB = 160;   // mean radiance assigned to photographs (~21.4 mag/arcsec², typical bright nebula)

const GLOW_VERT = /* glsl */ `
uniform vec3 uCamHi;
uniform vec3 uCamLo;
uniform float uProj;
uniform float uFluxToPixel;
uniform float uSigmaPsf;
uniform float uExposure;
uniform float uFade;
attribute float aSize;       // Gaussian sigma along the major axis (pc)
attribute float aLum;        // irradiance at 1 pc (mag-0 units)
attribute float aRatio;      // minor / major
attribute vec3 aMajor;       // unit vector of the major axis (in the plane of the sky)
attribute vec3 aColor;
varying vec3 vColor;
varying float vPeak;
varying vec2 vSig;           // sigma (px) along major / minor
varying vec2 vAxis;          // major-axis direction on screen
varying float vSize;
void main() {
  vec3 rel = (position - uCamHi) - uCamLo;
  float d = max(length(rel), 1e-6);
  vec4 c0 = projectionMatrix * (viewMatrix * vec4(rel, 1.0));
  vec4 c1 = projectionMatrix * (viewMatrix * vec4(rel + aMajor * aSize, 1.0));
  gl_Position = c0;
  gl_Position.z = 0.0;
  if (c0.w <= 0.0) { gl_PointSize = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 s0 = c0.xy / c0.w, s1 = c1.xy / max(c1.w, 1e-9);
  float sigPx = aSize / d * uProj;
  float flux = aLum / (d * d);
  float sMaj = max(sigPx, uSigmaPsf);
  float sMin = max(sigPx * aRatio, uSigmaPsf);
  float peak = flux * uFluxToPixel * (uSigmaPsf * uSigmaPsf) / (sMaj * sMin) * uExposure * uFade;
  peak *= smoothstep(0.5, 1.5, d / aSize);
  if (peak < 3e-4) { gl_PointSize = 0.0; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float dMaj = min(sMaj, 120.0);
  gl_PointSize = clamp(dMaj * 6.0, 2.0, 360.0);
  vSize = gl_PointSize;
  vSig = vec2(dMaj, max(dMaj * sMin / sMaj, 0.7));
  vec2 dir = s1 - s0;
  vAxis = length(dir) > 1e-9 ? normalize(dir * vec2(1.0, 1.0)) : vec2(1.0, 0.0);
  vPeak = min(peak, 6e4);
  vColor = aColor;
}`;

const GLOW_FRAG = /* glsl */ `
uniform float uAspect;
varying vec3 vColor;
varying float vPeak;
varying vec2 vSig;
varying vec2 vAxis;
varying float vSize;
void main() {
  vec2 c = (gl_PointCoord - 0.5) * vSize;
  c.y = -c.y;
  vec2 ax = normalize(vec2(vAxis.x * uAspect, vAxis.y));
  float u = dot(c, ax), v = dot(c, vec2(-ax.y, ax.x));
  float q = (u * u) / (vSig.x * vSig.x) + (v * v) / (vSig.y * vSig.y);
  // bright core + extended halo (galaxies / clusters are centrally concentrated)
  float val = vPeak * (0.6 * exp(-0.5 * q) + 0.4 * exp(-0.5 * q * 9.0) * 2.5);
  if (val < 1e-4) discard;
  gl_FragColor = vec4(vColor * val, 1.0);
}`;

const SLICES = 37;            // maximum depth slices per photo (High quality); fewer on Auto/Medium/Low
export const nebulaSlices = { value: 21 };   // slices in use (set by the quality setting), shared by all cards
const CARD_VERT = /* glsl */ `
attribute float aSlice;
uniform float uDepth;          // total depth of the volume (pc)
uniform float uSlices;
varying vec2 vUv;
varying vec3 vN;
varying vec3 vPos;
varying float vZ;
void main() {
  vUv = uv;
  vZ = aSlice / (uSlices - 1.0) - 0.5;                 // -0.5 .. 0.5
  vN = normalize(mat3(modelMatrix) * vec3(0.0, 0.0, 1.0));
  vec3 p = position + vec3(0.0, 0.0, vZ * uDepth);      // model z is in pc (normal is unit length)
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vPos = wp.xyz;
  vec4 c = projectionMatrix * viewMatrix * wp;
  c.z = 0.0;
  gl_Position = c;
}`;
const CARD_FRAG = /* glsl */ `
uniform sampler2D tMap;
uniform float uScale;
uniform float uBlack;
uniform float uExposure;
uniform float uSeed;
uniform float uSpread;         // how much faint material spreads in depth (0 = flat)
uniform float uMeanLum;
uniform float uSlices;
uniform float uLodBias;        // log2(photo width / 2048): blur levels mean the same angular scale at any resolution
varying vec2 vUv;
varying vec3 vN;
varying vec3 vPos;
varying float vZ;
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n2(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y);
}
float fbm2(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * n2(p); p *= 2.07; a *= 0.5; } return s; }
float lumOf(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main() {
  vec3 c = max(texture2D(tMap, vUv).rgb - uBlack, 0.0);
  // split the photo: soft glow (gets real depth) + fine detail (filaments, fronts, stars: stays crisp)
  vec3 base = min(max(textureLod(tMap, vUv, 4.0 + uLodBias).rgb - uBlack, 0.0), c);
  vec3 detail = c - base;
  float smoothL = lumOf(max(textureLod(tMap, vUv, 5.5 + uLodBias).rgb - uBlack, 0.0)) / max(uMeanLum * 3.0, 1e-4);
  float spread = uSpread * (1.0 - 0.75 * clamp(smoothL, 0.0, 1.0));
  float d = clamp((fbm2(vUv * 3.0 + uSeed) - 0.5) * 2.0 * spread, -0.4, 0.4);
  const float SB = 0.15;
  float wb = exp(-(vZ - d) * (vZ - d) / (2.0 * SB * SB)) / (SB * 2.5066 * (uSlices - 1.0));
  // sharp detail lives on exactly ONE slice (no ghost copies); its depth follows the local gas depth
  float step1 = 1.0 / (uSlices - 1.0);
  float dd = floor(d * 0.5 / step1 + 0.5) * step1;
  float wd = abs(vZ - dd) < 0.5 * step1 ? 1.0 : 0.0;
  vec3 gas = base * wb + detail * wd;
  vec3 stars = vec3(0.0);
  vec2 e = min(vUv, 1.0 - vUv);
  float edge = smoothstep(0.0, 0.18, e.x) * smoothstep(0.0, 0.18, e.y);
  float facing = abs(dot(normalize(vPos), vN));
  float f = smoothstep(0.05, 0.3, facing);
  gl_FragColor = vec4((gas + stars) * uScale * uExposure * edge * f, 1.0);
}`;

const TYPE_COLOR = {
  G: [1.0, 0.9, 0.8], GPair: [1.0, 0.9, 0.8], GTrpl: [1.0, 0.9, 0.8], GGroup: [1.0, 0.9, 0.8],
  GCl: [1.0, 0.88, 0.7], OCl: [0.8, 0.88, 1.0], '*Ass': [0.75, 0.85, 1.0], 'Cl+N': [1.0, 0.55, 0.65],
  HII: [1.0, 0.45, 0.55], EmN: [1.0, 0.45, 0.55], Neb: [0.95, 0.6, 0.7], RfN: [0.55, 0.7, 1.0],
  PN: [0.45, 0.95, 0.85], SNR: [1.0, 0.65, 0.45],
};
const TYPE_NAMES = {
  G: 'Galaxy', GPair: 'Galaxy pair', GTrpl: 'Galaxy triplet', GGroup: 'Galaxy group', GCl: 'Globular cluster',
  OCl: 'Open star cluster', '*Ass': 'Stellar association', 'Cl+N': 'Star cluster with nebula', HII: 'HII region (star-forming nebula)',
  EmN: 'Emission nebula', Neb: 'Nebula', RfN: 'Reflection nebula', PN: 'Planetary nebula', SNR: 'Supernova remnant', DrkN: 'Dark nebula',
};
export { TYPE_NAMES };

export class DeepSky {
  constructor(ctx, engine) {
    this.ctx = ctx;
    this.engine = engine;
    this.group = new THREE.Group();
    this.objects = [];
    this.byId = new Map();
    this.cards = [];
    this._fetched = new Set();
    this.maxTextures = 24;
  }

  async load(dsoUrl, photosUrl, makeModels = null) {
    const [dsos, photos] = await Promise.all([(await fetch(dsoUrl)).json(), (await fetch(photosUrl)).json()]);
    this.objects = dsos;
    for (const o of dsos) this.byId.set(o.id, o);
    const photoDso = new Set(photos.map((p) => p.dso).filter(Boolean));
    // the largest nearby galaxies get full 3-D particle models instead of a simple glow
    this.models = makeModels ? makeModels(dsos, photoDso) : null;
    const modelled = this.models ? this.models.ids : new Set();
    if (this.models) this.group.add(this.models.group);
    this._buildGlows(dsos.filter((o) => !photoDso.has(o.id) && !modelled.has(o.id) && o.type !== 'DrkN'));
    // a galaxy rebuilt in 3-D from its photo does not also need a flat photo card
    this._buildCards(photos.filter((p) => !(p.dso && modelled.has(p.dso))));
    return this;
  }

  _buildGlows(list) {
    const n = list.length;
    const pos = new Float32Array(n * 3), size = new Float32Array(n), lum = new Float32Array(n);
    const ratio = new Float32Array(n), major = new Float32Array(n * 3), color = new Float32Array(n * 3);
    const ncp = new THREE.Vector3(-0.8676661490, -0.1980763734, 0.4559837762); // celestial pole (galactic)
    const d = new THREE.Vector3(), north = new THREE.Vector3(), east = new THREE.Vector3(), ax = new THREE.Vector3();
    list.forEach((o, i) => {
      pos.set(o.pos, i * 3);
      // physical diameter -> Gaussian sigma (the catalogued major axis spans ~±2 sigma)
      size[i] = Math.max(o.sizePc, 1e-4) / 4;
      const mag = o.vmag ?? o.bmag ?? (o.type.startsWith('G') ? 13 : 10);
      lum[i] = Math.pow(10, -0.4 * mag) * o.dist * o.dist;
      ratio[i] = o.axisRatio ?? (o.type.startsWith('G') ? 0.7 : 1);
      // major axis direction on the sky from the position angle (measured from north through east)
      d.set(o.pos[0], o.pos[1], o.pos[2]).normalize();
      north.copy(ncp).addScaledVector(d, -d.dot(ncp)).normalize();
      east.crossVectors(north, d);
      const pa = THREE.MathUtils.degToRad(o.pa ?? 0);
      ax.copy(north).multiplyScalar(Math.cos(pa)).addScaledVector(east, Math.sin(pa));
      major.set([ax.x, ax.y, ax.z], i * 3);
      let col = TYPE_COLOR[o.type] ?? [0.9, 0.9, 0.9];
      if (o.type === 'G' && o.hubble) {
        if (/^E|^S0/.test(o.hubble)) col = [1.0, 0.82, 0.62];       // old, red ellipticals / lenticulars
        else if (/^S[bcd]|^I/.test(o.hubble)) col = [0.85, 0.9, 1.0]; // late spirals & irregulars, star-forming
      }
      color.set(col, i * 3);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    g.setAttribute('aLum', new THREE.BufferAttribute(lum, 1));
    g.setAttribute('aRatio', new THREE.BufferAttribute(ratio, 1));
    g.setAttribute('aMajor', new THREE.BufferAttribute(major, 3));
    g.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
    this.glowUniforms = {
      uCamHi: { value: this.ctx.camHi }, uCamLo: { value: this.ctx.camLo }, uProj: { value: 1 },
      uFluxToPixel: this.ctx.fluxToPixel, uSigmaPsf: this.ctx.pixelSigma, uExposure: this.ctx.starExposure,
      uAspect: { value: 1 }, uFade: { value: 1 },
    };
    this.glows = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: this.glowUniforms, vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG,
      blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, transparent: true,
    }));
    this.glows.frustumCulled = false;
    this.glows.renderOrder = -2;
    this.group.add(this.glows);
  }

  _buildCards(photos) {
    const plane = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = plane.index;
    geo.attributes.position = plane.attributes.position;
    geo.attributes.uv = plane.attributes.uv;
    geo.setAttribute('aSlice', new THREE.InstancedBufferAttribute(new Float32Array([...Array(SLICES).keys()]), 1));
    geo.instanceCount = nebulaSlices.value;
    this._cardGeo = geo;
    for (const p of photos) {
      const right = new THREE.Vector3(...p.right), up = new THREE.Vector3(...p.up);
      const normal = new THREE.Vector3().crossVectors(right, up).normalize();
      const center = new THREE.Vector3(...p.pos);
      if (normal.dot(center) > 0) normal.negate();   // front face toward the Sun / Earth
      const size = Math.max(p.w, p.h);
      const uniforms = {
        tMap: { value: null }, uScale: { value: 1 }, uBlack: { value: 0 }, uExposure: this.ctx.nebulaExposure,
        uDepth: { value: size * (p.kind === 'galaxy' ? 0.1 : 0.4) },
        uSpread: { value: p.kind === 'galaxy' ? 0.15 : 1.0 },
        uSeed: { value: (p.id.charCodeAt(4) * 13 + p.id.charCodeAt(6)) % 97 },
        uMeanLum: { value: 0.1 },
        uSlices: nebulaSlices,
        uLodBias: { value: 0 },
      };
      const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
        uniforms, vertexShader: CARD_VERT, fragmentShader: CARD_FRAG,
        blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide,
      }));
      mesh.matrixAutoUpdate = false;
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = -1;
      mesh.userData.basis = new THREE.Matrix4().makeBasis(right.clone().multiplyScalar(p.w), up.clone().multiplyScalar(p.h), normal);
      this.group.add(mesh);
      this.cards.push({ photo: p, center, right, up, normal, mesh, uniforms, loaded: false, loading: false, lastSeen: 0,
        texture: null, hires: false, hiresLoading: false });
    }
  }

  _calibrate(card, tex) {
    // subtract the sky background, scale so the mean equals a typical nebular surface brightness
    const cv = document.createElement('canvas');
    cv.width = 96; cv.height = 96;
    const c2 = cv.getContext('2d', { willReadFrequently: true });
    c2.drawImage(tex.image, 0, 0, 96, 96);
    const px = c2.getImageData(0, 0, 96, 96).data;
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    const lums = [];
    for (let i = 0; i < px.length; i += 4) lums.push(0.2126 * lin(px[i]) + 0.7152 * lin(px[i + 1]) + 0.0722 * lin(px[i + 2]));
    lums.sort((a, b) => a - b);
    const black = lums[Math.floor(lums.length * 0.1)];
    let mean = 0;
    for (const l of lums) mean += Math.max(l - black, 0);
    mean /= lums.length;
    card.uniforms.uBlack.value = black;
    card.uniforms.uMeanLum.value = mean;
    card.uniforms.uScale.value = NEBULA_SB / Math.max(mean, 1e-3);
  }

  /**
   * Load a photo as a texture. The JPEG is decoded by the browser in the background
   * (createImageBitmap), so a 2k / 4k photo arriving never freezes the frame.
   */
  async _loadTex(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    const bmp = await createImageBitmap(await res.blob(), { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const tex = new THREE.Texture(bmp);
    tex.flipY = false;                      // already flipped while decoding
    tex.needsUpdate = true;
    tex.addEventListener('dispose', () => bmp.close?.());
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    return tex;
  }

  async _loadCard(card) {
    card.loading = true;
    const tex = await this._loadTex('/' + card.photo.file);
    this._calibrate(card, tex);
    card.uniforms.tMap.value = tex;
    card.uniforms.uLodBias.value = Math.log2(Math.max(tex.image.width, 1) / 2048);
    card.texture = tex;
    card.loaded = true;
    card.loading = false;
  }

  /** Swap in the 4096-px photograph while a nebula fills the view. */
  async _upgradeCard(card) {
    card.hiresLoading = true;
    try {
      const tex = await this._loadTex('/' + card.photo.hires);
      if (!card.loaded) { tex.dispose(); return; }
      card.texture?.dispose();
      card.texture = tex;
      card.uniforms.tMap.value = tex;
      card.uniforms.uLodBias.value = Math.log2(Math.max(tex.image.width, 1) / 2048);
      card.hires = true;
    } catch { /* keep the 2k version */ }
    card.hiresLoading = false;
  }

  _prefetch(file) {
    if (!file || this._fetched.has(file)) return;
    this._fetched.add(file);
    fetch('/' + file, { priority: 'low' }).then((r) => r.blob()).catch(() => this._fetched.delete(file));
  }

  _unloadCard(card) {
    card.texture?.dispose();
    card.texture = null;
    card.loaded = false;
    card.hires = false;
    card.uniforms.tMap.value = null;
    card.mesh.visible = false;
  }

  update(ctx) {
    this.models?.update(ctx);
    const proj = ctx.viewportHeight.value / (2 * Math.tan(ctx.fovRad / 2));
    if (this.glowUniforms) {
      this.glowUniforms.uProj.value = proj;
      this.glowUniforms.uAspect.value = window.innerWidth / window.innerHeight;
    }
    const cam = new THREE.Vector3(...ctx.camPc);
    const now = performance.now();
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.engine.camera.quaternion);
    if (this._cardGeo) this._cardGeo.instanceCount = nebulaSlices.value;
    let loaded = 0, hires = 0;
    for (const card of this.cards) {
      const rel = card.center.clone().sub(cam);
      const dist = rel.length();
      const size = Math.max(card.photo.w, card.photo.h);
      const sizePx = (size / dist) * proj;
      card.sizePx = sizePx;
      const inView = rel.dot(fwd) > -size;
      const want = sizePx > 18 && inView;
      // predictive prefetch: start downloading well before the photo is needed (into the browser's
      // cache), so by the time we arrive it only has to be decoded
      if (inView && sizePx > 4) this._prefetch(card.photo.file);
      if (inView && sizePx > Math.min(450, window.innerWidth * 0.25) && card.photo.hires) this._prefetch(card.photo.hires);
      if (want) card.lastSeen = now;
      if (want && !card.loaded && !card.loading) this._loadCard(card);
      if (card.loaded) loaded++;
      // high resolution only for what fills the screen; drop back when it no longer does
      // (thresholds relative to the window: 'fills most of the screen' on any display size)
      const upAt = Math.min(1200, window.innerWidth * 0.7);
      if (card.loaded && card.photo.hires && inView && sizePx > upAt && !card.hires && !card.hiresLoading) this._upgradeCard(card);
      if (card.hires && (sizePx < upAt * 0.55 || !inView)) { this._unloadCard(card); }
      if (card.hires) hires++;
      const show = card.loaded && sizePx > 6;
      card.mesh.visible = show;
      if (show) {
        card.mesh.matrix.copy(card.mesh.userData.basis);
        card.mesh.matrix.setPosition(rel.x, rel.y, rel.z);
      }
    }
    // at most 3 photos at 4096 px
    if (hires > 3) {
      this.cards.filter((c) => c.hires).sort((a, b) => a.sizePx - b.sizePx).slice(0, hires - 3).forEach((c) => this._unloadCard(c));
    }
    // texture budget: drop the least recently seen photos
    if (loaded > this.maxTextures) {
      const lru = this.cards.filter((c) => c.loaded).sort((a, b) => a.lastSeen - b.lastSeen);
      for (let i = 0; i < loaded - this.maxTextures; i++) this._unloadCard(lru[i]);
    }
  }

  /** Navigation target for a catalogue object or photo. */
  target(o, photo = null) {
    const PC = 3.0856775814913673e13;
    const pos = photo ? photo.pos : o.pos;
    const sizePc = photo ? Math.max(photo.w, photo.h) : Math.max(o.sizePc, 1e-3);
    const names = o ? [...(o.m ? [`M${o.m}`] : []), ...o.names] : photo.names;
    const name = names[0] ?? (o ? o.id : photo.title);
    return {
      name, kind: 'dso', dso: o, photo, radiusKm: sizePc * PC * 0.05,
      viewDistKm: sizePc * PC / (2 * Math.tan(0.52)) * 1.25,
      getPositionKm: (out) => out.set(pos[0] * PC, pos[1] * PC, pos[2] * PC),
    };
  }
}
