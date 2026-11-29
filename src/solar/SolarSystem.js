import * as THREE from 'three';
import { KM_PER_AU, SUN_IRRADIANCE_1AU, SUN_RADIUS_KM, SUN_TEFF } from '../core/constants.js';
import { blackbodyRGB } from '../render/blackbody.js';
import {
  ECL2GAL, planetEcliptic, keplerEcliptic, moonGeocentricEcliptic, moonOrbitNormalGal,
  orbitNormalGal, iauFrame, bodyQuaternion, IAU_ROTATION,
} from './orbits.js';
import { PLANET_VERT, PLANET_FRAG, ATMO_FRAG, RING_VERT, RING_FRAG } from './shaders.js';
import { BodySprites } from './Sprites.js';

const SUN_MASS = 1.9885e30;
const EARTH_MOON_MASS_RATIO = 81.30056;
const SURFACE_ALBEDO = { earth: 0.14 };   // Earth's texture is cloud-free; clouds are added separately

// Single-scattering parameters (scattering coefficients at the reference level, 1/km)
const ATMOSPHERES = {
  earth:   { betaR: [5.8e-3, 13.5e-3, 33.1e-3], HR: 8.0, betaM: [3e-3, 3e-3, 3e-3], HM: 1.2, g: 0.76, top: 90 },
  venus:   { betaR: [2.0e-3, 4.6e-3, 11e-3], HR: 15.9, betaM: [9e-3, 8e-3, 5e-3], HM: 6, g: 0.70, top: 90 },
  mars:    { betaR: [5.8e-5, 13.5e-5, 33.1e-5], HR: 11.1, betaM: [6e-3, 4.2e-3, 2.6e-3], HM: 11, g: 0.65, top: 70 },
  // Giants: only the thin haze above the visible cloud deck (the cloud tops themselves are the texture)
  jupiter: { betaR: [2.4e-4, 5.6e-4, 1.4e-3], HR: 27, betaM: [3e-4, 2.8e-4, 2.5e-4], HM: 27, g: 0.6, top: 160 },
  saturn:  { betaR: [1.5e-4, 3.5e-4, 8.4e-4], HR: 59, betaM: [2e-4, 1.9e-4, 1.7e-4], HM: 59, g: 0.6, top: 300 },
  uranus:  { betaR: [4e-4, 9e-4, 2.2e-3], HR: 28, betaM: [1e-4, 1e-4, 1e-4], HM: 28, g: 0.6, top: 160 },
  neptune: { betaR: [4e-4, 9e-4, 2.2e-3], HR: 20, betaM: [1e-4, 1e-4, 1e-4], HM: 20, g: 0.6, top: 120 },
  titan:   { betaR: [1e-4, 2.3e-4, 5.6e-4], HR: 40, betaM: [5e-3, 2.6e-3, 1e-3], HM: 45, g: 0.65, top: 600 },
};

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q = new THREE.Quaternion(), _m4 = new THREE.Matrix4();
const DUMMY_TEX = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
DUMMY_TEX.needsUpdate = true;

/** Lumpy / ellipsoidal body: unit sphere scaled by semi-axes and displaced by smooth noise. */
function shapedGeometry(shape, seed) {
  const g = new THREE.SphereGeometry(1, 128, 64);
  const pos = g.attributes.position;
  const v = new THREE.Vector3();
  const [ax, ay, az] = shape.axes ?? [1, 1, 1];
  const rough = shape.rough ?? 0;
  // sum of a few random low-order "bumps" = smooth, deterministic potato
  let s = seed * 9301 + 49297;
  const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280);
  const bumps = Array.from({ length: 14 }, () => ({
    d: new THREE.Vector3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1).normalize(),
    a: (rnd() * 2 - 1) * rough, w: 1.5 + rnd() * 4,
  }));
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    let r = 1;
    for (const b of bumps) r += b.a * Math.exp(-b.w * (1 - v.dot(b.d)));
    if (shape.bilobed) r *= 1 - 0.28 * Math.exp(-6 * v.x * v.x);   // waist between two lobes (67P)
    pos.setXYZ(i, v.x * r * ax, v.y * r * ay, v.z * r * az);
  }
  g.computeVertexNormals();
  return g;
}

