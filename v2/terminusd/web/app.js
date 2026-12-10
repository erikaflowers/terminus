// Terminus 2.0, P0 client. Plain JS on purpose: the spike proves the data, and P1 moves to
// React with Labrador's components. Read-only: nothing here sends anything to a session.
'use strict';

const BASE = window.BASE || '/';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Crew colors; anyone else gets a steady color from their name.
const COLORS = {
  renner: '#C9733A', lee: '#3A7CA5', muno: '#D9A21B', decker: '#7E57A8', heavy: '#4A7C59', siddig: '#2E6F8E',
  qin: '#A23B4C', renic: '#5B3A3A', kogan: '#55606E', julian: '#1F5F7A', sellivan: '#6B6B4F', clarke: '#3E7F72',
  adoni: '#B0487A', manu: '#7A6A2E', eliza: '#C2453A', reed: '#5E7D3A', matildabot: '#8B7D6B',
};
function color(key) {
  const k = String(key || '').replace(/-\d+$/, '');
  if (COLORS[k]) return COLORS[k];
  let h = 0; for (const ch of k) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 38% 42%)`;
}
const initial = (name) => esc(String(name || '?').replace(/^[^A-Za-z0-9]+/, '').charAt(0).toUpperCase() || '?');
const avatar = (s) => `<span class="avatar" style="background:${color(s.agentKey)}">${initial(s.agent)}<span class="dot ${s.state}"></span></span>`;
const STATE_LABEL = { working: 'Working', waiting: 'Needs you', idle: 'Idle' };

function ago(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');

// ── Markdown (small and safe: escape first, then add a few tags) ──────────────
function inline(s) {
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = esc(s)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?=[^*\w]|$)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[i])}</code>`);
}
function md(text) {
  const out = [];
  const parts = String(text).split(/^```[^\n]*\n?/m);
  parts.forEach((part, i) => {
    if (i % 2 === 1) { out.push(`<pre><code>${esc(part.replace(/\n$/, ''))}</code></pre>`); return; }
    const lines = part.split('\n');
    let list = null, para = [];
    const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
    const flushList = () => { if (list) { out.push(`<${list.tag}>${list.items.map((x) => `<li>${inline(x)}</li>`).join('')}</${list.tag}>`); list = null; } };
    for (let j = 0; j < lines.length; j++) {
      const l = lines[j];
      let m;
      if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?\s*:?-{3,}/.test(lines[j + 1] || '')) {
        flushPara(); flushList();
        const row = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        const head = row(l); j += 2;
        const body = [];
        while (j < lines.length && /^\s*\|.*\|\s*$/.test(lines[j])) body.push(row(lines[j++]));
        j--;
        out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      } else if ((m = l.match(/^(#{1,4})\s+(.*)/))) {
        flushPara(); flushList();
        const n = Math.min(m[1].length + 1, 4);
        out.push(`<h${n}>${inline(m[2])}</h${n}>`);
      } else if ((m = l.match(/^\s*(?:[-*•]|(\d+)[.)])\s+(.*)/))) {
        flushPara();
        const tag = m[1] ? 'ol' : 'ul';
        if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
        list.items.push(m[2]);
      } else if (/^\s{2,}\S/.test(l) && list) {
        list.items[list.items.length - 1] += ' ' + l.trim();
      } else if ((m = l.match(/^>\s?(.*)/))) {
        flushPara(); flushList(); out.push(`<blockquote>${inline(m[1])}</blockquote>`);
      } else if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) {
        flushPara(); flushList(); out.push('<hr>');
      } else if (!l.trim()) {
        flushPara(); flushList();
      } else {
        flushList(); para.push(l);
      }
    }
    flushPara(); flushList();
  });
  return out.join('');
}

// ── State ─────────────────────────────────────────────────────────────────────
let host = null;
let current = null;            // selected session id
let convo = null;              // { id, seq, first, results, pending, lastDay, toolsEl, session, meta, prompt }
let showInspector = true;
const history = JSON.parse(localStorage.getItem('terminus.history') || '[]');
const drafts = {};             // unsent text per session

function newConvo(id) {
  return { id, seq: 0, first: 0, oldest: 0, results: new Map(), pending: [], lastDay: '', toolsEl: null, session: null, meta: null, prompt: null, loaded: false };
}

function route() {
  const m = location.hash.match(/^#s=([0-9a-f-]{36})/);
  const next = m ? m[1] : null;
  if (current && convo && $('msg')) drafts[current] = $('msg').value;
  current = next;
  $('shell').classList.toggle('at-home', !current);
  $('shell').classList.remove('show-inspector');
  convo = current ? newConvo(current) : null;
  if (current) buildConvoShell(); else renderHome();
  renderNav();
  renderInspector();
  if (current) loadConvo();
}
window.addEventListener('hashchange', route);
$('go-home').onclick = () => { location.hash = ''; };
$('new-session').onclick = () => openLauncher();

async function api(path, body) {
  const opt = body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Terminus': '1' }, body: JSON.stringify(body) };
  const r = await fetch(BASE + path, opt);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || `${r.status}`), { status: r.status });
  return d;
}

async function loadHost() {
  try {
    host = await api('api/host');
    $('host').textContent = host.host + ' · ' + host.sessions.length + ' agents';
    renderNav();
    if (!current) { renderHome(); renderInspector(); }
  } catch (e) { $('host').textContent = 'host unreachable'; }
}

let convoBusy = false;
async function loadConvo() {
  if (!current || convoBusy || convo?.ended) return;
  const c = convo;
  convoBusy = true;
  try {
    const d = await api(`api/session/${c.id}?since=${c.seq}`);
    if (convo !== c) return;
    c.session = d.session; c.meta = d.meta; c.prompt = d.prompt || null;
    const fresh = d.events.filter((e) => e.n > c.seq);
    if (!c.loaded) { c.oldest = fresh.length ? fresh[0].n : d.seq + 1; c.first = d.first; }
    appendEvents(fresh, !c.loaded);
    c.seq = Math.max(c.seq, d.seq);
    c.loaded = true;
    renderTop(); renderInspector(); renderPrompt(); renderPending();
  } catch (e) {
    if (e.status === 404 && convo === c) {
      c.ended = true;
      $('chat').insertAdjacentHTML('beforeend', '<div class="divider">This session has ended.</div>');
      $('composer')?.remove(); $('hint') && ($('hint').textContent = '');
    }
  } finally { convoBusy = false; }
}

// ── Nav and home ──────────────────────────────────────────────────────────────
function groups() {
  const g = new Map();
  for (const s of host?.sessions ?? []) { if (!g.has(s.group)) g.set(s.group, []); g.get(s.group).push(s); }
  return [...g.entries()].sort((a, b) => (a[0] === 'Crew' ? -1 : b[0] === 'Crew' ? 1 : a[0].localeCompare(b[0])));
}

function renderNav() {
  $('go-home').classList.toggle('active', !current);
  if (!host) return;
  const waiting = host.sessions.filter((s) => s.state === 'waiting');
  let h = '';
  if (waiting.length) h += `<div class="nav-label">Needs you</div>` + waiting.map(navItem).join('');
  for (const [name, list] of groups()) h += `<div class="nav-label">${esc(name)}</div>` + list.map(navItem).join('');
  const panes = host.panes.filter((p) => p.command !== 'zsh' && p.command !== 'bash');
  if (panes.length) h += `<div class="nav-label">Other panes</div>` + panes.map((p) => `<div class="nav-pane"><span>${esc(p.session)}</span><b>${esc(p.windowName)} · ${esc(p.command)}</b></div>`).join('');
  $('nav').innerHTML = h;
}
function navItem(s) {
  const sub = s.title || s.nowDoing || s.cwd;
  const extra = s.tmux && !s.tmux.toLowerCase().startsWith(s.agentKey) ? ` <span style="opacity:.6">· ${esc(s.tmux)}</span>` : '';
  return `<a class="nav-item ${s.id === current ? 'active' : ''}" href="#s=${s.id}">${avatar(s)}<span class="txt"><span class="name">${esc(s.agent)}${extra}</span><span class="sub">${esc(sub)}</span></span></a>`;
}

function renderHome() {
  $('topnav').innerHTML = `<div class="who"><h1>Host map</h1><div class="sub">${esc(host?.host ?? '')} · updated ${esc(clock(host?.scannedAt))}</div></div><button class="btn" onclick="openLauncher()">＋ New session</button>`;
  if (!host) { $('center').innerHTML = '<div class="map"><p class="empty">Looking for sessions…</p></div>'; return; }
  const att = host.sessions.filter((s) => s.state !== 'idle')
    .sort((a, b) => (a.state === 'waiting' ? -1 : 1) - (b.state === 'waiting' ? -1 : 1))
    .map((s) => `<a class="attn ${s.state}" href="#s=${s.id}">${avatar(s)} <b>${esc(s.agent)}</b>&nbsp;${s.state === 'waiting' ? 'needs a yes' : 'is working'}</a>`).join('');
  let h = `<div class="map"><div class="attention">${att || '<span class="attn">Everyone\'s idle.</span>'}</div>`;
  for (const [name, list] of groups()) h += `<h2>${esc(name)}</h2><div class="cards">` + list.map(card).join('') + '</div>';
  if (host.panes.length) h += `<h2>Other tmux panes</h2><div class="panes">` + host.panes.map((p) => `<div class="pane"><b>${esc(p.session)}</b> · ${esc(p.windowName)}<br><span class="chip">${esc(p.command)}</span> <span class="ts">${esc(p.path)}</span></div>`).join('') + '</div>';
  const keep = $('center').scrollTop;
  $('center').innerHTML = h + '</div>';
  $('center').scrollTop = keep;
}
function card(s) {
  const prs = s.prs.length ? `<span class="chip">${s.prs.length} PR${s.prs.length > 1 ? 's' : ''}</span>` : '';
  return `<a class="card" href="#s=${s.id}" style="--c:${color(s.agentKey)}">
    <div class="card-top">${avatar(s)}<span class="card-name">${esc(s.agent)}</span><span class="pill ${s.state}">${STATE_LABEL[s.state]}</span></div>
    ${s.title ? `<div class="card-title">${esc(s.title)}</div>` : ''}
    <div class="card-now">${esc(s.nowDoing || '—')}</div>
    <div class="card-meta">${s.branch ? `<span class="chip">${esc(s.branch)}</span>` : ''}${prs}<span>${esc(ago(s.lastAt))}</span>${s.tmux ? `<span>tmux ${esc(s.tmux)}</span>` : ''}</div>
  </a>`;
}

// ── Conversation ──────────────────────────────────────────────────────────────
function buildConvoShell() {
  const s = host?.sessions.find((x) => x.id === current);
  if (s) { convo.session = s; renderTop(); }
  $('center').innerHTML = `
    <div class="convo">
      <div class="scroll" id="scroll"><div class="chat" id="chat"><p class="empty" id="loading">Loading conversation…</p></div></div>
      <button class="jump" id="jump" hidden>↓ New messages</button>
      <div class="composer-wrap">
        <div id="prompt"></div>
        <div id="pending-note" class="pending-note" hidden></div>
        <form class="composer" id="composer">
          <textarea id="msg" rows="1" placeholder="Message ${esc(s?.agent ?? 'the agent')}…" autocomplete="off"></textarea>
          <button type="button" class="btn ghost" id="stop" title="Interrupt (Esc)">Stop</button>
          <button type="submit" class="btn" id="send">Send</button>
        </form>
        <div class="composer-hint" id="hint"></div>
      </div>
    </div>`;
  const sc = $('scroll');
  sc.addEventListener('scroll', () => { if (atBottom()) $('jump').hidden = true; if (sc.scrollTop < 80) loadEarlier(); });
  $('jump').onclick = () => toBottom(true);
  const ta = $('msg');
  ta.value = drafts[current] || '';
  autosize();
  ta.addEventListener('input', autosize);
  ta.addEventListener('keydown', (e) => {
    const touch = matchMedia('(pointer: coarse)').matches;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !touch) { e.preventDefault(); submit(); }
    else if (e.key === 'ArrowUp' && !ta.value && history.length) { e.preventDefault(); ta.value = history[history.length - 1]; autosize(); }
    else if (e.key === 'Escape' && !ta.value) { e.preventDefault(); key('Escape'); }
  });
  $('composer').onsubmit = (e) => { e.preventDefault(); submit(); };
  $('stop').onclick = () => key('Escape');
  $('hint').textContent = matchMedia('(pointer: coarse)').matches ? '' : 'Enter sends · Shift+Enter new line · Esc (empty box) interrupts · goes to the same tmux pane Terminus 1 shows';
}

function autosize() { const ta = $('msg'); if (!ta) return; ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 240) + 'px'; }
const atBottom = () => { const sc = $('scroll'); return !sc || sc.scrollHeight - sc.scrollTop - sc.clientHeight < 120; };
function toBottom(smooth) { const sc = $('scroll'); if (sc) sc.scrollTo({ top: sc.scrollHeight, behavior: smooth ? 'smooth' : 'auto' }); $('jump') && ($('jump').hidden = true); }

async function submit() {
  const ta = $('msg');
  const text = ta.value;
  if (!text.trim() || !convo) return;
  const c = convo;
  $('send').disabled = true;
  try {
    await api(`api/session/${c.id}/send`, { text });
    ta.value = ''; drafts[c.id] = ''; autosize();
    if (history[history.length - 1] !== text) { history.push(text); while (history.length > 50) history.shift(); localStorage.setItem('terminus.history', JSON.stringify(history)); }
    c.pending.push({ text, at: Date.now(), queued: c.session?.state === 'working' });
    renderPending(); toBottom(true);
    setTimeout(loadConvo, 600);
  } catch (e) { flash(`Not sent: ${e.message}`); }
  finally { $('send') && ($('send').disabled = false); ta.focus(); }
}

async function key(k) {
  if (!convo) return;
  try { await api(`api/session/${convo.id}/key`, { key: k }); flash(k === 'Escape' ? 'Sent Esc' : `Chose ${k}`, true); setTimeout(loadConvo, 500); }
  catch (e) { flash(`Didn't reach the session: ${e.message}`); }
}

function flash(msg, ok) {
  const h = $('hint'); if (!h) return;
  h.textContent = msg; h.classList.toggle('err', !ok);
  clearTimeout(flash.t); flash.t = setTimeout(() => { h.classList.remove('err'); h.textContent = ''; }, 4000);
}

// Compare what arrived with what was sent. If it came out short, say so and give the text back.
function checkLanded(p, arrived) {
  const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const sent = norm(p.text), got = norm(arrived);
  if (got.length >= sent.length * 0.9) return;
  const ta = $('msg');
  if (ta && !ta.value.trim()) { ta.value = p.text; autosize(); }
  const h = $('hint');
  if (h) { h.textContent = `Only part of your message arrived (${got.length} of ${sent.length} characters). Your full text is back in the box; send it again.`; h.classList.add('err'); clearTimeout(flash.t); }
}

function renderPending() {
  const el = $('pending-note'); if (!el || !convo) return;
  const now = Date.now();
  convo.pending = convo.pending.filter((p) => now - p.at < 120000);
  if (!convo.pending.length) { el.hidden = true; return; }
  const p = convo.pending[convo.pending.length - 1];
  const late = now - p.at > 20000;
  el.hidden = false;
  el.innerHTML = `<span class="spinner"></span> ${late ? 'Sent, but it hasn\'t shown up in the conversation yet. Check the terminal (it may be waiting on something).' : p.queued || convo.session?.state === 'working' ? 'Sent. It will be read when the agent finishes its current step.' : 'Sent…'}`;
}

function renderPrompt() {
  const el = $('prompt'); if (!el || !convo) return;
  const lines = convo.prompt;
  if (!lines || convo.session?.state !== 'waiting') { el.innerHTML = ''; return; }
  const opts = [];
  for (const l of lines) { const m = l.match(/^\s*(?:[❯>]\s*)?(\d)\.\s+(.+?)\s*$/); if (m) opts.push({ n: m[1], label: m[2] }); }
  const body = lines.filter((l) => !/^\s*(?:[❯>]\s*)?\d\.\s+/.test(l) && !/^\s{4,}\S/.test(l) && !/(Enter to (select|confirm)|Esc to cancel)/.test(l))
    .join('\n').replace(/[─━═╭╮╰╯│┃]+/g, '').replace(/\n{3,}/g, '\n\n').trim();
  el.innerHTML = `<div class="prompt-card"><div class="prompt-head">${esc(convo.session.agent)} is asking</div><pre>${esc(body)}</pre>
    <div class="prompt-opts">${opts.map((o) => `<button class="btn ${o.n === '1' ? '' : 'ghost'}" data-k="${o.n}">${esc(o.n)}. ${esc(o.label)}</button>`).join('')}<button class="btn ghost" data-k="Escape">Esc</button></div></div>`;
  for (const b of el.querySelectorAll('button[data-k]')) b.onclick = () => key(b.dataset.k);
}

function eventNode(e) {
  const d = document.createElement('div');
  if (e.kind === 'user') { d.className = 'msg-user'; d.title = clock(e.t); d.textContent = e.text; }
  else if (e.kind === 'assistant') { d.className = 'msg-assistant'; d.innerHTML = md(e.text); }
  else if (e.kind === 'command') { d.className = 'marker'; d.textContent = '/' + e.text.replace(/^\//, ''); }
  else if (e.kind === 'compact') { d.className = 'divider'; d.textContent = e.text; }
  else return null;
  return d;
}

function toolNode(e) {
  const det = document.createElement('details');
  det.className = 'tool pending';
  det.dataset.id = e.id;
  const name = e.name.startsWith('mcp__') ? e.name.split('__')[1] : e.name;
  let body = '';
  if (e.diff) {
    const lines = (t, c, p) => t.split('\n').map((x) => `<span class="${c}">${p} ${esc(x)}</span>`).join('');
    body = `<pre class="diff">${lines(e.diff.old, 'del', '−')}${lines(e.diff.new, 'add', '+')}</pre>`;
  } else if (e.detail) body = `<pre>${esc(e.detail)}</pre>`;
  det.innerHTML = `<summary><span class="tname">${esc(name)}</span><span class="ttitle">${esc(e.title)}</span><span class="tstate">…</span></summary>${body}`;
  const r = convo.results.get(e.id);
  if (r) applyResult(det, r);
  return det;
}
function applyResult(det, r) {
  det.classList.remove('pending');
  det.classList.toggle('err', r.error);
  det.querySelector('.tstate').textContent = r.error ? 'failed' : '✓';
  if (r.text && !det.querySelector('.result')) det.insertAdjacentHTML('beforeend', `<div class="lbl result">${r.error ? 'Error' : 'Result'}</div><pre>${esc(r.text)}</pre>`);
}

/** Build nodes for a run of events. Returns a fragment; tracks day dividers and tool groups. */
function buildNodes(events, state) {
  const frag = document.createDocumentFragment();
  for (const e of events) {
    if (e.kind === 'result') {
      convo.results.set(e.id, e);
      const det = (state.root || document).querySelector?.(`details.tool[data-id="${CSS.escape(e.id)}"]`) || frag.querySelector(`details.tool[data-id="${CSS.escape(e.id)}"]`);
      if (det) applyResult(det, e);
      continue;
    }
    const day = e.t ? new Date(e.t).toDateString() : '';
    if (day && day !== state.lastDay) {
      const dv = document.createElement('div'); dv.className = 'divider';
      dv.textContent = new Date(e.t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
      frag.appendChild(dv); state.lastDay = day; state.toolsEl = null;
    }
    if (e.kind === 'tool') {
      if (!state.toolsEl) { state.toolsEl = document.createElement('div'); state.toolsEl.className = 'tools'; frag.appendChild(state.toolsEl); }
      state.toolsEl.appendChild(toolNode(e));
      continue;
    }
    const n = eventNode(e);
    if (n) { frag.appendChild(n); state.toolsEl = null; }
    if (e.kind === 'user' && state === convo && convo.pending.length) checkLanded(convo.pending.shift(), e.text);
  }
  return frag;
}

function appendEvents(events, first) {
  const chat = $('chat'); if (!chat) return;
  if (first) chat.innerHTML = '';
  if (!events.length) { if (first) chat.innerHTML = '<p class="empty">No messages yet.</p>'; return; }
  $('loading')?.remove();
  chat.querySelector(':scope > .empty')?.remove();
  const stick = first || atBottom();
  const frag = buildNodes(events, Object.assign(convo, { root: chat }));
  // A tool group still open at the end of the chat continues across polls.
  chat.appendChild(frag);
  if (stick) toBottom(false); else if (!first) $('jump').hidden = false;
}

let loadingEarlier = false;
async function loadEarlier() {
  const c = convo;
  if (!c || !c.loaded || loadingEarlier || c.oldest <= (c.first || 1)) return;
  loadingEarlier = true;
  try {
    const d = await api(`api/session/${c.id}?before=${c.oldest}`);
    if (convo !== c || !d.events.length) { c.oldest = c.first; return; }
    const chat = $('chat'), sc = $('scroll');
    const h0 = sc.scrollHeight;
    const frag = buildNodes(d.events, { lastDay: '', toolsEl: null, root: chat });
    chat.insertBefore(frag, chat.firstChild);
    sc.scrollTop += sc.scrollHeight - h0;
    c.oldest = d.events[0].n;
  } catch { /* try again on next scroll */ }
  finally { loadingEarlier = false; }
}

function renderTop() {
  const s = convo?.session || host?.sessions.find((x) => x.id === current);
  if (!s) return;
  $('topnav').innerHTML = `<button class="icon-btn back-btn" onclick="location.hash=''" aria-label="Back">‹</button>${avatar(s)}
    <div class="who"><h1>${esc(s.agent)}${s.title ? ` <span style="font-weight:400;color:var(--text-muted)">· ${esc(s.title)}</span>` : ''}</h1>
    <div class="sub">${esc(s.cwd)}${s.branch ? ' · ' + esc(s.branch) : ''}${s.tmux ? ' · tmux ' + esc(s.tmux) : ''}</div></div>
    <span class="pill ${s.state}">${STATE_LABEL[s.state]}</span>
    <button class="icon-btn" id="tog-insp" aria-label="Inspector" title="Inspector">☰</button>`;
  $('tog-insp').onclick = () => {
    if (matchMedia('(max-width: 1180px)').matches) $('shell').classList.toggle('show-inspector');
    else { showInspector = !showInspector; $('shell').classList.toggle('no-inspector', !showInspector); }
  };
  const stop = $('stop'); if (stop) stop.hidden = s.state !== 'working';
  const ta = $('msg'); if (ta) ta.placeholder = `Message ${s.agent}…`;
}

function renderInspector() {
  const el = $('inspector');
  if (!current) {
    const n = host?.sessions.length ?? 0;
    const working = host?.sessions.filter((s) => s.state === 'working').length ?? 0;
    const waiting = host?.sessions.filter((s) => s.state === 'waiting').length ?? 0;
    el.innerHTML = `<div class="insp-sec"><h3>Host</h3><dl class="kv"><dt>Machine</dt><dd>${esc(host?.host ?? '')}</dd><dt>Agents</dt><dd>${n} (${working} working, ${waiting} waiting)</dd><dt>Panes</dt><dd>${host?.panes.length ?? 0} other tmux panes</dd><dt>Updated</dt><dd>${esc(clock(host?.scannedAt))}</dd></dl></div>
      <div class="insp-sec"><h3>Still to come in P1</h3><div class="soon">The Mac app and menu-bar companion, Places (every tailnet page) and the projects list. Then P2: a shared plan and checklist you and the agent both edit.</div></div>`;
    return;
  }
  const s = convo?.session; const m = convo?.meta;
  if (!s) { el.innerHTML = ''; return; }
  const todos = m?.todos?.length ? m.todos.map((t) => `<div class="todo ${esc(t.status)}"><span class="box">${t.status === 'completed' ? '✓' : ''}</span><span>${esc(t.text)}</span></div>`).join('') : '<div class="empty">No to-do list in this session yet.</div>';
  const prs = s.prs.length ? s.prs.slice().reverse().slice(0, 8).map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc((p.repo || '').split('/').pop())} #${esc(p.number ?? '')}</a>`).join('') + (s.prs.length > 8 ? `<div class="empty">and ${s.prs.length - 8} earlier</div>` : '') : '<div class="empty">None</div>';
  const files = m?.files?.length ? m.files.slice(0, 15).map((f) => `<div class="mono" title="${esc(f)}">${esc(f.split('/').slice(-2).join('/'))}</div>`).join('') : '<div class="empty">None yet</div>';
  const links = m?.links?.length ? m.links.slice().reverse().slice(0, 15).map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer" title="${esc(u)}">${esc(u.replace(/^https?:\/\//, ''))}</a>`).join('') : '<div class="empty">None yet</div>';
  const html = `
    <div class="insp-sec"><h3>Now</h3><div style="font-size:14px">${esc(s.nowDoing || '—')}</div><div class="ts">${esc(STATE_LABEL[s.state])} · last activity ${esc(ago(s.lastAt))}</div></div>
    <div class="insp-sec"><h3>Checklist</h3>${todos}</div>
    <div class="insp-sec"><h3>Pull requests</h3><div class="list">${prs}</div></div>
    <div class="insp-sec"><h3>Files changed</h3><div class="list">${files}</div></div>
    <div class="insp-sec"><h3>Links</h3><div class="list">${links}</div></div>
    <div class="insp-sec"><h3>Session</h3><dl class="kv">
      <dt>Folder</dt><dd>${esc(s.cwd)}</dd><dt>Branch</dt><dd>${esc(s.branch || '—')}</dd>
      <dt>tmux</dt><dd>${esc(s.tmux || '—')} ${esc(s.pane || '')}</dd><dt>Model</dt><dd>${esc(s.model || '—')}</dd>
      <dt>Claude</dt><dd>${esc(s.version || '')}</dd><dt>Started</dt><dd>${s.startedAt ? esc(new Date(s.startedAt).toLocaleString()) : '—'}</dd>
    </dl>${s.tmux ? `<div class="soon" style="margin-top:8px">From any terminal: <code>attach ${esc(s.tmux)}</code></div>` : ''}</div>`;
  if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
}

// ── Launcher ──────────────────────────────────────────────────────────────────
async function openLauncher() {
  let agents = [];
  try { agents = (await api('api/agents')).agents; } catch (e) { alert('Could not list agents: ' + e.message); return; }
  const dlg = document.createElement('div');
  dlg.className = 'modal-backdrop';
  dlg.innerHTML = `<div class="modal" role="dialog" aria-label="New session">
    <div class="modal-head"><h2>New session</h2><button class="icon-btn" data-close aria-label="Close">✕</button></div>
    <div class="agent-grid">${agents.map((a) => `<button class="agent-pick" data-key="${esc(a.key)}" style="--c:${color(a.key)}"><span class="avatar" style="background:${color(a.key)}">${initial(a.name)}</span><span>${esc(a.name)}</span>${a.running ? '<span class="run">running</span>' : ''}</button>`).join('')}</div>
    <label class="field">Project <span class="muted">(optional: starts a second copy, e.g. "newsite" makes lee-newsite)</span><input id="proj" placeholder="leave empty for the agent's main session" autocomplete="off" autocapitalize="none"></label>
    <div class="modal-foot"><span id="lmsg" class="muted"></span><button class="btn" id="go" disabled>Launch</button></div>
  </div>`;
  document.body.appendChild(dlg);
  let pick = null;
  const close = () => dlg.remove();
  dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-close]')) close(); });
  const update = () => {
    const proj = dlg.querySelector('#proj').value.trim().toLowerCase();
    const a = agents.find((x) => x.key === pick);
    const go = dlg.querySelector('#go');
    go.disabled = !a;
    if (!a) { dlg.querySelector('#lmsg').textContent = 'Pick an agent.'; return; }
    const sess = proj ? `${a.key}-${proj}` : a.key;
    const running = host?.sessions.find((s) => s.tmux === sess);
    go.textContent = running ? `Open ${sess}` : `Launch ${sess}`;
    dlg.querySelector('#lmsg').textContent = running ? 'Already running.' : `Starts tmux session "${sess}" in agent-${a.key}, running clauded.`;
  };
  for (const b of dlg.querySelectorAll('.agent-pick')) b.onclick = () => { pick = b.dataset.key; dlg.querySelectorAll('.agent-pick').forEach((x) => x.classList.toggle('on', x === b)); update(); };
  dlg.querySelector('#proj').addEventListener('input', update);
  dlg.querySelector('#go').onclick = async () => {
    const proj = dlg.querySelector('#proj').value.trim().toLowerCase();
    const sess = proj ? `${pick}-${proj}` : pick;
    const running = host?.sessions.find((s) => s.tmux === sess);
    if (running) { close(); location.hash = 's=' + running.id; return; }
    const go = dlg.querySelector('#go'); go.disabled = true; go.textContent = 'Starting…';
    try {
      await api('api/launch', { agent: pick, project: proj || undefined });
      dlg.querySelector('#lmsg').textContent = `Started ${sess}. Waiting for Claude Code to come up…`;
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        await loadHost();
        const s = host?.sessions.find((x) => x.tmux === sess);
        if (s) { close(); location.hash = 's=' + s.id; return; }
      }
      dlg.querySelector('#lmsg').textContent = `${sess} is running in tmux, but Claude Code hasn't reported in yet. Check it with "attach ${sess}".`;
    } catch (e) { dlg.querySelector('#lmsg').textContent = 'Not started: ' + e.message; go.disabled = false; go.textContent = `Launch ${sess}`; }
  };
}
window.openLauncher = openLauncher;

route();
loadHost();
setInterval(loadHost, 2000);
setInterval(() => { if (current && !document.hidden) loadConvo(); }, 1000);
setInterval(renderPending, 3000);
