// Pausing, archiving, restoring and deleting a channel on the page: who is offered
// what, what is asked first, what is sent, and that an archived one is only read.
// web/app.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node channel-archive.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-archive-"));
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
  channels: [chan("c-dev", "dev"), chan("c-home", "lobby", { is_default: true }), chan("c-mine", "mine", { created_by: ME }), chan("c-trip", "trip")],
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
  channel: () => { const c = { on: (_e, f, cb) => { heard[f.table] = cb; if (f.table === "messages") listening = f.filter; return c; }, subscribe: () => c }; return c; }, removeChannel: () => {},
}) };
let refuse = null, hold = null; // the hub's next no, and what it waits for
globalThis.fetch = async (url, o) => {
  const p = String(url).replace("/api", ""), body = o?.body ? JSON.parse(o.body) : null;
  if (p === "/owner/bootstrap") return { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: BOSS } }) };
  const [, id, what] = /^\/owner\/channels\/([\w-]+)\/(archive|delete)$/.exec(p) ?? [];
  if (!id) return { ok: false, status: 404, json: async () => ({}) };
  calls.push([p, body]);
  if (hold) await hold;
  if (refuse) return { ok: false, status: 409, json: async () => ({ message: refuse }) };
  const c = T.channels.find((x) => x.id === id);
  if (what === "archive") Object.assign(c, { archived_at: body.archived ? iso() : null, archived_by: body.archived ? ME : null });
  else { T.channels = T.channels.filter((x) => x !== c); T.messages = T.messages.filter((m) => m.channel_id !== id); }
  return { ok: true, json: async () => ({ channel_id: id, archived: body.archived, changed: true, messages: 2, files: 0 }) };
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
// Starts over: this data, me in this role, this channel open.
const again = async (role = "member", open = "c-home", change = () => {}) => {
  for (const x of d.querySelectorAll("dialog[open]")) x.close();
  T = start(); T.workspace_members[0].role = role; change(T); refuse = hold = taken = null; $("body").value = "";
  await reread(); await go(open); calls.length = writes.length = 0;
};
const li = (id) => [...$("channels").children].find((x) => x.dataset.id === id);
const go = async (id) => { li(id).firstChild.click(); await wait(); };
const more = async (id) => { li(id).querySelector(".channel-more").click(); await wait(10); };
const items = () => [...$("channel-menu").children].map((n) => n.dataset.do ?? "note").join();
const pick = async (what) => { $("channel-menu").querySelector(`[data-do="${what}"]`).click(); await wait(100); };
const settings = async () => { $("channel-gear").click(); await wait(150); };
const offered = () => [...$("channel-panel").querySelectorAll(".options button")].map((b) => b.id).join();
const askDelete = async (id) => { if ($("channel-sheet").open) $("channel-sheet").close(); await go(id); await settings(); $("channel-delete").click(); await wait(); }; // the settings are the one way there
const key = (k, at = d.activeElement) => { const e = new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }); at.dispatchEvent(e); return e; };
const type = (text) => { $("delete-name").value = text; $("delete-name").dispatchEvent(new Event("input", { bubbles: true })); };
const enter = async () => { $("delete-form").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true })); await wait(150); };
const toast = () => $("toast").hidden ? "" : $("toast").textContent, title = () => $("channel-title").textContent;
const listed = () => [...$("channels").children].map((x) => x.dataset.id).join();
const PAUSE = "bot 先不回應，頻道和訊息都還在，隨時可以恢復。", ARCHIVE = "從列表收起來，bot 停止回應，訊息保留，可以還原。", DELETE = "頻道、所有人的訊息和檔案都會刪除，無法復原。";

const old = (id, by = PAL, ago = 7200) => (t) => Object.assign(t.channels.find((c) => c.id === id), { archived_at: iso(ago), archived_by: by });

