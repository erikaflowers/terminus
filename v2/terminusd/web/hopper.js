// Terminus 2: the hopper. Allison's ordered queue of prompts and ideas for a project, open beside the
// chat in the document pane's place. Type an idea, drag rows into the order she wants them done, tick
// the ones to hand over, send one or several to the chat (they stay in the list), mark them done (they
// go to the archive). Agents read and change the same file with `terminus-pad hopper` (src/hopper.ts),
// and their changes show up here within a few seconds: suggestions, "Renner is on it", done.
'use strict';

const Hop = { open: false, project: null, name: null, data: null, v: '', busy: false, drag: null, editing: null, showDone: false, expanded: new Set() };

function openHopper(project, name) {
  if (!project) return;
  if (typeof Doc !== 'undefined' && Doc.path) closePane();
  if (typeof leaveBoard === 'function') leaveBoard();
  Object.assign(Hop, { open: true, project, name: name || project, data: null, v: '', editing: null });
  $('shell').classList.add('doc-open');
  const pane = $('docpane');
  pane.hidden = false; pane.classList.add('hop');
  pane.innerHTML = `<div class="dp-head"><div class="dp-title"><b>Hopper</b><span class="dp-where">${esc(Hop.name)} · top is next</span></div>
    <div class="dp-acts"><button class="icon-btn" data-copy title="Copy the file's path">⧉</button><button class="icon-btn" data-close title="Close">✕</button></div></div>
    <div class="hp-compose"><textarea rows="2" placeholder="An idea or a prompt for later…${phone() ? '' : ' (⌘↩ adds it to the bottom)'}"></textarea>
      <div class="hp-compose-acts"><span class="hp-hint">Agents see this list. Tick items and hand them over, or say “do the next 3 in the hopper”.</span><button class="btn sm ghost" data-add="top">Add to top</button><button class="btn sm" data-add="bottom">Add</button></div></div>
    <div class="hp-selbar" hidden></div>
    <div class="dp-body hp-body"><div class="hp-list"></div><div class="hp-archive"></div></div>
    <div class="dp-foot"><span class="dp-st"></span><span class="dp-meta"></span></div>`;
  pane.querySelector('[data-close]').onclick = closeHopper;
  pane.querySelector('[data-copy]').onclick = async () => { const p = Hop.data?.path; if (!p) return; try { await navigator.clipboard.writeText(p); hopSay('Path copied'); } catch { hopSay(p); } };
  const ta = pane.querySelector('.hp-compose textarea');
  const add = async (pos) => {
    const t = ta.value.trim(); if (!t) { ta.focus(); return; }
    if (await hopOp({ op: 'add', text: t, pos: pos === 'top' ? 'top' : undefined })) { ta.value = ''; hopSize(ta); hopSay('Added'); }
  };
  for (const b of pane.querySelectorAll('[data-add]')) b.onclick = () => add(b.dataset.add);
  ta.onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); add(e.shiftKey ? 'top' : 'bottom'); } };
  ta.oninput = () => hopSize(ta);
  const list = pane.querySelector('.hp-list');
  list.onclick = hopClick; list.onchange = hopCheck; list.onpointerdown = hopGrip;
  pane.querySelector('.hp-archive').onclick = hopClick;
  pane.querySelector('.hp-selbar').onclick = hopSelbar;
  loadHop();
}

function closeHopper() {
  Hop.open = false; Hop.data = null;
  $('shell').classList.remove('doc-open');
  const pane = $('docpane'); pane.hidden = true; pane.classList.remove('hop'); pane.innerHTML = '';
}

/** The inspector calls this when the chat's project changes: the open hopper follows the chat. */
function hopFollow(project, name) { if (Hop.open && project && project !== Hop.project) openHopper(project, name); }

const hopPane = () => (Hop.open ? $('docpane') : null);
const hopSay = (msg, html) => { const st = hopPane()?.querySelector('.dp-st'); if (!st) return; if (html) st.innerHTML = msg; else st.textContent = msg; clearTimeout(st._t); st._t = setTimeout(() => { st.textContent = ''; }, 8000); };
const hopSize = (ta) => { ta.style.height = 'auto'; ta.style.height = Math.min(Math.max(ta.scrollHeight, 48), 260) + 'px'; };
const hopItem = (id) => Hop.data?.items.find((x) => x.id === id);

async function loadHop(force) {
  const p = Hop.project; if (!Hop.open || !p || Hop.busy) return;
  let d;
  try { d = await api(`api/hopper?project=${encodeURIComponent(p)}${!force && Hop.v ? '&since=' + encodeURIComponent(Hop.v) : ''}`); } catch { return; }
  if (!Hop.open || Hop.project !== p || d.same) return;
  applyHop(d);
}

