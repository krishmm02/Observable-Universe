import * as THREE from 'three';
import { Buf, makeRng, createLightPoints } from '../galaxy/MilkyWay.js';

/**
 * 3-D galaxy reconstructed from a real photograph.
 *  1. pixels are sampled in proportion to their brightness (foreground Milky Way stars removed);
 *  2. each sample is placed on the sky using the photo's centre / field of view / orientation;
 *  3. it is then moved along our line of sight onto the galaxy's disc plane (inclination from the
 *     catalogue axis ratio, position angle from the catalogue), so seen from Earth the model projects
 *     exactly onto the photograph, and seen from elsewhere the real arm pattern is laid out in 3-D;
 *  4. the bulge gets thickness, the disc stays thin; total light is set from the V magnitude.
 */
const F_1LSUN_1PC = Math.pow(10, -0.4 * 4.83) * 100;
const NCP = new THREE.Vector3(-0.8676661490, -0.1980763734, 0.4559837762);
const EQ2GAL = [
  [-0.0548755604, -0.8734370902, -0.4838350155],
  [+0.4941094279, -0.4448296300, +0.7469822445],
  [-0.8676661490, -0.1980763734, +0.4559837762],
];

function parseRA(s) { const m = (s || '').match(/(\d+)\s+(\d+)\s+([\d.]+)/); return m ? (+m[1] + m[2] / 60 + m[3] / 3600) * 15 : null; }
function parseDec(s) {
  const m = (s || '').match(/([+-]?)(\d+)\D+(\d+)\D+([\d.]+)/);
  if (!m) return null;
  const v = +m[2] + m[3] / 60 + m[4] / 3600;
  return m[1] === '-' ? -v : v;
}
function parseFov(s) {
  const m = (s || '').match(/([\d.]+)\s*x\s*([\d.]+)\s*(arcminutes|arcseconds|degrees)/);
  if (!m) return null;
  const k = { arcminutes: 1, arcseconds: 1 / 60, degrees: 60 }[m[3]];
  return [m[1] * k, m[2] * k];
}
function parseOrient(s) {
  const m = (s || '').match(/North is\s*([\d.]+)\D*?(left|right)/);
  return m ? +m[1] * (m[2] === 'left' ? 1 : -1) : 0;
}
function dirFromRaDec(ra, dec) {
  const a = THREE.MathUtils.degToRad(ra), d = THREE.MathUtils.degToRad(dec);
  const v = [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)];
  return new THREE.Vector3(...EQ2GAL.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]));
}

// let the browser draw a frame between chunks of work, so building a galaxy never freezes the page
const breathe = () => new Promise((r) => setTimeout(r, 0));

async function loadPixels(url, size) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const w = size, h = Math.round(size * img.height / img.width);
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const c2 = cv.getContext('2d', { willReadFrequently: true });
  c2.drawImage(img, 0, 0, w, h);
  return { w, h, data: c2.getImageData(0, 0, w, h).data };
}

