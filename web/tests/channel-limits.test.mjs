// A channel's pause and daily bot messages on the page: who sees what, what is
// saved, and what a refusal says. web/app.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node channel-limits.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-limits-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", ME = "u1", BOSS = "u9", RESET = "2026-12-25T00:00:00Z";
const T = {
  workspaces: [{ id: WS, name: "W", owner_id: BOSS }],
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10, paused_at: null, daily_message_budget: null }],
  agents: [], connectors: [], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], channel_members: [], channel_briefs: [], messages: [],
  workspace_members: [{ workspace_id: WS, user_id: ME, role: "member" }],
};
let usage = { bot_messages_today: 3, starts_over_at: RESET }, refuse = null;
const updates = [];
function from(t) {
  const eq = []; let change = null;
  const q = { then: async (ok, no) => {
    const rows = T[t].filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
    if (change) {
      updates.push([t, change]);
      if (refuse) return Promise.resolve(refuse === "no row" ? { data: [], error: null } : { data: null, error: new Error(refuse) }).then(ok, no);
      for (const r of rows) Object.assign(r, change);
    }
    return Promise.resolve({ data: structuredClone(rows), error: null }).then(ok, no);
  } };
  for (const m of ["order", "limit", "gte", "is", "in", "select"]) q[m] = () => q;
  q.update = (c) => { change = c; return q; };
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  return q;
}
let authCb, sub;
globalThis.__mock = { createClient: () => ({
  from, rpc: async (fn) => fn === "task_list" ? { data: null, error: { code: "PGRST202" } } : fn === "channel_usage" ? (usage ? { data: usage, error: null } : { data: null, error: new Error("no such function") }) : { data: [], error: null },
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => (sub = { on: () => sub, subscribe: (cb) => { sub.status = cb; return sub; } }),
  removeChannel: () => {},
}) };
globalThis.fetch = async (url) => url.endsWith("/owner/bootstrap") ? { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: BOSS } }) } : { ok: false };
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
const toast = () => $("toast").hidden ? "" : $("toast").textContent;
const text = () => $("channel-limits")?.textContent ?? "";
const open = async (as) => { d.activeElement?.blur(); T.workspace_members[0].role = as; $("channel-sheet").open = false; $("channel-gear").click(); await wait(400); };
const type = async (value) => { const inp = $("channel-budget"); if (!inp) return; inp.focus(); inp.value = value; inp.dispatchEvent(new w.Event("change")); await wait(400); };
const option = () => $("channel-pause")?.querySelector("b").textContent;
// Pausing asks first, resuming doesn't.
const press = async () => { $("channel-pause")?.click(); await wait(50); if ($("ask").open) $("ask-yes").click(); await wait(400); };

authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: "me@example.com" } });
await wait(); sub.status("SUBSCRIBED"); await wait();

// --- a member looks
await open("member");
check("a member sees today's count", text().includes("今天已發 3 則，不限制"), text());
check("and when it starts over, by their own clock, and that it is theirs", text().includes("你這裡的時間") && !text().includes("UTC") && text().includes(new Date(RESET).toLocaleTimeString("zh-Hant", { hour: "2-digit", minute: "2-digit", hour12: false })), text());
check("but has nothing to change it with, and is told who can", $("channel-limits") && !$("channel-limits").querySelector("input, button") && !$("channel-pause") && text().includes("只有工作區的擁有者和管理員"), text());

// --- an admin sets the number
await open("admin");
check("an admin gets an empty box for no limit", $("channel-budget")?.value === "" && $("channel-budget").placeholder === "不限制");
await type("20");
check("a number is saved", JSON.stringify(updates.at(-1)) === '["channels",{"daily_message_budget":20}]', JSON.stringify(updates));
check("shown at once, with the keyboard still in the box", text().includes("今天已發 3 則，上限 20 則") && d.activeElement?.id === "channel-budget" && toast().includes("每天最多發 20 則"), text() + toast());
const n = updates.length;
for (const bad of ["0", "-3", "2.5", "100001"]) {
  await type(bad);
  check(`${bad} is refused and put back`, updates.length === n && $("channel-budget")?.value === "20" && toast().includes("1 到 100000"), `${updates.length} ${$("channel-budget")?.value} ${toast()}`);
}
// A number box holding "1e" or "-" has the value "" in a browser, and says badInput.
Object.defineProperty($("channel-budget"), "validity", { value: { badInput: true }, configurable: true });
await type("");
check("what is not a number is refused, not taken as no limit", updates.length === n && $("channel-budget")?.value === "20" && toast().includes("1 到 100000"), `${JSON.stringify(updates.at(-1))} ${toast()}`);
delete $("channel-budget").validity; // the box stays the same one
usage = { ...usage, bot_messages_today: 20 };
await open("admin");
check("used up is said", text().includes("今天用完了"), text());
await type("");
check("empty takes the limit away", JSON.stringify(updates.at(-1)) === '["channels",{"daily_message_budget":null}]' && text().includes("不限制") && !text().includes("今天用完了"), JSON.stringify(updates.at(-1)));

