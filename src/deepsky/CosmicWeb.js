import * as THREE from 'three';
import { blackbodyRGB } from '../render/blackbody.js';
import { Buf, createLightPoints } from '../galaxy/MilkyWay.js';

/**
 * Large-scale structure: the 2MASS Redshift Survey (Huchra et al. 2012), 43,463 galaxies with
 * K < 11.75 over the whole sky, distances from redshift (Hubble flow, H0 = 70 km/s/Mpc).
 * Each galaxy is a Gaussian glow: size from its K-band isophotal radius, luminosity from its
 * absolute K magnitude (V ≈ K + 2.9 for typical galaxy colours), colour from its morphological type.
 * The band of missing galaxies along the Milky Way (|b| < ~5°) is real: our own galaxy's dust
 * hides what lies behind it (the "zone of avoidance").
 */
const KM_PER_PC = 3.0856775814913673e13;

// Landmarks of the nearby universe. Positions: (RA, Dec) of the cluster centre, distance from redshift.
export const STRUCTURES = [
  { name: 'Local Group', ra: 10.7, dec: 41.3, mpc: 0.39, info: 'Our galaxy group: the Milky Way, Andromeda, Triangulum and ~80 dwarfs.' },
  { name: 'Virgo Cluster', ra: 186.75, dec: 12.72, mpc: 16.5, info: '~1,500 galaxies; the heart of our Local (Virgo) Supercluster.' },
  { name: 'Fornax Cluster', ra: 54.6, dec: -35.45, mpc: 19.0, info: 'Second-richest cluster within 100 million ly.' },
  { name: 'Centaurus Cluster', ra: 192.2, dec: -41.3, mpc: 48.8, info: 'Part of the Hydra–Centaurus Supercluster.' },
  { name: 'Hydra Cluster', ra: 159.2, dec: -27.53, mpc: 54.0, info: 'Abell 1060, in the Hydra–Centaurus Supercluster.' },
  { name: 'Norma Cluster · Great Attractor', ra: 243.9, dec: -60.9, mpc: 69.6, info: 'Abell 3627: the mass concentration our Local Group is falling toward; centre of the Laniakea Supercluster.' },
  { name: 'Perseus Cluster', ra: 49.95, dec: 41.51, mpc: 76.7, info: 'Abell 426: anchors the Perseus–Pisces filament.' },
  { name: 'Coma Cluster', ra: 194.95, dec: 27.98, mpc: 99.0, info: 'Abell 1656: >1,000 galaxies; where Fritz Zwicky first inferred dark matter (1933).' },
  { name: 'Shapley Supercluster', ra: 202.0, dec: -31.5, mpc: 207.0, info: 'The most massive structure within ~1 billion ly.' },
];

const EQ2GAL = [
  [-0.0548755604, -0.8734370902, -0.4838350155],
  [+0.4941094279, -0.4448296300, +0.7469822445],
  [-0.8676661490, -0.1980763734, +0.4559837762],
];
function radecToGalPc(ra, dec, pc) {
  const a = THREE.MathUtils.degToRad(ra), d = THREE.MathUtils.degToRad(dec);
  const v = [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)];
  return EQ2GAL.map((r) => (r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) * pc);
}

function typeTemp(t) {
  if (t <= -1) return 4400;          // ellipticals & lenticulars: old red stars
  if (t <= 2) return 5300;           // early spirals
  if (t <= 9) return 6800;           // late spirals
  if (t <= 16) return 8500;          // irregulars, star-forming
  return 5800;                       // unclassified
}

export class CosmicWeb {
  constructor(ctx) {
    this.ctx = ctx;
    this.fade = { value: 0 };
    this.group = new THREE.Group();
    this.structures = STRUCTURES.map((s) => {
      const p = radecToGalPc(s.ra, s.dec, s.mpc * 1e6);
      return {
        ...s, kind: 'structure', posPc: p, radiusKm: 1e6 * KM_PER_PC * 0.15,
        viewDistKm: Math.max(s.mpc * 0.6, 3) * 1e6 * KM_PER_PC,
        getPositionKm: (out) => out.set(p[0] * KM_PER_PC, p[1] * KM_PER_PC, p[2] * KM_PER_PC),
      };
    });
  }

  async load(url) {
    const raw = new Float32Array(await (await fetch(url)).arrayBuffer());
    const n = raw.length / 6;
    const buf = new Buf(n), smooth = new Buf(n);
    const rgb = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const o = i * 6;
      const absV = raw[o + 3] + 2.9;
      const L = Math.pow(10, -0.4 * (absV - 4.83));
      const sigma = Math.max(raw[o + 4] * 0.6, 800);
      const col = blackbodyRGB(typeTemp(raw[o + 5]), rgb);
      buf.push(raw[o], raw[o + 1], raw[o + 2], sigma, L, col);
      // the same light smoothed over ~1.2 Mpc: traces clusters, filaments and voids as continuous structure
      smooth.push(raw[o], raw[o + 1], raw[o + 2], 1.2e6, L * 0.6, col);
    }
    this.count = n;
    const common = { uCamHi: { value: this.ctx.camHi }, uCamLo: { value: this.ctx.camLo }, uProj: { value: 1 }, uFade: this.fade };
    this.common = common;
    this.points = createLightPoints(this.ctx, common, buf, -2.5);
    this.smooth = createLightPoints(this.ctx, common, smooth, -2.6);
    this.group.add(this.smooth, this.points);
    return this;
  }

  update(ctx) {
    this.common.uProj.value = ctx.viewportHeight.value / (2 * Math.tan(ctx.fovRad / 2));
    const r = Math.hypot(ctx.camPc[0], ctx.camPc[1], ctx.camPc[2]);
    // the survey takes over from the individually-shaped catalogue galaxies as you leave the Local Volume
    this.fade.value = THREE.MathUtils.smoothstep(r, 3e6, 15e6);
    this.group.visible = this.fade.value > 0.001;
    for (const s of this.structures) {
      // labels appear once you are far enough out to see large-scale structure
      s.discPx = r > 2e6 ? 30 : 0;
    }
  }
}
