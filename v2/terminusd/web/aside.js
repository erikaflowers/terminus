// Terminus 2: what Send means while an agent is working. By default a side question (/btw): Claude Code
// answers it straight away from what the agent already knows, without interrupting. The box changes colour
// to say so (yellow, or blue under a header in the Orbital skins). The pills under it switch to a real message (the agent reads it at its next step) or run a
// command that answers at once. When the agent finishes, the box is a normal message box again.
'use strict';

// Claude Code runs these straight away while it works (checked on 2.1.355); others wait their turn.
const NOW_CMDS = [['/tasks', 'What is running in the background'], ['/usage', 'Plan limits and what is using them'], ['/status', 'Version, model, account and connections'], ['/mcp', 'Connected tools and servers'], ['/help', 'Shortcuts and commands']];

/** How the next Send goes: 'side' | 'message' | 'command', or null when the agent isn't working. */
function sendMode() {
  const s = convo?.session, v = $('msg')?.value.trimStart() ?? '';
  if (/^\/btw\s+\S/.test(v)) return 'side';
  if (s?.state !== 'working' || s.restarting) return null;
  if (/^[\/!]/.test(v)) return 'command';
  if (isCodex(s) || attList().length) return 'message'; // Codex has no side questions here; and one can't open files
  return convo.sendAs || 'side';
}

function renderAsk() {
  const box = $('composer'), ta = $('msg'), pills = $('ask-pills'); if (!box || !ta || !pills || !convo) return;
  ta.disabled = viewOnly();
  if (ta.disabled) { pills.hidden = true; return; }
  const s = convo.session, working = s?.state === 'working' && !s.restarting;
  // Text she began while the agent was idle stays a message when it starts working: only an empty box turns
  // into a side question by itself.
  if (working && !convo.wasWorking && ta.value.trim() && convo.wasWorking !== undefined) convo.sendAs = convo.keepOnce = 'message';
  if (!working) { convo.sendAs = null; convo.keepOnce = null; }
  if (s) convo.wasWorking = working;
  const mode = sendMode();
  box.classList.toggle('side', mode === 'side');
  const name = (s?.agent ?? 'the agent').replace(/ \(.*\)$/, ''); // short, so it fits on a phone
  ta.placeholder = s?.state === 'offline' ? `${name} is offline` : mode === 'side' ? (phone() ? `Ask ${name}…` : `Side question for ${name}…`) : working && !phone() ? `Message ${name} (read at the next step)…` : `Message ${name}…`;
  pills.hidden = !working || isCodex(s);
  if (pills.hidden) return;
  const files = attList().length > 0;
  const html = `<span class="ask-seg"><button type="button" class="${mode === 'side' ? 'on' : ''}" data-as="side" ${files ? 'disabled title="A side question can\'t open files"' : 'title="Answered now from what the agent already knows. Doesn\'t interrupt it, and it won\'t act on it."'}>Side question</button><button type="button" class="${mode === 'message' ? 'on' : ''}" data-as="message" title="A real message: the agent reads it at its next step and acts on it (⌘↩)">Message</button></span>${NOW_CMDS.map(([c, d]) => `<button type="button" class="ask-cmd" data-run="${c}" title="${esc(d)}">${c}</button>`).join('')}`;
  if (setHTML(pills, html)) {
    for (const b of pills.querySelectorAll('[data-as]')) b.onclick = () => { convo.sendAs = b.dataset.as; convo.keepOnce = null; renderAsk(); renderSendState(); ta.focus(); };
    for (const b of pills.querySelectorAll('[data-run]')) b.onclick = () => sendCommand(b.dataset.run);
  }
}

async function askSide(text, clear) {
  const c = convo, ta = $('msg'), typed = ta.value;
  const q = text.replace(/^\s*\/btw\s+/, '').trim();
  if (c.aside) { flash('One side question at a time. The last one is still being answered.'); nudge($('send')); return; }
  saveDraftNow(); closePalette();
  try {
    const r = await act(`${c.id}:send`, () => api(`api/session/${c.id}/btw`, clear ? { text: q, clear: true } : { text: q }), { label: 'Asking', el: $('send') });
    if (r?.absorbed) return;
    c.aside = { q, at: Date.now() };
    if (convo !== c) { Drafts.set(c.id, ''); drafts[c.id] = ''; return; }
    if (ta.value === typed) ta.value = '';
    drafts[c.id] = ''; Drafts.set(c.id, ta.value); autosize();
    renderAside(); toBottom(true);
  } catch (e) { onSendError(e, text, (cl) => askSide(text, cl)); }
  finally { renderAsk(); renderSendState(); ta.focus(); }
}

/** The question being answered right now, above the box. */
function renderAside() {
  const el = $('aside-note'); if (!el || !convo) return;
  const a = convo.aside;
  el.hidden = !a;
  if (setHTML(el, a ? `<span class="spinner"></span><span class="as-t"><b>Side question</b> ${esc(a.q)}</span><button type="button" class="btn sm ghost" id="aside-stop">Stop</button>` : '') && a)
    $('aside-stop').onclick = (e) => act(`${convo.id}:aside`, () => api(`api/session/${convo.id}/key`, { key: 'Escape', aside: true }), { label: 'Stopping the side question', el: e.currentTarget }).catch((x) => flash(x.message));
}

/** A side question and its answer, in the chat. */
function asideNode(e) {
  const d = document.createElement('div');
  d.className = 'msg-aside'; d.title = clock(e.t);
  const who = esc(convo?.session?.agent ?? 'the agent');
  d.innerHTML = `<div class="as-q"><b>Side question</b> ${esc(e.q)}</div>${e.answer ? `<div class="as-a msg-assistant">${md(e.answer)}</div>` : `<div class="as-a dim">${e.stopped ? 'Stopped before it was answered.' : 'Not answered: ' + esc(e.error || 'no reason given')}</div>`}
    <div class="as-f"><span>Not part of ${who}'s conversation.</span><button type="button" class="linkish">Send it as a message</button></div>`;
  d.querySelector('button').onclick = () => {
    const ta = $('msg'); if (!ta) return;
    ta.value = ta.value.trim() ? ta.value.replace(/\s+$/, '') + '\n\n' + e.q : e.q;
    if (convo.session?.state === 'working') convo.sendAs = 'message';
    autosize(); saveDraftNow(); renderAsk(); renderSendState(); ta.focus();
  };
  return d;
}
