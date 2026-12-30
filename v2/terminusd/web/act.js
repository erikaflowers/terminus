// Terminus 2: how the app behaves between a click and Claude Code's answer.
//
// Terminus is a window onto a terminal on another machine. Every action makes a round trip
// (network → terminusd → tmux → Claude Code redraws → next poll), so for a moment the screen shows
// the old state. Without care that moment produces double clicks, stacked keystrokes and buttons
// that move under the cursor. The rules, used by every control:
//
//  1. Each action has a key (e.g. "<session>:mode"). While it runs, the same key can't start again:
//     a repeat click is absorbed (with a small nudge), never queued blind.
//  2. Two phases are shown: "traversing" (the request is on its way) and "settling" (the host said
//     OK and we're waiting to *see* the new state in a poll). The control stays locked through both.
//  3. Pessimistic by default: a control shows the new state only once it's been read back from
//     Claude Code. Optimistic only for things that live in this app (drafts, views, the palette).
//  4. Intent, not keystrokes, for cycling controls: clicking the mode chip five times means "go to the
//     mode five steps on", and the host walks there and reports where it landed.
//  5. Settling polls faster, then gives up after a timeout and says so (it never spins forever).
//  6. Renders that run on every poll replace HTML only when it changed (setHTML), so nothing is
//     swapped out from under a click.
//  7. The connection is measured on every poll: round-trip time and staleness are always visible.
'use strict';

// ── Stable rendering ─────────────────────────────────────────────────────────
/** Replace el's HTML only if it changed. Returns true when it did (so callers rebind handlers). */
function setHTML(el, html) {
  if (!el) return false;
  if (el._html === html) return false;
  el.innerHTML = html; el._html = html;
  return true;
}

// ── Connection: round trip and staleness ──────────────────────────────────────
const Net = { rtt: null, lastOk: 0, fails: 0, samples: [] };
function noteRtt(ms) {
  Net.rtt = Net.rtt == null ? ms : Net.rtt * 0.7 + ms * 0.3;
  Net.samples.push(ms); if (Net.samples.length > 30) Net.samples.shift();
  Net.lastOk = Date.now(); Net.fails = 0;
  renderNet();
}
function noteFail() { Net.fails++; renderNet(); }
function netState() {
  const age = Net.lastOk ? Date.now() - Net.lastOk : Infinity;
  if (Net.fails >= 2 && age > 4000) return 'down';
  if (age > 5000) return 'stale';
  if (Net.rtt > 900) return 'slow';
  if (Net.rtt > 300) return 'fair';
  return 'good';
}
function renderNet() {
  const el = document.getElementById('net'); if (!el) return;
  const st = netState();
  const ms = Net.rtt == null ? '…' : Net.rtt >= 1000 ? (Net.rtt / 1000).toFixed(1) + ' s' : Math.round(Net.rtt) + ' ms';
  const live = typeof Feed !== 'undefined' && Feed.live;
  const label = { good: ms, fair: ms, slow: `slow · ${ms}`, stale: 'catching up…', down: 'offline' }[st] + (live && st !== 'down' ? ' · live' : '');
  const worst = Net.samples.length ? Math.max(...Net.samples) : 0;
  setHTML(el, `<span class="net-dot ${st}"></span>${label}`);
  el.title = `Round trip to the host: ${ms} average, ${Math.round(worst)} ms worst of the last ${Net.samples.length} checks.` +
    (st === 'stale' ? ' No answer for a few seconds; what you see may be out of date.' : '') +
    (live ? ' Live: Claude Code tells Terminus the moment something happens.' : ' Not live: updates come every few seconds.');
  document.documentElement.dataset.net = st;
}
setInterval(renderNet, 1000);

