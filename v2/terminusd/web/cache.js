// Terminus 2: chats kept on this device. Every open chat's last few hundred messages live in this
// browser's (or the Mac app's) own database, so switching agents draws at once, however far away the Mini
// is; then only what's new is fetched and a small "Updating conversation…" note shows until the
// copy matches the host. Quiet chats are topped up in the background as the host reports activity.
//
// Why it can't go wrong quietly: the host's chat history only ever grows, and each entry has a permanent
// number. "Everything after number N" is always the exact difference. If the host's database is ever
// replaced its id (epoch) changes, and the copy is thrown away. Text is already redacted by the host.
'use strict';

const KEEP = 600; // events per chat; older ones load from the host as she scrolls up
const Cache = { chats: new Map(), host: null, db: null, dirty: new Set(), busy: false, at: new Map() };

const idb = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
Cache.ready = (async () => {
  try {
    const open = indexedDB.open('terminus', 1);
    open.onupgradeneeded = () => { open.result.createObjectStore('chats', { keyPath: 'chat' }); open.result.createObjectStore('kv'); };
    Cache.db = await idb(open);
    const tx = Cache.db.transaction(['chats', 'kv']);
    const [chats, host] = await Promise.all([idb(tx.objectStore('chats').getAll()), idb(tx.objectStore('kv').get('host'))]);
    for (const c of chats) if (!Cache.chats.has(c.chat)) Cache.chats.set(c.chat, c);
    Cache.host = host || null;
  } catch { /* private window or blocked storage: Terminus works as before, just without the copy */ }
})();

/** The saved copy for a session's chat, if there is one with something in it. */
function cachedChat(id, chat) {
  const r = (chat && Cache.chats.get(chat)) || [...Cache.chats.values()].find((x) => x.session?.id === id);
  return r?.events.length ? r : null;
}
/** Fold a reply from the host into the copy. more = what to remember for drawing the chat before it answers. */
function cacheMerge(chat, d, more) {
  if (!chat || !d.epoch) return;
  let r = Cache.chats.get(chat);
  if (!r || r.epoch !== d.epoch) r = { chat, epoch: d.epoch, first: d.first, events: [] };
  const last = r.events.length ? r.events[r.events.length - 1].n : 0;
  const fresh = d.events.filter((e) => e.n > last);
  if (fresh.length) r.events = r.events.concat(fresh).slice(-KEEP);
  r.first = d.first;
  if (more) Object.assign(r, more);
  Cache.chats.set(chat, r);
  if (fresh.length || !r.saved) Cache.dirty.add(chat);
}
function saveCache() {
  if (!Cache.db || !Cache.dirty.size) return;
  try {
    const st = Cache.db.transaction('chats', 'readwrite').objectStore('chats');
    for (const k of Cache.dirty) { const r = Cache.chats.get(k); if (r) { r.saved = Date.now(); st.put(r); } }
    Cache.dirty.clear();
  } catch { /* storage full: the copy in memory still works */ }
}
/** The agent list, so the sidebar is there at launch. Questions waiting for an answer aren't kept: they go stale. */
function saveHost(h) {
  if (!Cache.db || Date.now() - (saveHost.at || 0) < 20_000) return;
  saveHost.at = Date.now();
  const lean = (s) => { const { prompt, notice, bg, subagents, ...x } = s; return { ...x, subagents: [] }; };
  try { Cache.db.transaction('kv', 'readwrite').objectStore('kv').put({ ...h, sessions: h.sessions.map(lean), offline: (h.offline ?? []).map(lean) }, 'host'); } catch {}
}
function dropCache(chat) {
  if (!Cache.chats.delete(chat)) return;
  Cache.dirty.delete(chat);
  try { Cache.db?.transaction('chats', 'readwrite').objectStore('chats').delete(chat); } catch {}
}
/** After each host poll: top up any chat that moved on, one at a time, so opening it is instant. */
async function warmCache() {
  if (Cache.busy || document.hidden || !host || host.saved || offline || (current && !convo?.synced) || navigator.connection?.saveData) return;
  const open = openChats(), keep = new Set(open.map((s) => s.chat));
  for (const k of [...Cache.chats.keys()]) if (!keep.has(k)) dropCache(k); // closed chats don't stay on the device
  const s = open.find((x) => x.id !== current && x.seq && (Cache.chats.get(x.chat)?.events.at(-1)?.n ?? 0) < x.seq && Date.now() - (Cache.at.get(x.chat) || 0) > 15_000);
  if (!s) return;
  Cache.busy = true; Cache.at.set(s.chat, Date.now());
  try {
    const r = Cache.chats.get(s.chat);
    let d = await api(`api/session/${s.id}?lite=1&since=${r?.events.at(-1)?.n ?? 0}`);
    if (!d.moved) {
      if (r && r.epoch !== d.epoch) { dropCache(s.chat); d = await api(`api/session/${s.id}?lite=1`); }
      if (d.behind) Cache.at.delete(s.chat);
      cacheMerge(s.chat, d, { session: s });
    }
  } catch { /* next time */ }
  finally { Cache.busy = false; }
  setTimeout(warmCache, 50);
}
setInterval(saveCache, 10_000);
window.addEventListener('pagehide', saveCache);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveCache(); });

/** The note at the top of a chat until its copy is known to match the host. */
function renderSync() {
  const el = $('syncbar'); if (!el || !convo) return;
  const on = convo.loaded && !convo.synced;
  el.hidden = !on;
  if (on) setHTML(el, offline ? `Can't reach the host. This is the copy saved here${convo.savedAt ? ' ' + esc(ago(new Date(convo.savedAt).toISOString())) : ''}.` : '<span class="spinner"></span> Updating conversation…');
}
