// How a channel and a thread are read: which messages are asked for, what shows first, which of two reads counts, and what
// a read leaves as it was. What both do is checked with the same words for each of them; where they differ, the check says
// which one it is about. web/app.js with a mocked Supabase client whose answers come when the test lets them, and as in
// threads.test.mjs a simple layout.
//   cd web/tests && npm install jsdom@25 && node reads.test.mjs
import { checks, hub, loadPage, NO_WORK, opening, openWindow, supabase } from "./page.mjs";
const { check, done } = checks();
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (const end = Date.now() + 5000; Date.now() < end && !f(); ) await wait(5); return f(); };
for (const what of ["uncaughtException", "unhandledRejection"]) process.on(what, (e) => { check("nothing goes wrong", false, String(e?.stack ?? e)); process.exit(1); });
const consoleError = console.error;
console.error = (e, ...more) => { if (!["🔒", "push"].includes(e) && !String(e?.message ?? e).includes("Failed to fetch")) consoleError(e, ...more); }; // what a test lets fail, and the parts that are not loaded here

const WS = "ws1", U = "u1", start = Date.now() - 20 * 3600e3, time = (minute) => new Date(start + minute * 60000).toISOString();
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const LOBBY = id(1), ONE = id(2), TWO = id(3), ROOT = id(10), NEXT = id(11), VIEW = 600, TOP = 100, ROW = 50;
const NOT_NOW = { error: new Error("Failed to fetch") };

// A page of its own, with the lobby open, or the channel too if it is about a thread in it. `where`: the place that is read.
async function page(where, before = () => {}) {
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
  const P = { T, where, threaded, asked: [], gates: [], seen: new Map(), noCount: false };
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
    read: async (asked) => {
      P.asked.push(asked);
      const gate = P.gates.findLast((g) => g.f(asked)), broken = P.broken?.(asked);
      return gate ? new Promise((ok) => gate.held.push(ok)) : broken ? NOT_NOW : undefined;
    },
    rpc: (fn, args) => fn === "channel_threads" ? counts(args) : { ...opening(workspace), ...NO_WORK, thread_seen: {} }[fn],
  });
  globalThis.fetch = hub(workspace);
  const app = await loadPage(db, { exports: ["S", "panes", "seenTo", "kept", "openChannel", "openThread", "closeThread", "readAgain", "readNow", "goTo", "redraw"] }), { S, panes } = app;
  w.addEventListener("botdle:message", () => { P.sounds = (P.sounds ?? 0) + 1; });
  db.auth.tell("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
  await until(() => S.shown === LOBBY && !S.filling);
  if (threaded) await app.openChannel(ONE);

  Object.assign(P, app, { w, $: (x) => w.document.getElementById(x) });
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
  // All that a read could change, in the channel and in the threads that are open, once what was done before has settled.
  P.all = async () => { await wait(); app.redraw(); await wait(); return JSON.stringify([S.threads.size && [...S.threads], S.outbox.map((o) => o.key), [...panes].map((p) => [p.channelId, p.thread, p.shown, p.at, p.filling, p.stale, p.first, p.unread, p.total, p.rootGone, p.follow.latest, p.messages, p.log, p.reactions, p.approvals, [...p.quoted], p.$("messages").textContent, p.$("messages").scrollTop])]); };
  return P;
}
const both = async (f) => { for (const where of ["channel", "thread"]) await f(where); };
const of = (list) => list.map((m) => m.id).join();
// How many answers it says there are: under the message in the channel, and in the thread.
const row = (P) => P.$("messages").querySelector(`[data-id="${ROOT}"] .thread-row`)?.textContent ?? "", counted = (P) => P.list().querySelector(".thread-count")?.textContent ?? "";

// ---------------------------------------------------------------------------
// which messages, and in which order
// ---------------------------------------------------------------------------
await both(async (where) => {
  const P = await page(where), { T } = P, same = where === "channel" ? [ROOT, NEXT] : [];
  const c = P.say(12, "third"), b = P.say(11, "second", { id: id(902) }), a = P.say(11, "first", { id: id(901) }), d = P.say(13, "fourth");
  await P.open();
  const want = [...same, a.id, b.id, c.id, d.id].join();
  check(`${where}: by time, and by id where that is the same`, P.ids().join() === want, P.ids());
  const rows = P.rows();
  T.messages.reverse(); await P.again();
  check(`${where}: another read, which finds them in another order, moves none of them and makes no row anew`, P.ids().join() === want && P.rows().every((li, i) => li === rows[i]), P.ids());
  const late = P.say(11, "between", { id: id(903) }); await P.again();
  check(`${where}: one that was not there yet comes in at its time`, P.ids().join() === [...same, a.id, b.id, late.id, c.id, d.id].join(), P.ids());
  P.drop(b); c.body = "third, changed"; await P.again();
  check(`${where}: one that was deleted goes, one that was changed shows it`, !P.li(b) && P.li(c).textContent.includes("third, changed"), P.ids());
});

