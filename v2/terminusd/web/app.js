// Terminus 2.0 client. Plain JS on purpose for now. The composer (input, status bar, palette,
// Terminal drawer) lives in composer.js; everything that types into a session goes through terminusd.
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
// Crew portraits (Matilda/portraits, served small by terminusd) where there is one; else the letter tile.
const hasFace = (k) => !!k && !!host?.portraits?.includes(k);
const face = (k) => `<img src="${BASE}portrait/${esc(k)}.jpg" alt="" loading="lazy" decoding="async">`;
const avatar = (s) => `<span class="avatar${hasFace(s.agentKey) ? ' photo' : ''}" style="background:${color(s.agentKey)}">${hasFace(s.agentKey) ? face(s.agentKey) : initial(s.agent)}<span class="dot ${s.state}"></span></span>`;
// Codex sessions (OpenAI's agent) sit beside Claude Code's, marked. canType: terminusd can reach it through Codex's service.
const isCodex = (s) => s?.engine === 'codex';
const noReach = (s) => isCodex(s) && !s.canType;
const viewOnly = () => noReach(convo?.session);
const codexTag = (s) => (isCodex(s) ? '<span class="eng" title="This one runs on Codex, OpenAI’s coding agent">Codex</span>' : '');
const codexOpts = (opts) => `<div class="view-opts">${opts.map((o) => `<div>${esc(o.n)}. ${esc(o.label)}</div>`).join('')}<div class="ts">Answer it in the Terminal.</div></div>`;
/** What an agent is asking: a Codex approval comes with everything it's about (choice), the rest is read off the screen. */
const dialog = (x) => (x.choice ? { opts: x.choice.options, question: x.choice.title, body: '' } : parsePrompt(x.prompt));
const dialogKey = (x) => (x?.choice ? x.choice.id : JSON.stringify(x?.prompt || null));
const canAnswer = (x) => !isCodex(x) || !!x.choice?.options.length;
const answerCall = (sid, k, choice) => (choice ? api(`api/session/${sid}/answer`, { id: choice.id, option: Number(k) }) : api(`api/session/${sid}/key`, { key: k }));
function choiceHTML(c) {
  const line = (l) => `<span class="${l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : 'ctx'}">${esc(l)}</span>`;
  const diff = (f) => (f.kind === 'update' ? f.diff.split('\n').filter((l) => !/^(\+\+\+|---) /.test(l)) : f.diff.replace(/\n$/, '').split('\n').map((l) => (f.kind === 'delete' ? '-' : '+') + l)).map(line).join('');
  return `<div class="choice"><b>${esc(c.title)}</b>${c.reason ? `<div>${esc(c.reason)}</div>` : ''}${c.command ? `<pre>${esc(c.command)}</pre>` : ''}${c.cwd ? `<div class="ts">in ${esc(c.cwd)}</div>` : ''}
    ${(c.files ?? []).map((f) => `<div class="ts">${{ add: 'New file', delete: 'Delete' }[f.kind] ?? 'Edit'} ${esc(f.path)}</div><pre class="diff">${diff(f)}</pre>`).join('')}</div>`;
}
const STATE_LABEL = { working: 'Working', waiting: 'Needs you', idle: 'Idle', offline: 'Offline' };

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
// Links. URLs anywhere (bold, backticks, after a colon) open in a new tab, or the default browser in
// the Mac app. Tailnet hosts written without a scheme (julians-mac-mini.….ts.net:5198) count too.
// Paths into a project (~/claude projects/x/…, /Users/…/claude projects/x/…, or repo-relative like
// terminusd/web/app.js:120 in backticks) open in Terminus's file browser; Markdown opens in the viewer.
const URL_RE = /\bhttps?:\/\/[^\s<>`"'\]]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net(?::\d+)?(?:\/[^\s<>`"'\]]*)?/gi;
/** Split trailing punctuation off a matched URL (keeps a ")" that closes a "(" inside it). */
function urlTail(u) {
  let tail = '';
  for (;;) {
    const c = u.slice(-1);
    if (/[.,;:!?*'"]/.test(c) || (c === ')' && (u.match(/\(/g) || []).length < (u.match(/\)/g) || []).length)) { tail = c + tail; u = u.slice(0, -1); } else break;
  }
  return [u, tail];
}
function urlLink(u, label) {
  const href = /^https?:/i.test(u) ? u : 'http://' + u;
  return `<a href="${esc(href)}"${boardRef(href) ? ' class="board-link"' : ''} target="_blank" rel="noopener noreferrer">${label ?? esc(u)}</a>`;
}
/** A link to a Relic board, maybe to one object on it (`…/b/<board>#o=<ref>`): it opens in the board pane. */
function boardRef(u) {
  let x; try { x = new URL(u); } catch { return null; }
  const m = x.hostname === location.hostname && x.host !== location.host && x.pathname.match(/^\/b\/([a-z0-9]{12})\/?$/);
  return m ? { id: m[1], ref: x.hash.match(/^#o=([a-z0-9]{1,16})$/)?.[1] ?? null } : null;
}
const PROJ_RE = /^(?:~|\/Users\/[^/]+)\/claude projects\/([^/]+)(?:\/(.*?))?\/?$/;
function pathTarget(raw) {
  const line = raw.trim().match(/:(\d+)(?::\d+)?$/)?.[1] ?? '';
  const p = raw.trim().replace(/:\d+(?::\d+)?$/, '');
  let m = p.match(PROJ_RE);
  if (m) return { proj: m[1], rel: m[2] || '', line };
  // Repo-relative (only in backticks): needs a slash and a file extension or a trailing slash, no spaces.
  if (convo?.repo?.dir && /^(?:\.\/)?[\w@.-]+(?:\/[\w@.-]+)+\/?$/.test(p) && /\.[a-z0-9]{1,6}$|\/$/i.test(p) && !p.startsWith('/')) {
    const top = convo.repo.dir.match(/\/claude projects\/([^/]+)/)?.[1];
    if (top) return { proj: top, rel: p.replace(/^\.\//, '').replace(/\/$/, ''), line };
  }
  return null;
}
function pathLink(raw, html) {
  const t = pathTarget(raw);
  if (!t) return null;
  return `<a href="#" class="path-link" data-proj="${esc(t.proj)}" data-rel="${esc(t.rel)}" data-line="${esc(t.line)}" title="Open beside the chat">${html}</a>`;
}
function inline(s) {
  const keep = [];
  const hold = (html) => `\u0000${keep.push(html) - 1}\u0000`;
  s = s.replace(/`([^`]+)`/g, (_, c) => {
    const code = `<code>${esc(c)}</code>`;
    const u = c.trim().match(/^(?:https?:\/\/\S+|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net(?::\d+)?(?:\/\S*)?)$/i);
    return hold(u ? urlLink(c.trim(), code) : pathLink(c, code) ?? code);
  });
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, u) => hold(urlLink(u, esc(label))));
  s = s.replace(/(?:~|\/Users\/[a-z0-9_]+)\/claude projects\/[^\s`'"<>*,;)]+/g, (p) => { const t = p.match(/[.:]+$/)?.[0] ?? ''; const q = t ? p.slice(0, -t.length) : p; const l = pathLink(q, esc(q)); return l ? hold(l) + t : p; });
  s = s.replace(URL_RE, (m) => { const [u, tail] = urlTail(m); return hold(urlLink(u)) + tail; });
  s = esc(s)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?=[^*\w]|$)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[i]);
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
let providers = {};
let mapView = localStorage.getItem('terminus.mapView') || 'table';
let mapSort = localStorage.getItem('terminus.mapSort') || 'recent';
const rowDrafts = {};
const rowAnswer = {};          // session -> key being answered from the table
const history = JSON.parse(localStorage.getItem('terminus.history') || '[]');
const drafts = {};             // unsent text per session

function newConvo(id) {
  return { id, seq: 0, first: 0, oldest: 0, results: new Map(), pending: [], lastDay: '', toolsEl: null, since: [], session: null, meta: null, prompt: null, loaded: false };
}

let view = 'factory';        // factory | map | projects | project | convo | agents (a phone's home, phone.js)
let projRoute = null;        // { name, path }
function route() {
  const m = location.hash.match(/^#s=([0-9a-f-]{36})/);
  const next = m ? m[1] : null;
  const pm = location.hash.match(/^#p=([^&]+)(?:&path=(.*))?$/);
  view = next ? 'convo' : pm ? 'project' : location.hash === '#projects' ? 'projects' : location.hash === '#map' ? 'map' : location.hash === '#factory' || !phone() ? 'factory' : 'agents';
  projRoute = pm ? { name: decodeURIComponent(pm[1]), path: decodeURIComponent(pm[2] || '') } : null;
  if (current && convo && $('msg')) { drafts[current] = $('msg').value; saveDraftNow(); }
  closeTray();
  current = next;
  $('shell').classList.toggle('at-home', !current);
  $('shell').classList.toggle('fx-wide', view === 'factory');
  $('shell').classList.remove('show-inspector', 'pad-only');
  convo = current ? newConvo(current) : null;
  if (current) buildConvoShell(); else if (view === 'agents') renderAgents(); else if (view === 'projects') renderProjects(); else if (view === 'project') renderProject(); else if (view === 'factory') { renderFactory(); fxLastPoll = Date.now(); loadFactory(); } else renderHome();
  renderNav();
  renderInspector();
  if (current) { openCached(convo); loadConvo(); }
}
window.addEventListener('hashchange', route);
Act.listeners.add(() => { if (convo) { renderStatus(); renderPrompt(); renderPending(); } if (view === 'map' && host) renderHome(); if (view === 'factory' && fx) { renderQueue(); renderDials(); } });
$('go-factory').onclick = () => { location.hash = ''; };
$('go-home').onclick = () => { location.hash = 'map'; };
$('go-projects').onclick = () => { location.hash = 'projects'; };
$('new-session').onclick = () => openLauncher();

// ?lag=800 adds that much made-up delay to every request: for testing how the app feels on a bad link.
const LAG = Number(new URLSearchParams(location.search).get('lag')) || 0;
async function api(path, body) {
  const opt = body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Terminus': '1' }, body: JSON.stringify(body) };
  const t0 = performance.now();
  let r;
  if (LAG) await new Promise((res) => setTimeout(res, LAG / 2 + Math.random() * LAG / 2));
  try { r = await fetch(BASE + path, opt); } catch (e) { noteFail(); throw e; }
  if (LAG) await new Promise((res) => setTimeout(res, LAG / 2));
  if (body === undefined) noteRtt(performance.now() - t0); // polls measure the link; actions include work on the host
  else Act.lastWrite = performance.now();                  // reads that started before this are stale (see loadConvo)
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || `${r.status}`), { status: r.status, code: d.code, boxText: d.boxText });
  return d;
}

// Every chat on the host: running, offline (its session ended; still readable), and closed (hidden from the sidebar).
const openChats = () => [...(host?.sessions ?? []), ...(host?.offline ?? [])];
const everyChat = () => [...openChats(), ...(host?.closed ?? [])];

let hostBusy = false;
async function loadHost() {
  if (hostBusy) return; // a slow link mustn't stack polls
  hostBusy = true;
  try {
    const t0 = performance.now();
    const h = await api('api/host');
    if (t0 < (Act.lastWrite || 0) && host) { hostBusy = false; lastHostPoll = 0; return; } // stale picture; ask again
    host = h;
    setOnline(true); saveHost(h);
    if (!loadHost.swept) { loadHost.swept = true; Drafts.sweep(new Set(everyChat().map((s) => s.id))); }
    providers = host.providers || providers;
    $('host').textContent = host.host + ' · ' + host.sessions.length + ' agents';
    renderNav(); warmCache();
    if (view === 'agents') renderAgents();
    if (view === 'map') { if (!document.activeElement?.closest?.('.sessions select, .table-bar select')) renderHome(); renderInspector(); }
  } catch (e) { $('host').textContent = 'host unreachable'; if (!e.status) setOnline(false); }
  finally { hostBusy = false; }
}

/** Draw the copy saved on this device, if there is one. loadConvo then fetches only what's newer. */
function openCached(c) {
  const row = everyChat().find((x) => x.id === c.id), r = cachedChat(c.id, row?.chat);
  if (!r) return;
  c.chat = r.chat; c.epoch = r.epoch; c.session = row || r.session; c.savedAt = r.saved;
  c.status = r.status || null; c.repo = r.repo || null; c.meta = r.meta || null;
  c.first = r.first; c.oldest = r.events[0].n; c.seq = r.events[r.events.length - 1].n; c.loaded = true;
  appendEvents(r.events, true);
  fillUp(); toBottom();
  renderTop(); renderInspector(); renderStatus(); renderSync();
}

async function loadConvo() {
  const c = convo;
  if (!current || !c || c.busy) return; // per chat: a slow reply for the last one mustn't hold up this one
  c.busy = true;
  try {
    const t0 = performance.now();
    const d = await api(`api/session/${c.id}?since=${c.seq}`);
    if (convo !== c) return;
    if (d.moved) { adoptSession(c, d.moved); return; }
    if (c.epoch && d.epoch !== c.epoch) { dropCache(c.chat); route(); return; } // the host's history was replaced: start over
    c.epoch = d.epoch; c.chat = d.chat;
    // A read that left before an action landed shows the world before it: keep its new messages, but
    // not its picture of the mode, prompt or state, or controls would flick back to the old value.
    const stale = t0 < (Act.lastWrite || 0);
    if (!stale) { c.session = d.session; c.prompt = d.prompt || null; c.choice = d.choice || null; c.chrome = d.chrome || null; c.ask = d.ask || null; c.aside = d.aside || null; }
    c.meta = d.meta; c.repo = d.repo || null; providers = d.providers || providers;
    if (d.status) c.status = d.status; else if (d.session.state === 'offline') c.status = null;
    setOnline(true);
    const fresh = d.events.filter((e) => e.n > c.seq);
    if (!c.loaded) { c.oldest = fresh.length ? fresh[0].n : d.seq + 1; c.first = d.first; }
    appendEvents(fresh, !c.loaded);
    c.subagents = d.subagents || []; c.activity = d.activity || [];
    markAgentTools(c);
    c.seq = fresh.length ? fresh[fresh.length - 1].n : Math.max(c.seq, d.events.length ? 0 : d.seq);
    c.first = d.first;
    const opening = !c.loaded;
    c.loaded = true; c.synced = !d.behind;
    cacheMerge(d.chat, d, { session: d.session, status: c.status, repo: c.repo, meta: c.meta });
    if (d.behind) setTimeout(loadConvo, 0);
    const low = opening || atBottom();
    paintBars(); if (opening) fillUp();
    if (low) toBottom(); // the bar's buttons add height
    renderTop(); renderInspector(); renderPrompt(); renderPending(); renderStatus(); refreshWork(); renderSync();
  } catch (e) {
    if (!e.status) setOnline(false);
    if (e.status === 404 && convo === c && !c.loaded && (c.misses = (c.misses || 0) + 1) > 5) $('chat').innerHTML = '<p class="empty">This chat isn\'t on the host.</p>';
  } finally { c.busy = false; }
}
/** The agent restarted or cleared: same chat, new Claude Code session. Carry on in place, nothing on screen goes away. */
function adoptSession(c, id) {
  const text = $('msg')?.value ?? '';
  Drafts.set(c.id, ''); Drafts.set(id, text); drafts[id] = text;
  for (const b of document.querySelectorAll('#chat .rewind-btn')) b.remove(); // those messages belong to the old one
  c.id = id; current = id; c.status = null; c.chrome = null; c.prompt = null; c.choice = null; c.ask = null;
  window.history.replaceState(null, '', '#s=' + id);
  loadHost(); setTimeout(loadConvo, 0);
}

/** Start an offline chat's agent again: pick the conversation up, or a new one in the same chat. */
async function wakeChat(op, el) {
  const c = convo; if (!c) return;
  try { await act(`${c.id}:wake`, () => api('api/chat', { sid: c.id, op }), { label: `Starting ${c.session?.agent}`, el }); }
  catch (e) { flash(`Not started: ${e.message}`); }
  loadConvo(); loadHost();
}
async function closeChat(sid, op) {
  try { await api('api/chat', { sid, op }); if (op === 'close' && current === sid) location.hash = ''; } catch (e) { alert(`Not ${op === 'close' ? 'closed' : 'opened'}: ${e.message}`); }
  loadHost();
}

/** The bar across the chat where a session ended, started or restarted. */
function sessionBar(e) {
  const d = document.createElement('div');
  d.className = 'session-bar'; d.dataset.what = e.what;
  const ver = e.from ? ` · ${esc(e.app || 'Claude Code')} ${esc(e.from)} → ${esc(e.version)}` : '';
  const label = { ended: 'Session ended', started: 'New conversation', resumed: 'Picked up again', restarted: e.fresh ? 'Restarted with a new conversation' : 'Restarted' }[e.what] || e.what;
  d.innerHTML = `<span class="bar-t"><b>${label}</b> · ${esc(new Date(e.t).toLocaleDateString([], { month: 'short', day: 'numeric' }))}, ${esc(clock(e.t))}${ver}</span>${e.what === 'ended' ? '<span class="bar-acts" hidden></span>' : ''}`;
  return d;
}
/** Only the bar at the very end of an offline chat offers Resume and Start fresh. */
function paintBars() {
  const chat = $('chat'), s = convo?.session; if (!chat || !s) return;
  const bars = chat.querySelectorAll('.session-bar[data-what="ended"]'), last = bars[bars.length - 1];
  for (const b of bars) {
    const box = b.querySelector('.bar-acts');
    const on = b === last && s.state === 'offline';
    box.hidden = !on;
    if (!on) continue;
    const busy = s.waking || Act.busy(convo.id + ':wake');
    if (isCodex(s)) { setHTML(box, `<span class="ts">To carry it on, in a terminal: <code>codex resume ${esc(s.id)}</code></span>`); continue; }
    if (setHTML(box, busy ? '<span class="spinner"></span> Starting…' : `${s.canResume ? '<button class="btn sm" data-wake="resume" title="Carry on this conversation">Resume</button>' : ''}<button class="btn sm ${s.canResume ? 'ghost' : ''}" data-wake="fresh" title="A new conversation in this same chat">Start fresh</button>`))
      for (const x of box.querySelectorAll('[data-wake]')) x.onclick = () => wakeChat(x.dataset.wake, x);
  }
}

// ── Nav and home ──────────────────────────────────────────────────────────────
function groups() {
  const g = new Map();
  for (const s of host?.sessions ?? []) { if (!g.has(s.group)) g.set(s.group, []); g.get(s.group).push(s); }
  return [...g.entries()].sort((a, b) => (a[0] === 'Crew' ? -1 : b[0] === 'Crew' ? 1 : a[0].localeCompare(b[0])));
}

// ── Sidebar: a live, miniature Factory ────────────────────────────────────────
// Pinned agents stay on top in the order she pinned them. Everyone else floats by activity: needs-you
// first, then whoever did something most recently. Rows are keyed and glide to new places (FLIP), and
// the list never reorders while the pointer is over it, so nothing jumps under a click.
const PINS = 'terminus.pins';
// The tmux name survives /clear (new session id). Two chats can share one: only the one the server
// files under that name (chat 'tmux:<name>') goes by it, so every row's key is its own.
const pinKey = (s) => (s.tmux && (!s.chat || s.chat === 'tmux:' + s.tmux) ? s.tmux : s.id);
const pins = () => { try { return JSON.parse(localStorage.getItem(PINS) || '[]'); } catch { return []; } };
function togglePin(s) {
  const L = pins(), k = pinKey(s), i = L.indexOf(k);
  if (i >= 0) L.splice(i, 1); else L.push(k);
  try { localStorage.setItem(PINS, JSON.stringify(L)); } catch {}
  navHeld = false; renderNav(true);
}
let navHeld = false; // pointer over the list: hold the order
function activityAt(s) {
  if (s.state === 'working') return Date.now();
  return s.lastAt ? Date.parse(s.lastAt) : 0;
}
function navOrder() {
  const P = pins(), list = openChats();
  const pinned = P.map((k) => list.find((s) => pinKey(s) === k)).filter(Boolean);
  const loose = list.filter((s) => !pinned.includes(s));
  const off = loose.filter((s) => s.state === 'offline').sort((a, b) => Date.parse(b.endedAt || b.lastAt || 0) - Date.parse(a.endedAt || a.lastAt || 0));
  const rest = loose.filter((s) => s.state !== 'offline').sort((a, b) =>
    (a.state === 'waiting' ? 0 : 1) - (b.state === 'waiting' ? 0 : 1) || activityAt(b) - activityAt(a));
  return { pinned, rest, off };
}

function renderNav(force) {
  $('go-home').classList.toggle('active', view === 'map');
  $('go-factory').classList.toggle('active', view === 'factory');
  const nq = typeof queue === 'function' && fx ? queue().items.length : 0;
  $('go-factory').querySelector('.nav-n').textContent = nq ? String(nq) : '';
  $('go-projects').classList.toggle('active', view === 'projects' || view === 'project');
  if (!host) return;
  const nav = $('nav');
  if (!nav._bound) {
    nav._bound = true;
    nav.addEventListener('pointerenter', () => { navHeld = true; });
    nav.addEventListener('pointerleave', () => { navHeld = false; renderNav(); });
  }
  const { pinned, rest, off } = navOrder();
  // Labels and rows in order; each row element is reused by key so it can glide.
  const want = [];
  if (pinned.length) want.push({ label: 'Pinned' });
  for (const s of pinned) want.push({ s, pin: true });
  want.push({ label: rest.some((s) => s.state !== 'idle') ? 'Live' : 'Agents' });
  for (const s of rest) want.push({ s });
  if (off.length) want.push({ label: 'Offline' });
  for (const s of off) want.push({ s });
  const old = new Map();
  for (const el of nav.querySelectorAll('[data-k]')) {
    if (old.has(el.dataset.k)) el.remove(); // never two rows for one key: the extra would stay for good
    else old.set(el.dataset.k, el);
  }
  const first = new Map([...old].map(([k, el]) => [k, el.getBoundingClientRect().top]));
  const els = want.map((w) => {
    const k = w.label ? 'label:' + w.label : 'row:' + pinKey(w.s);
    let el = old.get(k);
    if (!el) { el = document.createElement(w.label ? 'div' : 'a'); el.dataset.k = k; }
    if (w.label) { el.className = 'nav-label'; el.textContent = w.label; }
    else navRow(el, w.s, !!w.pin);
    old.delete(k);
    return el;
  });
  for (const el of old.values()) if (!el.classList.contains('nav-panes')) el.remove();
  // Hold the order while she's pointing at the list (contents still update in place).
  const sameOrder = els.every((el, i) => nav.children[i] === el);
  if (!sameOrder && (!navHeld || force)) {
    els.forEach((el, i) => { if (nav.children[i] !== el) nav.insertBefore(el, nav.children[i] || null); });
    for (const el of els) {
      const was = first.get(el.dataset.k); if (was == null) continue;
      const dy = was - el.getBoundingClientRect().top;
      if (Math.abs(dy) > 1) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.7,.2,1)' });
    }
  } else if (!sameOrder) for (const el of els) if (!el.parentNode) nav.appendChild(el);
  // Other tmux panes stay at the bottom, folded.
  const panes = host.panes.filter((p) => p.command !== 'zsh' && p.command !== 'bash');
  let pe = nav.querySelector('.nav-panes');
  if (!pe) { pe = document.createElement('details'); pe.className = 'nav-panes'; pe.dataset.k = 'panes'; }
  setHTML(pe, panes.length ? `<summary class="nav-label">Other panes · ${panes.length}</summary>` + panes.map((p) => `<div class="nav-pane"><span>${esc(p.session)}</span><b>${esc(p.windowName)} · ${esc(p.command)}</b></div>`).join('') : '');
  nav.appendChild(pe);
  // Chats she closed: out of the way, never gone.
  let ce = nav.querySelector('.nav-closed');
  if (!ce) { ce = document.createElement('details'); ce.className = 'nav-panes nav-closed'; ce.dataset.k = 'closed'; }
  if (setHTML(ce, host.closed?.length ? `<summary class="nav-label">Closed chats · ${host.closed.length}</summary>` + host.closed.map((s) => `<div class="nav-pane"><a href="#s=${s.id}">${esc(s.agent)}</a><button class="linkish" data-reopen="${s.id}">Reopen</button></div>`).join('') : ''))
    for (const b of ce.querySelectorAll('[data-reopen]')) b.onclick = () => closeChat(b.dataset.reopen, 'open');
  nav.appendChild(ce);
}
function navRow(el, s, pinned) {
  el.className = `nav-item nav-live ${s.state}${s.id === current ? ' active' : ''}${pinned ? ' pinned' : ''}`;
  el.href = '#s=' + s.id;
  const extra = s.tmux && !s.tmux.toLowerCase().startsWith(s.agentKey) ? ` <span class="nav-tmux">· ${esc(s.tmux)}</span>` : '';
  const out = (s.subagents ?? []).filter((x) => x.running).length;
  const sub = s.state === 'offline' ? (s.waking ? 'Starting…' : `Offline${s.lastText ? ' · ' + esc(s.lastText.replace(/[*#`>|]+/g, '').replace(/\s+/g, ' ').slice(0, 90)) : ''}`)
    : s.state === 'waiting' ? `<span class="nav-q">Needs you${s.prompt || s.choice ? ': ' + esc(s.choice?.command || dialog(s).question).slice(0, 80) : ''}</span>`
    : s.state === 'working' ? `⟳ ${esc(s.nowDoing || 'Working…')}`
    : esc((s.lastText || s.title || s.cwd).replace(/[*#`>|]+/g, '').replace(/\s+/g, ' ').slice(0, 100));
  const when = s.state === 'working' ? 'now' : s.lastAt ? ago(s.lastAt).replace(' ago', '').replace('just now', 'now') : '';
  const proj = s.repo ? ` <span class="nav-proj${s.focusLocked ? ' locked' : ''}" title="Focus: ${esc(s.repo)}${s.focusLocked ? ' (locked)' : ' (auto)'}">${s.focusLocked ? LOCK_SVG : ''}${esc(s.repo)}</span>` : '';
  const html = `${avatar(s)}<span class="txt"><span class="name">${esc(s.agent)}${codexTag(s)}${extra}${proj}</span><span class="sub">${sub}</span></span>
    <span class="nav-meta">${out ? `<span class="nav-out" title="${out} subagent${out > 1 ? 's' : ''} on missions"><span class="hl-i" aria-hidden="true">⑂</span>${out}</span>` : ''}<span class="nav-when">${esc(when)}</span>
    <button class="nav-pin" title="${pinned ? 'Unpin' : 'Pin to the top'}" aria-label="${pinned ? 'Unpin' : 'Pin'}">${pinned ? '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M9 3h6l-1 6 4 4H6l4-4z"/><path d="M12 13v8" fill="none"/></svg>' : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M9 3h6l-1 6 4 4H6l4-4z"/><path d="M12 13v8" fill="none"/></svg>'}</button>${s.state === 'offline' && !pinned ? '<button class="nav-close" title="Close this chat (its history is kept)" aria-label="Close chat">✕</button>' : ''}</span>`;
  if (setHTML(el, html)) {
    el.querySelector('.nav-pin').onclick = (e) => { e.preventDefault(); e.stopPropagation(); togglePin(s); };
    const x = el.querySelector('.nav-close'); if (x) x.onclick = (e) => { e.preventDefault(); e.stopPropagation(); closeChat(s.id, 'close'); };
  }
}

