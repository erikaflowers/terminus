// Terminus 2: the composer, rebuilt to stand in for Claude Code's own input.
// - Drafts are kept in this device's storage, so a dropped connection or a reload never loses text.
// - The status bar is Claude Code's (model, effort, context, limits, permission mode, spinner).
// - "/" offers every command, "@" offers files, "!" is shell mode, Shift+Tab cycles the mode.
// - The Terminal drawer shows the pane itself and takes keys, for anything with no native control
//   here (pickers like /model, /config, /resume, rewind ...). It opens by itself when a menu appears.
// Loaded before app.js; uses app.js globals ($, esc, api, convo, current, key, flash) at call time.
'use strict';

// ── Drafts ─────────────────────────────────────────────────────────────────────
const DRAFT = 'terminus.draft.';
const Drafts = {
  get(id) { try { return localStorage.getItem(DRAFT + id) || ''; } catch { return ''; } },
  set(id, text) {
    try {
      if (text && text.trim()) localStorage.setItem(DRAFT + id, text);
      else localStorage.removeItem(DRAFT + id);
    } catch { /* storage full or blocked: nothing else to do */ }
  },
  // Keep storage tidy: drop drafts for sessions that are gone and empty for a week.
  sweep(liveIds) {
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k?.startsWith(DRAFT) && !liveIds.has(k.slice(DRAFT.length)) && !localStorage.getItem(k + '.keep')) {
          const at = Number(localStorage.getItem(k + '.at') || 0);
          if (at && Date.now() - at > 7 * 86400e3) { localStorage.removeItem(k); localStorage.removeItem(k + '.at'); }
        }
      }
    } catch {}
  },
};
let draftTimer = null;
function saveDraftSoon() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraftNow, 200);
}
function saveDraftNow() {
  const ta = $('msg');
  if (!ta || !convo) return;
  Drafts.set(convo.id, ta.value);
  try { localStorage.setItem(DRAFT + convo.id + '.at', String(Date.now())); } catch {}
}
window.addEventListener('beforeunload', saveDraftNow);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveDraftNow(); });

// ── Connection banner ─────────────────────────────────────────────────────────
let offline = false;
function setOnline(ok) {
  if (offline === !ok) return;
  offline = !ok;
  document.documentElement.classList.toggle('offline', offline);
  const b = $('conn');
  if (b) b.hidden = !offline;
  if (typeof renderSync === 'function') renderSync();
}
window.terminusConnection = setOnline; // the desktop app calls this when its own check fails or recovers
window.addEventListener('offline', () => setOnline(false));
window.addEventListener('online', () => setOnline(true));

// ── Status bar ────────────────────────────────────────────────────────────────
const MODE = {
  bypass: { label: 'Bypass', cls: 'm-bypass', tip: 'Bypass permissions: tools run without asking' },
  auto: { label: 'Auto', cls: 'm-auto', tip: 'Auto mode: Claude decides when to ask' },
  manual: { label: 'Manual', cls: 'm-manual', tip: 'Manual: asks before tools' },
  acceptEdits: { label: 'Accept edits', cls: 'm-edits', tip: 'Edits go through without asking' },
  plan: { label: 'Plan', cls: 'm-plan', tip: 'Plan mode: reads and plans, no edits' },
  default: { label: 'Default', cls: 'm-manual', tip: 'Default permissions' },
};
const pctCls = (p) => (p >= 90 ? 'hot' : p >= 70 ? 'warm' : p >= 50 ? 'mid' : 'ok');
function countdown(epochSec) {
  if (!epochSec) return '';
  const m = Math.round((epochSec * 1000 - Date.now()) / 60000);
  if (m <= 0) return 'now';
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${mm}m` : `${mm}m`;
}
const dur = (ms) => { const m = Math.floor((ms || 0) / 60000); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };
const eta = (min) => (min == null ? '' : min >= 60 ? `~${Math.floor(min / 60)}h ${min % 60}m` : min > 0 ? `~${min}m` : 'soon');
function meter(p) { const n = Math.max(0, Math.min(10, Math.round(p / 10))); return `<span class="meter ${pctCls(p)}"><i style="width:${n * 10}%"></i></span>`; }

// Mode: the chip shows what Claude Code reports. A click opens a menu; Shift+Tab steps the *target*,
// so quick presses add up to "n steps on" instead of n blind keystrokes. driveMode() asks the host to
// walk there (it reads the mode after each press) and repeats if the target moved meanwhile.
const CYCLE = ['bypass', 'auto', 'manual', 'acceptEdits', 'plan'];
function modeCycle() {
  // The host learns the real cycle when it walks all the way round (asked for a mode that isn't
  // offered); until then assume Claude Code's usual order.
  if (convo?.modesFull?.length >= 2) return convo.modesFull;
  const cur = convo?.chrome?.mode?.id;
  const base = cur === 'default' ? ['default', 'acceptEdits', 'plan'] : CYCLE.slice();
  if (cur && !base.includes(cur)) base.push(cur);
  return base;
}
const modeIntent = { target: null, sid: null, running: false };
function currentMode() { return convo?.chrome?.mode?.id || null; }
function requestMode(target, el) {
  if (!convo || !target) return;
  if (modeIntent.sid !== convo.id) { modeIntent.target = null; modeIntent.sid = convo.id; }
  modeIntent.target = target === currentMode() && !modeIntent.running ? null : target;
  renderStatus();
  // A short wait first, so a burst of presses becomes one trip to the host.
  clearTimeout(modeIntent.timer);
  if (modeIntent.target && !modeIntent.running) modeIntent.timer = setTimeout(() => { if (!modeIntent.running) driveMode(el); }, 220);
}
function stepMode(el) {
  const cyc = modeCycle();
  const from = (modeIntent.sid === convo?.id && modeIntent.target) || currentMode();
  const i = cyc.indexOf(from);
  requestMode(cyc[(i + 1) % cyc.length], el);
}
async function driveMode(el) {
  const c = convo;
  modeIntent.running = true;
  try {
    await act(`${c.id}:mode`, async () => {
      let guard = 0;
      while (convo === c && modeIntent.target && modeIntent.target !== currentMode() && guard++ < 4) {
        const want = modeIntent.target;
        const r = await api(`api/session/${c.id}/mode`, { mode: want });
        if (r.chrome) c.chrome = r.chrome;
        if (!r.ok && r.seen?.length > 1) c.modesFull = r.seen;
        if (!r.ok) { flash(`${MODE[want]?.label || want} isn't available in this session.`); modeIntent.target = null; break; }
        if (modeIntent.target === want) modeIntent.target = null;
        renderStatus();
      }
    }, { label: 'Changing mode', el });
  } catch (e) { flash(`Mode not changed: ${e.message}`); modeIntent.target = null; }
  finally { modeIntent.running = false; renderStatus(); }
}
function openModeMenu(anchor) {
  const cur = currentMode(), tgt = modeIntent.target;
  const html = `<div class="pop-head">Permission mode <span class="dim">Shift+Tab steps through these</span></div>` +
    modeCycle().map((id) => { const m = MODE[id] || { label: id, tip: '' };
      return `<button class="pop-item ${id === cur ? 'cur' : ''} ${id === tgt ? 'is-traversing' : ''}" data-mode="${id}"><span class="sb-chip mode ${m.cls || ''}"><span class="md-i" aria-hidden="true">${id === 'plan' ? '⏸' : '⏵⏵'}</span> ${esc(m.label)}</span><span class="pop-desc">${esc(m.tip)}</span>${id === cur ? '<span class="tick">✓</span>' : ''}</button>`; }).join('');
  openPopover(anchor, html, (pop) => {
    for (const b of pop.querySelectorAll('[data-mode]')) b.onclick = () => { closePopover(); requestMode(b.dataset.mode, anchor); };
  }, 'mode');
}

