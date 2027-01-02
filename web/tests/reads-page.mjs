// A page with a channel and a thread in it whose reads wait as long as the test wants: what reads.test.mjs and
// reads-live.test.mjs have in common. web/app.js with a mocked Supabase client, and as in threads.test.mjs a simple layout.
import { checks, hub, loadPage, NO_WORK, opening, openWindow, supabase } from "./page.mjs";
export const { check, done } = checks();
// The page's own timers. due: those that end within a moment, by which it puts together what comes together. later: what it
// tries again after 15 seconds, which waits here until the test says that they are over.
const real = [globalThis.setTimeout, globalThis.clearTimeout], due = new Set();
let later = [];
globalThis.setTimeout = (f, ms, ...x) => {
  if (ms === 15000) { const one = { f }; later.push(one); return one; }
  const one = real[0]((...y) => { due.delete(one); f(...y); }, ms, ...x);
  if (ms > 0 && ms <= 200) due.add(one);
  return one;
};
globalThis.clearTimeout = (one) => { due.delete(one); later = later.filter((x) => x !== one); if (!Object.hasOwn(Object(one), "f")) real[1](one); };
export const wait = (ms = 0) => new Promise((r) => real[0](r, ms));
export const until = async (f) => { for (const end = Date.now() + 5000; Date.now() < end && !f(); ) await wait(5); return f(); };
// The page has done all that it does by itself: what it still waits for is an answer that the test holds back.
export const settled = async () => { do await until(() => !due.size); while ((await wait(5), due.size)); };
export const waiting = () => later.length, afterAWhile = async () => { const now = later; later = []; for (const { f } of now) f(); await settled(); };
for (const what of ["uncaughtException", "unhandledRejection"]) process.on(what, (e) => { check("nothing goes wrong", false, String(e?.stack ?? e)); process.exit(1); });
const consoleError = console.error;
console.error = (e, ...more) => { if (!["🔒", "push"].includes(e) && !String(e?.message ?? e).includes("Failed to fetch")) consoleError(e, ...more); }; // what a test lets fail, and the parts that are not loaded here
const consoleWarn = console.warn;
console.warn = (e, ...more) => { if (e !== "🔒") consoleWarn(e, ...more); };

export const WS = "ws1", U = "u1", start = Date.now() - 20 * 3600e3, time = (minute) => new Date(start + minute * 60000).toISOString();
export const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const LOBBY = id(1), ONE = id(2), TWO = id(3), ROOT = id(10), NEXT = id(11), VIEW = 600, TOP = 100, ROW = 50;
export const NOT_NOW = { error: new Error("Failed to fetch") };