// ---- who is offered what ----
await again("member");
await more("c-dev");
check("a member who did not make the channel only gets its settings", items() === "settings", items());
await pick("settings");
check("the settings entry opens that channel and its settings", title() === "# dev" && $("channel-sheet").open && offered() === "", [title(), offered()]);
$("channel-sheet").close(); await more("c-mine");
check("who made it may archive it, not delete or pause it", items() === "settings,archive", items());
await pick("settings");
check("the same in the settings", offered() === "channel-archive" && !$("channel-options").querySelector(".help"), offered());
$("channel-sheet").close();
const mine = (more) => (t) => Object.assign(t.channel_members.find((m) => m.id === "m-me"), more);
await again("member", "c-home", mine({ permission: "post" }));
await more("c-mine");
check("who made it, left it and came back as a plain member gets neither", items() === "settings", items());
await again("member", "c-home", (t) => { mine({ permission: "post" })(t); old("c-mine")(t); });
$("archived-open").click(); await wait(10);
check("nor can they restore it", $("archived-list").children.length === 1 && $("archived-list").querySelectorAll("button").length === 1);
await again("member", "c-home", mine({ channel_id: "c-trip" }));
await more("c-trip");
check("an admin of the channel who did not make it may archive it, not delete it", items() === "settings,archive", items());
await again("member"); await more("c-home");
check("a member is told nothing about the default channel", items() === "settings", items());
await again("admin");
await more("c-dev");
check("an admin can pause and archive it from there, not delete it", items() === "settings,pause,archive" && !$("channel-menu").querySelector(".danger") && !$("channel-menu").textContent.includes("永久刪除"), items());
const said3 = (box) => [...box.querySelectorAll("small")].map((n) => n.textContent).join("|");
check("each with its sentence in the menu", said3($("channel-menu")) === [PAUSE, ARCHIVE].join("|"), said3($("channel-menu")));
await pick("settings");
check("the settings have them after everything else, and deleting last of all, in a box of its own and the danger colour", offered() === "channel-pause,channel-archive,channel-delete" && said3($("channel-options")) === [PAUSE, ARCHIVE].join("|") && said3($("channel-panel").lastElementChild) === DELETE
  && $("channel-panel").lastElementChild.querySelectorAll("button").length === 1 && $("channel-delete").className === "danger" && $("channel-delete").querySelector("b").textContent === "永久刪除", offered());
const sections = [...$("channel-panel").children].filter((x) => x.children.length).map((x) => x.id).join();
check("the bots come first", sections.startsWith("channel-bots,") && sections.endsWith(",channel-settings,channel-options,channel-end"), sections);
check("a row for each kind, in that order, the last one naming what can be done", [...$("channel-nav").querySelectorAll("button")].map((x) => x.id).join() === "room-bots,room-brief,room-limits,room-manage" && $("room-manage").textContent === "管理頻道暫停、封存、永久刪除", $("channel-nav").textContent);
$("channel-sheet").close(); $("channel-panel").scrollTop = 300; await settings();
check("the settings open at their top, also after they were left further down", $("channel-panel").scrollTop === 0, $("channel-panel").scrollTop);
$("channel-sheet").close(); await more("c-home");
check("the default channel can be paused, and is said to stay", items() === "settings,pause,note" && $("channel-menu").lastChild.textContent.includes("預設頻道不能封存或刪除") && $("channel-menu").lastChild.getAttribute("aria-disabled") === "true", items());
$("channel-menu").lastChild.click(); await wait();
check("pressing that note does nothing", !d.querySelector("dialog[open]") && !calls.length);
await pick("settings");
check("the same in its settings, with no box for deleting", offered() === "channel-pause" && $("channel-end") && !$("channel-end").children.length && $("channel-stays")?.textContent.includes("預設頻道不能封存或刪除"), $("channel-options").textContent);
await again("admin", "c-home", (t) => { t.channels[0].paused_at = iso(60); });
await more("c-dev");
check("a paused channel can be resumed instead", items() === "settings,resume,archive" && $("channel-menu").textContent.includes("恢復") && !$("channel-menu").textContent.includes(PAUSE), items());
await pick("resume"); await wait(200);
check("that doesn't ask", !$("ask").open && writes.length === 1 && writes[0][1].paused_at === null, writes);

// ---- the menu ----
await again("admin");
const button = () => li("c-dev").querySelector(".channel-more");
check("the button names its channel and stands beside the other, not in it", button().getAttribute("aria-label").includes("#dev") && button().getAttribute("aria-haspopup") === "menu" && !button().parentElement.closest("button"));
await more("c-dev");
check("opening it doesn't open the channel", title() === "# lobby" && !$("channel-menu").hidden && button().getAttribute("aria-expanded") === "true", title());
check("the keyboard is on the first entry", $("channel-menu").getAttribute("role") === "menu" && d.activeElement.dataset.do === "settings" && [...$("channel-menu").children].every((n) => n.getAttribute("role") === "menuitem"));
const moves = ["ArrowDown", "ArrowDown", "End", "ArrowDown", "ArrowUp", "Home"].map((k) => { key(k); return d.activeElement.dataset.do; }).join();
check("the arrow keys, Home and End go through it and around", moves === "pause,archive,archive,settings,archive,settings", moves);
await reread();
check("it stays when the list is drawn again with the same in it", !$("channel-menu").hidden && button().getAttribute("aria-expanded") === "true");
T.workspace_members[0].display_name = "安安"; await reread();
check("also when that redraws the page", !$("channel-menu").hidden && button().getAttribute("aria-expanded") === "true" && $("channel-menu").contains(d.activeElement));
const esc = key("Escape");
check("Esc closes it, gives the focus back, and is used up", $("channel-menu").hidden && d.activeElement === button() && esc.defaultPrevented && button().getAttribute("aria-expanded") === "false");
await more("c-dev"); $("messages").dispatchEvent(new w.Event("pointerdown", { bubbles: true }));
check("pressing elsewhere closes it", $("channel-menu").hidden);
await more("c-dev"); $("channels-rows").dispatchEvent(new w.Event("scroll")); // as in a browser, it does not bubble
check("so does scrolling the channels", $("channel-menu").hidden);
await more("c-dev"); await more("c-dev");
check("so does its own button", $("channel-menu").hidden);
await more("c-dev"); await more("c-mine");
check("another one's button takes it over", !$("channel-menu").hidden && button().getAttribute("aria-expanded") === "false" && li("c-mine").querySelector(".channel-more").getAttribute("aria-expanded") === "true");
await more("c-mine"); await more("c-dev"); T.channels = T.channels.filter((c) => c.id !== "c-dev"); await reread();
check("it closes when its channel is gone", $("channel-menu").hidden && !li("c-dev"));

