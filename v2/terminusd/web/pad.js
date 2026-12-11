// Terminus 2: the scratchpad at the top of the inspector. Notes and a prompt hopper per project
// (the repo, not the agent), stored on the Mini by terminusd (src/pad.ts) as plain markdown that
// agents can read and edit when Allison asks. Notes autosave; if an agent changed them meanwhile,
// she picks which version wins. Prompts go to the input box with "To box"; nothing is sent by itself.
'use strict';

const Pad = { project: null, data: null, tab: localStorage.getItem('terminus.padTab') || 'notes', dirty: false, base: '', timer: null, conflict: null, editing: null, undo: null, busy: false };

/** Called from renderInspector with the session's repo (or null). Builds the pad once per project. */
function mountPad(box, repo) {
  if (!box) return;
  const p = repo?.project || null;
  if (box.dataset.project === (p || '-') && box.firstChild) return;
  box.dataset.project = p || '-';
  if (Pad.dirty && Pad.project && Pad.project !== p) saveNotes(true);
  if (Pad.dirty && Pad.project === p) { clearTimeout(Pad.timer); saveNotes(true); }
  Object.assign(Pad, { project: p, data: null, dirty: false, base: '', conflict: null, editing: null, undo: null });
  if (!p) { box.innerHTML = `<div class="insp-sec pad"><h3>Scratchpad</h3><div class="empty">No repo for this session yet. Notes and prompts belong to a project, so they show up once the agent works in one.</div></div>`; return; }
  const name = repo.worktreeOf || repo.name;
  box.innerHTML = `<div class="insp-sec pad">
    <h3><span>Scratchpad · ${esc(name)}</span><span class="pad-tabs" role="tablist"><button data-tab="notes">Notes</button><button data-tab="prompts">Prompts <i class="pad-n"></i></button></span></h3>
    <div class="pad-pane" data-pane="notes"><textarea class="pad-notes" spellcheck="true" placeholder="Notes for ${esc(name)}: ideas, prompts to try, things to check. Every agent on this repo can read them when you ask."></textarea>
      <div class="pad-conflict" hidden>An agent changed these notes while you were typing. <button class="linkish" data-c="theirs">Use theirs</button> · <button class="linkish" data-c="mine">Keep mine</button></div></div>
    <div class="pad-pane" data-pane="prompts"><div class="pad-list"></div>
      <div class="pad-add"><textarea rows="2" placeholder="Stack a prompt for later (⌘↩ adds)"></textarea><button class="btn sm" data-add>Add</button></div></div>
    <div class="pad-foot"><span class="pad-st"></span><button class="linkish pad-path" title="Copy the file's path, to point an agent at it">path</button></div></div>`;
  const ta = box.querySelector('.pad-notes');
  ta.oninput = () => { Pad.dirty = true; Pad.text = ta.value; padSay('Editing…'); clearTimeout(Pad.timer); Pad.timer = setTimeout(saveNotes, 700); padSize(ta); };
  ta.onblur = () => { if (Pad.dirty) { clearTimeout(Pad.timer); saveNotes(); } };
  for (const b of box.querySelectorAll('[data-tab]')) b.onclick = () => { Pad.tab = b.dataset.tab; localStorage.setItem('terminus.padTab', Pad.tab); padTab(); };
  box.querySelector('[data-c=theirs]').onclick = () => { const d = Pad.conflict; if (!d) return; Pad.conflict = null; Pad.dirty = false; Pad.base = d.notesV; ta.value = d.notes; padSize(ta); padConflict(); padSay('Loaded their version'); };
  box.querySelector('[data-c=mine]').onclick = () => { const d = Pad.conflict; if (!d) return; Pad.conflict = null; Pad.base = d.notesV; padConflict(); saveNotes(); };
  const add = box.querySelector('.pad-add textarea');
  const doAdd = async () => { const t = add.value.trim(); if (!t) { add.focus(); return; } if (await promptOp({ op: 'add', text: t })) { add.value = ''; padSay('Added'); } };
  box.querySelector('[data-add]').onclick = doAdd;
  add.onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); doAdd(); } };
  box.querySelector('.pad-path').onclick = async () => {
    const path = Pad.tab === 'prompts' ? Pad.data?.paths.prompts : Pad.data?.paths.notes;
    try { await navigator.clipboard.writeText(path); padSay('Path copied'); } catch { padSay(path); }
  };
  box.querySelector('.pad-list').onclick = padListClick;
  padTab();
  loadPad();
}

const padBox = () => document.getElementById('pad');
function padSay(msg, html) { const st = padBox()?.querySelector('.pad-st'); if (!st) return; if (html) st.innerHTML = msg; else st.textContent = msg; clearTimeout(st._t); st._t = setTimeout(() => { st.textContent = ''; }, 8000); }
function padSize(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(Math.max(ta.scrollHeight, 90), 420) + 'px'; }
function padTab() {
  const box = padBox(); if (!box) return;
  for (const b of box.querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === Pad.tab);
  for (const p of box.querySelectorAll('[data-pane]')) p.hidden = p.dataset.pane !== Pad.tab;
  if (Pad.tab === 'notes') padSize(box.querySelector('.pad-notes'));
}
function padConflict() { const c = padBox()?.querySelector('.pad-conflict'); if (c) c.hidden = !Pad.conflict; }