await both(async (where) => {
  const P = await page(where, (P) => { P.most = P.many(250); }), { most } = P, n = where === "channel" ? 100 : 200;
  await P.open();
  check(where === "channel" ? "channel: the latest 100" : "thread: the latest 200, under the message it is about", P.ids().join() === of(most.slice(-n)) && (where === "channel" || P.pane().messages[0].id === ROOT), P.ids().length);
  check(`${where}: none of what was said in another place`, !P.list().textContent.includes("under the next") && P.pane().messages.every((m) => m.id === ROOT || m.thread_root_id === (P.threaded ? ROOT : null)));
  check(`${where}: it opens at the newest one`, P.end(), P.list().scrollTop);

  if (P.threaded) check("thread: more than one read gives: the number is that of the server", /^250 replies/.test(row(P)) && /^250 replies, .*200/.test(counted(P)), [row(P), counted(P)]);

  // While someone reads further up.
  P.scroll(ROW * 50); const top = P.rows()[55].dataset.id, y = P.y(top), first = most.findIndex((m) => m.id === P.ids()[0]);
  const [above] = most.splice(first + 1, 1); P.drop(above); await P.again();
  check(`${where}: further up, what is read stays where it is when one above it is deleted`, P.y(top) === y && !P.li(above), [y, P.y(top)]);
  most.push(...P.many(30, 300)); await P.again();
  check(`${where}: further up, what is read stays where it is when more come`, P.y(top) === y && P.li(most.at(-1)), [y, P.y(top)]);
  if (where === "channel") {
    check("channel: further up, the oldest one shown stays, and all since then are there", P.ids().join() === of(most.slice(first)) && P.ids().length === 129, P.ids().length);
    most.push(...P.many(100, 400)); await P.again();
    check("channel: but no more than 200", P.ids().join() === of(most.slice(-200)), P.ids().length);
  } else check("thread: further up, it is the latest 200 as ever, so the oldest ones go", P.ids().join() === of(most.slice(-200)), P.ids().length);
  P.scroll(P.list().scrollHeight); most.push(...P.many(2, 600)); await P.again();
  check(`${where}: at the newest one, those that come are followed`, P.end() && P.li(most.at(-1)), P.list().scrollTop);
  check(`${where}: and then it is the latest ${n} again`, P.ids().join() === of(most.slice(-n)), P.ids().length);

  // Around one from further back.
  P.scroll(ROW * 3); await P.old(most[60]);
  check(`${where}: gone to an older one: the 50 up to it, that one the last of them, and the 50 after it`, P.pane().at === most[60].created_at && P.ids().join() === of(most.slice(11, 111)) && (where === "channel" || P.pane().messages[0].id === ROOT), [P.pane().at, P.ids().length]);
  const at = P.pane().at, old = P.ids().join(), many = counted(P); P.sent("k1"); P.noCount = true; most.push(...P.many(1, 700)); await P.again();
  check(`${where}: read again, it is the same part, and not pulled down`, P.pane().at === at && P.ids().join() === old, [P.pane().at, P.ids().length]);
  check(`${where}: in an older part nothing that was sent is taken for deleted`, P.S.outbox.length === 1);
  if (P.threaded) check("thread: and the number stays when it can't be read", /^281 replies/.test(many) && counted(P) === many, [many, counted(P)]);
  const from = most.findIndex((m) => m.id === P.ids()[0]); P.pane().at = most.at(-20).created_at; await P.again();
  check(where === "channel" ? "channel: fewer than 50 after it: then all since the oldest one shown, at most the latest 200" : "thread: fewer than 50 after it: then the latest 200", P.pane().at === null && P.ids().join() === of(P.threaded ? most.slice(-200) : most.slice(from).slice(-200)), [P.pane().at, from, P.ids().length]);
  check(`${where}: with the latest ones it is`, !P.S.outbox.length);
});