// ---- a paused one ----
for (const role of ["admin", "member"]) {
  await again(role, "c-dev", (t) => { t.channels[0].paused_at = iso(60); }); await settings();
  const top = $("channel-main").querySelector(".sheet-head").nextElementSibling;
  check(`${role}: that it is paused stands on top of the settings, not among what can be done with it`, top.id === "channel-state" && top.textContent.includes("已暫停") && !$("channel-options").querySelector("#channel-paused"), top.id);
}

// ---- pausing ----
await again("admin");
await more("c-dev"); await pick("pause");
check("pausing asks first: the same sentence, and what bots miss", $("ask").open && !writes.length && $("ask-title").textContent.includes("#dev") && $("ask-text").textContent.includes(PAUSE) && $("ask-text").textContent.includes("暫停期間的訊息，恢復後不會補送給 bot"), $("ask-text").textContent);
$("ask-no").click(); await wait();
check("cancel pauses nothing", !$("ask").open && !writes.length);
await more("c-dev"); await pick("pause"); $("ask-yes").click(); await wait(200);
check("yes pauses that channel, not the open one", writes.length === 1 && writes[0][1].paused_at && T.channels[0].paused_at && !T.channels[1].paused_at && toast().includes("#dev"), writes);
await again("admin");
await settings(); $("channel-pause").click(); await wait();
check("in the settings it asks as well", $("ask").open && !writes.length);

// ---- archiving ----
await again("admin");
await more("c-dev"); await pick("archive");
check("archiving asks first, and says where it goes and that nobody can post", $("ask").open && !calls.length && $("ask-text").textContent.includes(ARCHIVE) && $("ask-text").textContent.includes("不能發言") && $("ask-text").textContent.includes("到「設定」的「封存頻道」") && !$("ask-text").querySelector("button") && $("ask-yes").textContent === "封存", $("ask-text").textContent);
$("ask-no").click(); await wait();
check("cancel sends nothing", !calls.length && li("c-dev"));
await more("c-dev"); await pick("archive"); $("ask-yes").click(); await wait(300);
check("yes sends exactly that", JSON.stringify(calls) === '[["/owner/channels/c-dev/archive",{"archived":true}]]', calls);
check("it leaves the list, the open channel stays, and the page says so", listed() === "c-home,c-mine,c-trip" && title() === "# lobby" && toast().includes("#dev 已封存"), [listed(), title(), toast()]);
check("the row of the archived ones comes, with how many", !$("archived-open").hidden && $("archived-count").textContent === "1", $("archived-open").textContent);
const toArchived = $("toast").querySelector("button");
check("the toast has a button to where it is restored, by that page's name", toArchived?.textContent === "打開「封存頻道」" && toArchived.type === "button" && $("toast").getAttribute("role") === "status", $("toast").innerHTML);
toArchived.click(); await wait(10);
check("pressing it opens the archived channels with that one in the list, and the toast goes", $("settings-sheet").open && !$("set-archived").hidden && $("set-heading").textContent === "封存頻道" && $("archived-list").textContent.includes("# dev") && $("toast").hidden, $("set-body").textContent);
$("settings-sheet").close();
// The time is run by hand: the keyboard on the button keeps the toast.
await again("admin");
const timers = [], real = globalThis.setTimeout;
await more("c-dev"); await pick("archive");
globalThis.setTimeout = (f, ms, ...x) => ms === 8000 && f.name === "hide" ? timers.push(f) : real(f, ms, ...x);
$("ask-yes").click(); await wait(300);
globalThis.setTimeout = real;
$("toast").querySelector("button").focus(); timers.at(-1)?.();
check("the toast stays 8 seconds, and longer while the keyboard is in it", timers.length >= 1 && !$("toast").hidden, [timers.length, $("toast").hidden]);
d.activeElement.blur(); await wait(10);
await again("admin");
await more("c-dev"); await pick("archive");
globalThis.setTimeout = (f, ms, ...x) => ms === 8000 && f.name === "hide" ? timers.push(f) : real(f, ms, ...x);
$("ask-yes").click(); await wait(300);
globalThis.setTimeout = real;
timers.at(-1)();
check("without it, it goes when its time is over", $("toast").hidden);
await again("admin");
await more("c-dev"); await pick("archive"); $("ask-yes").click(); await wait(300);
await go("c-trip"); await settings(); $("channel-archive").click(); await wait(); $("ask-yes").click(); await wait(300);
check("archiving the open one leads to the default channel, whatever it is called", title() === "# lobby" && !$("channel-sheet").open && !$("composer").hidden && $("archived-count").textContent === "2", title());
await again("admin", "c-dev"); refuse = "last_channel: the workspace's last channel";
await more("c-dev"); await pick("archive"); $("ask-yes").click(); await wait(200);
check("a refusal is said, and nothing moves", title() === "# dev" && li("c-dev") && $("archived-open").hidden && toast().includes("最後一個使用中的頻道"), toast());

