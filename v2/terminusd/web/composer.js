// Terminus 2: the composer, rebuilt to stand in for Claude Code's own input.
// - Drafts are kept in this device's storage, so a dropped connection or a reload never loses text.
// - The status bar is Claude Code's (model, effort, context, limits, permission mode, spinner).
// - "/" offers every command, "@" offers files, "!" is shell mode, Shift+Tab cycles the mode.
// - The Terminal drawer shows the pane itself and takes keys, for anything with no native control
//   here (pickers like /model, /config, /resume, rewind ...). It opens by itself when a menu appears.
// Loaded before app.js; uses app.js globals ($, esc, api, convo, current, key, flash) at call time.
'use strict';

// ── Drafts ─────────────────────────────────────────────────────────────────────
const DRAFT = 'terminus.draft.';
const Drafts = {
  get(id) { try { return localStorage.getItem(DRAFT + id) || ''; } catch { return ''; } },
  set(id, text) {
    try {
      if (text && text.trim()) localStorage.setItem(DRAFT + id, text);
      else localStorage.removeItem(DRAFT + id);
    } catch { /* storage full or blocked: nothing else to do */ }
  },
  // Keep storage tidy: drop drafts for sessions that are gone and empty for a week.
  sweep(liveIds) {
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k?.startsWith(DRAFT) && !liveIds.has(k.slice(DRAFT.length)) && !localStorage.getItem(k + '.keep')) {
          const at = Number(localStorage.getItem(k + '.at') || 0);
          if (at && Date.now() - at > 7 * 86400e3) { localStorage.removeItem(k); localStorage.removeItem(k + '.at'); }
        }
      }
    } catch {}
  },
};
let draftTimer = null;
function saveDraftSoon() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraftNow, 200);
}
function saveDraftNow() {
  const ta = $('msg');
  if (!ta || !convo) return;
  Drafts.set(convo.id, ta.value);
  try { localStorage.setItem(DRAFT + convo.id + '.at', String(Date.now())); } catch {}
}
window.addEventListener('beforeunload', saveDraftNow);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveDraftNow(); });

// ── Connection banner ─────────────────────────────────────────────────────────
let offline = false;
function setOnline(ok) {
  if (offline === !ok) return;
  offline = !ok;
  document.documentElement.classList.toggle('offline', offline);
  const b = $('conn');
  if (b) b.hidden = !offline;
}
window.terminusConnection = setOnline; // the desktop app calls this when its own check fails or recovers
window.addEventListener('offline', () => setOnline(false));
window.addEventListener('online', () => setOnline(true));

