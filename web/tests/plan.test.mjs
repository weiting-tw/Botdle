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
    system("m2", "bot_rate_paused"), system("m3", "bot_quota_reached"),
    { ...system("m4", "plan_choose_bots"), body: "plan from the database", meta: { event: "plan_choose_bots", kept: "@fast @spent", until: at } },
    { ...system("m5", "plan_bots_kept"), body: "plan from the database", meta: { event: "plan_bots_kept", kept: "@fast @spent" } }],
  message_state_log: [{ id: 1, message_id: "m1", state: "published", at }, { id: 2, message_id: "m1", state: "failed", reason_code: "plan_paused", at, detail: { agent_id: "a1", plan: "rate" } }],
  task_assignments: [{ id: 1, message_id: "m1", agent_id: "a1", state: "plan_paused" }],
};
let authCb, insertError = null, slow = null; // slow: what the messages wait for
globalThis.__mock = { createClient: () => ({
  from: (t) => {
    const q = { then: (res, rej) => Promise.resolve(t === "messages" ? slow : null).then(() => ({ data: structuredClone(tables[t] ?? []), error: null })).then(res, rej) };
    for (const m of ["select", "eq", "is", "order", "limit", "gte", "in", "delete", "update"]) q[m] = () => q;
    q.insert = () => { q.then = (res, rej) => Promise.resolve({ data: null, error: insertError }).then(res, rej); return q; };
    return q;
  },
  auth: { onAuthStateChange: (cb) => { authCb = cb; } },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; }, removeChannel: () => {},
}) };
let stale = null, invited = false, refuse = null, plan = { enforced: false };
const calls = [];
let trial = null; // what starting one answers
globalThis.fetch = async (url, opts) => {
  const p = url.split("/functions/v1/api")[1];
  if (!p) return new Response("");
  const body = JSON.parse(opts.body || "{}");
  calls.push([p, body]);
  if (opts.headers.Authorization === `Bearer ${stale}`) return new Response(JSON.stringify({ message: "expired" }), { status: 401 });
  const no = (status, message) => new Response(JSON.stringify({ message }), { status });
  if (p === "/owner/bootstrap") return invited ? Response.json({ workspace: { id: WS, name: "Mine", owner_id: U } }) : no(403, "invite_required: enter an invite code to start using Botdle");
  if (p === "/owner/invites/redeem") { if (!body.code) return Response.json({ status: "none" }); if (refuse) return no(409, refuse); invited = true; return Response.json({ status: "ok" }); }
  if (p === "/owner/plan/trial") return trial ? Response.json(trial) : no(409, "plan_trial: this email address already had a trial");
  if (p.startsWith("/owner/plan")) return plan ? Response.json(plan) : no(404, "not found");
  return Response.json({});
};
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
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
check("the list marks the stopped bots and no other", ["fast", "spent", "nounit"].every((h) => row(h)?.textContent.includes("到上限，已暫停")) && !row("fine")?.textContent.includes("到上限，已暫停"));
const sheet = (h) => { row(h).click(); return d.getElementById("bot-body"); };
const resume = (b) => [...b.querySelectorAll("button")].find((x) => x.textContent === "讓它繼續");
check("a bot that sent too much says so and can be resumed", sheet("fast").textContent.includes("發太多訊息") && !!resume(sheet("fast")));
resume(sheet("fast"))?.click(); await wait();
check("the button calls the hub for that bot", calls.some(([p]) => p === "/owner/agents/a1/resume"));
check("the others say why, and have no button", sheet("spent").textContent.includes("這個月的 bot 訊息用完了") && !resume(sheet("spent")) && sheet("nounit").textContent.includes("能同時在線的 bot 滿了") && !resume(sheet("nounit")));
check("a bot that is not stopped says nothing about plans", !/方案|連線單位|額度|到上限|到了上限|用完/.test(sheet("fine").textContent));
const text = d.getElementById("messages").textContent;
check("its task says 到上限，已暫停, not 逾時", d.querySelector("#messages .card .pill")?.textContent === "到上限，已暫停" && !text.includes("逾時"), text);
check("the chain says why, and what to do", text.includes("到了上限，已暫停") && text.includes("交給別的 bot"), text);
check("what the channel is told about a plan has the reader's words and dates", text.includes("沒選的話") && text.includes("這裡只會留下：@fast @spent") && text.includes("@fast @spent") && !text.includes("plan from the database"), text);
check("both notices are in the reader's language", text.includes("已暫停。bot 的主人") && text.includes("名下的 bot 都先暫停") && !text.includes("from the database"), text);
insertError = { code: "54000", message: "human_rate: at most 30 messages a minute, wait a moment" };
const box = d.querySelector("#composer textarea") ?? d.querySelector("form textarea");
box.value = "hi"; box.form.dispatchEvent(new w.Event("submit", { cancelable: true, bubbles: true })); await wait(150);
check("sending too fast says so", d.body.textContent.includes("訊息傳得太快"));