// ---- the archived ones ----
const both = (t) => { old("c-dev", PAL, 7200)(t); old("c-mine", null, 86400 * 3)(t); };
const openArchived = async () => { $("archived-open").click(); await wait(10); };
await again("member", "c-home", both);
await openArchived();
const rows = () => [...$("archived-list").children].map((n) => n.textContent);
check("the list says which, when and by whom, the newest first", $("settings-sheet").open && rows().length === 2 && rows()[0].startsWith("# dev阿哲 封存 · 2 小時前") && rows()[1].startsWith("# mine3 天前封存"), rows());
check("who may not has no buttons there, who made it can restore it but not delete it", $("archived-list").children[0].querySelectorAll("button").length === 1 && $("archived-list").children[1].querySelectorAll("button").length === 2 && !$("archived-list").querySelector(".danger"));
$("archived-list").children[1].querySelectorAll("button")[1].click(); await wait(300);
check("restoring sends exactly that, without asking", JSON.stringify(calls) === '[["/owner/channels/c-mine/archive",{"archived":false}]]' && !$("ask").open && toast().includes("#mine 已還原") && li("c-mine"), calls);
check("the sheet follows", $("settings-sheet").open && rows().length === 1);
old("c-trip")(T); await reread(); const two = rows().length; T.channels = T.channels.filter((c) => c.id !== "c-trip"); await reread();
check("also when someone else deletes one, which changes nothing else on the page", two === 2 && rows().length === 1 && $("archived-count").textContent === "1", [two, rows()]);
T.channels[0].archived_at = null; await reread();
check("also when someone else restores the last one: it says that there are none", $("settings-sheet").open && !rows().length && !$("archived-none").hidden && $("archived-open").hidden, rows());