// ── Actions ───────────────────────────────────────────────────────────────────
const Act = {
  runs: new Map(),          // key -> { label, phase: 'traversing'|'settling', t0 }
  listeners: new Set(),
  phase(key) { return this.runs.get(key)?.phase || null; },
  busy(key) { return this.runs.has(key); },
  any() { return this.runs.size > 0; },
  settling() { for (const r of this.runs.values()) if (r.phase === 'settling') return true; return false; },
  set(key, v) { if (v) this.runs.set(key, v); else this.runs.delete(key); this.changed(); },
  changed() { renderTraverse(); for (const f of this.listeners) { try { f(); } catch (e) { console.error(e); } } },
  /** class string for a control bound to this key */
  cls(key) { const p = this.phase(key); return p ? ` is-${p}` : ''; },
};

/**
 * Run an action under a lock.
 *  key      lock name; a second call while running is absorbed
 *  fn       does the request; its result is passed to settle()
 *  opts.label    shown in the traversal bar tooltip
 *  opts.settle   (result) => boolean: true once the new state is visible in a poll
 *  opts.settleMs how long to wait for that (default 5 s); then it unlocks and opts.onTimeout runs
 *  opts.el       element to nudge when a repeat is absorbed
 */
async function act(key, fn, opts = {}) {
  if (Act.busy(key)) { nudge(opts.el); return { absorbed: true }; }
  Act.set(key, { label: opts.label || key, phase: 'traversing', t0: Date.now() });
  try {
    const r = await fn();
    if (opts.settle && !(await until(() => opts.settle(r), opts.settleMs ?? 5000, key))) opts.onTimeout?.(r);
    return r;
  } catch (e) {
    nudge(opts.el, true);
    throw e;
  } finally { Act.set(key, null); }
}

/** Wait until pred() is true, polling the conversation faster meanwhile. */
async function until(pred, ms, key) {
  if (key && Act.runs.has(key)) { Act.runs.get(key).phase = 'settling'; Act.changed(); }
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (pred()) return true; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  try { return !!pred(); } catch { return false; }
}

function nudge(el, bad) {
  if (!el?.classList) return;
  el.classList.remove('nudge', 'nudge-bad'); void el.offsetWidth;
  el.classList.add(bad ? 'nudge-bad' : 'nudge');
}

// The hairline under the top bar: shown only when something has been on its way for >150 ms, so
// fast actions don't flicker it. Settling shows as a slower, softer sweep.
let traverseTimer = null;
function renderTraverse() {
  const el = document.getElementById('traverse'); if (!el) return;
  clearTimeout(traverseTimer);
  if (!Act.any()) { el.className = 'traverse'; el.title = ''; return; }
  const labels = [...Act.runs.values()].map((r) => `${r.label} (${r.phase === 'settling' ? 'waiting for Claude Code' : 'on its way'})`);
  el.title = labels.join(' · ');
  const oldest = Math.min(...[...Act.runs.values()].map((r) => r.t0));
  const show = () => { if (Act.any()) el.className = 'traverse on' + (Act.settling() ? ' settling' : ''); };
  const wait = 150 - (Date.now() - oldest);
  if (wait > 0) traverseTimer = setTimeout(show, wait); else show();
}

// ── Popover (mode and model menus) ───────────────────────────────────────────
let popoverFor = null;
function openPopover(anchor, html, bind, id) {
  closePopover();
  const pop = document.createElement('div');
  pop.className = 'popover'; pop.id = 'popover'; popoverFor = id || null;
  pop.innerHTML = html;
  document.body.appendChild(pop);
  placePopover(pop, anchor);
  bind?.(pop);
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  return pop;
}
function placePopover(pop, anchor) {
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight;
  pop.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + 'px';
  pop.style.top = (r.top - h - 8 > 8 ? r.top - h - 8 : r.bottom + 8) + 'px';
}
function outside(e) { if (!e.target.closest('#popover') && !e.target.closest('[data-pop]')) closePopover(); }
function closePopover() {
  document.getElementById('popover')?.remove(); popoverFor = null;
  document.removeEventListener('pointerdown', outside, true);
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.getElementById('popover')) { e.stopPropagation(); closePopover(); } }, true);
