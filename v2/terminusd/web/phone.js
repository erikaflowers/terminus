// Terminus 2 on a phone (760 px and narrower). Three jobs: find an agent, read and answer it, and drop
// ideas into the hopper or the notes. Everything else is one tap away: in the tray (⋯) of a chat, or in
// the list under the agents. Styles are in phone.css. Wider windows never use any of this.
'use strict';

const PHONE = matchMedia('(max-width: 760px)');
const phone = () => PHONE.matches;
PHONE.addEventListener('change', () => route());
const HOME_BTN = '<button class="icon-btn back-btn" onclick="location.hash=\'\'" aria-label="Back">‹</button>';
const PENCIL = '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>';

// ── Home: the agents ──────────────────────────────────────────────────────────
function renderAgents() {
  $('topnav').innerHTML = `<div class="who"><h1>Agents</h1></div><button class="icon-btn" id="mob-pad" aria-label="Notes and hopper">${PENCIL}</button><button class="btn" id="mob-new">＋ New</button>`;
  $('mob-pad').onclick = () => { renderInspector(); togglePad(); };
  $('mob-new').onclick = () => openLauncher();
  let root = document.querySelector('#center > .mob-home');
  if (!root) { $('center').innerHTML = '<div class="mob-home"><div class="mob-list"></div><nav class="mob-more"></nav></div>'; root = document.querySelector('#center > .mob-home'); $('center').scrollTop = 0; }
  const list = root.querySelector('.mob-list');
  if (!host) { setHTML(list, '<p class="empty">Asking the host…</p>'); return; }
  const { pinned, rest, off } = navOrder();
  // An idle agent whose last message ended in a question for her (the Factory finds those).
  const asked = new Set((fx?.decisions ?? []).filter((x) => x.kind === 'ask' || x.kind === 'prompt').map((x) => x.id));
  const live = [...pinned.filter((s) => s.state !== 'offline'), ...rest];
  const needs = live.filter((s) => s.state === 'waiting' || (s.state === 'idle' && asked.has(s.id)));
  const working = live.filter((s) => s.state === 'working'), idle = live.filter((s) => !needs.includes(s) && s.state !== 'working');
  const away = [...pinned.filter((s) => s.state === 'offline'), ...off];
  const row = (s) => `<a class="mob-row ${s.state}" href="#s=${s.id}">${avatar(s)}<span class="mob-t"><span class="mob-n"><b>${esc(s.agent)}${codexTag(s)}</b>${s.repo ? `<span class="mob-p">${esc(s.repo)}</span>` : ''}<span class="ts">${s.state === 'working' ? 'now' : esc(ago(s.lastAt || s.endedAt).replace(' ago', ''))}</span></span>
    <span class="mob-l">${esc(plain(s.state === 'working' ? s.nowDoing || s.lastText : s.lastText || s.title || ''))}</span></span></a>`;
  const part = (label, rows, cls = '') => (rows.length ? `<h2 class="${cls}">${label}</h2>${rows.map(row).join('')}` : '');
  const open = list.querySelector('details')?.open;
  setHTML(list, (part('Needs you', needs, 'hot') + part('Working', working) + part('Idle', idle) || '<p class="empty">No agents are running.</p>')
    + (away.length ? `<details${open ? ' open' : ''}><summary>Offline · ${away.length}</summary>${away.map(row).join('')}</details>` : ''));
  const n = fx ? queue().items.length : 0;
  setHTML(root.querySelector('.mob-more'), `<a href="#factory">Factory${n ? ` <span class="mob-c">${n} waiting on you</span>` : ''}</a><a href="#projects">Projects</a><a href="#map">Host map</a><button data-m="look" data-pop>Look and phone alerts</button><button data-m="term">A shell on the Mini</button><button data-m="off">Shut down agents…</button>`);
  root.querySelector('[data-m=look]').onclick = (e) => { if (popoverFor === 'skins') closePopover(); else openSkins(e.currentTarget); };
  root.querySelector('[data-m=term]').onclick = () => toggleShell();
  root.querySelector('[data-m=off]').onclick = () => openShutdown();
}
const plain = (t) => String(t).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*`#]+/g, '').replace(/\s+/g, ' ').trim();

// ── A chat's header and its tray ──────────────────────────────────────────────
function phoneTop(s) {
  const r = convo?.repo;
  $('topnav').innerHTML = `${HOME_BTN}${avatar(s)}<div class="who"><h1><span class="h-n">${esc(s.agent)}</span>${codexTag(s)}</h1><div class="sub"><span class="mob-st ${s.state}">${STATE_LABEL[s.state]}</span>${r ? ` · ${r.pinned ? LOCK_SVG + ' ' : ''}${esc(r.name)}` : ''}</div></div>
    <button class="icon-btn" id="mob-pad" aria-label="Notes and hopper">${PENCIL}</button><button class="icon-btn" id="mob-tray" aria-label="More">⋯</button>`;
  $('mob-pad').onclick = togglePad;
  $('mob-tray').onclick = () => (Tray.el ? closeTray() : openTray());
  renderSendState();
  if ($('msg')) renderAsk();
}

/** The end of the chat on a phone: what she just sent, as a bubble at once, and dots while the agent works. */
function renderTail() {
  const el = $('tail'); if (!el || !convo) return;
  if (!phone()) { setHTML(el, ''); return; }
  const s = convo.session, low = atBottom(), sending = Act.busy(convo.id + ':send');
  const waiting = (convo.meta?.queue ?? []).map((x) => x.text?.trim()); // these have their own card
  const mine = convo.pending.filter((p) => !waiting.includes(p.text.trim())), working = s?.state === 'working' && !s.restarting;
  const last = mine[mine.length - 1];
  const say = !last ? '' : sending ? 'Sending…' : Date.now() - last.at > 20000 ? "Sent, but not in the chat yet. Check the agent's terminal (⋯)." : last.queued || working ? 'Sent. Read after this step.' : 'Sent';
  const words = (t) => esc(t.replace(/@\/\S*\/\.terminus\/uploads\/\S+/g, '📎').trim());
  const changed = setHTML(el, mine.map((p) => `<div class="msg-user">${words(p.text)}</div>`).join('') + (say ? `<div class="tail-st">${say}</div>` : '')
    + (working ? `<div class="typing" role="status" aria-label="${esc(s.agent)} is working"><i></i><i></i><i></i></div>` : ''));
  if (changed && low) toBottom(false);
}

/** The box under the chat grows and shrinks (a longer message, a suggestion, a question). Stay at the last bubble if she was there. */
function keepLow(sc) {
  let low = true;
  sc.addEventListener('scroll', () => { low = atBottom(); });
  new ResizeObserver(() => { if (phone() && low) toBottom(false); }).observe(sc);
}

const Tray = { el: null };
/** The status bar lives in here while the tray is open (one element, moved), so its buttons keep working. */
function openTray() {
  if (!convo || Tray.el) return;
  const el = document.createElement('div');
  el.className = 'tray-back';
  el.innerHTML = `<div class="tray" role="dialog" aria-label="More for this chat"><div class="tray-grid"><button data-t="board">Board</button><button data-t="insp">Project and files</button><button data-t="term">${esc(convo.session?.agent ?? 'Agent')}'s terminal</button><button data-t="shell">A shell on the Mini</button></div>
    <div class="tray-status"></div><div class="tray-cmds">${(isCodex(convo.session) ? [] : NOW_CMDS).map(([c, d]) => `<button class="ask-cmd" data-run="${c}" title="${esc(d)}">${c}</button>`).join('')}</div></div>`;
  document.body.append(el);
  Tray.el = el;
  const bar = $('statusbar'); if (bar) el.querySelector('.tray-status').append(bar);
  el.onclick = (e) => {
    if (e.target === el) return closeTray();
    const b = e.target.closest('[data-t], [data-run]'); if (!b) return;
    closeTray();
    if (b.dataset.run) sendCommand(b.dataset.run);
    else if (b.dataset.t === 'board') openBoards();
    else if (b.dataset.t === 'shell') toggleShell();
    else if (b.dataset.t === 'term') statusAct('term');
    else if (b.dataset.t === 'insp') { $('shell').classList.remove('pad-only'); $('shell').classList.add('show-inspector'); }
  };
}
function closeTray() {
  if (!Tray.el) return;
  const bar = Tray.el.querySelector('#statusbar'); if (bar) document.querySelector('.composer-box')?.append(bar);
  Tray.el.remove(); Tray.el = null;
}

// ── Notes and the hopper ──────────────────────────────────────────────────────
/** The scratchpad alone, full screen. In a chat it's the chat's project; on the home screen she picks one. */
function togglePad() {
  const on = $('shell').classList.toggle('show-inspector');
  $('shell').classList.toggle('pad-only', on);
  if (on) padTab(); // sizes the notes box, now that it can be measured
}
document.getElementById('insp-x').onclick = () => $('shell').classList.remove('show-inspector', 'pad-only');

const padKey = (p) => (p.worktreeOf || p.name).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '');
async function renderCapture(el) {
  if (!el.querySelector(':scope > .cap')) el.innerHTML = '<div class="insp-sec cap"><label class="focus-h"><span class="focus-k">Project</span><select></select></label></div><div id="pad"></div>';
  await loadProjList();
  const sel = el.querySelector('.cap select'); if (!sel || view !== 'agents' || document.activeElement === sel) return;
  // One pad per repo, so its worktrees share a line. The ones agents are on come first.
  const all = new Map(); for (const p of projList ?? []) { const k = padKey(p); if (!all.has(k)) all.set(k, p.worktreeOf || p.name); }
  const key = new Map((projList ?? []).map((p) => [p.name, padKey(p)]));
  const now = [...new Set(navOrder().rest.concat(navOrder().pinned).map((s) => key.get(s.repo)).filter(Boolean))];
  let pick = localStorage.getItem('terminus.capture'); if (!all.has(pick)) pick = now[0] ?? [...all.keys()][0];
  const opt = (k) => `<option value="${esc(k)}"${k === pick ? ' selected' : ''}>${esc(all.get(k))}</option>`;
  setHTML(sel, `<optgroup label="In use now">${now.map(opt).join('')}</optgroup><optgroup label="All projects">${[...all.keys()].filter((k) => !now.includes(k)).sort().map(opt).join('')}</optgroup>`);
  const show = () => { if (sel.value) mountPad(el.querySelector('#pad'), { project: sel.value, name: all.get(sel.value) }); };
  sel.onchange = () => { localStorage.setItem('terminus.capture', sel.value); show(); };
  show();
}