export async function buildPhotoGalaxy(ctx, o, photo, common, N = 150000) {
  const fov = parseFov(photo.fov), ra = parseRA(photo.ra), dec = parseDec(photo.dec);
  if (!fov || ra == null || dec == null) return null;
  // the photo must cover (nearly) the whole galaxy, otherwise all its light would be packed into the core
  if (Math.max(...fov) < 0.85 * (o.majArcmin ?? 0)) return null;
  const { w, h, data } = await loadPixels('/' + photo.file, 640);
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const n = w * h;
  const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n), L = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    R[i] = lin(data[i * 4]); G[i] = lin(data[i * 4 + 1]); B[i] = lin(data[i * 4 + 2]);
    L[i] = 0.2126 * R[i] + 0.7152 * G[i] + 0.0722 * B[i];
  }
  await breathe();
  // background level and a local-average image (for star removal)
  const sorted = Float32Array.from(L).sort();
  const black = sorted[Math.floor(n * 0.35)];
  const blur = new Float32Array(n), K = 4;
  for (let y = 0; y < h; y++) {
  if (y % 48 === 47) await breathe();
  for (let x = 0; x < w; x++) {
    let s = 0, c = 0;
    for (let dy = -K; dy <= K; dy += 2) for (let dx = -K; dx <= K; dx += 2) {
      const xx = Math.min(w - 1, Math.max(0, x + dx)), yy = Math.min(h - 1, Math.max(0, y + dy));
      s += L[yy * w + xx]; c++;
    }
    blur[y * w + x] = s / c;
  }
  }
  await breathe();
  // sky noise (median absolute deviation of the darker half): only light clearly above it is galaxy
  const dev = Float32Array.from(sorted.subarray(0, Math.floor(n * 0.5)), (x) => Math.abs(x - black)).sort();
  const sigma = Math.max(dev[Math.floor(dev.length / 2)] * 1.48, 1e-4);
  const floor = black + 3 * sigma;
  const weight = new Float32Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const isStar = L[i] > blur[i] * 2.0 && L[i] - black > 8 * sigma;   // compact foreground star
    weight[i] = isStar || blur[i] < floor ? 0 : Math.max(L[i] - black, 0);
    total += weight[i];
  }
  if (total <= 0) return null;
  const cdf = new Float32Array(n);
  let acc = 0;
  for (let i = 0; i < n; i++) { acc += weight[i]; cdf[i] = acc / total; }

  // geometry: image axes on the sky, galaxy disc plane
  const d = dirFromRaDec(ra, dec).normalize();
  const north = NCP.clone().addScaledVector(d, -d.dot(NCP)).normalize();
  const east = new THREE.Vector3().crossVectors(north, d);
  const th = THREE.MathUtils.degToRad(parseOrient(photo.orientation));
  const up = north.clone().multiplyScalar(Math.cos(th)).addScaledVector(east, -Math.sin(th));
  const right = east.clone().multiplyScalar(-Math.cos(th)).addScaledVector(north, -Math.sin(th));
  const dist = o.dist;
  const C = new THREE.Vector3(...o.pos);
  const pa = THREE.MathUtils.degToRad(o.pa ?? 0);
  const ldir = new THREE.Vector3(...o.pos).normalize();
  const e1 = north.clone().multiplyScalar(Math.cos(pa)).addScaledVector(east, Math.sin(pa));
  const inc = Math.acos(THREE.MathUtils.clamp(o.axisRatio ?? 0.6, 0.15, 1));
  const nrm = ldir.clone().multiplyScalar(-Math.cos(inc)).addScaledVector(new THREE.Vector3().crossVectors(ldir, e1), Math.sin(inc)).normalize();
  const Rvis = o.sizePc / 2;
  const pxPc = dist * THREE.MathUtils.degToRad(fov[0] / 60) / w;      // parsecs per sample pixel
  const mag = o.vmag ?? o.bmag ?? 9;
  const Ltot = Math.pow(10, -0.4 * mag) * dist * dist / F_1LSUN_1PC;
  const rnd = makeRng(4242 + o.id.length * 31);
  const gauss = () => { let u = 0; while (u === 0) u = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); };
  const buf = new Buf(N);
  const P = new THREE.Vector3(), Q = new THREE.Vector3();
  const dn = ldir.dot(nrm);
  const lumEach = Ltot / N;
  const hiL = Math.max(sorted[Math.floor(n * 0.995)] - black, 1e-4);
  for (let k = 0, tries = 0; k < N && tries < N * 4; tries++) {
    if (tries % 12000 === 11999) await breathe();
    // inverse-CDF sampling (binary search)
    const r = rnd();
    let lo = 0, hi = n - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] < r) lo = mid + 1; else hi = mid; }
    const i = lo, px = i % w, py = Math.floor(i / w);
    const u = (px + rnd()) / w - 0.5, v = 0.5 - (py + rnd()) / h;
    const xs = THREE.MathUtils.degToRad(u * fov[0] / 60) * dist, ys = THREE.MathUtils.degToRad(v * fov[1] / 60) * dist;
    P.copy(C).addScaledVector(right, xs).addScaledVector(up, ys);           // on the sky plane
    // slide along the line of sight onto the disc plane
    const t = Math.abs(dn) > 0.08 ? -Q.subVectors(P, C).dot(nrm) / dn : 0;
    P.addScaledVector(ldir, t);
    const rr = Q.subVectors(P, C).length() / Math.max(Rvis, 1);
    if (rr > 1.25) continue;                       // not on the disc: draw again
    // thickness: bright centre slightly puffy, disc thin (scale height ~1% of radius)
    const bright = Math.min(1, (L[i] - black) / hiL);
    const hz = Rvis * (0.01 + 0.05 * bright * Math.exp(-rr * 9));
    P.addScaledVector(nrm, gauss() * hz);
    const s = Math.max(R[i] + G[i] + B[i], 1e-5) / 3;
    buf.push(P.x, P.y, P.z, pxPc * 2.2, lumEach, [R[i] / s, G[i] / s, B[i] / s]);
    k++;
  }
  const pts = createLightPoints(ctx, common, buf, -3.1);
  return pts;
}