// Model and effort: one menu. Both change *this session only* (the host uses Claude Code's "s"),
// never your default. Pessimistic: the chip changes when the status line reports the new value.
async function openModelMenu(anchor) {
  if (!convo) return;
  const c = convo;
  const st = c.status || {};
  const cx = isCodex(c.session), working = !cx && c.session?.state !== 'idle'; // a Codex pick waits for her next message anyway
  const cur0 = { model: st.next?.model ?? st.model, effort: st.next?.effort ?? st.effort };
  const draw = (models, efforts) => `<div class="pop-head">Model <span class="dim">${cx ? 'from your next message here' : 'this session only'}</span></div>` +
    (working ? `<div class="pop-note">${esc(c.session?.agent || 'The agent')} is ${c.session?.state === 'waiting' ? 'waiting on a question' : 'working'}. Model and effort change once it's idle.</div>` : '') +
    (models ? models.map((m) => { const cur = sameModel(m, cur0.model);
      if (/not supported in this version/i.test(m.desc || '')) return `<button class="pop-item" data-needs-update="1" data-pop="1"><b>${esc(m.name)}</b><span class="pop-desc">Needs a newer Claude Code: update and restart…</span></button>`;
      return `<button class="pop-item ${cur ? 'cur' : ''}" data-model="${esc(m.name)}" ${working ? 'disabled' : ''}><b>${esc(m.name)}</b><span class="pop-desc">${esc(m.desc || '')}</span>${cur ? '<span class="tick">✓</span>' : ''}</button>`; }).join('') : '<div class="pop-note"><span class="spinner"></span> Loading…</div>') +
    `<div class="pop-head">Effort</div><div class="pop-seg">${(efforts || ['low', 'medium', 'high', 'xhigh', 'max']).map((e) => `<button data-effort="${e}" class="${e === cur0.effort ? 'cur' : ''}" ${working ? 'disabled' : ''}>${e}</button>`).join('')}</div>` +
    (cx ? '' : `<div class="pop-foot"><button class="btn sm ghost" data-cmd="/fast">${st.fast ? 'Fast mode off' : 'Fast mode on'}</button><button class="btn sm ghost" data-cmd="/model">Full menu…</button></div>`);
  const bind = (pop) => {
    for (const b of pop.querySelectorAll('[data-model]')) b.onclick = () => chooseModel(b.dataset.model, b, pop);
    for (const b of pop.querySelectorAll('[data-needs-update]')) b.onclick = () => openRestartMenu(anchor);
    for (const b of pop.querySelectorAll('[data-effort]')) b.onclick = () => chooseEffort(b.dataset.effort, b, pop);
    for (const b of pop.querySelectorAll('[data-cmd]')) b.onclick = () => { closePopover(); sendCommand(b.dataset.cmd); };
  };
  let pop = openPopover(anchor, draw(null), bind, 'model');
  try {
    let d = await api(`api/session/${c.id}/models`);
    // The list differs per Claude Code version. Not read yet (or a day old): have the host look in the real menu.
    if (d.stale && !working) {
      try { d = { ...d, ...(await act(`${c.id}:model`, () => api(`api/session/${c.id}/models`, {}), { label: 'Reading the model list' })) }; }
      catch (e) { if (!d.models) throw e; }
    }
    if (popoverFor !== 'model') return;
    if (!d.models) d.models = [];
    pop.innerHTML = draw(d.models, d.efforts); bind(pop);
    pop.style.top = Math.max(8, anchor.getBoundingClientRect().top - pop.offsetHeight - 8) + 'px'; // it grew
  } catch (e) { pop.querySelector('.pop-note')?.replaceChildren(document.createTextNode(`Couldn't load: ${e.message}`)); }
}
function sameModel(m, statusModel) {
  if (!statusModel) return false;
  return m.name === statusModel || (/^Default/.test(m.name) && false);
}
async function chooseModel(name, btn, pop) {
  const c = convo;
  pop.classList.add('locked'); btn.classList.add('is-traversing');
  try {
    const r = await act(`${c.id}:model`, () => api(`api/session/${c.id}/model`, { model: name }), {
      label: `Switching to ${name}`, el: btn,
      settle: (r) => r?.needsConfirm || (convo === c && (/^Default/.test(name) ? Date.now() - (c.status?.at || 0) < 4000 : (c.status?.next?.model ?? c.status?.model) === name)),
      settleMs: 6000,
      onTimeout: () => flash(`Asked for ${name}; Claude Code hasn't shown it yet. It shows on the next reply.`, true),
    });
    closePopover();
    if (r?.needsConfirm) { flash(`Claude Code wants a yes first: switching re-reads the whole conversation (slower, more tokens). Answer above.`, true); setTimeout(loadConvo, 150); }
  } catch (e) { pop.classList.remove('locked'); btn.classList.remove('is-traversing'); flash(`Model not changed: ${e.message}`); if (e.code === 'picker') openTerm(true); if (e.code === 'no-model') closePopover(); }
}
async function chooseEffort(level, btn, pop) {
  const c = convo;
  pop.classList.add('locked'); btn.classList.add('is-traversing');
  try {
    await act(`${c.id}:model`, () => api(`api/session/${c.id}/effort`, { effort: level }), {
      label: `Effort ${level}`, el: btn,
      settle: () => convo === c && (c.status?.next?.effort ?? c.status?.effort) === level, settleMs: 6000,
      onTimeout: () => flash(`Asked for ${level} effort; it shows once Claude Code redraws.`, true),
    });
    closePopover();
  } catch (e) { pop.classList.remove('locked'); btn.classList.remove('is-traversing'); flash(`Effort not changed: ${e.message}`); }
}