function srgbToLinear(c) {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Load a texture and measure its mean linear colour (for albedo calibration). */
async function loadTexture(url, srgb = true) {
  const tex = await new THREE.TextureLoader().loadAsync(url);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 8;
  const img = tex.image;
  const cv = document.createElement('canvas');
  cv.width = 128; cv.height = 64;
  const c2 = cv.getContext('2d', { willReadFrequently: true });
  c2.drawImage(img, 0, 0, 128, 64);
  const d = c2.getImageData(0, 0, 128, 64).data;
  const mean = [0, 0, 0];
  let wsum = 0;
  for (let y = 0; y < 64; y++) {
    const w = Math.cos(((y + 0.5) / 64 - 0.5) * Math.PI); // area weight of equirectangular rows
    for (let x = 0; x < 128; x++) {
      const i = (y * 128 + x) * 4;
      for (let k = 0; k < 3; k++) mean[k] += (srgb ? srgbToLinear(d[i + k]) : d[i + k] / 255) * w;
      wsum += w;
    }
  }
  for (let k = 0; k < 3; k++) mean[k] /= wsum;
  tex.userData.meanColor = mean;
  tex.userData.meanLum = 0.2126 * mean[0] + 0.7152 * mean[1] + 0.0722 * mean[2];
  return tex;
}

export class Body {
  constructor(data) {
    this.data = data;
    this.name = data.name;
    this.key = data.key;
    this.kind = data.kind;
    this.radiusKm = data.radius;
    this.flat = data.flat ?? 0;
    this.albedo = data.albedo ?? 0.3;
    this.pos = new THREE.Vector3();      // heliocentric galactic km
    this.pole = new THREE.Vector3(0, 0, 1);
    this.meridian = new THREE.Vector3(1, 0, 0);
    this.parent = null;
    this.moons = [];
    this.occluders = [];
    this.tint = [1, 1, 1];
  }
  getPositionKm(out) { return out.copy(this.pos); }
}

export class SolarSystem {
  constructor(ctx, sun) {
    this.ctx = ctx;
    this.sun = sun;
    this.bodies = [];
    this.byKey = new Map();
    this.group = new THREE.Group();
    this.orbitGroup = new THREE.Group();
    this.sphere = new THREE.SphereGeometry(1, 160, 80);
    this.sunColor = new THREE.Vector3(...blackbodyRGB(SUN_TEFF));
    this.showOrbits = true;
    this.nightFill = 0.06;    // fraction of full sunlight used to keep night sides legible (visibility aid)
    this.days = 0;
  }

  async load(url, onProgress) {
    const sys = await (await fetch(url)).json();
    for (const d of sys.bodies) {
      const b = new Body(d);
      this.bodies.push(b);
      this.byKey.set(b.key, b);
    }
    for (const b of this.bodies) {
      if (b.kind === 'moon') {
        b.parent = this.byKey.get(b.data.parent);
        b.parent?.moons.push(b);
      }
    }
    // Influence radius used to "ride along" with a body when flying near it
    for (const b of this.bodies) {
      if (b.kind === 'planet') {
        b.influenceKm = b.data.elements.a * KM_PER_AU * Math.cbrt(b.data.mass / (3 * SUN_MASS));
      } else if (b.kind === 'dwarf') {
        b.influenceKm = 2e5;
      } else {
        b.influenceKm = Math.max(30 * b.radiusKm, 2000);
      }
    }
    // Eclipse occluders: a planet is shadowed by its 4 largest moons, a moon by its planet
    for (const b of this.bodies) {
      if (b.moons.length) b.occluders = [...b.moons].sort((x, y) => y.radiusKm - x.radiusKm).slice(0, 4);
      if (b.parent) b.occluders = [b.parent];
    }
    for (const b of this.bodies) {
      b.shineSource = b.parent ?? (b.moons.length ? [...b.moons].sort((x, y) => y.radiusKm - x.radiusKm)[0] : null);
    }
    const charon = this.byKey.get('charon'), pluto = this.byKey.get('pluto');
    if (charon && pluto) {
      charon.parent = pluto; pluto.moons.push(charon); pluto.occluders = [charon]; charon.occluders = [pluto];
      charon.shineSource = pluto; pluto.shineSource = charon;
    }

    // Textures (all in parallel)
    const jobs = [];
    let done = 0;
    const tick = () => onProgress?.(++done / jobs.length);
    for (const b of this.bodies) {
      const t = b.data.textures ?? {};
      b.tex = {};
      for (const [slot, path] of Object.entries(t)) {
        const srgb = !['normal', 'specular', 'clouds'].includes(slot);
        jobs.push(loadTexture('/' + path, srgb).then((tx) => { b.tex[slot] = tx; tick(); }));
      }
    }
    await Promise.all(jobs);

    for (const b of this.bodies) this._buildBody(b);
    this.sprites = new BodySprites(this.ctx, this.bodies.length);
    this._buildOrbits();
    this.update(this.ctx, 0);
    return this;
  }

  _buildBody(b) {
    const map = b.tex.map;
    let albedoScale, color;
    if (map) {
      const target = SURFACE_ALBEDO[b.key] ?? b.albedo;
      albedoScale = target / Math.max(map.userData.meanLum, 1e-3);
      const m = map.userData.meanColor, l = map.userData.meanLum;
      b.tint = [m[0] / l, m[1] / l, m[2] / l];
      color = new THREE.Vector3(1, 1, 1);
    } else {
      const c = b.data.color ?? [0.6, 0.6, 0.6];
      const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      b.tint = c.map((x) => x / l);
      color = new THREE.Vector3(...b.tint);
      albedoScale = b.albedo;
    }
    const atm = ATMOSPHERES[b.key];
    const ring = b.data.ring && b.tex.ring ? b.data.ring : null;
    const u = {
      uCamRel: { value: new THREE.Vector3() },
      uSunDir: { value: new THREE.Vector3() },
      uSunRel: { value: new THREE.Vector3() },
      uSunRadius: { value: SUN_RADIUS_KM },
      uIrradiance: { value: 1 },
      uSunColor: { value: this.sunColor },
      tMap: { value: map ?? DUMMY_TEX },
      uHasMap: { value: map ? 1 : 0 },
      uColor: { value: color },
      uAlbedoScale: { value: albedoScale },
      uAirless: { value: atm || b.kind === 'planet' && b.key !== 'mercury' ? 0 : 1 },
      uIsEarth: { value: b.key === 'earth' ? 1 : 0 },
      tNight: { value: b.tex.night ?? DUMMY_TEX },
      tClouds: { value: b.tex.clouds ?? DUMMY_TEX },
      tSpec: { value: b.tex.specular ?? DUMMY_TEX },
      uNightRadiance: { value: 0 },
      uCloudShift: { value: 0 },
      uHasRing: { value: ring ? 1 : 0 },
      tRing: { value: b.tex.ring ?? DUMMY_TEX },
      uRingInner: { value: ring?.inner ?? 0 },
      uRingOuter: { value: ring?.outer ?? 0 },
      uRingNormal: { value: b.pole },
      uOcc: { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0, 0, 0, 0)) },
      uOccCount: { value: 0 },
      uHasAtm: { value: atm ? 1 : 0 },
      uPlanetR: { value: b.radiusKm },
      uAtmR: { value: b.radiusKm + (atm?.top ?? 0) },
      uBetaR: { value: new THREE.Vector3(...(atm?.betaR ?? [0, 0, 0])) },
      uHR: { value: atm?.HR ?? 1 },
      uBetaM: { value: new THREE.Vector3(...(atm?.betaM ?? [0, 0, 0])) },
      uHM: { value: atm?.HM ?? 1 },
      uMieG: { value: atm?.g ?? 0.7 },
      uShineDir: { value: new THREE.Vector3(1, 0, 0) },
      uShineIrr: { value: 0 },
      uFill: { value: 0 },
      uSeed: { value: [...b.key].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 1000, 7) / 97.0 },
      uWorldToObj: { value: new THREE.Matrix3() },
    };
    b.uniforms = u;
    const geom = b.data.shape ? shapedGeometry(b.data.shape, u.uSeed.value * 97) : this.sphere;
    b.mesh = new THREE.Mesh(geom, new THREE.ShaderMaterial({ uniforms: u, vertexShader: PLANET_VERT, fragmentShader: PLANET_FRAG }));
    b.mesh.frustumCulled = false;
    b.mesh.scale.set(b.radiusKm, b.radiusKm * (1 - b.flat), b.radiusKm);
    b.mesh.userData.body = b;
    this.group.add(b.mesh);

    if (atm) {
      const am = new THREE.ShaderMaterial({
        uniforms: u, vertexShader: PLANET_VERT, fragmentShader: ATMO_FRAG,
        side: THREE.BackSide, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
      });
      b.atmMesh = new THREE.Mesh(this.sphere, am);
      b.atmMesh.frustumCulled = false;
      const R = b.radiusKm + atm.top;
      b.atmMesh.scale.set(R, R, R);
      this.group.add(b.atmMesh);
    }
    if (ring) {
      const g = new THREE.RingGeometry(ring.inner, ring.outer, 256, 1);
      g.rotateX(-Math.PI / 2); // into the equatorial (local XZ) plane
      b.ringUniforms = {
        tRing: { value: b.tex.ring },
        uInner: { value: ring.inner }, uOuter: { value: ring.outer },
        uNormal: { value: b.pole }, uSunDir: u.uSunDir, uCamRel: u.uCamRel,
        uIrradiance: u.uIrradiance, uSunColor: u.uSunColor, uPlanetR: { value: b.radiusKm },
        uOpacity: { value: ring.opacity ?? 1 }, uTint: { value: new THREE.Vector3(1, 1, 1) },
      };
      b.ringMesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
        uniforms: b.ringUniforms, vertexShader: RING_VERT, fragmentShader: RING_FRAG,
        side: THREE.DoubleSide, transparent: true, depthWrite: false,
      }));
      b.ringMesh.frustumCulled = false;
      this.group.add(b.ringMesh);
    }
  }

  _buildOrbits() {
    const mat = (rgb, op) => new THREE.LineBasicMaterial({ color: new THREE.Color(...rgb), transparent: true, opacity: op, depthWrite: false });
    const N = 512;
    for (const b of this.bodies) {
      const pts = new Float32Array(N * 3);
      if (b.kind === 'planet') {
        const el = b.data.elements;
        for (let i = 0; i < N; i++) {
          const M = (i / N) * 360;
          // sample the current ellipse: same elements, varying mean anomaly
          const k = { a: el.a, e: el.e, i: el.i, node: el.node, peri: el.lperi - el.node, M0: M, epoch: 0, n: 0 };
          keplerEcliptic(k, 0, _v).applyMatrix3(ECL2GAL).multiplyScalar(KM_PER_AU);
          pts.set([_v.x, _v.y, _v.z], i * 3);
        }
      } else if (b.data.kepler) {
        const k = b.data.kepler;
        const scale = b.kind === 'moon' ? 1 : KM_PER_AU;
        for (let i = 0; i < N; i++) {
          // sample by eccentric anomaly for even spacing on very eccentric comet orbits
          const E = (i / N) * 2 * Math.PI;
          const M = (E - k.e * Math.sin(E)) * 180 / Math.PI;
          keplerEcliptic({ ...k, M0: M, epoch: 0, n: 0 }, 0, _v).applyMatrix3(ECL2GAL).multiplyScalar(scale);
          pts.set([_v.x, _v.y, _v.z], i * 3);
        }
      } else continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pts, 3));
      const color = b.kind === 'planet' ? [0.22, 0.32, 0.5] : b.kind === 'moon' ? [0.3, 0.3, 0.32] : b.kind === 'comet' ? [0.2, 0.4, 0.4] : [0.35, 0.28, 0.2];
      b.orbit = new THREE.LineLoop(g, mat(color, b.kind === 'planet' ? 0.4 : b.kind === 'moon' ? 0.12 : 0.25));
      b.orbit.frustumCulled = false;
      this.orbitGroup.add(b.orbit);
    }
  }

  /** Positions of everything at simulation day d (since J2000), heliocentric galactic km. */
  computePositions(d) {
    const moonRel = moonGeocentricEcliptic(d, new THREE.Vector3()).applyMatrix3(ECL2GAL);
    for (const b of this.bodies) {
      if (b.kind === 'planet') {
        planetEcliptic(b.data, d, b.pos).applyMatrix3(ECL2GAL).multiplyScalar(KM_PER_AU);
        if (b.key === 'earth') b.pos.addScaledVector(moonRel, -1 / (1 + EARTH_MOON_MASS_RATIO)); // EMB -> Earth
      } else if (b.kind !== 'moon' && b.data.kepler) {
        keplerEcliptic(b.data.kepler, d, b.pos).applyMatrix3(ECL2GAL).multiplyScalar(KM_PER_AU);
      }
    }
    for (const b of this.bodies) {
      if (b.kind !== 'moon' || !b.parent) continue;
      if (b.key === 'moon') b.relPos = moonRel.clone();
      else if (b.data.kepler) b.relPos = keplerEcliptic(b.data.kepler, d, new THREE.Vector3()).applyMatrix3(ECL2GAL);
      else b.relPos = new THREE.Vector3(b.data.moon.a, 0, 0);
      b.pos.copy(b.parent.pos).add(b.relPos);
    }
  }

  _orient(b, d) {
    const rot = IAU_ROTATION[b.key];
    if (rot && b.data.poleRA !== undefined) {
      iauFrame(b.data.poleRA, b.data.poleDec, rot[0] + rot[1] * d, b.pole, b.meridian);
    } else if (b.parent) {
      // synchronous rotation: longitude 0 faces the parent, pole = orbit normal
      if (b.key === 'moon') moonOrbitNormalGal(d, b.pole);
      else if (b.data.kepler) orbitNormalGal(b.data.kepler.i, b.data.kepler.node, b.pole);
      _v.copy(b.parent.pos).sub(b.pos).normalize();
      b.meridian.copy(_v).addScaledVector(b.pole, -_v.dot(b.pole)).normalize();
    } else {
      orbitNormalGal(0, 0, b.pole);
      b.meridian.set(1, 0, 0).addScaledVector(b.pole, -b.pole.x).normalize();
    }
    bodyQuaternion(b.pole, b.meridian, _q);
    b.mesh.quaternion.copy(_q);
    if (b.atmMesh) b.atmMesh.quaternion.copy(_q);
    if (b.ringMesh) b.ringMesh.quaternion.copy(_q);
  }

  update(ctx, dtDays) {
    const d = ctx.days ?? 0;
    this.days = d;
    this.computePositions(d);
    const cx = ctx.camKm[0], cy = ctx.camKm[1], cz = ctx.camKm[2];
    const cam = _v2.set(cx, cy, cz);
    const E = ctx.exposure.value;
    const vh = ctx.viewportHeight.value, fov = ctx.fovRad;

    // The Sun's orientation (IAU) and position
    const sunRot = IAU_ROTATION.sun;
    const sunPole = new THREE.Vector3(), sunMer = new THREE.Vector3();
    iauFrame(286.13, 63.87, sunRot[0] + sunRot[1] * d, sunPole, sunMer);
    bodyQuaternion(sunPole, sunMer, this.sun.mesh.quaternion);

    let n = 0;
    for (const b of this.bodies) {
      const u = b.uniforms;
      const rx = b.pos.x - cx, ry = b.pos.y - cy, rz = b.pos.z - cz;
      b.mesh.position.set(rx, ry, rz);
      b.atmMesh?.position.set(rx, ry, rz);
      b.ringMesh?.position.set(rx, ry, rz);
      this._orient(b, d);

      const rSun = b.pos.length();
      const rAU = rSun / KM_PER_AU;
      const irr = SUN_IRRADIANCE_1AU / (rAU * rAU);
      u.uIrradiance.value = irr * E;
      u.uSunRel.value.copy(b.pos).negate();
      u.uSunDir.value.copy(b.pos).negate().divideScalar(rSun);
      u.uCamRel.value.set(-rx, -ry, -rz);
      if (b.key === 'earth') u.uNightRadiance.value = 2500 * E;
      u.uFill.value = irr * E * this.nightFill / Math.PI;
      u.uWorldToObj.value.setFromMatrix4(_m4.makeRotationFromQuaternion(b.mesh.quaternion)).transpose();
      // planetshine: light reflected by the secondary source toward this body (Lambert sphere)
      const src = b.shineSource;
      if (src) {
        _v.subVectors(src.pos, b.pos);
        const dS = _v.length();
        u.uShineDir.value.copy(_v).divideScalar(dS);
        const rS = src.pos.length();
        const cosA = THREE.MathUtils.clamp((-src.pos.x * -_v.x + -src.pos.y * -_v.y + -src.pos.z * -_v.z) / (rS * dS), -1, 1);
        const a = Math.acos(cosA);
        const phase = (Math.sin(a) + (Math.PI - a) * Math.cos(a)) / Math.PI;
        const irrS = SUN_IRRADIANCE_1AU / Math.pow(rS / KM_PER_AU, 2);
        u.uShineIrr.value = irrS * (2 / 3) * src.albedo * Math.pow(src.radiusKm / dS, 2) * phase * E;
      }
      u.uOccCount.value = b.occluders.length;
      b.occluders.forEach((o, k) => {
        u.uOcc.value[k].set(o.pos.x - b.pos.x, o.pos.y - b.pos.y, o.pos.z - b.pos.z, o.radiusKm);
      });

      // Point-of-light contribution while the disc is unresolved
      const dist = Math.hypot(rx, ry, rz);
      const discPx = (b.radiusKm / dist) / fov * vh;
      b.discPx = discPx;
      b.distKm = dist;
      const w = 1 - THREE.MathUtils.smoothstep(discPx, 0.6, 2.5);
      if (w > 0) {
        const cosA = (-b.pos.x * -rx + -b.pos.y * -ry + -b.pos.z * -rz) / (rSun * dist);
        const alpha = Math.acos(THREE.MathUtils.clamp(cosA, -1, 1));
        const phase = (Math.sin(alpha) + (Math.PI - alpha) * Math.cos(alpha)) / Math.PI;
        const p = (2 / 3) * b.albedo * (b.ringMesh ? 1.4 : 1);
        const flux = irr * p * Math.pow(b.radiusKm / dist, 2) * phase * w;
        const sc = this.sunColor;
        this.sprites.set(n++, rx, ry, rz, flux, [sc.x * b.tint[0], sc.y * b.tint[1], sc.z * b.tint[2]]);
      }
      b.mesh.visible = discPx > 0.25;
      if (b.atmMesh) b.atmMesh.visible = discPx > 0.5;
      if (b.ringMesh) b.ringMesh.visible = discPx > 0.25;

      if (b.orbit) {
        const anchor = b.parent ?? null;
        if (anchor) b.orbit.position.set(anchor.pos.x - cx, anchor.pos.y - cy, anchor.pos.z - cz);
        else b.orbit.position.set(-cx, -cy, -cz);
        // moon orbits only when the parent is close enough for them to be legible
        const ref = anchor ? Math.hypot(anchor.pos.x - cx, anchor.pos.y - cy, anchor.pos.z - cz) : 0;
        const scale = anchor ? (b.data.kepler?.a ?? 1e5) : 0;
        const minor = b.kind === 'dwarf' || b.kind === 'comet';
        b.orbit.visible = this.showOrbits && (!anchor || ref < scale * 60) && (!minor || this.focus === b);
      }
    }
    this.sprites.commit(n);
  }

  /** Nearest body surface to a point (km). */
  nearest(pos) {
    let best = Infinity, bb = null;
    for (const b of this.bodies) {
      const d = pos.distanceTo(b.pos) - b.radiusKm;
      if (d < best) { best = d; bb = b; }
    }
    return { distKm: Math.max(best, 0), name: bb?.name ?? '', body: bb };
  }
}
