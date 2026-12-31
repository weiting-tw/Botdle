// Emoji on messages: web/app.js with a mocked Supabase client that keeps the
// rules of the message_reactions migration.
//   cd web/tests && npm install jsdom@25 && node reactions.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-react-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", U = "u1";
const human = (id, body, ago, x = {}) => ({ id, workspace_id: WS, channel_id: "ch1", sender_kind: "human", sender_user_id: U, sender_agent_id: null, type: "text", body, created_at: iso(ago), hop: 0, reply_to_id: null, attachments: [], meta: {}, ...x });
const bot = (id, agent, body, ago, x = {}) => human(id, body, ago, { sender_kind: "agent", sender_user_id: null, sender_agent_id: agent, hop: 1, ...x });
const EVIL = `<img src=x onerror="boom()">`;
const given = (message_id, emoji, by, ago = 10, channel_id = "ch1") => ({ message_id, channel_id, emoji, user_id: by.startsWith("u") ? by : null, agent_id: by.startsWith("a") ? by : null, created_at: iso(ago) });
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "dev", workspace_id: WS, hop_limit: 10 }],
  agents: [["a1", "orca", "Orca"], ["a2", "muse", "Muse"]].map(([id, handle, display_name]) => ({ id, handle, display_name, workspace_id: WS })),
  connectors: [{ id: "c1", agent_id: "a1", workspace_id: WS, mode: "polling", status: "connected", self_status: "idle", capabilities: [], paired_at: iso(9999), last_heartbeat_at: iso(1), last_poll_at: iso(1) }],
  channel_members: ["a1", "a2"].map((a, i) => ({ id: `m${i}`, kind: "agent", agent_id: a, channel_id: "ch1" })),
  messages: [
    human("q1", "@orca 表收到了，謝謝", 500),
    bot("r1", "a2", "要我寄給大家嗎？", 490),
    { ...human("sys", "Orca joined", 480), sender_kind: "system", sender_user_id: null, type: "system", meta: { event: "bot_joined", agent_id: "a1", handle: "orca", display_name: "Orca" } },
    human("d1", "dev", 400, { channel_id: "ch2" }),
  ],
  message_state_log: [["dispatched", 499], ["delivered", 499], ["replied", 495, { no_reply: true, reaction: "👌" }]].map(([state, ago, detail], i) => ({ id: i + 1, message_id: "q1", channel_id: "ch1", connector_id: "c1", delivery_event_id: 1, state, component: "hub", attempt: 1, detail: { agent_id: "a1", ...detail }, at: iso(ago) })),
  delivery_events: [], approvals: [], task_assignments: [],
  message_reactions: [given("q1", "👌", "a1"), given("r1", "👍", "u2", 9), given("r1", "👍", "a1", 8), given("r1", EVIL, "a9", 7), given("d1", "🎉", "a1", 6, "ch2")],
};
const writes = [];
let refuse = null, missing = false, slow = 0, reads = 0;
const answer = (data, error = null) => ({ data, error });
function from(t) {
  let test = [], sort = null, max = Infinity, act = null;
  const q = { then: async (ok, no) => {
    if (t === "message_reactions") {
      if (act && slow) await wait(slow);
      if (missing) return Promise.resolve(answer(null, Object.assign(new Error("Could not find the table 'public.message_reactions' in the schema cache"), { code: "PGRST205" }))).then(ok, no);
      if (refuse) return Promise.resolve(answer(null, Object.assign(new Error(refuse.message), { code: refuse.code }))).then(ok, no);
      if (act?.row) {
        writes.push(["insert", act.row]);
        if (T[t].some((r) => ["message_id", "emoji", "user_id"].every((k) => r[k] === act.row[k]))) return Promise.resolve(answer(null, Object.assign(new Error("duplicate key"), { code: "23505" }))).then(ok, no);
        T[t].push({ ...given(act.row.message_id, act.row.emoji, act.row.user_id, 0), channel_id: T.messages.find((m) => m.id === act.row.message_id).channel_id });
        return Promise.resolve(answer(null)).then(ok, no);
      }
      if (act) { writes.push(["delete"]); T[t] = T[t].filter((r) => !(r.user_id === U && test.every((f) => f(r)))); return Promise.resolve(answer(null)).then(ok, no); }
      reads++;
    }
    let rows = structuredClone(T[t] ?? []).filter((r) => test.every((f) => f(r)));
    if (sort) rows.sort((a, b) => (a[sort[0]] < b[sort[0]] ? -1 : a[sort[0]] > b[sort[0]] ? 1 : 0) * (sort[1] ? 1 : -1));
    return Promise.resolve(answer(rows.slice(0, max))).then(ok, no);
  } };
  const has = (k, f) => (r) => !(k in r) || f(r[k]);
  Object.assign(q, { select: () => q, is: (k, v) => { test.push((r) => (r[k] ?? null) === v); return q; }, eq: (k, v) => { test.push(has(k, (x) => x === v)); return q; }, in: (k, v) => { test.push(has(k, (x) => v.includes(x))); return q; },
    gte: (k, v) => { test.push(has(k, (x) => x >= v)); return q; }, gt: (k, v) => { test.push(has(k, (x) => x > v)); return q; }, lte: (k, v) => { test.push(has(k, (x) => x <= v)); return q; },
    order: (k, { ascending = true } = {}) => { sort = [k, ascending]; return q; }, limit: (n) => { max = n; return q; },
    insert: (row) => { act = { row }; return q; }, delete: () => { act = {}; return q; } });
  return q;
}
let authCb;
const subs = [];
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => answer([]),
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => { const c = { on: (_, f, fn) => { subs.push([f, fn]); return c; }, subscribe: () => c }; return c; },
  removeChannel: () => {},
}) };
let owner = U, hubRefuses = null, hubSlow = 0; // for approval requests
const decisions = [];
globalThis.fetch = async (url, init) => {
  if (!url.endsWith("/decide")) return { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: owner } }) };
  decisions.push([url.split("/").at(-2), JSON.parse(init.body)]);
  await wait(hubSlow || 30);
  return hubRefuses ? { ok: false, status: 409, json: async () => ({ message: hubRefuses }) } : { ok: true, json: async () => ({}) };
};
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "(() => {})(");
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait(400);