/** Restart this session in place, on the newest Claude Code: /exit, `claude update`, start again in the same tmux session. */
function openRestartMenu(anchor) {
  const c = convo, s = c?.session; if (!s) return;
  const busy = s.state !== 'idle' ? `${s.agent} is ${s.state === 'waiting' ? 'waiting on a question' : 'working'}. Restart once it's idle.`
    : s.subagents?.some((x) => x.running) || s.bg?.length ? `${s.agent} still has work running in the background. A restart stops it.` : '';
  const off = s.state !== 'idle' ? 'disabled' : '';
  openPopover(anchor, `<div class="pop-head">Restart ${esc(s.agent)} <span class="dim">Claude Code ${esc(s.version || '')}${s.update ? ` → ${esc(s.update)} or newer` : ''}</span></div>
    ${busy ? `<div class="pop-note">${esc(busy)}</div>` : ''}
    <button class="pop-item" data-fresh="" ${off}><b>Keep the conversation</b><span class="pop-desc">Same chat, model and effort</span></button>
    <button class="pop-item" data-fresh="1" ${off}><b>Start fresh</b><span class="pop-desc">New conversation in this chat, on your default model</span></button>
    <div class="pop-note">Exits, checks for a Claude Code update, and starts again in the same session. Everything above stays in this chat either way.</div>`, (pop) => {
    for (const b of pop.querySelectorAll('[data-fresh]')) b.onclick = async () => {
      closePopover();
      try { await act(`${c.id}:restart`, () => api(`api/session/${c.id}/restart`, { fresh: !!b.dataset.fresh }), { label: `Restarting ${s.agent}` }); loadConvo(); }
      catch (e) { flash(`Not restarted: ${e.message}`); if (e.code === 'picker') openTerm(true); }
    };
  }, 'restart');
}

