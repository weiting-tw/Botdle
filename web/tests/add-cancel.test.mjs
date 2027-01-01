// A bot that was added and never connected can be taken back: web/app.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node add-cancel.test.mjs
import { aboutChannel, checks, hub, loadPage, NO_WORK, opening, openWindow, supabase, wait as waitFor } from "./page.mjs";
const w = openWindow(), { check, done } = checks();
const wait = (ms = 60) => waitFor(ms);
URL.createObjectURL = () => "blob:x"; URL.revokeObjectURL = () => {};
// What needs the data read again takes as long as the computer needs. When it never comes, the check after it fails.
const until = async (f, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end && !f();) await wait(20); };

const WS = "ws1", U = "u1", iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: [{ id: "a1", handle: "echo", display_name: "Echo", workspace_id: WS }],
  connectors: [{ id: "c1", agent_id: "a1", workspace_id: WS, mode: "polling", status: "connected", capabilities: [], paired_at: iso(9000), last_poll_at: iso(5), last_heartbeat_at: iso(5) }],
  channel_members: [{ id: "m1", kind: "agent", agent_id: "a1", channel_id: "ch1", workspace_id: WS, user_id: null, permission: "task" }], workspace_members: [{ workspace_id: WS, user_id: U, role: "owner" }], messages: [],
  workspaces: [], message_state_log: [], delivery_events: [], task_assignments: [], bot_permission_blocks: [], channel_briefs: [],
};
const db = supabase(T, { rpc: (fn, args) => ({ ...opening({ id: WS, name: "W", owner_id: U }), ...NO_WORK, ...aboutChannel(T, U, args) }[fn]) });
const calls = []; let refuse = null, code = null;
globalThis.fetch = hub({ id: WS, name: "W", owner_id: U }, (p, sent) => {
  calls.push([p, sent]);
  if (p === "/owner/connect") {
    const had = T.agents.find((a) => a.handle === sent.handle), agent = had ?? { id: `n${calls.length}`, handle: sent.handle, display_name: sent.display_name, workspace_id: WS };
    if (!had) T.agents.push(agent);
    code = `bdd_${calls.length}`;
    return { connect_code: code, agent, expires_at: iso(-1800), joins_existing: !!had };
  }
  if (p.endsWith("/delete")) {
    if (refuse) return [409, { message: refuse }];
    const a = T.agents.find((x) => p.includes(x.id)); T.agents = T.agents.filter((x) => x !== a);
    return { agent_id: a.id, handle: a.handle, cancelled_codes: 1 };
  }
});
await loadPage(db);
db.auth.tell("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });

const $ = (id) => w.document.getElementById(id);
const add = async (name) => { $("add-open").click(); if ($("add-code").hidden) $("pick-code").click(); $("connect-name").value = name; $("connect-handle").value = name; for (const i of w.document.querySelectorAll("#connect-channels input")) i.checked = true; code = "none yet"; $("connect-form").dispatchEvent(new Event("submit", { cancelable: true })); await until(() => $("connect-cmd").textContent.includes(code) && listed(name)); };
const deleted = () => calls.filter(([p]) => p.endsWith("/delete")).length;
const listed = (h) => [...w.document.querySelectorAll("#bots li.bot")].find((n) => n.textContent.includes(`@${h}`));
await until(() => !$("app").hidden && listed("echo"));

// --- in the middle of adding one
await add("muse");
check("once there is a code, adding the bot can be cancelled", !$("connect-cancel").hidden && $("connect-cancel").textContent === "取消新增這個 bot" && listed("muse"), $("connect-cancel").outerHTML);
$("connect-cancel").click(); await wait();
check("it asks first, and says that the code stops working", $("ask").open && $("ask-title").textContent.includes("@muse") && $("ask-text").textContent.includes("連線碼會馬上作廢") && !deleted(), $("ask-text").textContent);
$("ask-no").click(); await wait();
check("no: all stays", !deleted() && $("add-sheet").open && $("connect-cmd").textContent.includes("bdd_") && listed("muse"));
refuse = "bot @muse is still connected; revoke its connection first";
$("connect-cancel").click(); await wait(); $("ask-yes").click(); await until(() => !$("toast").hidden && $("toast").textContent.includes("刪除失敗"));
check("refused, as when it connected just then: it says so and the code stays", !$("toast").hidden && $("toast").textContent.includes("刪除失敗") && $("add-sheet").open && !$("connect-result").hidden, $("toast").textContent);
refuse = null;
$("connect-cancel").click(); await wait(); $("ask-yes").click(); await until(() => !listed("muse") && !$("add-sheet").open);
check("yes: the bot is deleted, its code is forgotten and the sheet closes", !listed("muse") && !$("add-sheet").open && !sessionStorage.getItem("botdle.connect") && $("connect-result").hidden, $("bots").textContent);
$("add-open").click(); await wait();
check("adding starts over after that", !$("add-pick").hidden && $("add-code").hidden);

// --- a code for one that was here before
await add("echo");
check("a code for a bot that was here before offers no such thing", $("connect-cancel").hidden);
$("connect-other").click(); $("add-sheet").close?.(); $("add-sheet").open = false;

// --- from the list, later
await add("jobs"); $("connect-done").click(); await wait();
listed("jobs").querySelector("button").click(); await wait(100);
const del = () => [...$("bot-body").querySelectorAll("button")].filter((b) => b.textContent === "刪除這個 bot");
check("the card of one that never connected has the button at the bottom, once", del().length === 1 && !!del()[0].closest(".danger-zone") && del()[0].closest(".danger-zone") === $("bot-page-link").lastElementChild, $("bot-body").textContent);
del()[0].click(); await wait(); $("ask-yes").click(); await until(() => !listed("jobs") && !$("bot-sheet").open);
check("deleting it there forgets its code too", !listed("jobs") && !$("bot-sheet").open && !sessionStorage.getItem("botdle.connect"), $("bots").textContent);
listed("echo").querySelector("button").click(); await wait(100);
check("a connected one has to be disconnected first, as before", !del().length);

done();
