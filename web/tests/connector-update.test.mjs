// How far a bot's connector gets with an update: web/app.js with a mocked
// Supabase client, hub API and release file.
//   cd web/tests && npm install jsdom@25 && node connector-update.test.mjs
// It runs itself once more with the release file unreadable.
import { JSDOM } from "jsdom";
import { spawnSync } from "child_process";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const NO_RELEASE = !!process.env.NO_RELEASE;
const self = fileURLToPath(import.meta.url);
const dir = path.join(path.dirname(self), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-update-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const realNow = Date.now;
let ahead = 0;
Date.now = () => realNow() + ahead;
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", ME = "u1", BOSS = "u9";
const RELEASE = "https://raw.githubusercontent.com/weiting-tw/Botdle/connector-release/botdle.py.signed";
const MAIN = "https://raw.githubusercontent.com/weiting-tw/Botdle/main/connector/botdle.py";
const agents = [], connectors = [], members = [];
function bot(handle, capabilities, { version = "0.9.0", channels = ["ch1"], offline = false, owner = ME } = {}) {
  const id = `a-${handle}`;
  agents.push({ id, handle, display_name: handle, workspace_id: WS, created_by: owner, duty: null });
  connectors.push({ id: `k-${handle}`, agent_id: id, workspace_id: WS, mode: "polling", status: offline ? "offline" : "connected", self_status: "idle", capabilities,
    version: `botdle-py/${version}`, paired_at: "2026-03-05T04:00:00Z", last_poll_at: iso(5), last_heartbeat_at: iso(5), observed_poll_interval_seconds: 10 });
  for (const ch of channels) members.push({ id: `m-${handle}-${ch}`, workspace_id: WS, kind: "agent", agent_id: id, channel_id: ch });
}
const NEW = (...x) => ["os:macos", "update_command", ...x];
bot("auto", NEW("auto_update"));
bot("current", NEW("auto_update"), { version: "0.10.0" });
bot("git", ["os:macos", "auto_update:git"]);
bot("crash", ["os:linux", "update_command", "update_failed:0.9.5:crash"]);
bot("start", NEW("update_failed::start"));
bot("sig", NEW("update_failed:0.10.0:signature"));
bot("fine", NEW("update_failed:0.10.0:download"), { version: "0.10.0" });
bot("off", NEW("update_manual:off"), { version: "0.10.0" });
bot("clone", NEW("update_manual:clone"));
bot("connect", NEW("update_manual:connect"));
bot("elsewhere", NEW("update_manual:elsewhere"));
bot("tool", NEW("update_manual:tool"));
bot("win", ["os:windows", "update_command", "update_manual:platform"]);
bot("old", [], { channels: ["ch2", "ch3"] });
bot("lonely", [], { channels: [] });
bot("down", [], { offline: true });
bot("theirs", [], { owner: BOSS });
bot("evil", ["os:macos; rm -rf /", "update_command ", "auto_update:git; rm -rf /", "update_failed:<img src=x onerror=alert(1)>:crash",
  "update_failed:0.10.0:crash\n$(boom)", "update_manual:$(boom)", "<b>update_manual:off</b>", ["auto_update"], 7]);
bot("Bad;rm", ["os:macos", "update_command", "update_failed:0.10.0:crash"]);

const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "lab", workspace_id: WS, hop_limit: 10 }, { id: "ch3", name: "ops", workspace_id: WS, hop_limit: 10 }],
  agents, connectors, channel_members: members, messages: [], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], channel_briefs: [],
  workspace_members: [{ workspace_id: WS, user_id: ME, role: "member" }, { workspace_id: WS, user_id: BOSS, role: "owner" }],
  agent_permission_blocks: [],
};
const inserts = [], fetched = [];
let insertError = null;
function from(t) {
  const eq = [];
  const q = { then: (ok, no) => {
    const rows = structuredClone(T[t] ?? []).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
    return Promise.resolve({ data: rows, error: null }).then(ok, no);
  } };
  for (const m of ["select", "order", "limit", "gte", "in"]) q[m] = () => q;
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  q.insert = async (row) => { if (insertError) return { error: { message: insertError } }; inserts.push([t, row]); return { error: null }; };
  return q;
}
let authCb, sub;
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => ({ data: [], error: null }),
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => (sub = { on: () => sub, subscribe: (cb) => { sub.status = cb; return sub; } }),
  removeChannel: () => {},
}) };
globalThis.fetch = async (url) => {
  fetched.push(url);
  if (url === MAIN) return new Response('VERSION = "botdle-py/0.11.0"\n');
  if (url === RELEASE) return NO_RELEASE ? new Response("no", { status: 404 })
    : new Response('-----BEGIN SSH SIGNATURE-----\nabc\n-----END SSH SIGNATURE-----\n#!/usr/bin/env python3\nVERSION = "botdle-py/0.10.0"\n');
  if (url.endsWith("/owner/bootstrap")) return { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: BOSS } }) };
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
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: "me@example.com" } });
await wait(); sub.status("SUBSCRIBED"); await wait();

