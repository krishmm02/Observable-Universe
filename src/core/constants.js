// Physical constants & unit conversions. Internal units: km (near/system scale), pc (far/galactic scale).
export const KM_PER_AU = 149597870.7;
export const KM_PER_PC = 3.0856775814913673e13;
export const KM_PER_LY = 9.4607304725808e12;
export const AU_PER_PC = KM_PER_PC / KM_PER_AU;
export const C_KMS = 299792.458;
export const J2000_JD = 2451545.0;
export const DAYS_PER_YEAR = 365.25;
export const SECONDS_PER_DAY = 86400;

// Brightness units: radiance where a magnitude-0 star delivers irradiance = 1.
export const SUN_ABS_MAG = 4.83;
export const SUN_TEFF = 5772;
export const SUN_RADIUS_KM = 695700;
// Solar irradiance at 1 AU in mag-0 units: 10^(0.4 * 26.74)
export const SUN_IRRADIANCE_1AU = Math.pow(10, 0.4 * 26.74);
// Sun surface radiance = irradiance / solid angle of disc at 1 AU
export const SUN_RADIANCE =
  SUN_IRRADIANCE_1AU / (Math.PI * Math.pow(SUN_RADIUS_KM / KM_PER_AU, 2));

// Galactic centre (Sgr A*): GRAVITY Collaboration 2019 distance, direction +x in our frame
export const GALACTIC_CENTER_PC = 8178;
export const SUN_HEIGHT_ABOVE_PLANE_PC = 20.8;

/** Split a double into float32 high + low parts for GPU "relative-to-eye" rendering. */
export function splitDouble(v) {
  const hi = Math.fround(v);
  return [hi, v - hi];
}

export function formatDistanceKm(km) {
  const a = Math.abs(km);
  if (a < 1) return `${(km * 1000).toFixed(0)} m`;
  if (a < 1e6) return `${km.toLocaleString(undefined, { maximumFractionDigits: 0 })} km`;
  if (a < 0.05 * KM_PER_AU) return `${(km / 1e6).toFixed(2)} million km`;
  if (a < 0.1 * KM_PER_LY) return `${(km / KM_PER_AU).toFixed(a < 10 * KM_PER_AU ? 3 : 1)} AU`;
  const ly = km / KM_PER_LY;
  if (Math.abs(ly) < 1e3) return `${ly.toFixed(2)} ly`;
  if (Math.abs(ly) < 1e6) return `${(ly / 1e3).toFixed(2)} thousand ly`;
  if (Math.abs(ly) < 1e9) return `${(ly / 1e6).toFixed(2)} million ly`;
  return `${(ly / 1e9).toFixed(2)} billion ly`;
}

export function formatSpeedKms(v) {
  const a = Math.abs(v);
  if (a < 1) return `${(v * 1000).toFixed(0)} m/s`;
  if (a < 0.01 * C_KMS) return `${v.toLocaleString(undefined, { maximumFractionDigits: 1 })} km/s`;
  if (a < 1e3 * C_KMS) return `${(v / C_KMS).toFixed(a < C_KMS ? 3 : 1)} c`;
  const lys = v / KM_PER_LY;
  if (lys < 1e3) return `${lys.toPrecision(3)} ly/s`;
  if (lys < 1e6) return `${(lys / 1e3).toPrecision(3)} thousand ly/s`;
  if (lys < 1e9) return `${(lys / 1e6).toPrecision(3)} million ly/s`;
  return `${(lys / 1e9).toPrecision(3)} billion ly/s`;
}
