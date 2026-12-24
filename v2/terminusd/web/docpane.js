// Terminus 2: the document pane. A file from a project opens beside the chat, the way documents open
// in the Claude desktop app: Markdown rich (and editable: Preview / Edit, autosaved into the repo
// file), anything else read-only with line numbers. It follows the file live: an agent's edit shows up
// within a few seconds, and if she was mid-edit she picks which version wins. The chat's agent is told
// what she has open (server.ts viewingNote → the prompt hook), so "this doc" means something.
'use strict';

const Doc = { dir: null, path: null, data: null, mode: 'view', dirty: false, text: '', base: '', timer: null, conflict: null, line: 0, sid: null, saved: null, busy: false };

function openPane(dir, path, line) {
  if (Doc.dirty) saveDoc(true);
  if (typeof leaveBoard === 'function') leaveBoard();
  if (typeof Hop !== 'undefined' && Hop.open) { Hop.open = false; $('docpane').classList.remove('hop'); }
  Object.assign(Doc, { dir, path, data: null, mode: 'view', dirty: false, text: '', base: '', conflict: null, line: Number(line) || 0, saved: null });
  $('shell').classList.add('doc-open');
  const pane = $('docpane');
  pane.hidden = false;
  pane.innerHTML = `<div class="dp-head"><div class="dp-title"><b>${esc(path.split('/').pop())}</b><span class="dp-where">${esc((dir.match(/claude projects\/([^/]+)/)?.[1] ?? '') + ' / ' + path)}</span></div>
    <div class="dp-acts"><span class="dp-modes" hidden><button data-m="view">Preview</button><button data-m="edit">Edit</button></span>
    <button class="icon-btn" data-copy title="Copy the file's path">⧉</button><button class="icon-btn" data-close title="Close">✕</button></div></div>
    <div class="dp-conflict" hidden>The file changed while you were editing (an agent, most likely). <button class="linkish" data-c="theirs">Use theirs</button> · <button class="linkish" data-c="mine">Keep mine</button></div>
    <div class="dp-body"><div class="empty" style="padding:20px">Opening…</div></div>
    <div class="dp-foot"><span class="dp-st"></span><span class="dp-meta"></span></div>`;
  pane.querySelector('[data-close]').onclick = closePane;
  pane.querySelector('[data-copy]').onclick = async () => { const p = `${Doc.dir}/${Doc.path}`; try { await navigator.clipboard.writeText(p); docSay('Path copied'); } catch { docSay(p); } };
  for (const b of pane.querySelectorAll('[data-m]')) b.onclick = () => setDocMode(b.dataset.m);
  pane.querySelector('[data-c=theirs]').onclick = () => { const d = Doc.conflict; if (!d) return; Doc.conflict = null; Doc.dirty = false; applyDoc(d, true); docConflict(); docSay('Loaded the file as it is now'); };
  pane.querySelector('[data-c=mine]').onclick = () => { const d = Doc.conflict; if (!d) return; Doc.conflict = null; Doc.base = d.v; docConflict(); saveDoc(); };
  loadDoc();
  reportViewing();
}

function closePane() {
  if (Doc.dirty) saveDoc(true);
  Doc.path = null; Doc.data = null;
  $('shell').classList.remove('doc-open');
  const pane = $('docpane'); pane.hidden = true; pane.innerHTML = '';
  reportViewing();
}

const docSay = (msg) => { const st = $('docpane')?.querySelector('.dp-st'); if (!st) return; st.textContent = msg; clearTimeout(st._t); st._t = setTimeout(() => { st.textContent = ''; }, 6000); };
function docConflict() { const c = $('docpane')?.querySelector('.dp-conflict'); if (c) c.hidden = !Doc.conflict; }

async function loadDoc(poll) {
  const { dir, path } = Doc; if (!path || Doc.busy) return;
  let d;
  try { d = await api(`api/file?dir=${encodeURIComponent(dir)}&path=${encodeURIComponent(path)}${poll && Doc.base ? '&since=' + encodeURIComponent(Doc.base) : ''}`); }
  catch (e) { if (!poll && Doc.path === path) $('docpane').querySelector('.dp-body').innerHTML = `<div class="empty" style="padding:20px">Can't open ${esc(path)}: ${esc(e.message)}</div>`; return; }
  if (Doc.path !== path || d.same) return;
  if (poll && Doc.dirty) { Doc.conflict = d; docConflict(); return; }
  applyDoc(d, !poll);
  if (poll) docSay('Updated: the file changed on disk');
}

