// Terminus 2: the scratchpad at the top of the inspector. Notes and the hopper per project (the repo,
// not the agent), stored on the Mini by terminusd (src/pad.ts, src/hopper.ts) as plain markdown that
// agents can read and edit when Allison asks. Notes autosave; if an agent changed them meanwhile,
// she picks which version wins. The Hopper tab is a glimpse and a quick add; the full queue opens
// beside the chat (hopper.js).
'use strict';

const Pad = { project: null, data: null, tab: localStorage.getItem('terminus.padTab') || 'notes', dirty: false, base: '', timer: null, conflict: null, hop: null, busy: false };

/** Called from renderInspector with the session's repo (or null). Builds the pad once per project. */
function mountPad(box, repo) {
  if (!box) return;
  const p = repo?.project || null;
  if (box.dataset.project === (p || '-') && box.firstChild) return;
  box.dataset.project = p || '-';
  if (Pad.dirty && Pad.project && Pad.project !== p) saveNotes(true);
  if (Pad.dirty && Pad.project === p) { clearTimeout(Pad.timer); saveNotes(true); }
  Object.assign(Pad, { project: p, data: null, dirty: false, base: '', conflict: null, hop: null });
  if (!p) { box.innerHTML = `<div class="insp-sec pad"><h3>Scratchpad</h3><div class="empty">No repo for this session yet. Notes and prompts belong to a project, so they show up once the agent works in one.</div></div>`; return; }
  const name = repo.worktreeOf || repo.name;
  box.innerHTML = `<div class="insp-sec pad">
    <h3><span>Scratchpad · ${esc(name)}</span><span class="pad-tabs" role="tablist"><button data-tab="notes">Notes</button><button data-tab="prompts">Hopper <i class="pad-n"></i></button></span></h3>
    <div class="pad-pane" data-pane="notes"><textarea class="pad-notes" spellcheck="true" placeholder="Notes for ${esc(name)}: ideas, prompts to try, things to check. Every agent on this repo can read them when you ask."></textarea>
      <div class="pad-conflict" hidden>An agent changed these notes while you were typing. <button class="linkish" data-c="theirs">Use theirs</button> · <button class="linkish" data-c="mine">Keep mine</button></div></div>
    <div class="pad-pane" data-pane="prompts"><div class="pad-hop"></div>
      <div class="pad-add"><textarea rows="2" placeholder="Drop an idea or prompt in the hopper${phone() ? '' : ' (⌘↩ adds)'}"></textarea><span class="pad-add-acts"><button class="btn sm ghost" data-open>Open hopper</button><button class="btn sm" data-add>Add</button></span></div></div>
    <div class="pad-foot"><span class="pad-st"></span><button class="linkish pad-path" title="Copy the file's path, to point an agent at it">path</button></div></div>`;
  const ta = box.querySelector('.pad-notes');
  ta.oninput = () => { Pad.dirty = true; Pad.text = ta.value; padSay('Editing…'); clearTimeout(Pad.timer); Pad.timer = setTimeout(saveNotes, 700); padSize(ta); };
  ta.onblur = () => { if (Pad.dirty) { clearTimeout(Pad.timer); saveNotes(); } };
  for (const b of box.querySelectorAll('[data-tab]')) b.onclick = () => { Pad.tab = b.dataset.tab; localStorage.setItem('terminus.padTab', Pad.tab); padTab(); };
  box.querySelector('[data-c=theirs]').onclick = () => { const d = Pad.conflict; if (!d) return; Pad.conflict = null; Pad.dirty = false; Pad.base = d.notesV; ta.value = d.notes; padSize(ta); padConflict(); padSay('Loaded their version'); };
  box.querySelector('[data-c=mine]').onclick = () => { const d = Pad.conflict; if (!d) return; Pad.conflict = null; Pad.base = d.notesV; padConflict(); saveNotes(); };
  const add = box.querySelector('.pad-add textarea');
  const doAdd = async () => {
    const t = add.value.trim(); if (!t) { add.focus(); return; }
    try { const r = await api('api/hopper', { project: Pad.project, op: 'add', text: t }); add.value = ''; padHopper(r); padSay('Added to the hopper'); if (Hop.open && Hop.project === r.project) applyHop(r); }
    catch (e) { padSay(e.message); }
  };
  box.querySelector('[data-open]').onclick = () => (Hop.open && Hop.project === Pad.project ? closeHopper() : openHopper(Pad.project, name));
  box.querySelector('.pad-hop').onclick = (e) => { if (e.target.closest('[data-open]') || e.target.closest('.ph-row')) openHopper(Pad.project, name); };
  box.querySelector('[data-add]').onclick = doAdd;
  add.onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); doAdd(); } };
  box.querySelector('.pad-path').onclick = async () => {
    const path = Pad.tab === 'prompts' ? Pad.hop?.path : Pad.data?.paths.notes;
    try { await navigator.clipboard.writeText(path); padSay('Path copied'); } catch { padSay(path); }
  };
  padTab();
  loadPad();
  hopFollow(p, name);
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
  loadPadHopper();
}
async function loadPadHopper() {
  const p = Pad.project; if (!p) return;
  try { const d = await api(`api/hopper?project=${encodeURIComponent(p)}`); if (Pad.project === p) padHopper(d); } catch { /* next poll */ }
}
/** The inspector's glimpse of the hopper: counts and the next few, each opening the full view. */
function padHopper(d) {
  const box = padBox(); if (!box || d.project !== Pad.project) return;
  Pad.hop = d;
  const act = d.items.filter((x) => x.state !== 'done');
  box.querySelector('.pad-n').textContent = act.length || '';
  const sel = act.filter((x) => x.selected).length;
  const first = (t) => esc(t.replace(/\s+/g, ' ').slice(0, 110));
  setHTML(box.querySelector('.pad-hop'), act.length ? `<div class="ph-sum">${act.length} in the queue${sel ? ` · ${sel} selected` : ''}</div>` + act.slice(0, 4).map((x, i) => `<div class="ph-row ${x.state}${x.selected ? ' sel' : ''}"><span>${i + 1}</span>${first(x.text)}</div>`).join('') + (act.length > 4 ? `<div class="ph-more">and ${act.length - 4} more</div>` : '')
    : '<div class="empty">The hopper is empty. Add ideas and prompts as they come; open it beside the chat to order them, tick some and hand them to the agent.</div>');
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

// Agents edit the files directly, so look again now and then (and at once when terminusd says so).
setInterval(() => { if (Pad.project && !document.hidden) loadPad(); }, 5000);
window.addEventListener('beforeunload', () => { if (Pad.dirty) saveNotes(true); });