// ---------------------------------------------------------------------------
// opened for the first time
// ---------------------------------------------------------------------------
await both(async (where) => {
  const P = await page(where), { S } = P, m = P.say(10, "a question"), asks = P.say(11, "may I", { type: "approval_request" }), quoting = P.say(12, "as said", { reply_to_id: P.T.messages[0].id });
  P.status(m, "delivered"); P.status(m); P.emoji(m); P.T.approvals.push({ id: "x", request_message_id: asks.id, action_summary: "s", payload: {}, status: "approved", decided_by: U, decided_at: time(12), approver_ids: [] });
  const first = P.hold(P.messages), rest = P.hold(P.rest), opens = P.open();
  await first.came();
  check(`${where}: before its messages are here it says that they are on their way`, P.list().querySelector(".wait") && !P.li(m) && P.pane().shown === null, P.list().textContent);
  first.open(); await rest.came();
  const now = P.pane();
  check(`${where}: the messages are there before the rest`, P.li(m) && P.li(quoting) && now.filling && now.shown === ONE && !P.list().querySelector(".wait"), P.list().textContent);
  check(`${where}: and it is at the newest one`, P.list().lastElementChild === P.li(quoting) && P.end());
  check(`${where}: how far they are is not said yet, nor told wrong`, !now.log.length && !now.approvals.length && !P.li(m).querySelector(".eyes, .chain, .reaction") && !P.li(asks).textContent.includes("Approved"), P.list().textContent);
  const row = P.li(quoting);
  rest.open(); await opens;
  check(`${where}: then the rest is there as well`, !now.filling && now.log.map((x) => x.id).join() === "1,2" && P.li(m).querySelector(".eyes, .chain") && P.li(m).querySelector(".reaction") && P.li(asks).textContent.includes("Approved"), P.list().textContent);
  check(`${where}: with the message from elsewhere that one of them answers`, now.quoted.get(P.T.messages[0].id)?.body === "in the lobby" && P.li(quoting).textContent.includes("in the lobby"), P.li(quoting).textContent);
  check(`${where}: what was there when it was opened makes no sound, and is not read out`, !P.sounds && !now.$("arrived").textContent, now.$("arrived").textContent);
  const asked = P.asked.length, says = P.say(13, "just in"); await P.again();
  check(`${where}: what a later read brings does`, P.sounds === 1 && now.$("arrived").textContent.includes("just in") && P.li(says), [P.sounds, now.$("arrived").textContent]);
  check(`${where}: and the message from elsewhere is not read a second time`, !P.asked.slice(asked).some((a) => a.by.id?.in) && now.quoted.get(P.T.messages[0].id)?.body === "in the lobby", P.asked.slice(asked).map((a) => a.table));
});

// The sign that they are on their way stays for a moment, and by then something else can be open.
await both(async (where) => {
  for (const leaves of [false, true]) {
    const P = await page(where), m = P.say(10, "there"), first = P.hold(P.messages), opens = P.open(); await first.came();
    P.pane().waitFrom = Date.now(); first.open(); await wait(20);
    const waits = P.list().querySelector(".wait") && !P.li(m);
    if (!leaves) { await opens; check(`${where}: the sign that they are on their way does not go at once again`, waits && P.li(m) && !P.list().querySelector(".wait"), P.list().textContent); continue; }
    const next = P.hold(P.elsewhere), two = P.openChannel(TWO); await next.came();
    const is = await P.all(); await opens;
    check(`${where}: another channel was opened in that moment: what was waited for changes nothing`, waits && await P.all() === is, P.$("messages").textContent);
    next.open(); await two;
  }
});
{ // A link to a thread that isn't there closes it and says so, but not when they closed it themselves in that moment.
  const P = await page("thread"); P.T.messages = P.T.messages.filter((m) => m.id !== ROOT);
  const first = P.hold(P.messages), opens = P.openThread(ROOT, null, true); await first.came();
  P.pane().waitFrom = Date.now(); first.open(); await wait(20); P.closeThread(); await opens;
  check("thread: of a link, closed in that moment: nothing is said about it any more", P.$("toast").hidden && !P.pane(), P.$("toast").textContent);
}
// Gone to one of the latest from elsewhere: what was asked for is a time, what comes is the latest.
await both(async (where) => {
  const P = await page(where), some = P.many(5), rest = P.hold(P.rest), goes = P.goTo(some[2]); await rest.came();
  const early = P.li(some[4]) && P.pane().at === null; rest.open(); await goes;
  check(`${where}: opened at one of the latest messages: the latest are there, and the rest of them`, early && P.ids().slice(-5).join() === of(some) && !P.pane().filling && P.pane().at === null && P.li(some[2]).matches(".found"), [P.pane().at, P.pane().filling]);
});

