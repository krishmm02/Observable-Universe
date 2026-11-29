import * as THREE from 'three';
import { KM_PER_AU, KM_PER_PC, SUN_RADIUS_KM, SUN_RADIANCE, SUN_IRRADIANCE_1AU } from '../core/constants.js';
import { blackbodyRGB } from '../render/blackbody.js';

/**
 * Confirmed exoplanets (NASA Exoplanet Archive, Planetary Systems Composite Parameters).
 *
 *  Far away: host stars that are not already in the HYG catalogue are drawn as stars.
 *  Close by: the nearest system "switches on" — host star as a real sphere (Sun renderer),
 *  planets on Keplerian orbits (measured period / semi-major axis / eccentricity / inclination),
 *  orbit lines and labels.
 *
 *  Missing values are filled from standard relations:
 *    radius from mass — Chen & Kipping 2017 (rocky M^0.279, Neptunian 0.80 M^0.589, Jovian ~13 R⊕)
 *    a from period    — Kepler's third law with the stellar mass
 *    T_eq             — 278.6 K · L^1/4 · a^-1/2 (Bond albedo 0.3, full redistribution)
 *  Orbit orientation: inclination is measured relative to the sky as seen from Earth (transiting
 *  planets really are edge-on to us); the node angle and the current orbital phase are unknown,
 *  so they are set deterministically from the planet's name.
 *  Appearance (no exoplanet has been imaged in detail) follows physics: Sudarsky classes for
 *  giants by temperature, ice giants / sub-Neptunes by size, rocky worlds by temperature.
 */
const EARTH_R_KM = 6371;
const JUP_R_KM = 69911;

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
}

export function estimateRadius(massE) {
  if (!massE) return 1;
  if (massE < 2) return Math.pow(massE, 0.279);
  if (massE < 130) return 0.80 * Math.pow(massE, 0.589);
  return 12.5 * Math.pow(massE / 318, -0.04);
}

/** Physics-based look: class name, base colours and shader mode. */
export function classify(p) {
  const R = p.R, T = p.teq;
  if (R >= 6) {
    if (T < 150) return { cls: 'Sudarsky class I — ammonia-cloud gas giant (Jupiter-like)', mode: 0, c1: [0.85, 0.72, 0.55], c2: [0.62, 0.42, 0.28] };
    if (T < 350) return { cls: 'Sudarsky class II — water-cloud gas giant (bright white)', mode: 0, c1: [0.95, 0.95, 0.92], c2: [0.78, 0.8, 0.82] };
    if (T < 800) return { cls: 'Sudarsky class III — cloudless gas giant (deep blue)', mode: 0, c1: [0.32, 0.46, 0.78], c2: [0.18, 0.28, 0.6] };
    if (T < 1400) return { cls: 'Sudarsky class IV — alkali-metal gas giant (dark, hot Jupiter)', mode: 0, c1: [0.28, 0.24, 0.26], c2: [0.16, 0.12, 0.14] };
    return { cls: 'Sudarsky class V — silicate-cloud hot Jupiter (glowing)', mode: 0, c1: [0.45, 0.34, 0.3], c2: [0.25, 0.16, 0.14] };
  }
  if (R >= 2.0) {
    if (T > 900) return { cls: 'Hot sub-Neptune / Neptune (hazy, puffy)', mode: 1, c1: [0.7, 0.62, 0.55], c2: [0.55, 0.45, 0.42] };
    if (R >= 4) return { cls: 'Neptune-like ice giant', mode: 1, c1: [0.42, 0.62, 0.92], c2: [0.3, 0.48, 0.82] };
    return { cls: 'Sub-Neptune (thick hydrogen/water envelope)', mode: 1, c1: [0.62, 0.78, 0.86], c2: [0.48, 0.64, 0.74] };
  }
  if (T > 1300) return { cls: 'Lava world (molten surface)', mode: 2, c1: [0.18, 0.15, 0.14], c2: [0.08, 0.07, 0.07] };
  if (T > 330) return { cls: 'Hot rocky planet (barren / Venus-like)', mode: 3, c1: [0.62, 0.54, 0.46], c2: [0.42, 0.36, 0.32] };
  if (T > 180) return { cls: 'Temperate rocky planet — possible ocean world (habitable-zone temperature)', mode: 4, c1: [0.16, 0.32, 0.55], c2: [0.42, 0.4, 0.3] };
  return { cls: 'Cold rocky / icy planet', mode: 5, c1: [0.86, 0.9, 0.95], c2: [0.62, 0.68, 0.76] };
}