// --- what it costs
const signIn = async (p) => { plan = p; authCb("SIGNED_OUT", null); authCb("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.test" } }); await wait(200); };
const planSheet = () => d.getElementById("plan-body")?.textContent ?? "";
const nav = () => d.getElementById("plan-open"), line = () => { if (nav().hidden) return ""; if (!d.getElementById("settings-sheet").open || d.getElementById("set-plan").hidden) nav().click(); return `${d.getElementById("plan-name").textContent} ${planSheet()}`; };
const free = { id: "free", name: "Free", currency: "USD", price_month: 0, price_year: null, intro_price_month: null, intro_until: null };
const pro = { id: "pro", name: "Pro", currency: "USD", price_month: 5, price_year: null, intro_price_month: 3, intro_until: null };
const mine = (id, units, kept = true) => ({ agent_id: id, handle: id, display_name: id, units, kept });
const on = (x, now = "free", more = {}) => ({ enforced: true, plan: now, source: now === "pro" ? "manual" : "default", expires_at: null, leaving: false, light_per_bot: 4,
  plans: [{ ...free, bots: 3, bot_messages_per_month: 3000 }, { ...pro, bots: 10, bot_messages_per_month: 30000, ...x }],
  bot_messages: { used: 12 }, connection_units: { used: 2.25 }, choice: { plan: now, units: now === "pro" ? 10 : 3, from: null, made: false, bots: [mine("a1", 1)] }, ...more });