const $ = (id) => w.document.getElementById(id);
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const li = (id) => $("messages").querySelector(`[data-id="${id}"]`);
const chips = (id) => [...li(id).querySelectorAll("[data-emoji]")].map((b) => `${b.textContent}${b.getAttribute("aria-pressed") === "true" ? "*" : ""}`);
const chip = (id, emoji) => [...li(id).querySelectorAll("[data-emoji]")].find((b) => b.textContent.startsWith(emoji));
const open = (id) => li(id).querySelector(".react-btn").click();
const pick = async (emoji) => { [...$("emoji-pick").children].find((b) => b.textContent === emoji).click(); await wait(60); };
const key = (k) => w.document.activeElement.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));

// ---- seeing them ----
check("a bot's emoji shows on the message, with its name", chips("q1").join() === "👀@orca,👌@orca", chips("q1").join());
check("everyone who gave the same one is named, in one chip", chips("r1")[0] === "👍成員、@orca", chips("r1").join("|"));
check("what is stored goes in as text, never as HTML", chips("r1")[1]?.startsWith(EVIL) && !li("r1").querySelector("img"));
check("one from another channel isn't mixed in", !$("messages").textContent.includes("🎉"));
check("the chain says that the bot has seen it, and opened, that it answered with an emoji", li("q1").querySelector(".eyes-open").getAttribute("aria-label") === "看細節：@orca 看過了" && li("q1").querySelector(".eyes-all .hint").textContent.includes("按了 👌，沒有另外回覆"), li("q1").textContent);
check("every message has the button, a notice has not", li("q1").querySelector(".react-btn") && li("r1").querySelector(".react-btn") && !$("messages").querySelector(".notice-line .react-btn"));

const changed = async (id) => { subs.filter(([f]) => f.table === "messages").at(-1)[1]({ eventType: "UPDATE", new: { id } }); await wait(400); };

