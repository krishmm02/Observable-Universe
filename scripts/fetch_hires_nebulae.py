"""High-resolution (≤4096 px) versions of the nebula / cluster photographs placed in 3-D.

Tries ESA's publication-quality JPEG first, then the 'large' version, and stores
public/images/dso4k/<id>.jpg. The 2048-px copies (fetch_space_images.py) stay as the fast first load.
"""
import io
import json
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image

Image.MAX_IMAGE_PIXELS = None
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "images" / "dso4k"
UA = {"User-Agent": "Mozilla/5.0 (galaxy-sim data fetch)"}
MAX = 4096
CDN = {"hubble": "https://cdn.esahubble.org/archives/images", "webb": "https://cdn.esawebb.org/archives/images"}


def get(url: str) -> bytes | None:
    for attempt in range(2):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=180) as r:
                return r.read()
        except Exception:
            time.sleep(2)
    return None


def fetch(photo: dict) -> str:
    out = OUT / f"{photo['id']}.jpg"
    if out.exists():
        return f"{photo['id']}: cached"
    for kind in ("publicationjpg", "large"):
        raw = get(f"{CDN[photo['telescope']]}/{kind}/{photo['id']}.jpg")
        if not raw:
            continue
        try:
            im = Image.open(io.BytesIO(raw)).convert("RGB")
        except Exception:
            continue
        w, h = im.size
        im.thumbnail((MAX, MAX), Image.LANCZOS)
        im.save(out, "JPEG", quality=90, optimize=True)
        return f"{photo['id']}: {kind} {w}x{h} -> {im.size[0]}x{im.size[1]}"
    return f"{photo['id']}: FAILED"


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    OUT.mkdir(parents=True, exist_ok=True)
    photos = json.loads((ROOT / "public" / "data" / "nebula_images.json").read_text(encoding="utf-8"))
    todo = [p for p in photos if p["kind"] in ("nebula", "cluster")]
    print(f"{len(todo)} nebula/cluster photographs")
    with ThreadPoolExecutor(max_workers=3) as pool:
        for line in pool.map(fetch, todo):
            print(" ", line)


if __name__ == "__main__":
    main()
