// Terminus 2 inside the iPhone and iPad app (v2/ios). The app sets window.terminusApp before the page
// loads; in any other browser this file does nothing. What the page tells the app: taps to feel, colors
// for the status bar and keyboard, an agent that needs her. What the app tells the page: terminusNative().
'use strict';

(() => {
  const app = window.webkit?.messageHandlers?.terminus;
  if (window.terminusApp?.platform !== 'ios' || !app) return;
  const tell = (type, more = {}) => app.postMessage({ type, ...more });
  const root = document.documentElement;
  root.classList.add('ios-app');

  // Press and hold on a control should do nothing, as in an app. Text in a chat can still be selected.
  const css = document.createElement('style');
  css.textContent = `.ios-app :is(button, .btn, .mob-row, .mob-more, .topnav, .tray, .nav-item, summary) { -webkit-touch-callout: none; -webkit-user-select: none; user-select: none; }
    .ios-app * { -webkit-tap-highlight-color: transparent; }`;
  document.head.append(css);

  // ── Feel ────────────────────────────────────────────────────────────────────
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('button, .btn, a.mob-row, .mob-more a, summary, select'); if (!b || b.disabled) return;
    tell('haptic', { kind: b.matches('#send, #stop, .prompt-opts .btn, .btn.danger') ? 'send' : 'tap' });
  }, true);

  // ── Look: the status bar, the keyboard and the space behind it follow the skin ──
  const hex = (c) => { const n = (c.match(/[\d.]+/g) || []).map(Number); return n.length < 3 || n[3] === 0 ? null : '#' + n.slice(0, 3).map((x) => Math.round(x).toString(16).padStart(2, '0')).join(''); };
  let lookWas = '';
  function look() {
    const bg = hex(getComputedStyle(document.body).backgroundColor); if (!bg) return;
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(bg.slice(i, i + 2), 16));
    if (bg !== lookWas) { lookWas = bg; tell('look', { bg, dark: r * .299 + g * .587 + b * .114 < 128 }); }
  }
  new MutationObserver(() => setTimeout(look, 60)).observe(root, { attributes: true, attributeFilter: ['data-skin'] });
  addEventListener('load', look); look();

  // ── Keyboard: the page shrinks above it (the app does that). Keep the last words in view, and let a
  // drag down the chat put the keyboard away, since the app leaves out the bar with the Done button.
  let low = true, y0 = 0;
  document.addEventListener('scroll', (e) => { if (e.target.id === 'scroll') low = atBottom(); }, true);
  addEventListener('resize', () => { if (current && low) toBottom(false); });
  document.addEventListener('touchstart', (e) => { y0 = e.touches[0].clientY; }, { passive: true });
  document.addEventListener('touchmove', (e) => { const f = document.activeElement; if (e.touches[0].clientY - y0 > 40 && f?.matches('input, textarea') && !f.contains(e.target)) f.blur(); }, { passive: true });

  // ── Whatever lies over the chat: a swipe from the left edge closes the top one ──
  const over = (id) => { const el = $(id); return el && !el.hidden && getComputedStyle(el).position === 'fixed' ? el : null; };
  function top() {
    const modal = [...document.querySelectorAll('.modal-backdrop')].pop();
    if (document.getElementById('popover')) return closePopover;
    if (modal) return () => modal.querySelector('[data-close]')?.click();
    if (document.getElementById('mission-view')) return () => $('mv-close').click();
    if (Tray.el) return closeTray;
    if (over('shellpane')) return () => toggleShell();
    const pane = over('docpane'); if (pane) return () => pane.querySelector('[data-close]')?.click();
    if ($('shell').classList.contains('show-inspector') && over('inspector')) return () => $('insp-x').click();
    return null;
  }
  let overWas = false;
  const checkOver = () => { const now = !!top(); if (now !== overWas) { overWas = now; tell('overlay', { open: now }); } };

  // ── An agent needs her ──────────────────────────────────────────────────────
  // Only while the app is open, and only for chats that aren't on screen. After a gap (the app was in the
  // background) the first look just takes stock: the list already shows what changed. Once she leaves the app,
  // alerts come from the host (terminusd/src/alerts.ts), with buttons.
  let states = null, looked = 0, skip = 0;
  function agents() {
    if (typeof host === 'undefined' || !host || host.saved || document.hidden) return;
    if (Date.now() - looked > 6000) skip = Date.now() + 5000;
    looked = Date.now();
    const now = new Map(host.sessions.map((s) => [s.id, s.state]));
    if (states && Date.now() > skip) for (const s of host.sessions) {
      const was = states.get(s.id); if (!was || was === s.state) continue;
      const here = s.id === current;
      if (s.state === 'waiting') { if (here) tell('haptic', { kind: 'needs' }); else tell('notify', { sid: s.id, title: `${s.agent} needs you`, body: s.nowDoing || s.title || '' }); }
      else if (here && was === 'working' && s.state === 'idle') tell('haptic', { kind: 'done' });
    }
    states = now;
  }
  setInterval(() => { checkOver(); agents(); }, 400);
  // Pings (notifyPing in factory.js) use the browser's Notification, which a web view doesn't have.
  window.Notification = class { static permission = 'granted'; static requestPermission = async () => 'granted'; constructor(title, o = {}) { if (!document.hidden) tell('notify', { title, body: o.body || '', sid: String(o.tag || '').replace(/^ping-/, '') }); } };

  // ── What the app asks for ───────────────────────────────────────────────────
  const unsent = () => !!($('msg')?.value.trim() || (typeof attachmentText === 'function' && attachmentText()) || document.activeElement?.matches('input, textarea'));
  window.terminusNative = (event, value) => {
    if (event === 'close') { top()?.(); checkOver(); return 'ok'; }
    if (event === 'back') { const b = document.querySelector('.topnav .back-btn'); if (b) b.click(); else location.hash = ''; return 'ok'; }
    if (event === 'foreground') {
      // Back after half an hour: load the page again, so a newer version arrives, unless she left something unsent.
      if (value > 1800 && !unsent()) return 'reload';
      if (Feed.es?.readyState === 2) { Feed.es.close(); Feed.es = null; startFeed(); } // iOS cut the live feed for good
      loadHost(); if (current) loadConvo();
      return 'ok';
    }
    if (event === 'go') {
      for (let i = 0, f; i < 5 && (f = top()); i++) f();
      if (value.startsWith('s=')) location.hash = value;
      else if (value === 'new') openLauncher();
      else if (value === 'pad') { if (phone()) { if (!current && view !== 'agents') location.hash = ''; setTimeout(() => $('mob-pad')?.click(), 60); } else location.hash = ''; }
      else location.hash = value === 'home' ? '' : value;
      return 'ok';
    }
    return 'unknown';
  };
})();
