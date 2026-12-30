// Terminus 2: a Relic board beside the chat, in the document pane's place. Relic stays its own app: this
// is its page in a frame, a picker for which board, and a note to the chat's agent saying which one is
// open (server.ts viewingNote), so "the board" means something to both of them.
'use strict';

const Board = { open: false, cur: null, list: null, sel: [] };
const lastBoard = { get: (k) => { try { return JSON.parse(localStorage.getItem('boards') || '{}')[k]; } catch { return null; } }, set: (k, id) => { try { const m = JSON.parse(localStorage.getItem('boards') || '{}'); m[k] = id; localStorage.setItem('boards', JSON.stringify(m)); } catch {} } };
const chatOf = () => convo?.chat || everyChat().find((s) => s.id === current)?.chat || '';

/** Another pane is taking the place. */
function leaveBoard() { if (!Board.open) return; Board.open = false; Board.cur = null; Board.sel = []; $('docpane').classList.remove('board'); }

/** Opens the pane on a board (the chat's last one if none is given), at one object if a ref is given. */
async function openBoards(id, ref) {
  if (Doc.path) closePane();
  if (Hop.open) closeHopper();
  Object.assign(Board, { open: true, cur: null, list: null, sel: [] });
  $('shell').classList.add('doc-open');
  const pane = $('docpane');
  pane.hidden = false; pane.classList.add('board');
  pane.innerHTML = `<div class="dp-head"><div class="dp-title"><b>Board</b><span class="dp-where">Relic</span></div>
    <div class="dp-acts"><button class="btn sm ghost" data-all hidden>All boards</button><a class="icon-btn" data-out target="_blank" rel="noopener" title="Open in its own window" hidden>↗</a><button class="icon-btn" data-close title="Close">✕</button></div></div>
    <div class="bd-add" hidden></div>
    <div class="dp-body"><div class="empty" style="padding:20px"><span class="spinner"></span> Asking Relic for its boards…</div></div>`;
  pane.querySelector('[data-close]').onclick = closeBoard;
  pane.querySelector('[data-all]').onclick = () => { Board.cur = null; Board.sel = []; loadBoards(); reportViewing(); };
  await loadBoards(id || lastBoard.get(chatOf()), ref);
}

function closeBoard() {
  leaveBoard();
  $('shell').classList.remove('doc-open');
  const pane = $('docpane'); pane.hidden = true; pane.innerHTML = '';
  reportViewing();
}

async function loadBoards(pick, ref) {
  const pane = $('docpane'), body = pane.querySelector('.dp-body');
  pane.querySelector('[data-all]').hidden = true; pane.querySelector('[data-out]').hidden = true; pane.querySelector('.bd-add').hidden = true;
  pane.querySelector('.dp-title b').textContent = 'Board'; pane.querySelector('.dp-where').textContent = 'Relic';
  try { Board.list = (await api('api/relic/boards')).boards; }
  catch (e) { if (Board.open) { body.innerHTML = `<div class="empty" style="padding:20px">${esc(e.message)}. <button class="linkish">Try again</button></div>`; body.querySelector('button').onclick = () => loadBoards(pick, ref); } return; }
  if (!Board.open) return;
  const hit = pick && Board.list.find((b) => b.id === pick);
  if (hit) return showBoard(hit, ref);
  body.innerHTML = `<div class="bd-pick"><form class="bd-new"><input placeholder="Name a new board…" autocomplete="off"><button class="btn sm" type="submit">New board</button></form>
    ${Board.list.map((b) => `<button class="bd-row" data-b="${esc(b.id)}"><b>${esc(b.name)}</b><span class="ts">${b.folder ? esc(b.folder) + ' · ' : ''}${b.objects} object${b.objects === 1 ? '' : 's'} · edited ${esc(ago(b.editedAt))}${b.editedBy ? ' by ' + esc(b.editedBy) : ''}</span></button>`).join('') || '<div class="empty">No boards yet.</div>'}</div>`;
  for (const r of body.querySelectorAll('[data-b]')) r.onclick = () => showBoard(Board.list.find((b) => b.id === r.dataset.b));
  body.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const name = body.querySelector('input').value.trim(); if (!name) return body.querySelector('input').focus();
    try { const r = await act('relic:new', () => api('api/relic/boards', { name }), { label: 'Making the board', el: body.querySelector('.bd-new button') }); if (r?.board && Board.open) showBoard(r.board); }
    catch (x) { alert(x.message); }
  };
}

function showBoard(b, ref) {
  Board.cur = b; Board.sel = []; lastBoard.set(chatOf(), b.id);
  loadAdd();
  const pane = $('docpane'), body = pane.querySelector('.dp-body'), out = pane.querySelector('[data-out]');
  pane.querySelector('.dp-title b').textContent = b.name;
  boardWhere();
  pane.querySelector('[data-all]').hidden = false; out.hidden = false; out.href = b.url;
  // A secure page may not show an insecure one inside it (a Relic running without an https address).
  if (location.protocol === 'https:' && !b.url.startsWith('https:')) {
    body.innerHTML = `<div class="empty" style="padding:20px">This Relic gives out a plain http address, and this page is https, so the browser won't show the board in here.<br><br><a class="btn sm" href="${esc(b.url)}" target="_blank" rel="noopener">Open it in its own window</a><br><br>The agent is still told which board you picked.</div>`;
  } else {
    body.innerHTML = '';
    // embed=1: Relic leaves out its own way back to the board list. This pane has one (All boards).
    const f = document.createElement('iframe');
    f.className = 'bd-frame'; f.title = 'Relic board: ' + b.name; f.allow = 'clipboard-read; clipboard-write; fullscreen';
    f.referrerPolicy = 'origin'; // so Relic's page knows whom to tell what is selected (Terminus sends no referrer otherwise)
    f.src = b.url + '?embed=1' + (ref ? '#o=' + ref : '');
    body.append(f);
  }
  reportViewing();
}
function boardWhere() {
  const el = $('docpane').querySelector('.dp-where'); if (!el || !Board.cur) return;
  el.textContent = 'Relic' + (Board.cur.folder ? ' / ' + Board.cur.folder : '') + (Board.sel.length ? ` · ${Board.sel.length} selected` : '');
}

