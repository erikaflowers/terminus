// Terminus 2: the Factory. One page for everything across the Mini that's waiting on Allison
// (questions on screen, agents whose turn ended asking her something, finished work, open PRs),
// what's in flight, and what's queued for the crew on the project cards.
//
// Round-trip rules from act.js apply: answers and replies lock their item and stay locked until the
// next poll shows the item changed. "Later" and "Seen" are app-local (optimistic): they hide an item
// until something new happens in it.
'use strict';

let fx = null;                 // last /api/factory answer
let fxBusy = false, fxLastPoll = 0;
const fxOpen = new Set();      // items expanded to show the whole message
const fxArmed = {};            // two-step buttons: key -> expiry
let fxShowSnoozed = false;
const BOARD_URL = 'https://julians-mac-mini.taila3dc77.ts.net:7840/board';
const SNOOZE = 'terminus.snooze';
const snoozed = () => { try { return JSON.parse(localStorage.getItem(SNOOZE) || '{}'); } catch { return {}; } };
function snooze(k, on) {
  const s = snoozed();
  if (on) s[k] = Date.now(); else delete s[k];
  for (const [x, t] of Object.entries(s)) if (Date.now() - t > 14 * 86400e3) delete s[x]; // tidy
  try { localStorage.setItem(SNOOZE, JSON.stringify(s)); } catch {}
}

async function loadFactory() {
  if (fxBusy) return;
  fxBusy = true;
  try {
    const t0 = performance.now();
    const d = await api('api/factory' + (loadFactory.first ? '' : '?fresh'));
    loadFactory.first = true;
    if (t0 < (Act.lastWrite || 0) && fx) { fxLastPoll = 0; return; } // started before an action: stale
    fx = d; setOnline(true);
    if (view === 'factory') renderFactory();
    if (view === 'agents') renderAgents();
    renderNav();
  } catch (e) { if (!e.status) setOnline(false); }
  finally { fxBusy = false; }
}
setInterval(() => {
  if (document.hidden) return;
  // Off the Factory, still refresh now and then so the sidebar's count stays right.
  const every = view !== 'factory' ? 15000 : Act.settling() ? 400 : Feed.live ? 5000 : 2000;
  if (Date.now() - fxLastPoll >= every) { fxLastPoll = Date.now(); loadFactory(); }
}, 200);

