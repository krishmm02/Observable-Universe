# Observable Universe

A real-data, physically lit 3-D universe in the browser (Three.js + Vite): fly from a moon's surface
to the cosmic web of 43,000 galaxies.

## Run

```bash
npm install
npm run images   # downloads the Hubble/Webb photographs (~170 MB, not stored in git)
python -P scripts/fetch_hires_nebulae.py   # 4096-px nebula photos (~150 MB)
python -P scripts/fetch_galaxy_photos.py   # whole-galaxy photos for the 3-D galaxies (~23 MB)
npm run data     # rebuilds public/data from data/raw (only needed after changing the scripts)
npm run dev      # open the printed URL
```

`npm run data` needs the raw catalogues in `data/raw/` (also not in git); the download commands are in
`scripts/` (see the docstrings) — HYG, OpenNGC, SIMBAD, NASA Exoplanet Archive, 2MRS, JPL SBDB/Horizons.

## Hosting

`npm run build` writes a static site to `dist/` (~385 MB with the photographs, 437 files, largest ~5 MB).
Any static host works when the site is served from the domain root (Netlify, Cloudflare Pages, Vercel,
a custom domain). The photographs in `public/images/` are not in git, so either deploy `dist/` from a
machine that has them (e.g. `npx netlify deploy --prod --dir=dist`) or fetch them in the host's build step.

## Data & image sources

See `public/data/credits.json` for the full list and licences (HYG CC BY-SA 4.0, OpenNGC CC BY-SA 4.0,
ESA/Hubble & ESA/Webb CC BY 4.0, ESO CC BY 4.0, Solar System Scope CC BY 4.0, NASA public domain).

## Controls

Drag to look/orbit · wheel to zoom · WASD/R/F to fly · `/` search · click = info, double-click = fly there ·
`0`–`9` planets · `T`, `[`, `]` time · `Tab` settings · `H` help.
