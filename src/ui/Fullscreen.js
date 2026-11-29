/**
 * Fullscreen by default. Browsers only allow fullscreen after a user gesture, so the page enters it
 * on the first click or key press. After that, P or the toolbar button toggles it, and Esc leaves it
 * (the browser's own shortcut). If the user leaves fullscreen, it is not forced back on.
 */
export function setupFullscreen(button) {
  const root = document.documentElement;
  const supported = !!(root.requestFullscreen || root.webkitRequestFullscreen);
  if (!supported) { button?.remove(); return; }
  const isFull = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
  const enter = () => (root.requestFullscreen ? root.requestFullscreen({ navigationUI: 'hide' }) : root.webkitRequestFullscreen())?.catch?.(() => {});
  const exit = () => (document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen())?.catch?.(() => {});
  const toggle = () => (isFull() ? exit() : enter());

  // first gesture -> fullscreen (once)
  const first = (e) => {
    if (e.target instanceof Element && e.target.closest('a')) return;   // following a link (intro credit) is not "use the app"
    window.removeEventListener('pointerdown', first, true);
    window.removeEventListener('keydown', first, true);
    if (e.type === 'keydown' && (e.code === 'KeyP' || e.code === 'Escape')) return;   // P handles itself; Esc means "no"
    if (e.target === button) return;                                                     // button handles itself
    if (!isFull()) enter();
  };
  window.addEventListener('pointerdown', first, true);
  window.addEventListener('keydown', first, true);

  window.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyP' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    toggle();
  });
  button?.addEventListener('click', toggle);
  const sync = () => {
    if (!button) return;
    button.textContent = isFull() ? '⛶ Exit' : '⛶';
    button.title = isFull() ? 'Leave fullscreen (P / Esc)' : 'Fullscreen (P)';
  };
  document.addEventListener('fullscreenchange', sync);
  document.addEventListener('webkitfullscreenchange', sync);
  sync();
}
