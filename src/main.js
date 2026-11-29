import * as THREE from 'three';
import { Engine } from './core/Engine.js';
import { CameraController } from './core/CameraController.js';
import { SimTime } from './core/Time.js';
import { KM_PER_AU, SUN_IRRADIANCE_1AU, SUN_RADIUS_KM, SUN_RADIANCE } from './core/constants.js';
import { StarField } from './render/StarField.js';
import { MilkyWayBackground } from './render/MilkyWayBackground.js';
import { Sun } from './render/Sun.js';
import { SolarSystem } from './solar/SolarSystem.js';
import { Asteroids } from './solar/Sprites.js';
import { Comets } from './solar/Comets.js';
import { Hud } from './ui/Hud.js';
import { Labels } from './ui/Labels.js';
import { Search } from './ui/Search.js';
import { Navigator } from './ui/Navigator.js';
import { MilkyWay, GC_PC } from './galaxy/MilkyWay.js';
import { BlackHolePass, SGR_A_RS_KM } from './galaxy/BlackHole.js';
import { DeepSky, TYPE_NAMES } from './deepsky/DeepSky.js';
import { GalaxyModels } from './deepsky/GalaxyModels.js';
import { ExoSystems } from './exo/ExoSystems.js';
import { CosmicWeb } from './deepsky/CosmicWeb.js';
import { setupFullscreen } from './ui/Fullscreen.js';
import { setupIntro } from './ui/Intro.js';
import { setupJoystick } from './ui/Joystick.js';

setupIntro();
// keep photos / textures / data on disk after the first download (public/sw.js)
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
setupFullscreen(document.getElementById('tb-fullscreen'));   // optional: P or the toolbar button

const loadingFill = document.getElementById('loading-fill');
const loadingText = document.getElementById('loading-text');
function progress(frac, text) {
  loadingFill.style.width = `${Math.round(frac * 100)}%`;
  if (text) loadingText.textContent = text;
}