function renderHome() {
  $('topnav').innerHTML = `${HOME_BTN}<div class="who"><h1>Host map</h1><div class="sub">${esc(host?.host ?? '')} · updated ${esc(clock(host?.scannedAt))}</div></div><button class="btn" onclick="openLauncher()">＋ New session</button>`;
  if (!host) { $('center').innerHTML = '<div class="map"><p class="empty">Looking for sessions…</p></div>'; return; }
  const att = host.sessions.filter((s) => s.state !== 'idle')
    .sort((a, b) => (a.state === 'waiting' ? -1 : 1) - (b.state === 'waiting' ? -1 : 1))
    .map((s) => `<a class="attn ${s.state}" href="#s=${s.id}">${avatar(s)} <b>${esc(s.agent)}</b>&nbsp;${s.state === 'waiting' ? 'needs a yes' : 'is working'}</a>`).join('');
  // Keep anything typed in the table's reply boxes across refreshes.
  const focusId = document.activeElement?.dataset?.reply;
  const caret = focusId ? document.activeElement.selectionStart : 0;
  for (const i of document.querySelectorAll('input[data-reply]')) rowDrafts[i.dataset.reply] = i.value;
  let h = `<div class="map"><div class="map-bar"><div class="attention">${att || '<span class="attn">Everyone\'s idle.</span>'}</div>
    <div class="seg">${['table', 'cards'].map((v) => `<button data-view="${v}" class="${mapView === v ? 'on' : ''}">${v === 'table' ? 'Table' : 'Cards'}</button>`).join('')}</div></div>`;
  if (mapView === 'table') h += tableHTML();
  else for (const [name, list] of groups()) h += `<h2>${esc(name)}</h2><div class="cards">` + list.map(card).join('') + '</div>';
  if (host.offline?.length) h += `<h2>Offline</h2><div class="panes">` + host.offline.map((s) => `<a class="pane" href="#s=${s.id}">${avatar(s)} <b>${esc(s.agent)}${codexTag(s)}</b><br><span class="ts">since ${esc(ago(s.endedAt))}</span></a>`).join('') + '</div>';
  if (host.panes.length) h += `<h2>Other tmux panes</h2><div class="panes">` + host.panes.map((p) => `<div class="pane"><b>${esc(p.session)}</b> · ${esc(p.windowName)}<br><span class="chip">${esc(p.command)}</span> <span class="ts">${esc(p.path)}</span></div>`).join('') + '</div>';
  const keep = $('center').scrollTop;
  $('center').innerHTML = h + '</div>';
  $('center').scrollTop = keep;
  bindMap(focusId, caret);
}
const SORTS = { recent: 'Latest activity', needs: 'Needs me first', agent: 'Agent', repo: 'Repo' };
function sortedSessions() {
  const L = (s) => (s.lastAt ? Date.parse(s.lastAt) : 0);
  const rank = { waiting: 0, working: 1, idle: 2 };
  const list = (host?.sessions ?? []).slice();
  if (mapSort === 'needs') list.sort((a, b) => rank[a.state] - rank[b.state] || L(b) - L(a));
  else if (mapSort === 'agent') list.sort((a, b) => a.agent.localeCompare(b.agent));
  else if (mapSort === 'repo') list.sort((a, b) => (a.repo || '~').localeCompare(b.repo || '~') || L(b) - L(a));
  else list.sort((a, b) => L(b) - L(a));
  return list;
}
function tableHTML() {
  const rows = sortedSessions().map((s) => {
    let latest, actions = '';
    if (s.state === 'waiting' && s.prompt) {
      const p = dialog(s);
      latest = `<div class="q"><span class="q-i">❓ </span>${esc(p.question)}${s.choice ? ` <code>${esc(s.choice.command || (s.choice.files ?? []).map((f) => f.path).join(', '))}</code>` : ''}</div>`;
      const lk = Act.busy(s.id + ':answer'), ph = Act.phase(s.id + ':answer'), who = rowAnswer[s.id];
      if (!canAnswer(s)) actions = codexOpts(p.opts);
      else actions = `<div class="row-opts${lk ? ' answering' : ''}">${p.opts.map((o) => `<button class="btn sm ${o.n === '1' ? '' : 'ghost'}${who === o.n ? ' is-' + ph : ''}" data-key="${o.n}" data-sid="${s.id}" title="${esc(o.label)}" ${lk ? 'disabled' : ''}>${esc(o.n)}. ${esc(o.label.length > 22 ? o.label.slice(0, 21) + '…' : o.label)}</button>`).join('')}${s.choice ? '' : `<button class="btn sm ghost${who === 'Escape' ? ' is-' + ph : ''}" data-key="Escape" data-sid="${s.id}" ${lk ? 'disabled' : ''}>Esc</button>`}</div>`;
    } else if (s.state === 'working') latest = `<div class="now">⟳ ${esc(s.nowDoing || 'Working…')}</div>`;
    if (running(s).length) latest += `<div class="row-missions">${running(s).map((x) => missionRow(s.id, x)).join('')}</div>`;
    else if (!latest) latest = `<div class="said">${esc((s.lastText || s.nowDoing || '—').replace(/[*#`>|]+/g, '').replace(/\s+/g, ' ').slice(0, 260))}</div>`;
    return `<tr class="${s.state}">
      <td class="c-light"><span class="dot ${s.state}"></span></td>
      <td class="c-agent"><a href="#s=${s.id}">${avatar(s)}<span><b>${esc(s.agent)}${codexTag(s)}</b><span class="ts">${esc(s.tmux || '')}</span></span></a></td>
      <td class="c-repo">${s.repo ? `<span class="repo-chip">⎇ ${esc(s.repo)}</span>` : '<span class="muted">—</span>'}<div class="ts">${esc(s.title || '')}</div></td>
      <td class="c-latest">${latest}${actions}</td>
      <td class="c-when">${esc(ago(s.lastAt))}</td>
      <td class="c-act">
        ${noReach(s) ? '<div class="ts">Type in its terminal</div>' : `<form class="row-reply" data-sid="${s.id}"><input data-reply="${s.id}" placeholder="Reply to ${esc(s.agent)}…" autocomplete="off"><button class="btn sm${Act.cls(s.id + ':send')}" type="submit" ${Act.busy(s.id + ':send') ? 'disabled' : ''}>${Act.busy(s.id + ':send') ? 'Sending…' : 'Send'}</button></form>`}
        <div class="row-btns">${!noReach(s) && (s.state === 'working' || Act.busy(s.id + ':stop')) ? `<button class="btn sm ghost${Act.cls(s.id + ':stop')}" data-key="Escape" data-sid="${s.id}" ${Act.busy(s.id + ':stop') ? 'disabled' : ''}>${Act.busy(s.id + ':stop') ? 'Stopping…' : 'Stop'}</button>` : ''}<a class="btn sm ghost" href="#s=${s.id}">Open</a></div>
      </td></tr>`;
  }).join('');
  return `<div class="table-bar"><label class="muted">Sort <select data-sort>${Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${k === mapSort ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
    <div class="table-wrap"><table class="sessions"><thead><tr><th></th><th>Agent</th><th>Repo</th><th>Latest</th><th>When</th><th>Quick reply</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
function bindMap(focusId, caret) {
  bindMissions($('center'));
  for (const b of document.querySelectorAll('.seg button[data-view]')) b.onclick = () => { mapView = b.dataset.view; localStorage.setItem('terminus.mapView', mapView); renderHome(); };
  const sel = document.querySelector('select[data-sort]');
  if (sel) sel.onchange = () => { mapSort = sel.value; localStorage.setItem('terminus.mapSort', mapSort); renderHome(); };
  for (const i of document.querySelectorAll('input[data-reply]')) {
    i.value = rowDrafts[i.dataset.reply] || '';
    if (!i.value) i.value = Drafts.get('row.' + i.dataset.reply);
    i.oninput = () => { rowDrafts[i.dataset.reply] = i.value; Drafts.set('row.' + i.dataset.reply, i.value); };
    if (i.dataset.reply === focusId) { i.focus(); try { i.setSelectionRange(caret, caret); } catch {} }
  }
  for (const f of document.querySelectorAll('form.row-reply')) f.onsubmit = async (e) => {
    e.preventDefault();
    const sid = f.dataset.sid, inp = f.querySelector('input'), text = inp.value;
    if (!text.trim()) return;
    try {
      const r = await act(`${sid}:send`, () => api(`api/session/${sid}/send`, { text }), { label: 'Sending', el: f.querySelector('button') });
      if (r?.absorbed) return;
      rowDrafts[sid] = ''; Drafts.set('row.' + sid, '');
      const i = document.querySelector(`input[data-reply="${sid}"]`); if (i) i.value = '';
      loadHost();
    } catch (err) { alert('Not sent: ' + err.message); }
  };
  for (const b of document.querySelectorAll('button[data-key][data-sid]')) b.onclick = async () => {
    const sid = b.dataset.sid, k = b.dataset.key;
    const s0 = host?.sessions.find((x) => x.id === sid);
    const stopping = k === 'Escape' && s0?.state === 'working';
    const lock = stopping ? `${sid}:stop` : `${sid}:answer`;
    const before = dialogKey(s0), choice = stopping ? null : s0?.choice;
    rowAnswer[sid] = k;
    try {
      await act(lock, () => answerCall(sid, k, choice), {
        label: stopping ? 'Stopping' : `Answering ${k}`, el: b,
        settle: () => { const s = host?.sessions.find((x) => x.id === sid); return !s || (stopping ? s.state !== 'working' : s.state !== 'waiting' || dialogKey(s) !== before); },
        settleMs: 6000,
      });
    } catch (err) { alert("Didn't reach the session: " + err.message); }
    finally { delete rowAnswer[sid]; renderHome(); }
  };
}

function card(s) {
  const prs = s.prs.length ? `<span class="chip">${s.prs.length} PR${s.prs.length > 1 ? 's' : ''}</span>` : '';
  return `<a class="card" href="#s=${s.id}" style="--c:${color(s.agentKey)}">
    <div class="card-top">${avatar(s)}<span class="card-name">${esc(s.agent)}${codexTag(s)}</span><span class="pill ${s.state}">${STATE_LABEL[s.state]}</span></div>
    ${s.title ? `<div class="card-title">${esc(s.title)}</div>` : ''}
    <div class="card-now">${esc(s.nowDoing || '—')}</div>
    <div class="card-meta">${missionsChip(s)}${s.branch ? `<span class="chip">${esc(s.branch)}</span>` : ''}${prs}<span>${esc(ago(s.lastAt))}</span>${s.tmux ? `<span>tmux ${esc(s.tmux)}</span>` : ''}</div>
  </a>`;
}

// ── Conversation ──────────────────────────────────────────────────────────────
function buildConvoShell() {
  const s = everyChat().find((x) => x.id === current);
  if (s) { convo.session = s; renderTop(); }
  $('center').innerHTML = `
    <div class="convo">
      <div class="syncbar" id="syncbar" hidden></div>
      <div class="scroll" id="scroll"><div class="chat" id="chat"><p class="empty" id="loading">Loading conversation…</p></div><div class="tail" id="tail"></div></div>
      <button class="jump" id="jump" hidden>↓ New messages</button>
      ${composerHTML(s)}
    </div>`;
  const sc = $('scroll');
  sc.addEventListener('scroll', () => { if (atBottom()) $('jump').hidden = true; if (sc.scrollTop < 80) loadEarlier(); });
  $('jump').onclick = () => toBottom(true);
  keepLow(sc);
  bindComposer();
}

function autosize() { const ta = $('msg'); if (!ta) return; ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 240) + 'px'; }
const atBottom = () => { const sc = $('scroll'); return !sc || sc.scrollHeight - sc.scrollTop - sc.clientHeight < 120; };
function toBottom(smooth) { const sc = $('scroll'); if (sc) sc.scrollTo({ top: sc.scrollHeight, behavior: smooth ? 'smooth' : 'auto' }); $('jump') && ($('jump').hidden = true); }

async function submit(clear) {
  const ta = $('msg');
  const att = attachmentText();
  if (att === null) { flash('Still uploading. Send again in a moment.'); nudge($('send')); return; }
  const typed = ta.value;
  const text = att ? (typed.trim() ? typed.replace(/\s+$/, '') + '\n\n' + att : att) : typed;
  if (!text.trim() || !convo) return;
  if (convo.session?.state === 'offline') { flash(`${convo.session.agent} is offline. Your message is kept here; resume the chat to send it.`); nudge($('send')); return; }
  // These two have a version here that avoids a trap: Claude Code's /restart refuses while Remote Control
  // is on, and Enter in its /model menu saves the default for every new session.
  const own = { '/restart': isCodex(convo.session) ? undefined : openRestartMenu, '/model': openModelMenu }[text.trim()];
  if (own) { ta.value = ''; Drafts.set(convo.id, ''); autosize(); return own($('statusbar').querySelector('[data-act=model]') || $('send')); }
  const how = sendMode();
  if (how === 'side') return askSide(typed, clear);
  const c = convo;
  if (c.keepOnce) c.sendAs = c.keepOnce = null;
  saveDraftNow(); closePalette();
  // The "sent" note goes up before the request: on a slow link the message can show up in the
  // conversation before the request returns, and the note has to be there to match it.
  const pend = /^\s*[\/!]/.test(text) || Act.busy(`${c.id}:send`) ? null : { text, at: Date.now(), queued: c.session?.state === 'working' };
  if (pend) { c.pending.push(pend); renderPending(); if (phone()) { ta.classList.add('gone'); toBottom(false); } }
  try {
    // Locked per session: Enter held down or a double click sends once. The text stays in the box
    // (and in storage) until the host says it was typed.
    const r = await act(`${c.id}:send`, () => api(`api/session/${c.id}/send`, clear ? { text, clear: true } : { text }), { label: 'Sending', el: $('send') });
    if (r?.absorbed) { if (pend) c.pending = c.pending.filter((p) => p !== pend); return; }
    if (r?.chrome) c.chrome = r.chrome;
    if (ta.value === typed) ta.value = '';
    if (att) clearAttachments();
    drafts[c.id] = ''; Drafts.set(c.id, ta.value); autosize();
    if (history[history.length - 1] !== text) { history.push(text); while (history.length > 50) history.shift(); localStorage.setItem('terminus.history', JSON.stringify(history)); }
    pend && (pend.at = Date.now()); // the "hasn't shown up yet" clock starts once it's typed
    renderPending(); toBottom(true);
    setTimeout(loadConvo, 400);
  } catch (e) { if (pend) { c.pending = c.pending.filter((p) => p !== pend); renderPending(); } onSendError(e, text, (cl) => submit(cl)); }
  finally { ta.classList.remove('gone'); renderSendState(); ta.focus(); }
}

/** Answer a prompt (1–9, Esc) or press a key. Answers lock the whole card until the prompt changes. */
async function key(k, el) {
  if (!convo) return;
  const c = convo;
  const answering = c.session?.state === 'waiting' && /^(\d|Escape|Enter)$/.test(k);
  const before = dialogKey(c), choice = answering && k !== 'Escape' ? c.choice : null;
  if (answering) { c.answering = k; renderPrompt(); }
  try {
    const r = await act(answering ? `${c.id}:answer` : `${c.id}:key:${k}`, () => answerCall(c.id, k, choice), {
      label: answering ? `Answering ${k === 'Escape' ? 'Esc' : k}` : `Key ${k}`, el,
      settle: answering ? () => convo !== c || c.session?.state !== 'waiting' || dialogKey(c) !== before : null,
      settleMs: 6000,
      onTimeout: () => flash("Sent, but the question hasn't changed yet. Open the Terminal to check.", false),
    });
    if (r?.absorbed) return;
    if (r?.chrome) c.chrome = r.chrome;
    if (!answering) setTimeout(loadConvo, 300);
  } catch (e) { flash(`Didn't reach the session: ${e.message}`); }
  finally { if (answering) { c.answering = null; renderPrompt(); } }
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

function renderQueued() {
  const el = $('queued'); if (!el || !convo) return;
  const all = convo.meta?.queue ?? [], q = all.filter((x) => !x.peer), from = all.filter((x) => x.peer);
  if (!all.length) { el.hidden = true; setHTML(el, ''); return; }
  el.hidden = false;
  const busy = Act.busy(convo.id + ':pull');
  if (setHTML(el, from.map((x) => peerCard({ ...x.peer, text: x.text, t: x.t }, 'not read yet')).join('') + (!q.length ? '' : `<div class="q-h"><span>Waiting in Claude Code's queue (${q.length}): it reads ${q.length > 1 ? 'these' : 'this'} when it finishes its step</span><button class="btn sm ghost${Act.cls(convo.id + ':pull')}" id="q-pull" ${busy ? 'disabled' : ''} title="Take queued messages back into the box to edit them">Pull back</button></div>${q.map((x) => `<div class="q-i">${esc(x.text.replace(/\s+/g, ' '))}</div>`).join('')}`)) && q.length) {
    $('q-pull').onclick = async () => {
      const c = convo;
      if (c.chrome?.input?.text) { flash("The terminal's box has text; clear it first."); return; }
      try { await act(c.id + ':pull', () => api(`api/session/${c.id}/key`, { key: 'Up' }), { label: 'Pulling back', el: $('q-pull'), settleMs: 4000, settle: () => !!c.chrome?.input?.text || !(c.meta?.queue ?? []).some((x) => !x.peer) }); }
      catch (e) { flash(e.message); }
    };
  }
}

function renderPending() {
  renderQueued();
  const el = $('pending-note'); if (!el || !convo) return;
  const now = Date.now();
  convo.pending = convo.pending.filter((p) => now - p.at < 120000);
  renderTail();
  if (!convo.pending.length) { el.hidden = true; el.innerHTML = ''; return; }
  const p = convo.pending[convo.pending.length - 1];
  const late = now - p.at > 20000;
  el.hidden = false;
  if (Act.busy(convo.id + ':send')) { el.innerHTML = '<span class="spinner"></span> Typing it into the session…'; return; }
  el.innerHTML = `<span class="spinner"></span> ${late ? 'Sent, but it hasn\'t shown up in the conversation yet. Check the terminal (it may be waiting on something).' : p.queued || convo.session?.state === 'working' ? 'Sent. It will be read when the agent finishes its current step.' : 'Sent…'}`;
}

function parsePrompt(lines) {
  const opts = [];
  for (const l of lines || []) { const m = l.match(/^\s*(?:[❯>]\s*)?(\d)\.\s+(.+?)\s*$/); if (m) opts.push({ n: m[1], label: m[2] }); }
  const body = (lines || []).filter((l) => !/^\s*(?:[❯>]\s*)?\d\.\s+/.test(l) && !/^\s{4,}\S/.test(l) && !/(Enter to (select|confirm)|Esc to cancel|to navigate)/i.test(l))
    .join('\n').replace(/[─━═▔╭╮╰╯│┃]+/g, '').replace(/\n{3,}/g, '\n\n').trim();
  const question = body.split('\n').map((x) => x.replace(/^[⏺●☐\s]+/, '').trim()).filter(Boolean).reverse().find((x) => /\?$/.test(x)) || body.split('\n').filter(Boolean).pop() || '';
  return { opts, body, question };
}

function renderPrompt() {
  const el = $('prompt'); if (!el || !convo) return;
  const lines = convo.prompt;
  if (convo.ask && convo.session?.state === 'waiting') {
    // A question or plan we can read from the transcript: a real form instead of scraped text.
    if (el._html) { el.innerHTML = ''; el._html = null; }
    mountForm(el, convo.id, convo.ask, lines, convo.session.agent);
    return;
  }
  if (el.dataset.pid) unmountForm(el);
  const ch = convo.choice;
  if (!(lines || ch) || convo.session?.state !== 'waiting') { setHTML(el, ''); return; }
  const opts = ch ? ch.options.slice() : [];
  if (!ch) for (const l of lines) { const m = l.match(/^\s*(?:[❯>]\s*)?(\d)\.\s+(.+?)\s*$/); if (m) opts.push({ n: m[1], label: m[2] }); }
  const body = ch ? '' : lines.filter((l) => !/^\s*(?:[❯>]\s*)?\d\.\s+/.test(l) && !/^\s{4,}\S/.test(l) && !/(Enter to (select|confirm)|Esc to cancel)/.test(l))
    .join('\n').replace(/[─━═▔╭╮╰╯│┃]+/g, '').replace(/\n{3,}/g, '\n\n').trim();
  const ans = convo.answering, phase = Act.phase(convo.id + ':answer');
  const b = (k, label, primary) => `<button class="btn ${primary ? '' : 'ghost'}${ans === k ? ' is-' + (phase || 'traversing') : ''}" data-k="${k}" ${ans ? 'disabled' : ''}>${label}</button>`;
  const peer = /wants to (message|send)|message from|from another session/i.test(body);
  const html = `<div class="prompt-card${ans ? ' answering' : ''}${peer ? ' urgent' : ''}"><div class="prompt-head">${esc(convo.session.agent)} ${peer ? 'is holding a message from another session (it expires after 5 minutes)' : 'is asking'}${ans ? `<span class="prompt-state">${phase === 'settling' ? `Sent · waiting for ${isCodex(convo.session) ? 'Codex' : 'Claude Code'}…` : 'Sending…'}</span>` : ''}</div>${ch ? choiceHTML(ch) : `<pre>${esc(body)}</pre>`}
    <div class="prompt-opts">${!canAnswer({ engine: convo.session.engine, choice: ch }) ? codexOpts(opts) : opts.map((o) => b(o.n, `${esc(o.n)}. ${esc(o.label)}`, o.n === '1')).join('') + (ch ? '' : b('Escape', 'Esc'))}<button class="btn ghost" data-k="term">⌨ Terminal</button></div></div>`;
  if (setHTML(el, html)) for (const x of el.querySelectorAll('button[data-k]')) x.onclick = () => (x.dataset.k === 'term' ? openTerm(false) : key(x.dataset.k, x));
}

/**
 * Rewind to before one of her messages: terminusd opens Claude Code's rewind menu, finds that
 * message, and returns what can be restored. She picks here; Cancel backs out. The whole dialog
 * holds one lock, so nothing else types into the pane meanwhile.
 */
async function rewindTo(e, btn) {
  const c = convo; if (!c) return;
  if (c.session?.state === 'working') { flash('Stop the agent first, then rewind.'); nudge(btn); return; }
  const lock = `${c.id}:rewind`;
  let choose = null;
  const pick = new Promise((res) => { choose = res; });
  const pop = openPopover(btn, `<div class="pop-h">Rewind to before this message</div><div class="pop-q">${esc(e.text.replace(/\s+/g, ' ').slice(0, 140))}</div><div class="pop-opts" id="rw-opts"><span class="muted"><span class="spinner"></span> Opening Claude Code's rewind…</span></div>`, null, 'rewind');
  const done = (v) => { choose(v); };
  // Closing the popover any way (Esc, click outside) counts as Cancel.
  const obs = new MutationObserver(() => { if (!document.body.contains(pop)) { obs.disconnect(); done(null); } });
  obs.observe(document.body, { childList: true });
  try {
    await act(lock, async () => {
      const r = await api(`api/session/${c.id}/rewind`, { text: e.text });
      const box = document.getElementById('rw-opts');
      if (box) {
        box.innerHTML = r.options.map((o) => `<button class="btn sm ${/never mind/i.test(o.label) ? 'ghost' : ''}" data-n="${o.n}">${esc(o.label)}</button>`).join('') + '<button class="btn sm ghost" data-n="0">Cancel</button>';
        for (const b of box.querySelectorAll('button')) b.onclick = () => done(Number(b.dataset.n) && !/never mind/i.test(b.textContent) ? Number(b.dataset.n) : null);
      }
      const n = await pick;
      obs.disconnect(); closePopover();
      if (n) {
        await api(`api/session/${c.id}/rewind`, { choose: n });
        flash('Rewound. Anything it gave back is in the box above.', true);
        // The transcript keeps the undone turns; mark the point so the chat doesn't read as if they still count.
        $('chat')?.insertAdjacentHTML('beforeend', `<div class="divider rewound">↶ Rewound to before “${esc(e.text.replace(/\s+/g, ' ').slice(0, 60))}”. What's above that point was undone for the agent.</div>`);
      }
      else await api(`api/session/${c.id}/rewind`, { cancel: true });
    }, { label: 'Rewinding', el: btn, settle: () => convo !== c || !!c.chrome?.input?.present, settleMs: 6000 });
  } catch (err) {
    obs.disconnect(); closePopover();
    flash(err.message);
    try { await api(`api/session/${c.id}/rewind`, { cancel: true }); } catch {}
  }
  setTimeout(loadConvo, 300);
}

/** Another agent's message to this one, closed: who it's from and its first line. It opens to the whole text. */
function peerCard(e, note = '') {
  const [first, ...rest] = e.text.split('\n');
  return `<details class="peer" title="${esc(clock(e.t))}"><summary>${avatar({ agentKey: e.key || '', agent: e.from, state: '' })}<span class="peer-h"><b>Message from ${esc(e.from)}</b>${note ? ` <span class="ts">${esc(note)}</span>` : ''}<span class="peer-l">${esc(first)}</span></span></summary><div class="msg-assistant">${md(rest.join('').trim() ? e.text : first)}</div></details>`;
}

function sentNode(e) {
  const d = document.createElement('div');
  d.className = 'msg-sent';
  const sid = e.sid || convo?.id;
  const href = (f) => `${BASE}api/sent?sid=${encodeURIComponent(sid)}&path=${encodeURIComponent(f)}`;
  d.innerHTML = `<div class="sent-head">${e.made ? 'Made a picture' : `${CLIP_SVG} Sent you ${e.files.length === 1 ? 'a file' : e.files.length + ' files'}`}</div>${e.caption ? `<div class="sent-cap">${md(e.caption)}</div>` : ''}
    <div class="msg-files">${e.files.map((f) => /\.(png|jpe?g|gif|webp)$/i.test(f)
      ? `<a href="${href(f)}" target="_blank" rel="noopener"><img src="${href(f)}" alt="${esc(f.split('/').pop())}" loading="lazy"></a>`
      : /\.md$/i.test(f) ? `<button class="att" data-sentmd="${esc(f)}">📄 <span class="att-n">${esc(f.split('/').pop())}</span></button>`
      : `<a class="att" href="${href(f)}" target="_blank" rel="noopener">📄 <span class="att-n">${esc(f.split('/').pop())}</span></a>`).join('')}</div>`;
  for (const b of d.querySelectorAll('[data-sentmd]')) b.onclick = async () => {
    try { const r = await fetch(href(b.dataset.sentmd)); const t = await r.text(); if (!r.ok) throw new Error(t); showDoc(b.dataset.sentmd.split('/').pop(), t); } catch (err) { flash("Can't open it: " + err.message); }
  };
  return d;
}

function eventNode(e) {
  const d = document.createElement('div');
  if (e.kind === 'user') {
    d.className = 'msg-user'; d.title = clock(e.t);
    // Files she attached ("@~/.terminus/uploads/…") show as thumbnails or file chips, not paths.
    const UP = /@(\/[^\s]*\/\.terminus\/uploads\/[^\s]+)/g;
    const files = [...e.text.matchAll(UP)].map((m) => m[1]);
    d.textContent = files.length ? e.text.replace(UP, '').trim() : e.text;
    const rw = document.createElement('button');
    rw.className = 'rewind-btn'; rw.title = 'Rewind to before this message'; rw.textContent = '↶';
    rw.onclick = (ev) => { ev.stopPropagation(); rewindTo(e, rw); };
    if (!isCodex(convo?.session) && (!e.sid || e.sid === convo?.id)) d.appendChild(rw); // Claude Code can only rewind the conversation it has open
    if (files.length) d.insertAdjacentHTML('beforeend', `<div class="msg-files">${files.map((f) => /\.(png|jpe?g|gif|webp)$/i.test(f)
      ? `<a href="${BASE}api/upload?path=${encodeURIComponent(f)}" target="_blank" rel="noopener"><img src="${BASE}api/upload?path=${encodeURIComponent(f)}" alt="" loading="lazy"></a>`
      : `<a class="att" href="${BASE}api/upload?path=${encodeURIComponent(f)}" target="_blank" rel="noopener">📄 <span class="att-n">${esc(f.split('/').pop())}</span></a>`).join('')}</div>`);
  }
  else if (e.kind === 'assistant') { d.className = 'msg-assistant'; d.innerHTML = md(e.text); }
  else if (e.kind === 'command') { d.className = 'marker' + (e.out ? ' has-out' : ''); d.innerHTML = `<b>${esc('/' + e.text.replace(/^\//, ''))}</b>${e.out ? `<div class="cmd-out">${esc(e.out.replace(/`([^`\n]+)`/g, '$1'))}</div>` : ''}`; }
  else if (e.kind === 'session') return sessionBar(e);
  else if (e.kind === 'aside') return asideNode(e);
  else if (e.kind === 'peer') { d.className = 'msg-peer'; d.innerHTML = peerCard(e); }
  else if (e.kind === 'compact') { d.className = 'divider'; d.textContent = e.text; }
  else return null;
  return d;
}

function toolNode(e) {
  const det = document.createElement('details');
  det.className = 'tool pending';
  det.dataset.id = e.id;
  const name = shortTool(e.name);
  det.dataset.name = name;
  if (e.t) det.dataset.t = new Date(e.t).getTime();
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

// ── Work blocks: a stretch of tool steps shown as one line ───────────────────
// "Worked · 23 steps · Bash 9, Read 8, Edit 6 · 4 min". While it's the agent's live stretch it says
// what it is doing now. Open it for the steps (each still opens for its detail).
const dirtyWork = new Set();
function workNode() {
  const g = document.createElement('details');
  g.className = 'work';
  g.innerHTML = '<summary><span class="work-mark"></span><span class="work-t"></span><span class="work-meta"></span></summary><div class="tools"></div>';
  return g;
}
const shortTool = (n) => (n.startsWith('mcp__') ? n.split('__')[1] : n);
function paintWork(g) {
  const steps = [...g.querySelectorAll(':scope > .tools > details.tool')];
  if (!steps.length) return;
  const by = new Map();
  for (const d of steps) { const n = d.dataset.name || 'Tool'; by.set(n, (by.get(n) || 0) + 1); }
  const top = [...by].sort((a, b) => b[1] - a[1]);
  const mix = top.slice(0, 3).map(([n, k]) => `${n} ${k}`).join(', ') + (top.length > 3 ? `, +${top.length - 3} more` : '');
  const failed = steps.filter((d) => d.classList.contains('err')).length;
  const agents = by.get('Agent') || by.get('Task') || 0;
  const t0 = Number(steps[0].dataset.t) || 0, t1 = Number(steps[steps.length - 1].dataset.t) || 0;
  const mins = t0 && t1 ? Math.round((t1 - t0) / 60000) : 0;
  const live = g.classList.contains('live');
  const now = live ? (steps.filter((d) => d.classList.contains('pending')).pop() || steps[steps.length - 1]) : null;
  const n = steps.length;
  const head = live ? `Working · ${esc(now.querySelector('.ttitle')?.textContent || '')}`
    : n === 1 ? `${esc(steps[0].dataset.name)} · ${esc(steps[0].querySelector('.ttitle')?.textContent || '')}`
    : `Worked · ${n} steps`;
  const meta = [failed ? `<b class="work-err">${failed} failed</b>` : '', n > 1 && !live ? esc(mix) : live ? `${n} step${n > 1 ? 's' : ''}` : '', agents ? `⑂ ${agents} agent${agents > 1 ? 's' : ''}` : '', mins >= 1 ? `${mins} min` : '']
    .filter(Boolean).join(' · ');
  setHTML(g.querySelector('.work-t'), head);
  setHTML(g.querySelector('.work-meta'), meta);
}
/** The last block in the chat is "live" while the agent works and nothing she said came after it. */
function refreshWork() {
  const chat = $('chat'); if (!chat) return;
  const blocks = chat.querySelectorAll(':scope > .work');
  const last = blocks[blocks.length - 1];
  let live = false;
  if (last && convo?.session?.state === 'working') {
    live = true;
    for (let x = last.nextElementSibling; x; x = x.nextElementSibling) if (x.classList.contains('msg-user')) { live = false; break; }
  }
  for (const b of chat.querySelectorAll(':scope > .work.live')) if (b !== last || !live) { b.classList.remove('live'); dirtyWork.add(b); }
  if (last && live && !last.classList.contains('live')) { last.classList.add('live'); dirtyWork.add(last); }
  for (const g of dirtyWork) paintWork(g);
  dirtyWork.clear();
}

/** Build nodes for a run of events. Returns a fragment; tracks day dividers and tool groups. */
function buildNodes(events, state) {
  const frag = document.createDocumentFragment();
  for (const e of events) {
    if (e.kind === 'result') {
      convo.results.set(e.id, e);
      const det = (state.root || document).querySelector?.(`details.tool[data-id="${CSS.escape(e.id)}"]`) || frag.querySelector(`details.tool[data-id="${CSS.escape(e.id)}"]`);
      if (det) { applyResult(det, e); const w = det.closest('.work'); if (w) dirtyWork.add(w); }
      continue;
    }
    const day = e.t ? new Date(e.t).toDateString() : '';
    if (day && day !== state.lastDay) {
      const dv = document.createElement('div'); dv.className = 'divider';
      dv.textContent = new Date(e.t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
      frag.appendChild(dv); state.lastDay = day; state.toolsEl = null; state.since = [];
    }
    if (e.kind === 'tool' && e.name === 'SendUserFile' && e.files?.length) {
      // Files the agent handed her: shown as attachments in the conversation, not as a tool step.
      const sn = sentNode(e); if (e.t) sn.dataset.at = clock(e.t);
      frag.appendChild(sn); state.toolsEl = null; state.since = [];
      continue;
    }
    if (e.kind === 'tool') {
      // One "work" block per stretch of a turn. Narration the agent wrote between steps ("Now let me
      // check…") folds into the block too, the way /focus shows it: only the turn's last words stay out.
      if (state.toolsEl && state.since?.length && state.since.every((x) => x.classList?.contains('msg-assistant'))) {
        for (const x of state.since) { x.classList.add('in-work'); state.toolsEl.appendChild(x); }
      } else if (state.toolsEl && state.since?.length) state.toolsEl = null;
      state.since = [];
      if (!state.toolsEl) { const g = workNode(); state.toolsEl = g.querySelector('.tools'); frag.appendChild(g); }
      state.toolsEl.appendChild(toolNode(e));
      dirtyWork.add(state.toolsEl.parentElement);
      continue;
    }
    const n = eventNode(e);
    if (n) {
      if (e.t && /^msg-/.test(n.className)) n.dataset.at = clock(e.t); // shown under the message (app.css)
      frag.appendChild(n);
      if (e.kind === 'assistant' && state.toolsEl) (state.since ||= []).push(n);
      else if (state.toolsEl && (e.kind === 'user' || e.kind === 'peer' || e.kind === 'compact' || e.kind === 'command' || e.kind === 'session')) { state.toolsEl = null; state.since = []; }
      else if (state.toolsEl) (state.since ||= []).push(n);
    }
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
  refreshWork();
  if (stick) toBottom(false); else if (!first) $('jump').hidden = false;
}

/** A page can fold down to a few lines (one long turn), too short to scroll: keep loading until it fills the view. */
function fillUp() {
  const sc = $('scroll'), c = convo; if (!sc || !c?.loaded) return;
  const more = c.oldest > (c.first || 1);
  let top = $('chat').querySelector(':scope > .chat-top');
  if (!top) { top = document.createElement('div'); top.className = 'chat-top'; }
  top.textContent = more ? 'Loading earlier messages…' : 'The beginning of this chat';
  $('chat').prepend(top);
  if (more && sc.scrollTop < 80 && sc.scrollHeight < sc.clientHeight * 2) loadEarlier();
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
    const frag = buildNodes(d.events, { lastDay: '', toolsEl: null, since: [], root: chat });
    chat.querySelector(':scope > .chat-top')?.remove();
    chat.insertBefore(frag, chat.firstChild);
    refreshWork();
    sc.scrollTop += sc.scrollHeight - h0;
    c.oldest = d.events[0].n;
    paintBars();
    setTimeout(fillUp, 0);
  } catch { /* try again on next scroll */ }
  finally { loadingEarlier = false; }
}

function renderTop() {
  const s = convo?.session || everyChat().find((x) => x.id === current);
  if (!s) return;
  if (phone()) return phoneTop(s);
  $('topnav').innerHTML = `<button class="icon-btn back-btn" onclick="location.hash=''" aria-label="Back">‹</button>${avatar(s)}
    <div class="who"><h1><span class="h-n">${esc(s.agent)}</span>${codexTag(s)}${s.title ? ` <span style="font-weight:400;color:var(--text-muted)">· ${esc(s.title)}</span>` : ''}</h1>
    <div class="sub">${convo?.repo ? `<span class="repo-chip" title="Focus${convo.repo.pinned ? ' (locked)' : ' (auto: last touched)'}">${convo.repo.pinned ? LOCK_SVG : '⎇'} ${esc(convo.repo.name)}${convo.repo.branch ? ' · ' + esc(convo.repo.branch) : ''}</span> ` : ''}${esc(s.cwd)}${s.tmux ? ' · tmux ' + esc(s.tmux) : ''}</div></div>
    <span class="pill ${s.state}">${STATE_LABEL[s.state]}</span>
    <button class="icon-btn phone-only" onclick="toggleShell()" aria-label="Terminal" title="Terminal: a plain shell on the Mini">&gt;_</button>
    <button class="icon-btn" id="tog-board" aria-label="Board" title="A Relic board beside this chat">▦</button>
    <button class="icon-btn" id="tog-insp" aria-label="Inspector" title="Inspector">☰</button>`;
  $('tog-board').onclick = () => (Board.open ? closeBoard() : openBoards());
  $('tog-insp').onclick = () => {
    if (matchMedia('(max-width: 1180px)').matches) $('shell').classList.toggle('show-inspector');
    else { showInspector = !showInspector; $('shell').classList.toggle('no-inspector', !showInspector); }
  };
  renderSendState();
  const ta = $('msg'); if (ta) renderAsk();
}

/** Claude Code on this host: installed version, update check, and which agents still run an older one. */
function claudeHTML() {
  const cl = host?.claude ?? {}, old = (host?.sessions ?? []).filter((s) => s.update || s.restarting);
  const ready = old.filter((s) => s.state === 'idle' && !s.restarting && !s.bg?.length && !s.subagents?.some((x) => x.running));
  return `<h3>Claude Code</h3><dl class="kv"><dt>Installed</dt><dd>${esc(cl.installed || '?')}</dd></dl>
    ${cl.text ? `<div class="ts">${esc(cl.text)}</div>` : ''}
    <div class="insp-acts"><button class="btn sm ghost" data-cl="check" ${cl.running ? 'disabled' : ''}>${cl.running ? '<span class="spinner"></span> Updating…' : 'Check for an update'}</button></div>
    ${old.length ? `<h3 style="margin-top:14px">On an older version <span>${old.length}</span></h3>${old.map((s) => `<div class="old-row"><a href="#s=${s.id}">${esc(s.agent)}</a><span class="ts">${s.restarting ? (s.restarting.step === 'failed' ? 'did not come back' : 'restarting…') : esc(s.version) + (s.state === 'idle' ? '' : ` · ${STATE_LABEL[s.state].toLowerCase()}`)}</span></div>`).join('')}
    ${ready.length ? `<div class="insp-acts"><button class="btn sm ghost${Act.cls('claude:all')}" data-cl="all" ${Act.busy('claude:all') ? 'disabled' : ''}>Restart the ${ready.length} idle one${ready.length > 1 ? 's' : ''}…</button></div>` : ''}` : host ? '<div class="ts" style="margin-top:6px">Every running agent is on it.</div>' : ''}`;
}
function bindClaude(el) {
  const chk = el.querySelector('[data-cl="check"]');
  if (chk) chk.onclick = async () => { try { await act('claude:update', () => api('api/claude/update', {}), { label: 'Updating Claude Code', el: chk }); } catch (e) { alert(e.message); } loadHost(); };
  const all = el.querySelector('[data-cl="all"]');
  if (all) all.onclick = async () => {
    const list = host.sessions.filter((s) => s.update && s.state === 'idle' && !s.restarting && !s.bg?.length && !s.subagents?.some((x) => x.running));
    if (!list.length || !confirm(`Restart ${list.map((s) => s.agent).join(', ')} on Claude Code ${host.claude?.installed}?\n\nEach keeps its conversation, model and effort. One at a time.`)) return;
    const bad = [];
    await act('claude:all', async () => {
      for (const s of list) {
        try { await api(`api/session/${s.id}/restart`, {}); } catch (e) { bad.push(`${s.agent}: ${e.message}`); continue; }
        // Wait for this one before the next, so a bad update stops at one agent.
        const back = await until(() => { const now = host?.sessions.find((x) => x.chat === s.chat); return now && !now.restarting && now.pid !== s.pid; }, 6 * 60e3);
        if (!back) { bad.push(`${s.agent} didn't come back, so I stopped there.`); break; }
      }
    }, { label: 'Restarting agents', el: all });
    if (bad.length) alert(bad.join('\n'));
  };
}