// ---- one 👀, for the bots that have the message and for everyone who pressed it ----
{
  const all = () => li("q1").querySelectorAll(".acts .emoji").values().filter((n) => n.textContent.startsWith("👀")).toArray().length, arrow = () => li("q1").querySelector(".eyes-open"), about = () => li("q1").querySelector(".eyes-all");
  const sent = () => writes.map(([what, row]) => row ? `${what} ${row.emoji}` : what).join(), ours = () => T.message_reactions.filter((r) => r.message_id === "q1").map((r) => `${r.emoji}${r.user_id ?? r.agent_id}`).join();
  const before = ours();
  arrow().click(); await wait(60);
  check("the arrow shows how the bots are doing, and stores nothing", !writes.length && !about().hidden && chips("q1").join() === "👀@orca,👌@orca", JSON.stringify(writes));
  arrow().click(); chip("q1", "👀").focus(); chip("q1", "👀").click(); await wait(20);
  check("the names add one's own to the same 👀, at once, in the blue frame, and the arrow stays", chips("q1").join() === "👀你、@orca*,👌@orca" && li("q1").querySelector(".eyes").classList.contains("mine") && all() === 1 && !!arrow() && about().hidden, chips("q1"));
  await wait(400);
  check("and it is stored, with the keyboard still on it", sent() === "insert 👀" && w.document.activeElement === chip("q1", "👀") && chip("q1", "👀").title === "收回我的", [sent(), w.document.activeElement.outerHTML.slice(0, 90)]);
  chip("q1", "👀").click(); await wait(400);
  check("again, and only one's own is gone", sent() === "insert 👀,delete" && chips("q1").join() === "👀@orca,👌@orca" && ours() === before && !li("q1").querySelector(".eyes.mine"), [sent(), ours()]);
  open("q1"); await pick("👀"); await wait(400);
  check("picked from the list it is in the same one", chips("q1").join() === "👀你、@orca*,👌@orca" && all() === 1, chips("q1"));
  // One that was stored in another form is the same emoji, and what is taken back is what was stored.
  T.message_reactions.find((r) => r.message_id === "q1" && r.user_id === U).emoji = "👀\uFE0F"; await changed("q1");
  check("also when it was written in another form", chips("q1").join() === "👀你、@orca*,👌@orca" && all() === 1, chips("q1"));
  refuse = { code: "42501", message: "no" }; slow = 60; chip("q1", "👀").click(); await wait(20); const gone = chips("q1").join(); await wait(100);
  check("taking it back is refused: it is there again", gone === "👀@orca,👌@orca" && chips("q1")[0] === "👀你、@orca*", chips("q1"));
  refuse = null; slow = 0; await wait(400); chip("q1", "👀").click(); await wait(400);
  check("and it goes from the database too", ours() === before && chips("q1").join() === "👀@orca,👌@orca", [ours(), chips("q1")]);
  writes.length = 0;
}

// ---- adding and taking back ----
open("r1");
check("the button opens the emoji to pick from, 👌 first", !$("emoji-pick").hidden && $("emoji-pick").children.length === 8 && $("emoji-pick").firstChild.textContent === "👌" && w.document.activeElement === $("emoji-pick").firstChild);
check("the button says that they are open", li("r1").querySelector(".react-btn").getAttribute("aria-expanded") === "true" && li("q1").querySelector(".react-btn").getAttribute("aria-expanded") === "false");
key("ArrowRight");
check("the arrow keys move along them", w.document.activeElement === $("emoji-pick").children[1]);
key("Escape");
check("Esc closes them", $("emoji-pick").hidden && li("r1").querySelector(".react-btn").getAttribute("aria-expanded") === "false" && w.document.activeElement === li("r1").querySelector(".react-btn"));
open("r1"); await pick("🎉");
check("the row is drawn anew with it, and the keyboard is still at the button", chips("r1").includes("🎉你*") && w.document.activeElement === li("r1").querySelector(".react-btn"));
await wait(400); chip("r1", "🎉").click(); await wait(400); writes.length = 0;
open("r1"); open("r1");
check("so does the button itself", $("emoji-pick").hidden);
open("r1"); li("q1").dispatchEvent(new w.Event("pointerdown", { bubbles: true }));
check("and pressing somewhere else", $("emoji-pick").hidden);
slow = 150;
open("r1"); [...$("emoji-pick").children][0].click(); await wait(20);
check("a picked one shows at once", chips("r1").includes("👌你*") && !writes.length && $("emoji-pick").hidden, chips("r1").join("|"));
chip("r1", "👌").click(); await wait(300); slow = 0;
check("a second press before the first is through does nothing", writes.length === 1 && writes[0][0] === "insert" && JSON.stringify(writes[0][1]) === JSON.stringify({ message_id: "r1", emoji: "👌", user_id: U }), JSON.stringify(writes));
await wait(300);
check("and it is still there after reading again", chips("r1").includes("👌你*"), chips("r1").join("|"));
check("no message is sent for it", T.messages.length === 4 && $("body").value === "" && $("reply-to").hidden);
chip("r1", "👌").click(); await wait(400);
check("pressing it again takes it back", !chip("r1", "👌") && writes.at(-1)[0] === "delete" && !T.message_reactions.some((r) => r.user_id === U));
chip("r1", "👍").click(); await wait(400);
check("pressing someone else's adds yours", chips("r1")[0] === "👍成員、@orca、你*", chips("r1").join("|"));
chip("r1", "👍").click(); await wait(400);
check("and again leaves theirs", chips("r1")[0] === "👍成員、@orca" && T.message_reactions.filter((r) => r.message_id === "r1" && r.emoji === "👍").length === 2, chips("r1").join("|"));