const mins = (iso) => (iso ? (Date.now() - Date.parse(iso)) / 60000 : 0);
function waited(iso) {
  const m = mins(iso);
  if (m < 1) return 'just now';
  if (m < 60) return `${Math.round(m)} min`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h`;
  return `${Math.round(m / 1440)} d`;
}
const itemKey = (x) => (x.kind === 'pr' ? `pr:${x.url}` : `${x.kind === 'prompt' ? 'p' : 't'}:${x.id}`);
const snoozeKey = (x) => `${itemKey(x)}@${x.kind === 'pr' ? x.updatedAt : x.since}`;
const RANK = { prompt: 0, ask: 1, pr: 2, done: 3 };
const PR_FRESH = 14 * 86400e3;   // older PRs are debt, listed on the side, not decisions
const freshPR = (p) => !p.draft && (p.owner || Date.now() - Date.parse(p.updatedAt) < PR_FRESH);

function queue() {
  if (!fx) return { items: [], hidden: 0 };
  const all = [...fx.decisions, ...fx.prs.filter(freshPR)];
  const sn = snoozed();
  const items = all.filter((x) => fxShowSnoozed || !sn[snoozeKey(x)]);
  // Blocked agents first, then questions, PRs, finished work. Longest wait first inside each.
  items.sort((a, b) => RANK[a.kind] - RANK[b.kind] || Date.parse(a.since || 0) - Date.parse(b.since || 0));
  return { items, hidden: all.length - all.filter((x) => !sn[snoozeKey(x)]).length };
}

// ── Page ──────────────────────────────────────────────────────────────────────
function renderFactory() {
  $('topnav').innerHTML = `${HOME_BTN}<div class="who"><h1>Factory</h1><div class="sub">${esc(fx?.host ?? host?.host ?? '')} · everything waiting on you, in flight and queued</div></div><a class="btn sm ghost fx-nav" href="#map">Map</a><a class="btn sm ghost fx-nav" href="#projects">Projects</a><button class="btn sm ghost fx-nav" onclick="toggleShell()">Terminal</button><button class="btn sm ghost wide-only" onclick="openShutdown()" title="Run the shutdown protocol on several agents">⏻ Shutdown…</button><button class="btn" onclick="openLauncher()">＋ New</button>`;
  let root = document.querySelector('#center > .fx');
  if (!root) {
    $('center').innerHTML = `<div class="fx"><div class="fx-dials" id="fx-dials"></div><div class="fx-cols">
      <section class="fx-main"><div class="fx-h"><h2>Waiting on you</h2><span id="fx-snz"></span></div><div id="fx-queue"></div></section>
      <aside class="fx-side"><h2>In flight</h2><div id="fx-flight"></div><h2>Crew queue <span class="ts">card inboxes</span></h2><div id="fx-asks"></div><h2>Gone quiet <span class="ts">idle 2 days or more</span></h2><div id="fx-quiet"></div><h2>Old PRs <span class="ts">no activity in 2 weeks</span></h2><div id="fx-oldprs"></div></aside>
    </div></div>`;
    root = document.querySelector('#center > .fx');
  }
  if (!fx) { setHTML($('fx-queue'), '<p class="empty">Reading the floor…</p>'); return; }
  renderDials(); renderQueue(); renderSide();
}

function renderDials() {
  const q = queue().items;
  const oldest = q.filter((x) => x.kind !== 'pr').reduce((m, x) => Math.max(m, mins(x.since)), 0);
  const failing = fx.prs.filter((p) => p.checks === 'fail').length;
  const L = fx.dials.limits;
  const dial = (n, label, sub, cls = '') => `<div class="fx-dial ${cls}"><b>${n}</b><span>${label}</span>${sub ? `<i>${sub}</i>` : ''}</div>`;
  const pct = (x) => (x ? `${x.pct}%` : '—');
  setHTML($('fx-dials'),
    dial(q.length, 'waiting on you', oldest ? `oldest ${waited(new Date(Date.now() - oldest * 60000).toISOString())}` : 'all clear', q.length ? 'hot' : 'ok') +
    dial(fx.inflight.length, 'in flight', (() => { const n = fx.inflight.reduce((k, s) => k + running(s).length, 0); return (n ? `+${n} on missions · ` : '') + (fx.inflight.length ? fx.inflight.map((s) => s.agent).join(', ') : 'nobody working'); })(), fx.inflight.length ? 'live' : '') +
    dial(fx.prs.length, 'open PRs', fx.prsError || `${fx.prs.filter((p) => !freshPR(p)).length} older than 2 weeks` + (failing ? ` · ${failing} failing` : ''), failing ? 'warn' : '') +
    dial(fx.asks.length, 'crew asks', `on ${new Set(fx.asks.map((a) => a.card)).size} cards`) +
    dial('$' + (fx.dials.spend ?? 0).toFixed(2), 'live sessions', 'spend so far') +
    (L?.five ? dial(pct(L.five), '5-hour limit', L.seven ? `${pct(L.seven)} of the week` : '', L.five.pct >= 80 ? 'warn' : '')
      : dial(pct(L?.seven), 'weekly limit', L ? 'no 5-hour window open' : 'no reading yet', L?.seven?.pct >= 80 ? 'warn' : '')));
}

function renderQueue() {
  const { items, hidden } = queue();
  setHTML($('fx-snz'), hidden || fxShowSnoozed ? `<button class="linkish" id="fx-snz-t">${fxShowSnoozed ? 'Hide' : 'Show'} ${hidden} set aside</button>` : '');
  const t = $('fx-snz-t'); if (t) t.onclick = () => { fxShowSnoozed = !fxShowSnoozed; renderFactory(); };
  const box = $('fx-queue');
  if (!items.length) { setHTML(box, `<div class="fx-clear">Nothing's waiting on you. The floor's running on its own.</div>`); return; }
  if (box.querySelector('.fx-clear')) { box.innerHTML = ''; box._html = null; }
  // Keyed: each item keeps its element (and its reply box) across polls; only its content updates.
  const keep = new Map([...box.children].map((el) => [el.dataset.key, el]));
  let prev = null;
  for (const x of items) {
    const k = itemKey(x);
    let el = keep.get(k);
    if (!el) {
      el = document.createElement('article'); el.dataset.key = k;
      el.innerHTML = `<div class="fx-body"></div>${x.kind === 'prompt' ? '<div class="fx-form"></div>' : ''}${(x.kind === 'ask' || x.kind === 'done') && !noReach(x) ? replyForm(x) : ''}`;
      bindReply(el, x);
    }
    keep.delete(k);
    el.className = `fx-item ${x.kind}`;
    el.style.setProperty('--c', x.kind === 'pr' ? (x.owner ? color(x.owner.agentKey) : 'var(--border)') : color(x.agentKey));
    el._item = x;
    if (setHTML(el.querySelector('.fx-body'), itemHTML(x))) bindItem(el);
    const ff = el.querySelector('.fx-form');
    if (ff) { if (x.ask) mountForm(ff, x.id, x.ask, x.prompt, x.agent); else if (ff.dataset.pid) unmountForm(ff); }
    const f = el.querySelector('form.fx-reply');
    if (f) { const b = f.querySelector('button[type=submit]'); const busy = Act.busy(x.id + ':send'); b.disabled = busy; b.textContent = busy ? 'Sending…' : 'Send'; b.className = 'btn sm' + Act.cls(x.id + ':send'); }
    const want = prev ? prev.nextSibling : box.firstChild;
    if (want !== el) box.insertBefore(el, want); // move only when the order changed (keeps focus)
    prev = el;
  }
  for (const el of keep.values()) el.remove();
}

function itemHTML(x) {
  const sn = snoozed()[snoozeKey(x)];
  const later = `<button class="btn sm ghost" data-a="later">${sn ? 'Bring back' : x.kind === 'done' ? 'Seen' : 'Later'}</button>`;
  if (x.kind === 'pr') {
    const chips = [x.checks && x.checks !== 'none' ? `<span class="fx-chip ${x.checks}">checks ${x.checks === 'pass' ? 'pass' : x.checks === 'fail' ? 'failing' : 'running'}</span>` : '',
      x.mergeable === 'CONFLICTING' ? '<span class="fx-chip fail">conflicts</span>' : x.mergeable === 'MERGEABLE' ? '<span class="fx-chip pass">mergeable</span>' : '',
      x.size ? `<span class="fx-chip">${x.size.files} files · +${x.size.add} −${x.size.del}</span>` : '', x.branch ? `<span class="fx-chip mono">${esc(x.branch)}</span>` : ''].join('');
    const o = x.owner;
    const conflicts = x.mergeable === 'CONFLICTING';
    const armed = fxArmed['merge:' + x.url] > Date.now();
    const lock = o ? o.id + ':send' : null;
    const go = o && !noReach(o) && o.state === 'idle'
      ? `<button class="btn sm${armed ? ' armed' : ''}${lock ? Act.cls(lock) : ''}" data-a="merge" ${Act.busy(lock) ? 'disabled' : ''}>${Act.busy(lock) ? 'Telling ' + esc(o.agent) + '…' : armed ? `Confirm: tell ${esc(o.agent)}` : conflicts ? 'Go: fix conflicts, merge' : 'Go: merge it'}</button>` : '';
    return `<div class="fx-head"><span class="fx-kind">PR</span><b>${esc(x.repo)} #${x.number}</b><span class="fx-who">${o ? `${avatar(o)} ${esc(o.agent)}` : '<span class="muted">no live session</span>'}</span><span class="fx-wait" title="opened ${esc(new Date(x.createdAt).toLocaleString())}">open ${waited(x.createdAt)}</span></div>
      <div class="fx-title">${esc(x.title)}</div><div class="fx-chips">${chips}</div>
      <div class="fx-acts">${go}<a class="btn sm ghost" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">Review on GitHub ↗</a>${o ? `<a class="btn sm ghost" href="#s=${o.id}">Ask ${esc(o.agent)}</a>` : ''}${later}</div>`;
  }
  const head = (what) => `<div class="fx-head">${avatar(x)}<b>${esc(x.agent)}${codexTag(x)}</b>${x.repo ? `<span class="repo-chip">⎇ ${esc(x.repo)}</span>` : ''}<span class="fx-kind ${x.kind}">${what}</span>${missionsChip(x)}<span class="fx-wait" title="since ${esc(new Date(x.since).toLocaleString())}">${x.kind === 'done' ? '' : 'waiting '}${waited(x.since)}</span></div>`;
  if (x.kind === 'prompt' && x.ask) return head(x.ask.name === 'ExitPlanMode' ? 'plan to approve' : 'blocked, has a question');
  if (x.kind === 'prompt') {
    // Only the dialog itself: what's below the last rule (the agent's earlier words are above it).
    const lines = x.prompt || [];
    let r = -1; lines.forEach((l, i) => { if (/^\s*[─━]{20,}/.test(l)) r = i; });
    let p = parsePrompt(r >= 0 ? lines.slice(r + 1) : lines);
    if (!p.opts.length && r >= 0) p = parsePrompt(lines);
    if (x.choice) p = dialog(x);
    const lk = Act.busy(x.id + ':answer'), ph = Act.phase(x.id + ':answer'), who = rowAnswer[x.id];
    const b = (k, label, primary) => `<button class="btn sm ${primary ? '' : 'ghost'}${who === k ? ' is-' + (ph || 'traversing') : ''}" data-a="key" data-k="${k}" ${lk ? 'disabled' : ''} title="${esc(label)}">${esc(label.length > 46 ? label.slice(0, 45) + '…' : label)}</button>`;
    return head('blocked, needs a yes') + (x.choice ? choiceHTML(x.choice) : `<pre class="fx-prompt">${esc(p.body || p.question)}</pre>`) + `
      <div class="fx-acts${lk ? ' answering' : ''}">${!canAnswer(x) ? codexOpts(p.opts) : p.opts.map((o) => b(o.n, `${o.n}. ${o.label}`, o.n === '1')).join('') + (x.choice ? '' : b('Escape', 'Esc'))}<a class="btn sm ghost" href="#s=${x.id}">Open</a>${lk ? `<span class="fx-state">${ph === 'settling' ? `Sent · waiting for ${isCodex(x) ? 'Codex' : 'Claude Code'}…` : 'Sending…'}</span>` : ''}</div>`;
  }
  const open = fxOpen.has(itemKey(x));
  const quick = x.kind === 'ask' && !noReach(x) ? ['Go', 'No-go'].map((q) => `<button class="btn sm ghost" data-a="quick" data-q="${q}." ${Act.busy(x.id + ':send') ? 'disabled' : ''}>${q}</button>`).join('') : '';
  return head(x.kind === 'ask' ? 'asked you' : 'finished') +
    (x.lastUser ? `<div class="fx-you" title="${esc(x.lastUser)}"><span>You:</span> ${esc(x.lastUser.replace(/\s+/g, ' ').slice(0, 160))}</div>` : '') +
    `<div class="fx-said msg-assistant${open ? ' open' : ''}">${md(x.lastTail || x.lastText || '')}</div>
     <div class="fx-acts">${quick}<button class="btn sm ghost" data-a="more">${open ? 'Less' : 'More'}</button><a class="btn sm ghost" href="#s=${x.id}">Open</a>${later}</div>`;
}