function renderInspector() {
  const el = $('inspector');
  if (view === 'projects' || view === 'project') return; // those views draw their own
  if (view === 'factory') return;                        // the Factory uses the full width
  if (view === 'agents') return renderCapture(el);
  if (!current) {
    const n = host?.sessions.length ?? 0;
    const working = host?.sessions.filter((s) => s.state === 'working').length ?? 0;
    const waiting = host?.sessions.filter((s) => s.state === 'waiting').length ?? 0;
    el.innerHTML = `<div class="insp-sec"><h3>Host</h3><dl class="kv"><dt>Machine</dt><dd>${esc(host?.host ?? '')}</dd><dt>Agents</dt><dd>${n} (${working} working, ${waiting} waiting)</dd><dt>Panes</dt><dd>${host?.panes.length ?? 0} other tmux panes</dd><dt>Updated</dt><dd>${esc(clock(host?.scannedAt))}</dd></dl></div>
      <div class="insp-sec" id="claude-sec">${claudeHTML()}</div>
      <div class="insp-sec"><h3>Services status</h3>${Object.entries(providers).map(([id, st]) => `<div class="svc-row"><span class="light ${LIGHT[st.indicator] || 'unk'}"></span>${esc(PNAMES[id] || id)} <span class="ts">${esc(st.description)}</span></div>`).join('') || '<div class="empty">Checking…</div>'}</div>
      <div class="insp-sec"><h3>Still to come in P1</h3><div class="soon">The Mac app and menu-bar companion, Places (every tailnet page) and the projects list. Then P2: a shared plan and checklist you and the agent both edit.</div></div>`;
    bindClaude(el);
    return;
  }
  const s = convo?.session; const m = convo?.meta;
  if (!s) { el.innerHTML = ''; return; }
  // The scratchpad sits on top and is never redrawn by polls (pad.js); the rest goes in #insp-main.
  let main = el.querySelector(':scope > #insp-main');
  if (!main) { el.innerHTML = '<div id="focus"></div><div id="pad"></div><div id="insp-main"></div>'; main = el.querySelector('#insp-main'); }
  renderFocus(el.querySelector('#focus'));
  mountPad(el.querySelector('#pad'), convo.repo);
  const tasks = m?.todos?.length ? m.todos : (m?.tasks ?? []).map((t) => ({ text: t.text, status: t.done ? 'completed' : 'pending' }));
  const todos = tasks.length ? tasks.map((t) => `<div class="todo ${esc(t.status)}"><span class="box">${t.status === 'completed' ? '✓' : ''}</span><span>${esc(t.text)}</span></div>`).join('') : '<div class="empty">No checklist in this session yet.</div>';
  const bg = s.bg?.length ? `<div class="insp-sec"><h3>Running in background <span>${s.bg.length}</span></h3>${s.bg.map((b) => `<div class="bg-row"><span class="m-dot"></span><span>${esc(b.desc || b.kind || 'task')}</span><span class="ts">${esc(b.status || '')}</span></div>`).join('')}<button class="btn sm ghost" data-cmd="/tasks" style="margin-top:6px">Manage in /tasks</button></div>` : '';
  const prs = s.prs.length ? s.prs.slice().reverse().slice(0, 8).map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc((p.repo || '').split('/').pop())} #${esc(p.number ?? '')}</a>`).join('') + (s.prs.length > 8 ? `<div class="empty">and ${s.prs.length - 8} earlier</div>` : '') : '<div class="empty">None</div>';
  const files = m?.files?.length ? m.files.slice(0, 15).map((f) => `<div class="mono" title="${esc(f)}">${pathLink(f, esc(f.split('/').slice(-2).join('/'))) ?? esc(f.split('/').slice(-2).join('/'))}</div>`).join('') : '<div class="empty">None yet</div>';
  const links = m?.links?.length ? m.links.slice().reverse().slice(0, 15).map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer" title="${esc(u)}">${esc(u.replace(/^https?:\/\//, ''))}</a>`).join('') : '<div class="empty">None yet</div>';
  const html = repoHTML(convo.repo) + `
    <div class="insp-sec"><h3>Now</h3><div style="font-size:14px">${esc(s.nowDoing || '—')}</div><div class="ts">${esc(STATE_LABEL[s.state])} · last activity ${esc(ago(s.lastAt))}</div></div>
    ${missionsHTML(convo)}${bg}
    <div class="insp-sec"><h3>Checklist</h3>${todos}</div>
    <div class="insp-sec"><h3>PRs from this session</h3><div class="list">${prs}</div></div>
    <div class="insp-sec"><h3>Files changed</h3><div class="list">${files}</div></div>
    <div class="insp-sec"><h3>Links</h3><div class="list">${links}</div></div>
    ${isCodex(s) ? '' : `<div class="insp-sec"><h3>Past conversations here</h3><details class="past"><summary>Show</summary><div class="past-list" data-past="${esc(s.cwd)}"></div></details></div>`}
    <div class="insp-sec"><h3>Session</h3><dl class="kv">
      <dt>Folder</dt><dd>${esc(s.cwd)}</dd><dt>Branch</dt><dd>${esc(s.branch || '—')}</dd>
      <dt>tmux</dt><dd>${esc(s.tmux || '—')} ${esc(s.pane || '')}</dd><dt>Model</dt><dd>${esc(s.model || '—')}</dd>
      <dt>${isCodex(s) ? 'Codex' : 'Claude'}</dt><dd>${esc(s.version || '')}${s.update ? ` <span class="muted">(${esc(s.update)} installed)</span>` : ''}</dd>${s.state === 'offline' ? `<dt>Ended</dt><dd>${s.endedAt ? esc(new Date(s.endedAt).toLocaleString()) : '—'}</dd>` : `<dt>Started</dt><dd>${s.startedAt ? esc(new Date(s.startedAt).toLocaleString()) : '—'}</dd>`}
    </dl>${s.tmux ? `<div class="soon" style="margin-top:8px">From any terminal: <code>attach ${esc(s.tmux)}</code></div>` : ''}
    <div class="insp-acts"><button class="btn sm ghost" data-restart="1" data-pop="1">${s.update ? 'Update & restart…' : 'Restart…'}</button><button class="btn sm ghost" data-end="1">End session…</button></div></div>`.replace(/<div class="insp-acts">.*?<\/div>/s, (x) => (s.state !== 'offline' ? (isCodex(s) ? '' : x) : `<div class="insp-acts">${isCodex(s) ? '' : `${s.canResume ? '<button class="btn sm ghost" data-wake="resume">Resume</button>' : ''}<button class="btn sm ghost" data-wake="fresh">Start fresh</button>`}<button class="btn sm ghost" data-closechat="1">${s.closed ? 'Reopen in the sidebar' : 'Close chat'}</button></div>`));
  // Don't redraw under her cursor, except when the session itself went on- or offline.
  if (main.dataset.html !== html && (!main.contains(document.activeElement) || main.dataset.state !== s.state)) { main.dataset.state = s.state; main.innerHTML = html; main.dataset.html = html; bindRepo(main); bindMissions(main); bindInspActs(main);
    const pd = main.querySelector('details.past'); if (pd) pd.addEventListener('toggle', () => pd.open && pastList(pd.querySelector('.past-list'), pd.querySelector('.past-list').dataset.past), { once: true }); }
}

