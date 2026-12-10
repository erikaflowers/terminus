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
let convo = { id: null, seq: 0, events: [], results: new Map(), meta: null, session: null };
let showInspector = true;

function route() {
  const m = location.hash.match(/^#s=([0-9a-f-]{36})/);
  current = m ? m[1] : null;
  $('shell').classList.toggle('at-home', !current);
  if (!current) convo = { id: null, seq: 0, events: [], results: new Map(), meta: null, session: null };
  render();
  if (current) loadConvo(true);
}
window.addEventListener('hashchange', route);
$('go-home').onclick = () => { location.hash = ''; };

async function getJSON(path) {
  const r = await fetch(BASE + path, { cache: 'no-store' });
  if (!r.ok) throw new Error(r.status + ' ' + path);
  return r.json();
}

async function loadHost() {
  try {
    host = await getJSON('api/host');
    $('host').textContent = host.host + ' · ' + host.sessions.length + ' agents';
    renderNav();
    if (!current) renderHome();
  } catch (e) { $('host').textContent = 'host unreachable'; }
}

async function loadConvo(fresh) {
  if (!current) return;
  const id = current;
  if (fresh || convo.id !== id) convo = { id, seq: 0, events: [], results: new Map(), meta: null, session: null };
  try {
    const d = await getJSON(`api/session/${id}?since=${convo.seq}`);
    if (current !== id) return;
    convo.session = d.session; convo.meta = d.meta;
    const firstLoad = convo.seq === 0;
    const added = d.events.filter((e) => e.n > convo.seq);
    for (const e of added) {
      if (e.kind === 'result') convo.results.set(e.id, e);
      else convo.events.push(e);
    }
    convo.seq = Math.max(convo.seq, d.seq);
    if (firstLoad || added.length) renderConvo(firstLoad);
    renderTop(); renderInspector();
  } catch (e) {
    if (String(e.message).startsWith('404')) { $('center').innerHTML = '<div class="map"><p class="empty">That session has ended.</p></div>'; }
  }
}

// ── Rendering ─────────────────────────────────────────────────────────────────
function groups() {
  const g = new Map();
  for (const s of host?.sessions ?? []) { if (!g.has(s.group)) g.set(s.group, []); g.get(s.group).push(s); }
  return [...g.entries()].sort((a, b) => (a[0] === 'Crew' ? -1 : b[0] === 'Crew' ? 1 : a[0].localeCompare(b[0])));
}

function renderNav() {
  if (!host) return;
  const waiting = host.sessions.filter((s) => s.state === 'waiting');
  let h = '';
  if (waiting.length) h += `<div class="nav-label">Needs you</div>` + waiting.map(navItem).join('');
  for (const [name, list] of groups()) h += `<div class="nav-label">${esc(name)}</div>` + list.map(navItem).join('');
  const panes = host.panes.filter((p) => p.command !== 'zsh' && p.command !== 'bash');
  if (panes.length) {
    h += `<div class="nav-label">Other panes</div>` + panes.map((p) => `<div class="nav-pane"><span>${esc(p.session)}</span><b>${esc(p.windowName)} · ${esc(p.command)}</b></div>`).join('');
  }
  $('nav').innerHTML = h;
  $('go-home').classList.toggle('active', !current);
}
function navItem(s) {
  const sub = s.title || s.nowDoing || s.cwd;
  return `<a class="nav-item ${s.id === current ? 'active' : ''}" href="#s=${s.id}" style="text-decoration:none">${avatar(s)}<span class="txt"><span class="name">${esc(s.agent)}${s.tmux && !s.tmux.toLowerCase().startsWith(s.agentKey) ? ` <span style="opacity:.6">· ${esc(s.tmux)}</span>` : ''}</span><span class="sub">${esc(sub)}</span></span></a>`;
}

function renderHome() {
  $('topnav').innerHTML = `<div class="who"><h1>Host map</h1><div class="sub">${esc(host?.host ?? '')} · updated ${esc(clock(host?.scannedAt))}</div></div>`;
  if (!host) { $('center').innerHTML = '<div class="map"><p class="empty">Looking for sessions…</p></div>'; return; }
  const att = host.sessions.filter((s) => s.state !== 'idle')
    .sort((a, b) => (a.state === 'waiting' ? -1 : 1) - (b.state === 'waiting' ? -1 : 1))
    .map((s) => `<a class="attn ${s.state}" href="#s=${s.id}" style="text-decoration:none;color:inherit">${avatar(s)} <b>${esc(s.agent)}</b> ${s.state === 'waiting' ? 'needs a yes' : 'is working'}</a>`).join('');
  let h = `<div class="map">${att ? `<div class="attention">${att}</div>` : `<div class="attention"><span class="attn">Everyone's idle.</span></div>`}`;
  for (const [name, list] of groups()) {
    h += `<h2>${esc(name)}</h2><div class="cards">` + list.map(card).join('') + '</div>';
  }
  const panes = host.panes;
  if (panes.length) {
    h += `<h2>Other tmux panes</h2><div class="panes">` + panes.map((p) => `<div class="pane"><b>${esc(p.session)}</b> · ${esc(p.windowName)}<br><span class="chip">${esc(p.command)}</span> <span class="ts">${esc(p.path)}</span></div>`).join('') + '</div>';
  }
  $('center').innerHTML = h + '</div>';
  renderInspector();
}
function card(s) {
  const prs = s.prs.length ? `<span class="chip">${s.prs.length} PR${s.prs.length > 1 ? 's' : ''}</span>` : '';
  return `<a class="card" href="#s=${s.id}" style="--c:${color(s.agentKey)};text-decoration:none;color:inherit">
    <div class="card-top">${avatar(s)}<span class="card-name">${esc(s.agent)}</span><span class="pill ${s.state}">${STATE_LABEL[s.state]}</span></div>
    ${s.title ? `<div class="card-title">${esc(s.title)}</div>` : ''}
    <div class="card-now">${esc(s.nowDoing || '—')}</div>
    <div class="card-meta">${s.branch ? `<span class="chip">${esc(s.branch)}</span>` : ''}${prs}<span>${esc(ago(s.lastAt))}</span>${s.tmux ? `<span>tmux ${esc(s.tmux)}</span>` : ''}</div>
  </a>`;
}

function renderTop() {
  const s = convo.session || host?.sessions.find((x) => x.id === current);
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
}

function toolHTML(e) {
  const r = convo.results.get(e.id);
  const cls = !r ? 'pending' : r.error ? 'err' : '';
  const st = !r ? '…' : r.error ? 'failed' : '✓';
  let body = '';
  if (e.diff) {
    const lines = (t, c, p) => t.split('\n').map((x) => `<span class="${c}">${p} ${esc(x)}</span>`).join('');
    body += `<pre class="diff">${lines(e.diff.old, 'del', '−')}${lines(e.diff.new, 'add', '+')}</pre>`;
  } else if (e.detail) body += `<pre>${esc(e.detail)}</pre>`;
  if (r && r.text) body += `<div class="lbl">${r.error ? 'Error' : 'Result'}</div><pre>${esc(r.text)}</pre>`;
  return `<details class="tool ${cls}" data-id="${esc(e.id)}"><summary><span class="tname">${esc(e.name.startsWith('mcp__') ? e.name.split('__')[1] : e.name)}</span><span class="ttitle">${esc(e.title)}</span><span class="tstate">${st}</span></summary>${body}</details>`;
}

function convoHTML() {
  const out = [];
  let tools = [];
  const flush = () => { if (tools.length) { out.push(`<div class="tools">${tools.join('')}</div>`); tools = []; } };
  let lastDay = '';
  for (const e of convo.events) {
    const day = e.t ? new Date(e.t).toDateString() : '';
    if (day && day !== lastDay) { flush(); out.push(`<div class="divider">${esc(new Date(e.t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }))}</div>`); lastDay = day; }
    if (e.kind === 'tool') { tools.push(toolHTML(e)); continue; }
    flush();
    if (e.kind === 'user') out.push(`<div class="msg-user" title="${esc(clock(e.t))}">${esc(e.text)}</div>`);
    else if (e.kind === 'assistant') out.push(`<div class="msg-assistant">${md(e.text)}</div>`);
    else if (e.kind === 'command') out.push(`<div class="marker">/${esc(e.text.replace(/^\//, ''))}</div>`);
    else if (e.kind === 'compact') out.push(`<div class="divider">${esc(e.text)}</div>`);
  }
  flush();
  return out.join('');
}

function renderConvo(scrollToEnd) {
  const c = $('center');
  const nearBottom = c.scrollHeight - c.scrollTop - c.clientHeight < 160;
  const open = new Set([...c.querySelectorAll('details.tool[open]')].map((d) => d.dataset.id));
  const note = convo.events.length >= 590 && convo.seq > convo.events.length ? '<div class="earlier">Showing the most recent part of this conversation.</div>' : '';
  c.innerHTML = `<div class="chat">${note}${convoHTML() || '<p class="empty">No messages yet.</p>'}</div>`;
  for (const d of c.querySelectorAll('details.tool')) if (open.has(d.dataset.id)) d.open = true;
  if (scrollToEnd || nearBottom) c.scrollTop = c.scrollHeight;
}

function renderInspector() {
  const el = $('inspector');
  if (!current) {
    const n = host?.sessions.length ?? 0;
    const working = host?.sessions.filter((s) => s.state === 'working').length ?? 0;
    const waiting = host?.sessions.filter((s) => s.state === 'waiting').length ?? 0;
    el.innerHTML = `<div class="insp-sec"><h3>Host</h3><dl class="kv"><dt>Machine</dt><dd>${esc(host?.host ?? '')}</dd><dt>Agents</dt><dd>${n} (${working} working, ${waiting} waiting)</dd><dt>Panes</dt><dd>${host?.panes.length ?? 0} other tmux panes</dd><dt>Updated</dt><dd>${esc(clock(host?.scannedAt))}</dd></dl></div>
      <div class="insp-sec"><h3>Coming in P1–P2</h3><div class="soon">Places (every tailnet page), the projects index, and a shared plan and checklist you and the agent both edit.</div></div>`;
    return;
  }
  const s = convo.session; const m = convo.meta;
  if (!s) { el.innerHTML = ''; return; }
  const todos = m?.todos?.length ? m.todos.map((t) => `<div class="todo ${esc(t.status)}"><span class="box">${t.status === 'completed' ? '✓' : ''}</span><span>${esc(t.text)}</span></div>`).join('') : '<div class="empty">No to-do list in this session yet.</div>';
  const prs = s.prs.length ? s.prs.slice().reverse().slice(0, 8).map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc((p.repo || '').split('/').pop())} #${esc(p.number ?? '')}</a>`).join('') + (s.prs.length > 8 ? `<div class="empty">and ${s.prs.length - 8} earlier</div>` : '') : '<div class="empty">None</div>';
  const files = m?.files?.length ? m.files.slice(0, 15).map((f) => `<div class="mono" title="${esc(f)}">${esc(f.split('/').slice(-2).join('/'))}</div>`).join('') : '<div class="empty">None yet</div>';
  const links = m?.links?.length ? m.links.slice().reverse().slice(0, 15).map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer" title="${esc(u)}">${esc(u.replace(/^https?:\/\//, ''))}</a>`).join('') : '<div class="empty">None yet</div>';
  el.innerHTML = `
    <div class="insp-sec"><h3>Now</h3><div style="font-size:14px">${esc(s.nowDoing || '—')}</div><div class="ts">${esc(STATE_LABEL[s.state])} · last activity ${esc(ago(s.lastAt))}</div></div>
    <div class="insp-sec"><h3>Checklist</h3>${todos}</div>
    <div class="insp-sec"><h3>Pull requests</h3><div class="list">${prs}</div></div>
    <div class="insp-sec"><h3>Files changed</h3><div class="list">${files}</div></div>
    <div class="insp-sec"><h3>Links</h3><div class="list">${links}</div></div>
    <div class="insp-sec"><h3>Session</h3><dl class="kv">
      <dt>Folder</dt><dd>${esc(s.cwd)}</dd><dt>Branch</dt><dd>${esc(s.branch || '—')}</dd>
      <dt>tmux</dt><dd>${esc(s.tmux || '—')} ${esc(s.pane || '')}</dd><dt>Model</dt><dd>${esc(s.model || '—')}</dd>
      <dt>Claude</dt><dd>${esc(s.version || '')}</dd><dt>Started</dt><dd>${s.startedAt ? esc(new Date(s.startedAt).toLocaleString()) : '—'}</dd>
    </dl></div>
    <div class="insp-sec"><h3>Coming in P2</h3><div class="soon">A plan and checklist you and the agent both edit, plus the project's card.</div></div>`;
}

function render() {
  renderNav();
  if (current) { renderTop(); $('center').innerHTML = '<div class="map"><p class="empty">Loading conversation…</p></div>'; renderInspector(); }
  else renderHome();
}

route();
loadHost();
setInterval(loadHost, 3000);
setInterval(() => loadConvo(false), 1500);
