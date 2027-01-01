// What is typed in one channel stays in that channel: web/app.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node drafts.test.mjs
import { checks, hub, loadPage, NO_WORK, opening, openWindow, supabase, wait as waitFor } from "./page.mjs";
const w = openWindow(), { check, done } = checks();
const wait = (ms = 60) => waitFor(ms);
URL.createObjectURL = () => "blob:x"; URL.revokeObjectURL = () => {};
// A send without an answer is only said to have failed after 3 seconds (MAY_GO in app.js); up to 6, for a slow machine.
const until = async (ok) => { for (const end = Date.now() + 6000; Date.now() < end; await wait(20)) if (ok()) return true; return false; };

const WS = "ws1", U = "u1", at = new Date().toISOString();
const bot = (id, ch, agent, body) => ({ id, workspace_id: WS, channel_id: ch, sender_kind: "agent", sender_user_id: null, sender_agent_id: agent, type: "text", body, created_at: at, hop: 1, reply_to_id: null, idempotency_key: null, attachments: [], meta: {} });
const T = {
  channels: ["general", "dev", "ops"].map((name, i) => ({ id: `ch${i + 1}`, name, workspace_id: WS, hop_limit: 10 })),
  agents: [{ id: "a1", handle: "orca", display_name: "Orca", workspace_id: WS }],
  connectors: [], workspace_members: [], workspaces: [], message_state_log: [], delivery_events: [], task_assignments: [], message_reactions: [],
  channel_members: ["ch1", "ch2"].map((c) => ({ id: `m-${c}`, kind: "agent", agent_id: "a1", channel_id: c, user_id: null, permission: "task" })),
  messages: [bot("g1", "ch1", "a1", "general says hi"), bot("d1", "ch2", "a1", "dev says hi")],
};
const inserts = [];
let sent = async () => null, read = null; // read: holds the messages of a channel back
const db = supabase(T, {
  rpc: (fn) => ({ ...opening({ id: WS, name: "W", owner_id: U }), ...NO_WORK }[fn]),
  read: async ({ table }) => { if (table === "messages" && read) await read; },
  write: async ({ row }) => { inserts.push(row); return { error: await sent() }; },
});
globalThis.fetch = hub({ id: WS, name: "W", owner_id: U });
await loadPage(db);
const ME = { access_token: "jwt", user: { id: U, email: "me@example.com" } };
db.auth.tell("INITIAL_SESSION", ME);
await wait(400);

const $ = (id) => w.document.getElementById(id);
const click = (name) => [...w.document.querySelectorAll("#channels button")].find((n) => n.textContent.includes(name)).click();
const go = async (name) => { click(name); await wait(); };
const type = (text) => { $("body").value = text; $("body").dispatchEvent(new Event("input", { bubbles: true })); };
const submit = async () => { $("composer").dispatchEvent(new Event("submit", { cancelable: true })); await wait(); };
const pick = (name) => { Object.defineProperty($("attach-input"), "files", { configurable: true, value: [new File(["abc"], name, { type: "application/pdf" })] }); $("attach-input").dispatchEvent(new Event("change")); };
const files = () => [...w.document.querySelectorAll("#attach-list .tile")].map((n) => n.title).join();
const box = () => JSON.stringify([$("body").value, files(), $("reply-to").textContent]);

// ---- typing in one, opening another ----
type("給 general 的\n  第二行 "); pick("g.pdf");
click("dev");
check("the box is empty at once, before the channel is read", $("body").value === "" && !files(), box());
await wait();
check("and stays empty in the other channel", $("body").value === "" && !files() && $("send-btn").getAttribute("aria-disabled") === "true", box());
await submit();
check("pressing send there sends nothing", !inserts.length, JSON.stringify(inserts));
type("給 dev 的"); await go("ops");
check("a third channel starts empty too", $("body").value === "", box());
await go("general");
check("back in the first: its text to the letter, and its file", $("body").value === "給 general 的\n  第二行 " && files() === "g.pdf" && $("send-btn").getAttribute("aria-disabled") === "false", box());
await go("dev");
check("back in the second: its own", $("body").value === "給 dev 的" && !files(), box());
await submit();
check("sent where it was typed", inserts.length === 1 && inserts[0].channel_id === "ch2" && inserts[0].body === "給 dev 的", JSON.stringify(inserts));
await go("general"); await go("dev");
check("what was sent does not come back", $("body").value === "", box());
await go("general");
check("sending in one leaves the draft of the other", $("body").value.startsWith("給 general 的") && files() === "g.pdf", box());
type(""); w.document.querySelector("#attach-list .x").click();
await go("dev"); await go("general");
check("a draft that was emptied stays empty", $("body").value === "" && !files(), box());

// ---- a reply ----
w.document.querySelector('[data-id="g1"] .reply-btn').click(); type("@orca 回到一半");
await go("dev");
check("a reply does not follow to another channel", $("reply-to").hidden && $("body").value === "", box());
await go("general");
check("but is there again on return, with what it answers", !$("reply-to").hidden && $("reply-to").textContent.includes("general says hi") && $("body").value === "@orca 回到一半", box());
await submit();
check("and is sent as that reply", inserts.at(-1).reply_to_id === "g1" && inserts.at(-1).channel_id === "ch1", JSON.stringify(inserts.at(-1)));

// ---- a send that fails ----
let fail; sent = () => new Promise((r) => { fail = () => r(new Error("offline")); });
type("第一則"); await submit();
w.document.querySelector('[data-id="g1"] .reply-btn').click(); type("@orca 接著打的");
await go("dev"); type("dev 的草稿"); fail(); await until(() => !$("toast").hidden && $("toast").textContent.includes("#general"));
check("a send that fails elsewhere is said, with the channel's name", !$("toast").hidden && $("toast").textContent.includes("#general"), $("toast").textContent);
check("a send that fails elsewhere leaves the draft here alone", $("body").value === "dev 的草稿", box());
await go("general");
check("what was typed there since is still there, as the reply it is", $("body").value === "@orca 接著打的" && !$("reply-to").hidden, box());
[...w.document.querySelectorAll("#messages .out-failed button")].at(-1).click(); await wait(200);
check("taken back, the failed one comes before what was typed since, without the @ of the newer reply", $("body").value === "第一則\n接著打的" && $("reply-to").hidden, box());
await go("dev");
check("the draft here is still here", $("body").value === "dev 的草稿", box());
sent = async () => null;

// ---- the name above the box ----
let give; read = new Promise((r) => { give = r; });
click("general"); await wait();
check("while a channel is still being read, the name above is the one the box sends to", $("channel-title").textContent === "# general", $("channel-title").textContent);
give(); read = null; await wait();

// ---- the open channel is deleted by someone else ----
await go("ops"); type("ops 的事");
T.channels = T.channels.filter((c) => c.name !== "ops"); db.tell("channels"); await wait(500);
check("the open channel is gone: its text does not land in the next one", $("channel-title").textContent === "# general" && $("body").value === "第一則\n接著打的", box());

// ---- signing out ----
await go("dev"); // general and dev both have a draft now
db.auth.tell("SIGNED_OUT", null); await wait();
check("signing out empties the box", $("body").value === "", box());
db.auth.tell("SIGNED_IN", { access_token: "jwt2", user: { id: "u2", email: "next@example.com" } }); await wait(400);
const left = [box()]; for (const name of ["dev", "general"]) { await go(name); left.push(box()); }
check("the next person finds no draft in any channel", !$("app").hidden && left.every((x) => x === '["","",""]'), left.join(" "));

done();
