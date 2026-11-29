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

const CARD_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vN;
varying vec3 vPos;
void main() {
  vUv = uv;
  vN = normalize(mat3(modelMatrix) * vec3(0.0, 0.0, 1.0));
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vPos = wp.xyz;
  vec4 p = projectionMatrix * viewMatrix * wp;
  p.z = 0.0;
  gl_Position = p;
}`;
const CARD_FRAG = /* glsl */ `
uniform sampler2D tMap;
uniform float uScale;
uniform float uBlack;
uniform float uExposure;
uniform float uLayer;
varying vec2 vUv;
varying vec3 vN;
varying vec3 vPos;
void main() {
  vec3 c = texture2D(tMap, vUv).rgb;
  c = max(c - uBlack, 0.0);
  // soft vignette hides the rectangular edge of the photograph
  vec2 e = min(vUv, 1.0 - vUv);
  float edge = smoothstep(0.0, 0.2, e.x) * smoothstep(0.0, 0.2, e.y);
  // seen edge-on a flat photo would look wrong: fade with viewing angle
  float facing = abs(dot(normalize(vPos), vN));
  float f = smoothstep(0.15, 0.55, facing);
  // depth layers: back/front layers carry only the brighter structure (gives parallax depth)
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float w = uLayer == 0.0 ? 0.5 : 0.25 * smoothstep(0.02, 0.25, lum) / max(smoothstep(0.02, 0.25, 0.5), 1e-3);
  gl_FragColor = vec4(c * uScale * uExposure * edge * f * w, 1.0);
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
    this._buildCards(photos);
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
    for (const p of photos) {
      const right = new THREE.Vector3(...p.right), up = new THREE.Vector3(...p.up);
      const normal = new THREE.Vector3().crossVectors(right, up).normalize();
      const center = new THREE.Vector3(...p.pos);
      // facing check: make the card's front face point back toward the Sun/Earth
      if (normal.dot(center) > 0) normal.negate();
      const card = { photo: p, center, right, up, normal, layers: [], loaded: false, loading: false, lastSeen: 0, texture: null };
      const uniforms = { tMap: { value: null }, uScale: { value: 1 }, uBlack: { value: 0 }, uExposure: this.ctx.nebulaExposure };
      [-0.12, 0, 0.12].forEach((off, k) => {
        const mat = new THREE.ShaderMaterial({
          uniforms: { ...uniforms, uLayer: { value: k === 1 ? 0 : 1 } },
          vertexShader: CARD_VERT, fragmentShader: CARD_FRAG,
          blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide,
        });
        const m = new THREE.Mesh(plane, mat);
        const basis = new THREE.Matrix4().makeBasis(right.clone().multiplyScalar(p.w), up.clone().multiplyScalar(p.h), normal);
        m.userData.basis = basis;
        m.userData.offset = normal.clone().multiplyScalar(off * Math.max(p.w, p.h));
        m.matrixAutoUpdate = false;
        m.frustumCulled = false;
        m.visible = false;
        m.renderOrder = -1;
        card.layers.push(m);
        this.group.add(m);
      });
      card.uniforms = card.layers.map((l) => l.material.uniforms);
      this.cards.push(card);
    }
  }

  async _loadCard(card) {
    card.loading = true;
    const tex = await new THREE.TextureLoader().loadAsync('/' + card.photo.file);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    // calibrate: subtract the sky background, scale so the mean equals a typical nebular surface brightness
    const cv = document.createElement('canvas');
    cv.width = 96; cv.height = 96;
    const c2 = cv.getContext('2d', { willReadFrequently: true });
    c2.drawImage(tex.image, 0, 0, 96, 96);
    const px = c2.getImageData(0, 0, 96, 96).data;
    const lums = [];
    for (let i = 0; i < px.length; i += 4) {
      const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      lums.push(0.2126 * lin(px[i]) + 0.7152 * lin(px[i + 1]) + 0.0722 * lin(px[i + 2]));
    }
    lums.sort((a, b) => a - b);
    const black = lums[Math.floor(lums.length * 0.1)];
    let mean = 0;
    for (const l of lums) mean += Math.max(l - black, 0);
    mean /= lums.length;
    for (const u of card.uniforms) {
      u.tMap.value = tex;
      u.uBlack.value = black;
      u.uScale.value = NEBULA_SB / Math.max(mean, 1e-3);
    }
    card.texture = tex;
    card.loaded = true;
    card.loading = false;
  }

  _unloadCard(card) {
    card.texture?.dispose();
    card.texture = null;
    card.loaded = false;
    for (const u of card.uniforms) u.tMap.value = null;
    for (const l of card.layers) l.visible = false;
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
    let loaded = 0;
    for (const card of this.cards) {
      const rel = card.center.clone().sub(cam);
      const dist = rel.length();
      const sizePx = (Math.max(card.photo.w, card.photo.h) / dist) * proj;
      card.sizePx = sizePx;
      const inView = rel.dot(fwd) > -Math.max(card.photo.w, card.photo.h);
      const want = sizePx > 18 && inView;
      if (want) card.lastSeen = now;
      if (want && !card.loaded && !card.loading) this._loadCard(card);
      if (card.loaded) loaded++;
      const show = card.loaded && sizePx > 6;
      for (const l of card.layers) {
        l.visible = show;
        if (!show) continue;
        l.matrix.copy(l.userData.basis);
        l.matrix.setPosition(rel.x + l.userData.offset.x, rel.y + l.userData.offset.y, rel.z + l.userData.offset.z);
      }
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
