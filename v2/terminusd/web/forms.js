// Terminus 2: native forms for the two questions Claude Code asks in a dialog.
//  - AskUserQuestion: one or more questions, single or multi select, plus a typed "something else".
//  - Plan approval (ExitPlanMode): the whole plan (from the transcript, not the cut-off screen), the
//    approval options, and a note box for "Tell Claude what to change".
// The form is built once per question (keyed by its tool id) and never re-rendered by polls, so
// picks and typed text survive. terminusd drives the keys (POST …/answer) and checks the review screen
// before submitting. Locked from Send until the dialog is gone or a new one is up.
'use strict';

const TEXT_OPT = /tell claude what to change|type something|something else/i;

/** Mount (or keep) the form for `ask` in `box`. `lines` are the scraped prompt lines (for plan options). */
function mountForm(box, sid, ask, lines, agent) {
  if (!box) return;
  if (box.dataset.pid === ask.id) { syncFormLock(box, sid); return; }
  box.dataset.pid = ask.id;
  box.innerHTML = ask.name === 'ExitPlanMode' ? planHTML(ask, lines, agent) : questionsHTML(ask, agent);
  bindForm(box, sid, ask, lines);
  syncFormLock(box, sid);
}
function unmountForm(box) { if (box) { box.innerHTML = ''; delete box.dataset.pid; } }

function questionsHTML(ask, agent) {
  const qs = ask.input.questions;
  return `<div class="qform"><div class="qf-head">${esc(agent)} is asking${qs.length > 1 ? ` ${qs.length} questions` : ''}</div>` +
    qs.map((q, i) => `<fieldset class="qf-q" data-q="${i}"><legend>${q.header ? `<span class="qf-tag">${esc(q.header)}</span>` : ''}${esc(q.question)}${q.multiSelect ? ' <span class="ts">pick any</span>' : ''}</legend>
      <div class="qf-opts">${q.options.map((o, k) => `<label class="qf-opt"><input type="${q.multiSelect ? 'checkbox' : 'radio'}" name="q${i}" value="${k + 1}"><span><b>${esc(o.label)}</b>${o.description ? `<i>${esc(o.description)}</i>` : ''}</span></label>`).join('')}
      <label class="qf-opt qf-other"><input type="${q.multiSelect ? 'checkbox' : 'radio'}" name="q${i}" value="other"><span><b>Something else</b><input type="text" class="qf-text" placeholder="Type your answer…" data-other="${i}"></span></label></div></fieldset>`).join('') +
    `<div class="qf-acts"><button class="btn" data-f="submit">Send answer${qs.length > 1 ? 's' : ''}</button><button class="btn ghost" data-f="esc" title="Dismiss the question (Esc)">Skip</button><button class="btn ghost" data-f="term">⌨ Terminal</button><span class="qf-state"></span></div></div>`;
}

function planOpts(lines) {
  const opts = [];
  for (const l of lines || []) { const m = l.match(/^\s*(?:[❯>]\s*)?(\d)\.\s+(.+?)\s*$/); if (m) opts.push({ n: Number(m[1]), label: m[2] }); }
  // A wrapped option continues on the next line; good enough to show the first line.
  return opts;
}
function planHTML(ask, lines, agent) {
  const opts = planOpts(lines);
  const textOpt = opts.find((o) => TEXT_OPT.test(o.label)) || (opts.length ? { n: opts[opts.length - 1].n + 1, label: 'Tell Claude what to change', guessed: true } : null);
  const yes = opts.filter((o) => o !== textOpt);
  return `<div class="qform plan"><div class="qf-head">${esc(agent)} has a plan for you</div>
    <div class="plan-body msg-assistant">${md(ask.input.plan || '(The plan is on screen only. Open the Terminal.)')}</div>
    <div class="qf-acts">${yes.map((o, k) => `<button class="btn ${k ? 'ghost' : ''}" data-f="opt" data-n="${o.n}" title="${esc(o.label)}">${esc(o.n)}. ${esc(o.label.length > 60 ? o.label.slice(0, 59) + '…' : o.label)}</button>`).join('')}</div>
    ${textOpt ? `<div class="qf-note"><textarea rows="2" placeholder="Or tell ${esc(agent)} what to change…" data-note="${textOpt.n}"></textarea><button class="btn ghost" data-f="note">Send changes</button></div>` : ''}
    <div class="qf-acts"><button class="btn ghost" data-f="esc">Esc</button><button class="btn ghost" data-f="term">⌨ Terminal</button><span class="qf-state"></span></div></div>`;
}

