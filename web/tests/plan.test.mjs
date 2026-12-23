// The page when limits or invite codes are on, and that nothing shows while they are off.
//   cd web/tests && npm install jsdom@25 && node plan.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-plan-"));
const dom = new JSDOM(fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, ""), { url: "http://localhost:3000/", pretendToBeVisual: true });
const w = dom.window, d = w.document;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const U = "u1", WS = "ws1", CH = "ch1", at = new Date().toISOString();
const bot = (id, handle, x) => ({ id, handle, display_name: handle, workspace_id: WS, created_by: U, ...x });
const system = (id, event) => ({ id, sender_kind: "system", type: "status", body: "from the database", created_at: at, hop: 0, meta: { event, agent_id: "a1", handle: "fast", display_name: "fast" } });
const tables = {
  channels: [{ id: CH, name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: [bot("a1", "fast", { plan_pause: "rate" }), bot("a2", "spent", { plan_pause: "quota" }), bot("a3", "nounit", { plan_pause: "connections" }), bot("a4", "fine", { plan_pause: null })],
  connectors: ["a1", "a2", "a3", "a4"].map((a) => ({ id: "c" + a, agent_id: a, mode: "polling", status: "connected", last_poll_at: at, capabilities: [], version: "botdle-py/0.1.0" })),
  channel_members: [],
  messages: [
    { id: "m1", sender_kind: "human", sender_user_id: U, type: "task_request", body: "@fast do it", mentioned_agent_ids: ["a1"], created_at: at, hop: 0 },
    system("m2", "bot_rate_paused"), system("m3", "bot_quota_reached")],
  message_state_log: [{ id: 1, message_id: "m1", state: "published", at }, { id: 2, message_id: "m1", state: "failed", reason_code: "plan_paused", at, detail: { agent_id: "a1", plan: "rate" } }],
  task_assignments: [{ id: 1, message_id: "m1", agent_id: "a1", state: "plan_paused" }],
};
let authCb, insertError = null;
globalThis.__mock = { createClient: () => ({
  from: (t) => {
    const q = { then: (res, rej) => Promise.resolve({ data: structuredClone(tables[t] ?? []), error: null }).then(res, rej) };
    for (const m of ["select", "eq", "is", "order", "limit", "gte", "in", "delete", "update"]) q[m] = () => q;
    q.insert = () => { q.then = (res, rej) => Promise.resolve({ data: null, error: insertError }).then(res, rej); return q; };
    return q;
  },
  auth: { onAuthStateChange: (cb) => { authCb = cb; } },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; }, removeChannel: () => {},
}) };
let stale = null, invited = false, refuse = null, plan = { enforced: false };
const calls = [];
globalThis.fetch = async (url, opts) => {
  const p = url.split("/functions/v1/api")[1];
  if (!p) return new Response("");
  const body = JSON.parse(opts.body || "{}");
  calls.push([p, body]);
  if (opts.headers.Authorization === `Bearer ${stale}`) return new Response(JSON.stringify({ message: "expired" }), { status: 401 });
  const no = (status, message) => new Response(JSON.stringify({ message }), { status });
  if (p === "/owner/bootstrap") return invited ? Response.json({ workspace: { id: WS, name: "Mine", owner_id: U } }) : no(403, "invite_required: enter an invite code to start using Botdle");
  if (p === "/owner/invites/redeem") { if (refuse) return no(409, refuse); invited = true; return Response.json({ status: "ok" }); }
  if (p === "/owner/plan") return plan ? Response.json(plan) : no(404, "not found");
  return Response.json({});
};
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "((f) => { globalThis.__tick = f; })("));
await import(path.join(tmp, "app.mjs"));
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
let ok = 0, n = 0;
const check = (name, yes, info = "") => { n++; if (yes) ok++; console.log((yes ? "PASS " : "FAIL ") + name + (yes ? "" : "  " + info)); };

// --- an invite code is needed
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.test" } });
await wait(200);
const form = () => d.getElementById("invite-form"), loading = d.getElementById("loading");
check("a new person is asked for an invite code", !!form() && !loading.hidden && loading.textContent.includes("邀請碼"), loading.textContent);
const submit = async (code) => {
  if (!form()) return;
  d.getElementById("invite-code").value = code;
  form().dispatchEvent(new w.Event("submit", { cancelable: true, bubbles: true }));
  await wait(200);
};
for (const [why, says] of [["invalid", "找不到"], ["revoked", "收回"], ["expired", "過期"], ["used_up", "用過"], ["trial_used", "已經用過"], ["rate_limited", "10 分鐘"], ["no_email", "email"]]) {
  refuse = `invite_${why}: x`;
  await submit("AAAA");
  check(`refused as ${why}: says so, and can be tried again`, form()?.querySelector("[role=status]").textContent.includes(says) && !form().querySelector("button").disabled, loading.textContent);
}
refuse = null;
// The person was away to get the code, and the sign-in was renewed meanwhile.
authCb("TOKEN_REFRESHED", { access_token: "jwt2", user: { id: U, email: "me@example.test" } });
stale = "jwt";
await submit("BBBB-CCCC");
stale = null;
check("a good code goes to the hub and lets the person in", calls.some(([p, b]) => p === "/owner/invites/redeem" && b.code === "BBBB-CCCC") && !d.getElementById("app").hidden && loading.hidden);