/** Past conversations (one folder, or all) with Resume buttons. */
async function pastList(el, cwd, onOpen) {
  let list = [];
  try { list = (await api('api/history' + (cwd ? '?cwd=' + encodeURIComponent(cwd) : ''))).conversations; } catch (e) { el.innerHTML = `<span class="muted">Can't list them: ${esc(e.message)}</span>`; return; }
  if (!list.length) { el.innerHTML = '<span class="muted">None kept here. (Claude Code clears old ones after a while.)</span>'; return; }
  const who = (p) => { const m = (p.cwd || '').match(/agent-([a-z0-9]+)/i); return m ? m[1][0].toUpperCase() + m[1].slice(1) : (p.cwd || '').split('/').pop(); };
  el.innerHTML = list.map((p) => `<div class="past-row"><div class="past-t"><b>${esc(p.title)}</b><span class="ts">${cwd ? '' : esc(who(p)) + ' · '}${esc(ago(p.at))}${p.prs.length ? ` · ${p.prs.length} PR${p.prs.length > 1 ? 's' : ''}` : ''}</span>${p.first && p.first !== p.title ? `<span class="sub">${esc(p.first.slice(0, 140))}</span>` : ''}</div><button class="btn sm ghost" data-resume="${esc(p.id)}">Resume</button></div>`).join('');
  for (const b of el.querySelectorAll('[data-resume]')) b.onclick = async () => {
    try {
      const r = await act('resume:' + b.dataset.resume, async () => {
        const out = await api('api/resume', { id: b.dataset.resume });
        b.textContent = 'Starting…';
        for (let i = 0; i < 40; i++) {
          await new Promise((res) => setTimeout(res, 1000));
          await loadHost();
          const s = host?.sessions.find((x) => x.tmux === out.tmux);
          if (s) return s;
        }
        throw new Error(`${out.tmux} started, but Claude Code hasn't reported in yet.`);
      }, { label: 'Resuming', el: b });
      if (r?.id) { onOpen?.(); location.hash = 's=' + r.id; }
    } catch (e) { b.textContent = 'Resume'; flash('Not resumed: ' + e.message); alert('Not resumed: ' + e.message); }
  };
}