// --- pausing
d.activeElement?.blur();
const before = updates.length;
$("channel-pause").click(); await wait();
check("pausing asks first, and says what happens and what bots miss", $("ask").open && updates.length === before && $("ask-text").textContent.includes("bot 先不回應，頻道和訊息都還在，隨時可以恢復。") && $("ask-text").textContent.includes("暫停期間的訊息，恢復後不會補送給 bot"), $("ask-text").textContent);
$("ask-no").click(); await wait();
check("not pausing after all changes nothing", !$("ask").open && updates.length === before && !$("channel-paused") && option() === "暫停", option());
check("the settings say what bots miss, too, and have one button for it, outside the daily limit", $("channel-options").textContent.includes("暫停期間的訊息，恢復後不會補送給 bot") && !$("channel-limits").querySelector("button") && d.querySelectorAll("#channel-pause").length === 1);
await press();
check("pausing is saved", updates.at(-1)?.[1].paused_at, JSON.stringify(updates.at(-1)));
check("and shown: in the settings, on the button, and at the top of the channel", $("channel-paused")?.textContent.includes("已暫停") && option() === "恢復" && $("channel-sub").textContent.startsWith("已暫停"), $("channel-sub").textContent);
check("since when: just now", $("channel-paused")?.textContent === "已暫停 · 剛剛", $("channel-paused")?.textContent);
check("and what it means for the messages meanwhile", $("channel-options").textContent.includes("不會補送給 bot"), $("channel-options").textContent);
T.channels[0].paused_at = new Date(Date.now() - 300000).toISOString(); sub.status("SUBSCRIBED"); await wait(400);
check("or how long ago", $("channel-paused")?.textContent === "已暫停 · 5 分鐘前", $("channel-paused")?.textContent);
const speak = async (lang) => { const box = [...d.querySelectorAll("select")].find((x) => [...x.options].some((o) => o.value === lang)); box.value = lang; box.dispatchEvent(new w.Event("change", { bubbles: true })); await wait(300); };
await speak("en");
check("in English too", $("channel-paused")?.textContent === "Paused 5 min ago", $("channel-paused")?.textContent);
T.channels[0].paused_at = new Date().toISOString(); sub.status("SUBSCRIBED"); await wait(400);
check("and just now", $("channel-paused")?.textContent === "Paused just now", $("channel-paused")?.textContent);
await speak("zh-Hant");
await open("member");
check("a member sees that it is paused", $("channel-paused") && !$("channel-pause"), $("channel-options").textContent);
await open("admin");
$("channel-pause").click(); await wait(50);
check("resuming doesn't ask", !$("ask").open);
await wait(400);
check("resuming is saved and shown", updates.at(-1)?.[1].paused_at === null && !$("channel-paused") && option() === "暫停" && !$("channel-sub").textContent.includes("已暫停"), text());

// --- the hub says no
refuse = "workspace owner or admin required";
await press();
check("a refusal is said, and nothing looks changed", toast().includes("沒存成功") && !$("channel-paused") && $("channel-pause") && !$("channel-pause").disabled, toast());
refuse = "no row";
await type("7");
check("so is a change that reached no row", toast().includes("沒有權限") && $("channel-budget")?.value === "", toast());
refuse = null;

// --- news while the number of turns is being typed
await open("admin");
const hops = $("channel-settings").querySelector(".hop-limit"); hops.focus(); hops.value = "1"; // on the way to 15
usage = { ...usage, bot_messages_today: 7 }; T.channels[0].name = "renamed"; sub.status("SUBSCRIBED"); await wait(400);
check("it stays as typed, with the keyboard in it, and the rest follows", d.activeElement === hops && hops.isConnected && hops.value === "1" && $("channel-sheet-title").textContent.includes("renamed") && text().includes("今天已發 7 則"), `${hops.isConnected} ${text()}`);
check("the whole name of a limit leads to its box", [...$("channel-settings").querySelectorAll("label[for]")].map((l) => l.htmlFor).join() === "channel-hops,channel-budget");
hops.value = "10"; hops.blur();

// --- a hub without the count
usage = null;
await open("admin");
check("without the count the settings still work", $("channel-budget") && $("channel-pause") && !text().includes("今天已發"), text());

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
