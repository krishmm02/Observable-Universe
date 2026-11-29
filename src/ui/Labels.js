import * as THREE from 'three';

const PRIORITY = { star: 0, planet: 1, dwarf: 2, moon: 3, comet: 4, dso: 3, exoplanet: 1, exohost: 2 };
const _v = new THREE.Vector3();
const _t = new THREE.Vector3();
const _o = new THREE.Vector3();

/**
 * Screen-space labels for solar-system bodies. Moons only appear once they separate visibly
 * from their planet; overlapping labels of lower importance are hidden.
 */
export class Labels {
  constructor(container, camera, onSelect) {
    this.container = container;
    this.camera = camera;
    this.onSelect = onSelect;
    this.items = [];
    this.visible = true;
  }

  add(target, kind, parent = null, minPx = 0) {
    const el = document.createElement('div');
    el.className = `label label-${kind}`;
    el.textContent = target.name;
    el.addEventListener('click', (e) => { e.stopPropagation(); this.onSelect(target); });
    el._target = target; el._kind = kind;   // the wheel over a label flies to its body (CameraController)
    this.container.appendChild(el);
    this.items.push({ target, kind, parent, el, prio: PRIORITY[kind] ?? 5, shown: false, minPx });
  }

  remove(target) {
    this.items = this.items.filter((it) => {
      if (it.target !== target) return true;
      it.el.remove();
      return false;
    });
  }

  update(camKm) {
    const w = window.innerWidth, h = window.innerHeight;
    const placed = [];
    const cam = this.camera;
    const order = [...this.items].sort((a, b) => a.prio - b.prio);
    for (const it of order) {
      let show = this.visible && (!it.minPx || (it.target.discPx ?? 0) >= it.minPx);
      let sx = 0, sy = 0;
      if (show) {
        it.target.getPositionKm(_v);
        _v.x -= camKm[0]; _v.y -= camKm[1]; _v.z -= camKm[2];
        const dist = _v.length();
        _v.divideScalar(dist).project(cam);   // direction suffices: camera sits at the origin
        if (_v.z > 1 || Math.abs(_v.x) > 1.05 || Math.abs(_v.y) > 1.05) show = false;
        sx = (_v.x * 0.5 + 0.5) * w;
        sy = (-_v.y * 0.5 + 0.5) * h;
        if (show && it.parent) {
          it.parent.getPositionKm(_v);
          _v.x -= camKm[0]; _v.y -= camKm[1]; _v.z -= camKm[2];
          _v.normalize().project(cam);
          const px = (_v.x * 0.5 + 0.5) * w, py = (-_v.y * 0.5 + 0.5) * h;
          if (Math.hypot(px - sx, py - sy) < 28) show = false;
        }
        // hidden behind a closer body's disc?
        if (show && this.occluders) {
          it.target.getPositionKm(_t);
          _t.x -= camKm[0]; _t.y -= camKm[1]; _t.z -= camKm[2];
          const dT = _t.length();
          _t.divideScalar(dT);
          for (const o of this.occluders) {
            if (o === it.target) continue;
            _o.set(o.pos.x - camKm[0], o.pos.y - camKm[1], o.pos.z - camKm[2]);
            const dO = _o.length();
            if (dO >= dT || o.radiusKm / dO < 1e-4) continue;
            const sep = Math.acos(Math.min(1, _o.dot(_t) / dO));
            if (sep < Math.asin(Math.min(1, o.radiusKm / dO))) { show = false; break; }
          }
        }
        const disc = it.target.discPx ?? 0;
        const offset = Math.max(disc, 3) + 6;
        sx += offset * 0.7; sy -= offset * 0.7;
        if (show) {
          for (const p of placed) {
            if (Math.abs(p.x - sx) < 70 && Math.abs(p.y - sy) < 14) { show = false; break; }
          }
        }
      }
      if (show) {
        placed.push({ x: sx, y: sy });
        it.el.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
      }
      if (show !== it.shown) {
        it.el.style.display = show ? 'block' : 'none';
        it.shown = show;
      }
    }
  }
}