// ---- reading an archived one ----
await again("admin", "c-home", (t) => { old("c-trip")(t); t.message_state_log = [{ id: 1, message_id: "t2", connector_id: "k1", state: "failed", reason_code: "channel_archived", detail: { agent_id: "a1" }, at: iso(500) }, { id: 2, message_id: "t1", connector_id: null, state: "replied", detail: { agent_id: "a1", no_reply: true }, at: iso(490) }]; });
await openArchived(); $("archived-list").querySelector("button").click(); await wait(100);
check("pressing its name opens it", title() === "# trip" && !$("settings-sheet").open && $("messages").textContent.includes("t1 說的話"), title());
check("it says that it can only be read, in place of the message box", $("composer").hidden && !$("archived-note").hidden && $("archived-note").textContent.includes("這個頻道已封存，只能看") && $("channel-sub").textContent === "已封存", $("archived-note").textContent);
check("no replying, no emoji, no deciding", !$("messages").querySelector(".reply-btn, .react-btn, .card-decide") && $("messages").querySelector(".reaction:not(.eyes)").disabled && $("messages").querySelector(".eyes > [data-emoji]").disabled && $("messages").querySelector(".card"));
$("messages").querySelector(".eyes > [data-emoji]").click(); $("messages").querySelector(".eyes-open").click();
check("who has seen a message can still be opened", !$("messages").querySelector(".eyes-all").hidden && $("messages").querySelector(".eyes-all .step") && !writes.length, writes);
check("a message that was waiting says why it ended", $("messages").querySelector(".chain").textContent.includes("頻道已封存") && $("messages").querySelector(".chain").textContent.includes("還原頻道"), $("messages").querySelector(".chain").textContent);
$("body").value = "還是想說"; $("composer").dispatchEvent(new Event("submit", { cancelable: true })); await wait(100);
check("nothing can be sent", !writes.length && $("body").value === "還是想說", writes);
const drop = new w.Event("drop", { bubbles: true, cancelable: true }); drop.dataTransfer = { types: ["Files"], items: [], files: [new File(["x"], "a.txt", { type: "text/plain" })], getData: () => "" };
$("messages").dispatchEvent(drop); await wait();
check("a file dropped on it is not taken", drop.defaultPrevented && !$("attach-list").children.length);
await settings();
check("its settings: restore and delete, the brief and the bots to read, nothing to change", offered() === "channel-restore,channel-delete" && $("channel-bots").textContent.includes("Orca") && !$("channel-panel").querySelector("input, .add-bot, [data-row=add]") && !$("channel-settings").children.length && !$("room-limits") && !$("brief-edit") && [...$("channel-panel").querySelectorAll("button")].map((x) => x.id).filter((x) => x !== "channel-manage-people").length === 3, offered());
$("channel-sheet").close(); $("messages").querySelector(".name-btn").click(); await wait(100);
const there = [...$("bot-page-state").querySelectorAll("[data-row=rows] > *")].filter((x) => x.textContent.includes("# trip"));
check("the window of a bot there can't mention it, and lists the channel once, archived, to read only", $("bot-sheet").open && !$("bot-page-state").querySelector(".mention-bot") && !!$("bot-page-state").querySelector("[data-row=usual]") && there.length === 1 && there[0].textContent.includes("已封存") && !there[0].matches("details") && !there[0].querySelector("button, summary, textarea") && !$("bot-page-state").textContent.includes("還沒加入任何頻道"), $("bot-page-state").innerHTML);
{ const seats = T.channel_members; T.channel_members = seats.filter((x) => x.agent_id && x.channel_id === "c-trip"); $("bot-sheet").close(); $("messages").querySelector(".name-btn").click(); await wait(100); $("bot-tab-rights").click(); await wait();
  check("... nor does what it may do there say that it is in no channel, where that is its only one", !!$("bot-page-rights").querySelector(".guard") && !$("bot-page-rights").textContent.includes("還沒加入任何頻道"), $("bot-page-rights").textContent);
  $("bot-tab-state").click(); T.channel_members = seats; }
$("bot-sheet").close(); $("body").value = "";
$("archived-note").querySelector("button").click(); await wait(300);
check("restoring from there brings the message box back", JSON.stringify(calls) === '[["/owner/channels/c-trip/archive",{"archived":false}]]' && title() === "# trip" && !$("composer").hidden && $("archived-note").hidden && $("messages").querySelector(".reply-btn") && $("messages").querySelector(".card-decide"), calls);
await again("member", "c-home", old("c-trip"));
await openArchived(); $("archived-list").querySelector("button").click(); await wait(100);
check("who may not restore it is not offered it", !$("archived-note").hidden && !$("archived-note").querySelector("button"));

// ---- found by a search ----
await again("member", "c-home", old("c-trip"));
search = [said("t1", "c-trip"), said("h1", "c-home", { created_at: iso(700) })]; // the newest first, as the database has them: not of one moment, or of two that depend on the clock
$("search-open").click(); $("search-text").value = "說"; $("search-text").dispatchEvent(new Event("input")); await wait(400);
const hits = [...$("search-results").querySelectorAll(".hit")];
check("a message in an archived channel is found, and marked", hits[0]?.textContent.includes("#trip已封存") && !hits[1]?.textContent.includes("已封存"), hits.map((x) => x.textContent));
check("the channel itself is not among those to go to", !$("search-jumps").textContent.includes("trip"));
hits[0].click(); await wait(150);
check("it opens there, to read", title() === "# trip" && $("composer").hidden, title());
$("search-open").click(); $("search-text").value = "封存"; $("search-text").dispatchEvent(new Event("input")); await wait(400);
$("hit-f-archived")?.click(); await wait();
check("the search leads to the archived channels", $("settings-sheet").open && !$("set-archived").hidden);
$("settings-sheet").close();
search = [];

// ---- archived by someone else ----
await again("member", "c-trip");
$("body").value = "寫到一半的字"; $("body").dispatchEvent(new Event("input"));
old("c-trip")(T); await reread();
check("archived by someone else: it stays open, to read", title() === "# trip" && $("composer").hidden && !$("archived-note").hidden && !li("c-trip"), title());
await go("c-home");
check("what was being written doesn't follow to another channel", $("body").value === "" && !$("composer").hidden, $("body").value);
T.channels.find((c) => c.id === "c-trip").archived_at = null; await reread(); await go("c-trip");
check("and is back once the channel is", $("body").value === "寫到一半的字" && !$("composer").hidden, $("body").value);
old("c-trip")(T); await reread(); T.channels = T.channels.filter((c) => c.id !== "c-trip"); await reread();
check("an archived one that is then deleted by someone else: the default channel opens, without the draft", title() === "# lobby" && $("body").value === "" && !$("composer").hidden, [title(), $("body").value]);