function replyForm(x) {
  return `<form class="fx-reply"><textarea rows="1" placeholder="Reply to ${esc(x.agent)}…" data-fx="${x.id}"></textarea><button class="btn sm" type="submit">Send</button></form>`;
}

/** Send text to a session from the Factory. Locked; settles when that item's turn has moved on. */
async function fxSend(x, text, el) {
  const sinceBefore = x.since;
  const moved = () => {
    const now = [...(fx?.decisions ?? []), ...(fx?.inflight ?? [])].find((y) => y.id === x.id);
    return !now || now.state === 'working' || now.since !== sinceBefore || now.lastUserAt !== x.lastUserAt;
  };
  return act(`${x.id}:send`, () => api(`api/session/${x.id}/send`, { text }), {
    label: `Replying to ${x.agent}`, el, settle: moved, settleMs: 8000,
  });
}

function bindReply(el, x0) {
  const f = el.querySelector('form.fx-reply'); if (!f) return;
  const ta = f.querySelector('textarea');
  ta.value = Drafts.get('row.' + x0.id);
  const fit = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 160) + 'px'; };
  ta.oninput = () => { Drafts.set('row.' + x0.id, ta.value); fit(); };
  ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); f.requestSubmit(); } };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const x = el._item, text = ta.value;
    if (!text.trim()) return;
    try {
      const r = await fxSend(x, text, f.querySelector('button'));
      if (r?.absorbed) return;
      ta.value = ''; Drafts.set('row.' + x.id, ''); fit();
    } catch (err) { flashFx(el, err.code === 'box-has-text' ? `${x.agent}'s terminal box already has text. Open the session to sort it.` : `Not sent: ${err.message}`); }
    finally { loadFactory(); }
  };
}

