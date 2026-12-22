// Terminus 2: the Terminal pane. A plain shell on the Mini beside the chat, for the commands she runs
// herself. Each shell is a tmux session (sh-<project>, src/shell.ts), so hiding the pane, reloading or
// losing the connection never stops what runs in it. What the shell prints arrives as a stream; keys go
// back in order, one request at a time. Half: under the inspector or document. Full: the whole column.
// xterm.js (web/vendor) loads the first time the pane opens.
'use strict';

const Sh = {
  open: false, name: null, full: false,  // remembered on this device
  from: null,                            // the project she was on when the pane was last hidden
  term: null, fit: null, es: null, v: null, n: 0, live: false, mine: true,
  want: null, out: [], sending: false,   // size that fits here; keys waiting to go
  behind: 0, heard: 0, tries: 0, retry: null, ctrl: false, meta: null,
};
try { const s = JSON.parse(localStorage.getItem('terminus.shell') || '{}'); Object.assign(Sh, { open: !!s.open, name: s.name || null, full: !!s.full, from: s.from || null }); } catch { /* first run */ }
const shSave = () => { try { localStorage.setItem('terminus.shell', JSON.stringify({ open: Sh.open, name: Sh.name, full: Sh.full, from: Sh.from })); } catch { /* private window */ } };
const shIcon = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const SH_HALF = shIcon('<rect x="4" y="4" width="16" height="16" rx="1.5"/><rect x="4" y="12" width="16" height="8" fill="currentColor"/>');
const SH_FULL = shIcon('<rect x="4" y="4" width="16" height="16" rx="1.5" fill="currentColor"/>');

/** The project on screen: the chat's focus, or the project page. Null on the Factory, Host map and Projects. */
function shProject() {
  const name = view === 'project' ? projRoute?.name : current ? (convo?.repo?.name ?? everyChat().find((s) => s.id === current)?.repo) : null;
  return name ? { name, dir: (view !== 'project' && convo?.repo?.dir) || `~/claude projects/${name}` } : null;
}

// ── Open and close the pane ───────────────────────────────────────────────────
async function openShell(opts = {}) {
  const here = shProject();
  Sh.open = true;
  shLayout(Sh.full); shFrame();
  try {
    await shLoad();
    // The one she had, unless she has moved to another project since: then that project's.
    if (!opts.fresh && Sh.name && (opts.same || !here || here.name === Sh.from)) shConnect(Sh.name, () => shStart(here));
    else await shStart(here, opts.fresh);
    if (!opts.quiet) Sh.term.focus();
  } catch (e) { shBar(`Couldn't open a shell: ${esc(e.message)}`, [['Try again', () => openShell(opts)]]); }
}
async function shStart(proj, fresh) {
  const r = await api('api/shell/open', { dir: proj?.dir, fresh: !!fresh });
  shConnect(r.name);
}
function hideShell() {
  const inside = $('shellpane').contains(document.activeElement);
  Sh.open = false; Sh.from = shProject()?.name ?? null; shSave();
  shDrop(); clearTimeout(Sh.retry);
  shLayout();
  if (inside) $('msg')?.focus();
}
const toggleShell = () => (Sh.open ? hideShell() : openShell());

function shLayout(full = Sh.full) {
  const s = $('shell');
  s.classList.toggle('sh-open', Sh.open);
  s.classList.toggle('sh-full', Sh.open && full);
  $('shellpane').hidden = !Sh.open;
  $('go-shell').classList.toggle('on', Sh.open);
  const b = $('shellpane').querySelector('[data-size]');
  if (b) { b.innerHTML = full ? SH_HALF : SH_FULL; b.title = full ? 'Half height' : 'Full height'; b.setAttribute('aria-label', b.title); }
}