function renderStatus() {
  const el = $('statusbar'); if (!el || !convo) return;
  const off = convo.session?.state === 'offline';
  $('composer')?.classList.toggle('offline', off);
  const vo = viewOnly(), box = document.querySelector('.composer-box');
  const cx = isCodex(convo.session);
  if (box && box.classList.toggle('view-only', vo)) setHTML($('view-only'), off ? `${esc(convo.session.agent)} has ended. This is its chat.` : `Terminus can't reach this chat through Codex's service. Press Terminal below to type to ${esc(convo.session.agent)}.`);
  if ($('hint') && convo.hint !== (convo.hint = cx)) $('hint').textContent = hintText();
  if (off) {
    // Nothing runs, so there's no status to show and no terminal to open. The bar in the chat has the buttons.
    if (termOpen) closeTerm();
    const s = convo.session;
    setHTML(el, `<div class="sb-left"><span class="sb-item">Offline${s.endedAt ? ' · ended ' + esc(ago(s.endedAt)) : ''}</span></div>`);
    const live = $('livebar'), busy = s.waking || Act.busy(convo.id + ':wake');
    setHTML(live, busy ? `<span class="spin-txt"><span class="spinner"></span>Starting ${esc(s.agent)}: checking for a Claude Code update first. A big one can take a few minutes.</span>` : s.wakeError ? `<span class="boxwarn">${esc(s.wakeError)}</span>` : '');
    live.hidden = !(busy || s.wakeError);
    paintBars(); renderAsk(); renderSendState();
    return;
  }
  const st = convo.status, ch = convo.chrome;
  const parts = [];
  const sid = convo.id;
  if (ch?.mode) {
    const cur = ch.mode.id;
    const m = MODE[cur] || { label: ch.mode.label, cls: 'm-manual', tip: ch.mode.label };
    if (cx) parts.push(`<span class="sb-item" title="What Codex may do without asking">${esc(m.label)}</span>`);
    else {
    const tgt = modeIntent.sid === sid && modeIntent.target && modeIntent.target !== cur ? MODE[modeIntent.target] : null;
    parts.push(`<button class="sb-chip mode ${m.cls}${Act.cls(sid + ':mode')}" data-act="mode" data-pop="1" title="${esc(m.tip)} · click to choose, Shift+Tab to step"><span class="md-i" aria-hidden="true">${cur === 'plan' ? '⏸' : '⏵⏵'}</span> ${esc(m.label)}${tgt ? ` <span class="to">→ ${esc(tgt.label)}</span>` : ''}</button>`);
    }
  }
  const nx = st?.next;
  if (st?.model && vo) parts.push(`<span class="sb-item" title="Model and effort"><b>${esc(st.model)}</b>${st.effort ? ` <span class="dim">· ${esc(st.effort)}</span>` : ''}</span>`);
  else if (st?.model) parts.push(`<button class="sb-chip${Act.cls(sid + ':model')}" data-act="model" data-pop="1" title="Model and effort for this session">${esc(st.model)}${st.effort ? ` <span class="dim">· ${esc(st.effort)}</span>` : ''}${st.fast ? ' ⚡' : ''}${nx ? ` <span class="to" title="Used from your next message here">→ ${esc([nx.model !== st.model && nx.model, nx.effort].filter(Boolean).join(' · '))}</span>` : ''}</button>`);
  if (st?.ctx) parts.push(`<span class="sb-item" title="Context used: ${st.ctx.tokens.toLocaleString()} of ${st.ctx.size.toLocaleString()} tokens${st.ctx.etaMin != null ? ' · full in ' + eta(st.ctx.etaMin) + ' at this rate' : ''}">ctx ${meter(st.ctx.pct)} <b class="${pctCls(st.ctx.pct)}">${st.ctx.pct}%</b>${st.ctx.over200k ? ' <span class="warmtxt">200k+</span>' : ''}${st.ctx.etaMin != null ? ` <span class="dim">cmp ${eta(st.ctx.etaMin)}</span>` : ''}</span>`);
  const L = st?.limits || {};
  const lim = [['5h', L.five], ['7d', L.seven]].filter(([, v]) => v).map(([k, v]) => `<span title="${k} usage limit · resets in ${countdown(v.resetsAt)}">${k} <b class="${pctCls(v.pct)}">${v.pct}%</b><span class="dim"> ${countdown(v.resetsAt)}</span></span>`);
  if (lim.length) parts.push(`<span class="sb-item limits">${lim.join('<span class="sep">·</span>')}</span>`);
  if (st?.cost) parts.push(`<span class="sb-item dim" title="Session time · lines added/removed">${dur(st.cost.ms)} · <span class="add">+${st.cost.added}</span>/<span class="del">−${st.cost.removed}</span></span>`);
  const up = convo.session?.update, rst = convo.session?.restarting;
  if (!rst && (up || /restart to update/i.test(ch?.notice || ''))) parts.push(`<button class="sb-chip update${Act.cls(sid + ':restart')}" data-act="restart" data-pop="1" title="A newer Claude Code is installed. Restart to use it.">Update${up ? ' to ' + esc(up) : ''}…</button>`);
  else if (ch?.notice) parts.push(`<span class="sb-item notice" title="From Claude Code">${esc(ch.notice)}</span>`);
  const stale = st && Date.now() - st.at > 10 * 60e3 && convo.session?.state !== 'working';
  const html = `<div class="sb-left">${parts.join('')}${stale ? '<span class="sb-item dim" title="It updates when something happens">as of ' + esc(ago(new Date(st.at).toISOString())) + '</span>' : ''}</div>
    <div class="sb-right"><span class="sb-sync" title="When this bar last heard from the host"></span><button class="sb-chip termbtn ${termOpen ? 'on' : ''}" data-act="term" title="Show the terminal itself (keys go straight to it)">⌨ Terminal</button></div>`;
  if (setHTML(el, html)) for (const b of el.querySelectorAll('[data-act]')) b.onclick = () => statusAct(b.dataset.act, b);

  // What Claude Code is doing right now, and anything sitting in its own input box.
  const live = $('livebar');
  if (live) {
    let h = '';
    if (rst) h += rst.step === 'failed' ? `<span class="boxwarn">Restart didn't finish: ${esc(rst.error || '')}</span>`
      : `<span class="spin-txt"><span class="spinner"></span>${rst.step === 'exiting' ? 'Restarting: closing Claude Code…' : 'Restarting: updating Claude Code and starting it again. A big update can take a few minutes.'}</span>`;
    else if (ch?.spinner && convo.session?.state === 'working' && !phone()) h += `<span class="spin-txt"><span class="spinner"></span>${esc(ch.spinner)}</span>`;
    if (rst) { /* the box is ours while it restarts */ }
    else if (ch?.input?.text) h += `<span class="boxwarn${Act.cls(sid + ':box')}">The terminal's input box has text: <code>${esc(ch.input.text.length > 80 ? ch.input.text.slice(0, 79) + '…' : ch.input.text)}</code>
      <button class="btn sm ghost" data-box="pull" ${Act.busy(sid + ':box') ? 'disabled' : ''}>Move it here</button><button class="btn sm ghost" data-box="clear" ${Act.busy(sid + ':box') ? 'disabled' : ''}>Clear it</button></span>`;
    else if (ch?.input?.suggestion && !$('msg')?.value && convo.session?.state === 'idle') h += `<span class="suggest" title="Claude Code's suggested next prompt">Suggested: <code>${esc(ch.input.suggestion.slice(0, 100))}</code><button class="btn sm ghost" data-box="suggest">Use it</button></span>`;
    else if (ch?.input?.shell) h += `<span class="boxwarn">The terminal is in shell mode (!). Messages will leave it first unless they start with !.</span>`;
    if (setHTML(live, h)) for (const b of live.querySelectorAll('[data-box]')) b.onclick = () => boxAct(b.dataset.box, b);
    live.hidden = !h;
  }
  // A menu has the keyboard (and it isn't a question the prompt card already handles): open the terminal.
  // Not while Terminus itself is driving a menu (model/effort): that one closes by itself.
  const driving = !!rst || !!convo.aside || Act.busy(sid + ':restart') || Act.busy(sid + ':model') || Act.busy(sid + ':mode') || Act.busy(sid + ':rewind');
  const picker = !!ch?.picker && convo.session?.state !== 'waiting' && !driving;
  if (picker && !convo.pickerSeen) { convo.pickerSeen = true; if (!termOpen) openTerm(true); }
  if (!picker && convo.pickerSeen) { convo.pickerSeen = false; if (termAuto) closeTerm(); }
  const ta = $('msg'); if (ta) ta.closest('.composer')?.classList.toggle('blocked', picker);
  renderAsk(); renderAside(); renderSendState();
}

