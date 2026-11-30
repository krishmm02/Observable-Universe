import { formatDistanceKm, formatSpeedKms } from '../core/constants.js';
import { nebulaSlices } from '../deepsky/DeepSky.js';

const $ = (id) => document.getElementById(id);

export class Hud {
  constructor({ engine, controller, time, stars }) {
    Object.assign(this, { engine, controller, time, stars });
    this.el = {
      focus: $('hud-focus'), sun: $('hud-sun'), nearest: $('hud-nearest'), lb: $('hud-lb'),
      speed: $('hud-speed'), mode: $('hud-mode'), date: $('hud-date'), rate: $('hud-rate'),
      ev: $('hud-ev'), fps: $('hud-fps'),
    };
    this._t = 0;
    this._bindSettings();
  }

  show() {
    $('hud').classList.remove('hidden');
    $('help').classList.remove('hidden');
    $('joystick')?.classList.remove('hidden');
    // the info panel collapses to the essentials after a few seconds; the chevron expands it
    let touched = false;
    $('hud-toggle').addEventListener('click', () => { touched = true; this.setCollapsed(!$('hud').classList.contains('collapsed')); });
    setTimeout(() => { if (!touched) this.setCollapsed(true); }, 6000);
    // the controls panel hides itself after 10 s; the "Controls" button (or H) brings it back
    $('help-btn').addEventListener('click', () => this.toggleHelp(true));
    $('help-close').addEventListener('click', () => this.toggleHelp(false));
    this._helpTimer = setTimeout(() => this.toggleHelp(false), 10000);
  }

  toast(html, ms = 5000) {
    const t = $('toast');
    t.innerHTML = html;
    t.classList.remove('hidden');
    requestAnimationFrame(() => t.classList.add('show'));
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      t.classList.remove('show');
      setTimeout(() => t.classList.add('hidden'), 400);
    }, ms);
  }

  setCollapsed(c) {
    $('hud').classList.toggle('collapsed', c);
    $('hud-toggle').setAttribute('aria-expanded', String(!c));
    $('hud-toggle').title = c ? 'More details' : 'Fewer details';
  }

  /** Show / hide the controls panel (fade), with the small reopen button in its place. */
  toggleHelp(show = $('help').classList.contains('hidden') || $('help').classList.contains('fading')) {
    clearTimeout(this._helpTimer);
    const help = $('help'), btn = $('help-btn');
    if (show) {
      btn.classList.add('hidden');
      help.classList.remove('hidden');
      requestAnimationFrame(() => help.classList.remove('fading'));
    } else {
      help.classList.add('fading');
      this._helpTimer = setTimeout(() => { help.classList.add('hidden'); btn.classList.remove('hidden'); }, 600);
    }
  }

  _bindSettings() {
    const { engine, controller, stars } = this;
    const exp = engine.exposure;
    // quality preset (remembered between visits); Auto adapts the render resolution to the frame rate
    const qSel = $('set-quality');
    const applyQ = (q) => engine.setQuality(q, (P) => { nebulaSlices.value = P.slices; });
    let q = 'auto';
    try { q = localStorage.getItem('quality-v3') || 'auto'; } catch { /* storage blocked */ }
    if (!['auto', 'dynamic', 'ultra', 'high', 'low'].includes(q)) q = 'auto';
    qSel.value = q;
    applyQ(q);
    // small notice when Auto lowers the quality, with the way to change it
    engine.onQualityNotice = (msg) => this.toast(`${msg} · <b>Tab</b> → Quality to change`);
    qSel.addEventListener('change', () => {
      applyQ(qSel.value);
      try { localStorage.setItem('quality-v3', qSel.value); } catch { /* storage blocked */ }
    });
    $('set-autoexp').addEventListener('change', (e) => { exp.auto = e.target.checked; });
    $('set-ev').addEventListener('input', (e) => {
      exp.compensationEV = +e.target.value;
      $('set-ev-val').textContent = `${(+e.target.value).toFixed(2)} EV`;
    });
    const bloom = $('set-bloom');
    const showBloom = () => { $('set-bloom-val').textContent = (+bloom.value).toFixed(2); };
    bloom.addEventListener('input', () => { engine.bloom.strength = +bloom.value; showBloom(); });
    showBloom();
    $('set-stars').addEventListener('input', (e) => {
      const f = Math.pow(2, +e.target.value);
      stars.uniforms.uBrightness.value = f;
      $('set-stars-val').textContent = `×${f.toFixed(f < 10 ? 1 : 0)}`;
    });
    $('set-fov').addEventListener('input', (e) => {
      engine.setFov(+e.target.value);
      $('set-fov-val').textContent = `${e.target.value}°`;
    });
    $('set-autospeed').addEventListener('change', (e) => {
      controller.autoSpeed = e.target.checked;
      if (!e.target.checked) controller.manualSpeed = Math.max(controller.speed, 1);
    });
  }

  update(dt) {
    this._t += dt;
    if (this._t < 0.1) return;
    this._t = 0;
    const { engine, controller: c, time, el } = this;
    const p = c.pos;
    const r = p.length();
    el.focus.textContent = c.target && c.mode !== 'fly' ? c.target.name : 'Free flight';
    el.sun.textContent = formatDistanceKm(r);
    el.nearest.textContent = c.nearest.name ? `${c.nearest.name} · ${formatDistanceKm(c.nearest.distKm)}` : '—';
    const l = ((Math.atan2(p.y, p.x) * 180) / Math.PI + 360) % 360;
    const b = r > 0 ? (Math.asin(p.z / r) * 180) / Math.PI : 0;
    el.lb.textContent = r > 0 ? `${l.toFixed(2)}° / ${b >= 0 ? '+' : ''}${b.toFixed(2)}°` : '—';
    const spd = c.mode === 'fly' && c.autoSpeed ? c.commandedSpeed ?? 0 : c.mode === 'fly' ? c.manualSpeed : c.speed;
    el.speed.textContent = formatSpeedKms(c.mode === 'fly' ? spd : c.speed) + (c.mode === 'fly' && c.autoSpeed ? ' (auto)' : '');
    el.mode.textContent = { fly: 'Free flight', orbit: 'Orbit', flight: 'Travelling…' }[c.mode];
    const d = time.date;
    el.date.textContent = isNaN(d) ? `JD ${time.jd.toFixed(1)}` : d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
    el.rate.textContent = time.rateLabel;
    el.ev.textContent = `${engine.exposure.ev.toFixed(1)} EV${engine.exposure.auto ? ' (auto)' : ''}`;
    el.fps.textContent = engine.fps.toFixed(0);
  }
}