function shFrame() {
  const pane = $('shellpane');
  if (pane.firstChild) return;
  pane.innerHTML = `<div class="sh-grip" title="Drag to change the height · double-click for half"></div>
    <div class="sh-head"><button class="sh-pick" data-pop title="Other shells, or a new one"><b>Shell on the Mini <i>▾</i></b><span class="sh-where">Connecting…</span></button>
      <button class="icon-btn sm sh-size" data-size></button>
      <button class="btn sm ghost" data-end title="End this shell and anything running in it">End</button>
      <button class="icon-btn sm" data-hide title="Hide (Ctrl+\`). The shell keeps running on the Mini." aria-label="Hide">✕</button></div>
    <div class="sh-bar" role="status" hidden></div>
    <div class="sh-screen"></div>
    <div class="sh-keys">${[['Esc', 'esc'], ['Tab', 'tab'], ['Ctrl', 'ctrl'], ['↑', 'A'], ['↓', 'B'], ['←', 'D'], ['→', 'C'], ['^C', 'int']].map(([l, k]) => `<button class="btn sm ghost" data-k="${k}">${l}</button>`).join('')}</div>`;
  pane.querySelector('[data-hide]').onclick = hideShell;
  pane.querySelector('[data-size]').onclick = () => { Sh.full = !$('shell').classList.contains('sh-full'); shSave(); shLayout(); Sh.term?.focus(); };
  pane.querySelector('[data-end]').onclick = shEnd;
  pane.querySelector('.sh-pick').onclick = (e) => { if (popoverFor === 'shell') closePopover(); else shPicker(e.currentTarget); };
  for (const b of pane.querySelectorAll('[data-k]')) {
    b.onpointerdown = (e) => e.preventDefault(); // keep the phone's keyboard up
    b.onclick = () => shKey(b.dataset.k);
  }
  const grip = pane.querySelector('.sh-grip');
  const height = (pct) => { if (pct) $('shell').style.setProperty('--sh-h', pct + '%'); else $('shell').style.removeProperty('--sh-h'); };
  height(Number(localStorage.getItem('terminus.h.shell')));
  grip.onpointerdown = (e) => {
    if (e.button > 0) return;
    e.preventDefault(); grip.setPointerCapture(e.pointerId);
    grip.onpointermove = (m) => { const pct = Math.round(Math.max(15, Math.min(85, 100 - (m.clientY / innerHeight) * 100))); height(pct); localStorage.setItem('terminus.h.shell', String(pct)); };
    grip.onpointerup = grip.onpointercancel = () => { grip.onpointermove = null; };
  };
  grip.ondblclick = () => { localStorage.removeItem('terminus.h.shell'); height(0); };
  shLayout();
}

/** A line under the header: reconnecting, ended … with its buttons. No message hides it. */
function shBar(msg, acts = []) {
  const el = $('shellpane').querySelector('.sh-bar'); if (!el) return;
  el.hidden = !msg;
  el.innerHTML = msg ? `<span>${msg}</span>${acts.map(([l], i) => `<button class="btn sm ghost" data-i="${i}">${esc(l)}</button>`).join('')}` : '';
  for (const b of el.querySelectorAll('[data-i]')) b.onclick = () => { shBar(''); acts[b.dataset.i][1](); };
}
function shHead() {
  const w = $('shellpane').querySelector('.sh-where'); if (!w) return;
  const cmd = Sh.meta?.command && !/^-?(zsh|bash)$/.test(Sh.meta.command) ? ` · ${Sh.meta.command}` : '';
  w.textContent = `${Sh.name ?? ''}${Sh.meta ? ` · ${Sh.meta.path}${cmd}` : ''}`;
  w.title = w.textContent;
}