/** The Send and Stop buttons reflect their own round trips. */
function renderSendState() {
  if (!convo) return;
  const sid = convo.id;
  const send = $('send'), stop = $('stop');
  if (send) {
    const p = Act.phase(sid + ':send');
    send.disabled = !!p || convo.session?.state === 'offline';
    send.classList.toggle('is-traversing', p === 'traversing');
    const m = sendMode(), bang = m !== 'side' && isShellCmd();
    $('composer').classList.toggle('bang', bang);
    // The box's label says where the words go. For a plain message it isn't shown, only read out.
    setHTML($('cmp-to'), m === 'side' ? '<i class="hl-i" aria-hidden="true"></i>Side question: not part of the chat' : bang ? '<i aria-hidden="true">!</i>Shell command: runs on the host' : `Message ${esc(convo.session?.agent ?? 'the agent')}`);
    send.textContent = m === 'side' ? (p ? 'Asking…' : 'Ask') : p ? 'Sending…' : bang ? 'Run' : 'Send';
  }
  if (stop) {
    const p = Act.phase(sid + ':stop');
    stop.hidden = convo.session?.state !== 'working' && !p;
    stop.disabled = !!p;
    stop.classList.toggle('is-settling', !!p);
    stop.textContent = p ? 'Stopping…' : 'Stop';
  }
}

async function statusAct(a, el) {
  if (a === 'mode') return openModeMenu(el);
  if (a === 'model') return openModelMenu(el);
  if (a === 'restart') return openRestartMenu(el);
  if (a === 'term') return termOpen ? closeTerm() : openTerm(false);
}

/** Stop (Esc): locked until the agent is seen to stop, so repeated presses don't pile up Escs. */
function stopAgent(el) {
  if (!convo) return;
  const c = convo;
  return act(`${c.id}:stop`, () => api(`api/session/${c.id}/key`, { key: 'Escape' }), {
    label: 'Stopping', el,
    settle: () => convo !== c || c.session?.state !== 'working', settleMs: 5000,
    onTimeout: () => flash('Esc sent, but it still looks busy. Open the Terminal to see what it\'s doing.'),
  }).catch((e) => flash(`Didn't reach the session: ${e.message}`));
}

async function boxAct(a, el) {
  const ch = convo?.chrome;
  if (a === 'suggest' && ch?.input?.suggestion) { const ta = $('msg'); ta.value = ch.input.suggestion; autosize(); saveDraftNow(); ta.focus(); return; }
  if (!ch?.input?.text) return;
  const c = convo;
  const lines = ch.input.text.split('\n').length;
  const keys = [];
  for (let i = 0; i < lines; i++) keys.push({ k: 'C-e' }, { k: 'C-u' }, { k: 'BSpace' });
  const text = ch.input.text;
  try {
    await act(`${c.id}:box`, () => api(`api/session/${c.id}/keys`, { keys }), {
      label: 'Clearing the terminal box', el,
      settle: () => !c.chrome?.input?.text, settleMs: 3000,
    });
    if (a === 'pull') {   // only after the terminal let go of it, so the text is never in two places
      const ta = $('msg');
      ta.value = ta.value ? ta.value.replace(/\s*$/, '\n') + text : text;
      autosize(); saveDraftNow();
    }
  } catch (e) { flash(`Didn't reach the session: ${e.message}`); }
}

/** Run a slash command; if it opens a menu, the terminal drawer follows it. */
async function sendCommand(cmd) {
  const c = convo; if (!c) return;
  try {
    const r = await act(`${c.id}:send`, () => api(`api/session/${c.id}/send`, { text: cmd }), { label: `Running ${cmd}` });
    if (r?.absorbed) return;
    flash(`Sent ${cmd}`, true);
    setTimeout(loadConvo, 400);
  } catch (e) { onSendError(e, cmd); }
}

function onSendError(e, text, retry) {
  if (e.code === 'box-has-text') {
    if (confirm(`The terminal's own input box already has:\n\n${e.boxText}\n\nReplace it with your message? (Cancel keeps both as they are.)`)) return retry?.(true);
    return flash('Not sent. Use "Move it here" to bring that text into this box.');
  }
  if (e.code === 'picker') { openTerm(true); return flash('A menu is open in the terminal. Finish it there, then send.'); }
  flash(`Not sent: ${e.message}${offline ? ' (offline; your text is saved here)' : ''}`);
}

// ── Palette: "/" commands and "@" files ───────────────────────────────────────
const pal = { open: false, kind: '', items: [], sel: 0, token: null, cmds: null, cmdsFor: null, fileTimer: null, fileQ: null };

async function loadCommands() {
  if (pal.cmds && pal.cmdsFor === convo?.id) return pal.cmds;
  try { const d = await api(`api/session/${convo.id}/commands`); pal.cmds = d.commands; pal.cmdsFor = convo.id; } catch { pal.cmds = pal.cmds || []; }
  return pal.cmds;
}