// A page of its own, with the lobby open, or the channel too if it is about a thread in it. `where`: the place that is read.
export async function page(where, before = () => {}) {
  const threaded = where === "thread";
  let count = 100;
  const message = (channel_id, minute, body, more = {}) => ({ id: id(count++), workspace_id: WS, channel_id, thread_root_id: null, reply_to_id: null, idempotency_key: null, sender_kind: "agent", sender_user_id: null, sender_agent_id: "a1", type: "text", body,
    mentioned_agent_ids: [], mentioned_people: [], attachments: [], meta: {}, hop: 0, created_at: time(minute), ...more });
  const T = {
    channels: [[LOBBY, "lobby"], [ONE, "one"], [TWO, "two"]].map(([id, name]) => ({ id, name, workspace_id: WS, hop_limit: 10, archived_at: null, paused_at: null, e2e: false })),
    agents: [{ id: "a1", handle: "echo", display_name: "echo", workspace_id: WS, created_by: U }], connectors: [],
    channel_members: [LOBBY, ONE, TWO].map((channel_id) => ({ id: `${channel_id}-a1`, workspace_id: WS, kind: "agent", user_id: null, agent_id: "a1", channel_id, permission: "post" })),
    workspace_members: [{ user_id: U, workspace_id: WS, role: "owner", display_name: "Ann" }],
    messages: [message(LOBBY, 0, "in the lobby"), message(ONE, 1, "the root", { id: ROOT }), message(ONE, 2, "the next root", { id: NEXT }), message(ONE, 3, "under the next", { thread_root_id: NEXT }), message(TWO, 1, "in two")],
    workspaces: [], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], message_reactions: [],
  };
  // gates: where reads wait. asked: every read, with what it was asked by. seen: until when the database knows a thread was read.
  const P = { T, where, threaded, asked: [], rpcs: [], gates: [], seen: new Map(), noCount: false };
  P.say = (minute, body, more = {}) => { const m = message(ONE, minute, body, { thread_root_id: threaded ? ROOT : null, ...more }); T.messages.push(m); return m; };
  P.many = (n, from = 10) => Array.from({ length: n }, (_, i) => P.say(from + i, `no ${i}.`));
  P.drop = (m) => { T.messages.splice(T.messages.indexOf(m), 1); };
  P.status = (m, state = "processing") => T.message_state_log.push({ id: T.message_state_log.length + 1, message_id: m.id, channel_id: ONE, connector_id: null, state, component: "hub", attempt: 1, detail: { agent_id: "a1" }, at: m.created_at });
  P.emoji = (m, emoji = "👍") => T.message_reactions.push({ message_id: m.id, channel_id: ONE, emoji, user_id: null, agent_id: "a1", created_at: m.created_at });
  // The reads of this place: its messages, and what is asked for once they are here.
  P.messages = ({ table, by }) => table === "messages" && !by.id && by.channel_id?.eq === ONE && (threaded ? by.thread_root_id.eq === ROOT : by.thread_root_id.is === null);
  P.elsewhere = ({ table, by }) => table === "messages" && !by.id && (by.channel_id?.eq === TWO || by.thread_root_id?.eq === NEXT);
  P.rest = ({ table, by }) => table === "message_state_log" && (threaded ? by.message_id?.in.includes(ROOT) || by.message_id?.in.some((x) => T.messages.find((m) => m.id === x)?.thread_root_id === ROOT) : by.channel_id?.eq === ONE);
  // Reads that f picks wait from now on. open(answer) lets them go and holds no more; without `answer` they get the rows of when they were asked.
  P.hold = (f) => {
    const gate = { f, held: [], stop: () => { gate.f = () => false; }, open: (answer) => { gate.stop(); for (const go of gate.held) go(answer); } };
    gate.came = () => until(() => gate.held.length);
    P.gates.push(gate);
    return gate;
  };
  P.fails = (f) => { P.broken = f; };
  before(P);

  const w = openWindow();
  for (const k of ["getComputedStyle", "getSelection", "AbortController", "AbortSignal"]) globalThis[k] = w[k];
  globalThis.innerWidth = w.innerWidth = 1280;
  w.localStorage.setItem("botdle.lang", "en"); w.localStorage.setItem(`botdle.guide.${U}`, "off");
  globalThis.matchMedia = w.matchMedia = (q) => ({ matches: q.includes("reduced-motion") || q.includes("min-width"), addEventListener() {}, addListener() {} });
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  // Both lists are 600 high, and every row in them 50.
  const isList = (n) => n?.id === "messages" || n?.dataset?.part === "messages", tops = new WeakMap(), high = (n) => Math.max(VIEW, n.children.length * ROW);
  const rect = (y, height) => ({ x: 0, y, top: y, bottom: y + height, height, left: 0, right: 0, width: 0 });
  Object.defineProperties(w.HTMLElement.prototype, {
    clientHeight: { configurable: true, get() { return isList(this) ? VIEW : 0; } }, scrollHeight: { configurable: true, get() { return isList(this) ? high(this) : 0; } },
    scrollTop: { configurable: true, get() { return isList(this) ? Math.max(0, Math.min(tops.get(this) ?? 0, high(this) - VIEW)) : 0; }, set(y) { tops.set(this, y); } },
  });
  const places = new WeakMap(); // which row it is, as long as that is still so: looking for each of 200 rows takes long
  const placeOf = (li) => { const { children } = li.parentNode; if (children[places.get(li)] !== li) [...children].forEach((x, i) => places.set(x, i)); return places.get(li); };
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    if (isList(this)) return rect(TOP, VIEW);
    return isList(this.parentNode) ? rect(TOP - this.parentNode.scrollTop + placeOf(this) * ROW, ROW) : rect(0, 0);
  };

  const workspace = { id: WS, name: "W", owner_id: U };
  const counts = ({ p_channel_id: ch, p_root_ids: roots }) => P.noCount ? NOT_NOW : { data: roots.flatMap((root_id) => {
    const all = T.messages.filter((m) => m.channel_id === ch && m.thread_root_id === root_id), seen_at = P.seen.get(root_id) ?? null;
    return all.length ? [{ root_id, replies: all.length + (P.more ?? 0), last_at: all.map((m) => m.created_at).sort().at(-1), people: [], seen_at, unread: 0 }] : [];
  }) };
  const db = supabase(T, {
    read: P.answer = async (asked) => {
      P.asked.push(asked);
      const gate = P.gates.findLast((g) => g.f(asked)), broken = P.broken?.(asked);
      return gate ? new Promise((ok) => gate.held.push(ok)) : broken ? NOT_NOW : undefined;
    },
    rpc: async (fn, args) => {
      P.rpcs.push([fn, args]);
      if (fn !== "channel_threads") return { ...opening(workspace), ...NO_WORK, thread_seen: {} }[fn];
      const said = counts(args), gate = P.gates.findLast((g) => g.f({ table: fn, by: {} })); // which waits like a read of a table
      return gate && await new Promise((ok) => gate.held.push(ok)) || said;
    },
  });
  globalThis.fetch = hub(workspace);
  const app = await loadPage(db, { exports: ["S", "panes", "seenTo", "kept", "openChannel", "openThread", "closeThread", "readAgain", "readNow", "goTo", "redraw"] }), { S, panes } = app;
  w.addEventListener("botdle:message", () => { P.sounds = (P.sounds ?? 0) + 1; });
  db.auth.tell("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
  await until(() => S.shown === LOBBY && !S.filling);
  if (threaded) await app.openChannel(ONE);

  Object.assign(P, app, { w, db, $: (x) => w.document.getElementById(x) });
  P.pane = () => threaded ? [...panes].find((p) => p.thread) : S;
  P.list = () => P.pane().$("messages");
  P.rows = () => [...P.list().querySelectorAll("li[data-id]")].filter((li) => !threaded || li.dataset.id !== ROOT); // without the message a thread is about
  P.ids = () => P.rows().map((li) => li.dataset.id);
  P.li = (m) => P.list().querySelector(`[data-id="${m.id ?? m}"]`);
  P.y = (m) => P.li(m)?.getBoundingClientRect().top;
  P.scroll = (y) => { P.list().dispatchEvent(new w.Event("wheel", { bubbles: true })); P.list().scrollTop = y; P.list().dispatchEvent(new w.Event("scroll")); };
  P.end = () => P.list().scrollTop + VIEW === P.list().scrollHeight;
  P.line = () => P.list().querySelector(".unread")?.nextElementSibling?.dataset.id ?? null; // the message under the line for what is new
  P.open = () => threaded ? app.openThread(ROOT) : app.openChannel(ONE).catch(() => {});
  P.leave = () => threaded ? app.closeThread() : app.openChannel(LOBBY);
  P.again = async () => { const error = await app.readAgain(P.pane()).then(() => null, (e) => e); app.redraw(); return error; };
  P.old = (m) => app.goTo(T.messages.find((x) => x.id === m.id), false, P.pane()); // to one from further back
  P.sent = (key, more = {}) => S.outbox.push({ key, state: "sent", channel_id: ONE, thread: threaded ? ROOT : null, me: U, body: `sent ${key}`, files: [], uploaded: [], mentions: [], at: new Date().toISOString(), sentAt: Date.now() - 1000, ...more });
  // The live connection is there, and what is read for that; each channel that is opened makes a new one. tell(): what it
  // says, which of a message is all but its text. comes(): a message that is written now.
  P.live = async () => { await settled(); db.channels.findLast((c) => c.hears("messages")).status("SUBSCRIBED"); await settled(); };
  P.tell = (table, row, eventType = "INSERT") => db.tell(table, { eventType, new: table === "messages" ? { ...row, body: "" } : { ...row }, old: {}, errors: null });
  P.comes = (...x) => { const m = P.say(...x); P.tell("messages", m); return m; };
  P.step = (m, state) => { P.status(m, state); P.tell("message_state_log", T.message_state_log.at(-1)); return T.message_state_log.at(-1); };
  P.waitsFor = (m, state = "dispatched") => { const row = { id: `d-${m.id}`, workspace_id: WS, channel_id: m.channel_id, message_id: m.id, connector_id: "c1", state, attempt: 1 }; T.delivery_events.push(row); P.tell("delivery_events", row); return row; };
  P.readings = (from) => P.asked.slice(from).filter(P.messages).length; // how often this place was read since then
  P.arrived = () => P.pane().$("arrived").textContent;
  // All that a read could change, in the channel and in the threads that are open, once what was done before has settled.
  P.all = async () => { await wait(); app.redraw(); await wait(); return JSON.stringify([S.threads.size && [...S.threads], S.outbox.map((o) => o.key), [...panes].map((p) => [p.channelId, p.thread, p.shown, p.at, p.filling, p.stale, p.first, p.unread, p.total, p.rootGone, p.follow.latest, p.messages, p.log, p.reactions, p.approvals, [...p.quoted], p.$("messages").textContent, p.$("messages").scrollTop])]); };
  return P;
}
export const both = async (f) => { for (const where of ["channel", "thread"]) await f(where); };
export const of = (list) => list.map((m) => m.id).join();
// The same page with the channel a 🔒 one, and in place of the code for the keys (secret.js) one that says how each text
// is opened. Reading the list of who is in and opening texts wait for the test as the reads do, and can fail like them.
// keyless: the messages that no key is here for. opened: the texts that were opened, by the read that they came with.
export const looking = ({ table }) => table === "look", unsealing = ({ table }) => table === "unseal";
export async function sealed(before = () => {}, keys = true) {
  const P = await page("channel", (P) => {
    P.T.channels.find((c) => c.id === ONE).e2e = true;
    const { say } = P; P.say = (minute, text, more) => say(minute, "", { e2e: { s: text }, ...more });
    Object.assign(P, { keyless: new Set(), opened: [] });
    before(P);
  });
  const part = async (asked) => { const said = await P.answer(asked); if (said?.error) throw said.error; };
  P.secret = { vault: { state: "ready" }, status: () => ({ state: "ready" }), banner: () => null, panel: () => [], canShare: () => false, stop() {}, redraw() {}, rooms: {
    has: () => false, manages: () => false, roster: () => [],
    look: (ch) => part({ table: "look", by: {}, ch }),
    open: async (ch, messages) => {
      await part({ table: "unseal", by: {}, ch });
      P.opened.push(messages.map((m) => m.e2e?.s).join());
      for (const m of messages) if (m.sender_kind !== "system") Object.assign(m, !m.e2e ? { body: "", closed: "plain" } : P.keyless.has(m.id) ? { closed: "waiting" } : { body: m.e2e.s });
    },
  } };
  await P.S.secretReady;
  if (keys) P.S.secret = P.secret;
  return P;
}
