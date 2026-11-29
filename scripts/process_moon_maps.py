"""Prepare NASA moon maps (NASA 3D Resources, public domain) for rendering.

Several spacecraft maps cover only part of the body (Voyager 2 saw only the sunlit southern
hemispheres of Uranus' moons and Triton); the unseen areas are black or flat filler.
Those "no-data" areas are detected (no texture: tiny local variance, or black) and filled
with feathered patches copied from the same body's imaged terrain, so the fill matches
each moon's real crater density and colour.  Output: public/textures/moons/<key>.jpg
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "data" / "raw" / "textures" / "nasa3d"
OUT = ROOT / "public" / "textures" / "moons"

PARTIAL = {"ariel", "miranda", "oberon", "titania", "umbriel", "triton",
           "callisto", "dione", "enceladus", "mimas", "tethys", "rhea", "io"}
# per-moon tuning of the "white filler" detector: (min brightness, max local texture)
FILLER = {"callisto": (0.75, 0.03), "rhea": (0.6, 0.012)}
NOISE_FILL = {"triton", "rhea"}   # too little usable imaged terrain to copy: use colour-matched fractal noise
BLOCK = 48
rng = np.random.default_rng(7)


def box_mean(a: np.ndarray, k: int) -> np.ndarray:
    """k×k box average in float64 via an integral image (edge-padded)."""
    r = k // 2
    p = np.pad(a.astype(np.float64), r + 1, mode="edge")
    c = p.cumsum(0).cumsum(1)
    h, w = a.shape
    s = c[k:k + h, k:k + w] - c[0:h, k:k + w] - c[k:k + h, 0:w] + c[0:h, 0:w]
    return s / (k * k)


def local_std(lum: np.ndarray, k: int = 7) -> np.ndarray:
    m = box_mean(lum, k)
    return np.sqrt(np.clip(box_mean(lum * lum, k) - m * m, 0, None)).astype(np.float32)


def fractal_fill(img: np.ndarray, valid: np.ndarray, h: int, w: int) -> np.ndarray:
    """Multi-octave value noise with the imaged area's mean colour and contrast."""
    src = img[valid]
    lum = src.mean(axis=1)
    typical = src[(lum > np.percentile(lum, 50)) & (lum < np.percentile(lum, 95))]  # skip terminator shading & glints
    mean, std = typical.mean(axis=0), typical.std(axis=0).mean()
    n = np.zeros((h, w), np.float32)
    amp, total = 1.0, 0.0
    for octave in range(7):
        gw, gh = 4 * 2 ** octave, 2 * 2 ** octave
        g = Image.fromarray(rng.random((gh, gw)).astype(np.float32) * 255).convert("L")
        n += amp * (np.asarray(g.resize((w, h), Image.BICUBIC), np.float32) / 255 - 0.5)
        total += amp
        amp *= 0.55
    n /= total
    n = n / (n.std() + 1e-6) * std * 0.6
    return np.clip(mean[None, None, :] + n[..., None], 0, 1)


def fill(img: np.ndarray, key: str = '') -> tuple[np.ndarray, float]:
    h, w, _ = img.shape
    lum = img.mean(axis=2)
    std = local_std(lum)
    # black = never imaged (Voyager partial coverage); bright & textureless = white filler
    bmin, smax = FILLER.get(key, (0.75, 0.012))
    black = lum < 0.035
    white = (lum > bmin) & (std < smax)
    # grow masks (the black one generously, to swallow the dark rim at the edge of coverage)
    grow = lambda m, k: np.asarray(Image.fromarray((m * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(k)).filter(ImageFilter.MinFilter(5))) > 127
    nodata = grow(black, 21) | grow(white, 9)
    frac = float(nodata.mean())
    if frac < 0.01:
        return img, frac
    valid = ~nodata
    # candidate source blocks: fully imaged, away from the poles (less distortion)
    cand = [(y, x) for y in range(h // 6, h - h // 6 - BLOCK, BLOCK // 2)
            for x in range(0, w - BLOCK, BLOCK // 2) if valid[y:y + BLOCK, x:x + BLOCK].mean() > 0.98]
    if not cand:
        return img, frac
    out = img.copy()
    acc = np.zeros((h, w, 3), np.float32)
    wsum = np.zeros((h, w), np.float32)
    yy, xx = np.mgrid[0:BLOCK, 0:BLOCK]
    feather = np.exp(-(((yy - BLOCK / 2) / (BLOCK / 3)) ** 2 + ((xx - BLOCK / 2) / (BLOCK / 3)) ** 2))
    step = BLOCK // 2
    for y in range(-step, h, step):
        for x in range(-step, w, step):
            y0, y1 = max(y, 0), min(y + BLOCK, h)
            x0, x1 = max(x, 0), min(x + BLOCK, w)
            if y1 <= y0 or x1 <= x0 or not nodata[y0:y1, x0:x1].any():
                continue
            sy, sx = cand[rng.integers(len(cand))]
            patch = img[sy:sy + BLOCK, sx:sx + BLOCK]
            if rng.random() < 0.5:
                patch = patch[:, ::-1]
            f = feather[y0 - y:y1 - y, x0 - x:x1 - x]
            acc[y0:y1, x0:x1] += patch[y0 - y:y1 - y, x0 - x:x1 - x] * f[..., None]
            wsum[y0:y1, x0:x1] += f
    filled = acc / np.maximum(wsum, 1e-6)[..., None]
    if key in NOISE_FILL:
        filled = fractal_fill(img, valid, h, w)
    # soft blend at the boundary between imaged and synthesized terrain
    edge = np.asarray(Image.fromarray((nodata * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(6)), np.float32) / 255
    has = wsum > 1e-3
    a = np.where(has, edge, 0.0)[..., None]
    out = img * (1 - a) + filled * a
    return out, frac


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for f in sorted(SRC.glob("*.jpg")):
        key = f.stem
        img = np.asarray(Image.open(f).convert("RGB"), np.float32) / 255
        frac = 0.0
        if key in PARTIAL:
            img, frac = fill(img, key)
        Image.fromarray((np.clip(img, 0, 1) * 255).astype(np.uint8)).save(OUT / f"{key}.jpg", quality=90)
        print(f"{key:<10} {'filled %.0f%% unimaged area' % (frac * 100) if frac else 'complete'}")


if __name__ == "__main__":
    main()