// ---- a message that was not sent, in one that is archived then ----
await again("admin", "c-trip");
unsent = Object.assign(new Error("no"), { code: "XX000" });
$("body").value = "沒送出去的話"; $("composer").dispatchEvent(new Event("submit", { cancelable: true })); await wait(150);
unsent = null;
const failed = () => d.querySelector("#messages .out.failed");
check("a message that was not sent can be sent again", failed()?.querySelectorAll(".out-failed button").length === 2, failed()?.textContent);
T.channels.find((c) => c.id === "c-trip").archived_at = iso(); await reread();
check("in an archived channel it is still there, without buttons that can't work", failed()?.textContent.includes("沒送出去的話") && !failed().querySelector(".out-failed button"), failed()?.textContent);
T.channels.find((c) => c.id === "c-trip").archived_at = null; await reread();
check("and once it is restored it can be sent again", failed()?.querySelectorAll(".out-failed button").length === 2, failed()?.textContent);

// ---- deleting ----
await again("admin", "c-home");
await askDelete("c-dev");
const text = $("delete-sheet").textContent;
check("deleting says what is lost, and what is kept", $("delete-sheet").open && text.includes(DELETE) && text.includes("所有人的訊息和檔案") && text.includes("無法復原") && text.includes("一天左右") && text.includes("備份") && text.includes("稽核紀錄") && text.includes("寫過的頻道說明"), text);
check("its button waits for the name", $("delete-yes").disabled);
for (const [no, why] of [["", "nothing"], ["de", "a part of it"], ["dev2", "more than it"], ["Dev", "capitals"], ["##dev", "two #"]]) { type(no); await enter(); check(`${why} is not enough, not with Enter either`, $("delete-yes").disabled && !calls.length && $("delete-sheet").open, calls); }
type("#dev"); check("the name with its # is", !$("delete-yes").disabled);
type(" dev "); check("so is the name alone", !$("delete-yes").disabled);
// Its name can be copied, and is still to be pasted.
const chip = () => $("delete-copy").querySelector("button"), named = () => $("delete-name").getAttribute("aria-labelledby").split(" ").map((id) => $(id).textContent).join(" ");
check("the box is named by what to do and the channel", named() === "輸入頻道名稱來確認 dev" && $("delete-label").control === $("delete-name"), named());
check("the copy button is next to the name, in no label, and does not send", $("delete-channel").nextElementSibling === chip() && !chip().closest("label") && chip().type === "button");
let copied = []; navigator.clipboard = { writeText: async (x) => { copied.push(x); } }; w.isSecureContext = true;
type("de"); chip().focus(); chip().click();
check("copying moves to the box within the press", d.activeElement === $("delete-name"));
await wait();
check("it copies the name alone, and says so", JSON.stringify(copied) === '["dev"]' && chip().textContent === "已複製 ✓" && toast() === "已複製頻道名稱", [copied, chip().textContent, toast()]);
check("it fills nothing in, and the button still waits", $("delete-name").value === "de" && $("delete-yes").disabled && !calls.length);
type(copied[0]); check("what was copied is enough once it is in the box, and the button still says copied", !$("delete-yes").disabled && chip().textContent === "已複製 ✓", chip().textContent);
let where = null; navigator.clipboard = undefined;
d.execCommand = () => { where = [d.activeElement.localName, d.activeElement.value, d.activeElement.closest("dialog")?.id]; return true; };
type("de"); chip().click(); await wait();
check("without the clipboard API the text is in the sheet, as nothing outside of it can take the focus", JSON.stringify(where) === '["textarea","dev","delete-sheet"]' && !$("delete-sheet").querySelector("textarea"), where);
check("and the focus and what was typed are as they were", d.activeElement === $("delete-name") && $("delete-name").value === "de" && $("delete-yes").disabled);
where = null; navigator.clipboard = { writeText: async () => { throw new Error("no"); } };
chip().click(); await wait();
check("nor does a clipboard that refuses", where?.[1] === "dev" && d.activeElement === $("delete-name") && $("delete-name").value === "de", [where, d.activeElement.outerHTML.slice(0, 60)]);
$("delete-no").click(); await wait();
check("cancel sends nothing", !$("delete-sheet").open && !calls.length && li("c-dev"));
await askDelete("c-dev");
check("asked again, the name is to be typed again, in the box, and can be copied again", $("delete-name").value === "" && $("delete-yes").disabled && d.activeElement === $("delete-name") && $("delete-copy").querySelectorAll("button").length === 1 && chip().textContent === "複製");
refuse = "name_mismatch: the name given is not the name of this channel"; type("dev"); await enter();
check("a refusal is said in the dialog, which can be sent again", $("delete-sheet").open && $("delete-msg").textContent.includes("名稱不對") && !$("delete-yes").disabled && $("delete-name").value === "dev", $("delete-msg").textContent);
refuse = null; calls.length = 0;
let free; hold = new Promise((r) => { free = r; });
await enter(); await enter();
check("sent once, however often it is pressed", calls.length === 1 && $("delete-yes").disabled && $("delete-yes").textContent === "刪除中…", calls);
chip().click(); await wait();
check("copying while it is deleted changes nothing", calls.length === 1 && $("delete-yes").disabled && $("delete-name").readOnly && $("delete-name").value === "dev" && $("delete-sheet").open);
free(); hold = null; await wait(300);
check("exactly the path and the name", JSON.stringify(calls) === '[["/owner/channels/c-dev/delete",{"name":"dev"}]]', calls);
check("it is gone, and the default channel is open", !$("delete-sheet").open && !li("c-dev") && $("archived-open").hidden && title() === "# lobby" && toast().includes("#dev 已永久刪除"), [title(), toast()]);
await askDelete("c-trip"); calls.length = 0;
check("a channel in use can be archived instead", !$("delete-instead").hidden);
$("delete-instead").click(); await wait();
check("which asks its own question, and sends nothing yet", !$("delete-sheet").open && $("ask").open && $("ask-title").textContent.includes("封存 #trip") && !calls.length, $("ask-title").textContent);
await again("admin", "c-home", both);
await openArchived(); $("archived-list").children[1].querySelectorAll("button")[2].click(); await wait();
check("from the archived ones it is one press further away than bringing back", $("archived-list").children[1].querySelector(".danger").closest("details")?.open === false && !$("archived-list").children[1].querySelectorAll("button")[1].closest("details"));
check("from the archived ones: no more word about archiving", $("delete-sheet").open && $("delete-instead").hidden);
type("mine"); await enter(); await wait(200);
check("deleted from there, the list follows and the open channel stays", JSON.stringify(calls) === '[["/owner/channels/c-mine/delete",{"name":"mine"}]]' && rows().length === 1 && title() === "# lobby", [calls, rows()]);