function bindItem(el) {
  for (const b of el.querySelectorAll('.fx-body [data-a]')) b.onclick = async (e) => {
    const x = el._item, a = b.dataset.a;
    if (a === 'more') { const k = itemKey(x); fxOpen.has(k) ? fxOpen.delete(k) : fxOpen.add(k); renderQueue(); return; }
    if (a === 'later') { snooze(snoozeKey(x), !snoozed()[snoozeKey(x)]); renderFactory(); return; }
    if (a === 'quick') {
      try { await fxSend(x, b.dataset.q, b); } catch (err) { flashFx(el, `Not sent: ${err.message}`); }
      finally { loadFactory(); }
      return;
    }
    if (a === 'key') {
      const k = b.dataset.k, ask = (y) => (y.choice ? y.choice.id : parsePrompt(y.prompt || []).question), before = ask(x), choice = x.choice;
      rowAnswer[x.id] = k;
      try {
        await act(`${x.id}:answer`, () => answerCall(x.id, k, choice), {
          label: `Answering ${x.agent}`, el: b, settleMs: 6000,
          // Settled once the question is gone or a different one is up (a redraw of the same one doesn't count).
          settle: () => { const y = fx?.decisions.find((d) => d.id === x.id && d.kind === 'prompt'); return !y || ask(y) !== before; },
          onTimeout: () => flashFx(el, "Sent, but the question hasn't changed yet. Open the session to check."),
        });
      } catch (err) { flashFx(el, `Didn't reach ${x.agent}: ${err.message}`); }
      finally { delete rowAnswer[x.id]; renderQueue(); }
      return;
    }
    if (a === 'merge') {
      const k = 'merge:' + x.url;
      if (!(fxArmed[k] > Date.now())) { fxArmed[k] = Date.now() + 5000; renderQueue(); setTimeout(renderQueue, 5100); return; }
      delete fxArmed[k];
      const o = x.owner;
      try {
        await act(`${o.id}:send`, () => api(`api/session/${o.id}/send`, { text: x.mergeable === 'CONFLICTING' ? `Go on ${x.repo} PR #${x.number} (${x.url}): it has merge conflicts. Bring it up to date with main, fix the conflicts, then merge it.` : `Go on ${x.repo} PR #${x.number} (${x.url}): merge it.` }), {
          label: `Telling ${o.agent} to merge`, el: b, settleMs: 8000,
          settle: () => fx?.inflight.some((s) => s.id === o.id),
        });
        flashFx(el, `${o.agent} has the Go. Watch it in flight.`, true);
      } catch (err) { flashFx(el, `Not sent: ${err.message}`); }
      finally { loadFactory(); }
    }
  };
}