// ── The terminal itself ───────────────────────────────────────────────────────
const SH_ANSI = ['#1e1e1e', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5', '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff']; // as in src/screen.ts
function shTheme() {
  const css = getComputedStyle($('shellpane')), get = (k) => css.getPropertyValue(k).trim();
  const names = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
  const theme = { background: get('--term-bg'), foreground: get('--term-fg'), cursor: get('--term-fg'), cursorAccent: get('--term-bg'), selectionBackground: 'rgba(120,160,255,.38)' };
  names.forEach((n, i) => { theme[n] = SH_ANSI[i]; theme['bright' + n[0].toUpperCase() + n.slice(1)] = SH_ANSI[i + 8]; });
  return { theme, fontFamily: get('--font-mono') };
}
let shLoading = null;
function shLoad() {
  if (Sh.term) return Promise.resolve();
  return (shLoading ??= (async () => {
    const add = (tag, props) => new Promise((ok, no) => { const el = Object.assign(document.createElement(tag), props); el.onload = ok; el.onerror = () => { el.remove(); no(new Error("the terminal's files didn't load")); }; document.head.appendChild(el); });
    await Promise.all([add('link', { rel: 'stylesheet', href: BASE + 'vendor/xterm.css' }), add('script', { src: BASE + 'vendor/xterm.js' })]);
    await Promise.all(['fit', 'web-links', 'unicode-graphemes'].map((a) => add('script', { src: `${BASE}vendor/addon-${a}.js` })));
    const look = shTheme(), size = matchMedia('(max-width: 760px)').matches ? 12 : 12.5;
    await document.fonts.load(`${size}px ${look.fontFamily}`).catch(() => {}); // cells are measured once, in the real font
    const term = new Terminal({ ...look, fontSize: size, scrollback: 5000, allowProposedApi: true, cursorBlink: true, minimumContrastRatio: 4.5,
      linkHandler: { activate: (_e, url) => shLink(url), allowNonHttpProtocols: false } });
    Sh.fit = new FitAddon.FitAddon();
    term.loadAddon(Sh.fit);
    term.loadAddon(new WebLinksAddon.WebLinksAddon((_e, url) => shLink(url)));
    term.loadAddon(new UnicodeGraphemesAddon.UnicodeGraphemesAddon()); // the same character widths as tmux
    // tmux answers programs that ask the terminal questions. A second answer from here would be typed into the shell.
    const quiet = () => true, asks = (d) => d.includes('?');
    for (const id of [{ final: 'c' }, { prefix: '>', final: 'c' }, { final: 'n' }, { prefix: '?', final: 'n' }, { final: 't' }, { intermediates: '$', final: 'p' }, { prefix: '?', intermediates: '$', final: 'p' }]) term.parser.registerCsiHandler(id, quiet);
    term.parser.registerDcsHandler({ intermediates: '$', final: 'q' }, quiet);
    for (const n of [4, 10, 11, 12]) term.parser.registerOscHandler(n, asks);
    term.attachCustomKeyEventHandler((e) => !(e.ctrlKey && e.code === 'Backquote'));
    const utf8 = new TextEncoder();
    term.onData((s) => {
      if (Sh.ctrl) { shCtrl(false); if (/^[a-z@[\\\]^_ ]$/i.test(s)) s = String.fromCharCode(s.toUpperCase().charCodeAt(0) & 31); }
      shType(utf8.encode(s));
    });
    term.onBinary((s) => shType(Uint8Array.from(s, (c) => c.charCodeAt(0))));
    const box = $('shellpane').querySelector('.sh-screen');
    term.open(box);
    term.textarea.addEventListener('focus', () => shFit(true));
    let t; new ResizeObserver(() => { clearTimeout(t); t = setTimeout(shFit, 120); }).observe(box);
    new MutationObserver(async () => { const l = shTheme(); await document.fonts.load(`${size}px ${l.fontFamily}`).catch(() => {}); Object.assign(term.options, l); shFit(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-skin'] });
    Sh.term = term;
  })().catch((e) => { shLoading = null; throw e; }));
}
const shLink = (url) => { if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer'); };

/** Tell the Mini how many columns and rows fit here. The terminal itself changes size when the shell has. */
function shFit(focused) {
  const d = Sh.open && $('shellpane').querySelector('.sh-screen').clientHeight ? Sh.fit?.proposeDimensions() : null;
  if (!d || !(d.cols > 0) || !(d.rows > 0)) return;
  const size = { cols: Math.max(20, d.cols), rows: Math.max(5, d.rows) };
  const same = Sh.want?.cols === size.cols && Sh.want?.rows === size.rows;
  Sh.want = size;
  // Two devices can show one shell; it has the size of the one she's using.
  const take = focused === true || (document.hasFocus() && $('shellpane').contains(document.activeElement));
  if (Sh.live && (!same || (take && !Sh.mine))) shPost('resize', { v: Sh.v, ...size, take }).catch(() => {});
}

// ── The stream ────────────────────────────────────────────────────────────────
function shDrop() { Sh.es?.close(); Object.assign(Sh, { es: null, v: null, n: 0, live: false, out: [] }); }
function shConnect(name, ifGone) {
  shDrop(); clearTimeout(Sh.retry);
  if (Sh.name !== name) { Sh.name = name; Sh.meta = null; }
  shSave(); shHead(); shFit();
  const { cols, rows } = Sh.want ?? { cols: 80, rows: 24 };
  const es = Sh.es = new EventSource(`${BASE}api/shell/stream?name=${encodeURIComponent(name)}&cols=${cols}&rows=${rows}`);
  const on = (ev, fn) => es.addEventListener(ev, (e) => { if (Sh.es !== es) return; Sh.heard = Date.now(); fn(e.data); });
  const again = (ms) => { shDrop(); clearTimeout(Sh.retry); Sh.retry = setTimeout(() => { if (Sh.open && Sh.name === name) shConnect(name, ifGone); }, ms); };
  Sh.heard = Date.now();
  on('hello', (d) => { Sh.v = JSON.parse(d).v; });
  on('replay', (d) => {
    const r = JSON.parse(d);
    Sh.term.resize(r.cols, r.rows); Sh.term.write(shBytes(r.d));
    Sh.live = true; Sh.tries = 0; Sh.mine = r.mine; ifGone = null;
    $('shellpane').classList.toggle('sh-elsewhere', !r.mine);
    shBar(r.mine || (r.cols === Sh.want?.cols && r.rows === Sh.want?.rows) ? '' : 'Sized for another device.', [['Fit here', () => Sh.term.focus()]]);
    if (Sh.want && (Sh.want.cols !== cols || Sh.want.rows !== rows) && r.mine && (r.cols !== Sh.want.cols || r.rows !== Sh.want.rows)) shPost('resize', { v: Sh.v, ...Sh.want }).catch(() => {});
  });
  on('o', (d) => {
    const b = shBytes(d);
    Sh.behind += b.length;
    Sh.term.write(b, () => { Sh.behind -= b.length; });
    if (Sh.behind > 8 << 20) again(300); // more than this browser can draw: skip ahead to a fresh picture
  });
  on('meta', (d) => { Sh.meta = JSON.parse(d); shHead(); });
  on('p', () => {});
  on('end', (d) => {
    const { why } = JSON.parse(d);
    shDrop();
    if (why === 'ended' && ifGone) return ifGone().catch((e) => shBar(`Couldn't open a shell: ${esc(e.message)}`, [['Try again', () => openShell()]]));
    if (why === 'ended') { Sh.name = null; shSave(); return shBar('This shell has ended.', [['New shell', () => openShell()], ['Hide', hideShell]]); }
    shBar(why === 'busy' ? 'Too many terminals are open.' : 'Another terminal took this shell over.', [['Reconnect', () => shConnect(name)]]);
  });
  es.onerror = () => { if (Sh.es !== es) return; Sh.tries++; shBar('Reconnecting… The shell is still running on the Mini.'); again(Math.min(5000, 300 * 2 ** Sh.tries)); };
}
const shBytes = (d) => Uint8Array.from(atob(d), (c) => c.charCodeAt(0));
// The stream says something at least every 15 s. Silence means a dead connection the browser hasn't noticed (sleep, a network change).
setInterval(() => { if (Sh.es && Date.now() - Sh.heard > 40_000) Sh.es.onerror(); }, 5000);
addEventListener('online', () => { if (Sh.open && Sh.name && !Sh.live && Sh.term) shConnect(Sh.name); });

// ── Keys ──────────────────────────────────────────────────────────────────────
/** Its own fetch, not api(): typing here mustn't count as an action in the chat (Act.lastWrite). */
async function shPost(what, body) {
  if (LAG) await new Promise((r) => setTimeout(r, LAG));
  const r = await fetch(`${BASE}api/shell/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Terminus': '1' }, body: JSON.stringify(body) });
  if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => ({}))).error || String(r.status)), { status: r.status });
}
function shType(bytes) {
  if (!Sh.live) return; // the bar says why; typing blind and having it run later is worse than losing it
  Sh.out.push(bytes);
  if (!Sh.sending) shFlush();
}
const SH_CHUNK = 24 * 1024;
async function shFlush() {
  Sh.sending = true;
  try {
    while (Sh.out.length) {
      // Whatever was typed while the last request was away goes together, in order.
      const v = Sh.v, n = ++Sh.n, parts = [];
      let size = 0;
      while (Sh.out.length && size < SH_CHUNK) {
        let b = Sh.out.shift();
        if (size + b.length > SH_CHUNK) { Sh.out.unshift(b.subarray(SH_CHUNK - size)); b = b.subarray(0, SH_CHUNK - size); }
        parts.push(b); size += b.length;
      }
      let bin = ''; for (const p of parts) for (let i = 0; i < p.length; i += 8192) bin += String.fromCharCode(...p.subarray(i, i + 8192));
      const d = btoa(bin);
      for (let k = 0; ; k++) {
        try { await shPost('input', { v, n, d }); break; }
        catch (e) {
          if (Sh.v !== v) break;                              // reconnected meanwhile: those keys belong to the old view
          if (!e.status && k < 5) { await new Promise((r) => setTimeout(r, 200 * 2 ** k)); continue; } // same number, so it can't be typed twice
          shBar("Those keys didn't reach the shell. Reconnecting…"); shConnect(Sh.name); break;
        }
      }
    }
  } finally { Sh.sending = false; }
}
function shCtrl(on) { Sh.ctrl = on; $('shellpane').querySelector('[data-k=ctrl]').classList.toggle('on', on); }
function shKey(k) {
  if (!Sh.term) return;
  if (k === 'ctrl') return shCtrl(!Sh.ctrl);
  Sh.term.input({ esc: '\x1b', tab: '\t', int: '\x03' }[k] ?? `\x1b${Sh.term.modes.applicationCursorKeysMode ? 'O' : '['}${k}`);
}

// ── Other shells, and ending one ──────────────────────────────────────────────
async function shPicker(anchor) {
  let d;
  try { d = await api('api/shell'); } catch (e) { return shBar(`Couldn't list the shells: ${esc(e.message)}`); }
  const here = shProject();
  const rows = d.shells.map((s) => `<button class="pop-item${s.name === Sh.name ? ' cur' : ''}" data-shell="${esc(s.name)}"><b>${esc(s.name)}</b><span class="pop-desc">${esc(s.path)}${/^-?(zsh|bash)$/.test(s.command) ? '' : ' · ' + esc(s.command)}</span>${s.name === Sh.name ? '<span class="tick">✓</span>' : ''}</button>`).join('');
  openPopover(anchor, `<div class="pop-head">Shells on the Mini</div>${rows || '<div class="pop-note">None open.</div>'}
    <div class="pop-foot"><button class="btn sm" data-new>New in ${esc(here?.name ?? d.home)}</button></div>`, (pop) => {
    for (const b of pop.querySelectorAll('[data-shell]')) b.onclick = () => { closePopover(); shBar(''); shConnect(b.dataset.shell); Sh.term?.focus(); };
    pop.querySelector('[data-new]').onclick = () => { closePopover(); shBar(''); openShell({ fresh: true }); };
  }, 'shell');
}
async function shEnd() {
  const name = Sh.name; if (!name) return hideShell();
  const go = (force) => api('api/shell/end', { name, force });
  try {
    try { await go(false); }
    catch (e) { if (e.code !== 'busy') throw e; if (!confirm(`${e.message}\n\nEnd ${name} anyway?`)) return Sh.term?.focus(); await go(true); }
    if (Sh.name === name || !Sh.name) { Sh.name = null; hideShell(); }
  } catch (e) { shBar(`Couldn't end it: ${esc(e.message)}`); }
}

// ── Wiring ────────────────────────────────────────────────────────────────────
document.getElementById('go-shell').onclick = toggleShell; // this file loads before app.js, so no $() yet
addEventListener('keydown', (e) => { if (e.ctrlKey && !e.metaKey && !e.altKey && e.code === 'Backquote') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) toggleShell(); } }, true);
// Opening a document or the inspector while the terminal fills the column makes room for it; her choice comes back after.
{
  const s = document.getElementById('shell'), top = () => (s.classList.contains('doc-open') ? 'doc' : s.classList.contains('no-inspector') ? '' : 'insp');
  let was = top();
  new MutationObserver(() => { const now = top(); if (now === was) return; const had = was; was = now; if (Sh.open && Sh.full) shLayout(!(now === 'doc' || (now === 'insp' && !had))); }).observe(s, { attributes: true, attributeFilter: ['class'] });
}
// Where the terminal covers the page (phone, or Full on a tablet), going somewhere uncovers it.
addEventListener('hashchange', () => {
  if (!Sh.open) return;
  if (matchMedia('(max-width: 760px)').matches) hideShell();
  else if (Sh.full && matchMedia('(max-width: 1180px)').matches) shLayout(false);
});
// Phones: stay above the on-screen keyboard.
visualViewport?.addEventListener('resize', () => { const p = $('shellpane'); p.style.setProperty('--sh-vh', visualViewport.height + 'px'); p.style.setProperty('--sh-top', visualViewport.offsetTop + 'px'); });
addEventListener('DOMContentLoaded', () => { if (Sh.open) openShell({ same: true, quiet: true }); });