const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vN;
varying vec3 vObj;
varying vec3 vLocal;
void main() {
  vObj = position;
  vLocal = mat3(modelMatrix) * position;
  vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`;
const FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uLightDir;
uniform vec3 uCamRel;
uniform float uIrr;           // host-star irradiance × exposure
uniform vec3 uStarColor;
uniform vec3 uC1;
uniform vec3 uC2;
uniform int uMode;
uniform float uSeed;
uniform float uThermal;       // night-side thermal emission × exposure (hot planets)
uniform vec3 uThermalColor;
uniform float uFill;
uniform float uTime;
varying vec3 vN;
varying vec3 vObj;
varying vec3 vLocal;
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * vnoise(p); p *= 2.03; a *= 0.5; } return s; }
void main() {
  #include <logdepthbuf_fragment>
  vec3 N = normalize(vN);
  vec3 L = uLightDir;
  vec3 V = normalize(uCamRel - vLocal);
  vec3 p = normalize(vObj);
  float lat = p.y;
  vec3 q = p * 3.0 + uSeed;
  vec3 alb;
  float glowMask = 0.0;
  if (uMode == 0) {            // gas giant: zonal bands with turbulent edges
    float w = fbm(vec3(p.x * 2.0, lat * 1.0, p.z * 2.0) + uSeed) * 0.35;
    float bands = sin((lat + w * 0.25) * (14.0 + uSeed * 3.0)) * 0.5 + 0.5;
    alb = mix(uC2, uC1, bands) * (0.85 + 0.3 * fbm(q * 4.0));
  } else if (uMode == 1) {     // ice giant / sub-Neptune: soft banding, haze
    float bands = sin(lat * 9.0 + fbm(q) * 1.5) * 0.5 + 0.5;
    alb = mix(uC2, uC1, 0.5 + 0.5 * bands) * (0.92 + 0.12 * fbm(q * 3.0));
  } else if (uMode == 2) {     // lava world: dark crust, glowing cracks
    float n = fbm(q * 3.0);
    float crack = 1.0 - smoothstep(0.02, 0.08, abs(n - 0.5));
    alb = mix(uC2, uC1, fbm(q * 6.0));
    glowMask = crack;
  } else if (uMode == 3) {     // barren hot rock
    alb = mix(uC2, uC1, fbm(q * 4.0)) * (0.8 + 0.4 * fbm(q * 16.0));
  } else if (uMode == 4) {     // possible ocean world: seas, land, ice caps, clouds
    float land = smoothstep(0.52, 0.56, fbm(q * 1.6));
    alb = mix(uC1, uC2, land);
    alb = mix(alb, vec3(0.9), smoothstep(0.72, 0.85, abs(lat)));
    float cloud = smoothstep(0.5, 0.75, fbm(q * 2.5 + vec3(uTime * 0.002, 0.0, 0.0)));
    alb = mix(alb, vec3(0.85), cloud * 0.8);
  } else {                     // icy
    alb = mix(uC2, uC1, fbm(q * 5.0));
  }
  float mu0 = max(dot(N, L), 0.0);
  vec3 col = alb * uStarColor * uIrr * mu0 / PI;
  col += alb * uFill * (0.35 + 0.65 * max(dot(N, V), 0.0));
  // atmosphere limb glow for planets with envelopes
  if (uMode <= 1) {
    float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
    col += uC1 * uStarColor * uIrr * rim * smoothstep(-0.2, 0.3, dot(N, L)) * 0.08;
  }
  // thermal emission from hot planets: glowing night side / lava cracks
  float night = 1.0 - smoothstep(-0.1, 0.25, dot(N, L));
  col += uThermalColor * uThermal * (uMode == 2 ? (0.25 + glowMask * 3.0) : night * 0.6 + 0.15);
  gl_FragColor = vec4(min(col, vec3(6e4)), 1.0);
}`;

export class ExoSystems {
  constructor(ctx, engine) {
    this.ctx = ctx;
    this.engine = engine;
    this.systems = [];
    this.byHost = new Map();
    this.active = null;
    this.group = new THREE.Group();          // near scene (km)
    this.sphere = new THREE.SphereGeometry(1, 96, 48);
    this.planetTargets = new Map();
  }

  async load(url, hostStar) {
    this.systems = await (await fetch(url)).json();
    this.hostStar = hostStar;
    for (const s of this.systems) {
      this.byHost.set(s.host, s);
      s.posKm = new THREE.Vector3(s.pos[0] * KM_PER_PC, s.pos[1] * KM_PER_PC, s.pos[2] * KM_PER_PC);
      const mStar = s.mass ?? 1, lum = s.lum ?? Math.pow(s.teff && s.radius ? (s.radius * s.radius * Math.pow(s.teff / 5772, 4)) : 1, 1);
      s.lumEst = lum;
      let amax = 0;
      for (const p of s.planets) {
        p.host = s;
        p.R = p.radius ?? estimateRadius(p.mass);
        p.radiusEstimated = p.radius == null;
        p.aAU = p.a ?? (p.period ? Math.cbrt(mStar * Math.pow(p.period / 365.25, 2)) : 0.05);
        p.teqEst = p.teq ?? 278.6 * Math.pow(lum, 0.25) / Math.sqrt(p.aAU);
        p.teq = p.teqEst;
        p.look = classify(p);
        p.ecc = Math.min(p.e ?? 0, 0.95);
        amax = Math.max(amax, p.aAU * (1 + p.ecc));
      }
      s.amaxAU = Math.max(amax, 0.01);
      s.radiusKm = (s.radius ?? 1) * SUN_RADIUS_KM;
    }
    this._buildHostSprites();
    return this;
  }

  /** Hosts beyond ~100 pc are mostly missing from the HYG catalogue: draw them as stars too. */
  _buildHostSprites() {
    const far = this.systems.filter((s) => s.dist > 100);
    far.forEach((s, i) => { s.spriteIndex = i; });
    const n = far.length;
    const pos = new Float32Array(n * 3), vel = new Float32Array(n * 3), mag = new Float32Array(n), col = new Float32Array(n * 3);
    far.forEach((s, i) => {
      pos.set(s.pos, i * 3);
      const absMag = s.vmag != null ? s.vmag - 5 * Math.log10(s.dist) + 5 : 4.83 - 2.5 * Math.log10(s.lumEst);
      mag[i] = absMag;
      col.set(blackbodyRGB(s.teff ?? 5600), i * 3);
    });
    this.hostSpriteData = { pos, vel, mag, col, count: n };
  }

  /** Called by main with the star-field shader material, so host sprites share the star optics. */
  makeHostSprites(starMaterial) {
    const d = this.hostSpriteData;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3));
    g.setAttribute('velocity', new THREE.BufferAttribute(d.vel, 3));
    g.setAttribute('absMag', new THREE.BufferAttribute(d.mag, 1));
    g.setAttribute('starColor', new THREE.BufferAttribute(d.col, 3));
    const pts = new THREE.Points(g, starMaterial);
    pts.frustumCulled = false;
    pts.renderOrder = 1;
    this.hostSprites = pts;
    return pts;
  }

  nearest(posKm) {
    let best = Infinity, bs = null;
    for (const s of this.systems) {
      const d = posKm.distanceTo(s.posKm);
      if (d < best) { best = d; bs = s; }
    }
    return { system: bs, distKm: best };
  }

  _activate(s) {
    this._deactivate();
    this.active = s;
    const teff = s.teff ?? 5600;
    const R = s.radiusKm;
    const L = s.lumEst;
    this.hostStar.setStar({ name: s.host, teff, radiusKm: R, radiance: SUN_RADIANCE * L / Math.pow(R / SUN_RADIUS_KM, 2) });
    this.hostStar.positionKm.copy(s.posKm);
    this.hostStar.enabled = true;
    this._setSpriteMag(s, 99);                     // the sphere replaces the (coarse) sprite
    const starColor = new THREE.Vector3(...blackbodyRGB(teff));
    s.meshes = [];
    for (const p of s.planets) {
      const h = hash(p.name);
      const look = p.look;
      const u = {
        uLightDir: { value: new THREE.Vector3() }, uCamRel: { value: new THREE.Vector3() },
        uIrr: { value: 0 }, uStarColor: { value: starColor },
        uC1: { value: new THREE.Vector3(...look.c1) }, uC2: { value: new THREE.Vector3(...look.c2) },
        uMode: { value: look.mode }, uSeed: { value: h * 10 },
        uThermal: { value: 0 }, uThermalColor: { value: new THREE.Vector3(...blackbodyRGB(Math.max(p.teq, 1000))) },
        uFill: { value: 0 }, uTime: { value: 0 },
      };
      const mesh = new THREE.Mesh(this.sphere, new THREE.ShaderMaterial({ uniforms: u, vertexShader: VERT, fragmentShader: FRAG }));
      const rKm = p.R * EARTH_R_KM;
      mesh.scale.setScalar(rKm);
      mesh.frustumCulled = false;
      // orbit orientation: inclination to the sky plane as seen from Earth; node angle from the name
      const los = s.posKm.clone().normalize();                     // Earth -> star
      const ref = Math.abs(los.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
      const s1 = new THREE.Vector3().crossVectors(los, ref).normalize();
      const s2 = new THREE.Vector3().crossVectors(los, s1);
      // planets of one system share (nearly) one orbital plane — e.g. all 7 TRAPPIST-1 planets transit
      const node = hash(s.host) * Math.PI * 2 + (hash(p.name + 'n') - 0.5) * 0.04;
      const inSky = s1.clone().multiplyScalar(Math.cos(node)).addScaledVector(s2, Math.sin(node));
      // unknown inclination: use the system's (shared) random inclination
      const inc = THREE.MathUtils.degToRad(p.inc ?? (Math.acos(2 * hash(s.host + 'i') - 1) * 180 / Math.PI));
      const normal = los.clone().negate().multiplyScalar(Math.cos(inc)).addScaledVector(new THREE.Vector3().crossVectors(los, inSky), Math.sin(inc)).normalize();
      const ex = inSky.clone();                                    // line of nodes
      const ey = new THREE.Vector3().crossVectors(normal, ex);
      const peri = hash(p.name + 'w') * Math.PI * 2;
      p.orbit = { ex, ey, normal, peri, M0: hash(p.name + 'M') * Math.PI * 2 };
      p.rKm = rKm;
      // orbit line
      const pts = new Float32Array(256 * 3);
      for (let k = 0; k < 256; k++) {
        const E = (k / 256) * Math.PI * 2;
        const v = this._orbitPoint(p, E, new THREE.Vector3());
        pts.set([v.x, v.y, v.z], k * 3);
      }
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.BufferAttribute(pts, 3));
      const line = new THREE.LineLoop(lg, new THREE.LineBasicMaterial({ color: new THREE.Color(0.25, 0.55, 0.5), transparent: true, opacity: 0.45, depthWrite: false }));
      line.frustumCulled = false;
      this.group.add(mesh, line);
      s.meshes.push({ p, mesh, line, u, posKm: new THREE.Vector3() });
    }
    this.onActivate?.(s);
  }

  _deactivate() {
    const s = this.active;
    if (!s) return;
    for (const m of s.meshes) {
      this.group.remove(m.mesh, m.line);
      m.mesh.material.dispose(); m.line.geometry.dispose(); m.line.material.dispose();
    }
    s.meshes = null;
    this.hostStar.enabled = false;
    this._setSpriteMag(s, null);
    this.active = null;
    this.onDeactivate?.(s);
  }

  _setSpriteMag(s, mag) {
    if (s.spriteIndex == null || !this.hostSprites) return;
    const a = this.hostSprites.geometry.attributes.absMag;
    if (mag == null) { if (s._savedMag != null) a.array[s.spriteIndex] = s._savedMag; }
    else { s._savedMag = a.array[s.spriteIndex]; a.array[s.spriteIndex] = mag; }
    a.needsUpdate = true;
  }

  /** Position on the orbit (km, relative to the star) at eccentric anomaly E. */
  _orbitPoint(p, E, out) {
    const a = p.aAU * KM_PER_AU, e = p.ecc;
    const x = a * (Math.cos(E) - e), y = a * Math.sqrt(1 - e * e) * Math.sin(E);
    const c = Math.cos(p.orbit.peri), sn = Math.sin(p.orbit.peri);
    const X = x * c - y * sn, Y = x * sn + y * c;
    return out.copy(p.orbit.ex).multiplyScalar(X).addScaledVector(p.orbit.ey, Y);
  }

  planetPositionKm(p, days, out) {
    const s = p.host;
    const period = p.period ?? 365.25 * Math.sqrt(Math.pow(p.aAU, 3) / (s.mass ?? 1));
    let M = p.orbit.M0 + (2 * Math.PI * days) / period;
    M = ((M % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    let E = M;
    for (let k = 0; k < 12; k++) E -= (E - p.ecc * Math.sin(E) - M) / (1 - p.ecc * Math.cos(E));
    return this._orbitPoint(p, E, out).add(s.posKm);
  }

  /** Navigation target for a planet (position follows the orbit; the system activates on approach). */
  planetTarget(p) {
    if (!this.planetTargets.has(p.name)) {
      const self = this;
      this.planetTargets.set(p.name, {
        name: p.name, kind: 'exoplanet', planet: p,
        get radiusKm() { return p.R * EARTH_R_KM; },
        getPositionKm(out) {
          if (!p.orbit) return out.copy(p.host.posKm);
          return self.planetPositionKm(p, self.ctx.days ?? 0, out);
        },
      });
    }
    return this.planetTargets.get(p.name);
  }

  hostTarget(s) {
    return {
      name: s.host, kind: 'exohost', system: s, radiusKm: s.radiusKm,
      viewDistKm: Math.max(s.amaxAU * KM_PER_AU * 2.2, s.radiusKm * 12),
      getPositionKm: (out) => out.copy(s.posKm),
    };
  }

  update(ctx) {
    const cam = new THREE.Vector3(ctx.camKm[0], ctx.camKm[1], ctx.camKm[2]);
    this._t = (this._t ?? 0) + ctx.dt;
    if (this._t > 0.3 || !this._init) {
      this._t = 0; this._init = true;
      const { system, distKm } = this.nearest(cam);
      this.nearestSystem = system;
      this.nearestDistKm = distKm;
      const enter = Math.max(system.amaxAU * KM_PER_AU * 60, 0.02 * KM_PER_PC);
      if (distKm < enter && this.active !== system) this._activate(system);
      else if (this.active && cam.distanceTo(this.active.posKm) > Math.max(this.active.amaxAU * KM_PER_AU * 80, 0.03 * KM_PER_PC)) this._deactivate();
    }
    const s = this.active;
    if (!s) return;
    const E = ctx.exposure.value;
    const fill = (this.nightFill ?? 0.06);
    for (const m of s.meshes) {
      const p = m.p;
      this.planetPositionKm(p, ctx.days ?? 0, m.posKm);
      const rx = m.posKm.x - cam.x, ry = m.posKm.y - cam.y, rz = m.posKm.z - cam.z;
      m.mesh.position.set(rx, ry, rz);
      m.line.position.set(s.posKm.x - cam.x, s.posKm.y - cam.y, s.posKm.z - cam.z);
      const toStar = s.posKm.clone().sub(m.posKm);
      const dKm = toStar.length();
      m.u.uLightDir.value.copy(toStar).divideScalar(dKm);
      m.u.uCamRel.value.set(-rx, -ry, -rz);
      const irr = SUN_IRRADIANCE_1AU * s.lumEst / Math.pow(dKm / KM_PER_AU, 2);
      m.u.uIrr.value = irr * E;
      m.u.uFill.value = irr * E * fill / Math.PI;
      // thermal emission (blackbody at T_eq), only noticeable for hot planets
      m.u.uThermal.value = p.teq > 800 ? SUN_RADIANCE * 1e-3 * Math.pow(p.teq / 5772, 4) * 400 * E : 0;
      m.u.uTime.value = ctx.days ?? 0;
      const dist = Math.hypot(rx, ry, rz);
      m.discPx = (m.p.rKm / dist) / ctx.fovRad * ctx.viewportHeight.value;
      this.planetTarget(p).discPx = m.discPx;
    }
  }
}
