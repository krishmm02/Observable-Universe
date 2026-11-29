import { J2000_JD, DAYS_PER_YEAR, SECONDS_PER_DAY } from './constants.js';

// Steps of the time-rate control (simulated seconds per real second)
export const TIME_RATES = [
  -3.15576e10, -3.15576e9, -3.15576e8, -3.15576e7, -2.592e6, -604800, -86400, -3600, -60, -1,
  0,
  1, 60, 3600, 86400, 604800, 2.592e6, 3.15576e7, 3.15576e8, 3.15576e9, 3.15576e10,
];
const RATE_LABELS = new Map([
  [0, 'paused'], [1, 'real time'], [60, '1 min/s'], [3600, '1 hour/s'], [86400, '1 day/s'],
  [604800, '1 week/s'], [2.592e6, '1 month/s'], [3.15576e7, '1 year/s'], [3.15576e8, '10 years/s'],
  [3.15576e9, '100 years/s'], [3.15576e10, '1000 years/s'],
]);

export class SimTime {
  constructor() {
    this.jd = Date.now() / 86400000 + 2440587.5; // start at the real current time
    this.rateIndex = TIME_RATES.indexOf(1);
  }

  get rate() {
    return TIME_RATES[this.rateIndex];
  }

  update(dt) {
    this.jd += (this.rate * dt) / SECONDS_PER_DAY;
  }

  faster() { this.rateIndex = Math.min(this.rateIndex + 1, TIME_RATES.length - 1); }
  slower() { this.rateIndex = Math.max(this.rateIndex - 1, 0); }
  togglePause() {
    const zero = TIME_RATES.indexOf(0);
    if (this.rateIndex === zero) this.rateIndex = this._resume ?? TIME_RATES.indexOf(1);
    else { this._resume = this.rateIndex; this.rateIndex = zero; }
  }
  resetToNow() {
    this.jd = Date.now() / 86400000 + 2440587.5;
    this.rateIndex = TIME_RATES.indexOf(1);
  }

  /** Days since J2000.0 */
  get d() { return this.jd - J2000_JD; }
  /** Julian centuries since J2000.0 */
  get T() { return this.d / 36525; }
  /** Years since J2000.0 (for stellar proper motion) */
  get years() { return this.d / DAYS_PER_YEAR; }

  get date() { return new Date((this.jd - 2440587.5) * 86400000); }

  get rateLabel() {
    const r = this.rate;
    const lbl = RATE_LABELS.get(Math.abs(r));
    return r < 0 ? `reverse ${lbl}` : lbl;
  }
}
