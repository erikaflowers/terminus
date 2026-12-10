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
let providers = {};
let mapView = localStorage.getItem('terminus.mapView') || 'table';
let mapSort = localStorage.getItem('terminus.mapSort') || 'recent';
const rowDrafts = {};
const history = JSON.parse(localStorage.getItem('terminus.history') || '[]');
const drafts = {};             // unsent text per session

function newConvo(id) {
  return { id, seq: 0, first: 0, oldest: 0, results: new Map(), pending: [], lastDay: '', toolsEl: null, session: null, meta: null, prompt: null, loaded: false };
}

let view = 'map';            // map | projects | project | convo
let projRoute = null;        // { name, path }
function route() {
  const m = location.hash.match(/^#s=([0-9a-f-]{36})/);
  const next = m ? m[1] : null;
  const pm = location.hash.match(/^#p=([^&]+)(?:&path=(.*))?$/);
  view = next ? 'convo' : pm ? 'project' : location.hash === '#projects' ? 'projects' : 'map';
  projRoute = pm ? { name: decodeURIComponent(pm[1]), path: decodeURIComponent(pm[2] || '') } : null;
  if (current && convo && $('msg')) drafts[current] = $('msg').value;
  current = next;
  $('shell').classList.toggle('at-home', !current);
  $('shell').classList.remove('show-inspector');
  convo = current ? newConvo(current) : null;
  if (current) buildConvoShell(); else if (view === 'projects') renderProjects(); else if (view === 'project') renderProject(); else renderHome();
  renderNav();
  renderInspector();
  if (current) loadConvo();
}
window.addEventListener('hashchange', route);
$('go-home').onclick = () => { location.hash = ''; };
$('go-projects').onclick = () => { location.hash = 'projects'; };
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
    providers = host.providers || providers;
    $('host').textContent = host.host + ' · ' + host.sessions.length + ' agents';
    renderNav();
    if (view === 'map') { if (!document.activeElement?.closest?.('.sessions select, .table-bar select')) renderHome(); renderInspector(); }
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
    c.session = d.session; c.meta = d.meta; c.prompt = d.prompt || null; c.repo = d.repo || null; providers = d.providers || providers;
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
  $('go-home').classList.toggle('active', view === 'map');
  $('go-projects').classList.toggle('active', view === 'projects' || view === 'project');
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
  // Keep anything typed in the table's reply boxes across refreshes.
  const focusId = document.activeElement?.dataset?.reply;
  const caret = focusId ? document.activeElement.selectionStart : 0;
  for (const i of document.querySelectorAll('input[data-reply]')) rowDrafts[i.dataset.reply] = i.value;
  let h = `<div class="map"><div class="map-bar"><div class="attention">${att || '<span class="attn">Everyone\'s idle.</span>'}</div>
    <div class="seg">${['table', 'cards'].map((v) => `<button data-view="${v}" class="${mapView === v ? 'on' : ''}">${v === 'table' ? 'Table' : 'Cards'}</button>`).join('')}</div></div>`;
  if (mapView === 'table') h += tableHTML();
  else for (const [name, list] of groups()) h += `<h2>${esc(name)}</h2><div class="cards">` + list.map(card).join('') + '</div>';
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
      const p = parsePrompt(s.prompt);
      latest = `<div class="q">❓ ${esc(p.question)}</div>`;
      actions = `<div class="row-opts">${p.opts.map((o) => `<button class="btn sm ${o.n === '1' ? '' : 'ghost'}" data-key="${o.n}" data-sid="${s.id}" title="${esc(o.label)}">${esc(o.n)}. ${esc(o.label.length > 22 ? o.label.slice(0, 21) + '…' : o.label)}</button>`).join('')}<button class="btn sm ghost" data-key="Escape" data-sid="${s.id}">Esc</button></div>`;
    } else if (s.state === 'working') latest = `<div class="now">⟳ ${esc(s.nowDoing || 'Working…')}</div>`;
    else latest = `<div class="said">${esc((s.lastText || s.nowDoing || '—').replace(/[*#`>|]+/g, '').replace(/\s+/g, ' ').slice(0, 260))}</div>`;
    return `<tr class="${s.state}">
      <td class="c-light"><span class="dot ${s.state}"></span></td>
      <td class="c-agent"><a href="#s=${s.id}">${avatar(s)}<span><b>${esc(s.agent)}</b><span class="ts">${esc(s.tmux || '')}</span></span></a></td>
      <td class="c-repo">${s.repo ? `<span class="repo-chip">⎇ ${esc(s.repo)}</span>` : '<span class="muted">—</span>'}<div class="ts">${esc(s.title || '')}</div></td>
      <td class="c-latest">${latest}${actions}</td>
      <td class="c-when">${esc(ago(s.lastAt))}</td>
      <td class="c-act">
        <form class="row-reply" data-sid="${s.id}"><input data-reply="${s.id}" placeholder="Reply to ${esc(s.agent)}…" autocomplete="off"><button class="btn sm" type="submit">Send</button></form>
        <div class="row-btns">${s.state === 'working' ? `<button class="btn sm ghost" data-key="Escape" data-sid="${s.id}">Stop</button>` : ''}<a class="btn sm ghost" href="#s=${s.id}">Open</a></div>
      </td></tr>`;
  }).join('');
  return `<div class="table-bar"><label class="muted">Sort <select data-sort>${Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${k === mapSort ? 'selected' : ''}>${v}</option>`).join('')}</select></label></div>
    <div class="table-wrap"><table class="sessions"><thead><tr><th></th><th>Agent</th><th>Repo</th><th>Latest</th><th>When</th><th>Quick reply</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
function bindMap(focusId, caret) {
  for (const b of document.querySelectorAll('.seg button[data-view]')) b.onclick = () => { mapView = b.dataset.view; localStorage.setItem('terminus.mapView', mapView); renderHome(); };
  const sel = document.querySelector('select[data-sort]');
  if (sel) sel.onchange = () => { mapSort = sel.value; localStorage.setItem('terminus.mapSort', mapSort); renderHome(); };
  for (const i of document.querySelectorAll('input[data-reply]')) {
    i.value = rowDrafts[i.dataset.reply] || '';
    i.oninput = () => { rowDrafts[i.dataset.reply] = i.value; };
    if (i.dataset.reply === focusId) { i.focus(); try { i.setSelectionRange(caret, caret); } catch {} }
  }
  for (const f of document.querySelectorAll('form.row-reply')) f.onsubmit = async (e) => {
    e.preventDefault();
    const sid = f.dataset.sid, inp = f.querySelector('input'), text = inp.value;
    if (!text.trim()) return;
    const btn = f.querySelector('button'); btn.disabled = true; btn.textContent = '…';
    try { await api(`api/session/${sid}/send`, { text }); rowDrafts[sid] = ''; inp.value = ''; btn.textContent = 'Sent ✓'; }
    catch (err) { btn.textContent = 'Failed'; alert('Not sent: ' + err.message); }
    setTimeout(() => { btn.disabled = false; btn.textContent = 'Send'; }, 1500);
  };
  for (const b of document.querySelectorAll('button[data-key][data-sid]')) b.onclick = async () => {
    b.disabled = true;
    try { await api(`api/session/${b.dataset.sid}/key`, { key: b.dataset.key }); b.textContent = '✓'; setTimeout(loadHost, 600); }
    catch (err) { alert("Didn't reach the session: " + err.message); b.disabled = false; }
  };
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

function parsePrompt(lines) {
  const opts = [];
  for (const l of lines || []) { const m = l.match(/^\s*(?:[❯>]\s*)?(\d)\.\s+(.+?)\s*$/); if (m) opts.push({ n: m[1], label: m[2] }); }
  const body = (lines || []).filter((l) => !/^\s*(?:[❯>]\s*)?\d\.\s+/.test(l) && !/^\s{4,}\S/.test(l) && !/(Enter to (select|confirm)|Esc to cancel)/.test(l))
    .join('\n').replace(/[─━═╭╮╰╯│┃]+/g, '').replace(/\n{3,}/g, '\n\n').trim();
  const question = body.split('\n').map((x) => x.replace(/^[⏺●☐\s]+/, '').trim()).filter(Boolean).reverse().find((x) => /\?$/.test(x)) || body.split('\n').filter(Boolean).pop() || '';
  return { opts, body, question };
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
    <div class="sub">${convo?.repo ? `<span class="repo-chip" title="Repo of interest${convo.repo.pinned ? ' (pinned)' : ' (last touched)'}">⎇ ${esc(convo.repo.name)}${convo.repo.branch ? ' · ' + esc(convo.repo.branch) : ''}</span> ` : ''}${esc(s.cwd)}${s.tmux ? ' · tmux ' + esc(s.tmux) : ''}</div></div>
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
  if (view === 'projects' || view === 'project') return; // those views draw their own
  if (!current) {
    const n = host?.sessions.length ?? 0;
    const working = host?.sessions.filter((s) => s.state === 'working').length ?? 0;
    const waiting = host?.sessions.filter((s) => s.state === 'waiting').length ?? 0;
    el.innerHTML = `<div class="insp-sec"><h3>Host</h3><dl class="kv"><dt>Machine</dt><dd>${esc(host?.host ?? '')}</dd><dt>Agents</dt><dd>${n} (${working} working, ${waiting} waiting)</dd><dt>Panes</dt><dd>${host?.panes.length ?? 0} other tmux panes</dd><dt>Updated</dt><dd>${esc(clock(host?.scannedAt))}</dd></dl></div>
      <div class="insp-sec"><h3>Services status</h3>${Object.entries(providers).map(([id, st]) => `<div class="svc-row"><span class="light ${LIGHT[st.indicator] || 'unk'}"></span>${esc(PNAMES[id] || id)} <span class="ts">${esc(st.description)}</span></div>`).join('') || '<div class="empty">Checking…</div>'}</div>
      <div class="insp-sec"><h3>Still to come in P1</h3><div class="soon">The Mac app and menu-bar companion, Places (every tailnet page) and the projects list. Then P2: a shared plan and checklist you and the agent both edit.</div></div>`;
    return;
  }
  const s = convo?.session; const m = convo?.meta;
  if (!s) { el.innerHTML = ''; return; }
  const todos = m?.todos?.length ? m.todos.map((t) => `<div class="todo ${esc(t.status)}"><span class="box">${t.status === 'completed' ? '✓' : ''}</span><span>${esc(t.text)}</span></div>`).join('') : '<div class="empty">No to-do list in this session yet.</div>';
  const prs = s.prs.length ? s.prs.slice().reverse().slice(0, 8).map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc((p.repo || '').split('/').pop())} #${esc(p.number ?? '')}</a>`).join('') + (s.prs.length > 8 ? `<div class="empty">and ${s.prs.length - 8} earlier</div>` : '') : '<div class="empty">None</div>';
  const files = m?.files?.length ? m.files.slice(0, 15).map((f) => `<div class="mono" title="${esc(f)}">${esc(f.split('/').slice(-2).join('/'))}</div>`).join('') : '<div class="empty">None yet</div>';
  const links = m?.links?.length ? m.links.slice().reverse().slice(0, 15).map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer" title="${esc(u)}">${esc(u.replace(/^https?:\/\//, ''))}</a>`).join('') : '<div class="empty">None yet</div>';
  const html = repoHTML(convo.repo) + `
    <div class="insp-sec"><h3>Now</h3><div style="font-size:14px">${esc(s.nowDoing || '—')}</div><div class="ts">${esc(STATE_LABEL[s.state])} · last activity ${esc(ago(s.lastAt))}</div></div>
    <div class="insp-sec"><h3>Checklist</h3>${todos}</div>
    <div class="insp-sec"><h3>PRs from this session</h3><div class="list">${prs}</div></div>
    <div class="insp-sec"><h3>Files changed</h3><div class="list">${files}</div></div>
    <div class="insp-sec"><h3>Links</h3><div class="list">${links}</div></div>
    <div class="insp-sec"><h3>Session</h3><dl class="kv">
      <dt>Folder</dt><dd>${esc(s.cwd)}</dd><dt>Branch</dt><dd>${esc(s.branch || '—')}</dd>
      <dt>tmux</dt><dd>${esc(s.tmux || '—')} ${esc(s.pane || '')}</dd><dt>Model</dt><dd>${esc(s.model || '—')}</dd>
      <dt>Claude</dt><dd>${esc(s.version || '')}</dd><dt>Started</dt><dd>${s.startedAt ? esc(new Date(s.startedAt).toLocaleString()) : '—'}</dd>
    </dl>${s.tmux ? `<div class="soon" style="margin-top:8px">From any terminal: <code>attach ${esc(s.tmux)}</code></div>` : ''}</div>`;
  if (el.dataset.html !== html && !el.contains(document.activeElement)) { el.innerHTML = html; el.dataset.html = html; bindRepo(el); }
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
  const opts = [`<option value="">Auto: last touched${!r.pinned ? ` (${esc(r.name)})` : ''}</option>`]
    .concat(r.candidates.map((c) => `<option value="${esc(c.dir)}" ${r.pinned && c.dir === r.dir ? 'selected' : ''}>Pin: ${esc(c.name)}</option>`)).join('');
  const ab = [r.dirty ? `${r.dirty} uncommitted` : '', r.ahead ? `${r.ahead} to push` : '', r.behind ? `${r.behind} behind` : ''].filter(Boolean).join(' · ');
  const card = r.card ? `<div class="sub-h">Project card</div><div class="cardline"><b>${esc(r.card.title)}</b>${r.card.state ? ` <span class="pill">${esc(r.card.state)}</span>` : ''}</div>
    ${r.card.inbox.length ? r.card.inbox.map((i) => `<div class="todo"><span class="box"></span><span>${esc(i)}</span></div>`).join('') : ''}
    ${r.card.log[0] ? `<div class="ts" title="${esc(r.card.log.join('\n'))}">Latest: ${esc(r.card.log[0])}</div>` : ''}` : '';
  const ci = r.ci ? `<a class="ci ${esc(r.ci.conclusion || r.ci.status)}" href="${esc(r.ci.url)}" target="_blank" rel="noopener noreferrer">CI: ${esc(r.ci.name)} · ${esc(r.ci.conclusion || r.ci.status)} · ${esc(ago(r.ci.when))}</a>` : '';
  const prs = (r.prs || []).map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">#${p.number} ${esc(p.title)}</a>`).join('');
  const commits = r.commits.slice(0, 6).map((c) => `<div class="commit" title="${esc(c.subject)}"><span class="mono">${esc(c.hash)}</span> ${esc(c.subject)} <span class="ts">· ${esc(c.agent || c.author)} · ${esc(ago(c.when))}</span></div>`).join('');
  const docs = r.docs.map((d) => `<a href="#" data-doc="${esc(d)}">${esc(d)}</a>`).join('');
  return `<div class="insp-sec repo">
    <h3>Repo <select class="pin" data-pin title="Which repo this conversation is about">${opts}</select></h3>
    <div class="repo-name">⎇ ${esc(r.name)}${r.worktreeOf ? ` <span class="muted">worktree of ${esc(r.worktreeOf)}</span>` : ''}</div>
    <div class="ts">${esc(r.branch || '')}${ab ? ' · ' + esc(ab) : ''}${r.slug ? ` · <a href="https://github.com/${esc(r.slug)}" target="_blank" rel="noopener noreferrer">${esc(r.slug)}</a>` : ''}</div>
    ${r.services.length ? `<div class="sub-h">Services</div><div class="svcs">${r.services.map(svcHTML).join('')}</div>` : ''}
    ${card}
    ${prs || ci ? `<div class="sub-h">Open PRs</div><div class="list">${prs || '<div class="empty">None</div>'}</div>${ci}` : ''}
    <div class="sub-h">Recent commits</div>${commits || '<div class="empty">None</div>'}
    ${docs ? `<div class="sub-h">Docs</div><div class="list">${docs}</div>` : ''}
  </div>`;
}
function bindRepo(el) {
  const sel = el.querySelector('select[data-pin]');
  if (sel) sel.onchange = async () => { try { await api(`api/session/${convo.id}/repo`, { dir: sel.value || null }); el.dataset.html = ''; loadConvo(); } catch (e) { alert(e.message); } };
  for (const a of el.querySelectorAll('a[data-doc]')) a.onclick = (e) => { e.preventDefault(); openDoc(convo.repo.dir, a.dataset.doc); };
}
async function openDoc(dir, path) {
  let d;
  try { d = await api(`api/doc?dir=${encodeURIComponent(dir)}&path=${encodeURIComponent(path)}`); } catch (e) { alert('Could not open: ' + e.message); return; }
  const m = document.createElement('div');
  m.className = 'modal-backdrop';
  m.innerHTML = `<div class="modal doc"><div class="modal-head"><h2>${esc(path)}</h2><button class="icon-btn" data-close>✕</button></div><div class="msg-assistant">${md(d.text)}</div></div>`;
  m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-close]')) m.remove(); });
  document.body.appendChild(m);
}