// ---- live, and going wrong ----
const rowQ = li("q1"), rowR = li("r1");
T.message_reactions.push(given("q1", "🎉", "a2", 0));
check("nothing subscribes to the new table", !subs.some(([f]) => f.table === "message_reactions"));
subs.filter(([f]) => f.table === "messages").at(-1)[1]({ eventType: "UPDATE", new: { id: "q1" } }); await wait(400);
check("one from elsewhere shows when its message changes", chips("q1").join() === "👀@orca,👌@orca,🎉@muse", chips("q1").join());
check("only its row is drawn again, the others stay as they are", li("q1") !== rowQ && li("r1") === rowR);
rowR.querySelector(".react-btn").click(); await pick("🙏"); await wait(400);
check("a row that stayed still takes one", chips("r1").includes("🙏你*") && li("q1").isConnected, chips("r1").join("|"));
chip("r1", "🙏").click(); await wait(400);
T.message_reactions = T.message_reactions.filter((r) => r.message_id !== "r1" || r.agent_id !== "a1");
subs.filter(([f]) => f.table === "messages").at(-1)[1]({ eventType: "UPDATE", new: { id: "r1" } }); await wait(400);
check("one taken back elsewhere goes, and the name with it", chips("r1")[0] === "👍成員" && !chip("r1", "🙏"), chips("r1").join("|"));
refuse = { code: "42501", message: 'new row violates row-level security policy for table "message_reactions"' };
open("q1"); await pick("👍"); await wait(50);
check("refused: it goes away again, with the reason", !chip("q1", "👍") && $("toast").textContent.includes("你不能在這個頻道發言"), $("toast").textContent);
await wait(300);
check("while they can't be read, the messages and what was known stay", chips("q1").join() === "👀@orca,👌@orca,🎉@muse" && li("r1"), chips("q1").join());
refuse = null;
T.message_reactions.push(given("q1", "👍", U, 0));
open("q1"); await pick("👍"); await wait(400);
check("one given on another device meanwhile is no error", chips("q1").includes("👍你*") && T.message_reactions.filter((r) => r.message_id === "q1" && r.user_id === U).length === 1, chips("q1").join());
[...$("channels").querySelectorAll("li")].find((x) => x.textContent.includes("dev")).click(); await wait(400);
check("another channel shows its own", chips("d1").join() === "🎉@orca", chips("d1").join());