// ---------------------------------------------------------------------------
// two reads, and answers that come too late
// ---------------------------------------------------------------------------
// The first answer that is waited for is that with the messages, the second one that with the rest.
const CLOSED = "it was closed", POINTS = [["its messages", (P) => P.messages], ["the rest", (P) => P.rest]];
await both(async (where) => {
  for (const [what, which] of POINTS) {
    const P = await page(where), old = P.say(10, "from before"); P.emoji(old); await P.open();
    const slow = P.hold(which(P)), one = P.again(); await slow.came(); slow.stop();
    const m = P.say(11, "the newer read has it"); P.status(m); P.drop(old);
    const two = await P.again(), is = await P.all();
    const shows = !two && P.ids().at(-1) === m.id && !P.li(old);
    slow.open(); await one;
    check(`${where}: a read that began later and is done first counts, the older one waited for ${what}`, shows && await P.all() === is, [shows, P.ids()]);
    // The same with one that fails after all.
    const bad = P.hold(which(P)), three = P.again(); await bad.came(); bad.stop();
    await P.again(); const then = await P.all(); bad.open(NOT_NOW); await three;
    check(`${where}: the same when the older one fails in the end, at ${what}`, await P.all() === then, P.ids());
  }
});

// What a place is left by while it is read, and what may not change when the answer comes then. A message of ours that the
// late answer would take for deleted waits in the outbox.
for (const first of [true, false]) await both(async (where) => {
  const ways = where === "channel" ? [["another channel was opened", (P) => P.openChannel(TWO)]] : [[CLOSED, (P) => P.closeThread()], ["another thread was opened", (P) => P.openThread(NEXT)], ["another channel was opened", (P) => P.openChannel(TWO)]];
  const P = await page(where), m = P.say(10, "there"), { S } = P; let count = 20; P.emoji(m);
  for (const [way, go] of first ? ways : ways.slice(0, 1)) for (const [what, which] of POINTS) for (const bad of [false, true]) {
    if (S.channelId === TWO) await (where === "channel" ? P.openChannel(LOBBY) : P.openChannel(ONE));
    if (first) P.kept.delete(ONE); else await P.open(); // kept: a channel that was open before shows at once
    const late = P.say(count++, "late"); P.status(late);
    const slow = P.hold(which(P)), one = first ? P.open() : P.again(); await slow.came(); slow.stop();
    const next = P.hold(P.elsewhere), two = go(P); if (way !== CLOSED) await next.came(); // which has no answer yet either
    P.sent("k1"); const is = await P.all(); slow.open(bad ? NOT_NOW : undefined); await one; const now = await P.all();
    check(`${where}: ${way} while it was ${first ? "opened" : "read again"}: ${what} ${bad ? "could not be read, which" : "came too late and"} changes nothing`, now === is && P.$("stale-note").hidden, [is, now].map((x) => x.slice(0, 900)));
    next.open(); await two; S.outbox = []; P.closeThread();
  }
});
await both(async (where) => {
  const P = await page(where, (P) => { P.most = P.many(55); }); await P.open();
  for (const [what, which] of POINTS) for (const back of [false, true]) { // back: from that older part
    P.emoji(P.most[1]); P.say(900, "late"); // that this answer has, and what is shown not yet
    const slow = P.hold(which(P)), one = P.again(); await slow.came(); slow.stop();
    const next = P.hold(P.messages); P.pane().at = back ? null : P.most[2].created_at; const two = P.again(); await next.came(); // this has no answer yet either
    const is = await P.all(); slow.open(); await one;
    check(`${where}: ${back ? "back to the latest ones" : "gone to an older part"} while it was read: ${what} came too late and changes nothing`, await P.all() === is, [P.pane().at, P.ids().length]);
    next.open(); await two;
    check(`${where}: and then it shows ${back ? "the latest ones" : "the older part"}`, !!P.li(P.most.at(-1)) === back, P.ids().length);
  }
});

