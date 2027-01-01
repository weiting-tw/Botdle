// A paused channel on the page: that it shows wherever channels are listed, what stands over the
// message box, what is said before a message goes out, that no new bot can be put in, and that all
// of it is gone once the channel goes on. For who runs the workspace and for a member.
// web/app.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node paused-channel.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-paused-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
w.HTMLElement.prototype.scrollIntoView = () => {};
// As in a browser, a dialog tells when it closes.
w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
w.HTMLDialogElement.prototype.close = function () { if (!this.open) return; this.open = false; this.dispatchEvent(new w.Event("close")); };
URL.createObjectURL = () => "blob:x"; URL.revokeObjectURL = () => {};
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", ME = "u1", BOSS = "u9", PAL = "u2", iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const chan = (id, name, more = {}) => ({ id, name, workspace_id: WS, hop_limit: 10, paused_at: null, daily_message_budget: null, created_by: BOSS, archived_at: null, archived_by: null, is_default: false, ...more });
const said = (id, ch, more = {}) => ({ id, workspace_id: WS, channel_id: ch, sender_kind: "agent", sender_user_id: null, sender_agent_id: "a1", type: "text", body: `${id} 說的話`, created_at: iso(600), hop: 1, reply_to_id: null, attachments: [], meta: {}, ...more });
const start = () => ({
  // The default channel has another name now, so "general" is not what makes it one.
  channels: [chan("c-dev", "dev", { paused_at: iso(300) }), chan("c-home", "lobby", { is_default: true }), chan("c-mine", "mine", { created_by: ME }), chan("c-trip", "trip")],
  agents: [{ id: "a1", handle: "orca", display_name: "Orca", workspace_id: WS, created_by: ME }, { id: "a2", handle: "finch", display_name: "Finch", workspace_id: WS, created_by: ME }],
  connectors: [{ id: "k1", agent_id: "a1", status: "connected", capabilities: [], version: "botdle-py/0.12.0", paired_at: iso(9000), last_heartbeat_at: iso(), last_poll_at: iso() }],
  workspace_members: [{ workspace_id: WS, user_id: ME, role: "member", display_name: "小安" }, { workspace_id: WS, user_id: PAL, role: "admin", display_name: "阿哲" }],
  channel_members: ["c-dev", "c-home", "c-trip"].map((c) => ({ id: `m-${c}`, kind: "agent", agent_id: "a1", channel_id: c, permission: "post" }))
    .concat({ id: "m-me", workspace_id: WS, kind: "human", user_id: ME, channel_id: "c-mine", permission: "admin" }, { id: "m-boss", workspace_id: WS, kind: "human", user_id: BOSS, channel_id: "c-dev", permission: "admin" }),
  channel_briefs: [], message_state_log: [], delivery_events: [], task_assignments: [], message_reactions: [{ channel_id: "c-trip", message_id: "t1", emoji: "👍", user_id: PAL, agent_id: null }], audit_log: [], bot_permission_blocks: [],
  approvals: [{ id: "ap1", request_message_id: "t2", action_summary: "訂車票", payload: {}, status: "pending", approver_ids: [ME], expires_at: null }],
  messages: [said("d1", "c-dev"), said("h1", "c-home"), said("t1", "c-trip"), said("t2", "c-trip", { type: "approval_request" })],
});
let T = start(), search = [], taken = null, unsent = null; // the errors of the next new channel and message
const writes = [];
function from(t) {
  const eq = []; let change = null;
  const q = { then: async (ok, no) => {
    const rows = (T[t] ?? []).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
    if (change) { writes.push([t, change]); for (const r of rows) Object.assign(r, change); }
    return Promise.resolve({ data: structuredClone(rows), error: null }).then(ok, no);
  } };
  for (const m of ["select", "gte", "is", "gt", "lte", "lt", "in", "order", "limit", "or", "not"]) q[m] = () => q;
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  q.update = (c) => { change = c; return q; };
  q.insert = (row) => { const r = { then: (ok, no) => { writes.push([t, "insert", row]); return Promise.resolve({ data: null, error: t === "channels" ? taken : t === "messages" ? unsent : null }).then(ok, no); }, select: () => r }; return r; };
  q.delete = () => { writes.push([t, "delete"]); return q; };
  return q;
}
let listening, authCb; const heard = {}, calls = [];
globalThis.__mock = { createClient: () => ({
  from, rpc: async (fn) => ({ data: fn === "search_messages" ? search : fn === "channel_usage" ? { bot_messages_today: 1 } : [], error: null }), auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => ({ error: null }) },
  channel: () => { const c = { on: (_e, f, cb) => { heard[f.table] = cb; if (f.table === "messages") listening = f.filter; return c; }, subscribe: () => c }; return c; }, removeChannel: () => {}, realtime: { setAuth: async () => {} },
}) };
globalThis.fetch = async (url, o) => {
  const p = String(url).replace("/api", ""), body = o?.body ? JSON.parse(o.body) : null, yes = (x) => ({ ok: true, json: async () => x });
  if (p === "/owner/bootstrap") return yes({ workspace: { id: WS, name: "W", owner_id: BOSS } });
  calls.push([p, body]);
  if (p === "/owner/pair/lookup") return yes({ requested_name: "Robin", requested_mode: "polling", capabilities: [], expires_at: iso(-300) });
  if (p === "/owner/connect") return yes({ connect_code: "bdd_x", agent: { id: "new", handle: body.handle, display_name: body.display_name }, expires_at: iso(-1800) });
  if (p === "/owner/workspace-invites/list") return yes({ invites: [] });
  return { ok: false, status: 404, json: async () => ({}) };
};
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "/api";')
  .replace("setInterval(", "(() => {})("));