function flashFx(el, msg, ok) {
  let n = el.querySelector('.fx-flash');
  if (!n) { n = document.createElement('div'); n.className = 'fx-flash'; el.appendChild(n); }
  n.textContent = msg; n.classList.toggle('ok', !!ok);
  clearTimeout(n._t); n._t = setTimeout(() => n.remove(), 5000);
}

function renderSide() {
  const flight = fx.inflight.map((s) => `<div class="fx-flight"><a class="fx-row" href="#s=${s.id}" style="--c:${color(s.agentKey)}">${avatar(s)}<span class="fx-row-t"><b>${esc(s.agent)}${codexTag(s)}</b>${s.repo ? ` <span class="ts">⎇ ${esc(s.repo)}</span>` : ''}<span class="sub">${s.idleWithAgents ? 'Waiting for its agents to report back' : esc(s.todos?.now || s.nowDoing || 'Working…')}</span>${s.todos ? `<span class="fx-bar"><i style="width:${Math.round((100 * s.todos.done) / s.todos.total)}%"></i></span>` : ''}</span><span class="ts">${s.todos ? `${s.todos.done}/${s.todos.total} · ` : ''}${s.since ? waited(s.since) : ''}</span></a>
    ${(s.subagents ?? []).filter((x) => x.running || x.stalled).map((x) => missionRow(s.id, x)).join('')}</div>`).join('');
  if (setHTML($('fx-flight'), flight || '<div class="empty">Nobody\'s working right now.</div>')) bindMissions($('fx-flight'));
  const byCard = {};
  for (const a of fx.asks) (byCard[a.card] ??= { title: a.title, list: [] }).list.push(a);
  const asks = Object.entries(byCard).map(([c, v]) => `<div class="fx-ask"><a href="${BOARD_URL}" target="_blank" rel="noopener noreferrer" class="fx-ask-card" title="Open the Projects board">${esc(v.title)}</a>${v.list.map((a) => `<div class="fx-ask-i">${esc(a.text)} <span class="ts">${esc(a.by || '')}${a.date ? ' · ' + esc(a.date) : ''}</span></div>`).join('')}</div>`).join('');
  setHTML($('fx-asks'), asks || `<div class="empty">${fx.asksError ? esc(fx.asksError) : 'No open asks on any card.'}</div>`);
  const quiet = fx.quiet.slice().sort((a, b) => Date.parse(b.since || 0) - Date.parse(a.since || 0))
    .map((s) => `<a class="fx-row" href="#s=${s.id}">${avatar(s)}<span class="fx-row-t"><b>${esc(s.agent)}${codexTag(s)}</b><span class="sub">${esc((s.lastText || s.title || (s.since ? '' : 'No conversation yet')).replace(/[*#`>|]+/g, '').replace(/\s+/g, ' ').slice(0, 90))}</span></span><span class="ts">${s.since ? waited(s.since) : ''}</span></a>`).join('');
  setHTML($('fx-quiet'), quiet || '<div class="empty">None.</div>');
  const old = fx.prs.filter((p) => !freshPR(p)).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  setHTML($('fx-oldprs'), old.length ? `<details class="fx-old"><summary>${old.length} PRs: close, merge or revive</summary>${old.map((p) => `<a class="fx-old-i" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer"><b>${esc(p.repo)} #${p.number}</b> ${esc(p.title)} <span class="ts">${waited(p.updatedAt)}${p.mergeable === 'CONFLICTING' ? ' · conflicts' : ''}</span></a>`).join('')}</details>` : '<div class="empty">None.</div>');
}

// ── Agents on missions (subagents) ───────────────────────────────────────────
// Every session carries `subagents` (running ones, plus ones back in the last half hour). Shown on the
// Factory, the host map, the conversation (a live badge on the Agent step) and the inspector. Clicking
// one opens the mission view: its steps as they happen and, once it's back, what it reported.
const MODEL_SHORT = (m) => String(m || '').replace(/^claude-/, '').replace(/-(\d+)-(\d+).*$/, ' $1.$2').replace(/^\w/, (c) => c.toUpperCase());
const running = (s) => (s?.subagents ?? []).filter((x) => x.running);
function missionsChip(s) {
  const n = running(s).length;
  return n ? `<span class="mission-chip" title="${esc(running(s).map((x) => x.desc).join('\n'))}"><span class="hl-i" aria-hidden="true">⑂</span> ${n} on mission${n > 1 ? 's' : ''}</span>` : '';
}
function missionRow(sid, x) {
  const mins = x.startedAt ? waited(x.startedAt) : '';
  return `<button class="mission ${x.running ? 'run' : x.stalled ? 'stall' : 'back'}" data-mission="${esc(sid)}:${esc(x.id)}">
    <span class="m-dot"></span><span class="m-t"><b>${esc(x.desc)}</b><span class="sub">${x.running ? esc(x.now || 'Starting…') : x.stalled ? 'No activity for a while' : 'Back with a report'}</span></span>
    <span class="ts">${x.steps} steps${mins ? ' · ' + mins : ''}</span></button>`;
}
function bindMissions(root) {
  for (const b of root.querySelectorAll('[data-mission]')) b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); const [sid, aid] = b.dataset.mission.split(':'); openMission(sid, aid); };
}

let mission = null; // { sid, aid, timer }
async function openMission(sid, aid) {
  closeMission();
  const el = document.createElement('div');
  el.className = 'mission-view'; el.id = 'mission-view';
  el.innerHTML = `<div class="mv-head"><div class="mv-title">Loading…</div><button class="icon-btn" id="mv-close" aria-label="Close">✕</button></div><div class="mv-body" id="mv-body"></div>`;
  document.body.appendChild(el);
  $('mv-close').onclick = closeMission;
  mission = { sid, aid };
  const tick = async () => {
    if (!mission || mission.aid !== aid) return;
    try {
      const [ev, ss] = await Promise.all([api(`api/session/${sid}/subagent/${aid}`), findSub(sid, aid)]);
      if (!mission || mission.aid !== aid) return;
      renderMission(ev.events, ss, sid);
      mission.timer = setTimeout(tick, ss?.running ? 1500 : 6000);
    } catch (e) { $('mv-body') && setHTML($('mv-body'), `<p class="empty">Can't read this mission: ${esc(e.message)}</p>`); }
  };
  tick();
}
async function findSub(sid, aid) {
  const s = (fx?.inflight ?? []).concat(fx?.decisions ?? []).find((x) => x.id === sid) || host?.sessions.find((x) => x.id === sid);
  let x = s?.subagents?.find((y) => y.id === aid);
  if (!x && convo?.id === sid) x = convo.subagents?.find((y) => y.id === aid);
  if (!x) { try { const d = await api(`api/session/${sid}`); x = d.subagents?.find((y) => y.id === aid); } catch {} }
  return x;
}
function renderMission(events, x, sid) {
  const head = document.querySelector('#mission-view .mv-title');
  const s = host?.sessions.find((y) => y.id === sid);
  if (head) setHTML(head, `<b>${esc(x?.desc || 'Mission')}</b><span class="sub">${s ? esc(s.agent) + '’s ' : ''}${esc(x?.type || 'agent')}${x?.model ? ' · ' + esc(MODEL_SHORT(x.model)) : ''}${x?.background ? ' · background' : ''} · ${x?.running ? '<span class="m-live">on mission</span>' : 'back'} · ${Math.max(x?.steps ?? 0, events.filter((e) => e.kind === 'tool').length)} steps</span>`);
  const brief = events.find((e) => e.kind === 'user');
  const steps = events.filter((e) => e.kind === 'tool').slice(-60);
  const said = events.filter((e) => e.kind === 'assistant');
  const report = !x?.running && said.length ? said[said.length - 1].text : '';
  const html = (brief ? `<details class="mv-brief"><summary>The brief</summary><div class="msg-assistant">${md(brief.text)}</div></details>` : '') +
    `<div class="mv-steps">${steps.map((e, i) => `<div class="mv-step${x?.running && i === steps.length - 1 ? ' now' : ''}"><span class="tname">${esc(e.name.startsWith('mcp__') ? e.name.split('__')[1] : e.name)}</span><span>${esc(e.title)}</span></div>`).join('') || '<p class="empty">No steps yet.</p>'}</div>` +
    (report ? `<h3 class="mv-h">Report</h3><div class="msg-assistant mv-report">${md(report)}</div>` : x?.running && said.length ? `<h3 class="mv-h">Latest note</h3><div class="msg-assistant">${md(said[said.length - 1].text.slice(0, 1200))}</div>` : '');
  const body = $('mv-body');
  const atEnd = body && body.scrollHeight - body.scrollTop - body.clientHeight < 40;
  if (setHTML(body, html) && atEnd && x?.running) body.scrollTop = body.scrollHeight;
}
function closeMission() { if (mission?.timer) clearTimeout(mission.timer); mission = null; document.getElementById('mission-view')?.remove(); }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.getElementById('mission-view')) { e.stopPropagation(); closeMission(); } }, true);

