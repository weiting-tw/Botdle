// One change is put in place without reading the channel again, and whatever doesn't fit still reads it: web/app.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node incremental.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-incremental-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
w.HTMLElement.prototype.scrollIntoView = () => {};
URL.createObjectURL = () => "blob:x"; URL.revokeObjectURL = () => {};
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", U = "u1", iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const msg = (id, x = {}) => ({ id, workspace_id: WS, channel_id: "ch1", thread_root_id: null, reply_to_id: null, sender_kind: "agent", sender_user_id: null, sender_agent_id: "a1", type: "text", body: `text of ${id}`, mentioned_agent_ids: [], attachments: [], meta: {}, hop: 1, task_due_at: null, task: null, created_at: iso(), idempotency_key: null, ...x });
const T = {
  channels: ["general", "dev"].map((name, i) => ({ id: `ch${i + 1}`, name, workspace_id: WS, hop_limit: 10 })),
  agents: [{ id: "a1", handle: "orca", display_name: "Orca", workspace_id: WS }],
  channel_members: [{ id: "m1", kind: "agent", agent_id: "a1", channel_id: "ch1" }],
  messages: [
    msg("ask", { sender_kind: "human", sender_user_id: U, sender_agent_id: null, mentioned_agent_ids: ["a1"], created_at: iso(60) }),
    msg("task", { type: "task_request", sender_kind: "human", sender_user_id: U, sender_agent_id: null, mentioned_agent_ids: ["a1"], created_at: iso(50) }),
  ],
  message_state_log: [], delivery_events: [],
};
// Every read: the table, and the ids it asked for. A read of the whole channel asks for none.
const reads = [], delays = []; let failing = false;
let flip = false; // rows that the order asked for leaves equal: the other way round, as Postgres may give them
const less = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
function from(t) {
  const test = [], keys = []; let ids = null, most = Infinity;
  const q = { then: async (ok, no) => {
    reads.push({ t, ids });
    const rows = structuredClone(T[t] ?? []).filter((r) => test.every((f) => f(r))), fail = failing;
    if (keys.length) { if (flip) rows.reverse(); rows.sort((a, b) => keys.reduce((so, [k, way]) => so || way * less(a[k], b[k]), 0)); }
    if (t === "messages" && delays.length) await wait(delays.shift());
    return Promise.resolve(fail ? { data: null, error: new Error("Failed to fetch") } : { data: rows.slice(0, most), error: null }).then(ok, no);
  } };
  q.select = () => q;
  q.limit = (n) => { most = n; return q; };
  for (const [m, ok] of [["gte", (x) => x >= 0], ["gt", (x) => x > 0], ["lte", (x) => x <= 0]]) q[m] = (k, v) => { test.push((r) => !(k in r) || ok(less(r[k], v))); return q; };
  q.order = (k, { ascending = true } = {}) => { keys.push([k, ascending ? 1 : -1]); return q; };
  q.is = (k, v) => { test.push((r) => (r[k] ?? null) === v); return q; };
  q.eq = (k, v) => { test.push((r) => !(k in r) || r[k] === v); return q; };
  q.in = (k, v) => { ids = v; test.push((r) => v.includes(r[k])); return q; };
  return q;
}
let authCb, sub;
globalThis.__mock = { createClient: () => ({
  from, rpc: async (fn) => fn === "task_list" ? { data: null, error: { code: "PGRST202" } } : { data: [], error: null }, auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => ({ error: null }) },
  channel: () => { const c = { heard: {}, on: (_e, f, cb) => { if (f.table) c.heard[f.table] = cb; return c; }, subscribe: (cb) => { c.status = cb; return c; } }; sub = c; return c; }, removeChannel: () => {},
}) };
globalThis.fetch = async () => ({ ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: U } }) });
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "/api";')
  .replace("setInterval(", "(() => {})(") + "\nexport { S, tick };");
