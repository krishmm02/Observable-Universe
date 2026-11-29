"""Turn the raw catalogs in data/raw/ into compact files the browser loads.

Coordinate frame for everything: heliocentric GALACTIC cartesian, in parsecs.
  +x -> galactic centre (l=0, b=0)   +y -> l=90 (direction of rotation)   +z -> north galactic pole

Outputs (public/data/):
  stars.bin         Float32 x8 per star: x,y,z [pc], vx,vy,vz [pc/yr], absmag, Teff [K]
  stars_info.json   per-star label / spectral type / apparent mag / distance (same order)
  dso.json          nebulae, clusters, galaxies from OpenNGC (+ distances, + Hubble/Webb images)
  exoplanets.json   confirmed planets grouped by host system
  galaxies.bin      2MRS galaxies, Float32 x6: x,y,z [pc], absK, radius [pc], T-type
  credits.json      data & image attribution
Textures go to public/textures/.
"""
from __future__ import annotations

import csv
import io
import json
import math
import re
import statistics
import struct
import sys
import time
import urllib.parse
import urllib.request
from collections import defaultdict
from pathlib import Path

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None
ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
OUT = ROOT / "public" / "data"
TEX = ROOT / "public" / "textures"
SIMBAD_TAP = "https://simbad.harvard.edu/simbad/sim-tap/sync"
H0 = 70.0          # km/s/Mpc
C_KMS = 299792.458

# ICRS -> Galactic rotation (Hipparcos / ESA 1997)
EQ2GAL = np.array([
    [-0.0548755604, -0.8734370902, -0.4838350155],
    [+0.4941094279, -0.4448296300, +0.7469822445],
    [-0.8676661490, -0.1980763734, +0.4559837762],
])


def radec_to_gal(ra_deg: float, dec_deg: float, dist: float) -> tuple[float, float, float]:
    ra, dec = math.radians(ra_deg), math.radians(dec_deg)
    v = np.array([math.cos(dec) * math.cos(ra), math.cos(dec) * math.sin(ra), math.sin(dec)])
    g = EQ2GAL @ v * dist
    return float(g[0]), float(g[1]), float(g[2])


def lb_to_gal(l_deg: float, b_deg: float, dist: float) -> tuple[float, float, float]:
    l, b = math.radians(l_deg), math.radians(b_deg)
    return dist * math.cos(b) * math.cos(l), dist * math.cos(b) * math.sin(l), dist * math.sin(b)


def fnum(s: str | None) -> float | None:
    try:
        v = float(s)
        return v if math.isfinite(v) else None
    except (TypeError, ValueError):
        return None


def bv_to_teff(bv: float) -> float:
    """Ballesteros (2012) colour-temperature relation."""
    bv = min(max(bv, -0.4), 2.0)
    return 4600.0 * (1.0 / (0.92 * bv + 1.7) + 1.0 / (0.92 * bv + 0.62))


SPECT_TEFF = {"O": 35000, "B": 15000, "A": 8500, "F": 6500, "G": 5600, "K": 4400, "M": 3200,
              "L": 2000, "T": 1200, "W": 40000, "C": 3000, "S": 3200, "D": 15000}

GREEK = {"Alp": "α", "Bet": "β", "Gam": "γ", "Del": "δ", "Eps": "ε", "Zet": "ζ", "Eta": "η", "The": "θ",
         "Iot": "ι", "Kap": "κ", "Lam": "λ", "Mu": "μ", "Nu": "ν", "Xi": "ξ", "Omi": "ο", "Pi": "π",
         "Rho": "ρ", "Sig": "σ", "Tau": "τ", "Ups": "υ", "Phi": "φ", "Chi": "χ", "Psi": "ψ", "Ome": "ω"}


