// A bot asks for a new channel: what its card says, to whom it has buttons, what comes of each
// decision, and what the channel is told. web/app.js with a mocked Supabase client and hub API.
//   cd web/tests && npm install jsdom@25 && node channel-ask.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-ask-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
// jsdom has no dialogs that open.
w.HTMLDialogElement.prototype.showModal ??= function () { this.setAttribute("open", ""); };
w.HTMLDialogElement.prototype.close ??= function () { this.removeAttribute("open"); this.dispatchEvent(new w.Event("close")); };
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", ME = "u1", OTHER = "u2";
const EVIL = `<img src=x onerror="globalThis.__xss=1"> **粗**`;
const said = (id, rest) => ({ id, channel_id: "ch1", workspace_id: WS, sender_kind: "agent", sender_agent_id: "a1", type: "approval_request", created_at: iso(50), hop: 0, ...rest });
const line = (name) => `建立頻道 #${name}，加入 @coder @scout`;
const ask = (id, name, rest = {}) => ({ id: `ap-${id}`, request_message_id: id, action_summary: null, payload: {}, status: "pending", decided_by: null, decided_at: null, note: null, approver_ids: [], expires_at: iso(-3600),
  action: "create_channel", action_args: { name, agent_ids: ["a1", "a2", "a9"] }, made_channel_id: null, ...rest });
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: [["a1", "scout"], ["a2", "coder"], ["a9", "gone"]].map(([id, handle]) => ({ id, handle, display_name: handle, workspace_id: WS, created_by: ME, archived_at: id === "a9" ? iso(9) : null })),
  workspace_members: [{ workspace_id: WS, user_id: ME, role: "owner", display_name: "me" }, { workspace_id: WS, user_id: OTHER, role: "member", display_name: "ann" }],
  messages: [said("m-plan", { body: `${line("plan")}\n整理測試\n${EVIL}` }), said("m-bare", { body: line("bare") }), said("m-new", { body: line("new") }), said("m-new3", { body: line("new3") }), said("m-no", { body: line("no") }), said("m-late", { body: line("late") }),
    said("m-back", { body: line("back") }), said("m-old", { body: "訂票" }), said("m-made", { type: "status", body: "已建立頻道 #direct，加入 ＠coder ＠scout\n放結果", meta: { event: "channel_made", channel_id: "ch9", name: "direct" } }),
    said("m-says", { type: "text", body: "建立頻道 #x，加入 @scout" })],
  approvals: [ask("m-plan", "plan"), ask("m-bare", "bare"),
    ask("m-new", "new", { action_args: { name: "new", agent_ids: ["a1", "a2", "a9", "a7"] } }), ask("m-new3", "new3", { action_args: { name: "new3", agent_ids: ["a6", "a7", "a8"] } }), ask("m-no", "no"), ask("m-late", "late", { expires_at: iso(60) }), ask("m-back", "back", { status: "cancelled" })],
};
// From a database that knows nothing of this.
{ const { action, action_args, made_channel_id, ...old } = ask("m-old"); T.approvals.push(old); }
const hubCalls = []; let hubError = null, owner = ME;
function from(t) {
  const eq = [], q = { then: async (ok, no) => Promise.resolve({ data: structuredClone(T[t] ?? []).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v)).map((r) => only ? Object.fromEntries(Object.entries(r).filter(([k]) => only.includes(k))) : r), error: null }).then(ok, no) };
  for (const m of ["order", "limit", "gte", "gt", "lte", "is", "in"]) q[m] = () => q;
  // Of approvals only the columns that were asked for, as the database does it.
  let only = null;
  q.select = (what = "*") => { const names = what.split(",").map((x) => x.trim().split(":")[0]); only = t === "approvals" && !names.includes("*") ? names : null; return q; };
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  return q;
}
let authCb, sub;
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => ({ data: [], error: null }),
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => (sub = { on: () => sub, subscribe: (cb) => { sub.status = cb; return sub; } }),
  removeChannel: () => {},
}) };
// As the hub does it: the channel is there with the decision.
globalThis.fetch = async (url, opts) => {
  const p = url.split("/functions/v1/api")[1];
  if (!p) return { ok: false };
  if (p === "/owner/bootstrap") return { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: owner } }) };
  const a = T.approvals.find((x) => p === `/owner/approvals/${x.id}/decide`);
  if (!a) return { ok: true, json: async () => ({}) };
  const b = JSON.parse(opts.body);
  hubCalls.push([p, b]);
  if (hubError) return { ok: false, status: 409, json: async () => ({ message: hubError }) };
  Object.assign(a, { status: b.decision, decided_by: ME, decided_at: iso() });
  if (b.decision === "approved") { a.made_channel_id = "ch2"; T.channels.push({ id: "ch2", name: a.action_args.name, workspace_id: WS, hop_limit: 10 }); }
  return { ok: true, json: async () => ({}) };
};
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "((f) => { globalThis.__tick = f; })(");
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));

const d = w.document, $ = (id) => d.getElementById(id);
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : "  " + (info ?? ""))); };
const card = (id) => d.querySelector(`#messages [data-id="${id}"] .card`), text = (id) => card(id)?.textContent ?? "none";
const facts = (id) => [...card(id).querySelectorAll("dt")].map((x) => `${x.textContent}=${x.nextElementSibling.textContent}`).join("|");
const button = (id, words) => [...card(id).querySelectorAll("button")].find((b) => b.textContent === words);
const listed = () => [...d.querySelectorAll("#channels .cname")].map((x) => x.textContent).join();

