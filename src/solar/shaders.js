// GLSL for solar-system bodies. All lighting in physical radiance units × pre-exposure.
// Coordinates inside shaders are PLANET-CENTRED, world-oriented, km (precise near the body).

export const COMMON = /* glsl */ `
// PI comes from three's <common> chunk

// ---- eclipses: fraction of the solar disc visible from point X, past spherical occluders
uniform vec3 uSunRel;          // Sun centre relative to this body's centre (km)
uniform float uSunRadius;
uniform vec4 uOcc[4];          // occluder centre (relative to body centre) + radius
uniform int uOccCount;

float discOverlap(float r1, float r2, float d) {   // area of intersection of two discs
  if (d >= r1 + r2) return 0.0;
  if (d <= abs(r1 - r2)) return PI * min(r1, r2) * min(r1, r2);
  float a = r1 * r1 * acos(clamp((d * d + r1 * r1 - r2 * r2) / (2.0 * d * r1), -1.0, 1.0));
  float b = r2 * r2 * acos(clamp((d * d + r2 * r2 - r1 * r1) / (2.0 * d * r2), -1.0, 1.0));
  float c = 0.5 * sqrt(max((-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2), 0.0));
  return a + b - c;
}

float sunVisibility(vec3 X) {
  vec3 toS = uSunRel - X;
  float dS = length(toS);
  vec3 sDir = toS / dS;
  float rs = asin(clamp(uSunRadius / dS, 0.0, 1.0));
  float vis = 1.0;
  for (int k = 0; k < 4; k++) {
    if (k >= uOccCount) break;
    vec3 toO = uOcc[k].xyz - X;
    float dO = length(toO);
    if (dO > dS) continue;                       // occluder behind the Sun
    vec3 oDir = toO / dO;
    float ro = asin(clamp(uOcc[k].w / dO, 0.0, 1.0));
    float sep = atan(length(cross(sDir, oDir)), dot(sDir, oDir));
    vis -= discOverlap(rs, ro, sep) / (PI * rs * rs);
  }
  return clamp(vis, 0.0, 1.0);
}

// ---- single-scattering atmosphere (Rayleigh + Mie), planet-centred
uniform float uHasAtm;
uniform float uPlanetR;        // surface radius (km)
uniform float uAtmR;           // top of atmosphere radius (km)
uniform vec3 uBetaR;           // Rayleigh scattering coefficients at the surface (1/km)
uniform float uHR;             // Rayleigh scale height (km)
uniform vec3 uBetaM;           // Mie (aerosol) scattering coefficients (1/km)
uniform float uHM;
uniform float uMieG;

vec2 raySphere(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float h = b * b - c;
  if (h < 0.0) return vec2(1e30, -1e30);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

// Optical depth (Rayleigh, Mie) from point p to the top of the atmosphere along dir
vec2 lightDepth(vec3 p, vec3 dir) {
  vec2 hit = raySphere(p, dir, uAtmR);
  float len = hit.y;
  vec2 g = raySphere(p, dir, uPlanetR * 0.999);
  if (g.x > 0.0) return vec2(1e9);              // the planet blocks the Sun
  float ds = len / 6.0;
  vec2 od = vec2(0.0);
  for (int i = 0; i < 6; i++) {
    vec3 x = p + dir * (ds * (float(i) + 0.5));
    float h = max(length(x) - uPlanetR, 0.0);
    od += vec2(exp(-h / uHR), exp(-h / uHM)) * ds;
  }
  return od;
}

// Returns in-scattered radiance (per unit solar irradiance); transmittance via out param.
vec3 atmosphere(vec3 ro, vec3 rd, float tMax, vec3 sunDir, out vec3 trans) {
  trans = vec3(1.0);
  vec2 hit = raySphere(ro, rd, uAtmR);
  float t0 = max(hit.x, 0.0);
  float t1 = min(hit.y, tMax);
  if (t1 <= t0) return vec3(0.0);
  const int N = 14;
  float ds = (t1 - t0) / float(N);
  vec2 odView = vec2(0.0);
  vec3 sumR = vec3(0.0), sumM = vec3(0.0);
  vec3 betaMext = uBetaM * 1.11;
  for (int i = 0; i < N; i++) {
    vec3 x = ro + rd * (t0 + ds * (float(i) + 0.5));
    float h = max(length(x) - uPlanetR, 0.0);
    vec2 dens = vec2(exp(-h / uHR), exp(-h / uHM)) * ds;
    odView += dens;
    vec2 odL = lightDepth(x, sunDir);
    vec3 T = exp(-(uBetaR * (odView.x + odL.x) + betaMext * (odView.y + odL.y)));
    sumR += dens.x * T;
    sumM += dens.y * T;
  }
  trans = exp(-(uBetaR * odView.x + betaMext * odView.y));
  float mu = dot(rd, sunDir);
  float phR = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
  float g = uMieG, g2 = g * g;
  float phM = 3.0 / (8.0 * PI) * ((1.0 - g2) * (1.0 + mu * mu)) / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * g * mu, 1.5));
  return sumR * uBetaR * phR + sumM * uBetaM * phM;
}
`;