// ---------------------------------------------------------------------------
// it can't be read
// ---------------------------------------------------------------------------
const soon = (P) => Date.now() - P.S.refreshedAt >= 45000; // tick() tries again in 15 seconds
await both(async (where) => {
  const P = await page(where), m = P.say(10, "there"); P.S.refreshedAt = Date.now();
  P.fails(P.messages); await P.open();
  const button = P.list().querySelector(".empty button");
  check(`${where}: it can't be read when it is opened: it says so, with a button, and is tried again soon`, P.pane().stale && button && !P.li(m) && soon(P), P.list().textContent);
  P.fails(null); button?.click(); await until(() => P.li(m) && !P.pane().filling);
  check(`${where}: the button reads it`, P.li(m) && !P.pane().stale && !P.list().querySelector(".empty"), P.list().textContent);

  for (const [what, which] of POINTS) {
    const late = P.say(11, "late"); P.fails(which(P)); const error = await P.again();
    check(`${where}: a later read fails at ${what}: what is there stays, nothing says that it is old, and who asked is told`, error && P.li(m) && !P.li(late) && !P.pane().stale && !P.pane().filling && P.$("stale-note").hidden, [String(error), P.ids()]);
    await P.readNow(); check(`${where}: the same when everything is read`, P.li(m) && !P.li(late) && !P.pane().stale && P.$("stale-note").hidden, P.ids());
    P.fails(null); await P.again(); check(`${where}: and the next one brings what was missed`, P.li(late)); P.drop(late);
  }
});
await both(async (where) => {
  const P = await page(where), m = P.say(10, "there"); P.fails(P.messages); await P.open();
  const said = P.pane().stale; P.fails(null); await P.readNow();
  check(`${where}: it could not be read when it was opened, and is there with the next read by itself`, said && P.li(m) && !P.pane().stale && !P.list().querySelector(".empty"), [said, P.pane().stale]);
});
await both(async (where) => { // The messages came, the rest did not.
  const P = await page(where), m = P.say(10, "there"); P.S.refreshedAt = Date.now();
  P.fails(P.rest); await P.open();
  const now = P.pane();
  check(`${where}: opened, and only the rest can't be read: the messages are there, and it is tried again soon`, P.li(m) && now.shown === ONE && now.filling && soon(P) && !P.list().querySelector(".empty"), P.list().textContent);
  if (where === "channel") check("channel: a note says that it may be old", now.stale && !P.$("stale-note").hidden);
  else check("thread: nothing says so", !now.stale && P.$("stale-note").hidden);
  P.fails(null); await P.again();
  check(`${where}: until the rest was read`, !now.filling && !now.stale && P.$("stale-note").hidden);
});
await both(async (where) => { // Both are read together, and this one fails.
  const P = await page("thread"), other = where === "channel" ? "thread" : "channel"; await P.open();
  const inThread = P.say(10, "an answer"), inChannel = P.say(10, "in the channel", { thread_root_id: null });
  P.S.refreshedAt = Date.now();
  P.fails((a) => a.table === "messages" && a.by.channel_id?.eq === ONE && !a.by.id && (where === "channel" ? a.by.thread_root_id.is === null : a.by.thread_root_id.eq === ROOT));
  await P.readNow(); await until(() => (where === "channel" ? P.pane() : P.S).messages.length > 1); P.redraw();
  check(`${where}: both are read and this one fails: the ${other} has what is new, and it is tried again soon`, !!P.li(inThread) === (where === "channel") && !!P.$("messages").querySelector(`[data-id="${inChannel.id}"]`) === (where === "thread") && soon(P), [P.ids()]);
});

// Something new comes between a first read that failed at the rest and the next one. Who has touched nothing in a channel
// is taken to the line; in a thread the page stays.
await both(async (where) => {
  const P = await page(where, (P) => { P.most = P.many(40); }); await P.open(); await P.leave();
  P.fails(P.rest); await P.open(); const before = P.line();
  const news = P.many(30, 100); P.fails(null); await P.again();
  check(`${where}: opened and not read to the end, then something new: the line is over the first of it`, before === null && P.line() === news[0].id, [before, P.line()]);
  if (where === "channel") check("channel: and it is gone to", P.S.unread.on && P.y(news[0]) < TOP + 2 * ROW, [P.S.unread.on, P.y(news[0])]);
  else check("thread: it is not gone to", !P.pane().unread.on && P.y(news[0]) > TOP + 2 * ROW || P.end(), [P.pane().unread.on, P.y(news[0])]);
});

