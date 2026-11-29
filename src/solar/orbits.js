import * as THREE from 'three';

/**
 * Orbital mechanics and body orientation.
 * All results are returned in the simulator's world frame: heliocentric GALACTIC, km.
 */
const DEG = Math.PI / 180;
const OBLIQUITY_J2000 = 23.4392911 * DEG;

// ICRS (equatorial J2000) -> galactic
const EQ2GAL = new THREE.Matrix3().set(
  -0.0548755604, -0.8734370902, -0.4838350155,
  +0.4941094279, -0.4448296300, +0.7469822445,
  -0.8676661490, -0.1980763734, +0.4559837762,
);
// ecliptic J2000 -> equatorial J2000 (rotation about x by the obliquity)
const ECL2EQ = new THREE.Matrix3().set(
  1, 0, 0,
  0, Math.cos(OBLIQUITY_J2000), -Math.sin(OBLIQUITY_J2000),
  0, Math.sin(OBLIQUITY_J2000), Math.cos(OBLIQUITY_J2000),
);
export const ECL2GAL = new THREE.Matrix3().multiplyMatrices(EQ2GAL, ECL2EQ);
export { EQ2GAL };

/** Solve Kepler's equation M = E - e sin E (radians). */
export function solveKepler(M, e) {
  M = ((M % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
  let E = e < 0.8 ? M : Math.PI * Math.sign(M || 1);
  for (let k = 0; k < 30; k++) {
    const dE = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    E -= dE;
    if (Math.abs(dE) < 1e-12) break;
  }
  return E;
}

/**
 * Position from classical elements, in the ecliptic frame, same unit as `a`.
 * i, node (Ω), peri (ω), M in degrees.
 */
export function elementsToEcliptic(a, e, i, node, peri, M, out) {
  const E = solveKepler(M * DEG, e);
  const xp = a * (Math.cos(E) - e);
  const yp = a * Math.sqrt(1 - e * e) * Math.sin(E);
  const cw = Math.cos(peri * DEG), sw = Math.sin(peri * DEG);
  const cO = Math.cos(node * DEG), sO = Math.sin(node * DEG);
  const ci = Math.cos(i * DEG), si = Math.sin(i * DEG);
  return out.set(
    (cw * cO - sw * sO * ci) * xp + (-sw * cO - cw * sO * ci) * yp,
    (cw * sO + sw * cO * ci) * xp + (-sw * sO + cw * cO * ci) * yp,
    sw * si * xp + cw * si * yp,
  );
}

/** Unit normal of an orbit plane (ecliptic elements) in galactic coordinates. */
export function orbitNormalGal(i, node, out) {
  const si = Math.sin(i * DEG);
  out.set(si * Math.sin(node * DEG), -si * Math.cos(node * DEG), Math.cos(i * DEG));
  return out.applyMatrix3(ECL2GAL);
}

/** JPL approximate planetary elements (Standish), d = days since J2000. Returns ecliptic AU. */
export function planetEcliptic(body, d, out) {
  const T = d / 36525;
  const el = body.elements, r = body.rates;
  const a = el.a + r.a * T;
  const e = el.e + r.e * T;
  const I = el.i + r.i * T;
  const L = el.L + r.L * T;
  const lp = el.lperi + r.lperi * T;
  const node = el.node + r.node * T;
  return elementsToEcliptic(a, e, I, node, lp - node, L - lp, out);
}

/** Kepler elements with epoch (SBDB / Horizons style). n in deg/day; default from a [AU]. */
export function keplerEcliptic(k, d, out) {
  const n = k.n ?? 0.9856076686 / Math.pow(k.a, 1.5);
  return elementsToEcliptic(k.a, k.e, k.i, k.node, k.peri, k.M0 + n * (d - k.epoch), out);
}

// ---------------------------------------------------------------------------- the Moon
// Truncated ELP-2000/82 series as given in J. Meeus, "Astronomical Algorithms", ch. 47.
// [D, M, M', F, Σl (deg), Σr (km)]
const MOON_LR = [
  [0, 0, 1, 0, 6.288774, -20905.355], [2, 0, -1, 0, 1.274027, -3699.111], [2, 0, 0, 0, 0.658314, -2955.968],
  [0, 0, 2, 0, 0.213618, -569.925], [0, 1, 0, 0, -0.185116, 48.888], [0, 0, 0, 2, -0.114332, -3.149],
  [2, 0, -2, 0, 0.058793, 246.158], [2, -1, -1, 0, 0.057066, -152.138], [2, 0, 1, 0, 0.053322, -170.733],
  [2, -1, 0, 0, 0.045758, -204.586], [0, 1, -1, 0, -0.040923, -129.620], [1, 0, 0, 0, -0.034720, 108.743],
  [0, 1, 1, 0, -0.030383, 104.755], [2, 0, 0, -2, 0.015327, 10.321], [0, 0, 1, 2, -0.012528, 0],
  [0, 0, 1, -2, 0.010980, 79.661], [4, 0, -1, 0, 0.010675, -34.782], [0, 0, 3, 0, 0.010034, -23.210],
  [4, 0, -2, 0, 0.008548, -21.636], [2, 1, -1, 0, -0.007888, 24.208], [2, 1, 0, 0, -0.006766, 30.824],
  [1, 0, -1, 0, -0.005163, -8.379], [1, 1, 0, 0, 0.004987, -16.675], [2, -1, 1, 0, 0.004036, -12.831],
  [2, 0, 2, 0, 0.003994, -10.445], [4, 0, 0, 0, 0.003861, -11.650], [2, 0, -3, 0, 0.003665, 14.403],
];
// [D, M, M', F, Σb (deg)]
const MOON_B = [
  [0, 0, 0, 1, 5.128122], [0, 0, 1, 1, 0.280602], [0, 0, 1, -1, 0.277693], [2, 0, 0, -1, 0.173237],
  [2, 0, -1, 1, 0.055413], [2, 0, -1, -1, 0.046271], [2, 0, 0, 1, 0.032573], [0, 0, 2, 1, 0.017198],
  [2, 0, 1, -1, 0.009266], [0, 0, 2, -1, 0.008822], [2, -1, 0, -1, 0.008216], [2, 0, -2, -1, 0.004324],
  [2, 0, 1, 1, 0.004200], [2, 1, 0, -1, -0.003359], [2, -1, -1, 1, 0.002463], [2, -1, 0, 1, 0.002211],
  [2, -1, -1, -1, 0.002065],
];

/** Geocentric Moon position, ecliptic J2000, km. */
export function moonGeocentricEcliptic(d, out) {
  const T = d / 36525;
  const Lp = 218.3164477 + 481267.88123421 * T;
  const D = (297.8501921 + 445267.1114034 * T) * DEG;
  const M = (357.5291092 + 35999.0502909 * T) * DEG;
  const Mp = (134.9633964 + 477198.8675055 * T) * DEG;
  const F = (93.2720950 + 483202.0175233 * T) * DEG;
  let sl = 0, sr = 0, sb = 0;
  for (const [a, b, c, f, l, r] of MOON_LR) {
    const arg = a * D + b * M + c * Mp + f * F;
    sl += l * Math.sin(arg);
    sr += r * Math.cos(arg);
  }
  for (const [a, b, c, f, l] of MOON_B) sb += l * Math.sin(a * D + b * M + c * Mp + f * F);
  const lon = (Lp + sl - 1.3969713 * T) * DEG; // remove precession: of-date -> J2000
  const lat = sb * DEG;
  const dist = 385000.56 + sr;
  return out.set(dist * Math.cos(lat) * Math.cos(lon), dist * Math.cos(lat) * Math.sin(lon), dist * Math.sin(lat));
}

/** Mean lunar orbit normal (node regresses with an 18.6-year period), galactic. */
export function moonOrbitNormalGal(d, out) {
  const T = d / 36525;
  return orbitNormalGal(5.145, 125.0445479 - 1934.1362891 * T, out);
}

// ---------------------------------------------------------------------------- orientation
// IAU WGCCRE 2015: prime meridian W = W0 + Wd * d (deg)
export const IAU_ROTATION = {
  sun: [84.176, 14.1844], mercury: [329.5988, 6.1385108], venus: [160.20, -1.4813688],
  earth: [190.147, 360.9856235], mars: [176.049863, 350.891982443297], jupiter: [284.95, 870.536],
  saturn: [38.90, 810.7939024], uranus: [203.81, -501.1600928], neptune: [249.978, 541.1397757],
  pluto: [302.695, 56.3625225],
};

const _n = new THREE.Vector3(), _e = new THREE.Vector3(), _m = new THREE.Vector3(), _c = new THREE.Vector3();

/**
 * Orientation of a body-fixed frame as a quaternion for a three.js SphereGeometry mesh.
 * three's sphere: +X = longitude 0 (texture centre), +Y = north pole, -Z = 90° E.
 * poleGal: unit north pole (galactic); meridianGal: unit vector to longitude 0 on the equator.
 */
export function bodyQuaternion(poleGal, meridianGal, out) {
  _c.crossVectors(meridianGal, poleGal); // = -(90°E direction) -> three's +Z
  const m = new THREE.Matrix4().makeBasis(meridianGal, poleGal, _c);
  return out.setFromRotationMatrix(m);
}

/** Pole & prime meridian from IAU RA/Dec of the pole and W (deg). */
export function iauFrame(poleRA, poleDec, W, poleOut, meridianOut) {
  const a = poleRA * DEG, dcl = poleDec * DEG;
  const pole = poleOut.set(Math.cos(dcl) * Math.cos(a), Math.cos(dcl) * Math.sin(a), Math.sin(dcl));
  _n.set(Math.cos(a + Math.PI / 2), Math.sin(a + Math.PI / 2), 0);  // equator's ascending node on the ICRS equator
  _e.crossVectors(pole, _n);
  _m.copy(_n).multiplyScalar(Math.cos(W * DEG)).addScaledVector(_e, Math.sin(W * DEG));
  pole.applyMatrix3(EQ2GAL).normalize();
  meridianOut.copy(_m).applyMatrix3(EQ2GAL).normalize();
}
