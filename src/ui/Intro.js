/** Opening credits: the CSS animation runs from first paint; this removes the overlay when it ends
 *  and lets a click (anywhere but the GitHub link) or any key skip it. */
export function setupIntro() {
  const el = document.getElementById('intro');
  if (!el) return;
  const done = () => {
    el.classList.add('done');
    window.removeEventListener('keydown', done, true);
  };
  el.addEventListener('animationend', (e) => { if (e.target === el) done(); });
  el.addEventListener('click', (e) => { if (!e.target.closest('a')) done(); });
  window.addEventListener('keydown', done, true);
}
