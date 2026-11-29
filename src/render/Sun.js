import * as THREE from 'three';
import { blackbodyRGB } from './blackbody.js';
import { SUN_RADIUS_KM, SUN_RADIANCE, SUN_TEFF } from '../core/constants.js';

/**
 * A star rendered up close (the Sun, or any catalogued star you fly to).
 *
 * Photosphere: physically calibrated radiance (Sun: disc average 7.4e14 units from the solar
 * constant), linear limb darkening with wavelength-dependent coefficients (redder limb),
 * animated granulation (convection cells ~1,000 km), sunspots with umbra/penumbra drifting with
 * differential rotation, faculae near the limb, and transient flares.
 *
 * Limb: chromosphere, prominences, erupting loops and corona on a camera-facing billboard.
 * These are rendered far brighter than reality (true contrast ~1e-6) — like an H-alpha /
 * coronagraph image — so that the Sun looks alive. Toggle with `showActivity`.
 */
const NOISE = /* glsl */ `
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * vnoise(p); p *= 2.07; a *= 0.5; } return s; }
// cellular noise: distance to the nearest and second-nearest feature point (granulation cells)
vec2 worley(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  float d1 = 9.0, d2 = 9.0;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 g = vec3(x, y, z);
    vec3 o = vec3(hash13(i + g), hash13(i + g + 17.1), hash13(i + g + 31.7));
    float d = length(g + o - f);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  return vec2(d1, d2);
}
`;

const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vNormalV;
varying vec3 vPosV;
varying vec2 vUv;
varying vec3 vObj;
void main() {
  vUv = uv;
  vObj = position;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vPosV = mv.xyz;
  vNormalV = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
}`;

const FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
${NOISE}
uniform sampler2D tMap;
uniform float uRadiance;
uniform float uExposure;
uniform vec3 uColor;
uniform vec3 uLimbU;
uniform float uHasMap;
uniform float uTime;
uniform float uActivity;
varying vec3 vNormalV;
varying vec3 vPosV;
varying vec2 vUv;
varying vec3 vObj;
void main() {
  #include <logdepthbuf_fragment>
  float mu = clamp(dot(normalize(vNormalV), normalize(-vPosV)), 0.0, 1.0);
  vec3 limb = 1.0 - uLimbU * (1.0 - mu);
  vec3 centre = uRadiance / (1.0 - uLimbU / 3.0);    // disc average equals uRadiance
  vec3 p = normalize(vObj);
  float lat = asin(p.y);
  // differential rotation: the equator laps the poles (~25 vs ~35 days); here sped up for visibility
  float spin = uTime * 0.004 * (1.0 - 0.3 * sin(lat) * sin(lat));
  vec3 q = vec3(p.x * cos(spin) - p.z * sin(spin), p.y, p.x * sin(spin) + p.z * cos(spin));

  // granulation: bright cell centres, dark intergranular lanes, slowly boiling
  vec2 w = worley(q * 90.0 + vec3(0.0, 0.0, uTime * 0.05));
  float gran = smoothstep(0.0, 0.5, w.y - w.x);
  float super = fbm(q * 14.0 + uTime * 0.01);
  float g = 0.82 + 0.22 * gran + 0.08 * (super - 0.5);
  if (uHasMap > 0.5) {
    float t = dot(texture2D(tMap, vUv).rgb, vec3(0.2126, 0.7152, 0.0722));
    g *= mix(1.0, clamp(t / 0.55, 0.5, 1.5), 0.3);
  }
  // sunspots: active latitudes ±5–35°, umbra + penumbra
  float band = smoothstep(0.08, 0.2, abs(p.y)) * (1.0 - smoothstep(0.45, 0.62, abs(p.y)));
  float spotField = fbm(q * 5.0 + vec3(3.1, 0.0, uTime * 0.002));
  float s = smoothstep(0.66, 0.72, spotField) * band * uActivity;
  float umbra = smoothstep(0.73, 0.76, spotField) * band * uActivity;
  g *= 1.0 - 0.45 * s - 0.4 * umbra;
  // faculae: bright patches around active regions, visible toward the limb
  g *= 1.0 + 0.25 * smoothstep(0.58, 0.66, spotField) * band * (1.0 - mu) * uActivity;
  // flares: brief, intense brightenings in active regions
  float epoch = floor(uTime / 7.0);
  float env = sin(fract(uTime / 7.0) * 3.14159);
  vec3 fp = normalize(vec3(hash13(vec3(epoch, 1, 2)) - 0.5, (hash13(vec3(epoch, 3, 4)) - 0.5) * 0.7, hash13(vec3(epoch, 5, 6)) - 0.5));
  float flare = exp(-pow(length(q - fp) * 40.0, 2.0)) * env * env * 3.0 * uActivity;
  vec3 L = uColor * centre * limb * g * (1.0 + flare);
  gl_FragColor = vec4(min(L * uExposure, vec3(6e4)), 1.0);
}`;