function bindForm(box, sid, ask, lines) {
  // Picking "Something else" focuses its text; typing in it picks it.
  for (const t of box.querySelectorAll('.qf-text')) {
    t.oninput = () => { const r = t.closest('.qf-opt').querySelector('input[value=other]'); if (t.value.trim()) r.checked = true; };
    t.onfocus = () => { const r = t.closest('.qf-opt').querySelector('input[value=other]'); if (r.type === 'radio') r.checked = true; };
  }
  for (const b of box.querySelectorAll('[data-f]')) b.onclick = async (e) => {
    e.preventDefault();
    const f = b.dataset.f;
    if (f === 'term') { if (typeof openTerm === 'function' && current === sid) openTerm(false); else location.hash = 's=' + sid; return; }
    let body;
    if (f === 'esc') body = null;
    else if (f === 'submit') {
      const answers = ask.input.questions.map((q, i) => {
        const picked = [...box.querySelectorAll(`input[name=q${i}]:checked`)].map((x) => x.value);
        const other = picked.includes('other') ? (box.querySelector(`[data-other="${i}"]`)?.value || '').trim() : '';
        return { picks: picked.filter((v) => v !== 'other').map(Number), other };
      });
      const missing = answers.findIndex((a) => !a.picks.length && !a.other);
      if (missing >= 0) { formSay(box, `Pick something for "${ask.input.questions[missing].header || ask.input.questions[missing].question}".`, true); nudge(b); return; }
      body = { id: ask.id, answers };
    } else if (f === 'opt') body = { id: ask.id, option: Number(b.dataset.n) };
    else if (f === 'note') {
      const ta = box.querySelector('[data-note]');
      if (!ta.value.trim()) { ta.focus(); nudge(b); return; }
      body = { id: ask.id, option: Number(ta.dataset.note), text: ta.value };
    }
    const lock = `${sid}:answer`;
    box.dataset.who = f + (b.dataset.n || '');
    try {
      const r = await act(lock, () => (body ? api(`api/session/${sid}/answer`, body) : api(`api/session/${sid}/key`, { key: 'Escape' })), {
        label: 'Answering', el: b, settleMs: 9000,
        settle: () => formGone(sid, ask.id),
        onTimeout: () => formSay(box, "Sent, but the question is still up. Open the Terminal to check.", true),
      });
      if (r?.absorbed) return;
    } catch (err) { formSay(box, err.message, true); }
    finally { delete box.dataset.who; syncFormLock(box, sid); }
  };
}

/** Has the dialog for `pid` gone (answered, dismissed) according to the latest poll? */
function formGone(sid, pid) {
  if (convo?.id === sid && convo.loaded) return convo.session?.state !== 'waiting' || convo.ask?.id !== pid;
  const d = fx?.decisions.find((x) => x.id === sid && x.kind === 'prompt');
  if (fx) return !d || d.ask?.id !== pid;
  return false;
}
function syncFormLock(box, sid) {
  const lock = `${sid}:answer`, busy = Act.busy(lock), ph = Act.phase(lock);
  box.classList.toggle('answering', busy);
  for (const b of box.querySelectorAll('button[data-f]:not([data-f=term])')) {
    b.disabled = busy;
    b.classList.remove('is-traversing', 'is-settling');
    if (busy && box.dataset.who === b.dataset.f + (b.dataset.n || '')) b.classList.add('is-' + (ph || 'traversing'));
  }
  const st = box.querySelector('.qf-state');
  if (st && busy) st.textContent = ph === 'settling' ? 'Sent · waiting for Claude Code…' : 'Answering…';
  else if (st && !st.classList.contains('err')) st.textContent = '';
}
function formSay(box, msg, err) {
  const st = box.querySelector('.qf-state'); if (!st) return;
  st.textContent = msg; st.classList.toggle('err', !!err);
  clearTimeout(st._t); st._t = setTimeout(() => { st.textContent = ''; st.classList.remove('err'); }, 7000);
}
