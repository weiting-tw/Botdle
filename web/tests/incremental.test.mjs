// One change is put in place without reading the channel again, and whatever doesn't fit still reads it: web/app.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node incremental.test.mjs
import { checks, hub, loadPage, NO_WORK, opening, openWindow, supabase } from "./page.mjs";
const w = openWindow(), { check, done } = checks();
URL.createObjectURL = () => "blob:x"; URL.revokeObjectURL = () => {};
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", U = "u1", iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const msg = (id, x = {}) => ({ id, workspace_id: WS, channel_id: "ch1", thread_root_id: null, reply_to_id: null, sender_kind: "agent", sender_user_id: null, sender_agent_id: "a1", type: "text", body: `text of ${id}`, mentioned_agent_ids: [], attachments: [], meta: {}, hop: 1, task_due_at: null, task: null, created_at: iso(), idempotency_key: null, ...x });
const T = {
  channels: ["general", "dev"].map((name, i) => ({ id: `ch${i + 1}`, name, workspace_id: WS, hop_limit: 10 })),
  agents: [{ id: "a1", handle: "orca", display_name: "Orca", workspace_id: WS }],
  channel_members: [{ id: "m1", kind: "agent", agent_id: "a1", channel_id: "ch1", user_id: null, permission: "task" }],
  messages: [
    msg("ask", { sender_kind: "human", sender_user_id: U, sender_agent_id: null, mentioned_agent_ids: ["a1"], created_at: iso(60) }),
    msg("task", { type: "task_request", sender_kind: "human", sender_user_id: U, sender_agent_id: null, mentioned_agent_ids: ["a1"], created_at: iso(50) }),
  ],
  message_state_log: [], delivery_events: [], task_assignments: [], workspaces: [], workspace_members: [], connectors: [], message_reactions: [],
};
// How many answers there are under each message, and until when this person has read them.
const seen = new Map(), asks = []; let threadsFail = false;
const answers = async ({ p_channel_id: ch, p_root_ids: roots }) => {
  asks.push(roots);
  return threadsFail ? { error: new Error("Failed to fetch") } : { data: roots.flatMap((root_id) => {
    const all = T.messages.filter((m) => m.channel_id === ch && m.thread_root_id === root_id && m.sender_kind !== "system");
    return all.length ? [{ root_id, replies: all.length, last_at: all.map((m) => m.created_at).sort().at(-1), people: [], seen_at: seen.get(root_id) ?? null, unread: 0 }] : [];
  }) };
};
// Every read: the table, and the ids (or threads) it asked for. A read of the whole channel asks for none.
const reads = [], delays = []; let failing = false;
const db = supabase(T, {
  read: async ({ table: t, by }) => {
    reads.push({ t, ids: by.id?.in ?? by.id?.eq ?? by.thread_root_id?.in });
    const fail = failing;
    if (t === "messages" && delays.length) await wait(delays.shift());
    return fail ? { error: new Error("Failed to fetch") } : null;
  },
  rpc: async (fn, args) => fn === "channel_threads" ? answers(args) : fn === "task_list" ? { data: null, error: { code: "PGRST202" } } : { ...opening({ id: WS, name: "W", owner_id: U }), ...NO_WORK }[fn],
});
globalThis.fetch = hub({ id: WS, name: "W", owner_id: U });
const { S, seenTo, tick } = await loadPage(db, { exports: ["S", "seenTo"] });
const sub = () => db.channels.at(-1);
db.auth.tell("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait(300);
sub().status("SUBSCRIBED");
await wait(400);

const $ = (id) => w.document.getElementById(id);
const li = (id) => w.document.querySelector(`#messages li[data-id="${id}"]`);
const count = (text) => $("messages").textContent.split(text).length - 1;
// What the event says: the row as it is stored, so without the text.
const push = (table, row, eventType = "INSERT", x = {}) => sub().tell(table, { eventType, new: table === "messages" ? { ...row, body: "" } : row, old: {}, errors: null, ...x });
const whole = () => reads.filter((r) => r.t === "messages" && !r.ids).length; // reads of the whole channel
const all = () => reads.map((r) => r.t + (r.ids ? `(${r.ids})` : "")).join();
const say = (id, x) => { const m = msg(id, x); T.messages.push(m); return m; };
let n = 0;
const log = (message_id, state, x = {}) => { const r = { id: ++n, workspace_id: WS, channel_id: "ch1", message_id, delivery_event_id: null, connector_id: null, state, component: "hub", attempt: 1, reason_code: null, detail: { agent_id: "a1" }, at: iso(), ...x }; T.message_state_log.push(r); return r; };
const start = () => { reads.length = 0; };

// --- a message
check("it starts connected, with what was there", !S.downSince && li("ask") && li("task"), $("messages").textContent);
const above = li("ask");
start(); push("messages", say("one")); await wait(200);
check("a new message is there, with its text", count("text of one") === 1, $("messages").textContent);
check("only that message was read", all() === "messages(one)", all());
check("the ones above are the same nodes", li("ask") === above);
check("a screen reader hears it", $("arrived").textContent.includes("text of one"), $("arrived").textContent);

start(); push("messages", say("two")); push("messages", say("three")); push("messages", T.messages.at(-1)); await wait(200);
check("those that come together are read together, each is there once", all() === "messages(two,three)" && count("text of two") === 1 && count("text of three") === 1, all());

start(); const late = say("late", { created_at: iso(30) }); push("messages", late); await wait(200);
check("one that comes late stands where it belongs", li("late")?.nextElementSibling?.dataset.id === "one" || S.messages.findIndex((m) => m.id === "late") === 2, S.messages.map((m) => m.id).join());

// --- how far it is
start(); push("message_state_log", log("ask", "acked")); await wait(200);
check("a new status needs no read", !reads.length && S.log.length === 1, all());
push("message_state_log", T.message_state_log[0]); await wait(200);
check("told twice, it is there once", S.log.length === 1, S.log.length);
const waiting = { id: "d1", workspace_id: WS, channel_id: "ch1", message_id: "ask", connector_id: "c1", state: "dispatched", attempt: 1 };
start(); T.delivery_events.push(waiting); push("delivery_events", waiting); await wait(200);
check("what waits for a bot is known without a read", S.deliveries.length === 1 && !reads.length, all());
T.delivery_events.length = 0; push("delivery_events", { ...waiting, state: "acked" }, "UPDATE"); await wait(200);
check("and forgotten when it has it", S.deliveries.length === 0 && !reads.length, all());

start(); push("message_state_log", log("one", "processing", { id: 902 })); push("message_state_log", log("one", "acked", { id: 901 })); await wait(200);
check("two that come the other way round stand in their turn", S.log.slice(-2).map((x) => x.id).join() === "901,902" && !reads.length, S.log.map((x) => x.id).join());

start(); delays.push(150); push("messages", say("slow")); await wait(80);
push("message_state_log", log("slow", "acked")); await wait(350);
check("a status that overtakes its message is kept", li("slow") && S.log.some((x) => x.message_id === "slow") && !whole(), all());

// --- two at a time, the first one's answer comes last
T.messages.unshift(msg("old1", { created_at: iso(9000), body: "old one" }), msg("old2", { created_at: iso(9000), body: "old two" }));
start(); delays.push(200, 0); push("messages", say("r1", { reply_to_id: "old1" })); await wait(90);
push("messages", say("r2", { reply_to_id: "old2" })); await wait(400);
check("both are there, and what each one answers", li("r1") && li("r2") && S.quoted.has("old1") && S.quoted.has("old2") && !whole(), [...S.quoted.keys()].join() + all());
T.messages.unshift(msg("old3", { created_at: iso(9000), body: "old three" }), msg("old4", { created_at: iso(9000), body: "old four" }));
start(); delays.push(0, 250); push("messages", say("r3", { reply_to_id: "old3" })); await wait(90);
push("messages", say("r4", { reply_to_id: "old4" })); await wait(400);
check("the same when what the first one answers is still being read", li("r3") && li("r4") && S.quoted.get("old3") && S.quoted.get("old4") && !whole(), [...S.quoted.keys()].join() + all());
T.messages.splice(0, 4);

// --- one of mine, on the page before it is told
S.outbox.push({ key: "k5", state: "sent", channel_id: "ch1", me: U, body: "text of own", files: [], uploaded: [], mentions: [], at: iso(0), sentAt: Date.now() }); S.sig = ""; tick();
const before = count("text of own"), sounds = []; w.addEventListener("botdle:message", () => sounds.push($("arrived").textContent)); start();
push("messages", say("own", { sender_kind: "human", sender_user_id: U, sender_agent_id: null, idempotency_key: "k5" })); await wait(200);
check("what I sent is there once, and makes no sound", before === 1 && count("text of own") === 1 && li("own") && !S.outbox.length && !sounds.length && !whole(), [before, count("text of own"), S.outbox.length, sounds.length]);

// --- whatever touches more reads everything
const falls = async (name, act, ok = () => true) => { start(); act(); for (let i = 0; i < 60 && !(whole() && ok()); i++) await wait(50); await wait(400); check(name, whole() === 1 && ok(), `${whole()} ${all()}`); };
await falls("a status of a task", () => push("message_state_log", log("task", "acked")));
await falls("an answer to a task", () => push("messages", say("done", { reply_to_id: "task" })), () => li("done"));
await falls("a task", () => push("messages", say("task2", { type: "task_request" })), () => li("task2"));
await falls("a notice", () => push("messages", say("note", { type: "status", sender_kind: "system", sender_agent_id: null })));
await falls("a message that changed, such as by a reaction", () => push("messages", T.messages[0], "UPDATE"));
await falls("a message that was deleted", () => { const gone = T.messages.splice(T.messages.findIndex((m) => m.id === "two"), 1)[0]; sub().tell("messages", { eventType: "DELETE", new: {}, old: { id: gone.id }, errors: null }); }, () => !li("two"));
await falls("an event the server could not fill in", () => push("messages", say("big"), "INSERT", { errors: ["Error 413: Payload Too Large"] }), () => li("big"));
await falls("a message that isn't there when it is read", () => push("messages", msg("ghost")), () => !li("ghost"));
await falls("how far that one is, which never came", () => push("message_state_log", log("ghost", "acked")));
await falls("a message that can't be read", () => { failing = true; push("messages", say("unlucky")); const once = setInterval(() => { if (all().includes("messages(")) { failing = false; clearInterval(once); } }, 5); }, () => li("unlucky"));
await falls("one that is told while the connection is said to be down", () => { S.downSince = Date.now(); push("messages", say("down")); }, () => li("down") && !all().includes("messages(down)")); S.downSince = 0;
await falls("one that comes while everything is about to be read", () => { push("messages", {}); push("messages", say("both")); }, () => count("text of both") === 1);
check("and its text is not read by itself besides", !all().includes("messages(both)"), all());

// --- what no event told
T.messages.push(msg("silent")); start(); await wait(200);
check("without an event nothing is read", !reads.length && !li("silent"));
S.refreshedAt = 0; tick(); await wait(450);
check("the read once a minute finds it", li("silent") && whole() === 1, all());

// --- a bot takes a message while its text is still being read
start(); delays.push(250); const taken = say("taken"), waits = (state) => push("delivery_events", { id: "w9", message_id: "taken", channel_id: "ch1", connector_id: "k1", state, attempt: 1, workspace_id: WS }, state === "dispatched" ? "INSERT" : "UPDATE");
push("messages", taken); waits("dispatched"); await wait(100); waits("acked"); await wait(450);
check("it doesn't wait for the bot any more", li("taken") && !S.deliveries.some((x) => x.id === "w9") && !whole(), `${!!li("taken")} ${JSON.stringify(S.deliveries)} ${all()}`);

// --- what I sent, deleted before it was read
S.outbox.push({ key: "k9", state: "sent", channel_id: "ch1", me: U, body: "gone at once", files: [], uploaded: [], mentions: [], at: iso(0), sentAt: Date.now() - 5 }); S.sig = ""; tick();
const shows = () => $("messages").textContent.includes("gone at once"), was = shows();
S.refreshedAt = 0; tick(); await wait(450);
check("a message of mine that was deleted at once leaves the page too", was && !shows() && !S.outbox.length, `${was} ${shows()} ${S.outbox.length}`);

// --- several with the very same time, as one transaction writes them
// Rows that the order asked for leaves equal come the other way round each time, as Postgres may give them.
const reread = async () => { T.messages = T.messages.toReversed(); S.refreshedAt = 0; tick(); await wait(450); };
const shown = (ids) => [...w.document.querySelectorAll("#messages li[data-id]")].map((x) => x.dataset.id).filter((id) => ids.includes(id)).join();
const same = iso(), tied = ["tie-c", "tie-a", "tie-b"];
start(); for (const id of tied) { push("messages", say(id, { created_at: same })); await wait(200); }
const put = shown(tied), kept = !whole(), again = [];
for (let i = 0; i < 3; i++) { await reread(); again.push(shown(tied)); }
check("messages of the same time keep their order, put in place one by one and in every read after", kept && put === "tie-a,tie-b,tie-c" && again.every((x) => x === put), `${kept} ${put} | ${again.join(" | ")}`);
// The same in a view of older ones: 50 up to a moment, 50 after it.
const every = T.messages, at = iso(3000), then = iso(2000);
const old = Array.from({ length: 100 }, (_, i) => msg(`old-${String(i).padStart(2, "0")}`, { created_at: i < 50 ? at : then })), olds = old.map((m) => m.id);
T.messages = [...old, ...every];
S.at = at; again.length = 0;
for (let i = 0; i < 3; i++) { await reread(); again.push(shown(olds)); }
check("and so do older ones, on both sides of the moment looked at", S.at === at && again.every((x) => x === olds.join()), again.map((x) => x.slice(0, 60)).join(" | "));
// What comes then is not put under them.
start(); push("messages", say("later")); await wait(450);
check("one that comes while older ones are looked at: they are read again, and it is not among them", whole() === 2 && !all().includes("messages(later)") && !li("later") && shown(olds) === olds.join(), all());
S.at = null; await reread(); start(); delays.push(200); push("messages", say("between")); await wait(90); S.at = at; await wait(450);
check("nor one whose text was still being read when they were gone to", S.at === at && !li("between") && !S.messages.some((m) => m.id === "between") && shown(olds) === olds.join(), all());
T.messages = [...every, ...T.messages.filter((m) => ["later", "between"].includes(m.id))]; S.at = null; await reread();

// --- an answer in a thread that isn't open: the number under its message, and a sound if it calls this person
const { default: { text: WORDS } } = await import("../locales/zh-Hant.js");
const until = async (f) => { for (const end = Date.now() + 5000; Date.now() < end && !f(); ) await wait(10); return f(); };
const quiet = async () => { for (let was; was !== (was = reads.length + asks.length); ) await wait(200); }; // nothing more is asked
const person = { sender_kind: "human", sender_user_id: U, sender_agent_id: null }, rowOf = (root) => li(root)?.querySelector(".thread-row")?.textContent ?? "";
const replies = (root) => T.messages.filter((m) => m.thread_root_id === root && m.sender_kind !== "system").length, counts = (root) => rowOf(root).startsWith(`${replies(root)} `) && S.threads.get(root)?.replies === replies(root);
T.approvals = [];
let answer = 0;
const into = (root, x = {}) => say(`answer${++answer}`, { thread_root_id: root, ...x });
const begin = () => { start(); asks.length = sounds.length = 0; $("arrived").textContent = ""; };
const told = () => sounds.length === 1 && $("arrived").textContent === WORDS["thread.arrived"], silent = () => !sounds.length && !$("arrived").textContent;
// "ask" is a message of this person; the others are from the bot. They wrote in the thread of "three", and only took a decision in that of "late".
into("three", person); into("late", { ...person, type: "status" }); await reread();
for (const [name, root, x, calls] of [
  ["under a message of theirs", "ask", {}, true], ["under one of the bot", "one", {}, false], ["in a thread they wrote in", "three", {}, true], ["in one in which they only took a decision", "late", {}, false],
  ["that names them", "one", { mentioned_people: [{ id: U }] }, true], ["that names them without calling", "one", { mentioned_people: [{ id: U, quiet: true }] }, false], ["that names someone else", "one", { mentioned_people: [{ id: "u2" }] }, false],
  ["that answers a message of theirs in the channel", "one", { reply_to_id: "ask" }, true], ["that only says how far a task is, under a message of theirs", "ask", { type: "status" }, false], ["that is a notice, under a message of theirs", "ask", { meta: { event: "x" } }, false],
  ["of their own, from another device", "ask", person, false], ["of the system", "ask", { sender_kind: "system", sender_agent_id: null }, false],
]) {
  begin(); push("messages", into(root, x)); await quiet();
  check(`an answer ${name}: the number is right, and ${calls ? "it is told of once" : "nothing is told"}`, counts(root) && (calls ? told() : silent()), [rowOf(root), S.threads.get(root)?.replies, sounds.length, $("arrived").textContent]);
  check(`an answer ${name}: the channel is not read for it, and it does not stand there`, !whole() && asks.join() === root && !li(`answer${answer}`) && !$("messages").textContent.includes(`text of answer${answer}`), [all(), asks.join()]);
}
for (const [name, status, approver_ids, calls] of [["that waits for their decision", "pending", [], true], ["that waits for the decision of someone else", "pending", ["u2"], false], ["that is decided already", "approved", [], false]]) {
  begin(); const m = into("one", { type: "approval_request" }); T.approvals.push({ id: `p-${m.id}`, request_message_id: m.id, status, approver_ids, action_summary: "s", payload: {} }); push("messages", m); await quiet();
  check(`a request ${name}: ${calls ? "it is told of once" : "nothing is told"}`, counts("one") && (calls ? told() : silent()), [rowOf("one"), sounds.length]);
}
begin(); push("messages", into("ask")); push("messages", into("one")); push("messages", into("ask")); await quiet();
check("several that come together are asked for together, and told of once", asks.length === 1 && asks[0].join() === "ask,one" && counts("ask") && counts("one") && told(), [asks, sounds.length]);
for (const [name, read, undo] of [["on another device", (m) => seen.set("ask", m.created_at), () => seen.clear()], ["here, and the database does not know yet", (m) => seenTo.set("ch1/ask", { id: m.id, created_at: m.created_at }), () => seenTo.delete("ch1/ask")]]) {
  begin(); const m = into("ask"); read(m); push("messages", m); await quiet();
  check(`an answer that was read ${name}: nothing is told`, counts("ask") && silent(), [rowOf("ask"), sounds.length]);
  await wait(2); begin(); push("messages", into("ask")); await quiet(); undo();
  check(`and the next one after it that was not read: it is told of (${name})`, counts("ask") && told(), [rowOf("ask"), sounds.length]);
}
begin(); push("messages", T.messages.at(-1), "UPDATE"); await quiet();
check("an answer that changed: everything is read, and nothing is told", whole() === 1 && silent() && !asks.some((x) => x.join() === "ask"), [all(), sounds.length]);
begin(); { const gone = into("two2"); T.messages.push(msg("two2")); await reread(); const had = counts("two2"); T.messages = T.messages.filter((m) => m !== gone); begin(); push("messages", gone); await quiet();
  check("an answer that is deleted before it is looked for, the only one: nothing under the message any more, and nothing is told", had && !rowOf("two2") && !S.threads.has("two2") && silent(), [had, rowOf("two2"), sounds.length]); }

// The numbers can't be read. What is tried again after 15 seconds waits here until they are over.
{
  const real = [globalThis.setTimeout, globalThis.clearTimeout], error = console.error; let held = [];
  globalThis.setTimeout = (f, ms, ...x) => { if (ms !== 15000) return real[0](f, ms, ...x); const one = { f }; held.push(one); return one; };
  globalThis.clearTimeout = (one) => { if (held.includes(one)) held = held.filter((x) => x !== one); else real[1](one); };
  const over = async () => { const now = held; held = []; for (const { f } of now) f(); await quiet(); };
  console.error = () => {};
  const was = rowOf("ask"); begin(); threadsFail = true; push("messages", into("ask")); await quiet();
  check("the number can't be read: everything is read once, the row stays as it was, and nothing is told yet", whole() === 1 && rowOf("ask") === was && silent() && held.length === 1, [all(), rowOf("ask"), sounds.length, held.length]);
  await over();
  check("15 seconds later it still can't: one more try waits", whole() === 2 && silent() && held.length === 1, [whole(), sounds.length, held.length]);
  threadsFail = false; begin(); await over();
  check("15 seconds later it can: the number is right, it is told of once, and nothing is left to try", counts("ask") && told() && !whole() && !held.length, [rowOf("ask"), sounds.length, whole(), held.length]);
  begin(); failing = true; push("messages", into("ask")); await until(() => held.length); failing = false; await quiet();
  const first = counts("ask") && silent(); await over();
  check("whom it calls can't be looked up: the number is right at once, and it is told of once, 15 seconds later", first && told() && !held.length, [first, sounds.length, held.length]);
  console.error = error; [globalThis.setTimeout, globalThis.clearTimeout] = real;
}

// --- another channel meanwhile
start(); delays.push(200); push("messages", say("behind")); await wait(80);
[...w.document.querySelectorAll("#channels button")].find((b) => b.textContent.includes("dev")).click(); await wait(500);
check("a message of the channel you left is not in the next one", S.channelId === "ch2" && !li("behind") && !S.messages.some((m) => m.channel_id === "ch1"), $("messages").textContent);
sub().status("SUBSCRIBED"); await wait(400);
start(); push("messages", say("stray")); await wait(450);
check("nor one that is told late", !li("stray"));
begin(); push("messages", into("ask", { mentioned_people: [{ id: U }] })); await quiet();
check("nor an answer there that is told late: nothing is asked or told of it", silent() && !S.threads.has("ask") && !asks.some((x) => x.includes("ask")), [sounds.length, asks]);

done();