async function loadPad() {
  const p = Pad.project; if (!p || Pad.busy) return;
  try { const d = await api(`api/pad?project=${encodeURIComponent(p)}`); if (Pad.project === p) applyPad(d); } catch { /* next poll */ }
}
function applyPad(d) {
  const box = padBox(); if (!box || d.project !== Pad.project) return;
  Pad.data = d;
  const ta = box.querySelector('.pad-notes');
  if (d.notesV !== Pad.base) {
    if (!Pad.dirty) { if (ta.value !== d.notes) { ta.value = d.notes; padSize(ta); } Pad.base = d.notesV; }
    else if (Pad.base) { Pad.conflict = d; padConflict(); }
    else Pad.base = d.notesV;
  }
  box.querySelector('.pad-n').textContent = d.prompts.length || '';
  if (!Pad.editing) renderPrompts();
}
function renderPrompts() {
  const list = padBox()?.querySelector('.pad-list'); if (!list || !Pad.data) return;
  const ps = Pad.data.prompts;
  setHTML(list, ps.length ? ps.map((x, i) => `<div class="pp" data-id="${esc(x.id)}"><div class="pp-text">${esc(x.text)}</div>
    <div class="pp-acts"><button class="btn sm" data-a="take" title="Put it in the input box (you still press Send)">To box</button>${i ? '<button class="btn sm ghost" data-a="up" title="Move up">Up</button>' : ''}<button class="btn sm ghost" data-a="edit">Edit</button><button class="btn sm ghost" data-a="delete" title="Delete">Delete</button></div></div>`).join('')
    : '<div class="empty">Nothing stacked. Prompts you add here wait until you move one to the box.</div>');
}

async function saveNotes(quiet) {
  const p = Pad.project; if (!p || !Pad.dirty || Pad.conflict) return;
  const text = Pad.text ?? '';
  if (!quiet) padSay('Saving…');
  try {
    const r = await api('api/pad', { project: p, notes: text, base: Pad.base });
    if (Pad.project !== p) return;
    Pad.base = r.notesV;
    if (Pad.text === text) { Pad.dirty = false; padSay('Saved'); }
  } catch (e) {
    if (e.status === 409) { const d = await api(`api/pad?project=${encodeURIComponent(p)}`).catch(() => null); if (d) { Pad.conflict = d; padConflict(); } }
    else padSay("Couldn't save: " + e.message);
  }
}

async function promptOp(body) {
  const p = Pad.project; if (!p) return null;
  Pad.busy = true;
  try { const r = await api('api/pad/prompts', { project: p, ...body }); Pad.editing = null; applyPad(r); return r; }
  catch (e) { padSay(e.message); Pad.editing = null; loadPad(); return null; }
  finally { Pad.busy = false; }
}

async function padListClick(e) {
  const b = e.target.closest('[data-a]'); if (!b) return;
  const row = b.closest('.pp'), id = row.dataset.id, a = b.dataset.a;
  const at = Pad.data.prompts.findIndex((x) => x.id === id);
  if (a === 'edit') {
    Pad.editing = id;
    const t = Pad.data.prompts[at]?.text ?? '';
    row.innerHTML = `<textarea class="pp-edit" rows="3">${esc(t)}</textarea><div class="pp-acts"><button class="btn sm" data-a="save">Save</button><button class="btn sm ghost" data-a="cancel">Cancel</button></div>`;
    const ed = row.querySelector('textarea'); padSize(ed); ed.focus();
    ed.onkeydown = (k) => { if (k.key === 'Enter' && (k.metaKey || k.ctrlKey)) { k.preventDefault(); row.querySelector('[data-a=save]').click(); } if (k.key === 'Escape') { k.stopPropagation(); row.querySelector('[data-a=cancel]').click(); } };
    return;
  }
  if (a === 'cancel') { Pad.editing = null; renderPrompts(); return; }
  if (a === 'save') { await promptOp({ op: 'edit', id, text: row.querySelector('textarea').value }); return; }
  if (a === 'take') {
    const ta = document.getElementById('msg');
    if (!ta) { padSay('Open a conversation to use the box.'); return; }
    const r = await promptOp({ op: 'take', id });
    if (!r?.taken) return;
    const text = r.taken;
    ta.value = ta.value.trim() ? ta.value.replace(/\s*$/, '\n\n') + text : text;
    if (typeof autosize === 'function') autosize();
    if (typeof saveDraftNow === 'function') saveDraftNow();
    ta.focus();
    Pad.undo = { text, at };
    padSay('Moved to the box · <button class="linkish" id="pad-undo">Undo</button>', true);
    document.getElementById('pad-undo').onclick = async () => {
      const u = Pad.undo; Pad.undo = null; if (!u) return;
      if (ta.value.endsWith(u.text)) { ta.value = ta.value.slice(0, -u.text.length).replace(/\s*$/, ''); if (typeof autosize === 'function') autosize(); if (typeof saveDraftNow === 'function') saveDraftNow(); }
      if (await promptOp({ op: 'add', text: u.text, at: u.at })) padSay('Put back');
    };
    return;
  }
  if (a === 'delete') {
    const t = Pad.data.prompts[at]?.text;
    if (await promptOp({ op: 'delete', id })) {
      padSay('Deleted · <button class="linkish" id="pad-undo">Undo</button>', true);
      document.getElementById('pad-undo').onclick = () => promptOp({ op: 'add', text: t, at }).then((r) => r && padSay('Put back'));
    }
    return;
  }
  if (a === 'up') await promptOp({ op: 'up', id });
}

// Agents edit the files directly, so look again now and then (and at once when terminusd says so).
setInterval(() => { if (Pad.project && !document.hidden && !Pad.editing) loadPad(); }, 5000);
window.addEventListener('beforeunload', () => { if (Pad.dirty) saveNotes(true); });