// ── Status bar ────────────────────────────────────────────────────────────────
const MODE = {
  bypass: { label: 'Bypass', cls: 'm-bypass', tip: 'Bypass permissions: tools run without asking' },
  auto: { label: 'Auto', cls: 'm-auto', tip: 'Auto mode: Claude decides when to ask' },
  manual: { label: 'Manual', cls: 'm-manual', tip: 'Manual: asks before tools' },
  acceptEdits: { label: 'Accept edits', cls: 'm-edits', tip: 'Edits go through without asking' },
  plan: { label: 'Plan', cls: 'm-plan', tip: 'Plan mode: reads and plans, no edits' },
  default: { label: 'Default', cls: 'm-manual', tip: 'Default permissions' },
};
const pctCls = (p) => (p >= 90 ? 'hot' : p >= 70 ? 'warm' : p >= 50 ? 'mid' : 'ok');
function countdown(epochSec) {
  if (!epochSec) return '';
  const m = Math.round((epochSec * 1000 - Date.now()) / 60000);
  if (m <= 0) return 'now';
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${mm}m` : `${mm}m`;
}
const dur = (ms) => { const m = Math.floor((ms || 0) / 60000); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };
const eta = (min) => (min == null ? '' : min >= 60 ? `~${Math.floor(min / 60)}h ${min % 60}m` : min > 0 ? `~${min}m` : 'soon');
function meter(p) { const n = Math.max(0, Math.min(10, Math.round(p / 10))); return `<span class="meter ${pctCls(p)}"><i style="width:${n * 10}%"></i></span>`; }

function renderStatus() {
  const el = $('statusbar'); if (!el || !convo) return;
  const st = convo.status, ch = convo.chrome;
  const parts = [];
  if (ch?.mode) {
    const m = MODE[ch.mode.id] || { label: ch.mode.label, cls: 'm-manual', tip: ch.mode.label };
    parts.push(`<button class="sb-chip mode ${m.cls}" data-act="mode" title="${esc(m.tip)} · click or Shift+Tab to cycle">${ch.mode.id === 'plan' ? '⏸' : '⏵⏵'} ${esc(m.label)}</button>`);
  }
  if (st?.model) parts.push(`<button class="sb-chip" data-act="model" title="Switch model (/model)">${esc(st.model)}${st.effort ? ` <span class="dim">· ${esc(st.effort)}</span>` : ''}${st.fast ? ' ⚡' : ''}</button>`);
  if (st?.ctx) parts.push(`<span class="sb-item" title="Context used: ${st.ctx.tokens.toLocaleString()} of ${st.ctx.size.toLocaleString()} tokens${st.ctx.etaMin != null ? ' · full in ' + eta(st.ctx.etaMin) + ' at this rate' : ''}">ctx ${meter(st.ctx.pct)} <b class="${pctCls(st.ctx.pct)}">${st.ctx.pct}%</b>${st.ctx.over200k ? ' <span class="warmtxt">200k+</span>' : ''}${st.ctx.etaMin != null ? ` <span class="dim">cmp ${eta(st.ctx.etaMin)}</span>` : ''}</span>`);
  const L = st?.limits || {};
  const lim = [['5h', L.five], ['7d', L.seven]].filter(([, v]) => v).map(([k, v]) => `<span title="${k} usage limit · resets in ${countdown(v.resetsAt)}">${k} <b class="${pctCls(v.pct)}">${v.pct}%</b><span class="dim"> ${countdown(v.resetsAt)}</span></span>`);
  if (lim.length) parts.push(`<span class="sb-item limits">${lim.join('<span class="sep">·</span>')}</span>`);
  if (st?.cost) parts.push(`<span class="sb-item dim" title="Session time · lines added/removed">${dur(st.cost.ms)} · <span class="add">+${st.cost.added}</span>/<span class="del">−${st.cost.removed}</span></span>`);
  if (ch?.notice) parts.push(`<span class="sb-item notice" title="From Claude Code">${esc(ch.notice)}</span>`);
  const stale = st && Date.now() - st.at > 10 * 60e3 && convo.session?.state !== 'working';
  el.innerHTML = `<div class="sb-left">${parts.join('')}${stale ? '<span class="sb-item dim" title="Claude Code redraws its status line when something happens">as of ' + esc(ago(new Date(st.at).toISOString())) + '</span>' : ''}</div>
    <div class="sb-right"><button class="sb-chip termbtn ${termOpen ? 'on' : ''}" data-act="term" title="Show the terminal itself (keys go straight to it)">⌨ Terminal</button></div>`;
  for (const b of el.querySelectorAll('[data-act]')) b.onclick = () => statusAct(b.dataset.act);

  // What Claude Code is doing right now, and anything sitting in its own input box.
  const live = $('livebar');
  if (live) {
    let h = '';
    if (ch?.spinner && convo.session?.state === 'working') h += `<span class="spin-txt"><span class="spinner"></span>${esc(ch.spinner)}</span>`;
    if (ch?.input?.text) h += `<span class="boxwarn">The terminal's input box has text: <code>${esc(ch.input.text.length > 80 ? ch.input.text.slice(0, 79) + '…' : ch.input.text)}</code>
      <button class="btn sm ghost" data-box="pull">Move it here</button><button class="btn sm ghost" data-box="clear">Clear it</button></span>`;
    else if (ch?.input?.suggestion && !$('msg')?.value && convo.session?.state === 'idle') h += `<span class="suggest" title="Claude Code's suggested next prompt">Suggested: <code>${esc(ch.input.suggestion.slice(0, 100))}</code><button class="btn sm ghost" data-box="suggest">Use it</button></span>`;
    else if (ch?.input?.shell) h += `<span class="boxwarn">The terminal is in shell mode (!). Messages will leave it first unless they start with !.</span>`;
    live.innerHTML = h; live.hidden = !h;
    for (const b of live.querySelectorAll('[data-box]')) b.onclick = () => boxAct(b.dataset.box);
  }
  // A menu has the keyboard (and it isn't a question the prompt card already handles): open the terminal.
  const picker = !!ch?.picker && convo.session?.state !== 'waiting';
  if (picker && !convo.pickerSeen) { convo.pickerSeen = true; if (!termOpen) openTerm(true); }
  if (!picker && convo.pickerSeen) { convo.pickerSeen = false; if (termAuto) closeTerm(); }
  const ta = $('msg'); if (ta) ta.closest('.composer')?.classList.toggle('blocked', picker);
}

async function statusAct(a) {
  if (a === 'mode') return key('BTab');
  if (a === 'model') return sendCommand('/model');
  if (a === 'term') return termOpen ? closeTerm() : openTerm(false);
}

async function boxAct(a) {
  const ch = convo?.chrome;
  if (a === 'suggest' && ch?.input?.suggestion) { const ta = $('msg'); ta.value = ch.input.suggestion; autosize(); saveDraftNow(); ta.focus(); return; }
  if (!ch?.input?.text) return;
  const lines = ch.input.text.split('\n').length;
  const keys = [];
  for (let i = 0; i < lines; i++) keys.push({ k: 'C-e' }, { k: 'C-u' }, { k: 'BSpace' });
  if (a === 'pull') {
    const ta = $('msg');
    ta.value = ta.value ? ta.value.replace(/\s*$/, '\n') + ch.input.text : ch.input.text;
    autosize(); saveDraftNow();
  }
  try { await api(`api/session/${convo.id}/keys`, { keys }); setTimeout(loadConvo, 300); }
  catch (e) { flash(`Didn't reach the session: ${e.message}`); }
}