localStorage.setItem("botdle.lang", "zh-Hant");
await import(path.join(tmp, "app.mjs"));
const { setLang } = await import(path.join(tmp, "i18n.js"));
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: "me@example.com" } });
await wait(400);

const d = w.document, $ = (id) => d.getElementById(id), results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${typeof info === "string" ? info : JSON.stringify(info) ?? ""}`}`); };
const reread = async () => { heard.channels({}); await wait(300); }; // the live connection says that something changed
const li = (id) => [...$("channels").children].find((x) => x.dataset.id === id);
const go = async (id) => { li(id).firstChild.click(); await wait(); };
const again = async (role, open, change = () => {}) => {
  for (const x of d.querySelectorAll("dialog[open]")) x.close();
  T = start(); T.workspace_members[0].role = role; change(T); say("");
  await reread(); await go(open); calls.length = writes.length = 0;
};
function say(text) { $("body").value = text; $("body").dispatchEvent(new Event("input", { bubbles: true })); }
const says = (id) => $(id) && !$(id).hidden ? $(id).textContent : "";
const box = (where, id) => $(where).querySelector(`input[value="${id}"]`);
const ticked = (where) => [...$(where).querySelectorAll("input:checked")].map((i) => i.value).join();
const dev = () => T.channels.find((c) => c.id === "c-dev");
const adds = () => [...$("channel-add").querySelectorAll(".add-bot")];

for (const role of ["owner", "member"]) {
  const runs = role === "owner";
  // ---- where channels are listed ----
  await again(role, "c-home");
  check(`${role}: the list says in words that a channel is paused, as part of its button`, li("c-dev").firstChild.textContent === "# dev 已暫停", li("c-dev").textContent);
  check(`${role}: and says nothing of the others`, li("c-home").firstChild.textContent === "# lobby", li("c-home").textContent);
  check(`${role}: no note in a channel that goes on`, !says("paused-note"));
  $("search-open").click(); await wait(20);
  check(`${role}: jumping to a channel says it as well`, $("hit-c-c-dev").textContent.includes("已暫停") && !$("hit-c-c-trip").textContent.includes("已暫停"), $("search-jumps").textContent);
  $("search-sheet").close();
  say("@orca 早");
  check(`${role}: where it isn't paused, a bot's name says nothing`, !says("all-note"), says("all-note"));

  // ---- in the channel ----
  await go("c-dev"); say("");
  check(`${role}: over the message box it says that bots get nothing and won't answer`, says("paused-note").startsWith("頻道已暫停，bot 收不到訊息，也不會回覆。") && $("paused-note").nextElementSibling === $("composer"), says("paused-note"));
  check(`${role}: ${runs ? "with a button to resume" : "told who can resume it, without a button"}`, !!$("paused-resume") === runs && says("paused-note").includes("擁有者或管理員可以恢復") === !runs, says("paused-note"));
  check(`${role}: people still write`, !$("composer").hidden && !$("body").disabled);
  say("大家早");
  check(`${role}: a message to people needs no more words`, !says("all-note"), says("all-note"));
  say("@orca 早");
  check(`${role}: a bot's name, before it is sent: that bot won't get it`, says("all-note").startsWith("@orca 收不到這則訊息") && !writes.length, says("all-note"));
  say("@all 早");
  check(`${role}: nor will @all wake anyone`, says("all-note").startsWith("@all 收不到這則訊息"), says("all-note"));
  $("composer").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true })); await wait(150);
  check(`${role}: it is sent all the same`, writes.some(([t, what, r]) => t === "messages" && what === "insert" && r.body === "@all 早"), writes);

  // ---- it goes on, by someone else: no reload ----
  say("@orca 早"); dev().paused_at = null; await reread();
  check(`${role}: resumed by someone else, all of it is gone`, !says("paused-note") && !says("all-note") && !li("c-dev").textContent.includes("已暫停") && !$("channel-sub").textContent.includes("已暫停"), [says("paused-note"), says("all-note"), li("c-dev").textContent]);
  dev().paused_at = iso(); await reread();
  check(`${role}: paused by someone else, it is back`, says("paused-note") && says("all-note").startsWith("@orca") && li("c-dev").textContent.includes("已暫停"));
}

