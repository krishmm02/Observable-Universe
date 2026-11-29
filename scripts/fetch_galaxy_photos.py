"""Whole-galaxy photographs used to build image-based 3-D galaxy models.

ESO (CC BY 4.0) and ESA/Hubble (CC BY 4.0). For each candidate we read the image metadata
(object name, centre RA/Dec, field of view, orientation), keep the ones whose field of view covers
the galaxy, and save a ≤4096-px JPEG. Output: public/images/galaxies/<id>.jpg,
public/data/galaxy_photos.json
"""
import html
import io
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

from PIL import Image

Image.MAX_IMAGE_PIXELS = None
ROOT = Path(__file__).resolve().parent.parent
OUT_IMG = ROOT / "public" / "images" / "galaxies"
UA = {"User-Agent": "Mozilla/5.0 (galaxy-sim data fetch)"}
SITES = {
    "eso": ("https://www.eso.org/public/images", "https://cdn.eso.org/images", "ESO"),
    "hubble": ("https://esahubble.org/images", "https://cdn.esahubble.org/archives/images", "ESA/Hubble & NASA"),
}
# (OpenNGC id, site, candidate image ids in order of preference)
CANDIDATES = [
    ("NGC0598", "eso", ["eso1424a"]),                         # M33 Triangulum
    ("NGC5236", "eso", ["eso0825a", "eso1020a", "eso0136a"]), # M83
    ("NGC0253", "eso", ["eso0902a", "eso1025a"]),             # Sculptor Galaxy
    ("NGC0300", "eso", ["eso0221a"]),
    ("NGC0055", "eso", ["eso0914a", "eso0716a"]),
    ("NGC5128", "eso", ["eso0109a", "eso0005b"]),             # Centaurus A
    ("NGC4594", "eso", ["eso0007a"]),                         # Sombrero
    ("NGC5457", "hubble", ["heic0602a"]),                     # M101
    ("NGC3031", "hubble", ["heic0710a"]),                     # M81
]


def get(url: str) -> bytes | None:
    for _ in range(2):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r:
                return r.read()
        except Exception:
            time.sleep(2)
    return None


def field(text: str, label: str) -> str | None:
    m = re.search(rf">\s*{re.escape(label)}:\s*</t[dh]>\s*<td[^>]*>(.*?)</td>", text, re.S)
    return html.unescape(re.sub(r"<[^>]+>", " ", m.group(1))).strip() if m else None


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    OUT_IMG.mkdir(parents=True, exist_ok=True)
    out = []
    for dso, site, ids in CANDIDATES:
        base, cdn, credit = SITES[site]
        for img_id in ids:
            page = get(f"{base}/{img_id}/")
            if not page:
                continue
            page = page.decode("utf-8", "replace")
            meta = {k: field(page, k) for k in ("Name", "Position (RA)", "Position (Dec)", "Field of view", "Orientation")}
            title_m = re.search(r"<h1[^>]*>(.*?)</h1>", page, re.S)
            title = html.unescape(re.sub(r"<[^>]+>", "", title_m.group(1))).strip() if title_m else img_id
            if not meta["Field of view"] or not meta["Position (RA)"]:
                print(f"  {img_id}: no coordinates, skipped")
                continue
            dest = OUT_IMG / f"{img_id}.jpg"
            if not dest.exists():
                raw = get(f"{cdn}/publicationjpg/{img_id}.jpg") or get(f"{cdn}/large/{img_id}.jpg")
                if not raw:
                    continue
                im = Image.open(io.BytesIO(raw)).convert("RGB")
                im.thumbnail((4096, 4096), Image.LANCZOS)
                im.save(dest, "JPEG", quality=90, optimize=True)
            w, h = Image.open(dest).size
            out.append({"dso": dso, "id": img_id, "title": title, "names": meta["Name"], "credit": credit,
                        "ra": meta["Position (RA)"], "dec": meta["Position (Dec)"], "fov": meta["Field of view"],
                        "orientation": meta["Orientation"], "file": f"images/galaxies/{img_id}.jpg", "px": [w, h]})
            print(f"  {dso} <- {img_id}: {title[:60]} | FOV {meta['Field of view']} | {meta['Orientation']}")
            break
    (ROOT / "public" / "data" / "galaxy_photos.json").write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"{len(out)} galaxy photographs")


if __name__ == "__main__":
    main()