function applyDoc(d, first) {
  Doc.data = d; Doc.base = d.v;
  if (!Doc.dirty) Doc.text = d.text;
  const pane = $('docpane');
  const modes = pane.querySelector('.dp-modes');
  modes.hidden = !d.editable;
  if (!d.editable && Doc.mode === 'edit') Doc.mode = 'view';
  pane.querySelector('.dp-meta').textContent = `${d.lang} · ${d.size > 1024 ? Math.round(d.size / 1024) + ' KB' : d.size + ' B'}${d.why ? ' · ' + d.why : ''}`;
  renderDoc(first);
}

function renderDoc(first) {
  const pane = $('docpane'); if (!pane || !Doc.data) return;
  for (const b of pane.querySelectorAll('[data-m]')) b.classList.toggle('on', b.dataset.m === Doc.mode);
  const body = pane.querySelector('.dp-body');
  const keep = first ? 0 : body.scrollTop;
  if (Doc.mode === 'edit') {
    let ta = body.querySelector('textarea.dp-edit');
    if (!ta) {
      body.innerHTML = '<textarea class="dp-edit" spellcheck="true"></textarea>';
      ta = body.querySelector('textarea');
      ta.oninput = () => { Doc.dirty = true; Doc.text = ta.value; docSay('Editing…'); clearTimeout(Doc.timer); Doc.timer = setTimeout(saveDoc, 1000); };
      ta.onkeydown = (e) => { if (e.key === 's' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); clearTimeout(Doc.timer); saveDoc(); } };
      ta.onblur = () => { if (Doc.dirty) { clearTimeout(Doc.timer); saveDoc(); } };
    }
    if (ta.value !== Doc.text) ta.value = Doc.text;
    return;
  }
  if (Doc.data.kind === 'md') body.innerHTML = `<article class="doc-md msg-assistant">${md(Doc.text)}</article>`;
  else {
    const lines = Doc.text.split('\n');
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    body.innerHTML = `<pre class="dp-code"><code>${lines.map((l, i) => `<span class="ln${i + 1 === Doc.line ? ' hit' : ''}" data-n="${i + 1}">${esc(l) || ' '}</span>`).join('')}</code></pre>`;
  }
  if (first && Doc.line) body.querySelector('.ln.hit')?.scrollIntoView({ block: 'center' });
  else body.scrollTop = keep;
}

function setDocMode(m) {
  if (m === Doc.mode) return;
  if (Doc.mode === 'edit' && Doc.dirty) { clearTimeout(Doc.timer); saveDoc(); }
  Doc.mode = m; renderDoc(); reportViewing();
  if (m === 'edit') $('docpane').querySelector('textarea.dp-edit')?.focus();
}

async function saveDoc(quiet) {
  const { dir, path } = Doc; if (!path || !Doc.dirty || Doc.conflict) return;
  const text = Doc.text;
  if (!quiet) docSay('Saving…');
  Doc.busy = true;
  try {
    const r = await api('api/file', { dir, path, text, base: Doc.base });
    if (Doc.path !== path) return;
    Doc.base = r.v; Doc.data = { ...Doc.data, ...r, text: Doc.data.text };
    if (Doc.text === text) { Doc.dirty = false; Doc.saved = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); docSay('Saved to the file'); reportViewing(); }
  } catch (e) {
    if (e.status === 409) { try { Doc.conflict = await api(`api/file?dir=${encodeURIComponent(dir)}&path=${encodeURIComponent(path)}`); docConflict(); } catch { /* next poll */ } }
    else docSay("Couldn't save: " + e.message);
  } finally { Doc.busy = false; }
}

// Tell the chat's agent what she has open. Moves with her when she switches chats.
async function reportViewing() {
  const sid = typeof current !== 'undefined' && view === 'convo' ? current : null;
  if (Doc.sid && Doc.sid !== sid) api(`api/session/${Doc.sid}/viewing`, {}).catch(() => {});
  Doc.sid = sid;
  if (!sid) return;
  api(`api/session/${sid}/viewing`, Doc.path ? { dir: Doc.dir, path: Doc.path, editing: Doc.mode === 'edit', saved: Doc.saved } : typeof Board !== 'undefined' && Board.cur ? { board: Board.cur.id, selected: Board.sel } : {}).catch(() => {});
}

setInterval(() => { if (Doc.path && !document.hidden) loadDoc(true); }, 3000);
setInterval(() => { if (Doc.path) reportViewing(); }, 60000);
window.addEventListener('hashchange', () => setTimeout(reportViewing, 50));
window.addEventListener('beforeunload', () => { if (Doc.dirty) saveDoc(true); });