// ── Projects (project-first) ──────────────────────────────────────────────────
let projects = null;
let projSort = localStorage.getItem('terminus.projSort') || 'recent';
let projFilter = '';
async function renderProjects(fresh) {
  $('topnav').innerHTML = `<div class="who"><h1>Projects</h1><div class="sub">${esc(projects?.root || '~/claude projects')} · ${projects ? projects.projects.length + ' folders' : 'loading…'}</div></div>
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
    return `<div class="entry"><span class="ico">·</span><span class="nm">${esc(e.name)}</span>${st}${meta}</div>`;
  }).join('');
  const agents = d.sessions.length ? d.sessions.map(card).join('') : `<div class="empty">No agent is working in ${esc(name)} right now.</div>`;
  $('center').innerHTML = `<div class="map">
    <h2>Agents in this project</h2><div class="cards">${agents}</div>
    <h2>Files</h2><div class="crumbs">${crumbs}</div>
    <div class="files">${up}${entries || '<div class="empty">Empty folder.</div>'}</div>
    <p class="ts" style="margin-top:8px">Markdown files open here. Other files are listed by name only.</p></div>`;
  for (const a of document.querySelectorAll('.files a[data-doc]')) a.onclick = (e) => { e.preventDefault(); openDoc(d.dir, a.dataset.doc); };
  if (r) { const el = $('inspector'); el.innerHTML = repoHTML({ ...r, candidates: [], pinned: false }).replace(/<select[\s\S]*?<\/select>/, ''); el.dataset.html = ''; for (const a of el.querySelectorAll('a[data-doc]')) a.onclick = (e) => { e.preventDefault(); openDoc(d.dir, a.dataset.doc); }; }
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
    <div class="agent-grid">${agents.map((a) => `<button class="agent-pick" data-key="${esc(a.key)}" style="--c:${color(a.key)}"><span class="avatar" style="background:${color(a.key)}">${initial(a.name)}</span><span>${esc(a.name)}</span>${a.running ? '<span class="run">running</span>' : ''}</button>`).join('')}</div>
    ${opts.repoDir ? `<div class="field">Repo <span class="muted">${esc(opts.repoDir.replace(/^\/Users\/[^/]+/, '~'))}</span></div>` : ''}
    <label class="field">Project <span class="muted">(optional: starts a second copy, e.g. "newsite" makes lee-newsite)</span><input id="proj" placeholder="leave empty for the agent's main session" autocomplete="off" autocapitalize="none" value="${esc(opts.repoName ? opts.repoName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) : '')}"></label>
    ${opts.repoDir ? `<label class="field" style="margin-top:12px">First message <span class="muted">(sent once Claude Code is up; clear it to send nothing)</span><textarea id="first" rows="3">We're working in ${esc(opts.repoDir.replace(/^\/Users\/[^/]+/, '~'))} today. Read its CLAUDE.md and README if it has them, then give me a short status of where it stands and wait for instructions.</textarea></label>` : ''}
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

route();
loadHost();
setInterval(loadHost, 2000);
setInterval(() => { if (current && !document.hidden) loadConvo(); }, 1000);
setInterval(renderPending, 3000);