const row = (h) => [...d.querySelectorAll("#bots li.bot")].find((li) => li.querySelector("b").textContent === h);
const open = async (h) => { $("bot-sheet").open = false; row(h).click(); await wait(60); return $("bot-body"); };
const block = () => $("bot-body").querySelector(".fix.update");
const text = () => block()?.textContent ?? "";
const codes = () => [...(block()?.querySelectorAll("code") ?? [])].map((c) => c.textContent);
const askBtn = () => block()?.querySelector("button.ask-update");
const mine = () => block()?.querySelector(".self");
const folded = () => mine()?.tagName === "DETAILS";
const pill = (h) => row(h).textContent.includes("有新版");
const CURL = "curl -fsSL https://weiting-tw.github.io/Botdle/install.sh | sh";

if (NO_RELEASE) {
  await open("crash");
  check("release unreadable: a failed update still shows, with the version it reported", pill("crash") && text().includes("有新版 0.9.5") && text().includes("起不來"), text());
  await open("start");
  check("and without one when it reported none", pill("start") && text().includes("有新版") && !text().includes("有新版 0"), text());
  await open("auto");
  check("release unreadable: nothing is claimed about a bot that updates itself", !pill("auto") && !block(), text());
  await open("old");
  check("and an old connector is still compared with main", pill("old") && text().includes("有新版 0.11.0"), text());
  console.log(`${results.filter(Boolean).length}/${results.length} passed (no release)`);
  process.exit(results.every(Boolean) ? 0 : 1);
}

// --- layer 1: it updates itself
await open("auto");
check("it updates itself: no to-do in the list", !pill("auto"), row("auto").textContent);
check("the sheet says there is nothing to do, against the published version", text().includes("有新版 0.10.0") && text().includes("幾小時內自己更新") && askBtn()?.textContent === "現在就更新" && folded(), text());
await open("current");
check("at the published version nothing shows, though main is ahead", !block() && !pill("current"), text());
await open("git");
check("a git service updates itself too, with no button", text().includes("自己更新") && !askBtn() && !pill("git"), text());

// --- layer 2: ask it in a channel
await open("crash");
check("a failed update is a to-do, with the version that failed in its reason", pill("crash") && text().includes("有新版 0.10.0") && text().includes("新版 0.9.5 在它的電腦上起不來") && text().includes("退回"), text());
check("start and crash never tell anyone to run install.sh", !codes().includes(CURL)
  && codes().join("|") === "~/.local/bin/botdle auto-update retry|journalctl --user -u botdle-crash -n 50", codes().join("|"));
