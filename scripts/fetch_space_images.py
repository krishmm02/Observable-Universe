"""Collect real Hubble / Webb photos of named deep-sky objects.

Sources (CC BY 4.0, credit ESA/Hubble & NASA, ESA/Webb & NASA/CSA):
  https://esahubble.org/images/archive/top100/
  https://esawebb.org/images/archive/top100/

For each image we read the official metadata ("Name", "Type", "Distance")
from the ESA page, download the large JPEG, and resize it for the web.
Output: public/images/dso/<id>.jpg and public/data/dso_images.json
"""
import html
import io
import json
import re
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image

Image.MAX_IMAGE_PIXELS = None
ROOT = Path(__file__).resolve().parent.parent
OUT_IMG = ROOT / "public" / "images" / "dso"
OUT_JSON = ROOT / "public" / "data" / "dso_images.json"
MAX_SIZE = 2048
MAX_PER_SITE = 200  # the archive's top-ranked images
UA = {"User-Agent": "Mozilla/5.0 (galaxy-sim data fetch)"}

SITES = {
    "hubble": ("https://esahubble.org", "https://cdn.esahubble.org", "ESA/Hubble & NASA"),
    "webb": ("https://esawebb.org", "https://cdn.esawebb.org", "ESA/Webb, NASA & CSA"),
}


def get(url: str) -> bytes:
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return r.read()
        except Exception:
            if attempt == 2:
                raise
            time.sleep(2)


def list_ids(site: str) -> list[str]:
    base = SITES[site][0]
    ids: list[str] = []
    for page in range(1, 6):
        url = f"{base}/images/archive/top100/" + (f"page/{page}/" if page > 1 else "")
        try:
            text = get(url).decode("utf-8", "replace")
        except Exception:
            break
        found = re.findall(r'"id":\s*"([a-z0-9-]+)"', text) or re.findall(r"/images/([a-z]{3,5}\d{4}[a-z]?)/", text)
        new = [i for i in dict.fromkeys(found) if i not in ids]
        if not new:
            break
        ids += new
    return ids


def field(text: str, label: str) -> str | None:
    m = re.search(rf">\s*{re.escape(label)}:\s*</t[dh]>\s*<td[^>]*>(.*?)</td>", text, re.S)
    if not m:
        return None
    return html.unescape(re.sub(r"<[^>]+>", " ", m.group(1))).strip() or None


def process(site: str, img_id: str) -> dict | None:
    base, cdn, credit = SITES[site]
    try:
        page = get(f"{base}/images/{img_id}/").decode("utf-8", "replace")
    except Exception as e:
        print(f"  ! {img_id}: page failed ({e})", file=sys.stderr)
        return None
    name = field(page, "Name")
    title_m = re.search(r"<h1[^>]*>(.*?)</h1>", page, re.S)
    title = html.unescape(re.sub(r"<[^>]+>", "", title_m.group(1))).strip() if title_m else img_id
    obj_types = re.findall(r">\s*Type:\s*</t[dh]>\s*<td[^>]*>(.*?)</td>", page, re.S)
    obj_type = html.unescape(re.sub(r"<[^>]+>", " ", obj_types[-1])).strip() if obj_types else None
    if not name:
        return None  # not tied to a specific object (illustrations, mosaics of fields, etc.)
    out = OUT_IMG / f"{img_id}.jpg"
    if not out.exists():
        try:
            raw = get(f"{cdn}/archives/images/large/{img_id}.jpg")
            im = Image.open(io.BytesIO(raw)).convert("RGB")
            im.thumbnail((MAX_SIZE, MAX_SIZE), Image.LANCZOS)
            im.save(out, "JPEG", quality=88, optimize=True)
        except Exception as e:
            print(f"  ! {img_id}: image failed ({e})", file=sys.stderr)
            return None
    w, h = Image.open(out).size
    return {
        "id": img_id,
        "telescope": site,
        "title": title,
        "names": [n.strip() for n in name.split(",") if n.strip()],
        "type": obj_type,
        "distance": field(page, "Distance"),
        "ra": field(page, "Position (RA)"),
        "dec": field(page, "Position (Dec)"),
        "fov": field(page, "Field of view"),
        "orientation": field(page, "Orientation"),
        "constellation": field(page, "Constellation"),
        "file": f"images/dso/{img_id}.jpg",
        "width": w,
        "height": h,
        "credit": credit,
        "license": "CC BY 4.0",
        "source": f"{base}/images/{img_id}/",
    }


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    OUT_IMG.mkdir(parents=True, exist_ok=True)
    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    results = []
    for site in SITES:
        ids = list_ids(site)[:MAX_PER_SITE]
        print(f"{site}: {len(ids)} images listed")
        with ThreadPoolExecutor(max_workers=4) as pool:
            for r in pool.map(lambda i: process(site, i), ids):
                if r:
                    results.append(r)
                    print(f"  + {r['id']:<11} {', '.join(r['names'])[:60]}")
    OUT_JSON.write_text(json.dumps(results, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"\nSaved {len(results)} object images -> {OUT_JSON}")


if __name__ == "__main__":
    main()