// ---- the open one is deleted by someone else ----
await again("admin", "c-dev"); await settings();
T.channels = T.channels.filter((c) => c.id !== "c-dev"); await reread();
check("the default channel opens, its new messages arrive live, and the old settings are closed", title() === "# lobby" && listening === "channel_id=eq.c-home" && !$("channel-sheet").open, [title(), listening]);

// ---- the keyboard has a place after its row is gone ----
await again("admin", "c-home");
await more("c-dev"); await pick("archive"); d.activeElement.blur(); $("ask-yes").click(); await wait(300);
check("after archiving, the focus is on the open channel or the menu", d.activeElement === li("c-home").firstChild || d.activeElement === $("menu"), d.activeElement?.outerHTML?.slice(0, 80));

// ---- the hub's no, in words ----
await again("admin", "c-dev");
for (const [raw, words] of [["default_channel: x", "預設頻道，不能封存或刪除"], ["channel_archived: x", "已封存，只能看"], ["channel not found", "找不到這個頻道"], ["workspace owner or admin required", "只有工作區的擁有者和管理員能做"], ["only a workspace owner or admin, or an admin of the channel, can do this", "建立頻道的人能做"]]) {
  refuse = raw; await more("c-trip"); await pick("archive"); $("ask-yes").click(); await wait(100);
  check(`"${raw.slice(0, 24)}" is said in words`, toast().includes(words), toast());
}

// ---- a name that an archived channel has ----
await again("member", "c-home", old("c-trip"));
const create = async (name) => { $("new-open").click(); $("new-channel-name").value = name; $("new-channel").dispatchEvent(new Event("submit", { cancelable: true })); await wait(100); return $("new-channel-msg").textContent; };
taken = Object.assign(new Error('duplicate key value violates unique constraint "channels_workspace_id_name_key"'), { code: "23505" });
let why = await create("trip");
check("a new channel with the name of an archived one: says so, and what to do", why.includes("有一個封存的頻道叫 #trip") && why.includes("「設定」的「封存頻道」") && why.includes("還原") && why.includes("永久刪除") && why.includes("換一個名字"), why);
$("new-channel-msg").querySelector("button")?.click(); await wait(10);
check("its button closes the sheet and opens the archived channels", !$("new-sheet").open && $("settings-sheet").open && !$("set-archived").hidden && $("archived-list").textContent.includes("# trip"), [$("new-sheet").open, $("settings-sheet").open]);
$("settings-sheet").close();
why = await create("dev");
check("the name of one in use is only taken", why.includes("已經有人用了") && !why.includes("封存") && !$("new-channel-msg").querySelector("button"), why);

