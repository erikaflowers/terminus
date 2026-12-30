// Terminus 2: drag the right column's left edge to resize it. The inspector and the document pane
// (docs, code, the hopper) each keep their own width, saved on this device. Double-click the edge to
// go back to the default. Wide screens only: below 1180px those panes are overlays.
'use strict';

(() => {
  const KEYS = { inspector: 'terminus.w.inspector', doc: 'terminus.w.doc', shell: 'terminus.w.shell' };
  const VARS = { inspector: '--inspector-w', doc: '--doc-w', shell: '--sh-w' };
  const MIN = { inspector: 240, doc: 320, shell: 320 };
  const MAIN_MIN = 360; // the chat never gets narrower than this
  const shell = document.getElementById('shell');
  const grip = document.createElement('div');
  grip.className = 'col-grip';
  grip.title = 'Drag to resize · double-click to reset';
  document.body.appendChild(grip);

  const which = () => (shell.classList.contains('doc-open') ? 'doc' : shell.classList.contains('sh-open') ? 'shell' : 'inspector');
  // With the terminal open (shell.js) the column is two panes, or only the terminal: same edge either way.
  const col = () => document.getElementById(shell.classList.contains('sh-open') ? 'shellpane' : which() === 'doc' ? 'docpane' : 'inspector');
  const sideW = () => document.querySelector('.sidebar')?.getBoundingClientRect().width ?? 0;
  const clamp = (k, w) => Math.round(Math.max(MIN[k], Math.min(w, innerWidth - sideW() - MAIN_MIN)));

  function apply() {
    for (const k of Object.keys(KEYS)) {
      const w = Number(localStorage.getItem(KEYS[k]));
      if (w) shell.style.setProperty(VARS[k], clamp(k, w) + 'px'); else shell.style.removeProperty(VARS[k]);
    }
    place();
  }

  function place() {
    const el = col();
    const r = el && !el.hidden ? el.getBoundingClientRect() : null;
    const fixed = el && getComputedStyle(el).position === 'fixed';
    const show = innerWidth > 1180 && r && r.width > 0 && !fixed;
    grip.hidden = !show;
    if (show) { grip.style.left = (r.left - 4) + 'px'; const whole = el.id === 'shellpane' ? shell.getBoundingClientRect() : r; grip.style.top = whole.top + 'px'; grip.style.height = whole.height + 'px'; }
  }

  grip.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    e.preventDefault();
    const k = which();
    document.body.classList.add('col-resizing');
    grip.setPointerCapture(e.pointerId);
    const move = (m) => {
      const w = clamp(k, innerWidth - m.clientX);
      shell.style.setProperty(VARS[k], w + 'px');
      localStorage.setItem(KEYS[k], String(w));
      place();
    };
    const end = () => {
      grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', end); grip.removeEventListener('pointercancel', end);
      document.body.classList.remove('col-resizing');
      place();
    };
    grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', end); grip.addEventListener('pointercancel', end);
  });
  grip.addEventListener('dblclick', () => { localStorage.removeItem(KEYS[which()]); apply(); });

  // Follow the column as panes open and close, the window resizes, or the layout changes.
  new MutationObserver(() => requestAnimationFrame(place)).observe(shell, { attributes: true, attributeFilter: ['class'] });
  const ro = new ResizeObserver(() => place());
  for (const id of ['inspector', 'docpane', 'shellpane']) { const el = document.getElementById(id); if (el) { ro.observe(el); new MutationObserver(() => requestAnimationFrame(place)).observe(el, { attributes: true, attributeFilter: ['hidden'] }); } }
  addEventListener('resize', apply);
  apply();
})();