/** Run a slash command; if it opens a menu, the terminal drawer follows it. */
async function sendCommand(cmd) {
  try {
    await api(`api/session/${convo.id}/send`, { text: cmd });
    flash(`Sent ${cmd}`, true);
    setTimeout(loadConvo, 500);
  } catch (e) { onSendError(e, cmd); }
}

function onSendError(e, text, retry) {
  if (e.code === 'box-has-text') {
    if (confirm(`The terminal's own input box already has:\n\n${e.boxText}\n\nReplace it with your message? (Cancel keeps both as they are.)`)) return retry?.(true);
    return flash('Not sent. Use "Move it here" to bring that text into this box.');
  }
  if (e.code === 'picker') { openTerm(true); return flash('A menu is open in the terminal. Finish it there, then send.'); }
  flash(`Not sent: ${e.message}${offline ? ' (offline; your text is saved here)' : ''}`);
}

// ── Palette: "/" commands and "@" files ───────────────────────────────────────
const pal = { open: false, kind: '', items: [], sel: 0, token: null, cmds: null, cmdsFor: null, fileTimer: null, fileQ: null };

async function loadCommands() {
  if (pal.cmds && pal.cmdsFor === convo?.id) return pal.cmds;
  try { const d = await api(`api/session/${convo.id}/commands`); pal.cmds = d.commands; pal.cmdsFor = convo.id; } catch { pal.cmds = pal.cmds || []; }
  return pal.cmds;
}