async function main() {
  const canvas = document.getElementById('view');
  const engine = new Engine(canvas);
  const ctx = engine.ctx;
  const time = new SimTime();
  ctx.days = time.d;
  ctx.years = time.years;
  const controller = new CameraController(engine.camera, canvas);

  progress(0.03, 'Loading 109,400 stars (HYG / Hipparcos)…');
  const stars = await new StarField(ctx).load('/data/stars.bin', '/data/stars_info.json');
  engine.farScene.add(stars.points);
  engine.add(stars);

  progress(0.15, 'Loading Milky Way panorama (ESO)…');
  const milkyWay = await new MilkyWayBackground(ctx).load('/textures/milkyway_panorama.jpg');
  engine.farScene.add(milkyWay.mesh);
  engine.add(milkyWay);

  progress(0.18, 'Building the Milky Way (bar, spiral arms, dust lanes)…');
  const milky = new MilkyWay(ctx);
  engine.farScene.add(milky.group);
  engine.add(milky);
  const sgrA = {
    name: 'Sagittarius A*', kind: 'blackhole', radiusKm: 1.27e7,
    pole: new THREE.Vector3(0, 0, 1),
    getPositionKm: (out) => out.copy(GC_PC).multiplyScalar(3.0856775814913673e13),
  };
  const bh = new BlackHolePass(engine, sgrA.getPositionKm);
  engine.composer.insertPass(bh, 1);
  engine.bh = bh;
  engine.add({ update: (c) => bh.prepare(c) });

  progress(0.19, 'Loading 12,159 nebulae, clusters & galaxies + Hubble/Webb photos…');
  const galaxyPhotos = await (await fetch('/data/galaxy_photos.json')).json();
  const deepSky = await new DeepSky(ctx, engine).load('/data/dso.json', '/data/nebula_images.json',
    (dsos, exclude) => new GalaxyModels(ctx, dsos, exclude, galaxyPhotos.map((p) => p.dso)));
  deepSky.models.loadPhotoModels(galaxyPhotos);   // streams in; procedural models are shown until then
  engine.farScene.add(deepSky.group);
  engine.add(deepSky);

  progress(0.195, 'Loading the cosmic web: 43,463 galaxies (2MASS Redshift Survey)…');
  const web = await new CosmicWeb(ctx).load('/data/galaxies.bin');
  engine.farScene.add(web.group);
  engine.add(web);
  engine.add({ update: () => { if (deepSky.glowUniforms) deepSky.glowUniforms.uFade.value = 1 - web.fade.value; } });

  progress(0.2, 'Loading the Sun…');
  const sun = await new Sun(ctx).load('/textures/sun.jpg');
  sun.camera = engine.camera;
  engine.nearScene.add(sun.group);
  engine.add(sun);
  // the nearest catalogued star, drawn as a real sphere when you fly close to it
  const nearStar = new Sun(ctx, { name: '', kind: 'star' });
  nearStar.camera = engine.camera;
  nearStar.enabled = false;
  engine.nearScene.add(nearStar.group);
  engine.add(nearStar);
  let nearStarIndex = -1;

  progress(0.25, 'Loading planets, moons and NASA surface maps…');
  const solar = await new SolarSystem(ctx, sun).load('/data/solar_system.json',
    (f) => progress(0.25 + f * 0.6, 'Loading planets, moons and NASA surface maps…'));
  engine.nearScene.add(solar.group, solar.orbitGroup, solar.sprites.points);
  engine.add(solar);
  const comets = new Comets(ctx, solar.bodies);
  engine.nearScene.add(comets.points);
  engine.add(comets);

  progress(0.86, 'Loading 6,445 confirmed exoplanets (NASA Exoplanet Archive)…');
  const hostStar = new Sun(ctx, { name: '', kind: 'star' });
  hostStar.camera = engine.camera;
  hostStar.enabled = false;
  engine.nearScene.add(hostStar.group);
  engine.add(hostStar);
  const exo = await new ExoSystems(ctx, engine).load('/data/exoplanets.json', hostStar);
  exo.nightFill = solar.nightFill;
  engine.nearScene.add(exo.group);
  engine.add(exo);
  engine.farScene.add(exo.makeHostSprites(stars.points.material));

  progress(0.88, 'Loading 22,428 asteroids (JPL)…');
  const asteroids = await new Asteroids(ctx).load('/data/asteroids.bin');
  engine.nearScene.add(asteroids.points);
  engine.add(asteroids);

  // ---------------------------------------------------------------- targets & navigation
  const viewDistance = (t) => {
    if (t === sun) return SUN_RADIUS_KM * 8;
    if (t.kind === 'blackhole') return SGR_A_RS_KM * 40;              // ~3.4 AU: disc fills the view
    if (t.kind === 'star' || t.kind === 'dso' || t.kind === 'exohost' || t.kind === 'structure') return t.viewDistKm;
    if (t.kind === 'exoplanet') return t.radiusKm * 5;
    return t.radiusKm * (t.ringMesh ? 6 : 4);
  };
  const goTo = (t) => controller.flyTo(t, viewDistance(t), 6);
  controller.onTargetChange = (t) => { solar.focus = t; };

  const starTarget = (i) => {
    const absMag = stars.magOf(i), T = stars.teff[i] || 5772;
    const L = Math.pow(10, -0.4 * (absMag - 4.83));
    const R = Math.sqrt(L) * Math.pow(5772 / T, 2) * SUN_RADIUS_KM;
    return {
      name: stars.label(i), kind: 'star', radiusKm: R, index: i,
      viewDistKm: Math.max(Math.sqrt(L) * KM_PER_AU, R * 30),  // the star's "habitable zone" distance
      getPositionKm: (out) => stars.positionKm(i, out),
    };
  };

  const labels = new Labels(document.getElementById('labels'), engine.nearCamera, (t) => { nav.select(t); goTo(t); });
  labels.occluders = [...solar.bodies, { pos: new THREE.Vector3(), radiusKm: SUN_RADIUS_KM }];
  labels.add(sun, 'star');
  labels.add(sgrA, 'star');
  for (const b of solar.bodies) labels.add(b, b.kind, b.kind === 'moon' ? b.parent : null);

  const search = new Search(document.getElementById('search'), document.getElementById('search-results'), goTo);
  search.add('Sun', 'our star', sun, -2);
  search.add('Sagittarius A*', 'black hole · galactic centre', sgrA, -1);
  search.add('Milky Way', 'our galaxy (view from above)', { galaxyView: true }, -1);
  for (const b of solar.bodies) {
    const sub = b.kind === 'moon' ? `moon of ${b.parent?.name}` : b.kind === 'dwarf' ? 'dwarf planet' : b.kind;
    search.add(b.name, sub, b, b.kind === 'planet' ? -1 : 0);
  }
  for (let i = 0; i < stars.count; i++) {
    const n = stars.info.label[i];
    if (/^(HIP|HD|HYG) /.test(n)) continue;
    const proper = !/^[α-ω]|^\d/.test(n);
    search.add(n, `star · ${stars.info.spect[i] || '?'} · ${(stars.info.dist[i] * 3.26156).toFixed(1)} ly`,
      { lazy: i }, proper ? 1 : 3);
  }
  // deep-sky objects: every alias is searchable
  const dsoTargets = new Map();
  const dsoTarget = (o, photo) => {
    const key = o ? o.id : photo.id;
    if (!dsoTargets.has(key)) dsoTargets.set(key, deepSky.target(o, photo));
    return dsoTargets.get(key);
  };
  const photoByDso = new Map(deepSky.cards.map((c) => [c.photo.dso, c.photo]));
  const prettyId = (id) => id.replace(/^(NGC|IC)0*(\d+)/, '$1 $2');
  for (const o of deepSky.objects) {
    const ly = o.dist * 3.26156;
    const sub = `${(TYPE_NAMES[o.type] ?? o.type).toLowerCase()} · ${ly > 1e6 ? (ly / 1e6).toFixed(1) + ' Mly' : Math.round(ly).toLocaleString() + ' ly'}`;
    const ref = { dsoRef: o };
    const famous = o.m || o.names.length || photoByDso.has(o.id);
    for (const nm of o.names) search.add(nm, sub, ref, 0.5);
    if (o.m) search.add(`M${o.m}`, sub + (o.names[0] ? ` · ${o.names[0]}` : ''), ref, 0.4);
    search.add(prettyId(o.id), sub + (o.names[0] ? ` · ${o.names[0]}` : ''), ref, famous ? 1 : 4);
  }
  for (const c of deepSky.cards) if (!c.photo.dso) search.add(c.photo.names[0] ?? c.photo.title, `${c.photo.kind} · ${c.photo.telescope} photo`, { photoRef: c.photo }, 0.5);
  // labels: Messier objects and photographed objects, once they are reasonably large on screen
  const labelled = new Set();
  for (const o of deepSky.objects) {
    if (!(o.m || photoByDso.has(o.id))) continue;
    const t = dsoTarget(o, photoByDso.get(o.id));
    labels.add(t, 'dso', null, 14);
    labelled.add(t);
  }
  for (const c of deepSky.cards) if (!c.photo.dso) { const t = dsoTarget(null, c.photo); labels.add(t, 'dso', null, 14); labelled.add(t); }
  const _lp = new THREE.Vector3();
  engine.add({ update: (c) => {
    const proj = c.viewportHeight.value / (2 * Math.tan(c.fovRad / 2));
    for (const t of labelled) {
      t.getPositionKm(_lp);
      const d = Math.hypot(_lp.x - c.camKm[0], _lp.y - c.camKm[1], _lp.z - c.camKm[2]);
      t.discPx = (t.radiusKm * 20 / d) * proj;     // radiusKm = 5% of size -> ×20 = full size
    }
  } });

  // large-scale structure landmarks
  for (const s of web.structures) {
    labels.add(s, 'structure', null, 1);
    search.add(s.name, `large-scale structure · ${(s.mpc * 3.26156).toFixed(s.mpc < 1 ? 1 : 0)} million ly`, s, 0.3);
  }
  search.add('Cosmic web', 'view the large-scale structure of the universe', { universeView: true }, 0.2);

  // exoplanets & their host stars
  for (const s of exo.systems) {
    const ly = (s.dist * 3.26156).toFixed(s.dist < 30 ? 1 : 0);
    search.add(s.host, `star with ${s.planets.length} planet${s.planets.length > 1 ? 's' : ''} · ${ly} ly`, { exoHost: s }, 1.5);
    for (const p of s.planets) search.add(p.name, `exoplanet · ${p.R.toFixed(1)} R⊕ · ${ly} ly`, { exoPlanet: p }, 1.2);
  }
  // planet labels come and go with their system
  exo.onActivate = (s) => {
    s._labels = s.planets.map((p) => { const t = exo.planetTarget(p); labels.add(t, 'exoplanet'); return t; });
    s._hostT = exo.hostTarget(s);
    labels.add(s._hostT, 'exohost');
  };
  exo.onDeactivate = (s) => { for (const t of s._labels ?? []) labels.remove(t); if (s._hostT) labels.remove(s._hostT); };

  // star targets are built lazily
  const pickTarget = search.onPick;
  search.onPick = (t) => {
    if (t.galaxyView) return nav.scalePreset('galaxy');
    if (t.universeView) return nav.scalePreset('universe');
    if (t.dsoRef) t = dsoTarget(t.dsoRef, photoByDso.get(t.dsoRef.id));
    else if (t.photoRef) t = dsoTarget(null, t.photoRef);
    else if (t.lazy !== undefined) t = starTarget(t.lazy);
    else if (t.exoHost) t = exo.hostTarget(t.exoHost);
    else if (t.exoPlanet) t = exo.planetTarget(t.exoPlanet);
    nav.select(t);
    pickTarget(t);
  };

  // ---------------------------------------------------------------- nearest object & co-moving frame
  let starCache = { distKm: Infinity, name: '', index: -1 }, starCacheAge = Infinity;
  const lastQueryPos = new THREE.Vector3(Infinity, 0, 0);
  controller.nearestProvider = (pos) => {
    starCacheAge += ctx.dt;
    const moved = pos.distanceTo(lastQueryPos);
    if (!Number.isFinite(starCache.distKm) || (starCacheAge > 0.25 && moved > 1e-3 * starCache.distKm)) {
      starCache = stars.nearest(pos);
      lastQueryPos.copy(pos);
      starCacheAge = 0;
    }
    const sunSurface = Math.max(pos.length() - sun.radiusKm, 0);
    let best = { distKm: sunSurface, name: 'Sun', body: sun };
    const nb = solar.nearest(pos);
    if (nb.distKm < best.distKm) best = nb;
    if (starCache.distKm < best.distKm) best = starCache;
    if (exo.nearestSystem) {
      const dx = Math.max(pos.distanceTo(exo.nearestSystem.posKm) - exo.nearestSystem.radiusKm, 0);
      if (dx < best.distKm) best = { distKm: dx, name: exo.nearestSystem.host };
      if (exo.active) for (const m of exo.active.meshes) {
        const d = Math.max(pos.distanceTo(m.posKm) - m.p.rKm, 0);
        if (d < best.distKm) best = { distKm: d, name: m.p.name };
      }
    }
    return best;
  };

  // Ride along with the body whose gravity dominates (so planets don't race away in free flight)
  let anchor = null;
  const anchorLast = new THREE.Vector3();
  function updateAnchor() {
    if (anchor && controller.mode === 'fly') controller.pos.add(_d.subVectors(anchor.pos, anchorLast));
    let best = null;
    for (const b of solar.bodies) {
      const dist = controller.pos.distanceTo(b.pos);
      if (dist < b.influenceKm && (!best || b.influenceKm < best.influenceKm)) best = b;
    }
    anchor = best;
    if (anchor) anchorLast.copy(anchor.pos);
  }
  const _d = new THREE.Vector3();

  // ---------------------------------------------------------------- start beside Earth
  const earth = solar.byKey.get('earth');
  {
    const sunDir = earth.pos.clone().negate().normalize();
    const side = new THREE.Vector3().crossVectors(sunDir, earth.pole).normalize();
    const dir = sunDir.clone().multiplyScalar(Math.cos(1.05)).addScaledVector(side, Math.sin(1.05))
      .addScaledVector(earth.pole, 0.25).normalize();
    controller.pos.copy(earth.pos).addScaledVector(dir, earth.radiusKm * 3.2);
    controller.setOrbit(earth);
    anchorLast.copy(earth.pos);
  }

  const hud = new Hud({ engine, controller, time, stars });
  setupJoystick(document.getElementById('joystick'), controller);
  engine.motionProvider = () => controller.isMoving();   // dynamic resolution
  const nav = new Navigator({ engine, controller, solar, sun, stars, goTo, starTarget, viewDistance, sgrA });
  let infoT = 0;
  engine.add({ update: (c) => { infoT += c.dt; if (infoT > 0.5) { infoT = 0; nav.refresh(); } } });
  const srcDir = new THREE.Vector3();
  const _o = new THREE.Vector3();

  /** Fraction of the solar disc visible from `pos` (planets and moons can eclipse it). */
  function discOverlap(r1, r2, d) {
    if (d >= r1 + r2) return 0;
    if (d <= Math.abs(r1 - r2)) return Math.PI * Math.min(r1, r2) ** 2;
    const a = r1 * r1 * Math.acos(THREE.MathUtils.clamp((d * d + r1 * r1 - r2 * r2) / (2 * d * r1), -1, 1));
    const b = r2 * r2 * Math.acos(THREE.MathUtils.clamp((d * d + r2 * r2 - r1 * r1) / (2 * d * r2), -1, 1));
    const c = 0.5 * Math.sqrt(Math.max((-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2), 0));
    return a + b - c;
  }
  function sunVisibleFraction(pos, dSun, sunDir) {
    const rs = Math.asin(Math.min(SUN_RADIUS_KM / dSun, 1));
    let vis = 1;
    for (const b of solar.bodies) {
      _o.subVectors(b.pos, pos);
      const dO = _o.length();
      if (dO > dSun || dO < b.radiusKm) continue;
      const ro = Math.asin(b.radiusKm / dO);
      const sep = Math.acos(THREE.MathUtils.clamp(_o.dot(sunDir) / dO, -1, 1));
      if (sep > rs + ro) continue;
      vis -= discOverlap(rs, ro, sep) / (Math.PI * rs * rs);
    }
    return Math.max(vis, 0);
  }

  const hotkeys = { Digit0: 'sun', Digit1: 'mercury', Digit2: 'venus', Digit3: 'earth', Digit4: 'mars',
    Digit5: 'jupiter', Digit6: 'saturn', Digit7: 'uranus', Digit8: 'neptune', Digit9: 'pluto', KeyM: 'moon' };
  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement) return;
    if (hotkeys[e.code]) { const k = hotkeys[e.code]; goTo(k === 'sun' ? sun : solar.byKey.get(k)); return; }
    switch (e.code) {
      case 'KeyH': hud.toggleHelp(); break;
      case 'Tab': e.preventDefault(); document.getElementById('settings').classList.toggle('hidden'); break;
      case 'Slash': e.preventDefault(); search.focus(); break;
      case 'KeyT': time.togglePause(); break;
      case 'BracketLeft': time.slower(); break;
      case 'BracketRight': time.faster(); break;
      case 'Backspace': time.resetToNow(); break;
      case 'KeyO': {
        const n = controller.nearest;
        controller.setOrbit(n.body && n.body !== sun ? n.body : sun);
        break;
      }
      case 'KeyL':
        solar.showOrbits = !solar.showOrbits;
        labels.visible = solar.showOrbits;
        break;
    }
  });

  engine.add({ update: (c) => labels.update(c.camKm) });
  document.getElementById('set-keepstars').addEventListener('change', (e) => { ctx.keepStars = e.target.checked; });
  document.getElementById('set-night').addEventListener('input', (e) => {
    solar.nightFill = +e.target.value / 100;
    exo.nightFill = solar.nightFill;
    document.getElementById('set-night-val').textContent = `${e.target.value}%${+e.target.value === 0 ? ' (physical)' : ''}`;
  });
  document.getElementById('set-asteroids').addEventListener('change', (e) => {
    asteroids.uniforms.uBoost.value = e.target.checked ? 1e6 : 1;
  });

  engine.start((dt) => {
    time.update(dt);
    ctx.years = time.years;
    ctx.days = time.d;
    solar.computePositions(time.d);
    updateAnchor();
    controller.update(dt);
    ctx.camKm[0] = controller.pos.x;
    ctx.camKm[1] = controller.pos.y;
    ctx.camKm[2] = controller.pos.z;

    // Bright unresolved sources for eye adaptation: the Sun and the nearest catalogued star
    const exp = engine.exposure;
    // far out among the galaxies the camera behaves like a long-exposure photograph (galaxies are faint)
    const fromSunPc = controller.pos.length() / 3.0856775814913673e13;
    exp.sensitivityEV = 5 * THREE.MathUtils.smoothstep(fromSunPc, 2500, 20000) + 7 * THREE.MathUtils.smoothstep(fromSunPc, 1e6, 3e7);
    const dSun = controller.pos.length();
    if (dSun > 0) {
      srcDir.copy(controller.pos).negate().divideScalar(dSun);
      const vis = sunVisibleFraction(controller.pos, dSun, srcDir);
      if (vis > 0) exp.addPointSource(vis * SUN_IRRADIANCE_1AU / Math.pow(dSun / KM_PER_AU, 2), srcDir, engine.camera);
    }
    if (starCache.index >= 0) {
      if (starCache.index !== nearStarIndex) {
        nearStarIndex = starCache.index;
        const t = starTarget(nearStarIndex);
        const L = Math.pow(10, -0.4 * (stars.magOf(nearStarIndex) - 4.83));
        nearStar.setStar({ name: t.name, teff: stars.teff[nearStarIndex] || 5772, radiusKm: t.radiusKm,
          radiance: SUN_RADIANCE * L / Math.pow(t.radiusKm / SUN_RADIUS_KM, 2) });
        nearStar.enabled = true;
      }
      stars.positionKm(nearStarIndex, nearStar.positionKm);
      stars.positionKm(starCache.index, srcDir).sub(controller.pos);
      const dPc = srcDir.length() / 3.0856775814913673e13;
      srcDir.normalize();
      exp.addPointSource(Math.pow(10, -0.4 * (stars.magOf(starCache.index) + 5 * Math.log10(dPc) - 5)), srcDir, engine.camera);
      // the nearest star keeps its point + glare (like our Sun), drawn at its exact position so it
      // sits precisely on the sphere (float32 sprite positions drift by ~0.05 AU at a few parsecs)
      stars.setNear(nearStar.enabled ? nearStarIndex : -1, engine.ctx.camKm);
    }
    if (exo.active) {
      const s = exo.active;
      srcDir.copy(s.posKm).sub(controller.pos);
      const dAU = srcDir.length() / KM_PER_AU;
      srcDir.normalize();
      exp.addPointSource(SUN_IRRADIANCE_1AU * s.lumEst / (dAU * dAU), srcDir, engine.camera);
      if (nearStar.enabled && nearStar.positionKm.distanceTo(s.posKm) < 0.02 * 3.0856775814913673e13) nearStar.enabled = false;
    }
    hud.update(dt);
  });

  progress(1, 'Ready');
  setTimeout(() => {
    document.getElementById('loading').classList.add('done');
    document.getElementById('search-box').classList.remove('hidden');
    nav.show();
    hud.show();
  }, 300);

  Object.assign(window, { engine, controller, time, stars, sun, solar, asteroids, comets, nav, milky, sgrA, deepSky, exo, web });
}

main().catch((err) => {
  console.error(err);
  loadingText.textContent = `Error: ${err.message}`;
});
