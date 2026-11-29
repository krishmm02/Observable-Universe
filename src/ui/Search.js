/** Search box: type a name, pick a result, fly there. */
export class Search {
  constructor(input, list, onPick) {
    this.input = input;
    this.list = list;
    this.onPick = onPick;
    this.entries = [];   // { name, sub, target, rank }
    this.active = -1;
    input.addEventListener('input', () => this._render());
    input.addEventListener('keydown', (e) => {
      const items = this.list.children;
      if (e.key === 'ArrowDown') { this.active = Math.min(this.active + 1, items.length - 1); this._highlight(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { this.active = Math.max(this.active - 1, 0); this._highlight(); e.preventDefault(); }
      else if (e.key === 'Enter') { const r = this.results[this.active >= 0 ? this.active : 0]; if (r) this._pick(r); }
      else if (e.key === 'Escape') { this.close(); input.blur(); }
      e.stopPropagation();
    });
    input.addEventListener('blur', () => setTimeout(() => this.close(), 150));
  }

  add(name, sub, target, rank = 0) {
    this.entries.push({ name, lower: name.toLowerCase(), sub, target, rank });
  }

  focus() { this.input.focus(); this.input.select(); }

  close() { this.list.innerHTML = ''; this.list.classList.add('hidden'); this.active = -1; }

  _pick(r) {
    this.close();
    this.input.value = r.name;
    this.input.blur();
    this.onPick(r.target);
  }

  _render() {
    const q = this.input.value.trim().toLowerCase();
    this.list.innerHTML = '';
    if (!q) { this.close(); return; }
    const scored = [];
    for (const e of this.entries) {
      const i = e.lower.indexOf(q);
      if (i < 0) continue;
      scored.push({ e, s: (i === 0 ? 0 : 10) + e.rank + e.lower.length * 0.01 });
    }
    scored.sort((a, b) => a.s - b.s);
    this.results = scored.slice(0, 12).map((x) => x.e);
    for (const [k, r] of this.results.entries()) {
      const li = document.createElement('div');
      li.className = 'search-item';
      li.innerHTML = `<span>${r.name}</span><span class="dim">${r.sub}</span>`;
      li.addEventListener('mousedown', (ev) => { ev.preventDefault(); this._pick(r); });
      li.addEventListener('mouseenter', () => { this.active = k; this._highlight(); });
      this.list.appendChild(li);
    }
    this.list.classList.toggle('hidden', this.results.length === 0);
    this.active = 0;
    this._highlight();
  }

  _highlight() {
    [...this.list.children].forEach((c, i) => c.classList.toggle('active', i === this.active));
  }
}