{
  const P = await page("channel", (P) => { P.most = P.many(40); }); await P.open(); await P.leave();
  const rest = P.hold(P.rest), opens = P.open(); await rest.came(); P.scroll(P.list().scrollHeight); rest.open(NOT_NOW); await opens;
  const news = P.many(30, 100); await P.again();
  check("channel: nor in a channel in which they did something before it failed", P.line() === news[0].id && !P.S.unread.on && P.end(), [P.line(), P.S.unread.on, P.y(news[0])]);
}

// ---------------------------------------------------------------------------
// the line over what is new
// ---------------------------------------------------------------------------
await both(async (where) => {
  const P = await page(where, (P) => { P.most = P.many(20); }); await P.open();
  const none = P.line(); await P.leave(); P.kept.clear(); // or the channel would show at once
  const news = P.many(20, 100), rest = P.hold(P.rest), opens = P.open(); await rest.came();
  check(`${where}: opened again: the line is over the first one that came since, and at the top, before the rest is read`, none === null && P.line() === news[0].id && P.y(news[0]) < TOP + 2 * ROW, [none, P.line(), P.y(news[0])]);
  rest.open(); await opens;
  check(`${where}: and after it`, P.line() === news[0].id && P.y(news[0]) < TOP + 2 * ROW, [P.line(), P.y(news[0])]);
  P.many(3, 200); await P.again(); P.scroll(P.list().scrollHeight); P.many(3, 300); await P.again();
  check(`${where}: later reads leave it there`, P.line() === news[0].id, P.line());
});
await both(async (where) => {
  const P = await page(where, (P) => { P.most = P.many(5); }); await P.open(); await P.leave(); await P.open();
  P.many(3, 200); await P.again();
  check(`${where}: what comes while it is open gets no line`, P.line() === null && P.end(), P.line());
});
for (const [what, server, local, over] of [["only the server knows how far it was read", 5, null, 6], ["the server knows more than this page", 12, 5, 13], ["this page knows more than the server", 5, 12, 13], ["nobody knows", null, null, null]]) {
  const P = await page("thread", (P) => { P.most = P.many(20); }), at = P.most[local];
  if (server !== null) P.seen.set(ROOT, P.most[server].created_at);
  if (at) P.seenTo.set(`${ONE}/${ROOT}`, { id: at.id, created_at: at.created_at });
  await P.open();
  check(`thread: ${what}: ${over === null ? "no line" : "the line is there"}`, P.line() === (P.most[over]?.id ?? null), P.line());
}

await both(async (where) => { // More than one read gives.
  const P = await page(where, (P) => { P.most = P.many(5); }); await P.open(); await P.leave(); P.kept.clear();
  const news = P.many(where === "channel" ? 130 : 230, 100); await P.open();
  if (where === "channel") check("channel: more than 100 new ones: all since the last one seen, the line over the first", P.line() === news[0].id && P.ids().join() === of([P.most.at(-1), ...news]), [P.line(), P.ids().length]);
  else check("thread: more than 200 new ones: the latest 200, the line over the first of those", P.line() === news[30].id && P.ids().join() === of(news.slice(30)), [P.line(), P.ids().length]);
});
{
  const P = await page("channel", (P) => { P.most = P.many(5); }); await P.open();
  const first = P.hold(P.rest), one = P.again(); await first.came(); first.stop();
  const news = P.many(1, 100), second = P.hold(P.rest), two = P.openChannel(ONE); await second.came();
  first.open(); await one; second.open(); await two;
  check("channel: pressed again while it is read: that read, which began before, does not end the look for what is new", P.line() === news[0].id, P.line());
}