const CORONA_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec2 vP;
void main() {
  vP = position.xy;                    // billboard coords in stellar radii
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`;

const CORONA_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
${NOISE}
uniform float uRadiance;
uniform float uExposure;
uniform float uTime;
uniform float uActivity;
uniform vec3 uColor;
varying vec2 vP;
void main() {
  #include <logdepthbuf_fragment>
  float b = length(vP);                 // impact parameter (stellar radii)
  if (b < 0.985 || b > 4.0) discard;
  float h = b - 1.0;
  float th = atan(vP.y, vP.x);
  vec2 ring = vec2(cos(th), sin(th));
  float t = uTime;
  // corona: K-corona falls ~ r^-2.5…-3, with streamers
  float streamers = 0.6 + 0.8 * pow(fbm(vec3(ring * 3.0, t * 0.01)), 2.0);
  float corona = 0.03 * pow(max(b, 1.0), -3.0) * streamers;
  // chromosphere: thin red rim
  float chromo = 0.25 * exp(-max(h, 0.0) / 0.007) * step(1.0, b + 0.012);
  // prominences: ridged, flickering flames rising from the limb, tall where activity is high
  float tall = 0.03 + 0.18 * pow(fbm(vec3(ring * 2.0, t * 0.02 + 5.0)), 3.0) * uActivity;
  float n = fbm(vec3(ring * 9.0, h * 14.0 - t * 0.12) + vec3(0.0, 0.0, t * 0.03));
  float ridged = pow(1.0 - abs(2.0 * n - 1.0), 5.0);
  float prom = 0.55 * ridged * exp(-max(h, 0.0) / tall) * smoothstep(0.0, 0.01, h) * uActivity;
  // erupting loops: arcs anchored on the limb that rise and fade
  float loops = 0.0;
  for (int k = 0; k < 3; k++) {
    float period = 22.0 + 9.0 * float(k);
    float ep = floor((t + float(k) * 7.3) / period);
    float ph = fract((t + float(k) * 7.3) / period);
    float a0 = hash13(vec3(ep, float(k), 9.0)) * 6.28318;
    vec2 foot = vec2(cos(a0), sin(a0));
    float radius = 0.05 + 0.3 * ph;                       // the arch grows as it erupts
    float d = abs(length(vP - foot) - radius);            // circle centred ON the limb -> arch with both feet down
    float along = atan(dot(vP - foot, vec2(-foot.y, foot.x)), dot(vP - foot, foot));
    float knots = 0.4 + 1.2 * fbm(vec3(along * 3.0, ep, t * 0.15));   // clumpy plasma along the loop
    float width = (0.004 + 0.012 * ph) * (0.6 + knots * 0.6);
    float above = smoothstep(1.0, 1.015, b);
    loops += exp(-pow(d / width, 2.0)) * (1.0 - ph * ph) * above * knots;
  }
  loops *= 0.6 * uActivity;
  // plasma colour: deep H-alpha red in the faint parts, orange-yellow where it is dense and hot
  float plasma = chromo + prom + loops;
  vec3 halpha = mix(vec3(1.0, 0.22, 0.06), vec3(1.0, 0.62, 0.22), clamp(plasma * 4.0, 0.0, 1.0));
  vec3 col = uColor * corona + halpha * plasma;
  gl_FragColor = vec4(min(col * uRadiance * uExposure, vec3(6e4)), 1.0);
}`;

export class Sun {
  constructor(ctx, opts = {}) {
    this.name = opts.name ?? 'Sun';
    this.radiusKm = opts.radiusKm ?? SUN_RADIUS_KM;
    this.kind = opts.kind ?? 'sun';
    this.showActivity = true;
    this.uniforms = {
      tMap: { value: null },
      uRadiance: { value: opts.radiance ?? SUN_RADIANCE },
      uExposure: ctx.exposure,
      uColor: { value: new THREE.Vector3(...blackbodyRGB(opts.teff ?? SUN_TEFF)) },
      uLimbU: { value: new THREE.Vector3(0.52, 0.62, 0.78) },
      uHasMap: { value: 0 },
      uTime: { value: 0 },
      uActivity: { value: 1 },
    };
    const mat = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 160, 80), mat);
    this.mesh.scale.setScalar(this.radiusKm);
    this.mesh.frustumCulled = false;

    this.corona = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.ShaderMaterial({
      uniforms: this.uniforms, vertexShader: CORONA_VERT, fragmentShader: CORONA_FRAG,
      blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
    }));
    this.corona.frustumCulled = false;
    this.corona.scale.setScalar(this.radiusKm);
    this.group = new THREE.Group();
    this.group.add(this.mesh, this.corona);
    this._t0 = performance.now();
    this.camera = null;      // set by main (billboard orientation)
    this.positionKm = new THREE.Vector3();
  }

  async load(url) {
    const tex = await new THREE.TextureLoader().loadAsync(url);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    this.uniforms.tMap.value = tex;
    this.uniforms.uHasMap.value = 1;
    return this;
  }

  /** Reconfigure as another star (used for the nearest catalogued star). */
  setStar({ name, teff, radiusKm, radiance }) {
    this.name = name;
    this.radiusKm = radiusKm;
    this.mesh.scale.setScalar(radiusKm);
    this.corona.scale.setScalar(radiusKm);
    this.uniforms.uColor.value.set(...blackbodyRGB(teff));
    this.uniforms.uRadiance.value = radiance;
    // cooler stars (K/M dwarfs) are typically more active; hot stars show little granulation contrast
    this.uniforms.uActivity.value = teff < 4500 ? 1.4 : teff > 8000 ? 0.3 : 1.0;
  }

  getPositionKm(out) {
    return out.copy(this.positionKm);
  }

  update(ctx) {
    const x = this.positionKm.x - ctx.camKm[0], y = this.positionKm.y - ctx.camKm[1], z = this.positionKm.z - ctx.camKm[2];
    const dist = Math.hypot(x, y, z);
    const angPx = (this.radiusKm / dist) / ctx.fovRad * ctx.viewportHeight.value;
    this.discPx = angPx;
    this.group.visible = this.enabled !== false && angPx > 0.3;
    this.corona.visible = this.showActivity && angPx > 3;
    this.group.position.set(x, y, z);
    if (this.camera) this.corona.quaternion.copy(this.camera.quaternion);   // billboard faces the viewer
    this.uniforms.uTime.value = (performance.now() - this._t0) / 1000;
  }
}