function bindInspActs(el) {
  for (const b of el.querySelectorAll('[data-cmd]')) b.onclick = () => sendCommand(b.dataset.cmd, b);
  const e = el.querySelector('[data-end]');
  if (e) e.onclick = () => endSessionFlow(convo?.session, e);
  const r = el.querySelector('[data-restart]');
  if (r) r.onclick = () => openRestartMenu(r);
  for (const b of el.querySelectorAll('[data-wake]')) b.onclick = () => wakeChat(b.dataset.wake, b);
  const x = el.querySelector('[data-closechat]');
  if (x) x.onclick = () => closeChat(convo.id, convo.session?.closed ? 'open' : 'close');
}
/** End a session: confirm, /exit, close its tmux session if that was all it held. */
async function endSessionFlow(s, btn) {
  if (!s) return;
  const working = s.state === 'working';
  if (!confirm(`End ${s.agent}'s session?\n\nThis sends /exit${working ? ' while it is still working (its current step is cut off)' : ''}. The chat stays here, offline, and you can resume it.`)) return;
  try {
    const r = await act(`${s.id}:end`, () => api(`api/session/${s.id}/end`, { force: working }), { label: `Ending ${s.agent}`, el: btn, settleMs: 6000, settle: () => !host?.sessions.some((x) => x.id === s.id) });
    if (r?.absorbed) return;
    loadConvo(); loadHost();
  } catch (e) { alert(`Not ended: ${e.message}`); }
}