await open("start");
check("start: the Mac log, and it stayed where it was", text().includes("留在") && codes().includes("tail -n 50 ~/.botdle/logs/start.log"), text() + codes());
await open("fine");
check("a failure report on an up to date connector shows nothing", !block(), text());
await open("off");
check("manual connectors are compared with main", text().includes("有新版 0.11.0") && text().includes("關掉") && pill("off"), text());
check("off: turn it on, or update by hand", codes().join("|") === `~/.local/bin/botdle auto-update on|${CURL}`, codes().join("|"));
await open("clone");
check("clone: git pull", codes().join("|") === "git pull --ff-only", codes().join("|"));
await open("connect");
check("connect: the usual line, then restart", codes().join("|") === CURL && text().includes("重新啟動 bot"), text());
await open("elsewhere");
check("elsewhere: update where the file is", codes().join("|") === "python3 botdle.py update" && text().includes("~/.botdle"), codes().join("|"));
await open("win");
check("Windows: download the file again, no shell line", !codes().length && text().includes("botdle.py") && !text().includes("curl"), text());

const sent = async (h) => { const n = inserts.length; await open(h); askBtn()?.click(); await wait(80); return inserts.length === n + 1 ? inserts.at(-1) : null; };
await open("sig");
check("the button says which channel", askBtn()?.textContent === "在頻道請它更新" && text().includes("#general"), text());
let m = await sent("sig");
check("a connector that takes /update gets just that, in this channel", m?.[0] === "messages" && m[1].body === "@sig /update" && m[1].channel_id === "ch1"
  && m[1].workspace_id === WS && m[1].sender_kind === "human" && m[1].sender_user_id === ME && !!m[1].idempotency_key, JSON.stringify(m));