/** In a conversation: put a live badge on each Agent step whose subagent we know. */
function markAgentTools(c) {
  for (const x of c.subagents ?? []) {
    if (!x.toolUseId) continue;
    const det = document.querySelector(`#chat details.tool[data-id="${CSS.escape(x.toolUseId)}"]`);
    if (!det) continue;
    let b = det.querySelector('.tmission');
    if (!b) { b = document.createElement('button'); b.className = 'tmission'; det.querySelector('summary').appendChild(b); b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); openMission(c.id, x.id); }; }
    const txt = x.running ? `on mission · ${x.steps} steps` : x.stalled ? 'quiet' : `back · ${x.steps} steps`;
    if (b.textContent !== txt) b.textContent = txt;
    b.classList.toggle('run', x.running);
  }
}

// ── Live feed (Server-Sent Events from terminusd) ────────────────────────────
// Hooks in Claude Code tell terminusd the moment something happens; it tells us. Polls keep running
// as the safety net, slower while the feed is live.
const Feed = { live: false, es: null, last: 0, t: null };
function startFeed() {
  if (!window.EventSource || Feed.es) return;
  const es = new EventSource(BASE + 'api/events');
  Feed.es = es;
  es.onopen = () => { Feed.live = true; renderNet(); loadSkin(); };
  es.onerror = () => { Feed.live = false; renderNet(); };
  const kick = (e) => {
    let d = {}; try { d = JSON.parse(e.data); } catch {}
    clearTimeout(Feed.t);
    Feed.t = setTimeout(() => {
      Feed.last = Date.now();
      if (view === 'factory') { fxLastPoll = Date.now(); loadFactory(); }
      lastHostPoll = Date.now(); loadHost();
      if (current && (!d.sid || d.sid === current)) { lastConvoPoll = Date.now(); loadConvo(); }
    }, 80);
  };
  es.addEventListener('hook', kick);
  es.addEventListener('state', kick);
  es.addEventListener('pad', (e) => { try { if (JSON.parse(e.data).project === Pad.project) loadPad(); } catch {} });
  es.addEventListener('hopper', (e) => { try { const p = JSON.parse(e.data).project; if (typeof Hop !== 'undefined' && p === Hop.project) loadHop(); if (p === Pad.project) loadPadHopper(); } catch {} });
  es.addEventListener('contribute', (e) => { try { if (JSON.parse(e.data).board === Board.cur?.id) loadAdd(); } catch {} });
  es.addEventListener('focus', (e) => { try { if (typeof current !== 'undefined' && JSON.parse(e.data).sid === current) loadConvo(); } catch {} });
  es.addEventListener('prefs', (e) => { try { applySkin(JSON.parse(e.data).skin); } catch {} });
  es.addEventListener('ping', (e) => { try { notifyPing(JSON.parse(e.data)); } catch {} });
}

// Pings: an agent called PushNotification on purpose. Notify on this device (the desktop app
// shows these as Mac notifications) and badge the Factory.
function notifyPing(d) {
  if (!('Notification' in window)) return;
  const show = () => { const n = new Notification(`${d.agent}`, { body: d.text || 'Pinged you', tag: 'ping-' + d.sid }); n.onclick = () => { window.focus(); location.hash = 's=' + d.sid; }; };
  if (Notification.permission === 'granted') show();
  else if (Notification.permission !== 'denied') Notification.requestPermission().then((p) => p === 'granted' && show());
}