function applyHop(d) {
  Hop.data = d; Hop.v = d.v;
  if (Hop.drag || Hop.editing) return; // redrawn when the drag or edit ends
  renderHop();
}

async function hopOp(body) {
  const p = Hop.project; if (!p) return null;
  Hop.busy = true;
  try { const r = await api('api/hopper', { project: p, ...body }); Hop.busy = false; applyHop(r); if (typeof padHopper === 'function') padHopper(r); return r; }
  catch (e) { Hop.busy = false; hopSay(e.message); loadHop(true); return null; }
}

function renderHop() {
  const pane = hopPane(); if (!pane || !Hop.data) return;
  const items = Hop.data.items;
  const active = items.filter((x) => x.state !== 'done'), done = items.filter((x) => x.state === 'done');
  const body = pane.querySelector('.hp-body'), keep = body.scrollTop;
  const list = pane.querySelector('.hp-list');
  list.innerHTML = active.length ? active.map((x, i) => hopRow(x, i + 1)).join('')
    : '<div class="empty hp-empty">Nothing in the hopper. Type ideas and prompts above as they come to you; drag them into the order you want them done.</div>';
  const arch = pane.querySelector('.hp-archive');
  arch.innerHTML = done.length ? `<button class="hp-arch-head" data-a="archive">${Hop.showDone ? '▾' : '▸'} Done · ${done.length}</button>${Hop.showDone ? done.map((x) => hopRow(x, 0)).join('') : ''}` : '';
  body.scrollTop = keep;
  const sel = active.filter((x) => x.selected);
  const bar = pane.querySelector('.hp-selbar');
  bar.hidden = !sel.length;
  bar.innerHTML = sel.length ? `<b>${sel.length} selected</b><span class="hp-sel-acts"><button class="btn sm" data-s="hand" title="Puts a short instruction in the box: the agent reads the selected prompts from the hopper itself">Hand to agent</button><button class="btn sm ghost" data-s="send" title="Put the prompts themselves in the box, joined into one">Send to box</button><button class="btn sm ghost" data-s="done">Mark done</button><button class="linkish" data-s="clear">Clear</button></span>` : '';
  const q = active.filter((x) => x.state === 'queued').length, doing = active.filter((x) => x.state === 'doing').length, sug = active.filter((x) => x.state === 'suggested').length;
  pane.querySelector('.dp-meta').textContent = `${q} queued${doing ? ` · ${doing} in progress` : ''}${sug ? ` · ${sug} suggested` : ''}${done.length ? ` · ${done.length} done` : ''}`;
}

function hopRow(x, n) {
  const who = (s) => esc(String(s || '').replace(/^allison$/i, 'You'));
  const meta = [n ? `<span class="hp-n">${n}</span>` : '',
    x.state === 'suggested' ? `<b class="hp-badge sug">${who(x.by)} suggests</b>` : `<span>${who(x.by)}</span>`,
    `<span title="${esc(new Date(x.at).toLocaleString())}">${esc(ago(x.at))}</span>`,
    x.sends ? `<span title="Last sent ${esc(new Date(x.sent).toLocaleString())}">sent ${x.sends}×</span>` : '',
    x.state === 'doing' ? `<b class="hp-badge doing">${who(x.doingBy)} on it · ${esc(ago(x.doing))}</b>` : '',
    x.state === 'done' ? `<span class="hp-badge done">done ${esc(ago(x.done))}${x.doneBy ? ' by ' + who(x.doneBy) : ''}</span>` : '',
    x.edited ? '<span>edited</span>' : ''].filter(Boolean).join('<i>·</i>');
  const acts = x.state === 'done' ? '<button class="btn sm ghost" data-a="restore">Restore</button><button class="btn sm ghost" data-a="delete">Delete</button>'
    : x.state === 'suggested' ? '<button class="btn sm" data-a="accept">Accept</button><button class="btn sm ghost" data-a="edit">Edit</button><button class="btn sm ghost" data-a="delete">Dismiss</button>'
    : `${x.state === 'doing' ? '<button class="btn sm ghost" data-a="stop" title="Back to queued">Not started</button>' : ''}<button class="btn sm" data-a="send" title="Put it in the chat's input box (it stays here)">Send</button><button class="btn sm ghost" data-a="edit">Edit</button><button class="btn sm ghost" data-a="done" title="Done: moves it to the archive">Done</button>${n > 1 ? '<button class="btn sm ghost" data-a="top" title="Move to the top">Top</button>' : ''}<button class="btn sm ghost" data-a="delete">Delete</button>`;
  const open = Hop.expanded.has(x.id);
  return `<div class="hp-item ${x.state}${x.selected ? ' sel' : ''}" data-id="${esc(x.id)}">
    ${x.state === 'done' ? '<span class="hp-grip off"></span><span class="hp-check"></span>' : `<span class="hp-grip" title="Drag to reorder" aria-label="Drag to reorder">⋮⋮</span><label class="hp-check" title="Select"><input type="checkbox"${x.selected ? ' checked' : ''}></label>`}
    <div class="hp-main"><div class="hp-text doc-md msg-assistant${open ? ' open' : ''}" data-a="expand">${md(x.text)}</div>
      <div class="hp-foot"><div class="hp-meta">${meta}</div><div class="hp-acts">${acts}</div></div></div></div>`;
}