// ---- the reason typed into an approval card ----
// The hub's mock leaves a decided request pending, as a read that lags would:
// what clears the reason after sending is then the page itself.
const ask = (id, ago) => bot(id, "a1", `do ${id}`, ago, { type: "approval_request" });
const request = (id) => ({ id: `id-${id}`, request_message_id: id, action_summary: null, payload: {}, status: "pending", expires_at: iso(-3600), approver_ids: [], note: null, decided_by: null, decided_at: null });
T.messages.push(ask("p1", 300), ask("p2", 290));
T.approvals.push(request("p1"), request("p2"));
const goto = async (name) => { [...$("channels").querySelectorAll("li")].find((x) => x.textContent.includes(name)).click(); await wait(400); };
const why = (id) => li(id).querySelector(".card-decide textarea");
const buttons = (id) => [...li(id).querySelectorAll(".card-decide button")];
const write = (id, text) => { why(id).value = text; why(id).dispatchEvent(new w.Event("input", { bubbles: true })); };
let extra = 0; // someone else's emoji: the row changes, so it is drawn again
const react = async (id) => { T.message_reactions.push(given(id, ["🎉", "🙏", "👀", "🚀", "❤️", "😂"][extra++], "a2", 0)); await changed(id); };
await goto("general");
write("p1", "預算內可以"); write("p2", "另一張的理由");
why("p1").focus(); why("p1").setSelectionRange(1, 4, "backward");
let box = why("p1");
await react("p1");
const sel = () => [why("p1").selectionStart, why("p1").selectionEnd, why("p1").selectionDirection].join();
check("someone's emoji draws the card again, and the reason is still there", why("p1") !== box && why("p1").value === "預算內可以", why("p1").value);
check("with the keyboard and what was selected", w.document.activeElement === why("p1") && sel() === "1,4,backward", `${w.document.activeElement.tagName} ${sel()}`);
await react("p2");
check("two cards keep their own", why("p1").value === "預算內可以" && why("p2").value === "另一張的理由", `${why("p1").value} | ${why("p2").value}`);
box = why("p1");
box.dispatchEvent(new w.Event("compositionstart"));
await react("p1");
check("while an input method writes, its row is left alone", why("p1") === box && w.document.activeElement === box);
box.dispatchEvent(new w.Event("compositionend")); await wait(60);
check("and drawn once it is done", why("p1") !== box && why("p1").value === "預算內可以" && chips("p1").length === 2 && w.document.activeElement === why("p1"), chips("p1").join("|"));
await goto("dev"); await goto("general");
check("still there after another channel and back", why("p1").value === "預算內可以" && why("p2").value === "另一張的理由", `${why("p1").value} | ${why("p2").value}`);

hubRefuses = "the hub is busy"; hubSlow = 700;
box = why("p1"); buttons("p1")[0].click();
await react("p1");
check("drawn again while it is sent, the card stays locked", why("p1") !== box && [why("p1"), ...buttons("p1")].every((x) => x.disabled));
buttons("p1")[0].click(); buttons("p1")[1].click(); await wait(500);
check("so it is sent once, with the reason", decisions.length === 1 && JSON.stringify(decisions[0]) === '["id-p1",{"decision":"approved","note":"預算內可以"}]', JSON.stringify(decisions));
check("after it fails the reason is kept and it can be tried again", why("p1").value === "預算內可以" && [why("p1"), ...buttons("p1")].every((x) => !x.disabled), why("p1").value);
await react("p1");
check("also when drawn once more", why("p1").value === "預算內可以", why("p1").value);
hubRefuses = null; hubSlow = 0;
write("p1", "改成同意"); buttons("p1")[0].click(); await wait(500);
check("sent again: the new words go", JSON.stringify(decisions.at(-1)) === '["id-p1",{"decision":"approved","note":"改成同意"}]', JSON.stringify(decisions));
await goto("dev"); await goto("general");
check("and once it is through, the reason is gone", why("p1").value === "" && why("p2").value === "另一張的理由", why("p1").value);

const p2 = T.approvals.find((a) => a.id === "id-p2");
Object.assign(p2, { status: "rejected", decided_by: "u9", decided_at: iso(0) }); await changed("p2");
check("someone else decides: no box any more", !why("p2"));
Object.assign(p2, { status: "pending", decided_by: null, decided_at: null }); await changed("p2");
check("and what was typed for it is forgotten", why("p2").value === "", why("p2").value);

write("p2", "只給第一個帳號看");
authCb("SIGNED_OUT", null);
$("messages").replaceChildren(); // the real page is loaded again here, which jsdom can't do
owner = "u2"; authCb("SIGNED_IN", { access_token: "jwt2", user: { id: "u2", email: "other@example.com" } }); await wait(400);
await goto("general");
check("the next account in the tab doesn't find it", why("p2")?.value === "", why("p2")?.value);
owner = U; authCb("SIGNED_OUT", null); $("messages").replaceChildren();
authCb("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.com" } }); await wait(400);
await goto("dev");

// ---- a database from before them ----
missing = true;
subs.filter(([f]) => f.table === "messages").at(-1)[1]({ eventType: "INSERT", new: {} }); await wait(400);
check("without the table: no button, no chips, and the page works", li("d1") && !w.document.querySelector(".react-btn, .reaction") && li("d1").querySelector(".reply-btn"));

const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
