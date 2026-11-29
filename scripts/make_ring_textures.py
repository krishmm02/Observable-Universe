"""Radial ring-profile textures for Uranus and Neptune (no photographic profile is freely available
at useful resolution, so they are built from measured ring parameters).

Uranus: radii / widths / normal optical depths from French et al. 1991 (Voyager + occultations) and
Esposito 2002; Neptune: Voyager 2 (Porco et al. 1995, de Pater et al. 2018). Rings narrower than one
texel are written with their equivalent depth (tau * width / texel) so their integrated brightness is
right. Colours: Uranus rings neutral dark grey (albedo ~0.03), Neptune rings reddish (albedo ~0.05).
Output: public/textures/uranus_ring.png, public/textures/neptune_ring.png (RGBA, alpha = 1 - exp(-tau)).
"""
import math
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
W = 4096

# (radius km, width km, normal optical depth)
URANUS = (37850, 51200, (128, 128, 132), [
    (41837, 1.5, 0.3),    # 6
    (42234, 2.0, 0.5),    # 5
    (42571, 2.5, 0.3),    # 4
    (44718, 10.0, 0.4),   # alpha
    (45661, 8.0, 0.3),    # beta
    (47176, 2.0, 0.3),    # eta (plus a broad faint component)
    (47627, 3.0, 1.5),    # gamma
    (48300, 5.0, 0.5),    # delta
    (50024, 2.0, 0.1),    # lambda
    (51149, 58.0, 1.0),   # epsilon (20-96 km, eccentric)
], [(47176, 55.0, 0.0002), (38000, 2500.0, 0.0001)])   # broad dusty components (eta wide, zeta)
NEPTUNE = (41000, 63000, (150, 128, 112), [
    (53200, 113.0, 0.02),  # Le Verrier
    (57200, 100.0, 0.002), # Arago
    (62932, 35.0, 0.01),   # Adams (arcs reach 0.1)
], [(41900, 2000.0, 0.0001),   # Galle
    (55200, 4000.0, 0.00015)])  # Lassell (plateau between Le Verrier and Arago)


def build(spec, name):
    inner, outer, rgb, narrow, broad = spec
    px = (outer - inner) / W
    tau = [0.0] * W
    for r0, w, t in narrow:
        # spread the ring's equivalent depth over the texels it covers (at least one)
        lo, hi = (r0 - w / 2 - inner) / px, (r0 + w / 2 - inner) / px
        for i in range(max(0, int(lo)), min(W, int(hi) + 1)):
            cover = max(0.0, min(hi, i + 1) - max(lo, i))
            tau[i] += t * cover
    for r0, w, t in broad:
        for i in range(W):
            r = inner + (i + 0.5) * px
            tau[i] += t * math.exp(-0.5 * ((r - r0) / (w / 2.355)) ** 2)
    im = Image.new("RGBA", (W, 1))
    im.putdata([(*rgb, min(255, round(255 * (1 - math.exp(-x))))) for x in tau])
    im.save(ROOT / "public" / "textures" / f"{name}_ring.png")
    print(name, "max tau", round(max(tau), 3), f"{px:.2f} km/texel")


build(URANUS, "uranus")
build(NEPTUNE, "neptune")