// ---- resuming here ----
await again("owner", "c-dev"); say("@orca 早");
$("paused-resume")?.focus(); $("paused-resume")?.click(); await wait(20);
check("resuming over the message box is saved, and doesn't ask", !$("ask").open && writes[0]?.[0] === "channels" && writes[0][1].paused_at === null, writes);
check("and everything is gone at once", !says("paused-note") && !says("all-note") && !li("c-dev").textContent.includes("已暫停") && !box("connect-channels", "c-dev").disabled, li("c-dev").textContent);
check("the keyboard goes on in the message box", d.activeElement === $("body"), d.activeElement?.id);
await again("owner", "c-home");
li("c-dev").querySelector(".channel-more").click(); await wait(10); $("channel-menu").querySelector('[data-do="resume"]').click(); await wait(20);
check("resumed from the list while another channel is open: the list says so at once", !li("c-dev").textContent.includes("已暫停"), li("c-dev").textContent);
await again("owner", "c-dev", (t) => { Object.assign(t.channels.find((c) => c.id === "c-dev"), { archived_at: iso(60) }); }).catch(() => {});
$("archived-open").click(); await wait(10); $("archived-list").querySelector(".archived-name").click(); await wait(100);
check("one that is archived as well is only archived", says("archived-note") && !says("paused-note") && !$("archived-list").textContent.includes("已暫停"), says("paused-note"));

// ---- letting people in: they may go into a paused one, and see that it is ----
await again("owner", "c-home"); T.workspaces = [{ id: WS, name: "W", owner_id: BOSS }];
$("ws-open").click(); await wait(150);
const people = () => [...$("people-body").querySelectorAll('input[value="c-dev"]')].map((i) => [i.disabled, !!i.closest("label").querySelector(".pill.paused:not([hidden])")].join()).join(" ");
check("the channels a person can be let into say it, and can be picked", /^false,true( false,true)*$/.test(people()), people());
dev().paused_at = null; await reread();
check("resumed while that is open: it goes at once", /^false,false( false,false)*$/.test(people()), people());
$("settings-sheet").close();

// ---- a new bot ----
// Ticks stay from one bot to the next, and so did one on a channel paused since.
await again("owner", "c-home", (t) => { t.channels.find((c) => c.id === "c-dev").paused_at = null; });
for (const i of $("connect-channels").querySelectorAll("input")) i.checked = ["c-home", "c-dev"].includes(i.value);
await reread();
check("two channels are picked, none paused", ticked("connect-channels") === "c-dev,c-home", ticked("connect-channels"));
dev().paused_at = iso(); await reread();
$("add-open").click(); $("pick-code").click();
check("paused since: it is there, can't be picked, and isn't picked any more", box("connect-channels", "c-dev")?.disabled && ticked("connect-channels") === "c-home", ticked("connect-channels"));
check("and says why, to a screen reader too", box("connect-channels", "c-dev").parentNode.textContent.includes("已暫停") && $(box("connect-channels", "c-dev").getAttribute("aria-describedby"))?.textContent.includes("恢復後才能選"), $("connect-channels").textContent);
$("connect-name").value = "Robin"; $("connect-handle").value = "robin";
$("connect-form").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true })); await wait(150);
check("the new bot goes into the other one only", calls.find(([p]) => p === "/owner/connect")?.[1].channel_ids.join() === "c-home", calls);
calls.length = 0; T.channels.find((c) => c.id === "c-home").paused_at = iso(); await reread(); $("connect-again").click(); await wait(150);
check("another code for it keeps its channels, also when one is paused by now", calls.find(([p]) => p === "/owner/connect")?.[1].channel_ids.join() === "c-home", calls);

await again("owner", "c-dev"); sessionStorage.clear();
check("the built-in bot can't be put into this channel, and says why", $("add-hosted-echo").disabled && $("add-hosted-echo").textContent.includes("這個頻道已暫停"), $("add-hosted-echo").textContent);
dev().paused_at = null; await reread();
check("it can once the channel goes on", !$("add-hosted-echo").disabled && !$("add-hosted-echo").textContent.includes("暫停"));
dev().paused_at = iso(); await reread();
$("pair-code").value = "ABCD-EFGH"; $("pair-lookup").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true })); await wait(100);
check("a pairing code: the open channel is paused, so it is neither picked nor to be picked", box("pair-channels", "c-dev")?.disabled && ticked("pair-channels") === "" && !box("pair-channels", "c-trip").disabled, $("pair-channels").innerHTML);
calls.length = 0; $("pair-approve").click(); await wait(100);
check("approved with no channel picked: it asks for one, and sends nothing", $("pair-msg").textContent === "請至少勾一個頻道。" && !calls.some(([p]) => p === "/owner/pair/approve"), $("pair-msg").textContent);
dev().paused_at = null; await reread();
check("resumed meanwhile, it can be", !box("pair-channels", "c-dev").disabled);
T.channels.find((c) => c.id === "c-trip").paused_at = iso(); await reread();
check("and one paused meanwhile can't", box("pair-channels", "c-trip").disabled);