/** Shutdown protocol for several agents at once, with each one's progress. */
async function openShutdown() {
  const crew = (host?.sessions ?? []).filter((s) => s.group === 'Crew');
  const dlg = document.createElement('div');
  dlg.className = 'modal-backdrop';
  dlg.innerHTML = `<div class="modal" role="dialog"><div class="modal-head"><h2>Shutdown protocol</h2><button class="icon-btn" data-close>✕</button></div>
    <p class="muted" style="margin:0 0 10px">Sends "Shutdown protocol." to each one you pick: they commit, push, write their catchup and save lessons. Working agents get it when they finish their current step.</p>
    <div class="sd-list">${crew.map((s) => `<label class="sd-row" data-sid="${s.id}"><input type="checkbox" ${s.state === 'idle' ? 'checked' : ''}>${avatar(s)}<b>${esc(s.agent)}</b><span class="ts">${esc(STATE_LABEL[s.state])}</span><span class="sd-st"></span></label>`).join('') || '<p class="empty">No crew sessions running.</p>'}</div>
    <div class="modal-foot"><span class="muted" id="sd-msg"></span><button class="btn" id="sd-go">Send</button></div></div>`;
  document.body.appendChild(dlg);
  let watch = null;
  const close = () => { clearInterval(watch); dlg.remove(); };
  dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.closest('[data-close]')) close(); });
  dlg.querySelector('#sd-go').onclick = async (ev) => {
    const rows = [...dlg.querySelectorAll('.sd-row')].filter((r) => r.querySelector('input').checked);
    if (!rows.length) return nudge(ev.target);
    ev.target.disabled = true; ev.target.textContent = 'Sending…';
    const track = {};
    for (const r of rows) {
      const sid = r.dataset.sid, st = r.querySelector('.sd-st');
      r.querySelector('input').disabled = true;
      try { await act(`${sid}:send`, () => api(`api/session/${sid}/send`, { text: 'Shutdown protocol.' }), { label: 'Shutdown protocol', el: r }); st.textContent = 'sent'; track[sid] = { seenWork: false }; }
      catch (e) { st.textContent = 'not sent: ' + e.message; st.classList.add('err'); }
    }
    ev.target.textContent = 'Sent';
    // Done = it went to work on it and came back to idle.
    watch = setInterval(() => {
      let left = 0;
      for (const [sid, t] of Object.entries(track)) {
        const s = host?.sessions.find((x) => x.id === sid), st = dlg.querySelector(`.sd-row[data-sid="${sid}"] .sd-st`);
        if (!s) { st.textContent = 'session ended'; continue; }
        if (s.state === 'working') t.seenWork = true;
        if (t.seenWork && s.state === 'idle') { st.textContent = '✓ done'; st.classList.add('ok'); }
        else { left++; st.textContent = s.state === 'working' ? 'working on it…' : s.state === 'waiting' ? 'needs you' : 'queued'; }
      }
      dlg.querySelector('#sd-msg').textContent = left ? `${left} still going` : 'All done.';
    }, 1000);
  };
}

function missionsHTML(c) {
  const list = (c?.subagents ?? []).filter((x) => x.running || x.stalled || Date.now() - Date.parse(x.lastAt) < 30 * 60e3).slice(0, 12);
  if (!list.length) return '';
  const n = list.filter((x) => x.running).length;
  return `<div class="insp-sec"><h3>Agents on missions <span>${n ? n + ' out' : 'all back'}</span></h3><div class="missions">${list.map((x) => missionRow(c.id, x)).join('')}</div></div>`;
}

