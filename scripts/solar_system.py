"""Solar-system data: planets, moons, dwarf planets, comets, asteroid belt.

Sources
  Planets:  JPL "Approximate Positions of the Planets", Table 1 (Standish), J2000 ecliptic,
            valid 1800-2050. https://ssd.jpl.nasa.gov/planets/approx_pos.html
  Physical: NASA planetary fact sheets; IAU WGCCRE 2015 pole orientations & rotation periods
  Moons:    JPL planetary satellite mean elements. https://ssd.jpl.nasa.gov/sats/elem/
  Small bodies: JPL SBDB API (downloaded to data/raw/jpl/)

Output: public/data/solar_system.json, public/data/asteroids.bin
  asteroids.bin = Float32 x8: a[AU], e, i, node, argperi, M0 [deg], epoch [JD-2451545], H
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
JPL = ROOT / "data" / "raw" / "jpl"
OUT = ROOT / "public" / "data"

# a[AU], e, I, L, long.peri, long.node  (deg) | rates per Julian century
PLANET_ELEMENTS = {
    "mercury": ([0.38709927, 0.20563593, 7.00497902, 252.25032350, 77.45779628, 48.33076593],
                [0.00000037, 0.00001906, -0.00594749, 149472.67411175, 0.16047689, -0.12534081]),
    "venus":   ([0.72333566, 0.00677672, 3.39467605, 181.97909950, 131.60246718, 76.67984255],
                [0.00000390, -0.00004107, -0.00078890, 58517.81538729, 0.00268329, -0.27769418]),
    "earth":   ([1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0.0],
                [0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0.0]),
    "mars":    ([1.52371034, 0.09339410, 1.84969142, -4.55343205, -23.94362959, 49.55953891],
                [0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343]),
    "jupiter": ([5.20288700, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909],
                [-0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668, 0.20469106]),
    "saturn":  ([9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448],
                [-0.00125060, -0.00050991, 0.00193609, 1222.49362201, -0.41897216, -0.28867794]),
    "uranus":  ([19.18916464, 0.04725744, 0.77263783, 313.23810451, 170.95427630, 74.01692503],
                [-0.00196176, -0.00004397, -0.00242939, 428.48202785, 0.40805281, 0.04240589]),
    "neptune": ([30.06992276, 0.00859048, 1.77004347, -55.12002969, 44.96476227, 131.78422574],
                [0.00026291, 0.00005105, 0.00035372, 218.45945325, -0.32241464, -0.00508664]),
}

# radius km, flattening, pole RA/Dec (deg, ICRS), sidereal rotation (hours, <0 retrograde), bond albedo, mass kg
PHYSICAL = {
    "sun":     dict(radius=695700, flat=0.0, poleRA=286.13, poleDec=63.87, rot=609.12, mass=1.9885e30),
    "mercury": dict(radius=2439.7, flat=0.0, poleRA=281.01, poleDec=61.41, rot=1407.6, albedo=0.088, mass=3.3011e23),
    "venus":   dict(radius=6051.8, flat=0.0, poleRA=272.76, poleDec=67.16, rot=-5832.5, albedo=0.76, mass=4.8675e24),
    "earth":   dict(radius=6371.0, flat=0.00335, poleRA=0.0, poleDec=90.0, rot=23.9345, albedo=0.306, mass=5.9722e24),
    "mars":    dict(radius=3389.5, flat=0.00589, poleRA=317.68, poleDec=52.89, rot=24.6229, albedo=0.25, mass=6.4171e23),
    "jupiter": dict(radius=69911, flat=0.06487, poleRA=268.06, poleDec=64.50, rot=9.925, albedo=0.503, mass=1.8982e27),
    "saturn":  dict(radius=58232, flat=0.09796, poleRA=40.59, poleDec=83.54, rot=10.656, albedo=0.342, mass=5.6834e26),
    "uranus":  dict(radius=25362, flat=0.02293, poleRA=257.31, poleDec=-15.18, rot=-17.24, albedo=0.300, mass=8.6810e25),
    "neptune": dict(radius=24622, flat=0.01708, poleRA=299.36, poleDec=43.46, rot=16.11, albedo=0.290, mass=1.02413e26),
}

ATMOSPHERES = {  # rendering hints: Rayleigh-scattering colour & thickness relative to radius
    "venus":   dict(color=[1.0, 0.86, 0.6], thickness=0.04, density=2.5),
    "earth":   dict(color=[0.30, 0.55, 1.0], thickness=0.025, density=1.0),
    "mars":    dict(color=[0.95, 0.65, 0.45], thickness=0.012, density=0.25),
    "jupiter": dict(color=[0.9, 0.85, 0.75], thickness=0.012, density=0.6),
    "saturn":  dict(color=[0.95, 0.88, 0.7], thickness=0.012, density=0.6),
    "uranus":  dict(color=[0.6, 0.9, 0.95], thickness=0.015, density=0.8),
    "neptune": dict(color=[0.35, 0.55, 1.0], thickness=0.015, density=0.8),
}

TEXTURES = {
    "sun": {"map": "textures/sun.jpg"},
    "mercury": {"map": "textures/mercury.jpg"},
    "venus": {"map": "textures/venus_atmosphere.jpg", "surface": "textures/venus_surface.jpg"},
    "earth": {"map": "textures/earth_day.jpg", "night": "textures/earth_night.jpg",
              "clouds": "textures/earth_clouds.jpg", "normal": "textures/earth_normal.png",
              "specular": "textures/earth_specular.jpg"},
    "mars": {"map": "textures/mars.jpg"},
    "jupiter": {"map": "textures/jupiter.jpg"},
    "saturn": {"map": "textures/saturn.jpg", "ring": "textures/saturn_ring.png"},
    "uranus": {"map": "textures/uranus.jpg", "ring": "textures/uranus_ring.png"},
    "neptune": {"map": "textures/neptune.jpg", "ring": "textures/neptune_ring.png"},
}

MOON_MAPS = {"io", "europa", "ganymede", "callisto", "phobos", "deimos", "triton", "charon", "dione",
             "enceladus", "iapetus", "mimas", "rhea", "tethys", "titan", "ariel", "miranda", "oberon",
             "titania", "umbriel"}   # NASA 3D Resources global maps (processed: scripts/process_moon_maps.py)

# Non-spherical bodies: semi-axes relative to the listed radius (x, y = polar, z) and surface roughness
SHAPES = {
    "haumea": {"axes": [1.0, 0.51, 0.80], "rough": 0.02},     # Ortiz et al. 2017: 1161 x 852 x 513 km
    "phobos": {"axes": [1.17, 0.82, 1.03], "rough": 0.10},    # 27 x 22 x 18 km
    "deimos": {"axes": [1.26, 0.82, 0.97], "rough": 0.08},
    "halley-comet": {"axes": [1.45, 0.75, 0.8], "rough": 0.18},
    "comet-encke": {"axes": [1.2, 0.9, 1.0], "rough": 0.15},
    "67p-churyumov-gerasimenko": {"axes": [1.35, 0.8, 0.9], "rough": 0.22, "bilobed": True},
    "comet-hale-bopp": {"axes": [1.15, 0.9, 1.0], "rough": 0.12},
    "comet-swift-tuttle": {"axes": [1.25, 0.85, 0.95], "rough": 0.15},
    "nereid": {"axes": [1.1, 0.9, 1.0], "rough": 0.08},
}

RINGS = {  # km from planet centre
    "saturn": dict(inner=74500, outer=140220),
    "uranus": dict(inner=37850, outer=51200),   # zeta .. epsilon (make_ring_textures.py)
    "neptune": dict(inner=41000, outer=63000),  # Galle .. Adams
    "jupiter": dict(inner=92000, outer=226000, opacity=0.03),
}

# name: parent, a [km], e, i [deg, to parent's equator/Laplace plane; Moon: to ecliptic], period [days], radius km, albedo, color
MOONS = [
    ("Moon", "earth", 384400, 0.0549, 5.145, 27.321661, 1737.4, 0.12, [0.6, 0.6, 0.6]),
    ("Phobos", "mars", 9376, 0.0151, 1.075, 0.31891, 11.1, 0.07, [0.45, 0.4, 0.37]),
    ("Deimos", "mars", 23458, 0.0002, 1.788, 1.26244, 6.2, 0.07, [0.5, 0.45, 0.4]),
    ("Io", "jupiter", 421800, 0.0041, 0.036, 1.769138, 1821.6, 0.63, [0.95, 0.85, 0.45]),
    ("Europa", "jupiter", 671100, 0.0094, 0.466, 3.551181, 1560.8, 0.67, [0.85, 0.8, 0.7]),
    ("Ganymede", "jupiter", 1070400, 0.0013, 0.177, 7.154553, 2634.1, 0.43, [0.6, 0.57, 0.52]),
    ("Callisto", "jupiter", 1882700, 0.0074, 0.192, 16.689018, 2410.3, 0.22, [0.4, 0.37, 0.33]),
    ("Mimas", "saturn", 185539, 0.0196, 1.574, 0.942422, 198.2, 0.96, [0.8, 0.8, 0.8]),
    ("Enceladus", "saturn", 238042, 0.0047, 0.009, 1.370218, 252.1, 1.375, [0.97, 0.97, 1.0]),
    ("Tethys", "saturn", 294672, 0.0001, 1.091, 1.887802, 531.1, 1.229, [0.9, 0.9, 0.9]),
    ("Dione", "saturn", 377415, 0.0022, 0.028, 2.736915, 561.4, 0.998, [0.85, 0.85, 0.85]),
    ("Rhea", "saturn", 527068, 0.0010, 0.333, 4.518212, 763.8, 0.949, [0.82, 0.8, 0.78]),
    ("Titan", "saturn", 1221865, 0.0288, 0.306, 15.945421, 2574.7, 0.22, [0.85, 0.6, 0.3]),
    ("Iapetus", "saturn", 3560854, 0.0293, 8.298, 79.330183, 734.5, 0.6, [0.6, 0.55, 0.45]),
    ("Miranda", "uranus", 129900, 0.0013, 4.338, 1.413479, 235.8, 0.32, [0.7, 0.7, 0.7]),
    ("Ariel", "uranus", 190900, 0.0012, 0.041, 2.520379, 578.9, 0.39, [0.72, 0.72, 0.72]),
    ("Umbriel", "uranus", 266000, 0.0039, 0.128, 4.144177, 584.7, 0.21, [0.45, 0.45, 0.45]),
    ("Titania", "uranus", 436300, 0.0011, 0.079, 8.705872, 788.9, 0.27, [0.65, 0.62, 0.6]),
    ("Oberon", "uranus", 583500, 0.0014, 0.068, 13.463239, 761.4, 0.23, [0.6, 0.55, 0.52]),
    ("Triton", "neptune", 354759, 0.0000, 156.865, -5.876854, 1353.4, 0.76, [0.85, 0.78, 0.75]),
    ("Nereid", "neptune", 5513818, 0.7507, 7.090, 360.13, 178.0, 0.16, [0.5, 0.5, 0.5]),
    ("Charon", "pluto", 19591, 0.0002, 0.080, 6.387230, 606.0, 0.35, [0.6, 0.58, 0.56]),
]

SMALL_BODY_FILES = {  # file stem -> (display name, kind, radius km, color)
    "sb_134340": ("Pluto", "dwarf", 1188.3, [0.85, 0.75, 0.65]),
    "sb_136199": ("Eris", "dwarf", 1163, [0.95, 0.95, 0.95]),
    "sb_136108": ("Haumea", "dwarf", 780, [0.9, 0.9, 0.9]),
    "sb_136472": ("Makemake", "dwarf", 715, [0.85, 0.7, 0.6]),
    "sb_225088": ("Gonggong", "dwarf", 615, [0.8, 0.55, 0.45]),
    "sb_50000": ("Quaoar", "dwarf", 555, [0.7, 0.55, 0.5]),
    "sb_90377": ("Sedna", "dwarf", 500, [0.8, 0.4, 0.3]),
    "sb_90482": ("Orcus", "dwarf", 455, [0.7, 0.7, 0.7]),
    "sb_1P": ("Halley's Comet", "comet", 5.5, [0.3, 0.3, 0.3]),
    "sb_2P": ("Comet Encke", "comet", 2.4, [0.3, 0.3, 0.3]),
    "sb_67P": ("67P/Churyumov-Gerasimenko", "comet", 2.0, [0.3, 0.3, 0.3]),
    "sb_C_1995_O1": ("Comet Hale-Bopp", "comet", 30, [0.3, 0.3, 0.3]),
    "sb_109P": ("Comet Swift-Tuttle", "comet", 13, [0.3, 0.3, 0.3]),
}


HORIZONS_IDS = {
    "Moon": ("301", "399"), "Phobos": ("401", "499"), "Deimos": ("402", "499"),
    "Io": ("501", "599"), "Europa": ("502", "599"), "Ganymede": ("503", "599"), "Callisto": ("504", "599"),
    "Mimas": ("601", "699"), "Enceladus": ("602", "699"), "Tethys": ("603", "699"), "Dione": ("604", "699"),
    "Rhea": ("605", "699"), "Titan": ("606", "699"), "Iapetus": ("608", "699"),
    "Miranda": ("705", "799"), "Ariel": ("701", "799"), "Umbriel": ("702", "799"), "Titania": ("703", "799"),
    "Oberon": ("704", "799"), "Triton": ("801", "899"), "Nereid": ("802", "899"), "Charon": ("901", "999"),
}


def horizons_elements(name: str) -> dict | None:
    """Osculating elements (ecliptic J2000, relative to the parent's centre) from JPL Horizons, cached."""
    cache = JPL / f"horizons_{name.lower()}.json"
    if not cache.exists():
        body, center = HORIZONS_IDS[name]
        import datetime
        import urllib.parse
        import urllib.request
        today = datetime.date.today()
        q = {
            "format": "json", "COMMAND": f"'{body}'", "EPHEM_TYPE": "'ELEMENTS'", "CENTER": f"'500@{center}'",
            "START_TIME": f"'{today}'", "STOP_TIME": f"'{today + datetime.timedelta(days=1)}'", "STEP_SIZE": "'1d'",
            "REF_PLANE": "'ECLIPTIC'", "REF_SYSTEM": "'ICRF'", "OUT_UNITS": "'KM-S'", "CSV_FORMAT": "'YES'",
        }
        url = "https://ssd.jpl.nasa.gov/api/horizons.api?" + urllib.parse.urlencode(q)
        with urllib.request.urlopen(url, timeout=60) as r:
            cache.write_bytes(r.read())
    res = json.loads(cache.read_text(encoding="utf-8")).get("result", "")
    if "$$SOE" not in res:
        return None
    row = [c.strip() for c in res.split("$$SOE")[1].strip().splitlines()[0].split(",")]
    jd, ec, qr, inc, om, w, tp, n, ma = (float(row[0]), *map(float, row[2:10]))
    a = float(row[11])
    return {"a": a, "e": ec, "i": inc, "node": om, "peri": w, "M0": ma, "epoch": jd - 2451545.0}


def sbdb_elements(path: Path) -> dict:
    d = json.loads(path.read_text(encoding="utf-8"))
    el = {e["name"]: float(e["value"]) for e in d["orbit"]["elements"] if e["value"] is not None}
    epoch = float(d["orbit"]["epoch"])
    out = {"a": el["a"], "e": el["e"], "i": el["i"], "node": el["om"], "peri": el["w"], "epoch": epoch - 2451545.0}
    if "ma" in el:
        out["M0"] = el["ma"]
    else:  # comets: derive mean anomaly from time of perihelion
        tp = el["tp"]
        n = 0.9856076686 / el["a"] ** 1.5 if el["e"] < 1 else 0.0
        out["M0"] = ((epoch - tp) * n) % 360
    return out


def build() -> None:
    bodies = []
    for name, (el, rate) in PLANET_ELEMENTS.items():
        bodies.append({
            "name": name.capitalize(), "key": name, "kind": "planet", "parent": "sun",
            "elements": {"a": el[0], "e": el[1], "i": el[2], "L": el[3], "lperi": el[4], "node": el[5]},
            "rates": {"a": rate[0], "e": rate[1], "i": rate[2], "L": rate[3], "lperi": rate[4], "node": rate[5]},
            **PHYSICAL[name],
            "atmosphere": ATMOSPHERES.get(name),
            "textures": TEXTURES.get(name, {}),
            "ring": RINGS.get(name),
        })
    for stem, (nm, kind, radius, color) in SMALL_BODY_FILES.items():
        p = JPL / f"{stem}.json"
        if p.exists():
            key = re.sub(r"[^a-z0-9]+", "-", nm.lower().replace("'s", "")).strip("-")
            bodies.append({"name": nm, "key": key, "kind": kind, "parent": "sun",
                           "kepler": sbdb_elements(p), "radius": radius, "color": color, "albedo": 0.5 if kind == "dwarf" else 0.04,
                           "textures": {"map": "textures/moons/pluto.jpg"} if key == "pluto" else {},
                           "shape": SHAPES.get(key)})
    for nm, parent, a, e, i, period, radius, albedo, color in MOONS:
        el = horizons_elements(nm)
        if el:  # real current orbit (ecliptic frame); mean motion from the measured sidereal period
            el["n"] = abs(360.0 / period)  # deg/day; retrograde motion is encoded by i > 90 deg
        bodies.append({"name": nm, "key": nm.lower(), "kind": "moon", "parent": parent,
                       "moon": {"a": a, "e": e, "i": i, "period": period},
                       "kepler": el,
                       "radius": radius, "albedo": albedo, "color": color,
                       "textures": {"map": "textures/moon.jpg"} if nm == "Moon"
                       else {"map": f"textures/moons/{nm.lower()}.jpg"} if nm.lower() in MOON_MAPS else {},
                       "shape": SHAPES.get(nm.lower())})
    system = {"sun": {"name": "Sun", "key": "sun", "kind": "star", "teff": 5772, "lum": 3.828e26,
                      **PHYSICAL["sun"], "textures": TEXTURES["sun"]},
              "bodies": bodies,
              "frame": "Orbital elements are J2000 ecliptic; engine converts ecliptic -> equatorial -> galactic."}
    (OUT / "solar_system.json").write_text(json.dumps(system, indent=1), encoding="utf-8")

    belt = json.loads((JPL / "belt.json").read_text(encoding="utf-8"))
    f = {k: i for i, k in enumerate(belt["fields"])}
    rows = []
    for r in belt["data"]:
        try:
            rows.append([float(r[f["a"]]), float(r[f["e"]]), float(r[f["i"]]), float(r[f["om"]]), float(r[f["w"]]),
                         float(r[f["ma"]]), float(r[f["epoch"]]) - 2451545.0, float(r[f["H"]])])
        except (TypeError, ValueError):
            continue
    arr = np.asarray(rows, dtype=np.float32)
    (OUT / "asteroids.bin").write_bytes(arr.tobytes())
    print(f"solar system: {len(bodies)} bodies; asteroids: {len(arr):,} -> asteroids.bin")


if __name__ == "__main__":
    build()
