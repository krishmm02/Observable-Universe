import * as THREE from 'three';
import { KM_PER_AU, KM_PER_LY, KM_PER_PC, formatDistanceKm } from '../core/constants.js';
import { TYPE_NAMES } from '../deepsky/DeepSky.js';

const $ = (id) => document.getElementById(id);
const _v = new THREE.Vector3();
const fmt = (x, d = 0) => x.toLocaleString(undefined, { maximumFractionDigits: d });

/**
 * Toolbar (zoom + scale presets), click-to-select with an info panel, double-click to fly.
 */
export class Navigator {
  constructor({ engine, controller, solar, sun, stars, goTo, starTarget, viewDistance, sgrA }) {
    Object.assign(this, { engine, controller, solar, sun, stars, goTo, starTarget, viewDistance, sgrA });
    this.selected = null;
    this._bind();
  }

  show() { $('toolbar').classList.remove('hidden'); }

  _bind() {
    const c = this.controller;
    $('tb-zoomin').onclick = () => this._zoomStep(1 / 1.8);
    $('tb-zoomout').onclick = () => this._zoomStep(1.8);
    $('tb-home').onclick = () => this.goTo(this.solar.byKey.get('earth'));
    document.querySelectorAll('#toolbar [data-scale]').forEach((b) => {
      b.onclick = () => this.scalePreset(b.dataset.scale);
    });
    $('info-close').onclick = () => this.select(null);
    $('info-fly').onclick = () => this.selected && this.goTo(this.selected);
    $('info-orbit').onclick = () => this.selected && c.setOrbit(this.selected);

    c.onClick = (e) => this.select(this.pick(e.clientX, e.clientY));
    // wheel over (or near) a body travels toward it; inside the solar system planets get a generous
    // hover area and stars light-years behind them are never the target
    c.pickAt = (x, y, inSolar) => (inSolar ? this.pick(x, y, 6, true) : this.pick(x, y, 2.5));
    c.hoverTest = (b, x, y, slack) => this.isNear(b, x, y, slack);
    this.engine.canvas.addEventListener('dblclick', (e) => {
      const t = this.pick(e.clientX, e.clientY);
      if (t) { this.select(t); this.goTo(t); }
    });
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.code === 'Equal' || e.code === 'NumpadAdd') c.changeSpeed(2);
      if (e.code === 'Minus' || e.code === 'NumpadSubtract') c.changeSpeed(0.5);
      if (e.code === 'Home') this.goTo(this.solar.byKey.get('earth'));
    });
  }

  _zoomStep(f) {
    const c = this.controller;
    if (c.mode === 'orbit') c.zoom(f);
    else c.dollyVel += f < 1 ? 2.5 : -2.5;
  }

  /** One-click jumps between scales: always keep a sensible target in the middle. */
  scalePreset(kind) {
    const c = this.controller;
    const sun = this.sun;
    const sel = this.selected && this.selected.kind !== 'star' ? this.selected : null;
    const presets = {
      planet: () => [sel ?? (c.target && c.target !== sun ? c.target : this.solar.byKey.get('earth')), null],
      system: () => [sun, 90 * KM_PER_AU],
      stars: () => [sun, 60 * KM_PER_LY],
      galaxy: () => [this.sgrA, 33000 * KM_PER_PC],
      universe: () => [this.sun, 420e6 * KM_PER_PC],
    };
    const [target, dist] = presets[kind]();
    const d = dist ?? this.viewDistance(target);
    if (c.target === target && c.mode === 'orbit') { c.zoomTo(d); return; }
    // the galaxy is best seen from above the disc, on the Sun's side, ~55° up
    const dir = kind === 'galaxy' ? new THREE.Vector3(-Math.cos(0.96), 0.15, Math.sin(0.96))
      : kind === 'universe' ? new THREE.Vector3(0.35, -0.55, 0.76) : null;
    c.flyTo(target, d, kind === 'planet' ? 5 : kind === 'galaxy' || kind === 'universe' ? 7 : 4, dir);
  }

  /** Nearest selectable object to a screen point: bodies first, then stars. `slack` widens the hit area. */
  pick(x, y, slack = 1, bodiesOnly = false) {
    const cam = this.engine.nearCamera;
    const camKm = this.engine.ctx.camKm;
    const w = window.innerWidth, h = window.innerHeight;
    const toScreen = (p) => {
      _v.set(p.x - camKm[0], p.y - camKm[1], p.z - camKm[2]);
      const dist = _v.length();
      _v.divideScalar(dist).project(cam);
      if (_v.z > 1) return null;
      return [(_v.x * 0.5 + 0.5) * w, (-_v.y * 0.5 + 0.5) * h, dist];
    };
    let best = null, bestD = Infinity;
    for (const b of bodiesOnly ? [this.sun, ...this.solar.bodies] : [this.sun, this.sgrA, ...this.solar.bodies]) {
      const s = toScreen(b.getPositionKm(new THREE.Vector3()));
      if (!s) continue;
      const disc = b === this.sun ? (this.sun.radiusKm / s[2]) / this.engine.ctx.fovRad * h : b.discPx ?? 0;
      const d = Math.hypot(s[0] - x, s[1] - y);
      // with a wide hover area, bigger bodies win ties (Jupiter over a small moon right beside it)
      const score = d - disc - (slack > 3 ? 4 * Math.log10(Math.max(b.radiusKm ?? 1, 1)) : 0);
      if (d < Math.max(14 * slack, disc) && score < bestD) { best = b; bestD = score; }
    }
    if (best || bodiesOnly) return best;
    // stars: brightest-looking within a few pixels
    const st = this.stars;
    const pc = [camKm[0] / KM_PER_PC, camKm[1] / KM_PER_PC, camKm[2] / KM_PER_PC];
    let bi = -1, score = Infinity;
    const p = st.positions, v = st.velocities, yrs = st.years;
    for (let i = 0; i < st.count; i++) {
      const dx = p[i * 3] + v[i * 3] * yrs - pc[0], dy = p[i * 3 + 1] + v[i * 3 + 1] * yrs - pc[1], dz = p[i * 3 + 2] + v[i * 3 + 2] * yrs - pc[2];
      const dist = Math.hypot(dx, dy, dz);
      const m = st.magOf(i) + 5 * Math.log10(dist) - 5;
      if (m > 8) continue;
      _v.set(dx / dist, dy / dist, dz / dist).project(cam);
      if (_v.z > 1) continue;
      const d = Math.hypot((_v.x * 0.5 + 0.5) * w - x, (-_v.y * 0.5 + 0.5) * h - y);
      if (d > 12 * slack) continue;
      const sc = d + m * 1.5;
      if (sc < score) { score = sc; bi = i; }
    }
    return bi >= 0 ? this.starTarget(bi) : null;
  }

  /** Is this body (planet, moon, Sun, star target) within `slack` x 14 px of the screen point? */
  isNear(b, x, y, slack = 1) {
    const cam = this.engine.nearCamera, camKm = this.engine.ctx.camKm;
    const p = b.getPositionKm(new THREE.Vector3());
    _v.set(p.x - camKm[0], p.y - camKm[1], p.z - camKm[2]);
    const dist = _v.length();
    _v.divideScalar(dist).project(cam);
    if (_v.z > 1) return false;
    const w = window.innerWidth, h = window.innerHeight;
    const disc = (b.radiusKm ?? 0) / dist / this.engine.ctx.fovRad * h;
    return Math.hypot((_v.x * 0.5 + 0.5) * w - x, (-_v.y * 0.5 + 0.5) * h - y) < Math.max(14 * slack, disc + 6);
  }

  select(t) {
    this.selected = t;
    if (!t) { $('info').classList.add('hidden'); return; }
    $('info').classList.remove('hidden');
    $('info-name').textContent = t.name;
    this.refresh();
  }

  /** Facts for the info panel (refreshed periodically because distances change). */
  refresh() {
    const t = this.selected;
    if (!t) return;
    const camKm = this.engine.ctx.camKm;
    const p = t.getPositionKm(new THREE.Vector3());
    const fromYou = Math.hypot(p.x - camKm[0], p.y - camKm[1], p.z - camKm[2]) - (t.radiusKm ?? 0);
    const rows = [];
    let type = '';
    if (t.kind === 'structure') {
      type = 'Large-scale structure';
      rows.push(['Distance', `${fmt(t.mpc * 3.26156, t.mpc < 1 ? 2 : 0)} million ly (${t.mpc} Mpc)`], ['About', t.info]);
    } else if (t.kind === 'exoplanet') {
      const p = t.planet, s = p.host;
      type = `Exoplanet · ${p.look.cls}`;
      rows.push(['Host star', `${s.host} (${s.spect ?? (s.teff ? Math.round(s.teff) + ' K' : '?')})`],
        ['Distance from Sun', `${fmt(s.dist * 3.26156, 1)} ly`],
        ['Radius', `${fmt(p.R, 2)} × Earth${p.radiusEstimated ? ' (estimated from mass)' : ''}`]);
      if (p.mass) rows.push(['Mass', `${fmt(p.mass, 2)} × Earth (${fmt(p.mass / 317.8, 3)} × Jupiter)`]);
      rows.push(['Orbit', `${fmt(p.aAU, 4)} AU · ${p.period ? fmt(p.period, 2) + ' days' : 'period unknown'} · e ${(p.ecc).toFixed(2)}`],
        ['Temperature (equilibrium)', `${fmt(p.teq)} K${p.teqEst && !p.teq ? ' (estimated)' : ''}`]);
      if (p.insol) rows.push(['Starlight received', `${fmt(p.insol, 2)} × Earth`]);
      rows.push(['Discovered', `${p.year ?? '?'} · ${p.method ?? ''}`],
        ['Appearance', 'Illustration from physics (no image exists)']);
    } else if (t.kind === 'exohost') {
      const s = t.system;
      type = `Star with ${s.planets.length} known planet${s.planets.length > 1 ? 's' : ''}`;
      rows.push(['Distance from Sun', `${fmt(s.dist * 3.26156, 1)} ly`], ['Spectral type', s.spect ?? '—'],
        ['Temperature', s.teff ? `${fmt(s.teff)} K` : '—'], ['Radius', s.radius ? `${fmt(s.radius, 2)} × Sun` : '—'],
        ['Mass', s.mass ? `${fmt(s.mass, 2)} × Sun` : '—'], ['Planets', s.planets.map((p) => p.name.replace(s.host, '').trim() || p.name).join(', ')]);
    } else if (t.kind === 'dso') {
      const o = t.dso, ph = t.photo;
      const distPc = o ? o.dist : ph.dist;
      const ly = distPc * 3.26156;
      const fmtLy = ly >= 1e6 ? `${fmt(ly / 1e6, 2)} million ly` : `${fmt(ly)} ly`;
      type = o ? (TYPE_NAMES[o.type] ?? o.type) + (o.hubble ? ` · ${o.hubble}` : '') : (ph.kind[0].toUpperCase() + ph.kind.slice(1));
      const src = o ? { measured: 'measured (SIMBAD)', redshift: 'from redshift', parallax: 'parallax', literature: 'literature', estimated: 'ESTIMATED (no measurement)' }[o.distSrc] : ph.distSrc;
      rows.push(['Distance', `${fmtLy} — ${src}`]);
      const sizePc = ph ? Math.max(ph.w, ph.h) : o.sizePc;
      if (o?.majArcmin) rows.push(['Size', `${fmt(o.sizePc * 3.26156, sizePc * 3.26 < 10 ? 2 : 0)} ly (${o.majArcmin}′ on the sky)`]);
      if (o?.vmag ?? o?.bmag) rows.push(['Brightness', `mag ${(o.vmag ?? o.bmag).toFixed(1)}`]);
      if (o?.const) rows.push(['Constellation', o.const]);
      if (o) rows.push(['Catalogue', [o.m ? `M${o.m}` : null, o.id].filter(Boolean).join(' · ')]);
      if (ph) rows.push(['Photograph', `${ph.title} — ${ph.credit}`]);
    } else if (t === this.sgrA) {
      type = 'Supermassive black hole · centre of the Milky Way';
      rows.push(['Mass', '4.30 million × Sun (GRAVITY 2019)'], ['Schwarzschild radius', '12.7 million km (0.085 AU)'],
        ['Distance from Sun', '26,670 ly (8.178 kpc)'], ['Imaged by', 'Event Horizon Telescope (2022)']);
    } else if (t === this.sun) {
      type = 'Star · G2V yellow dwarf';
      rows.push(['Radius', `${fmt(t.radiusKm)} km (109 × Earth)`], ['Surface temperature', '5,772 K'],
        ['Age', '4.6 billion years'], ['Rotation', '25.4 days (equator)']);
    } else if (t.kind === 'star') {
      const info = this.stars.info, i = t.index;
      type = `Star · ${info.spect[i] || 'spectral type unknown'}`;
      rows.push(['Distance from Sun', `${fmt(info.dist[i] * 3.26156, 2)} ly`], ['Brightness from Earth', `mag ${info.mag[i].toFixed(2)}`],
        ['Absolute magnitude', this.stars.magOf(i).toFixed(2)], ['Temperature (from colour)', `${fmt(this.stars.teff[i])} K`],
        ['Luminosity', `${fmt(Math.pow(10, -0.4 * (this.stars.magOf(i) - 4.83)), 2)} × Sun (visual)`],
        ['Radius (estimated)', `${fmt(t.radiusKm / 695700, 2)} × Sun`]);
      if (info.con[i]) rows.push(['Constellation', info.con[i]]);
    } else {
      const d = t.data;
      const kinds = { planet: 'Planet', moon: `Moon of ${t.parent?.name}`, dwarf: 'Dwarf planet', comet: 'Comet' };
      type = kinds[t.kind] ?? t.kind;
      rows.push(['Radius', `${fmt(t.radiusKm, t.radiusKm < 100 ? 1 : 0)} km`]);
      if (d.mass) rows.push(['Mass', `${(d.mass / 5.9722e24).toPrecision(3)} × Earth`]);
      if (t.kind === 'moon' && d.kepler) rows.push(['Orbit radius', `${fmt(d.kepler.a)} km`], ['Orbital period', `${fmt(Math.abs(d.moon.period), 2)} days`]);
      if (t.kind === 'planet') {
        const a = d.elements.a;
        rows.push(['Orbit', `${a.toFixed(3)} AU · ${fmt(Math.pow(a, 1.5), 2)} years`], ['Day length', `${fmt(Math.abs(d.rot), 1)} hours${d.rot < 0 ? ' (retrograde)' : ''}`]);
      }
      if ((t.kind === 'dwarf' || t.kind === 'comet') && d.kepler) {
        rows.push(['Orbit', `${d.kepler.a.toFixed(2)} AU · e ${d.kepler.e.toFixed(3)} · ${fmt(Math.pow(d.kepler.a, 1.5), 1)} years`]);
      }
      rows.push(['From the Sun', formatDistanceKm(t.pos.length())]);
      if (t.moons?.length) rows.push(['Moons in this simulator', t.moons.length]);
      rows.push(['Surface map', t.tex?.map ? 'Spacecraft imagery (NASA)' : 'Procedural (never imaged up close)']);
    }
    rows.push(['Distance from you', formatDistanceKm(Math.max(fromYou, 0))]);
    $('info-type').textContent = type;
    $('info-grid').innerHTML = rows.map(([k, v]) => `<span>${k}</span><b>${v}</b>`).join('');
  }
}