// ── Repo panel ────────────────────────────────────────────────────────────────
const PNAMES = { github: 'GitHub', netlify: 'Netlify', supabase: 'Supabase', cloudflare: 'Cloudflare', vercel: 'Vercel', anthropic: 'Anthropic (Claude)', openai: 'OpenAI', railway: 'Railway', gcloud: 'Google Cloud' };
const LIGHT = { none: 'ok', minor: 'warn', major: 'bad', critical: 'bad', maintenance: 'warn' };
function svcHTML(x) {
  const st = providers[x.id];
  const cls = st ? (LIGHT[st.indicator] || 'unk') : 'unk';
  const tip = `${x.name}${x.detail ? ': ' + x.detail : ''}\nFound from: ${x.evidence}${st ? `\nService status: ${st.description}` : ''}`;
  return `<a class="svc" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer" title="${esc(tip)}"><span class="light ${cls}"></span>${esc(x.name)}${x.detail && x.id !== 'github' ? ` <span class="muted">${esc(x.detail)}</span>` : ''}</a>`;
}
function repoHTML(r) {
  if (!r) return `<div class="insp-sec repo"><h3>Repo</h3><div class="empty">No repo yet: this agent hasn't touched a project folder.</div></div>`;
  const ab = [r.dirty ? `${r.dirty} uncommitted` : '', r.ahead ? `${r.ahead} to push` : '', r.behind ? `${r.behind} behind` : ''].filter(Boolean).join(' · ');
  const card = r.card ? `<div class="sub-h">Project card</div><div class="cardline"><b>${esc(r.card.title)}</b>${r.card.state ? ` <span class="pill">${esc(r.card.state)}</span>` : ''}</div>
    ${r.card.inbox.length ? r.card.inbox.map((i) => `<div class="todo"><span class="box"></span><span>${esc(i)}</span></div>`).join('') : ''}
    ${r.card.log[0] ? `<div class="ts" title="${esc(r.card.log.join('\n'))}">Latest: ${esc(r.card.log[0])}</div>` : ''}` : '';
  const ci = r.ci ? `<a class="ci ${esc(r.ci.conclusion || r.ci.status)}" href="${esc(r.ci.url)}" target="_blank" rel="noopener noreferrer">CI: ${esc(r.ci.name)} · ${esc(r.ci.conclusion || r.ci.status)} · ${esc(ago(r.ci.when))}</a>` : '';
  const prs = (r.prs || []).map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">#${p.number} ${esc(p.title)}</a>`).join('');
  const commits = r.commits.slice(0, 6).map((c) => `<div class="commit" title="${esc(c.subject)}"><span class="mono">${esc(c.hash)}</span> ${esc(c.subject)} <span class="ts">· ${esc(c.agent || c.author)} · ${esc(ago(c.when))}</span></div>`).join('');
  const docs = r.docs.map((d) => `<a href="#" data-doc="${esc(d)}">${esc(d)}</a>`).join('');
  return `<div class="insp-sec repo">
    <h3>Repo</h3>
    <div class="repo-name">⎇ ${esc(r.name)}${r.worktreeOf ? ` <span class="muted">worktree of ${esc(r.worktreeOf)}</span>` : ''}</div>
    <div class="ts">${esc(r.branch || '')}${ab ? ' · ' + esc(ab) : ''}${r.slug ? ` · <a href="https://github.com/${esc(r.slug)}" target="_blank" rel="noopener noreferrer">${esc(r.slug)}</a>` : ''}</div>
    ${r.services.length ? `<div class="sub-h">Services</div><div class="svcs">${r.services.map(svcHTML).join('')}</div>` : ''}
    ${card}
    ${prs || ci ? `<div class="sub-h">Open PRs</div><div class="list">${prs || '<div class="empty">None</div>'}</div>${ci}` : ''}
    <div class="sub-h">Recent commits</div>${commits || '<div class="empty">None</div>'}
    ${docs ? `<div class="sub-h">Docs</div><div class="list">${docs}</div>` : ''}
  </div>`;
}
// ── Focus: the project this chat is pointed at (server.ts setFocus). Allison's setting, not a guess:
// once locked, the agent is told it on every message, wherever she types from.
const CLIP_SVG = '<svg class="clip" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9"/></svg>';
const LOCK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="1.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
let projList = null, projAt = 0;
async function loadProjList() {
  if (projList && Date.now() - projAt < 60000) return;
  projAt = Date.now();
  try { const d = await api('api/projects'); projList = d.projects.filter((p) => p.git).map((p) => ({ dir: p.dir, name: p.name, worktreeOf: p.worktreeOf })); } catch { /* next time */ }
}
function renderFocus(box) {
  if (!box || !convo?.session) return;
  const r = convo.repo, s = convo.session;
  if (!projList) loadProjList().then(() => projList && renderFocus(box));
  const sel = r?.pinned ? r.dir : '';
  const recent = r?.candidates ?? [];
  const seen = new Set(recent.map((c) => c.dir));
  const all = (projList ?? []).filter((p) => !seen.has(p.dir)).sort((a, b) => a.name.localeCompare(b.name));
  const opt = (c) => `<option value="${esc(c.dir)}"${c.dir === sel ? ' selected' : ''}>${esc(c.name)}${c.worktreeOf ? ` (worktree of ${esc(c.worktreeOf)})` : ''}</option>`;
  let opts = `<option value=""${sel ? '' : ' selected'}>Auto${!r?.pinned && r ? `: ${esc(r.name)}` : ''}</option>`;
  if (recent.length) opts += `<optgroup label="Where ${esc(s.agent)} has worked">${recent.map(opt).join('')}</optgroup>`;
  if (all.length) opts += `<optgroup label="All projects">${all.map(opt).join('')}</optgroup>`;
  if (sel && !seen.has(sel) && !all.some((c) => c.dir === sel)) opts += opt({ dir: sel, name: r.name });
  const st = r?.pinned
    ? `Locked${r.focusBy === 'send' ? ' when you sent' : r.focusBy === 'agent' ? ` by ${esc(s.agent)}, at your word` : ''}. ${esc(s.agent)} is told this project on every message${isCodex(s) ? ' you send from Terminus' : ', from any app'}.`
    : `Auto follows where ${esc(s.agent)} works. It locks when you send, or pick one now.`;
  const html = `<div class="insp-sec focus ${r?.pinned ? 'locked' : 'auto'}"><label class="focus-h"><span class="focus-k">${r?.pinned ? LOCK_SVG : ''}Focus</span><select data-focus title="The project this chat is about. The agent is told it with every message.">${opts}</select></label><div class="focus-st">${st}</div></div>`;
  if (box.dataset.html === html || box.contains(document.activeElement)) return;
  box.innerHTML = html; box.dataset.html = html;
  const se = box.querySelector('select');
  se.onfocus = () => { projAt = 0; loadProjList(); };
  se.onchange = async () => { se.blur(); try { await api(`api/session/${convo.id}/repo`, { dir: se.value || null }); loadConvo(); } catch (e) { alert(e.message); } };
}
function bindRepo(el) {
  const sel = el.querySelector('select[data-pin]');
  if (sel) sel.onchange = async () => { try { await api(`api/session/${convo.id}/repo`, { dir: sel.value || null }); el.dataset.html = ''; loadConvo(); } catch (e) { alert(e.message); } };
  for (const a of el.querySelectorAll('a[data-doc]')) a.onclick = (e) => { e.preventDefault(); openDoc(convo.repo.dir, a.dataset.doc); };
}
// A path link in the chat: Markdown opens in the viewer; anything else opens its folder in Files.
let fileHL = null;
document.addEventListener('click', async (e) => {
  const a = e.target.closest?.('a.path-link'); if (!a) return;
  e.preventDefault();
  const { proj } = a.dataset;
  let rel = a.dataset.rel, isDir = !/\.[a-z0-9]{1,6}$/i.test(rel.split('/').pop() || '');
  try { const r = await api(`api/locate?proj=${encodeURIComponent(proj)}&rel=${encodeURIComponent(rel)}`); rel = r.rel; isDir = r.dir; }
  catch { alert(`Couldn't find ${rel} in ${proj}.`); return; }
  if (!isDir) { openPane('~/claude projects/' + proj, rel, a.dataset.line); return; }
  const dir = isDir ? rel : rel.split('/').slice(0, -1).join('/');
  fileHL = isDir ? null : rel.split('/').pop();
  location.hash = `p=${encodeURIComponent(proj)}${dir ? '&path=' + encodeURIComponent(dir) : ''}`;
});
async function openDoc(dir, path) { return openPane(dir.replace(/^\/Users\/[^/]+/, '~'), path); }
async function openDocModal(dir, path) {
  let d;
  try { d = await api(`api/doc?dir=${encodeURIComponent(dir)}&path=${encodeURIComponent(path)}`); } catch (e) { alert('Could not open: ' + e.message); return; }
  showDoc(path, d.text);
}
function showDoc(title, text) {
  const m = document.createElement('div');
  m.className = 'modal-backdrop';
  m.innerHTML = `<div class="modal doc"><div class="modal-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close>✕</button></div><div class="msg-assistant">${md(text)}</div></div>`;
  m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-close]')) m.remove(); });
  document.body.appendChild(m);
}

