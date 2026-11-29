/**
 * Small on-screen joystick (top right). Drag the knob: up = fly forward, down = back, sideways = turn.
 * In orbit mode up/down zooms and sideways circles the body (handled in CameraController via `stick`).
 * The knob springs back to the centre when released. The ▲/▼ buttons (hold) climb / descend.
 */
export function setupJoystick(root, controller) {
  if (!root) return;
  const base = root.querySelector('.js-base');
  const knob = root.querySelector('.js-knob');
  const stick = controller.stick;
  let id = null;

  const set = (cx, cy) => {
    const r = base.getBoundingClientRect();
    const R = r.width / 2 - 10;                       // knob travel radius
    let dx = cx - (r.left + r.width / 2), dy = cy - (r.top + r.height / 2);
    const len = Math.hypot(dx, dy);
    if (len > R) { dx *= R / len; dy *= R / len; }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    const dead = 0.08;                                // small dead zone around the centre
    const nx = dx / R, ny = -dy / R;
    stick.x = Math.abs(nx) < dead ? 0 : nx;
    stick.y = Math.abs(ny) < dead ? 0 : ny;
  };
  const release = () => {
    id = null;
    stick.active = false; stick.x = 0; stick.y = 0;
    root.classList.remove('dragging');
    knob.style.transform = '';
  };

  base.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    id = e.pointerId;
    base.setPointerCapture(id);
    stick.active = true;
    root.classList.add('dragging');
    set(e.clientX, e.clientY);
  });
  base.addEventListener('pointermove', (e) => { if (e.pointerId === id) set(e.clientX, e.clientY); });
  base.addEventListener('pointerup', (e) => { if (e.pointerId === id) release(); });
  base.addEventListener('pointercancel', release);
  base.addEventListener('lostpointercapture', () => { if (id !== null) release(); });

  // up / down buttons: hold to climb or descend (in orbit: circle over / under the body)
  for (const b of root.querySelectorAll('.js-vbtn')) {
    const dir = +b.dataset.dir;
    const stop = () => { if (stick.z === dir) stick.z = 0; b.classList.remove('held'); };
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      b.setPointerCapture(e.pointerId);
      stick.z = dir; b.classList.add('held');
    });
    b.addEventListener('pointerup', stop);
    b.addEventListener('pointercancel', stop);
    b.addEventListener('lostpointercapture', stop);
    b.addEventListener('click', (e) => e.preventDefault());
  }
}
