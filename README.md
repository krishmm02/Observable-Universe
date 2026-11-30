# Observable Universe

A real-data, physically lit 3-D universe in the browser (Three.js + Vite): fly from a moon's surface
to the cosmic web of 43,000 galaxies.

## Features

- **120,000 real stars** (HYG: Hipparcos, Yale, Gliese) with true colours, brightness and motion
- **Solar system** from NASA JPL: planets, moons, 22,000 asteroids and comets with tails, positions
  computed live for the current date
- **Exoplanet systems** (NASA Exoplanet Archive) that appear as you approach their stars
- **Nebulae as 3-D volumes** built from 170+ Hubble, Webb and ESO photographs placed at their real
  positions; 4096-px versions stream in up close
- **Galaxies reconstructed in 3-D from their photographs** (M33, M83, M81, NGC 253, NGC 300, NGC 55)
- **Sagittarius A\***: a ray-traced black hole with gravitational lensing and an accretion disc
- **The Milky Way and the cosmic web** of 43,000 galaxies (2MASS Redshift Survey)
- **Physically based light**: automatic exposure like the human eye, star glare, atmospheres,
  eclipses and ring shadows
- **Auto quality**: full quality by default, lowered only if the frame rate really drops

## Controls

| Input | Action |
|---|---|
| Drag / right-drag | look around or orbit / roll |
| Mouse wheel | zoom; over a planet, moon or star: fly to it (stops at a good view) |
| W A S D, R / F, Q / E | fly, up / down, roll |
| Joystick (top right) | fly forward / turn, ▲ / ▼ up / down |
| Click / double-click | info panel / fly there |
| `/` | search for anything |
| `0`–`9`, `M` | Sun, planets, the Moon |
| `T`, `[`, `]`, `Backspace` | pause time, slower / faster, back to now |
| `Tab` | settings (quality, exposure, field of view…) |
| `H`, `P`, `L`, `O` | help, fullscreen, labels, orbit nearest body |

## Run locally

```bash
npm install
npm run dev      # open the printed URL
```

The photographs and the processed data are in the repository, so that is all you need. The data
scripts are only needed to rebuild from the raw catalogues:

```bash
npm run data     # rebuilds public/data from data/raw (catalogues not in git; see scripts/ docstrings)
npm run images   # re-downloads the 2048-px Hubble/Webb photographs
python -P scripts/fetch_hires_nebulae.py   # 4096-px nebula photos
python -P scripts/fetch_galaxy_photos.py   # whole-galaxy photos for the 3-D galaxies
```

## Hosting

`npm run build` writes a static site to `dist/` (~385 MB, ~440 files, largest ~5 MB). Serve it from a
domain root, e.g. Cloudflare Pages (build command `npm run build`, output directory `dist`).
`public/_headers` sets cache rules for the CDN and browsers; a service worker keeps photos on the
visitor's device after the first load.

## Data & image sources

See `public/data/credits.json` for the full list and licences: HYG (CC BY-SA 4.0), OpenNGC
(CC BY-SA 4.0), SIMBAD, NASA JPL Horizons & SBDB, NASA Exoplanet Archive, 2MASS Redshift Survey,
ESA/Hubble & ESA/Webb (CC BY 4.0), ESO (CC BY 4.0), Solar System Scope (CC BY 4.0), NASA (public domain).
