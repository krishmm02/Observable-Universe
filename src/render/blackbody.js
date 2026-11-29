// Colour of a black body of temperature T, as linear sRGB with luminance (CIE Y) = 1.
// Planck spectrum integrated against the CIE 1931 2° observer
// (multi-lobe analytic fit: Wyman, Sloan & Shirley 2013, JCGT 2(2)).

function lobe(x, mu, s1, s2) {
  const t = (x - mu) / (x < mu ? s1 : s2);
  return Math.exp(-0.5 * t * t);
}
const xBar = (l) => 1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2);
const yBar = (l) => 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
const zBar = (l) => 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8);

const C2 = 1.4387769e7; // second radiation constant, nm·K

function planck(lambdaNm, T) {
  return 1 / (Math.pow(lambdaNm, 5) * (Math.exp(C2 / (lambdaNm * T)) - 1));
}

function computeRGB(T) {
  let X = 0, Y = 0, Z = 0;
  for (let l = 380; l <= 780; l += 5) {
    const p = planck(l, T);
    X += p * xBar(l);
    Y += p * yBar(l);
    Z += p * zBar(l);
  }
  X /= Y; Z /= Y; Y = 1;
  let r = 3.2406 * X - 1.5372 * Y - 0.4986 * Z;
  let g = -0.9689 * X + 1.8758 * Y + 0.0415 * Z;
  let b = 0.0557 * X - 0.2040 * Y + 1.0570 * Z;
  r = Math.max(r, 0); g = Math.max(g, 0); b = Math.max(b, 0);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b; // renormalise after gamut clipping
  return [r / lum, g / lum, b / lum];
}

// Log-spaced lookup table, 1000 K .. 50000 K
const LUT_N = 512, T_MIN = 1000, T_MAX = 50000;
const LUT = new Float32Array(LUT_N * 3);
for (let i = 0; i < LUT_N; i++) {
  const T = T_MIN * Math.pow(T_MAX / T_MIN, i / (LUT_N - 1));
  LUT.set(computeRGB(T), i * 3);
}

export function blackbodyRGB(T, out = [0, 0, 0]) {
  const t = Math.min(Math.max(T, T_MIN), T_MAX);
  const f = (Math.log(t / T_MIN) / Math.log(T_MAX / T_MIN)) * (LUT_N - 1);
  const i = Math.min(Math.floor(f), LUT_N - 2), w = f - i;
  for (let k = 0; k < 3; k++) out[k] = LUT[i * 3 + k] * (1 - w) + LUT[(i + 1) * 3 + k] * w;
  return out;
}
