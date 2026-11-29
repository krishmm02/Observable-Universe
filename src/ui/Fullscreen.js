/**
 * Optional fullscreen: the page opens in the normal window; P or the toolbar button toggles
 * fullscreen, and Esc leaves it (the browser's own shortcut).
 */
export function setupFullscreen(button) {
  const root = document.documentElement;
  const supported = !!(root.requestFullscreen || root.webkitRequestFullscreen);
  if (!supported) { button?.remove(); return; }
  const isFull = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
  const enter = () => (root.requestFullscreen ? root.requestFullscreen({ navigationUI: 'hide' }) : root.webkitRequestFullscreen())?.catch?.(() => {});
  const exit = () => (document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen())?.catch?.(() => {});
  const toggle = () => (isFull() ? exit() : enter());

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