// ---------------------------------------------------------------------------
// what was sent
// ---------------------------------------------------------------------------
await both(async (where) => {
  const P = await page(where), { S } = P, mine = { sender_kind: "human", sender_user_id: U, sender_agent_id: null }, keys = () => S.outbox.map((o) => o.key).join();
  const places = { channel: { thread: null }, thread: { thread: ROOT }, next: { thread: NEXT }, two: { channel_id: TWO, thread: null } };
  P.say(10, "sent here", { ...mine, idempotency_key: "here" });
  const rest = P.hold(P.rest), opens = P.open(); await until(() => P.pane()); P.sent("here", { body: "sent here" }); await rest.came();
  check(`${where}: what was sent is there once as soon as its messages are`, P.list().textContent.split("sent here").length === 2 && !keys(), P.list().textContent);
  rest.open(); await opens;
  P.say(11, "and again", { ...mine, idempotency_key: "again" }); P.sent("again", { body: "and again", sentAt: Date.now() + 5000 }); P.redraw();
  const waits = P.rows().length; await P.again();
  check(`${where}: and with a later read: the real one is in the place of it`, waits === P.rows().length && !keys(), keys());

  for (const [key, more] of Object.entries(places)) P.sent(key, more);
  P.sent("sending", { state: "sending" }); P.sent("failed", { state: "failed", why: NOT_NOW.error }); P.sent("after", { sentAt: Date.now() + 5000 });
  await P.again();
  const left = [...Object.keys(places).filter((k) => k !== where), "sending", "failed", "after"].join();
  check(`${where}: one that was sent before a read and is not in it was deleted: it goes, but none of another place, nor one on its way`, keys() === left, keys());
});

// ---------------------------------------------------------------------------
// emoji
// ---------------------------------------------------------------------------
await both(async (where) => {
  const P = await page(where), m = P.say(10, "there"); P.emoji(m); await P.open();
  P.fails((a) => a.table === "message_reactions"); const late = P.say(11, "late"), error = await P.again();
  check(`${where}: the emoji can't be read: those from before stay, and the messages come`, !error && P.li(late) && P.li(m).querySelector(".reaction"), [String(error), P.li(m).textContent]);
  P.fails(null); P.T.message_reactions = []; await P.again();
  check(`${where}: and go when a read says so`, !P.li(m).querySelector(".reaction"));
});

// ---------------------------------------------------------------------------
// only a thread: the message it is about, and how many answers there are
// ---------------------------------------------------------------------------
{
  const P = await page("thread"), root = P.T.messages.find((m) => m.id === ROOT), gone = () => P.list().textContent.includes("The original message was deleted"), m = P.say(10, "there");
  await P.open(); const before = gone(); P.drop(root); await P.again();
  check("thread: its message is gone: it says so, over the answers that are left", !before && gone() && !P.li(ROOT) && P.li(m) && P.list().firstElementChild.matches(".empty"), P.list().textContent);
  P.T.messages.push(root); await P.again();
  check("thread: and not when it can be read again", !gone() && P.li(ROOT));
  P.closeThread(); P.drop(root);
  const rest = P.hold(P.rest), opens = P.open(); await rest.came(); const early = gone(); rest.open(); await opens;
  check("thread: opened when it is gone already: the same, before the rest is there", early && gone() && P.li(m), P.list().textContent);
}
{
  const P = await page("thread"), one = P.say(10, "one"), two = P.say(11, "two"); await P.open();
  const at = [row(P), counted(P)]; P.say(12, "three"); await P.again();
  check("thread: how many there are is said in it and under the message in the channel, without reading the channel", at.every((x) => /^2 replies/.test(x)) && [row(P), counted(P)].every((x) => /^3 replies/.test(x)), [at, row(P), counted(P)]);
  P.more = 5; await P.again();
  check("thread: when all are here they are counted, whatever the server said a moment before", [row(P), counted(P)].every((x) => /^3 replies/.test(x)), [row(P), counted(P)]); P.more = 0;
  P.noCount = true; P.say(13, "four"); const error = await P.again();
  check("thread: that can't be read: the answers come, and the channel keeps its number", !error && /^4 replies/.test(counted(P)) && /^3 replies/.test(row(P)), [String(error), row(P), counted(P)]); P.noCount = false;
  P.T.messages = P.T.messages.filter((m) => m.thread_root_id !== ROOT); await P.again();
  check("thread: the last answer is deleted: nothing under the message any more", row(P) === "" && counted(P) === "" && !P.S.threads.has(ROOT) && P.S.threads.has(NEXT), [row(P), counted(P)]);
}
{
  const P = await page("channel"); await P.open();
  const has = P.S.threads.has(NEXT); P.noCount = true; const m = P.say(10, "late"), error = await P.again();
  check("channel: how many answers there are can't be read: what was known stays, and the messages come", has && !error && P.li(m) && P.S.threads.has(NEXT), [String(error), P.S.threads.size]);
}
done();