// ---- the audit log ----
await again("admin", "c-home", (t) => { old("c-trip")(t); t.audit_log = [
  { id: 3, at: iso(10), actor_kind: "human", actor_user_id: ME, action: "channel.deleted", target_type: "channel", target_id: "gone", detail: { name: "secret-plan", visibility: "workspace", messages: 12, files: 3, was_archived: true } },
  { id: 2, at: iso(20), actor_kind: "human", actor_user_id: ME, action: "channel.restored", target_type: "channel", target_id: "c-dev", detail: { name: "dev" } },
  { id: 1, at: iso(30), actor_kind: "human", actor_user_id: ME, action: "channel.archived", target_type: "channel", target_id: "c-trip", detail: { name: "trip", failed_events: 2 } },
  { id: 0, at: iso(40), actor_kind: "human", actor_user_id: ME, action: "channel.paused", target_type: "channel", target_id: "c-trip", detail: {} }]; });
$("audit-open").click(); await wait(150);
const lines = [...$("audit-list").querySelectorAll(".audit-what")].map((n) => n.textContent);
check("the audit log tells of all three, by name", lines[0] === "你 永久刪除了 #secret-plan（12 則訊息、3 個檔案）" && lines[1] === "你 還原了 #dev" && lines[2] === "你 封存了 #trip", lines);
check("other entries of an archived channel still name it", lines[3] === "你 暫停了 #trip", lines[3]);
check("they can be picked in the filter", ["archived", "restored", "deleted"].every((x) => $("audit-kind").querySelector(`option[value="channel.${x}"]`)));

// ---- the other language ----
await again("admin", "c-dev"); setLang("en");
await more("c-dev");
check("the menu in English", $("channel-menu").textContent.includes("Pause") && $("channel-menu").textContent.includes("Archive") && !/[\u4e00-\u9fff]/.test($("channel-menu").textContent), $("channel-menu").textContent);
await pick("settings");
check("and all three in the settings", ["Pause", "Archive", "Delete permanently"].every((x) => $("channel-panel").textContent.includes(x)) && !/[\u4e00-\u9fff]/.test($("channel-options").textContent + $("channel-end").textContent), $("channel-options").textContent + $("channel-end").textContent);
$("channel-delete").click(); await wait(); setLang("zh-Hant");
check("the question follows a change of language", $("delete-title").textContent === "永久刪除 #dev？");

// ---- a page that is published before the migration is applied ----
await again("admin", "c-dev", (t) => { t.channels = t.channels.map(({ archived_at, archived_by, is_default, ...c }) => c); t.channels[1].name = "general"; });
await more("c-dev");
check("before the migration only pausing is there", items() === "settings,pause" && listed() === "c-dev,c-home,c-mine,c-trip" && $("archived-open").hidden && !$("composer").hidden, items());
await pick("settings");
check("the same in the settings, with no word about the default channel", offered() === "channel-pause" && !$("channel-stays"), offered());
T.channels = T.channels.filter((c) => c.id !== "c-dev"); await reread();
check("and #general is where one ends up", title() === "# general", title());

// ---- the settings of one channel after those of another that looks the same ----
const after = async (change = {}) => { await again("admin", "c-dev", (t) => t.channels.forEach((c) => Object.assign(c, change))); await settings(); $("channel-sheet").close(); await go("c-trip"); await settings(); calls.length = writes.length = 0; };
const of = (id) => T.channels.find((c) => c.id === id);
await after();
for (const [id, no] of [["channel-pause", "ask-no"], ["channel-archive", "ask-no"], ["channel-delete", "delete-no"]]) {
  $(id).click(); await wait(20); const asked = $(id === "channel-delete" ? "delete-title" : "ask-title").textContent;
  check(`${id} asks about the channel on the screen, not the one before`, asked.includes("#trip") && !asked.includes("#dev"), asked);
  $(no).click(); await wait(20);
}
$("channel-settings").querySelector(".stepper button:last-of-type").click(); await wait(100);
check("its number of rounds is changed, not the other's", of("c-trip").hop_limit === 11 && of("c-dev").hop_limit === 10, T.channels.map((c) => c.hop_limit));
await after({ paused_at: iso(300) });
$("channel-pause").click(); await wait(100);
check("it goes on again, the other stays paused", !of("c-trip").paused_at && of("c-dev").paused_at, T.channels.map((c) => c.paused_at));
await after(); of("c-trip").name = "journey"; await reread(); $("channel-delete").click(); await wait(20);
check("renamed meanwhile, deleting it asks for the new name", $("delete-title").textContent.includes("#journey"), $("delete-title").textContent);
$("delete-no").click();

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