function caretToken(ta) {
  const before = ta.value.slice(0, ta.selectionStart);
  if (/^\/[^\s]*$/.test(before) && !ta.value.slice(ta.selectionStart).includes('\n')) return { kind: '/', q: before.slice(1), start: 0, end: ta.selectionStart };
  const m = before.match(/(^|\s)@([^\s@"]*)$/);
  if (m) return { kind: '@', q: m[2], start: before.length - m[2].length - 1, end: ta.selectionStart };
  return null;
}

async function updatePalette() {
  const ta = $('msg'); if (!ta) return;
  const tok = caretToken(ta);
  if (!tok) return closePalette();
  pal.token = tok;
  if (tok.kind === '/') {
    const cmds = await loadCommands();
    const q = tok.q.toLowerCase();
    const scored = cmds.map((c) => {
      const n = c.name.toLowerCase();
      const s = !q ? 1 : n.startsWith(q) ? 4 : n.split(/[-:]/).some((w) => w.startsWith(q)) ? 3 : n.includes(q) ? 2 : c.desc.toLowerCase().includes(q) ? 1 : 0;
      return { c, s };
    }).filter((x) => x.s > 0);
    if (q) scored.sort((a, b) => b.s - a.s || a.c.name.length - b.c.name.length);
    showPalette('/', scored.slice(0, 60).map(({ c }) => ({ label: '/' + c.name, desc: c.desc, tag: c.kind === 'built-in' ? '' : c.kind, insert: '/' + c.name })));
  } else {
    clearTimeout(pal.fileTimer);
    pal.fileTimer = setTimeout(async () => {
      const q = tok.q; pal.fileQ = q;
      try {
        const d = await api(`api/session/${convo.id}/files?q=${encodeURIComponent(q)}`);
        if (pal.fileQ !== q || !caretToken(ta)) return;
        showPalette('@', d.files.map((f) => ({ label: f.path, desc: '', insert: f.insert })));
      } catch { closePalette(); }
    }, 120);
  }
}

function showPalette(kind, items) {
  const el = $('palette'); if (!el) return;
  if (!items.length) return closePalette();
  pal.open = true; pal.kind = kind; pal.items = items; pal.sel = Math.min(pal.sel, items.length - 1);
  el.hidden = false;
  el.innerHTML = `<div class="pal-head">${kind === '/' ? 'Commands' : 'Files in the repo'}<span>↑↓ choose · Tab ${kind === '/' ? 'fill in · Enter run' : 'or Enter insert'} · Esc close</span></div>` +
    items.map((it, i) => `<div class="pal-item ${i === pal.sel ? 'sel' : ''}" data-i="${i}"><span class="pal-label">${esc(it.label)}</span>${it.tag ? `<span class="pal-tag">${esc(it.tag)}</span>` : ''}<span class="pal-desc">${esc(it.desc)}</span></div>`).join('');
  for (const row of el.querySelectorAll('.pal-item')) {
    row.onmousedown = (e) => { e.preventDefault(); pal.sel = Number(row.dataset.i); choose(false); };
  }
  el.querySelector('.pal-item.sel')?.scrollIntoView({ block: 'nearest' });
}
function closePalette() { pal.open = false; pal.items = []; pal.sel = 0; const el = $('palette'); if (el) { el.hidden = true; el.innerHTML = ''; } }

/** Put the chosen item in the box. For a command with Enter, run it straight away (as Claude Code does). */
function choose(run) {
  const ta = $('msg'); const it = pal.items[pal.sel]; const tok = pal.token;
  if (!ta || !it || !tok) return;
  const after = ta.value.slice(tok.end);
  const ins = it.insert + (after.startsWith(' ') ? '' : ' ');
  ta.value = ta.value.slice(0, tok.start) + ins + after;
  const pos = tok.start + ins.length;
  ta.setSelectionRange(pos, pos);
  closePalette(); autosize(); saveDraftNow();
  if (run && pal.kind === '/') submit();
}

// ── History (↑/↓ like Claude Code: this session's messages, then this device's) ─
function historyList() {
  const mine = [];
  for (const n of document.querySelectorAll('#chat .msg-user')) mine.push(n.textContent);
  const all = [...history.filter((h) => !mine.includes(h)), ...mine];
  return all.filter((x, i) => x && all.lastIndexOf(x) === i);
}
const hist = { i: -1, list: [], stash: '' };

// ── Keys in the box ───────────────────────────────────────────────────────────
let lastEsc = 0;
function composerKeydown(e) {
  const ta = $('msg');
  if (pal.open) {
    if (e.key === 'ArrowDown' || (e.key === 'n' && e.ctrlKey)) { e.preventDefault(); pal.sel = (pal.sel + 1) % pal.items.length; showPalette(pal.kind, pal.items); return; }
    if (e.key === 'ArrowUp' || (e.key === 'p' && e.ctrlKey)) { e.preventDefault(); pal.sel = (pal.sel - 1 + pal.items.length) % pal.items.length; showPalette(pal.kind, pal.items); return; }
    if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); choose(false); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); choose(pal.kind === '/'); return; }
    if (e.key === 'Escape') { e.preventDefault(); closePalette(); return; }
  }
  if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); key('BTab'); return; }            // cycle permission mode
  if (e.altKey && (e.code === 'KeyP')) { e.preventDefault(); sendCommand('/model'); return; } // opt+p: switch model
  if (e.altKey && (e.code === 'KeyO')) { e.preventDefault(); sendCommand('/fast'); return; }  // opt+o: fast mode
  const touch = matchMedia('(pointer: coarse)').matches;
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.isComposing && !touch) { e.preventDefault(); submit(); return; }
  if (e.key === 'ArrowUp' && ta.selectionStart === 0 && ta.selectionEnd === 0 || (e.key === 'ArrowUp' && !ta.value)) {
    const list = historyList(); if (!list.length) return;
    e.preventDefault();
    if (hist.i === -1) { hist.list = list; hist.stash = ta.value; hist.i = list.length; }
    hist.i = Math.max(0, hist.i - 1); ta.value = hist.list[hist.i]; autosize(); ta.setSelectionRange(0, 0);
    return;
  }
  if (e.key === 'ArrowDown' && hist.i !== -1 && ta.selectionStart === ta.value.length) {
    e.preventDefault();
    hist.i++;
    if (hist.i >= hist.list.length) { ta.value = hist.stash; hist.i = -1; } else ta.value = hist.list[hist.i];
    autosize(); return;
  }
  if (e.key === 'Escape') {
    if (ta.value) return; // Esc doesn't wipe your text here; Claude Code's "Esc Esc clears" isn't worth a lost draft
    e.preventDefault();
    const now = Date.now();
    if (now - lastEsc < 700) { key('Escape'); openTerm(true); lastEsc = 0; flash('Esc Esc: rewind menu in the terminal', true); }
    else { key('Escape'); lastEsc = now; }
  }
}