export const PLANET_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vLocal;     // planet-centred, world-oriented (km)
varying vec3 vNormalW;
varying vec2 vUv;
varying vec3 vObj;       // body-fixed position (unit-sphere scale) for procedural terrain
void main() {
  vUv = uv;
  vObj = position;
  vLocal = mat3(modelMatrix) * position;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`;

export const PLANET_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
${COMMON}
uniform vec3 uCamRel;            // camera relative to body centre (km)
uniform vec3 uSunDir;            // unit direction to the Sun
uniform float uIrradiance;       // solar irradiance at the body × exposure
uniform vec3 uSunColor;
uniform sampler2D tMap;
uniform float uHasMap;
uniform vec3 uColor;
uniform float uAlbedoScale;
uniform float uAirless;          // 1 = lunar-Lambert photometry (regolith), 0 = Lambert
// Earth
uniform float uIsEarth;
uniform sampler2D tNight;
uniform sampler2D tClouds;
uniform sampler2D tSpec;
uniform float uNightRadiance;    // × exposure
uniform float uCloudShift;
// rings (shadow cast on the planet)
uniform float uHasRing;
uniform sampler2D tRing;
uniform float uRingInner;
uniform float uRingOuter;
uniform vec3 uRingNormal;
// secondary light: planetshine / earthshine from the parent (or a big moon), and a faint fill
uniform vec3 uShineDir;          // unit direction to the secondary source
uniform float uShineIrr;         // its irradiance at this body × exposure
uniform float uFill;             // night-side visibility aid (radiance × exposure)
uniform float uSeed;
uniform mat3 uWorldToObj;        // world -> body-fixed rotation (for procedural bump normals)

varying vec3 vLocal;
varying vec3 vNormalW;
varying vec2 vUv;
varying vec3 vObj;

// ---- procedural terrain for bodies without spacecraft maps
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 hash33(vec3 p) {
  p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
  return fract(sin(p) * 43758.5453123);
}
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * vnoise(p); p *= 2.03; a *= 0.5; } return s; }
// crater field: bowl + raised rim around Worley feature points
float craters(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  float h = 0.0;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 g = vec3(x, y, z);
    vec3 o = hash33(i + g);
    float r = 0.25 + 0.3 * o.z;                       // crater radius in cell units
    float d = length(g + o - f) / r;
    if (d < 1.4) h += d < 1.0 ? (d * d - 1.0) * 0.6 : 0.25 * (1.0 - smoothstep(1.0, 1.4, d)) * (1.4 - d) / 0.4;
  }
  return h;
}
float terrain(vec3 p) {
  p = normalize(p) + uSeed;
  return 0.4 * fbm(p * 3.0) + 0.35 * craters(p * 4.0) + 0.12 * craters(p * 11.0);   // no finer layer: it aliases
}

float ringShadow(vec3 X, vec3 L) {
  if (uHasRing < 0.5) return 1.0;
  float dn = dot(L, uRingNormal);
  if (abs(dn) < 1e-5) return 1.0;
  float t = -dot(X, uRingNormal) / dn;
  if (t <= 0.0) return 1.0;
  float r = length(X + L * t);
  if (r < uRingInner || r > uRingOuter) return 1.0;
  float a = texture2D(tRing, vec2((r - uRingInner) / (uRingOuter - uRingInner), 0.5)).a;
  return 1.0 - a * 0.95;
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 N = normalize(vNormalW);
  vec3 X = vLocal;
  vec3 L = uSunDir;
  vec3 V = normalize(uCamRel - X);
  float mu0 = dot(N, L);
  float mu = max(dot(N, V), 0.0);

  vec3 albedo;
  if (uHasMap > 0.5) {
    albedo = texture2D(tMap, vUv).rgb * uAlbedoScale;
  } else {
    // procedural surface: albedo variation + bump-mapped crater relief (body-fixed, so it rotates with the body)
    vec3 q = vObj;
    float h0 = terrain(q);
    float e = 0.004;
    vec3 grad = vec3(terrain(q + vec3(e, 0, 0)) - h0, terrain(q + vec3(0, e, 0)) - h0, terrain(q + vec3(0, 0, e)) - h0) / e;
    vec3 gW = transpose(uWorldToObj) * grad;           // body-fixed gradient -> world
    N = normalize(N - 0.035 * (gW - dot(gW, N) * N));
    mu0 = dot(N, L);
    mu = max(dot(N, V), 0.0);
    float tone = 0.78 + 0.45 * (fbm(normalize(q) * 6.0 + uSeed * 3.0) - 0.5) + 0.25 * h0;
    albedo = uColor * uAlbedoScale * clamp(tone, 0.35, 1.5);
  }
  float lit = max(mu0, 0.0);
  float shade = uAirless > 0.5
    ? mix(lit, 2.0 * lit / (lit + mu + 1e-4), 0.55)   // McEwen lunar-Lambert: flat-looking full Moon
    : lit;
  float S = sunVisibility(X) * ringShadow(X, L);
  vec3 E = uIrradiance * uSunColor * S;
  vec3 col = albedo * E * shade / PI;
  // secondary light (earthshine on the Moon, Saturn-shine on its moons, moonlight on Earth) + fill
  col += albedo * uShineIrr * max(dot(N, uShineDir), 0.0) / PI;
  col += albedo * uFill * (0.35 + 0.65 * mu);

  if (uIsEarth > 0.5) {
    vec2 cuv = vUv + vec2(uCloudShift, 0.0);
    float c = texture2D(tClouds, cuv).r;
    col *= 1.0 - 0.35 * c;                         // surface under clouds is shaded
    // ocean sun glint (GGX, F0 = 0.02)
    float water = texture2D(tSpec, vUv).r;
    vec3 H = normalize(L + V);
    float nh = max(dot(N, H), 0.0);
    float rough = 0.12, a2 = rough * rough * rough * rough;
    float Dg = a2 / (PI * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
    float F = 0.02 + 0.98 * pow(1.0 - max(dot(H, V), 0.0), 5.0);
    float Gv = 1.0 / (mu + sqrt(a2 + (1.0 - a2) * mu * mu) + 1e-4);
    float Gl = 1.0 / (lit + sqrt(a2 + (1.0 - a2) * lit * lit) + 1e-4);
    col += water * (1.0 - c) * E * Dg * F * Gv * Gl * lit;
    // clouds on top (albedo ~0.7)
    col = mix(col, vec3(0.7) * E * lit / PI, c);
    // city lights on the night side
    float night = 1.0 - smoothstep(-0.12, 0.05, mu0);
    col += texture2D(tNight, vUv).rgb * uNightRadiance * night * (1.0 - 0.85 * c);
  }

  if (uHasAtm > 0.5) {
    vec3 ro = uCamRel;
    vec3 rd = normalize(X - ro);
    float tSurf = length(X - ro);
    vec3 trans;
    vec3 ins = atmosphere(ro, rd, tSurf, L, trans);
    col = col * trans + ins * uIrradiance * uSunColor;
  }
  gl_FragColor = vec4(min(col, vec3(6e4)), 1.0);
}`;

// Atmosphere shell: rays that miss the solid body (limb glow, sky seen from inside).
export const ATMO_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
${COMMON}
uniform vec3 uCamRel;
uniform vec3 uSunDir;
uniform float uIrradiance;
uniform vec3 uSunColor;
varying vec3 vLocal;
varying vec3 vNormalW;
varying vec2 vUv;
void main() {
  #include <logdepthbuf_fragment>
  vec3 ro = uCamRel;
  vec3 rd = normalize(vLocal - ro);
  vec2 g = raySphere(ro, rd, uPlanetR);
  float tMax = g.x > 0.0 ? g.x : 1e30;
  if (g.x > 0.0) discard;                        // the surface shader handles these rays
  vec3 trans;
  vec3 ins = atmosphere(ro, rd, tMax, uSunDir, trans);
  gl_FragColor = vec4(min(ins * uIrradiance * uSunColor, vec3(6e4)), 1.0);
}`;

// Planetary rings: particulate disc, lit from the Sun, shadowed by the planet.
export const RING_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vLocal;
void main() {
  vLocal = mat3(modelMatrix) * position;
  gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`;

export const RING_FRAG = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D tRing;
uniform float uInner;
uniform float uOuter;
uniform vec3 uNormal;
uniform vec3 uSunDir;
uniform vec3 uCamRel;
uniform float uIrradiance;
uniform vec3 uSunColor;
uniform float uPlanetR;
uniform float uOpacity;
uniform vec3 uTint;
varying vec3 vLocal;
void main() {
  #include <logdepthbuf_fragment>
  float r = length(vLocal);
  if (r < uInner || r > uOuter) discard;
  vec4 t = texture2D(tRing, vec2((r - uInner) / (uOuter - uInner), 0.5));
  float alpha = t.a * uOpacity;
  if (alpha < 0.003) discard;
  // planet shadow
  float b = dot(vLocal, uSunDir);
  float c = dot(vLocal, vLocal) - uPlanetR * uPlanetR;
  float shadow = (b < 0.0 && b * b - c > 0.0) ? 0.0 : 1.0;
  vec3 V = normalize(uCamRel - vLocal);
  float mu0 = dot(uNormal, uSunDir), mu = dot(uNormal, V);
  // Lommel-Seeliger for the lit face; diffuse transmission through thin parts for the unlit face
  float sameSide = step(0.0, mu0 * mu);
  float ls = abs(mu0) / (abs(mu0) + abs(mu) + 1e-3);
  float f = mix(ls * (1.0 - alpha) * 0.6, ls, sameSide);
  vec3 col = t.rgb * uTint * uIrradiance * uSunColor * f * shadow * 0.9 / PI * 2.0;
  gl_FragColor = vec4(min(col, vec3(6e4)), alpha);
}`;