// ---- a bot that is here already ----
const makes = (t) => t.channel_members.push({ id: "m-dev", workspace_id: WS, kind: "human", user_id: ME, channel_id: "c-dev", permission: "admin" });
for (const [who, role, change] of [["owner", "owner", () => {}], ["a member who made the channel", "member", makes]]) {
  await again(role, "c-dev", change);
  $("channel-gear").click(); await wait(150);
  check(`${who}: bots that could join are listed, can't be added, and it says why`, adds().length === 1 && adds()[0].disabled && $(adds()[0].getAttribute("aria-describedby"))?.textContent.includes("已暫停"), $("channel-add").textContent);
  $("channel-bots").querySelector("[data-row=rows] > [data-row]").click(); await wait(150); const seat = $("bot-page-state").querySelector('[data-row="c-dev"]');
  check(`${who}: the one that is in stays, and can be taken out`, seat?.querySelector(".remove-bot")?.disabled === false && seat.querySelector("summary").textContent.includes("已暫停"), $("bot-page-state").textContent); $("bot-sheet").close();
  dev().paused_at = null; await reread();
  check(`${who}: once it goes on they can be added`, adds().length === 1 && !adds()[0].disabled && !$("others-paused"));
}
await again("member", "c-dev"); $("channel-gear").click(); await wait(150);
check("a member who doesn't manage it is offered no bot, as before", !adds().length);

// ---- a 🔒 channel: its bots come by comparing keys ----
fs.writeFileSync(path.join(tmp, "e2e.mjs"), fs.readFileSync(dir + "secret-rooms.js", "utf8").replace(/^import .*e2e.*$/gm, "").replace(/^/, "const refOf = (m) => m.id, MAY_COMPARE = [], numberOf = null;\n"));
const { roomPages } = await import(path.join(tmp, "e2e.mjs"));
const keys = { e2e_identities: [{ user_id: PAL, enc: "e", sig: "s" }], e2e_bot_keys: [{ agent_id: "a2", device: "d", enc: "e", sig: "s" }] };
let inRoom = [];
const candidates = async (paused) => { const r = await roomPages.candidates.call({ sb: { rpc: async () => ({ data: [PAL] }), from: (tb) => { const q = { select: () => q, eq: () => q, is: async () => ({ data: keys[tb] }) }; return q; } }, rooms: { roster: () => inRoom }, notInLocked: () => null,
  around: () => ({ workspace: WS, agents: [{ id: "a2" }], people: [{ user_id: PAL }], paused: () => paused }) }, "c-x"); return [r.can.map((m) => m.id).join(), r.cannot.map(([m, why]) => `${m.id} ${m.enc} ${why}`).join()]; };
check("a 🔒 channel offers its person and its bot", (await candidates(false)).join("|") === `${PAL},a2|`, await candidates(false));
check("while it is paused the bot is there with the reason, and can't be added", (await candidates(true)).join("|") === `${PAL}|a2 undefined err.channel.paused`, await candidates(true));

inRoom = [{ id: "a2", kind: "bot", device: "d0", enc: "e0", sig: "s0" }];
check("another computer of a bot that is in already can come in", (await candidates(true)).join("|") === `${PAL},a2|`, await candidates(true));
{
  const seen = [], at = (page, open, was, now) => { seen.length = 0; roomPages.pauseSeen.call({ page, room: "c-x", sheet: { open }, pausedThen: was, around: () => ({ paused: () => now }), show: (x) => seen.push(x) }); return seen.join(); };
  check("the open list of a 🔒 channel is drawn again when it is paused or goes on, and only then", at("room_add", true, true, false) === "room_add" && at("room_add", true, false, true) === "room_add" && !at("room_add", true, true, true) && !at("room_add", false, true, false) && !at("room_compare", true, true, false));
}

// ---- in English ----
$("channel-sheet").close(); setLang("en"); await wait(50); say("@orca hi");
check("in English", li("c-dev").textContent.includes("Paused") && says("paused-note").startsWith("This channel is paused. Bots get no messages") && says("all-note").startsWith("@orca won't get this message"), [li("c-dev").textContent, says("paused-note"), says("all-note")]);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