authCb("SIGNED_IN", { user: { id: ME, email: "me@example.test" }, access_token: "t" });
await wait(600);
check("its title says what it asks for, and its route who asks", card("m-plan").querySelector(".card-head b").textContent === "建立頻道" && card("m-plan").querySelector(".card-route").textContent === "@scout → 擁有者或管理員", text("m-plan"));
check("the name, what it is for and who joins; a bot that is gone does not", facts("m-plan") === `頻道名稱=#plan|用途=整理測試\n${EVIL}|會加入=@coder、@scout`, facts("m-plan"));
check("bots that are not read yet are counted; one that is gone is not", facts("m-new") === "頻道名稱=#new|會加入=@coder、@scout、另有 1 個 bot" && facts("m-new3") === "頻道名稱=#new3|會加入=另有 3 個 bot", facts("m-new") + facts("m-new3"));
check("the bot's words are plain text", !card("m-plan").querySelector("img, b:not(.card-head b)") && !globalThis.__xss && !card("m-plan").querySelector(".text"), card("m-plan").outerHTML);
check("no purpose, no line for it", facts("m-bare") === "頻道名稱=#bare|會加入=@coder、@scout", facts("m-bare"));
check("who may decide reads what agreeing does, on its button too", text("m-plan").includes("同意後才會建立，由你管理。") && !!button("m-plan", "同意建立") && !!button("m-plan", "拒絕"), text("m-plan"));
check("one that ran out or was taken back has no buttons, and made nothing", ["m-late", "m-back"].every((id) => text(id).includes("沒有建立頻道。") && !card(id).querySelector("button")), text("m-late"));
check("any other approval looks as it did", card("m-old").querySelector(".card-head b").textContent === "核准請求" && text("m-old").includes("訂票") && !card("m-old").querySelector("dl") && !text("m-old").includes("頻道") && !!button("m-old", "核准"), text("m-old"));

for (const [error, words] of [["channel_exists: there is already a channel #plan, maybe an archived one", "已經有這個名稱的頻道了"], ["channel_asker_gone: the bot that asked for this channel is no longer connected", "已經不在或斷線了"], ["channel_asker_off: this bot may no longer create channels", "現在不能建立頻道"]]) {
  hubError = error; button("m-plan", "同意建立").click(); await wait();
  check(`${error.split(":")[0]}: said in words, and it still waits`, $("toast").textContent.includes(words) && !button("m-plan", "同意建立").disabled, $("toast").textContent);
}
hubError = null;
button("m-plan", "同意建立").click(); await wait(500);
check("agreed: the decision was sent, and the page says so", JSON.stringify(hubCalls.at(-1)) === JSON.stringify(["/owner/approvals/ap-m-plan/decide", { decision: "approved", note: "" }]) && $("toast").textContent === "已建立 #plan", $("toast").textContent);
check("the channel is in the list at once, and the page stays where it was", listed().includes("plan") && $("channel-title").textContent.includes("general"), listed());
check("the card says who agreed and leads there", text("m-plan").includes("你在 ") && !text("m-plan").includes("同意後才會建立") && !!button("m-plan", "打開 #plan"), text("m-plan"));
button("m-no", "拒絕").click(); await wait(500);
check("rejected: nothing was made", text("m-no").includes("已拒絕") && text("m-no").includes("沒有建立頻道。") && !card("m-no").querySelector("button") && T.channels.length === 2, text("m-no"));

check("a channel made without asking is told in the page's words", d.querySelector('#messages [data-id="m-made"] .text').textContent.startsWith("已建立頻道 #direct，加入 @coder @scout"));
button("m-plan", "打開 #plan").click(); await wait();
check("one press opens it", $("channel-title").textContent.includes("plan"), $("channel-title").textContent);

// Someone who can't decide, and has no part in the new channel. In English.
localStorage.setItem("botdle.lang", "en");
T.workspace_members[0].role = "member"; T.workspace_members[1].role = "owner"; owner = OTHER; T.channels.pop();
authCb("SIGNED_OUT", null); await wait(); const { setLang } = await import(path.join(tmp, "i18n.js")); setLang("en");
authCb("SIGNED_IN", { user: { id: ME }, access_token: "t" }); await wait(600);
check("someone else reads the same facts, and who it waits for", facts("m-bare") === "Channel name=#bare|Joining=@coder, @scout" && text("m-bare").includes("Waiting for the owner or an admin to decide.") && !text("m-bare").includes("You will manage it") && !card("m-bare").querySelector("button"), text("m-bare"));
check("and how many bots are not read yet", facts("m-new") === "Channel name=#new|Joining=@coder, @scout, 1 more bot" && facts("m-new3") === "Channel name=#new3|Joining=3 more bots", facts("m-new") + facts("m-new3"));
check("nor a way to a channel that they don't see", text("m-plan").includes("Approved") && !card("m-plan").querySelector("button"), text("m-plan"));
check("the hub's line is in their language, a bot's own words stay", d.querySelector('#messages [data-id="m-made"] .text').textContent.startsWith("Created the channel #direct, with @coder @scout") && d.querySelector('#messages [data-id="m-says"] .text').textContent === "建立頻道 #x，加入 @scout");

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