function composerInput() {
  const ta = $('msg');
  autosize(); saveDraftSoon(); hist.i = -1;
  ta.closest('.composer')?.classList.toggle('shell', ta.value.startsWith('!'));
  updatePalette();
}

// ── Terminal drawer ───────────────────────────────────────────────────────────
let termOpen = false, termAuto = false, termTimer = null, termBusy = false, keyQueue = [], keyTimer = null;
function openTerm(auto) {
  const el = $('term'); if (!el || !convo) return;
  termOpen = true; termAuto = !!auto;
  el.hidden = false;
  el.innerHTML = `<div class="term-head"><b>Terminal</b><span class="dim">${esc(convo.session?.tmux || '')} · keys you type here go straight to Claude Code</span>
    <span class="term-keys">${[['Esc', 'Escape'], ['↑', 'Up'], ['↓', 'Down'], ['←', 'Left'], ['→', 'Right'], ['Tab', 'Tab'], ['⇧Tab', 'BTab'], ['Space', 'Space'], ['Enter', 'Enter'], ['^C', 'C-c']]
      .map(([l, k]) => `<button class="btn sm ghost" data-tk="${k}">${l}</button>`).join('')}</span>
    <button class="icon-btn sm" id="term-close" title="Close (the session keeps running)">✕</button></div>
    <div class="term-screen" id="term-screen" tabindex="0"><pre id="term-pre">Loading…</pre></div>`;
  $('term-close').onclick = () => closeTerm();
  for (const b of el.querySelectorAll('[data-tk]')) b.onclick = () => { queueKey({ k: b.dataset.tk }); $('term-screen').focus(); };
  const scr = $('term-screen');
  scr.addEventListener('keydown', termKeydown);
  scr.addEventListener('paste', (e) => { e.preventDefault(); const t = e.clipboardData.getData('text'); if (t) queueKey({ t }); });
  renderStatus();
  pollTerm();
  clearInterval(termTimer); termTimer = setInterval(pollTerm, 450);
  if (auto) setTimeout(() => scr.focus(), 50);
}
function closeTerm() {
  termOpen = false; termAuto = false; clearInterval(termTimer);
  const el = $('term'); if (el) { el.hidden = true; el.innerHTML = ''; }
  renderStatus(); $('msg')?.focus();
}
async function pollTerm() {
  if (!termOpen || termBusy || !convo || document.hidden) return;
  termBusy = true;
  try {
    const d = await api(`api/session/${convo.id}/screen`);
    const pre = $('term-pre'); if (!pre) return;
    pre.innerHTML = d.rows.join('\n');
    fitTerm(d.rows);
    setOnline(true);
  } catch (e) { if (!e.status) setOnline(false); }
  finally { termBusy = false; }
}
function fitTerm() {
  const scr = $('term-screen'), pre = $('term-pre'); if (!scr || !pre) return;
  const cols = Math.max(80, ...pre.textContent.split('\n').map((l) => l.replace(/\s+$/, '').length));
  const px = Math.max(11, Math.min(13, (scr.clientWidth - 24) / (cols * 0.6))); // below 11px it's unreadable; scroll sideways instead
  pre.style.fontSize = px.toFixed(1) + 'px';
  scr.scrollTop = scr.scrollHeight;
}
const NAMED = { Enter: 'Enter', Backspace: 'BSpace', Delete: 'DC', Tab: 'Tab', Escape: 'Escape', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End', PageUp: 'PPage', PageDown: 'NPage' };
function termKeydown(e) {
  if (e.metaKey) return; // leave ⌘ shortcuts to the app (⌘R, ⌘C ...)
  let k = null;
  if (e.key === 'Tab' && e.shiftKey) k = { k: 'BTab' };
  else if (e.key === 'Enter' && (e.shiftKey || e.altKey)) k = { k: 'M-Enter' };
  else if (NAMED[e.key]) k = { k: NAMED[e.key] };
  else if (e.ctrlKey && /^[a-y]$/i.test(e.key)) k = { k: 'C-' + e.key.toLowerCase() };
  else if (e.altKey && /^Key[POT]$/.test(e.code)) k = { k: 'M-' + e.code.slice(3).toLowerCase() };
  else if (e.key === ' ') k = { k: 'Space' };
  else if (e.key.length === 1 && !e.ctrlKey && !e.altKey) k = { t: e.key };
  if (!k) return;
  e.preventDefault();
  queueKey(k);
}
function queueKey(k) {
  const last = keyQueue[keyQueue.length - 1];
  if (k.t && last?.t) last.t += k.t; else keyQueue.push(k);
  clearTimeout(keyTimer);
  keyTimer = setTimeout(flushKeys, 25);
}
async function flushKeys() {
  if (!keyQueue.length || !convo) return;
  const keys = keyQueue; keyQueue = [];
  try { await api(`api/session/${convo.id}/keys`, { keys }); setTimeout(pollTerm, 120); }
  catch (e) { flash(`Keys didn't reach the session: ${e.message}`); }
}

// ── Wiring, called from app.js when a conversation opens ──────────────────────
function composerHTML(s) {
  return `<div class="composer-wrap">
    <div id="conn" class="conn" hidden>Can't reach the host right now. What you type is saved on this device and will be here when it's back.</div>
    <div id="term" class="term" hidden></div>
    <div id="prompt"></div>
    <div id="pending-note" class="pending-note" hidden></div>
    <div id="livebar" class="livebar" hidden></div>
    <div class="composer-box">
      <div id="palette" class="palette" hidden></div>
      <form class="composer" id="composer">
        <textarea id="msg" rows="1" placeholder="Message ${esc(s?.agent ?? 'the agent')}…" autocomplete="off" spellcheck="true"></textarea>
        <button type="button" class="btn ghost" id="stop" title="Interrupt (Esc)">Stop</button>
        <button type="submit" class="btn" id="send">Send</button>
      </form>
      <div class="statusbar" id="statusbar"></div>
    </div>
    <div class="composer-hint" id="hint"></div>
  </div>`;
}

function bindComposer() {
  const ta = $('msg');
  ta.value = Drafts.get(current) || drafts[current] || '';
  ta.closest('.composer')?.classList.toggle('shell', ta.value.startsWith('!'));
  termOpen = false; termAuto = false; clearInterval(termTimer); closePalette();
  autosize();
  ta.addEventListener('input', composerInput);
  ta.addEventListener('keydown', composerKeydown);
  ta.addEventListener('blur', () => setTimeout(closePalette, 150));
  ta.addEventListener('click', () => { if (pal.open) updatePalette(); });
  $('composer').onsubmit = (e) => { e.preventDefault(); submit(); };
  $('stop').onclick = () => key('Escape');
  $('hint').textContent = matchMedia('(pointer: coarse)').matches ? '' : '/ commands · @ files · ! shell · ⇧Tab mode · ↑ history · Esc stops · Esc Esc rewind · ⌥P model';
  renderStatus();
}