check("while limits are off no price is shown", line() === "", line());
await signIn(null);
check("nor when the hub does not know the route yet", !d.getElementById("app").hidden && line() === "", line());
{
  const offer = on({}, "free", { trial: { plan: "pro", days: 14 } }), button = () => d.getElementById("plan-trial");
  await signIn(on({}));
  check("no trial to start, or a hub that doesn't know it: no button", !line().includes("試用") && !button(), line());
  await signIn(offer);
  check("the trial: how long, and what comes after", line().includes("免費試用 Pro 14 天") && line().includes("不用綁卡") && line().includes("每個 email 只能試用一次") && button()?.textContent === "開始試用", line());
  trial = on({}, "pro", { source: "trial", expires_at: new Date(Date.now() + 14 * 864e5).toISOString(), trial: null });
  button().click(); button()?.click(); await wait(100);
  check("one press, one request; then the plan, its end and no button", calls.filter(([p]) => p === "/owner/plan/trial").length === 1 && planSheet().includes("目前方案：Pro") && planSheet().includes("會改回 Free") && !button(), planSheet());
  await signIn(offer); line(); trial = null;
  button().click(); await wait(100);
  check("refused: the button can be pressed again, and the page says why", button() && !button().disabled && d.getElementById("toast").textContent.includes("現在不能開始試用"), d.getElementById("toast").textContent);
}
await signIn(on({}));
check("the introductory price, with the regular one", line().includes("試營運 US$3／月（正式 US$5）"), line());
check("which plan the person is on, and no yearly price", line().includes("目前方案：Free") && !line().includes("年"), line());
{
  const withTasks = (used, one, other, more) => { const p = on({}); p.plans[0].tasks = one; p.plans[1].tasks = other; return { ...p, tasks: { used, limit: one }, ...more }; };
  const rows = () => [...d.querySelectorAll("#plan-body .plan")].map((n) => n.textContent);
  check("a hub without a number of tasks: nothing about them", !line().includes("任務"), line());
  await signIn(withTasks(2, 2, null));
  check("a hub that doesn't say how often: no line, and the words for a minute", !line().includes("以上收一次訊息的 bot") && line().includes("隔一分鐘以上"), line());
  const timed = (now) => { const p = on({ poll_seconds: 60 }, now); p.plans[0].poll_seconds = 300; return { ...p, light_per_bot: 2 }; };
  await signIn(timed("free"));
  check("how often a bot can pick up messages, on each plan", line().includes("2 個只算 1 個") && rows()[0].includes("每 5 分鐘以上收一次訊息的 bot，每個只算 0.5 個") && rows()[1].includes("每 1 分鐘以上收一次訊息的 bot，每個只算 0.5 個"), line());
  check("on Free: from five minutes on, and how to get there", line().includes("隔 5 分鐘以上") && line().includes("--interval 300 --max-interval 300") && line().includes("幾乎一直") && line().includes("約 10 分鐘算 1 個"), line());
  await signIn(timed("pro"));
  check("on Pro: from a minute on", line().includes("隔一分鐘以上") && !line().includes("--interval 300"), line());
  await signIn(withTasks(2, 2, null));
  check("how many tasks are unfinished, and what each plan gives", line().includes("未完成的任務 2 個，同時最多 2 個") && rows()[0].includes("同時最多 2 個未完成的任務") && rows()[1].includes("任務數量不限"), line());
  await signIn(withTasks(5, 2, null)); check("more than the plan has room for: as it is", line().includes("未完成的任務 5 個，同時最多 2 個"), line());
  await signIn(withTasks(5, null, null)); check("no limit: no number of one's own", !line().includes("未完成的任務") && rows().every((x) => x.includes("任務數量不限")), line());
  await signIn(withTasks(2, 2, null, { enforced: false })); check("while limits are off nothing of it", line() === "", line());
  const { setLang } = await import(path.join(tmp, "i18n.js"));
  setLang("en"); await signIn(withTasks(1, 1, null)); check("in English, also of one", line().includes("Unfinished tasks: 1 of 1") && rows()[0].includes("1 unfinished task at a time") && rows()[1].includes("No limit on tasks"), line());
  setLang("zh-Hant");
}
{
  const withSpaces = (one, other, more) => { const p = on({}); p.plans[0].workspaces = one; p.plans[1].workspaces = other; return { ...p, ...more }; };
  const rows = () => [...d.querySelectorAll("#plan-body .plan")].map((n) => [...n.children].map((x) => x.textContent));
  await signIn(on({})); check("a hub that doesn't say how many workspaces: nothing about them", line().includes("目前方案") && !line().includes("工作區"), line());
  await signIn(withSpaces(1, 5)); line();
  check("how many workspaces of one's own each plan gives", rows()[0].at(-1) === "最多自己開 1 個工作區" && rows()[1].at(-1) === "最多自己開 5 個工作區", rows());
  await signIn(withSpaces(1, 5, { enforced: false })); check("... nothing while limits are off", line() === "", line());
  const { setLang } = await import(path.join(tmp, "i18n.js"));
  setLang("en"); await signIn(withSpaces(1, 5)); line();
  check("... in English, also of one", rows()[0].at(-1) === "1 workspace of your own" && rows()[1].at(-1) === "Up to 5 workspaces of your own", rows());
  setLang("zh-Hant");
}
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
// --- what the plan means, the end of a price, and which bots to keep
const days = (n) => new Date(Date.now() + n * 86400000).toISOString();
const note = () => d.getElementById("plan-note")?.hidden === false ? d.getElementById("plan-note").textContent : "";
const press = async (box, words) => { [...(box?.querySelectorAll("button") ?? [])].find((x) => x.textContent.includes(words))?.click(); await wait(); };
const last = (route) => calls.filter(([p]) => p === route).at(-1)?.[1];
await signIn(on({}));
nav().click(); await wait();
check("a plan is said in bots", planSheet().includes("最多 3 個 bot 同時在線") && planSheet().includes("最多 10 個 bot 同時在線") && planSheet().includes("4 個只算 1 個"), planSheet());
check("no plan has 🔒 channels: not a word of them", !planSheet().includes("🔒"));
{ const both = on({}); both.plans[1].e2e_channels = true; await signIn(both); nav().click(); await wait(); }
check("the plan that has 🔒 channels says so as the terms do, the other doesn't", [...d.querySelectorAll("#plan-body .plan")].map((x) => x.textContent.includes("可以開或加入 🔒 頻道")).join() === "false,true", planSheet());
await signIn(on({})); nav().click(); await wait();
check("and how a bot becomes one of those, and what a webhook counts", planSheet().includes("--interval 90 --max-interval 90") && planSheet().includes("webhook") && planSheet().includes("25 分鐘") && !planSheet().includes("30 秒"), planSheet());
check("nothing to do, nothing said", note() === "" && !d.querySelector("#plan-body input"), note());
await signIn(on({ intro_until: days(31) }, "pro"));
check("31 days before the introductory price ends: nothing yet", note() === "", note());
await signIn(on({ intro_until: days(29) }, "pro"));
check("within 30 days who pays it is told, with the price that follows", note().includes("US$3") && note().includes("US$5") && note().includes("Free"), note());
await press(d.getElementById("plan-note"), "");
plan = on({ intro_until: days(29) }, "pro", { leaving: true, expires_at: days(29) });
await press(d.getElementById("plan-body"), "改回 Free");
check("and can go back to Free from there", last("/owner/plan/leave")?.leave === true && note() === "" && planSheet().includes("會改回 Free"), planSheet());
plan = on({ intro_until: days(29) }, "pro");
await press(d.getElementById("plan-body"), "繼續用 Pro");
check("or stay after all", last("/owner/plan/leave")?.leave === false && note() !== "");
await signIn(on({ intro_until: days(5) }, "pro", { source: "gift", expires_at: days(60) }));
check("who does not pay is not told of prices, but sees until when it is Pro", note() === "" && /目前方案：Pro.*會改回 Free/.test(line()), `${note()} / ${line()}`);
const many = [mine("a1", 1), mine("a2", 1), mine("a3", 1), mine("a4", 0.25)];
const choice = (x) => ({ choice: { plan: "free", units: 3, from: null, made: false, bots: many, ...x } });
await signIn(on({}, "pro", { source: "trial", expires_at: days(20), ...choice({ from: days(20) }) }));
check("20 days before a plan ends: nothing yet", note() === "", note());
await signIn(on({}, "pro", { source: "trial", expires_at: days(13), ...choice({ from: days(13) }) }));
check("two weeks before, with more bots than fit, the reader is asked", note().includes("最多 3 個 bot") && note().includes("在那之前"), note());
await press(d.getElementById("plan-note"), "");
const ticks = () => [...d.querySelectorAll("#plan-body input[type=checkbox]")], keep = () => [...d.querySelectorAll("#plan-body button")].find((x) => x.textContent.includes("就留這些"));
check("every bot is there, and what one takes that looks in now and then", ticks().length === 4 && planSheet().includes("算 0.25 個"), planSheet());
const tick = (i, yes) => { const x = ticks()[i]; if (!x) return; x.checked = yes; x.dispatchEvent(new w.Event("change", { bubbles: true })); };
const unsaved = ticks().map((x) => x.checked).join(); tick(0, !ticks()[0].checked);
const settings = d.getElementById("settings-sheet"); settings.open = false; settings.dispatchEvent(new w.Event("close")); await wait(); d.getElementById("set-open").click(); await wait(); nav().click(); await wait();
check("picked but not saved: not picked any more the next time", ticks().map((x) => x.checked).join() === unsaved, ticks().map((x) => x.checked).join());
[0, 1, 2, 3].forEach((i) => tick(i, true));
d.querySelector("#plan-body .learn-more").open = true;
const full = keep()?.disabled; tick(1, false);
check("more than fit can't be kept", full === true && keep()?.disabled === false && planSheet().includes("2.25／3"), planSheet());
plan = on({}, "pro", { source: "trial", expires_at: days(13), ...choice({ from: days(13), made: true, bots: many.map((b) => ({ ...b, kept: b.agent_id !== "a2" })) }) });
await press(d.getElementById("plan-body"), "就留這些");
check("“learn more” stays open while the page is drawn anew", d.querySelector("#plan-body .learn-more").open);
check("the choice goes to the hub, and the question is gone", JSON.stringify(last("/owner/plan/choose")?.agent_ids) === '["a1","a3","a4"]' && note() === "" && ticks()[1]?.checked === false, JSON.stringify(last("/owner/plan/choose")));
const other = (id) => on({}, "pro", { source: "trial", expires_at: days(13), ...choice({ from: days(13), made: true, bots: many.map((b) => ({ ...b, kept: b.agent_id !== id })) }) });
plan = other("a1"); await press(d.getElementById("plan-body"), "就留這些");
check("another choice of as many shows at once", ticks().map((x) => x.checked).join() === "false,true,true,true", ticks().map((x) => x.checked).join());
tick(3, false); globalThis.__tick(); await wait();
check("and what is ticked after it stays as it is ticked", ticks()[3].checked === false && planSheet().includes("2／3"), planSheet());
plan = on({}, "pro", { source: "trial", expires_at: days(13), ...choice({ from: days(13) }) });
await press(d.getElementById("plan-body"), "不指定");
check("it can be taken back", last("/owner/plan/choose")?.agent_ids === null && ticks().every((x) => x.checked) && note() !== "");
await signIn(on({}, "pro", { source: "trial", expires_at: days(13), ...choice({ from: days(13), auto_from: days(20), bots: many.map((b) => ({ ...b, kept: b.agent_id !== "a2" })) }) }));
await press(d.getElementById("plan-note"), "");
const until = new Date(days(20)).toLocaleDateString("zh-TW", { dateStyle: "medium" });
check("without a choice it says which bots stay, and from when", note().includes(until) && note().includes("自動替你選") && planSheet().includes("自動留下") && planSheet().includes(until) && ticks().map((x) => x.checked).join() === "true,false,true,true", `${note()} / ${planSheet()}`);
await signIn(on({}, "free", choice({})));
check("on Free with too many bots it asks too", note().includes("最多 3 個 bot"), note());
tables.agents[3].plan_pause = "choice"; w.dispatchEvent(new w.Event("focus")); await wait(300);
check("a bot that was not chosen says so", sheet("fine").textContent.includes("放不下全部的 bot"), sheet("fine").textContent);
const choose = () => [...sheet("fine").querySelectorAll("button")].some((x) => x.textContent === "選要留哪些 bot");
tables.workspace_members = [{ user_id: U, role: "owner" }, { user_id: "u2", role: "member" }];
tables.agents[3].created_by = "u2"; await signIn(on({}, "free", choice({})));
const theirs = choose();
tables.workspace_members.pop(); await signIn(on({}, "free", choice({})));
check("the bot of someone who left is the workspace owner's to choose, not while they are here", !theirs && choose(), `${theirs} ${choose()}`);
tables.agents[3].created_by = U;
check("the page never says 連線單位", !/連線單位/.test(d.documentElement.textContent) && !/連線單位/.test(fs.readFileSync(dir + "locales/zh-Hant.js", "utf8")));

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

{ // signed out while the channel is still being read
  const lost = []; process.on("unhandledRejection", (e) => lost.push(String(e)));
  let go; slow = new Promise((ok) => { go = ok; });
  await signIn(on({})); const read = !d.getElementById("app").hidden;
  authCb("SIGNED_OUT", null); go(); slow = null; await wait(200);
  check("signed out while the channel opened: the rest of signing in is not done, and nothing breaks", read && !lost.length && d.getElementById("app").hidden, lost.join());
}
console.log(`\n${ok}/${n} passed`);
process.exit(ok === n ? 0 : 1);