function caretToken(ta) {
  const before = ta.value.slice(0, ta.selectionStart);
  if (/^\/[^\s]*$/.test(before) && !ta.value.slice(ta.selectionStart).includes('\n')) return { kind: '/', q: before.slice(1), start: 0, end: ta.selectionStart };
  const m = before.match(/(^|\s)@([^\s@"]*)$/);
  if (m) return { kind: '@', q: m[2], start: before.length - m[2].length - 1, end: ta.selectionStart };
  return null;
}

async function updatePalette() {
  const ta = $('msg'); if (!ta) return;
  const tok = caretToken(ta);
  if (!tok) return closePalette();
  pal.token = tok;
  if (tok.kind === '/') {
    const cmds = await loadCommands();
    const q = tok.q.toLowerCase();
    const scored = cmds.map((c) => {
      const n = c.name.toLowerCase();
      const s = !q ? 1 : n.startsWith(q) ? 4 : n.split(/[-:]/).some((w) => w.startsWith(q)) ? 3 : n.includes(q) ? 2 : c.desc.toLowerCase().includes(q) ? 1 : 0;
      return { c, s };
    }).filter((x) => x.s > 0);
    if (q) scored.sort((a, b) => b.s - a.s || a.c.name.length - b.c.name.length);
    showPalette('/', scored.slice(0, 60).map(({ c }) => ({ label: '/' + c.name, desc: c.desc, tag: c.kind === 'built-in' ? '' : c.kind, insert: '/' + c.name })));
  } else {
    clearTimeout(pal.fileTimer);
    pal.fileTimer = setTimeout(async () => {
      const q = tok.q; pal.fileQ = q;
      try {
        const d = await api(`api/session/${convo.id}/files?q=${encodeURIComponent(q)}`);
        if (pal.fileQ !== q || !caretToken(ta)) return;
        showPalette('@', d.files.map((f) => ({ label: f.path, desc: '', insert: f.insert })));
      } catch { closePalette(); }
    }, 120);
  }
}

function showPalette(kind, items) {
  const el = $('palette'); if (!el) return;
  if (!items.length) return closePalette();
  pal.open = true; pal.kind = kind; pal.items = items; pal.sel = Math.min(pal.sel, items.length - 1);
  el.hidden = false;
  el.innerHTML = `<div class="pal-head">${kind === '/' ? 'Commands' : 'Files in the repo'}<span>↑↓ choose · Tab ${kind === '/' ? 'fill in · Enter run' : 'or Enter insert'} · Esc close</span></div>` +
    items.map((it, i) => `<div class="pal-item ${i === pal.sel ? 'sel' : ''}" data-i="${i}"><span class="pal-label">${esc(it.label)}</span>${it.tag ? `<span class="pal-tag">${esc(it.tag)}</span>` : ''}<span class="pal-desc">${esc(it.desc)}</span></div>`).join('');
  for (const row of el.querySelectorAll('.pal-item')) {
    row.onmousedown = (e) => { e.preventDefault(); pal.sel = Number(row.dataset.i); choose(false); };
  }
  el.querySelector('.pal-item.sel')?.scrollIntoView({ block: 'nearest' });
}
function closePalette() { pal.open = false; pal.items = []; pal.sel = 0; const el = $('palette'); if (el) { el.hidden = true; el.innerHTML = ''; } }

/** Put the chosen item in the box. For a command with Enter, run it straight away (as Claude Code does). */
function choose(run) {
  const ta = $('msg'); const it = pal.items[pal.sel]; const tok = pal.token;
  if (!ta || !it || !tok) return;
  const after = ta.value.slice(tok.end);
  const ins = it.insert + (after.startsWith(' ') ? '' : ' ');
  ta.value = ta.value.slice(0, tok.start) + ins + after;
  const pos = tok.start + ins.length;
  ta.setSelectionRange(pos, pos);
  closePalette(); autosize(); saveDraftNow();
  if (run && pal.kind === '/') submit();
}

// ── History (↑/↓ like Claude Code: this session's messages, then this device's) ─
function historyList() {
  const mine = [];
  for (const n of document.querySelectorAll('#chat .msg-user')) mine.push(n.textContent);
  const all = [...history.filter((h) => !mine.includes(h)), ...mine];
  return all.filter((x, i) => x && all.lastIndexOf(x) === i);
}
const hist = { i: -1, list: [], stash: '' };

// ── Keys in the box ───────────────────────────────────────────────────────────
let lastEsc = 0;
function composerKeydown(e) {
  const ta = $('msg');
  if (pal.open) {
    if (e.key === 'ArrowDown' || (e.key === 'n' && e.ctrlKey)) { e.preventDefault(); pal.sel = (pal.sel + 1) % pal.items.length; showPalette(pal.kind, pal.items); return; }
    if (e.key === 'ArrowUp' || (e.key === 'p' && e.ctrlKey)) { e.preventDefault(); pal.sel = (pal.sel - 1 + pal.items.length) % pal.items.length; showPalette(pal.kind, pal.items); return; }
    if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); choose(false); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); choose(pal.kind === '/'); return; }
    if (e.key === 'Escape') { e.preventDefault(); closePalette(); return; }
  }
  if (e.key === 'Tab' && e.shiftKey) { e.preventDefault(); if (!isCodex(convo?.session)) stepMode(document.querySelector('#statusbar [data-act=mode]')); return; } // step the mode target
  if (e.altKey && (e.code === 'KeyP')) { e.preventDefault(); const b = document.querySelector('#statusbar [data-act=model]'); if (b) openModelMenu(b); return; } // opt+p: model
  if (e.altKey && (e.code === 'KeyO')) { e.preventDefault(); if (!isCodex(convo?.session)) sendCommand('/fast'); return; }  // opt+o: fast mode
  const touch = matchMedia('(pointer: coarse)').matches;
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.isComposing && !touch) { e.preventDefault(); if ((e.metaKey || e.ctrlKey) && sendMode() === 'side') { convo.sendAs = convo.keepOnce = 'message'; } submit(); return; }
  if (e.key === 'ArrowUp' && ta.selectionStart === 0 && ta.selectionEnd === 0 || (e.key === 'ArrowUp' && !ta.value)) {
    const list = historyList(); if (!list.length) return;
    e.preventDefault();
    if (hist.i === -1) { hist.list = list; hist.stash = ta.value; hist.i = list.length; }
    hist.i = Math.max(0, hist.i - 1); ta.value = hist.list[hist.i]; autosize(); ta.setSelectionRange(0, 0);
    return;
  }
  if (e.key === 'ArrowDown' && hist.i !== -1 && ta.selectionStart === ta.value.length) {
    e.preventDefault();
    hist.i++;
    if (hist.i >= hist.list.length) { ta.value = hist.stash; hist.i = -1; } else ta.value = hist.list[hist.i];
    autosize(); return;
  }
  if (e.key === 'Escape') {
    if (ta.value) return; // Esc doesn't wipe your text here; Claude Code's "Esc Esc clears" isn't worth a lost draft
    e.preventDefault();
    if (isCodex(convo?.session)) { if (convo.session.state === 'working') stopAgent($('stop')); return; }
    const now = Date.now();
    if (now - lastEsc < 700) { key('Escape'); openTerm(true); lastEsc = 0; flash('Esc Esc: rewind menu in the terminal', true); }
    else { if (convo?.session?.state === 'working') stopAgent($('stop')); else key('Escape'); lastEsc = now; }
  }
}

/** Text that starts with ! runs in the agent's shell instead of going to the agent. */
const isShellCmd = () => !!$('msg')?.value.startsWith('!') && !isCodex(convo?.session);