check("then the button is replaced by when and where it was asked, and a toast says so", !askBtn() && /已在 #general 請它更新（.*\d/.test(text()) && $("toast").textContent.includes("#general"), text());
m = await sent("old");
check("an old connector gets a request for its agent, in its first channel", m?.[1].channel_id === "ch2" && m[1].body.startsWith("@old ") && m[1].body.includes("0.11.0")
  && m[1].body.includes(CURL) && m[1].body.includes("綁定") && m[1].body.includes("主人") && m[1].body.includes("原因") && !m[1].body.includes("/update"), JSON.stringify(m));
for (const h of ["off", "tool", "elsewhere", "connect"]) {
  m = await sent(h);
  check(`${h}: /update would not work, so a request is sent`, m && !m[1].body.includes("/update") && m[1].body.includes(CURL), JSON.stringify(m));
}
m = await sent("clone");
check("clone: the request is to git pull", m && m[1].body.includes("git pull --ff-only") && !m[1].body.includes("install.sh"), JSON.stringify(m));
m = await sent("win");
check("Windows: the request has no shell line", m && !m[1].body.includes("curl") && m[1].body.includes("botdle.py"), JSON.stringify(m));
insertError = "boom";
await open("start"); askBtn()?.click(); await wait(80);
check("a refused message keeps the button and says why", !!askBtn() && $("toast").textContent.includes("boom"), $("toast").textContent);
insertError = null;
m = await sent("auto");
check("update now sends /update", m?.[1].body === "@auto /update" && !askBtn(), JSON.stringify(m));

// --- layer 3: by hand
await open("tool");
await open("start");
check("before asking, doing it yourself is folded", folded() && mine().querySelector("summary").textContent === "不想等？自己更新" && !mine().open);
mine().open = true;
globalThis.__tick(); T.agents[0].display_name = "auto2"; sub.status("SUBSCRIBED"); await wait(400);
check("opened, it stays open when the page draws again", folded() && mine().open, text());
T.agents[0].display_name = "auto"; sub.status("SUBSCRIBED"); await wait(400);
await open("old");
check("which machine it is", text().includes("接上 @old 的那台電腦") && text().includes("3/5"), text());
await open("sig");
check("which machine, by its system", text().includes("那台 Mac"), text());
check("asked but not yet ten minutes: still folded, and no second press", folded() && !text().includes("還沒更新") && !askBtn(), text());
ahead = 11 * 60000;
for (const c of connectors) if (c.status === "connected") c.last_poll_at = c.last_heartbeat_at = iso(5);
globalThis.__tick(); await wait(500);
const notTaken = () => text().includes("有些 bot 不接受") && text().includes("安全做法");
const failedThere = () => text().includes("它還沒更新成功，原因看它在 #general 的回覆") && text().includes("也可以在它的電腦上處理") && !text().includes("有些 bot");
check("ten minutes later it says so by itself: after /update, the reason is in its reply", !folded() && failedThere() && codes().includes(CURL), text());
check("and /update can be pressed again", askBtn()?.textContent === "再請它更新一次" && askBtn().classList.contains("primary"), askBtn()?.outerHTML);
let n = inserts.length; askBtn()?.click(); await wait(80);
check("which sends /update again and starts the ten minutes over", inserts.length === n + 1 && inserts.at(-1)[1].body === "@sig /update" && !askBtn() && folded() && !text().includes("還沒更新"), text());
await open("auto");
check("a bot that updates itself is told the same after /update", failedThere() && askBtn()?.textContent === "再請它更新一次", text());
await open("old");
check("after a request to its agent, not taking it is normal", !folded() && notTaken() && !text().includes("更新成功"), text());
check("it can be asked again, without taking the main place", askBtn()?.textContent === "再請它更新一次" && !askBtn().classList.contains("primary")
  && !!(mine().compareDocumentPosition(askBtn()) & w.Node.DOCUMENT_POSITION_FOLLOWING), block()?.innerHTML);
n = inserts.length; askBtn()?.click(); await wait(80);
check("which sends the request again", inserts.length === n + 1 && inserts.at(-1)[1].body.startsWith("@old ") && inserts.at(-1)[1].body.includes(CURL) && !askBtn(), text());

// --- who and when gets no button
await open("down");
check("offline: straight to doing it yourself", !askBtn() && !folded() && codes().includes(CURL) && pill("down"), text());
await open("lonely");
check("in no channel: straight to doing it yourself", !askBtn() && !folded() && codes().includes(CURL), text());
await open("theirs");
check("someone else's bot: no button for a member", !askBtn() && text().includes("有新版") && folded(), text());
T.workspace_members[0].role = "admin"; globalThis.__tick(); sub.status("SUBSCRIBED"); await wait(400);
await open("theirs");
check("an admin gets it", !!askBtn(), text());
T.workspace_members[0].role = "member"; sub.status("SUBSCRIBED"); await wait(400);

// --- what a bot reports is not trusted
await open("evil");
check("strings outside the list are ignored: it counts as an old connector", codes().join("|") === CURL && !$("bot-body").querySelector("img") && !/rm -rf|boom|onerror/.test($("bot-body").innerHTML) && text().includes("舊版"), text());
m = await sent("evil");
check("and none of it reaches the message", m && !/rm -rf|boom|onerror|\/update/.test(m[1].body), JSON.stringify(m));
await open("Bad;rm");
check("an odd handle is put into no command and no message", !askBtn() && codes().every((c) => !c.includes("Bad;rm")), codes().join("|"));
check("the release file is read once", fetched.filter((u) => u === RELEASE).length === 1, fetched.filter((u) => u === RELEASE).length);

// --- storage that throws
const proto = Object.getPrototypeOf(w.localStorage), { getItem, setItem } = proto;
proto.getItem = proto.setItem = () => { throw new Error("blocked"); };
await open("theirs");
T.workspace_members[0].role = "admin"; sub.status("SUBSCRIBED"); await wait(400);
m = await sent("theirs");
check("with storage blocked it still sends and remembers", m && !askBtn() && text().includes("請它更新"), text());
proto.getItem = getItem; proto.setItem = setItem;

const child = spawnSync(process.execPath, [self], { env: { ...process.env, NO_RELEASE: "1" }, encoding: "utf8" });
process.stdout.write(child.stdout + child.stderr);
check("and with the release file unreadable", child.status === 0);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