// What she has selected on the board, as Relic's page tells it (only refs). It goes to the chat's agent with
// her next message, so "these two" means something.
let selTimer;
window.addEventListener('message', (e) => {
  const f = document.querySelector('#docpane .bd-frame'), d = e.data;
  if (!Board.cur || !f || e.source !== f.contentWindow || e.origin !== new URL(Board.cur.url).origin) return;
  if (d?.relic !== 1 || d.type !== 'selection' || d.board !== Board.cur.id || !Array.isArray(d.refs)) return;
  Board.sel = d.refs.slice(0, 500).map(String);
  boardWhere();
  clearTimeout(selTimer); selTimer = setTimeout(reportViewing, 80);
});

// The line under the title: may the agent beside the board add notes on its own (src/contribute.ts)?
let addSeen = '';
async function loadAdd() {
  const id = Board.cur?.id; if (!id) return;
  try { const r = await api('api/relic/contribute?board=' + id); if (Board.cur?.id === id) drawAdd(r); } catch { /* the next event or minute */ }
}
function drawAdd(r) {
  const el = $('docpane').querySelector('.bd-add'); if (!el) return;
  if (isCodex(convo?.session)) { addSeen = ''; el.innerHTML = `<span class="bd-say">${esc(convo.session.agent)} sees this board when you send from here. Adding notes on its own is for Claude agents so far.</span>`; el.hidden = false; return; }
  const who = esc(convo?.session?.agent || 'the agent'), n = (k) => `${k} note${k === 1 ? '' : 's'}`;
  const by = r.last && esc(r.last.agent), when = r.last && esc(ago(new Date(r.last.at).toISOString()));
  let say = '', acts = '';
  if (r.on) {
    if (r.looking) say = `<span class="spinner"></span> ${esc(r.looking)} is looking…`;
    else if (r.held) say = `${n(r.held)} waiting until you pause`;
    else if (r.paused) { say = 'Paused: you deleted the last two sets'; acts = '<button class="linkish" data-op="on">Start again</button>'; }
    else if (r.capped) say = `Done for today: the $${r.cap} limit is reached`;
    else if (r.error) say = 'The last look failed. It tries again after your next change';
    else if (r.last && r.lookedAt <= r.last.at) say = `${by} added ${n(r.last.refs.length)} ${when}`;
    else if (r.lookedAt) say = `Looked ${esc(ago(new Date(r.lookedAt).toISOString()))}, ${r.added ? 'added ' + n(r.added) : 'nothing to add'}`;
    else say = 'Looks when you have changed something and paused for 2 minutes';
  }
  if (r.last && !r.looking) acts += `<button class="linkish" data-show="${esc(r.last.refs[0])}">Show</button><button class="linkish" data-op="undo" title="Take ${by}'s last ${n(r.last.refs.length)} off the board. Any you rewrote stay.">Undo</button>`;
  const html = `<label title="About 4 cents a look at API prices. Today: $${r.spent.toFixed(2)} of $${r.cap}."><input type="checkbox"${r.on ? ' checked' : ''}> ${who} adds notes</label><span class="bd-say">${say}</span>${acts}`;
  if (html === addSeen && !el.hidden && el.innerHTML) return;
  addSeen = html; el.innerHTML = html; el.hidden = false;
  const send = async (op, at) => {
    try { const x = await act('relic:add', () => api('api/relic/contribute', { board: Board.cur.id, op }), { label: 'Telling Terminus', el: at }); if (x && !x.absorbed) { addSeen = ''; drawAdd(x); if (x.kept) alert(`${n(x.kept)} stayed: you rewrote or locked ${x.kept === 1 ? 'it' : 'them'}.`); } }
    catch (e) { addSeen = ''; loadAdd(); alert(e.message); }
  };
  el.querySelector('input').onchange = (e) => send(e.target.checked ? 'on' : 'off', e.target.parentNode);
  for (const b of el.querySelectorAll('[data-op]')) b.onclick = () => send(b.dataset.op, b);
  const s = el.querySelector('[data-show]'); if (s) s.onclick = () => boardGo(s.dataset.show);
}
/** Same page, new hash, so Relic goes there without loading again. replace() keeps it out of the Back button.
    The empty hash first, so that asking for the same object twice goes there twice. */
function boardGo(ref) {
  const f = document.querySelector('#docpane .bd-frame'); if (!f || !Board.cur) return;
  const at = Board.cur.url + '?embed=1';
  f.contentWindow.location.replace(at + '#');
  setTimeout(() => f.contentWindow.location.replace(at + '#o=' + ref), 60);
}

// A link to a board, or to something on one, opens in the pane. With ⌘, Ctrl or Shift it is a plain link.
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href]'); if (!a || a.closest('#docpane') || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const to = boardRef(a.href); if (!to || view !== 'convo') return;
  e.preventDefault();
  const f = document.querySelector('#docpane .bd-frame');
  if (!Board.open || Board.cur?.id !== to.id || !f) return void openBoards(to.id, to.ref);
  if (to.ref) boardGo(to.ref);
});
setInterval(() => { if (Board.cur) { reportViewing(); loadAdd(); } }, 60000);