// ── Projects (project-first) ──────────────────────────────────────────────────
let projects = null;
let projSort = localStorage.getItem('terminus.projSort') || 'recent';
let projFilter = '';
async function renderProjects(fresh) {
  $('topnav').innerHTML = `${HOME_BTN}<div class="who"><h1>Projects</h1><div class="sub">${esc(projects?.root || '~/claude projects')} · ${projects ? projects.projects.length + ' folders' : 'loading…'}</div></div>
    <button class="btn ghost" id="proj-refresh">Refresh</button>`;
  $('proj-refresh').onclick = () => renderProjects(true);
  if (!projects || fresh) {
    $('center').innerHTML = '<div class="map"><p class="empty">Reading git status for every project…</p></div>';
    try { projects = await api('api/projects' + (fresh ? '?fresh=1' : '')); providers = projects.providers || providers; } catch (e) { $('center').innerHTML = `<div class="map"><p class="empty">Couldn't list projects: ${esc(e.message)}</p></div>`; return; }
    if (view !== 'projects') return;
    $('topnav').querySelector('.sub').textContent = `${projects.root} · ${projects.projects.length} folders`;
  }
  const t = (p) => (p.lastCommit ? Date.parse(p.lastCommit.when) : p.mtime || 0);
  let list = projects.projects.filter((p) => !projFilter || p.name.toLowerCase().includes(projFilter.toLowerCase()));
  if (projSort === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
  else if (projSort === 'changes') list.sort((a, b) => b.changed + (b.ahead || 0) - (a.changed + (a.ahead || 0)) || t(b) - t(a));
  else if (projSort === 'agents') list.sort((a, b) => b.agents.length - a.agents.length || t(b) - t(a));
  else list.sort((a, b) => t(b) - t(a));
  const status = (p) => !p.git ? '<span class="st muted">not git</span>'
    : [p.changed ? `<span class="st warn">${p.changed} changed</span>` : '<span class="st ok">clean</span>', p.ahead ? `<span class="st">↑${p.ahead}</span>` : '', p.behind ? `<span class="st">↓${p.behind}</span>` : ''].join(' ');
  const rows = list.map((p) => `<tr data-p="${esc(p.name)}">
    <td class="c-pname"><a href="#p=${encodeURIComponent(p.name)}"><b>${esc(p.name)}</b></a>${p.worktreeOf ? `<div class="ts">worktree of ${esc(p.worktreeOf)}</div>` : ''}</td>
    <td>${p.branch ? `<span class="chip">${esc(p.branch)}</span>` : ''}</td>
    <td class="nowrap">${status(p)}</td>
    <td class="c-last">${p.lastCommit ? `<span class="ts">${esc(ago(p.lastCommit.when))}</span> ${esc(p.lastCommit.subject)}` : '<span class="muted">—</span>'}</td>
    <td class="c-svcs">${p.services.filter((x) => x.id !== 'github').map((x) => `<span class="svc-mini" title="${esc(x.name)}"><span class="light ${LIGHT[providers[x.id]?.indicator] || 'unk'}"></span>${esc(x.name.replace(' API', ''))}</span>`).join('')}</td>
    <td class="c-agents">${p.agents.map((a) => `<a href="#s=${a.id}" title="${esc(a.agent)}">${avatar(a)}</a>`).join('')}</td>
  </tr>`).join('');
  $('center').innerHTML = `<div class="map">
    <div class="table-bar proj-bar"><input id="proj-q" placeholder="Filter projects…" value="${esc(projFilter)}" autocomplete="off">
      <label class="muted">Sort <select id="proj-sort">${Object.entries({ recent: 'Latest commit', changes: 'Changes first', agents: 'Agents working', name: 'Name' }).map(([k, v]) => `<option value="${k}" ${k === projSort ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
    <div class="table-wrap"><table class="sessions projects"><thead><tr><th>Project</th><th>Branch</th><th>Status</th><th>Latest commit</th><th>Services</th><th>Agents</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
  const q = $('proj-q');
  q.oninput = () => { projFilter = q.value; const pos = q.selectionStart; renderProjects(); const n = $('proj-q'); n.focus(); n.setSelectionRange(pos, pos); };
  $('proj-sort').onchange = (e) => { projSort = e.target.value; localStorage.setItem('terminus.projSort', projSort); renderProjects(); };
  for (const tr of document.querySelectorAll('tr[data-p]')) tr.onclick = (e) => { if (!e.target.closest('a')) location.hash = 'p=' + encodeURIComponent(tr.dataset.p); };
  $('inspector').innerHTML = `<div class="insp-sec"><h3>Project-first</h3><div class="soon">Every folder in ${esc(projects.root)}, with its git status. Open one to browse its files, see who's working in it, or start an agent there.</div></div>
    <div class="insp-sec"><h3>At a glance</h3><dl class="kv"><dt>Folders</dt><dd>${projects.projects.length}</dd><dt>Changed</dt><dd>${projects.projects.filter((p) => p.changed).length} with uncommitted work</dd><dt>To push</dt><dd>${projects.projects.filter((p) => p.ahead).length} ahead of GitHub</dd><dt>Active</dt><dd>${projects.projects.filter((p) => p.agents.length).length} with an agent in them</dd></dl></div>`;
  $('inspector').dataset.html = '';
}

async function renderProject() {
  const { name, path } = projRoute;
  const dir = `${projects?.root || '~/claude projects'}/${name}`;
  let d;
  try { d = await api(`api/project?dir=${encodeURIComponent(dir)}&path=${encodeURIComponent(path)}`); }
  catch (e) { $('center').innerHTML = `<div class="map"><p class="empty">Can't open ${esc(name)}: ${esc(e.message)}</p></div>`; return; }
  if (view !== 'project' || projRoute.name !== name || projRoute.path !== path) return;
  providers = d.providers || providers;
  const r = d.repo;
  $('topnav').innerHTML = `<button class="icon-btn back-btn" onclick="location.hash='projects'" aria-label="Back">‹</button>
    <div class="who"><h1>⎇ ${esc(name)}</h1><div class="sub">${esc(d.dir.replace(/^\/Users\/[^/]+/, '~'))}${r?.branch ? ' · ' + esc(r.branch) : ''}</div></div>
    ${r?.slug ? `<a class="btn ghost" href="https://github.com/${esc(r.slug)}" target="_blank" rel="noopener noreferrer">GitHub</a>` : ''}
    <button class="btn" id="start-here">＋ Agent here</button>`;
  $('start-here').onclick = () => openLauncher({ repoDir: d.dir, repoName: name });
  const crumbs = [`<a href="#p=${encodeURIComponent(name)}">${esc(name)}</a>`].concat(path.split('/').filter(Boolean).map((seg, i, a) => `<a href="#p=${encodeURIComponent(name)}&path=${encodeURIComponent(a.slice(0, i + 1).join('/'))}">${esc(seg)}</a>`)).join(' / ');
  const up = path ? `<a class="entry" href="#p=${encodeURIComponent(name)}&path=${encodeURIComponent(path.split('/').slice(0, -1).join('/'))}"><span class="ico">↩</span><span>..</span></a>` : '';
  const entries = d.browse.entries.map((e) => {
    const rel = (path ? path + '/' : '') + e.name;
    const st = e.status ? `<span class="fst ${e.status === '??' ? 'new' : e.status === '•' ? 'inner' : 'mod'}" title="${esc(e.status === '??' ? 'untracked' : e.status === '•' ? 'changes inside' : 'git: ' + e.status)}">${esc(e.status === '??' ? 'new' : e.status)}</span>` : '';
    const meta = `<span class="ts">${e.size != null ? esc(e.size > 1048576 ? (e.size / 1048576).toFixed(1) + ' MB' : e.size > 1024 ? Math.round(e.size / 1024) + ' KB' : e.size + ' B') : ''} ${e.mtime ? esc(ago(new Date(e.mtime).toISOString())) : ''}</span>`;
    if (e.dir) return `<a class="entry dir" href="#p=${encodeURIComponent(name)}&path=${encodeURIComponent(rel)}"><span class="ico">📁</span><span class="nm">${esc(e.name)}</span>${st}${meta}</a>`;
    if (e.md) return `<a class="entry md" href="#" data-doc="${esc(rel)}"><span class="ico">📄</span><span class="nm">${esc(e.name)}</span>${st}${meta}</a>`;
    return `<a class="entry" href="#" data-doc="${esc(rel)}"><span class="ico">·</span><span class="nm">${esc(e.name)}</span>${st}${meta}</a>`;
  }).join('');
  const agents = d.sessions.length ? d.sessions.map(card).join('') : `<div class="empty">No agent is working in ${esc(name)} right now.</div>`;
  $('center').innerHTML = `<div class="map">
    <h2>Agents in this project</h2><div class="cards">${agents}</div>
    <h2>Files</h2><div class="crumbs">${crumbs}</div>
    <div class="files">${up}${entries || '<div class="empty">Empty folder.</div>'}</div>
    <p class="ts" style="margin-top:8px">Files open beside this list. Markdown can be edited; everything else is read-only.</p></div>`;
  for (const a of document.querySelectorAll('.files a[data-doc]')) a.onclick = (e) => { e.preventDefault(); openDoc(d.dir, a.dataset.doc); };
  if (fileHL) { const hit = [...document.querySelectorAll('.files .entry .nm')].find((x) => x.textContent === fileHL); fileHL = null; if (hit) { hit.closest('.entry').classList.add('hl'); hit.scrollIntoView({ block: 'center' }); } }
  if (r) { const el = $('inspector'); el.innerHTML = '<div id="pad"></div>' + repoHTML({ ...r, candidates: [], pinned: false }).replace(/<select[\s\S]*?<\/select>/, ''); el.dataset.html = ''; mountPad(el.querySelector('#pad'), r); for (const a of el.querySelectorAll('a[data-doc]')) a.onclick = (e) => { e.preventDefault(); openDoc(d.dir, a.dataset.doc); }; }
  else $('inspector').innerHTML = `<div class="insp-sec"><h3>Not a git repo</h3><div class="soon">${esc(name)} isn't under git, so there's no branch, history or GitHub link.</div></div>`;
}

// ── Launcher ──────────────────────────────────────────────────────────────────
async function openLauncher(opts = {}) {
  let agents = [];
  try { agents = (await api('api/agents')).agents; } catch (e) { alert('Could not list agents: ' + e.message); return; }
  const dlg = document.createElement('div');
  dlg.className = 'modal-backdrop';
  dlg.innerHTML = `<div class="modal" role="dialog" aria-label="New session">
    <div class="modal-head"><h2>New session</h2><button class="icon-btn" data-close aria-label="Close">✕</button></div>
    <div class="agent-grid">${agents.map((a) => `<button class="agent-pick" data-key="${esc(a.key)}" style="--c:${color(a.key)}"><span class="avatar${hasFace(a.key) ? ' photo' : ''}" style="background:${color(a.key)}">${hasFace(a.key) ? face(a.key) : initial(a.name)}</span><span>${esc(a.name)}</span>${a.running ? '<span class="run">running</span>' : ''}</button>`).join('')}</div>
    ${opts.repoDir ? `<div class="field">Repo <span class="muted">${esc(opts.repoDir.replace(/^\/Users\/[^/]+/, '~'))}</span></div>` : ''}
    <label class="field">Project <span class="muted">(optional: starts a second copy, e.g. "newsite" makes lee-newsite)</span><input id="proj" placeholder="leave empty for the agent's main session" autocomplete="off" autocapitalize="none" value="${esc(opts.repoName ? opts.repoName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) : '')}"></label>
    ${opts.repoDir ? `<label class="field" style="margin-top:12px">First message <span class="muted">(sent once Claude Code is up; clear it to send nothing)</span><textarea id="first" rows="3">We're working in ${esc(opts.repoDir.replace(/^\/Users\/[^/]+/, '~'))} today. Read its CLAUDE.md and README if it has them, then give me a short status of where it stands and wait for instructions.</textarea></label>` : ''}
    <div class="modal-foot"><span id="lmsg" class="muted"></span><button class="btn" id="go" disabled>Launch</button></div>
    ${opts.repoDir ? '' : `<details class="past"><summary>Or pick up a past conversation</summary><div id="past-list" class="past-list"><span class="muted">Loading…</span></div></details>`}
  </div>`;
  document.body.appendChild(dlg);
  const pl = dlg.querySelector('#past-list');
  if (pl) dlg.querySelector('details.past').addEventListener('toggle', () => pastList(pl, '', () => dlg.remove()), { once: true });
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
        if (s) {
          if (opts.repoDir) {
            try { await api(`api/session/${s.id}/repo`, { dir: opts.repoDir }); } catch { /* pin is optional */ }
            const first = dlg.querySelector('#first')?.value.trim();
            if (first) {
              // Wait until Claude Code is ready: a fresh session can open with a dialog, and text typed then lands in the dialog.
              dlg.querySelector('#lmsg').textContent = 'Up. Waiting for it to be ready…';
              let ready = false, blocked = false;
              for (let k = 0; k < 20 && !ready && !blocked; k++) {
                await new Promise((r) => setTimeout(r, 1000));
                await loadHost();
                const cur = host?.sessions.find((x) => x.id === s.id);
                blocked = cur?.state === 'waiting';
                ready = k >= 2 && cur?.state === 'idle';
              }
              if (ready) { try { await api(`api/session/${s.id}/send`, { text: first }); } catch (e) { drafts[s.id] = first; } }
              else drafts[s.id] = first; // left in the box, unsent; the prompt card shows what it's asking
            }
          }
          close(); location.hash = 's=' + s.id; return;
        }
      }
      dlg.querySelector('#lmsg').textContent = `${sess} is running in tmux, but Claude Code hasn't reported in yet. Check it with "attach ${sess}".`;
    } catch (e) { dlg.querySelector('#lmsg').textContent = 'Not started: ' + e.message; go.disabled = false; go.textContent = `Launch ${sess}`; }
  };
}
window.openLauncher = openLauncher;

// ── Skins ────────────────────────────────────────────────────────────────────
// The choice lives on the server (/api/prefs) so every device matches; it arrives on the live feed
// when changed elsewhere. localStorage only remembers it for the first paint (index.html).
const SKINS = [
  { id: 'bauhaus', name: 'Bauhaus', note: 'White, black, primaries', sw: ['#FFFFFF', '#E2231A', '#FFC20E', '#1F4FD8'] },
  { id: 'bauhaus-night', name: 'Bauhaus Night', note: 'The same, after dark', sw: ['#0C0C0D', '#FF4B36', '#FFD23F', '#5B8CFF'] },
  { id: 'orbital', name: 'Orbital Brutalism', note: 'Zero Vector: ink and four neons', sw: ['#FFFFFF', '#000000', '#FF23FC', '#00FF80'] },
  { id: 'orbital-night', name: 'Orbital Night', note: 'The same, on black', sw: ['#000000', '#FFFFFF', '#FF23FC', '#00FF80'] },
  { id: 'warm-earth', name: 'Warm Earth', note: 'The original cream and clay', sw: ['#F5EEE6', '#B85C38', '#2C2416', '#4A7C59'] },
];
const THEME_COLOR = { bauhaus: '#0B0B0B', 'bauhaus-night': '#000000', orbital: '#000000', 'orbital-night': '#000000', 'warm-earth': '#2C2416' };
function applySkin(id) {
  if (!SKINS.some((k) => k.id === id)) return;
  document.documentElement.dataset.skin = id;
  try { localStorage.setItem('terminus.skin', id); } catch {}
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', THEME_COLOR[id]);
}
async function loadSkin() { try { const p = await api('api/prefs'); if (p.skin) applySkin(p.skin); } catch { /* keep the local copy */ } }
function openSkins(btn) {
  const cur = document.documentElement.dataset.skin;
  const html = `<div class="skins"><div class="skins-h">Look</div>${SKINS.map((k) => `<button class="skin-opt${k.id === cur ? ' on' : ''}" data-skin="${k.id}">
    <span class="skin-sw">${k.sw.map((c) => `<span style="background:${c}"></span>`).join('')}</span><span><b>${esc(k.name)}</b><i>${esc(k.note)}</i></span></button>`).join('')}
    <div class="skins-foot">Saved on ${esc(host?.host || 'the host')}, so every device follows.</div><div class="alerts-row" hidden></div></div>`;
  openPopover(btn, html, (pop) => {
    // The alerts row comes from the host a moment later and makes this taller: place it again, always whole on screen.
    alertsRow(pop.querySelector('.alerts-row')).then(() => {
      if (!pop.isConnected) return;
      placePopover(pop, btn);
      pop.style.top = Math.max(8, Math.min(parseFloat(pop.style.top), window.innerHeight - pop.offsetHeight - 8)) + 'px';
    });
    for (const b of pop.querySelectorAll('[data-skin]')) b.onclick = async () => {
      const was = document.documentElement.dataset.skin, id = b.dataset.skin;
      applySkin(id); closePopover();
      try { await api('api/prefs', { skin: id }); } catch (e) { applySkin(was); alert(`Couldn't save the look: ${e.message}`); }
    };
  }, 'skins');
}
$('skin-btn').onclick = (e) => { e.stopPropagation(); if (popoverFor === 'skins') closePopover(); else openSkins(e.currentTarget); };

// ── Alerts on her phone (terminusd/src/alerts.ts) ────────────────────────────────
// The host sends one when an agent needs her and she isn't here. "Here" is a page she touched in the last minute.
let usedAt = Date.now();
for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchmove']) addEventListener(ev, () => { usedAt = Date.now(); }, { passive: true, capture: true });
function sayHere() {
  if (document.hidden || !(document.hasFocus() || window.terminusApp) || Date.now() - usedAt > 60000) return;
  fetch(BASE + 'api/here', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Terminus': '1' }, body: '{}' }).catch(() => {});
}
sayHere(); setInterval(sayHere, 15000);
async function alertsRow(el, state) {
  const a = state || await api('api/alerts').catch(() => null);
  if (!a || !el) return;
  const how = a.way === 'app' ? 'In the Terminus app, with buttons to answer' : a.way === 'telegram' ? 'In Telegram, with buttons to answer' : 'Not set up yet';
  const mine = window.terminusApp?.platform === 'ios' ? window.terminusApp.build : 0;
  el.innerHTML = `<div class="skins-h">Alerts on your phone</div>
    <button class="skin-opt" role="switch" aria-checked="${a.on}"${a.way ? '' : ' disabled'}><span><b>${a.on ? 'On' : 'Off'}</b><i>${how}${a.way && a.on ? ', when an agent needs you and you aren’t in Terminus' : ''}</i></span></button>
    ${mine && a.app && Number(a.app.build) > Number(mine) ? `<a class="skin-opt" href="itms-services://?action=download-manifest&amp;url=${encodeURIComponent(new URL(BASE + 'app/manifest.plist', location.href).href)}"><span><b>Update the app</b><i>${esc(a.app.version)} (${esc(a.app.build)}) is ready to install</i></span></a>` : ''}`;
  el.hidden = false;
  el.querySelector('[role=switch]').onclick = async (e) => {
    e.stopPropagation();
    try { alertsRow(el, { ...a, ...(await api('api/alerts', { on: !a.on })) }); } catch (err) { alert(`Couldn't change it: ${err.message}`); }
  };
}

// Start from the copy on this device (a few ms), then the host.
Promise.race([Cache.ready, new Promise((r) => setTimeout(r, 500))]).then(() => {
  if (!host && Cache.host) { host = { ...Cache.host, saved: true }; providers = host.providers || providers; $('host').textContent = host.host + ' · updating…'; }
  route();
  loadHost();
});
loadSkin();
startFeed();
let lastHostPoll = 0;
setInterval(() => {
  const every = Act.settling() && view === 'map' ? 400 : Feed.live ? 5000 : 2000;
  if (Date.now() - lastHostPoll >= every) { lastHostPoll = Date.now(); loadHost(); }
}, 200);
// Once a second normally; four times a second while an action waits to see its result.
let lastConvoPoll = 0;
setInterval(() => {
  if (!current || document.hidden) return;
  if (Act.settling() || Date.now() - lastConvoPoll >= 1000) { lastConvoPoll = Date.now(); loadConvo(); }
}, 250);
setInterval(renderPending, 3000);