function composerInput() {
  const ta = $('msg');
  autosize(); saveDraftSoon(); hist.i = -1;
  updatePalette(); renderAsk(); renderSendState();
}

// ── Terminal drawer ───────────────────────────────────────────────────────────
let termOpen = false, termAuto = false, termTimer = null, termBusy = false, keyQueue = [], keyTimer = null;
function openTerm(auto) {
  const el = $('term'); if (!el || !convo) return;
  termOpen = true; termAuto = !!auto;
  el.hidden = false;
  el.innerHTML = `<div class="term-head"><b>Terminal</b><span class="dim">${esc(convo.session?.tmux || '')} · keys you type here go straight to ${isCodex(convo.session) ? 'Codex' : 'Claude Code'}</span>
    <span class="term-keys">${[['Esc', 'Escape'], ['↑', 'Up'], ['↓', 'Down'], ['←', 'Left'], ['→', 'Right'], ['Tab', 'Tab'], ['⇧Tab', 'BTab'], ['Space', 'Space'], ['Enter', 'Enter'], ['^C', 'C-c']]
      .map(([l, k]) => `<button class="btn sm ghost" data-tk="${k}">${l}</button>`).join('')}</span>
    <button class="icon-btn sm" id="term-close" title="Close (the session keeps running)">✕</button></div>
    <div class="term-note" id="term-model" hidden><span><b>Enter</b> saves this as the default for every new session.</span><button class="btn sm" data-tk="s">Use for this session only</button></div>
    <div class="term-screen" id="term-screen" tabindex="0"><pre id="term-pre">Loading…</pre></div>`;
  $('term-close').onclick = () => closeTerm();
  for (const b of el.querySelectorAll('[data-tk]')) b.onclick = () => { queueKey(b.dataset.tk === 's' ? { t: 's' } : { k: b.dataset.tk }); $('term-screen').focus(); };
  const scr = $('term-screen');
  scr.addEventListener('keydown', termKeydown);
  scr.addEventListener('paste', (e) => { e.preventDefault(); const t = e.clipboardData.getData('text'); if (t) queueKey({ t }); });
  renderStatus();
  pollTerm();
  clearInterval(termTimer); termTimer = setInterval(pollTerm, 450);
  if (auto) setTimeout(() => scr.focus(), 50);
}
function closeTerm() {
  termOpen = false; termAuto = false; clearInterval(termTimer);
  const el = $('term'); if (el) { el.hidden = true; el.innerHTML = ''; }
  renderStatus(); $('msg')?.focus();
}
async function pollTerm() {
  if (!termOpen || termBusy || !convo || document.hidden) return;
  termBusy = true;
  try {
    const d = await api(`api/session/${convo.id}/screen`);
    const pre = $('term-pre'); if (!pre) return;
    pre.innerHTML = d.rows.join('\n');
    fitTerm(d.rows);
    // Claude Code's model menu: Enter there changes every new session, which is easy to do by accident.
    const sm = $('term-model'); if (sm) sm.hidden = !/s to use this session only/.test(d.chrome?.hint || '');
    setOnline(true);
  } catch (e) { if (!e.status) setOnline(false); }
  finally { termBusy = false; }
}
function fitTerm() {
  const scr = $('term-screen'), pre = $('term-pre'); if (!scr || !pre) return;
  const cols = Math.max(80, ...pre.textContent.split('\n').map((l) => l.replace(/\s+$/, '').length));
  const px = Math.max(11, Math.min(13, (scr.clientWidth - 24) / (cols * 0.6))); // below 11px it's unreadable; scroll sideways instead
  pre.style.fontSize = px.toFixed(1) + 'px';
  scr.scrollTop = scr.scrollHeight;
}
const NAMED = { Enter: 'Enter', Backspace: 'BSpace', Delete: 'DC', Tab: 'Tab', Escape: 'Escape', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End', PageUp: 'PPage', PageDown: 'NPage' };
function termKeydown(e) {
  if (e.metaKey) return; // leave ⌘ shortcuts to the app (⌘R, ⌘C ...)
  let k = null;
  if (e.key === 'Tab' && e.shiftKey) k = { k: 'BTab' };
  else if (e.key === 'Enter' && (e.shiftKey || e.altKey)) k = { k: 'M-Enter' };
  else if (NAMED[e.key]) k = { k: NAMED[e.key] };
  else if (e.ctrlKey && /^[a-y]$/i.test(e.key)) k = { k: 'C-' + e.key.toLowerCase() };
  else if (e.altKey && /^Key[POT]$/.test(e.code)) k = { k: 'M-' + e.code.slice(3).toLowerCase() };
  else if (e.key === ' ') k = { k: 'Space' };
  else if (e.key.length === 1 && !e.ctrlKey && !e.altKey) k = { t: e.key };
  if (!k) return;
  e.preventDefault();
  queueKey(k);
}
function queueKey(k) {
  const last = keyQueue[keyQueue.length - 1];
  if (k.t && last?.t) last.t += k.t; else keyQueue.push(k);
  clearTimeout(keyTimer);
  keyTimer = setTimeout(flushKeys, 25);
}
// Keys go out in order, one request at a time; anything typed meanwhile waits for the next batch.
// Optimistic: the screen catches up on the next poll, and a dot on the header shows keys in transit.
let keysInFlight = false;
async function flushKeys() {
  if (keysInFlight || !keyQueue.length || !convo) return;
  const keys = keyQueue; keyQueue = [];
  keysInFlight = true; termTransit(true);
  try { await api(`api/session/${convo.id}/keys`, { keys }); setTimeout(pollTerm, 90); }
  catch (e) { flash(`Keys didn't reach the session: ${e.message}`); }
  finally { keysInFlight = false; if (keyQueue.length) flushKeys(); else termTransit(false); }
}
function termTransit(on) { document.querySelector('.term-head')?.classList.toggle('transit', on); }

// ── Wiring, called from app.js when a conversation opens ──────────────────────
function composerHTML(s) {
  return `<div class="composer-wrap">
    <div id="conn" class="conn" hidden>Can't reach the host right now. What you type is saved on this device and will be here when it's back.</div>
    <div id="term" class="term" hidden></div>
    <div id="prompt"></div>
    <div id="queued" class="queued" hidden></div>
    <div id="aside-note" class="aside-note" hidden></div>
    <div id="pending-note" class="pending-note" hidden></div>
    <div id="livebar" class="livebar" hidden></div>
    <div class="composer-box">
      <div id="palette" class="palette" hidden></div>
      <div id="view-only" class="view-only-note"></div>
      <div id="attach" class="attach" hidden></div>
      <form class="composer" id="composer">
        <label class="cmp-to" id="cmp-to" for="msg"></label>
        <button type="button" class="icon-btn attach-btn" id="attach-btn" title="Attach files or photos (or paste, or drop them here)" aria-label="Attach">${CLIP_SVG}</button><input type="file" id="attach-file" multiple hidden>
        <textarea id="msg" rows="1" placeholder="Message ${esc(s?.agent ?? 'the agent')}…" autocomplete="off" spellcheck="true"></textarea>
        <button type="button" class="btn ghost" id="stop" title="Interrupt (Esc)">Stop</button>
        <button type="submit" class="btn" id="send">Send</button>
      </form>
      <div class="statusbar" id="statusbar"></div>
    </div>
    <div class="ask-pills" id="ask-pills" hidden></div>
    <div class="composer-hint" id="hint"></div>
  </div>`;
}

const hintText = () => (matchMedia('(pointer: coarse)').matches ? '' : isCodex(convo?.session) ? '@ files · ↑ history · Esc stops · ⌥P model · /compact' : '/ commands · @ files · ! shell · ⇧Tab mode · ↑ history · Esc stops · Esc Esc rewind · ⌥P model');
function bindComposer() {
  const ta = $('msg');
  ta.value = Drafts.get(current) || drafts[current] || '';
  termOpen = false; termAuto = false; clearInterval(termTimer); closePalette();
  autosize();
  ta.addEventListener('input', composerInput);
  ta.addEventListener('input', () => ta.classList.remove('gone')); // typing the next one while the last is on its way
  ta.addEventListener('keydown', composerKeydown);
  ta.addEventListener('blur', () => setTimeout(closePalette, 150));
  ta.addEventListener('click', () => { if (pal.open) updatePalette(); });
  $('composer').onsubmit = (e) => { e.preventDefault(); submit(); };
  $('stop').onclick = () => stopAgent($('stop'));
  bindAttach();
  $('hint').textContent = hintText();
  renderStatus();
}

// ── Attachments: paste, drop, 📎 or a phone photo ────────────────────────────
// Each file uploads to the host straight away (a chip shows it travelling), and goes into the
// message as "@<path>" when you send. Sending waits for uploads still on their way.
const Attach = { bySession: {} };
const attList = () => (Attach.bySession[current] ??= []);
let attSeq = 0;
function attachFiles(files) {
  if (!current) return;
  for (const f of [...files]) {
    if (f.size > 25 * 1024 * 1024) { flash(`${f.name || 'That file'} is over 25 MB.`); continue; }
    const a = { id: ++attSeq, name: f.name || (f.type.startsWith('image/') ? 'pasted-image.' + (f.type.split('/')[1] || 'png') : 'file'), size: f.size, status: 'up', thumb: f.type.startsWith('image/') ? URL.createObjectURL(f) : null };
    attList().push(a); renderAttach();
    const sid = current;
    const rd = new FileReader();
    rd.onload = async () => {
      try {
        const data = String(rd.result).split(',')[1] || '';
        const r = await api('api/upload', { name: a.name, data });
        a.status = 'ok'; a.path = r.path;
      } catch (e) { a.status = 'err'; a.error = e.message; }
      if (current === sid) renderAttach();
    };
    rd.onerror = () => { a.status = 'err'; a.error = "couldn't read the file"; renderAttach(); };
    rd.readAsDataURL(f);
  }
}
function renderAttach() {
  const el = $('attach'); if (!el) return;
  const L = attList();
  el.hidden = !L.length;
  setHTML(el, L.map((a) => `<span class="att ${a.status}" title="${esc(a.status === 'err' ? a.error : a.path || 'Uploading…')}">${a.thumb ? `<img src="${a.thumb}" alt="">` : '<span class="att-ico">📄</span>'}<span class="att-n">${esc(a.name)}</span>${a.status === 'up' ? '<span class="spinner"></span>' : a.status === 'err' ? '<b>!</b>' : ''}<button type="button" data-rm="${a.id}" aria-label="Remove">×</button></span>`).join(''));
  renderAsk(); renderSendState();
  for (const b of el.querySelectorAll('[data-rm]')) b.onclick = () => { const i = attList().findIndex((x) => x.id === Number(b.dataset.rm)); if (i >= 0) { const [a] = attList().splice(i, 1); if (a.thumb) URL.revokeObjectURL(a.thumb); } renderAttach(); };
}
/** For submit(): the text to append, or null if something is still uploading. */
function attachmentText() {
  const L = attList();
  if (L.some((a) => a.status === 'up')) return null;
  return L.filter((a) => a.status === 'ok').map((a) => '@' + a.path).join(' ');
}
function clearAttachments() { for (const a of attList()) if (a.thumb) URL.revokeObjectURL(a.thumb); Attach.bySession[current] = []; renderAttach(); }
function bindAttach() {
  const ta = $('msg'), box = document.querySelector('.composer-box');
  ta.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length) { e.preventDefault(); attachFiles(files); }
  });
  const zone = document.querySelector('.convo') || box;
  zone.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types ?? [])].includes('Files')) { e.preventDefault(); box.classList.add('dropping'); } });
  zone.addEventListener('dragleave', (e) => { if (!zone.contains(e.relatedTarget)) box.classList.remove('dropping'); });
  zone.addEventListener('drop', (e) => { if (e.dataTransfer?.files?.length) { e.preventDefault(); box.classList.remove('dropping'); attachFiles(e.dataTransfer.files); ta.focus(); } });
  $('attach-btn').onclick = () => $('attach-file').click();
  $('attach-file').onchange = (e) => { attachFiles(e.target.files); e.target.value = ''; };
  renderAttach();
}
