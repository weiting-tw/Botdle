// A paused channel on the page, for an owner and for a member: that it is paused can be seen before
// opening it, before writing in it and before a bot is put in it, and all of that ends with the pause.
// web/app.js with a mocked Supabase client; what the database refuses is in supabase/tests/paused_channel_bots.sql.
//   cd web/tests && npm install jsdom@25 && node channel-paused.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-paused-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
w.HTMLElement.prototype.scrollIntoView = () => {};
w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event("close")); };
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", ME = "u1", BOSS = "u9", iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const chan = (id, name, more = {}) => ({ id, name, workspace_id: WS, hop_limit: 10, paused_at: null, daily_message_budget: null, created_by: ME, archived_at: null, archived_by: null, is_default: false, ...more });
const bot = (id, handle, name) => ({ id, handle, display_name: name, workspace_id: WS, created_by: ME });
const start = (role) => ({
  channels: [chan("c-dev", "dev", { paused_at: iso(60) }), chan("c-home", "general", { is_default: true }), chan("c-old", "old", { paused_at: iso(90), archived_at: iso(80) })],
  agents: [bot("a1", "orca", "Orca"), bot("a2", "finch", "Finch"), bot("a3", "wren", "Wren")], connectors: [],
  workspace_members: [{ workspace_id: WS, user_id: ME, role, display_name: "小安" }, { workspace_id: WS, user_id: BOSS, role: "owner", display_name: "阿哲" }],
  // Me: whoever made a channel manages it, also as a member of the workspace.
  channel_members: [["a1", "c-dev"], ["a2", "c-dev"], ["a1", "c-home"]].map(([a, c]) => ({ id: `${a}-${c}`, workspace_id: WS, kind: "agent", agent_id: a, channel_id: c, permission: "post" }))
    .concat(["c-dev", "c-home"].map((c) => ({ id: `me-${c}`, workspace_id: WS, kind: "human", user_id: ME, channel_id: c, permission: "admin" }))),
});
let T = start("owner"), authCb;
const writes = [], calls = [], heard = {};
function from(t) {
  const eq = []; let change = null;
  const q = { then: async (ok, no) => {
    const rows = (T[t] ?? []).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
    if (change) { writes.push([t, change]); for (const r of rows) Object.assign(r, change); }
    return Promise.resolve({ data: structuredClone(rows), error: null }).then(ok, no);
  } };
  for (const m of ["select", "gte", "gt", "lte", "lt", "in", "order", "limit", "or", "not"]) q[m] = () => q;
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  q.update = (c) => { change = c; return q; };
  q.insert = (row) => { const r = { then: (ok, no) => { writes.push([t, "insert", row]); return Promise.resolve({ data: null, error: null }).then(ok, no); }, select: () => r }; return r; };
  return q;
}
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => ({ data: [], error: null }), auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => ({ error: null }) },
  realtime: { setAuth: async () => {} },
  channel: () => { const c = { on: (_e, f, cb) => { heard[f.table] = cb; return c; }, subscribe: () => c }; return c; }, removeChannel: () => {},
}) };
let refuse = null;
globalThis.fetch = async (url, o) => {
  const p = String(url).replace("/api", ""), body = o?.body ? JSON.parse(o.body) : null, yes = (x) => ({ ok: true, json: async () => x });
  if (p === "/owner/bootstrap") return yes({ workspace: { id: WS, name: "W", owner_id: BOSS } });
  calls.push([p, body]);
  if (refuse) return { ok: false, status: 409, json: async () => ({ message: refuse }) };
  if (p === "/owner/connect") return yes({ connect_code: "bdd_x", expires_at: new Date(Date.now() + 1800000).toISOString(), agent: { handle: body.handle, display_name: body.display_name } });
  if (p === "/owner/pair/lookup") return yes({ requested_name: "Robin", requested_mode: "polling", capabilities: [], expires_at: iso(-600) });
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
let who = "";
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${who}${n}${ok ? "" : `  ${typeof info === "string" ? info : JSON.stringify(info) ?? ""}`}`); };
const reread = async () => { heard.channels({}); await wait(300); }; // the live connection says that a channel changed
const shut = () => { for (const x of d.querySelectorAll("dialog[open]")) x.close(); };
const li = (id) => [...$("channels").children].find((x) => x.dataset.id === id);
const rowSays = (id) => li(id).firstChild.textContent;
const go = async (id) => { li(id).firstChild.click(); await wait(); };
const type = (text) => { const b = $("body"); b.value = text; b.setSelectionRange(text.length, text.length); b.dispatchEvent(new Event("input", { bubbles: true })); };
const shown = (id) => !!$(id) && !$(id).hidden;
const text = (id) => $(id)?.textContent ?? "";
const pause = async (id, on) => { T.channels.find((c) => c.id === id).paused_at = on ? iso() : null; await reread(); }; // by someone else
const boxOf = (box, id) => $(box).querySelector(`input[value="${id}"]`);
const again = async (role, open = "c-dev") => { shut(); T = start(role); refuse = null; type(""); await reread(); await go(open); writes.length = calls.length = 0; };

for (const role of ["owner", "member"]) {
  who = `${role}: `;
  // ---- 1. the side bar ----
  await again(role, "c-home");
  check("a paused channel says so in its row, in words that are read out", rowSays("c-dev").includes("已暫停") && !li("c-dev").querySelector(".paused")?.closest("[aria-hidden]"), rowSays("c-dev"));
  check("the others don't, and an archived one stays on its shelf", !rowSays("c-home").includes("已暫停") && !li("c-old") && !text("archived-open").includes("暫停"), rowSays("c-home"));
  check("nothing over the message box of a channel that isn't paused", !shown("paused-note"));

  // ---- 2. in the channel ----
  await go("c-dev");
  const resume = () => $("paused-note")?.querySelector("button");
  check("over the message box: paused, and no bot will answer", shown("paused-note") && text("paused-note").includes("已暫停") && text("paused-note").includes("bot 不會回覆"), text("paused-note"));
  check("it stands right before the message box, which still works", $("paused-note")?.nextElementSibling?.id === "composer" && !$("composer").hidden);
  if (role === "owner") check("who may resume it can do so there", resume()?.textContent === "恢復", text("paused-note"));
  else check("who may not is told who can", $("paused-note") && !resume() && text("paused-note").includes("擁有者或管理員"), text("paused-note"));

  // ---- 3. calling a bot ----
  type("大家早");
  check("a message to people says nothing more", !shown("all-note"));
  type("@orca 早安");
  check("calling a bot: it won't get this, said before sending", shown("all-note") && text("all-note").includes("@orca 收不到"), text("all-note"));
  type("@all 早安");
  check("nor does anyone with @all, instead of whom it wakes", text("all-note").includes("@all 收不到") && !text("all-note").includes("叫醒"), text("all-note"));
  $("body").focus(); type("@fi");
  check("the list that opens on @ says it too", !$("mention-list").hidden && text("mention-list").includes("收不到"), text("mention-list"));
  type("@orca 早安"); $("composer").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true })); await wait();
  check("people can still write there", writes.some(([t, how, row]) => t === "messages" && how === "insert" && row.channel_id === "c-dev"), writes);

  // ---- 4. a new bot ----
  $("channel-gear").click(); await wait();
  const add = () => [...$("channel-bots").querySelectorAll(".add-bot")];
  check("a bot from elsewhere is listed, can't be added, and it says why", add().length === 1 && add()[0].disabled && text("channel-bots").includes("頻道已暫停，恢復後才能加 bot"), text("channel-bots"));
  check("the bots that are in stay, and can be taken out", $("channel-bots").querySelectorAll(".remove-bot:not(:disabled)").length === 2);
  shut();

  // ---- the pause ends: all of it goes, on every screen ----
  type("@orca 早安");
  $("channel-gear").click(); await wait();
  await pause("c-dev", false);
  check("resumed by someone else: every sign of it is gone", !rowSays("c-dev").includes("已暫停") && $("paused-note")?.hidden && !shown("all-note") && add().length === 1 && !add()[0].disabled && !text("channel-bots").includes("恢復後"), [rowSays("c-dev"), text("paused-note"), text("all-note")]);
  await pause("c-dev", true);
  check("paused by someone else: it is all there again", rowSays("c-dev").includes("已暫停") && shown("paused-note") && shown("all-note") && add()[0]?.disabled);
  shut();

  // ---- finding it ----
  $("search-open").click(); await wait();
  check("search says it", $("hit-c-c-dev")?.textContent.includes("已暫停") && !$("hit-c-c-home")?.textContent.includes("已暫停"), $("hit-c-c-dev")?.textContent);
  shut();
}

// ---- resuming it over the message box ----
who = "owner: ";
await again("owner");
$("paused-note")?.querySelector("button")?.focus(); $("paused-note")?.querySelector("button")?.click(); await wait(20);
check("resuming there is saved, and at once nothing says paused", writes[0]?.[1].paused_at === null && $("paused-note")?.hidden && !rowSays("c-dev").includes("已暫停"), writes);
check("the keyboard goes on in the message box", d.activeElement === $("body"), d.activeElement?.id);
await again("owner", "c-home");
li("c-dev").querySelector(".channel-more").click(); await wait(10);
$("channel-menu").querySelector('[data-do="resume"]').click(); await wait(20);
check("so does the row of a channel that is not open, resumed from its menu", !rowSays("c-dev").includes("已暫停"), rowSays("c-dev"));

// ---- a new bot, by a code ----
await again("owner");
await pause("c-dev", false);
$("add-open").click(); $("pick-code").click();
// As left by the bot connected before: both picked. That is how a new one got into a channel paused since.
for (const id of ["c-dev", "c-home"]) boxOf("connect-channels", id).checked = true;
await pause("c-dev", true);
const off = boxOf("connect-channels", "c-dev"), label = off.closest("label");
check("the form lists the paused channel and says so", label.textContent.includes("已暫停") && text("connect-channels").includes("頻道已暫停，恢復後才能加 bot"), text("connect-channels"));
check("it can't be picked, also when it was before", off.disabled && !off.checked && boxOf("connect-channels", "c-home").checked && !boxOf("connect-channels", "c-home").disabled);
$("connect-name").value = "Robin"; $("connect-handle").value = "robin";
$("connect-form").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true })); await wait();
check("the code is for the open channel only", JSON.stringify(calls.find(([p]) => p === "/owner/connect")?.[1].channel_ids) === '["c-home"]', calls);
await pause("c-dev", false);
check("resumed: it can be picked again, and isn't by itself", !boxOf("connect-channels", "c-dev").disabled && !boxOf("connect-channels", "c-dev").checked && !text("connect-channels").includes("暫停"), text("connect-channels"));
$("connect-other").click();

// ---- by a pairing code, while the paused channel is open ----
await again("owner");
$("add-open").click(); $("pick-pair").click();
$("pair-code").value = "ABCD-EFGH"; $("pair-lookup").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true })); await wait();
check("a pairing code: the same, though it is the channel that is open", boxOf("pair-channels", "c-dev")?.disabled && !boxOf("pair-channels", "c-dev").checked && text("pair-channels").includes("恢復後才能加 bot"), text("pair-channels"));
boxOf("pair-channels", "c-home").checked = true;
await pause("c-dev", false);
check("resumed: at once, with what was picked", !boxOf("pair-channels", "c-dev").disabled && boxOf("pair-channels", "c-home").checked && !text("pair-channels").includes("暫停"), text("pair-channels"));
shut();

// ---- the built-in bot, and what the hub says ----
await again("owner"); $("add-open").click();
check("the built-in bot can't be added there, and it says why", $("add-hosted-echo").disabled && shown("add-echo-paused") && text("add-echo-paused").includes("頻道已暫停"), text("add-hosted-echo"));
await pause("c-dev", false);
check("resumed: it can", !$("add-hosted-echo").disabled && !shown("add-echo-paused") && shown("add-echo-help"));
refuse = "channel_paused: this channel is paused; a bot can join it once it is resumed";
$("add-hosted-echo").click(); await wait();
check("paused in that very moment: the refusal is in plain words", text("toast").includes("這個頻道已暫停") && !text("toast").includes("channel_paused"), text("toast"));

// ---- English ----
await again("owner"); setLang("en"); await wait(); type("@orca hi");
check("in English", rowSays("c-dev").includes("Paused") && text("paused-note").includes("Bots won't reply") && text("all-note").includes("@orca won't get this message"), [text("paused-note"), text("all-note")]);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