// ── Actions ───────────────────────────────────────────────────────────────────

function toBox(text) {
  const ta = document.getElementById('msg');
  if (!ta) { hopSay('Open a conversation to use the box.'); return false; }
  if (viewOnly()) { hopSay("This is a Codex chat, and Terminus can't type to those yet."); return false; }
  ta.value = ta.value.trim() ? ta.value.replace(/\s*$/, '\n\n') + text : text;
  if (typeof autosize === 'function') autosize();
  if (typeof saveDraftNow === 'function') saveDraftNow();
  ta.focus();
  return true;
}

/** A phone shows one thing at a time: after a prompt goes in the box, show the box. */
function boxSeen() { if (phone()) { closeHopper(); $('shell').classList.remove('show-inspector', 'pad-only'); } }

async function hopClick(e) {
  const b = e.target.closest('[data-a]'); if (!b) return;
  if (e.target.closest('a')) return; // links inside a prompt open as usual
  const a = b.dataset.a;
  if (a === 'archive') { Hop.showDone = !Hop.showDone; renderHop(); return; }
  const row = b.closest('.hp-item'); if (!row) return;
  const id = row.dataset.id, x = hopItem(id); if (!x) return;
  if (a === 'expand') { if (getSelection().toString()) return; Hop.expanded.has(id) ? Hop.expanded.delete(id) : Hop.expanded.add(id); b.classList.toggle('open'); return; }
  if (a === 'edit') return hopEdit(row, x);
  if (a === 'send') { if (toBox(x.text)) { await hopOp({ op: 'sent', ids: [id] }); hopSay('In the box. Press Send when ready; it stays in the hopper.'); boxSeen(); } return; }
  if (a === 'done') { if (await hopOp({ op: 'done', ids: [id] })) undoSay('Done, moved to the archive', { op: 'restore', ids: [id] }); return; }
  if (a === 'delete') {
    const pos = Hop.data.items.filter((y) => y.state !== 'done').indexOf(x);
    if (await hopOp({ op: 'delete', ids: [id] })) undoSay(x.state === 'suggested' ? 'Dismissed' : 'Deleted', { op: 'add', text: x.text, by: x.by, at: x.at, state: x.state === 'suggested' ? 'suggested' : 'queued', pos: pos >= 0 ? pos : undefined });
    return;
  }
  await hopOp({ op: a === 'top' ? 'move' : a, ids: [id], pos: a === 'top' ? 'top' : undefined });
}

function undoSay(msg, op) {
  hopSay(`${esc(msg)} · <button class="linkish" id="hp-undo">Undo</button>`, true);
  const b = document.getElementById('hp-undo');
  if (b) b.onclick = async () => { b.disabled = true; if (await hopOp(op)) hopSay('Put back'); };
}

async function hopCheck(e) {
  const cb = e.target.closest('.hp-check input'); if (!cb) return;
  const id = cb.closest('.hp-item').dataset.id, x = hopItem(id);
  if (x) x.selected = cb.checked; // feels instant; the server answer redraws
  cb.closest('.hp-item').classList.toggle('sel', cb.checked);
  await hopOp({ op: 'select', ids: [id], on: cb.checked });
}

async function hopSelbar(e) {
  const b = e.target.closest('[data-s]'); if (!b) return;
  const sel = Hop.data.items.filter((x) => x.state !== 'done' && x.selected);
  const ids = sel.map((x) => x.id);
  if (!ids.length) return;
  const s = b.dataset.s;
  if (s === 'clear') { await hopOp({ op: 'clear' }); return; }
  if (s === 'done') { if (await hopOp({ op: 'done', ids })) undoSay(`${ids.length} done`, { op: 'restore', ids }); return; }
  if (s === 'send') {
    const text = sel.length === 1 ? sel[0].text : sel.map((x, i) => `**${i + 1}.** ${x.text}`).join('\n\n');
    if (toBox(text)) { await hopOp({ op: 'sent', ids }); hopSay(`${ids.length} prompts in the box, joined. They stay in the hopper.`); boxSeen(); }
    return;
  }
  if (s === 'hand') {
    const n = ids.length;
    const text = `Take the ${n === 1 ? 'prompt' : `${n} prompts`} I selected in the hopper (${Hop.name}) and do ${n === 1 ? 'it' : 'them as one job, in my order'}. Run \`terminus-pad hopper selected --start\` to read ${n === 1 ? 'it' : 'them'}, and \`terminus-pad hopper done <ids>\` as each is finished.`;
    if (toBox(text)) { await hopOp({ op: 'sent', ids }); hopSay('Instruction in the box. Press Send; the agent pulls the prompts from the hopper.'); boxSeen(); }
  }
}