localStorage.setItem("botdle.lang", "zh-Hant");
const { S, tick } = await import(path.join(tmp, "app.mjs"));
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait(300);
sub.status("SUBSCRIBED");
await wait(400);

const $ = (id) => w.document.getElementById(id), results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const li = (id) => w.document.querySelector(`#messages li[data-id="${id}"]`);
const count = (text) => $("messages").textContent.split(text).length - 1;
// What the event says: the row as it is stored, so without the text.
const push = (table, row, eventType = "INSERT", x = {}) => sub.heard[table]({ eventType, new: table === "messages" ? { ...row, body: "" } : row, old: {}, errors: null, ...x });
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

start(); delays.push(150); push("messages", say("slow")); await wait(80);
push("message_state_log", log("slow", "acked")); await wait(350);
check("a status that overtakes its message is kept", li("slow") && S.log.some((x) => x.message_id === "slow") && !whole(), all());

// --- two at a time, the first one's answer comes last
T.messages.unshift(msg("old1", { created_at: iso(9000), body: "old one" }), msg("old2", { created_at: iso(9000), body: "old two" }));
start(); delays.push(200, 0); push("messages", say("r1", { reply_to_id: "old1" })); await wait(90);
push("messages", say("r2", { reply_to_id: "old2" })); await wait(400);
check("both are there, and what each one answers", li("r1") && li("r2") && S.quoted.has("old1") && S.quoted.has("old2") && !whole(), [...S.quoted.keys()].join() + all());
T.messages.splice(0, 2);

// --- whatever touches more reads everything
const falls = async (name, act, ok = () => true) => { start(); act(); for (let i = 0; i < 60 && !(whole() && ok()); i++) await wait(50); await wait(400); check(name, whole() === 1 && ok(), `${whole()} ${all()}`); };
await falls("a status of a task", () => push("message_state_log", log("task", "acked")));
await falls("an answer to a task", () => push("messages", say("done", { reply_to_id: "task" })), () => li("done"));
await falls("a task", () => push("messages", say("task2", { type: "task_request" })), () => li("task2"));
await falls("a notice", () => push("messages", say("note", { type: "status", sender_kind: "system", sender_agent_id: null })));
await falls("a message that changed, such as by a reaction", () => push("messages", T.messages[0], "UPDATE"));
await falls("a message that was deleted", () => { const gone = T.messages.splice(T.messages.findIndex((m) => m.id === "two"), 1)[0]; sub.heard.messages({ eventType: "DELETE", new: {}, old: { id: gone.id }, errors: null }); }, () => !li("two"));
await falls("an event the server could not fill in", () => push("messages", say("big"), "INSERT", { errors: ["Error 413: Payload Too Large"] }), () => li("big"));
await falls("a message that isn't there when it is read", () => push("messages", msg("ghost")), () => !li("ghost"));
await falls("a message that can't be read", () => { failing = true; push("messages", say("unlucky")); const once = setInterval(() => { if (all().includes("messages(")) { failing = false; clearInterval(once); } }, 5); }, () => li("unlucky"));
await falls("one that comes while everything is about to be read", () => { push("messages", {}); push("messages", say("both")); }, () => count("text of both") === 1);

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
const reread = async () => { flip = !flip; S.refreshedAt = 0; tick(); await wait(450); };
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
T.messages = every; S.at = null; await reread();

// --- another channel meanwhile
start(); delays.push(200); push("messages", say("behind")); await wait(80);
[...w.document.querySelectorAll("#channels button")].find((b) => b.textContent.includes("dev")).click(); await wait(500);
check("a message of the channel you left is not in the next one", S.channelId === "ch2" && !li("behind") && !S.messages.some((m) => m.channel_id === "ch1"), $("messages").textContent);
sub.status("SUBSCRIBED"); await wait(400);
start(); push("messages", say("stray")); await wait(450);
check("nor one that is told late", !li("stray"));

console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