// --- bots stopped by the plan
if (!invited || d.getElementById("app").hidden) { invited = true; authCb("SIGNED_OUT", null); authCb("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.test" } }); await wait(200); }
const row = (h) => [...d.querySelectorAll("#bots li.bot")].find((li) => li.textContent.includes(`@${h}`));
check("the list marks the stopped bots and no other", ["fast", "spent", "nounit"].every((h) => row(h)?.textContent.includes("方案暫停")) && !row("fine")?.textContent.includes("方案暫停"));
const sheet = (h) => { row(h).click(); return d.getElementById("bot-body"); };
const resume = (b) => [...b.querySelectorAll("button")].find((x) => x.textContent === "讓它繼續");
check("a bot that sent too much says so and can be resumed", sheet("fast").textContent.includes("發太多訊息") && !!resume(sheet("fast")));
resume(sheet("fast"))?.click(); await wait();
check("the button calls the hub for that bot", calls.some(([p]) => p === "/owner/agents/a1/resume"));
check("the others say why, and have no button", sheet("spent").textContent.includes("額度用完") && !resume(sheet("spent")) && sheet("nounit").textContent.includes("連線單位") && !resume(sheet("nounit")));
check("a bot that is not stopped says nothing about plans", !/方案|連線單位|額度/.test(sheet("fine").textContent));
const text = d.getElementById("messages").textContent;
check("its task says 方案暫停, not 逾時", d.querySelector("#messages .card .pill")?.textContent === "方案暫停" && !text.includes("逾時"), text);
check("the chain says why, and what to do", text.includes("被方案暫停了") && text.includes("交給別的 bot"), text);
check("both notices are in the reader's language", text.includes("已暫停。擁有者") && text.includes("名下的 bot 都先暫停") && !text.includes("from the database"), text);
insertError = { message: "human_rate: at most 30 messages a minute, wait a moment" };
const box = d.querySelector("#composer textarea") ?? d.querySelector("form textarea");
box.value = "hi"; box.form.dispatchEvent(new w.Event("submit", { cancelable: true, bubbles: true })); await wait(150);
check("sending too fast says so", d.body.textContent.includes("訊息傳得太快"));

// --- what it costs
const signIn = async (p) => { plan = p; authCb("SIGNED_OUT", null); authCb("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.test" } }); await wait(200); };
const line = () => { const x = d.getElementById("plan-line"); return !x || x.hidden ? "" : x.textContent; };
const free = { id: "free", name: "Free", currency: "USD", price_month: 0, price_year: null, intro_price_month: null, intro_until: null };
const pro = { id: "pro", name: "Pro", currency: "USD", price_month: 5, price_year: null, intro_price_month: 3, intro_until: null };
const on = (x, mine = "free") => ({ enforced: true, plan: mine, plans: [free, { ...pro, ...x }] });
check("while limits are off no price is shown", line() === "", line());
await signIn(null);
check("nor when the hub does not know the route yet", !d.getElementById("app").hidden && line() === "", line());
await signIn(on({}));
check("the introductory price, with the regular one", line().includes("試營運 US$3／月（正式 US$5）"), line());
check("which plan the person is on, and no yearly price", line().includes("目前方案：Free") && !line().includes("年"), line());
await signIn(on({ intro_until: new Date(Date.now() + 86400000).toISOString() }));
check("with an end that has not come it is the same", line().includes("試營運 US$3／月（正式 US$5）"), line());
await signIn(on({ intro_until: new Date(Date.now() + 700).toISOString() }));
const before = line();
await wait(800); globalThis.__tick(); // the page's own clock, no answer from the hub yet
check("a page left open goes to the regular price when it ends", before.includes("試營運") && line().includes("US$5／月") && !line().includes("試營運"), `${before} -> ${line()}`);
await signIn(on({ intro_price_month: null }, "pro"));
check("after it only the regular price", line().includes("目前方案：Pro") && line().includes("US$5／月") && !line().includes("試營運"), line());
await signIn(on({ intro_price_month: null, price_year: 50 }));
check("a yearly price shows once it is set", line().includes("US$5／月") && line().includes("US$50／年"), line());
await signIn(on({ intro_price_month: 2.5, currency: "TWD" }));
check("other amounts and currencies", line().includes("TWD 2.5／月"), line());
// --- changed in the database while the page is open
const back = async () => { w.dispatchEvent(new w.Event("focus")); await wait(); };
await signIn(on({}));
plan = on({ intro_until: new Date(Date.now() + 500).toISOString() });
await back();
const still = line();
await wait(600); globalThis.__tick();
check("an end that is set later is noticed when the reader comes back", still.includes("試營運") && line().includes("US$5／月") && !line().includes("試營運"), `${still} -> ${line()}`);
plan = on({ price_month: 6, intro_price_month: null }, "pro");
await back();
check("so are another plan and another price", line().includes("目前方案：Pro") && line().includes("US$6／月"), line());
plan = null;
await back();
check("no answer changes nothing", line().includes("US$6／月"), line());
plan = { enforced: false };
const real = Date.now, asked = () => calls.filter(([p]) => p === "/owner/plan").length;
let was = asked();
globalThis.__tick(); await wait();
check("a page that is only left open does not ask every few seconds", asked() === was && line() !== "", `${asked() - was}`);
Date.now = () => real() + 6 * 60000;
authCb("TOKEN_REFRESHED", { access_token: "jwt3", user: { id: U, email: "me@example.test" } });
globalThis.__tick(); await wait(); Date.now = real;
check("but within minutes it does: limits switched off, no price", asked() === was + 1 && line() === "", line());
await signIn(on({}));
authCb("SIGNED_OUT", null);
check("signed out, nothing of it is left", line() === "");

console.log(`\n${ok}/${n} passed`);
process.exit(ok === n ? 0 : 1);