# ----------------------------------------------------------------------------- stars
def build_stars() -> int:
    src = RAW / "hyg" / "hygdata_v41.csv"
    rows, info = [], {"label": [], "spect": [], "mag": [], "dist": [], "hip": [], "con": []}
    with src.open(encoding="utf-8") as f:
        for r in csv.DictReader(f):
            if r["proper"] == "Sol":
                continue  # the Sun is rendered by the engine itself
            dist = fnum(r["dist"])
            if dist is None or dist <= 0 or dist >= 100000:  # 100000 = HYG "unknown parallax"
                continue
            x, y, z = (fnum(r[k]) or 0.0 for k in ("x", "y", "z"))
            vx, vy, vz = (fnum(r[k]) or 0.0 for k in ("vx", "vy", "vz"))
            gx, gy, gz = EQ2GAL @ np.array([x, y, z])
            gvx, gvy, gvz = EQ2GAL @ np.array([vx, vy, vz])
            absmag = fnum(r["absmag"])
            if absmag is None:
                continue
            ci = fnum(r["ci"])
            spect = (r["spect"] or "").strip()
            teff = bv_to_teff(ci) if ci is not None else SPECT_TEFF.get(spect[:1].upper(), 5600)
            rows.append((gx, gy, gz, gvx, gvy, gvz, absmag, teff))

            label = r["proper"].strip()
            if not label:
                bayer, flam, con = r["bayer"].strip(), r["flam"].strip(), r["con"].strip()
                if bayer:
                    m = re.match(r"([A-Za-z]+)(-?\d*)", bayer)
                    g = GREEK.get(m.group(1), m.group(1)) if m else bayer
                    label = f"{g}{m.group(2).lstrip('-') if m else ''} {con}".strip()
                elif flam:
                    label = f"{flam} {con}"
                elif r["hip"]:
                    label = f"HIP {r['hip']}"
                elif r["hd"]:
                    label = f"HD {r['hd']}"
                elif r["gl"]:
                    label = r["gl"].strip()
                else:
                    label = f"HYG {r['id']}"
            info["label"].append(label)
            info["spect"].append(spect)
            info["mag"].append(round(fnum(r["mag"]) or 99.0, 2))
            info["dist"].append(round(dist, 3))
            info["hip"].append(int(r["hip"]) if r["hip"] else 0)
            info["con"].append(r["con"].strip())

    arr = np.asarray(rows, dtype=np.float32)
    (OUT / "stars.bin").write_bytes(arr.tobytes())
    (OUT / "stars_info.json").write_text(json.dumps(info, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"stars: {len(arr):,} -> stars.bin ({arr.nbytes / 1e6:.1f} MB)")
    return len(arr)


# ----------------------------------------------------------------------------- SIMBAD helpers
def norm_id(s: str) -> str | None:
    """'NGC  224' / 'NGC0224' / 'Messier 31' / 'M  31' -> 'NGC224' / 'M31'. Sub-components rejected."""
    s = s.strip().replace("Messier", "M")
    m = re.fullmatch(r"(NGC|IC|M)\s*0*(\d+)\s*([A-Z]?)", s, re.I)
    if not m:
        return None
    return f"{m.group(1).upper()}{m.group(2)}{m.group(3).upper()}"


def simbad_query(adql: str, cache: Path) -> list[dict]:
    if not cache.exists():
        data = urllib.parse.urlencode({"request": "doQuery", "lang": "adql", "format": "csv",
                                       "maxrec": "2000000", "query": adql}).encode()
        req = urllib.request.Request(SIMBAD_TAP, data=data, headers={"User-Agent": "galaxy-sim"})
        with urllib.request.urlopen(req, timeout=600) as r:
            cache.write_bytes(r.read())
        time.sleep(1)
    with cache.open(encoding="utf-8") as f:
        return list(csv.DictReader(f))


UNIT_PC = {"pc": 1.0, "kpc": 1e3, "Mpc": 1e6}


def simbad_tables(extra_ids: list[str]) -> tuple[dict, dict]:
    """Return ({key: [dist_pc,...]}, {key: basic-row}) keyed by normalised ids (NGC/IC/M) and raw extra ids."""
    dists: dict[str, list[float]] = defaultdict(list)
    basic: dict[str, dict] = {}
    rows_d = simbad_query("", RAW / "simbad" / "dist.csv")
    rows_b = simbad_query("", RAW / "simbad" / "basic.csv")
    if extra_ids:
        quoted = ",".join("'" + i.replace("'", "''") + "'" for i in extra_ids)
        rows_d += simbad_query(
            f"SELECT i.id, d.dist, d.unit FROM ident AS i JOIN mesDistance AS d ON d.oidref=i.oidref WHERE i.id IN ({quoted})",
            RAW / "simbad" / "dist_extra.csv")
        rows_b += simbad_query(
            f"SELECT i.id, b.otype, b.rvz_redshift, b.plx_value, b.ra, b.dec FROM ident AS i JOIN basic AS b ON b.oid=i.oidref WHERE i.id IN ({quoted})",
            RAW / "simbad" / "basic_extra.csv")

    def key(raw: str) -> str:
        return norm_id(raw) or re.sub(r"\s+", " ", raw.strip())

    for r in rows_d:
        d, u = fnum(r["dist"]), (r["unit"] or "").strip()
        if d and d > 0 and u in UNIT_PC:
            dists[key(r["id"])].append(d * UNIT_PC[u])
    for r in rows_b:
        basic[key(r["id"])] = r
    return dists, basic


# ----------------------------------------------------------------------------- deep-sky objects
DSO_KEEP = {"OCl", "GCl", "Cl+N", "*Ass", "G", "GPair", "GTrpl", "GGroup", "PN", "HII", "Neb", "RfN",
            "EmN", "SNR", "DrkN"}
# Typical distances used ONLY when no measurement exists (flagged "estimated" in the output)
TYPICAL_PC = {"OCl": 2000, "Cl+N": 2000, "*Ass": 1500, "GCl": 12000, "PN": 2500, "HII": 2500,
              "Neb": 1500, "RfN": 500, "EmN": 1500, "SNR": 3000, "DrkN": 400}
TYPICAL_GALAXY_ABSMAG = -20.5


def addendum_simbad_names(name: str) -> list[str]:
    """Candidate SIMBAD spellings for an OpenNGC addendum identifier."""
    out = []
    rules = [
        (r"ESO0*(\d+)-0*(\d+)", lambda m: [f"ESO {m[1]}-{m[2]}"]),
        (r"PGC0*(\d+)", lambda m: [f"PGC {m[1]}"]),
        (r"UGC0*(\d+)", lambda m: [f"UGC {m[1]}"]),
        (r"Mel0*(\d+)", lambda m: [f"Cl Melotte {m[1]}", f"Melotte {m[1]}"]),
        (r"Cl0*(\d+)", lambda m: [f"Cl Collinder {m[1]}", f"Collinder {m[1]}"]),
        (r"B0*(\d+)", lambda m: [f"Barnard {m[1]}", f"LDN {m[1]}"]),
        (r"HCG0*(\d+)", lambda m: [f"HCG {m[1]}"]),
        (r"MWSC0*(\d+)", lambda m: [f"MWSC {m[1]}"]),
        (r"H0*(\d+)", lambda m: [f"Cl Harvard {m[1]}"]),
    ]
    for pat, fn in rules:
        m = re.fullmatch(pat, name)
        if m:
            out += fn(m)
    return out


# Well-established distances for famous objects SIMBAD can't resolve by catalog id (pc)
MANUAL_DIST = {
    "ESO056-115": 49_590,      # LMC, Pietrzynski+ 2019 (eclipsing binaries)
    "Mel022": 136.2,           # Pleiades, Gaia DR2 (Abramson 2018)
    "C041": 47.0,              # Hyades, Gaia DR2
    "B033": 400.0,             # Horsehead / Orion B
    "C099": 180.0,             # Coalsack
    "C014": 2300.0,            # Double Cluster
    "Mel111": 86.0,            # Coma Star Cluster
    "HCG092": 88e6,            # Stephan's Quintet (non-NGC7320 members)
}


def parse_sexa(s: str, hours: bool) -> float | None:
    if not s:
        return None
    m = re.fullmatch(r"([+-]?)(\d+):(\d+):([\d.]+)", s.strip())
    if not m:
        return None
    sign = -1.0 if m.group(1) == "-" else 1.0
    v = int(m.group(2)) + int(m.group(3)) / 60 + float(m.group(4)) / 3600
    return sign * v * (15.0 if hours else 1.0)


def match_images() -> dict[str, list[dict]]:
    path = OUT / "dso_images.json"
    if not path.exists():
        return {}
    by_key: dict[str, list[dict]] = defaultdict(list)
    for img in json.loads(path.read_text(encoding="utf-8")):
        for n in img["names"]:
            k = norm_id(n) or n.strip().lower()
            by_key[k].append(img)
    return by_key


def build_dso() -> int:
    rows = []
    for fn in ("NGC.csv", "addendum.csv"):
        with (RAW / "openngc" / fn).open(encoding="utf-8") as f:
            rows += [r for r in csv.DictReader(f, delimiter=";") if r["Type"] in DSO_KEEP]

    extra_ids = sorted({c for r in rows if not norm_id(r["Name"]) for c in addendum_simbad_names(r["Name"])})
    dists, basic = simbad_tables(extra_ids)
    images = match_images()

    objs, used_imgs = [], set()
    src_count = defaultdict(int)
    for r in rows:
        name = r["Name"]
        key = norm_id(name)
        keys = [k for k in [key, f"M{int(r['M'])}" if r["M"] else None] if k]
        keys += addendum_simbad_names(name)
        ra = parse_sexa(r["RA"], True)
        dec = parse_sexa(r["Dec"], False)
        if ra is None or dec is None:
            continue
        t = r["Type"]
        is_gal = t in {"G", "GPair", "GTrpl", "GGroup"}

        d, dsrc = None, None
        meas = [v for k in keys for v in dists.get(k, [])]
        if name in MANUAL_DIST:
            d, dsrc = MANUAL_DIST[name], "literature"
        elif meas:
            d, dsrc = statistics.median(meas), "measured"
        if d is None:
            z = fnum(r["Redshift"])
            b = next((basic[k] for k in keys if k in basic), None)
            if z is None and b:
                z = fnum(b["rvz_redshift"])
            if z is None and fnum(r["RadVel"]):
                z = fnum(r["RadVel"]) / C_KMS
            if is_gal and z and z > 0.003:
                d, dsrc = z * C_KMS / H0 * 1e6, "redshift"
            elif b and fnum(b["plx_value"]) and fnum(b["plx_value"]) > 0.25 and not is_gal:
                d, dsrc = 1000.0 / fnum(b["plx_value"]), "parallax"
        if d is None:
            mag = fnum(r["V-Mag"]) or fnum(r["B-Mag"])
            if is_gal:
                d = 10 ** ((((mag or 13.0) - TYPICAL_GALAXY_ABSMAG) + 5) / 5)
            else:
                d = TYPICAL_PC.get(t, 2000)
            dsrc = "estimated"
        src_count[dsrc] += 1

        x, y, zc = radec_to_gal(ra, dec, d)
        maj, mnr = fnum(r["MajAx"]), fnum(r["MinAx"])
        size_pc = d * math.radians((maj or 1.0) / 60.0)
        common = [c.strip() for c in (r["Common names"] or "").split(",") if c.strip()]

        imgs = []
        for k in keys + [c.lower() for c in common]:
            for img in images.get(k, []):
                if img["id"] not in {i["id"] for i in imgs}:
                    imgs.append(img)
        used_imgs.update(i["id"] for i in imgs)

        objs.append({
            "id": name,
            "m": int(r["M"]) if r["M"] else None,
            "names": common,
            "type": t,
            "pos": [round(x, 3), round(y, 3), round(zc, 3)],
            "dist": round(d, 2),
            "distSrc": dsrc,
            "sizePc": round(size_pc, 4),
            "majArcmin": maj,
            "axisRatio": round(mnr / maj, 3) if maj and mnr else None,
            "pa": fnum(r["PosAng"]),
            "vmag": fnum(r["V-Mag"]),
            "bmag": fnum(r["B-Mag"]),
            "hubble": r["Hubble"] or None,
            "const": r["Const"] or None,
            "images": [{k: i[k] for k in ("id", "file", "telescope", "title", "credit", "width", "height")} for i in imgs],
        })

    objs.sort(key=lambda o: (o["m"] is None, o["m"] or 0, o["vmag"] if o["vmag"] is not None else 99))
    (OUT / "dso.json").write_text(json.dumps(objs, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"dso: {len(objs):,} objects, distances: {dict(src_count)}, images matched: {len(used_imgs)}")
    return len(objs)


# ----------------------------------------------------------------------------- exoplanets
def build_exoplanets() -> int:
    systems: dict[str, dict] = {}
    with (RAW / "exoplanets" / "pscomppars.csv").open(encoding="utf-8") as f:
        for r in csv.DictReader(f):
            host = r["hostname"]
            dist, ra, dec = fnum(r["sy_dist"]), fnum(r["ra"]), fnum(r["dec"])
            if dist is None or ra is None or dec is None:
                continue
            if host not in systems:
                lum = fnum(r["st_lum"])
                systems[host] = {
                    "host": host,
                    "pos": [round(v, 4) for v in radec_to_gal(ra, dec, dist)],
                    "dist": round(dist, 3),
                    "teff": fnum(r["st_teff"]),
                    "radius": fnum(r["st_rad"]),     # solar radii
                    "mass": fnum(r["st_mass"]),      # solar masses
                    "lum": round(10 ** lum, 6) if lum is not None else None,  # solar luminosities
                    "spect": r["st_spectype"] or None,
                    "vmag": fnum(r["sy_vmag"]),
                    "nstars": int(r["sy_snum"] or 1),
                    "planets": [],
                }
            systems[host]["planets"].append({
                "name": r["pl_name"],
                "method": r["discoverymethod"],
                "year": int(r["disc_year"]) if r["disc_year"] else None,
                "period": fnum(r["pl_orbper"]),     # days
                "a": fnum(r["pl_orbsmax"]),         # AU
                "e": fnum(r["pl_orbeccen"]),
                "inc": fnum(r["pl_orbincl"]),       # deg
                "radius": fnum(r["pl_rade"]),       # Earth radii
                "mass": fnum(r["pl_bmasse"]),       # Earth masses
                "teq": fnum(r["pl_eqt"]),           # K
                "insol": fnum(r["pl_insol"]),       # Earth flux
            })
    out = sorted(systems.values(), key=lambda s: s["dist"])
    for s in out:
        s["planets"].sort(key=lambda p: p["a"] or (p["period"] or 0) / 365)
    (OUT / "exoplanets.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    n = sum(len(s["planets"]) for s in out)
    print(f"exoplanets: {n:,} planets in {len(out):,} systems")
    return n


# ----------------------------------------------------------------------------- 2MRS galaxies
def build_galaxies() -> int:
    rows = []
    with (RAW / "2mrs" / "catalog" / "2mrs_1175_done.dat").open(encoding="utf-8") as f:
        for line in f:
            if line.startswith("#") or not line.strip():
                continue
            p = line.split()
            l, b, k = float(p[3]), float(p[4]), float(p[5])
            r_ext, ba, gtype, v = float(p[19]), float(p[20]), p[22], float(p[24])
            if v < 300:      # Local Group & nearby: peculiar velocities dominate; covered by OpenNGC
                continue
            d_pc = v / H0 * 1e6
            x, y, z = lb_to_gal(l, b, d_pc)
            absk = k - 5 * math.log10(d_pc / 10)
            radius_pc = d_pc * math.radians(10 ** r_ext / 3600)
            m = re.match(r"-?\d+", gtype)
            ttype = int(m.group()) if m else 98
            rows.append((x, y, z, absk, radius_pc, ttype))
    arr = np.asarray(rows, dtype=np.float32)
    (OUT / "galaxies.bin").write_bytes(arr.tobytes())
    print(f"2mrs galaxies: {len(arr):,} -> galaxies.bin ({arr.nbytes / 1e6:.1f} MB)")
    return len(arr)


# ----------------------------------------------------------------------------- textures
def build_textures() -> None:
    TEX.mkdir(parents=True, exist_ok=True)
    src = RAW / "textures"
    jobs = [  # (source, output, max width, mode)
        ("8k_sun.jpg", "sun.jpg", 4096, "RGB"),
        ("8k_mercury.jpg", "mercury.jpg", 4096, "RGB"),
        ("8k_venus_surface.jpg", "venus_surface.jpg", 4096, "RGB"),
        ("4k_venus_atmosphere.jpg", "venus_atmosphere.jpg", 4096, "RGB"),
        ("8k_earth_daymap.jpg", "earth_day.jpg", 8192, "RGB"),
        ("8k_earth_nightmap.jpg", "earth_night.jpg", 4096, "RGB"),
        ("8k_earth_clouds.jpg", "earth_clouds.jpg", 4096, "L"),
        ("2k_earth_normal_map.tif", "earth_normal.png", 2048, "RGB"),
        ("2k_earth_specular_map.tif", "earth_specular.jpg", 2048, "L"),
        ("8k_moon.jpg", "moon.jpg", 4096, "RGB"),
        ("8k_mars.jpg", "mars.jpg", 4096, "RGB"),
        ("8k_jupiter.jpg", "jupiter.jpg", 4096, "RGB"),
        ("8k_saturn.jpg", "saturn.jpg", 4096, "RGB"),
        ("8k_saturn_ring_alpha.png", "saturn_ring.png", 4096, "RGBA"),
        ("2k_uranus.jpg", "uranus.jpg", 2048, "RGB"),
        ("2k_neptune.jpg", "neptune.jpg", 2048, "RGB"),
    ]
    for s, o, w, mode in jobs:
        out = TEX / o
        if out.exists():
            continue
        im = Image.open(src / s).convert(mode)
        if im.width > w:
            im = im.resize((w, max(1, round(im.height * w / im.width))), Image.LANCZOS)
        if o.endswith(".png"):
            im.save(out, optimize=True)
        else:
            im.save(out, "JPEG", quality=90, optimize=True)
    mw = TEX / "milkyway_panorama.jpg"
    if not mw.exists():
        im = Image.open(RAW / "milkyway" / "eso0932a.jpg").convert("RGB")
        im.resize((4096, 2048), Image.LANCZOS).save(mw, "JPEG", quality=90, optimize=True)
    print(f"textures: {len(list(TEX.iterdir()))} files in public/textures")



# ----------------------------------------------------------------------------- photo placement in 3-D
def _parse_ra(s: str) -> float | None:
    m = re.match(r"\s*(\d+)\s+(\d+)\s+([\d.]+)", s or "")
    return (int(m[1]) + int(m[2]) / 60 + float(m[3]) / 3600) * 15 if m else None


def _parse_dec(s: str) -> float | None:
    m = re.match(r"\s*([+-]?)(\d+)\D+(\d+)\D+([\d.]+)", s or "")
    if not m:
        return None
    v = int(m[2]) + int(m[3]) / 60 + float(m[4]) / 3600
    return -v if m[1] == "-" else v


def _parse_fov(s: str) -> tuple[float, float] | None:
    m = re.match(r"\s*([\d.]+)\s*x\s*([\d.]+)\s*(arcminutes|arcseconds|degrees)", s or "")
    if not m:
        return None
    k = {"arcminutes": 1.0, "arcseconds": 1 / 60, "degrees": 60.0}[m[3]]
    return float(m[1]) * k, float(m[2]) * k


def _parse_orient(s: str) -> float:
    m = re.search(r"North is\s*([\d.]+)\D*?(left|right)", s or "")
    if not m:
        return 0.0
    return float(m[1]) * (1 if m[2] == "left" else -1)


def _parse_dist_ly(s: str) -> float | None:
    m = re.match(r"\s*([\d.,]+)\s*(million|billion)?\s*light", (s or "").replace("\xa0", " "))
    if not m:
        return None
    v = float(m[1].replace(",", ""))
    return v * {None: 1, "million": 1e6, "billion": 1e9}[m[2]]


def build_image_placements() -> int:
    images = json.loads((OUT / "dso_images.json").read_text(encoding="utf-8"))
    dsos = json.loads((OUT / "dso.json").read_text(encoding="utf-8"))
    by_img = {}
    for o in dsos:
        for im in o["images"]:
            by_img.setdefault(im["id"], o)
    ncp = EQ2GAL @ np.array([0.0, 0.0, 1.0])          # north celestial pole in galactic coordinates
    out = []
    for im in images:
        ra, dec, fov = _parse_ra(im.get("ra")), _parse_dec(im.get("dec")), _parse_fov(im.get("fov"))
        if ra is None or dec is None or not fov:
            continue
        obj = by_img.get(im["id"])
        if obj and obj["distSrc"] != "estimated":
            dist, src = obj["dist"], obj["distSrc"]
        else:
            ly = _parse_dist_ly(im.get("distance"))
            if not ly:
                continue                                   # deep fields etc.: no single distance
            dist, src = ly / 3.26156, "ESA image page"
        d = np.array(radec_to_gal(ra, dec, 1.0))
        north = ncp - d * (d @ ncp); north /= np.linalg.norm(north)
        east = np.cross(north, d)
        th = math.radians(_parse_orient(im.get("orientation")))
        up = math.cos(th) * north - math.sin(th) * east
        right = -math.cos(th) * east - math.sin(th) * north
        w = dist * math.radians(fov[0] / 60)
        h = dist * math.radians(fov[1] / 60)
        t = (im.get("type") or "").lower()
        kind = "galaxy" if ("galax" in t or dist > 1e5) else "cluster" if "cluster" in t else "nebula"
        if obj:
            kind = "galaxy" if obj["type"] in ("G", "GPair", "GTrpl", "GGroup") else "cluster" if obj["type"] in ("OCl", "GCl", "*Ass") else "nebula"
        out.append({
            "id": im["id"], "file": im["file"], "title": im["title"], "names": im["names"],
            "dso": obj["id"] if obj else None, "kind": kind, "telescope": im["telescope"], "credit": im["credit"],
            "pos": [round(float(v), 4) for v in d * dist], "right": [round(float(v), 6) for v in right],
            "up": [round(float(v), 6) for v in up], "w": round(w, 5), "h": round(h, 5),
            "dist": round(dist, 2), "distSrc": src, "fovArcmin": [round(fov[0], 3), round(fov[1], 3)],
            "px": [im["width"], im["height"]],
            "hires": f"images/dso4k/{im['id']}.jpg" if (ROOT / "public" / "images" / "dso4k" / f"{im['id']}.jpg").exists() else None,
        })
    # one photo per object: keep the widest view, drop images centred inside an already-kept one
    out.sort(key=lambda o: -(o["w"] * o["h"]))
    kept = []
    for o in out:
        P = np.array(o["pos"])
        dup = False
        for k in kept:
            K = np.array(k["pos"])
            if 0.6 < o["dist"] / k["dist"] < 1.6 and np.linalg.norm(P - K) < 0.6 * max(k["w"], k["h"]):
                dup = True
                break
        if not dup:
            kept.append(o)
    (OUT / "nebula_images.json").write_text(json.dumps(kept, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"photos placed in 3-D: {len(kept)} (from {len(out)} with coordinates & distance)")
    return len(kept)


# ----------------------------------------------------------------------------- credits
def build_credits() -> None:
    credits = {
        "data": [
            {"what": "Star catalog (positions, magnitudes, colours, motions)", "source": "HYG Database v4.1 (Hipparcos, Yale, Gliese) by D. Nash / astronexus", "license": "CC BY-SA 4.0", "url": "https://github.com/astronexus/HYG-Database"},
            {"what": "Nebulae, star clusters and galaxies", "source": "OpenNGC by M. Verga", "license": "CC BY-SA 4.0", "url": "https://github.com/mattiaverga/OpenNGC"},
            {"what": "Object distances, redshifts, parallaxes", "source": "SIMBAD astronomical database, CDS Strasbourg (Harvard mirror)", "license": "Acknowledgement requested", "url": "https://simbad.cds.unistra.fr"},
            {"what": "Confirmed exoplanets", "source": "NASA Exoplanet Archive (Planetary Systems Composite Parameters)", "license": "Public / NASA", "url": "https://exoplanetarchive.ipac.caltech.edu"},
            {"what": "Large-scale galaxy distribution", "source": "2MASS Redshift Survey v2.4 (Huchra et al. 2012, ApJS 199, 26)", "license": "Public", "url": "http://tdc-www.harvard.edu/2mrs/"},
            {"what": "Planetary orbits", "source": "JPL Solar System Dynamics: approximate Keplerian elements (Standish) & planetary satellite mean elements", "license": "Public / NASA", "url": "https://ssd.jpl.nasa.gov"},
        ],
        "images": [
            {"what": "Sun & planet surface maps", "source": "Solar System Scope (based on NASA mission data)", "license": "CC BY 4.0", "url": "https://www.solarsystemscope.com/textures/"},
            {"what": "Milky Way 360° panorama", "source": "ESO / S. Brunier", "license": "CC BY 4.0", "url": "https://www.eso.org/public/images/eso0932a/"},
            {"what": "Nebula, cluster and galaxy photographs", "source": "ESA/Hubble & NASA; ESA/Webb, NASA & CSA (see each object's credit)", "license": "CC BY 4.0", "url": "https://esahubble.org/images/ / https://esawebb.org/images/"},
        ],
    }
    (OUT / "credits.json").write_text(json.dumps(credits, indent=1, ensure_ascii=False), encoding="utf-8")


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    OUT.mkdir(parents=True, exist_ok=True)
    steps = sys.argv[1:] or ["stars", "dso", "exoplanets", "galaxies", "textures", "photos", "credits"]
    for s in steps:
        {"stars": build_stars, "dso": build_dso, "exoplanets": build_exoplanets,
         "galaxies": build_galaxies, "textures": build_textures, "photos": build_image_placements,
         "credits": build_credits}[s]()


if __name__ == "__main__":
    main()