function hopEdit(row, x) {
  Hop.editing = x.id;
  const text = row.querySelector('.hp-text');
  text.outerHTML = `<textarea class="hp-edit">${esc(x.text)}</textarea>`;
  row.querySelector('.hp-acts').innerHTML = '<button class="btn sm" data-e="save">Save</button><button class="btn sm ghost" data-e="cancel">Cancel</button><span class="hp-hint">⌘↩ saves · Esc cancels</span>';
  const ta = row.querySelector('.hp-edit');
  hopSize(ta); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  ta.oninput = () => hopSize(ta);
  const finish = async (save) => {
    if (Hop.editing !== x.id) return;
    Hop.editing = null;
    if (save && ta.value.trim() && ta.value.trim() !== x.text) { if (await hopOp({ op: 'edit', id: x.id, text: ta.value })) hopSay('Saved'); }
    else renderHop();
  };
  ta.onkeydown = (k) => { if (k.key === 'Enter' && (k.metaKey || k.ctrlKey)) { k.preventDefault(); finish(true); } if (k.key === 'Escape') { k.stopPropagation(); finish(false); } };
  row.querySelector('[data-e=save]').onmousedown = (m) => { m.preventDefault(); finish(true); };
  row.querySelector('[data-e=cancel]').onmousedown = (m) => { m.preventDefault(); finish(false); };
  ta.onblur = () => finish(true);
}

// ── Drag to reorder (pointer events, so it works with a mouse, a trackpad and a finger) ────────

function hopGrip(e) {
  const grip = e.target.closest('.hp-grip:not(.off)'); if (!grip || e.button > 0) return;
  e.preventDefault();
  const row = grip.closest('.hp-item'), list = row.parentNode, body = list.closest('.hp-body');
  const before = [...list.children].map((r) => r.dataset.id).join(',');
  Hop.drag = { row };
  row.classList.add('dragging'); document.body.classList.add('hp-dragging');
  // Listen on the window, not the grip: moving the row in the DOM drops pointer capture.
  let lastY = e.clientY, scroller = null;
  const place = (y) => {
    const rows = [...list.querySelectorAll(':scope > .hp-item')].filter((r) => r !== row);
    const next = rows.find((r) => { const b = r.getBoundingClientRect(); return y < b.top + b.height / 2; }) ?? null;
    if (next === row.nextElementSibling) return;
    // FLIP: the rows that move slide to their new place instead of jumping.
    const first = new Map(rows.map((r) => [r, r.getBoundingClientRect().top]));
    list.insertBefore(row, next);
    for (const r of rows) { const dy = first.get(r) - r.getBoundingClientRect().top; if (dy) { r.style.transition = 'none'; r.style.transform = `translateY(${dy}px)`; requestAnimationFrame(() => { r.style.transition = 'transform .14s ease'; r.style.transform = ''; }); } }
  };
  const edge = () => {
    const b = body.getBoundingClientRect(); const d = lastY < b.top + 40 ? -10 : lastY > b.bottom - 40 ? 10 : 0;
    if (d) { body.scrollTop += d; place(lastY); }
  };
  scroller = setInterval(edge, 30);
  const move = (m) => { if (m.pointerId !== e.pointerId) return; m.preventDefault(); lastY = m.clientY; place(lastY); };
  const end = async (u) => {
    if (u.pointerId !== e.pointerId) return;
    removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
    clearInterval(scroller);
    row.classList.remove('dragging'); document.body.classList.remove('hp-dragging');
    const order = [...list.querySelectorAll(':scope > .hp-item')].map((r) => r.dataset.id);
    Hop.drag = null;
    if (order.join(',') !== before) { if (await hopOp({ op: 'order', order })) hopSay('Order saved'); }
    else renderHop();
  };
  addEventListener('pointermove', move, { passive: false }); addEventListener('pointerup', end); addEventListener('pointercancel', end);
}

// Agents change the file directly (terminus-pad hopper), so look again now and then, and at once when terminusd says so.
setInterval(() => { if (Hop.open && !document.hidden && !Hop.drag && !Hop.editing) loadHop(); }, 3000);
setInterval(() => { if (Hop.open && !Hop.drag && !Hop.editing) renderHop(); }, 60000); // "5 min ago" stays true
