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
bot("off", NEW("update_manual:off"));
// At the published version, though main is ahead.
for (const [h, cap] of [["offcur", "update_manual:off"], ["connectcur", "update_manual:connect"], ["elsecur", "update_manual:elsewhere"]]) bot(h, NEW(cap), { version: "0.10.0" });
for (const [h, cap] of [["toolcur", "update_manual:tool"], ["clonecur", "update_manual:clone"], ["wincur", "update_manual:platform"]]) bot(h, NEW(cap), { version: "0.10.0" });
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
bot("write", NEW("update_failed:0.10.0:write"));
bot("winnow", ["os:windows"]);
bot("dl404", NEW("update_failed::download"), { version: "0.11.0" });
bot("behind404", NEW("update_failed::download"));
bot("sigsame", NEW("update_failed:0.11.0:signature"), { version: "0.11.0" });
const second = (handle, version) => connectors.push({ ...connectors.at(-1), id: `k2-${handle}`, status: "connected", version: `botdle-py/${version}` });
bot("multi", ["os:macos"], { offline: true }); second("multi", "0.11.0");
bot("multi2", ["os:macos", "update_manual:clone"], { offline: true }); second("multi2", "0.9.0"); connectors.at(-1).capabilities = [];
bot("frozen", NEW("update_failed::write"), { channels: ["ch9"] });
bot("thawed", NEW("update_failed::write"), { channels: ["ch9", "ch1"] });
bot("stored", NEW("update_failed::write"), { channels: ["ch8", "ch2"] });
bot("planned", NEW("update_failed::write")); agents.at(-1).plan_pause = "quota";
bot("autooff", NEW("auto_update"), { offline: true });
// `botdle listen`: the same, without update_command.
bot("lauto", ["os:linux", "auto_update"]);
bot("lautocur", ["os:linux", "auto_update"], { version: "0.10.0" });
bot("loff", ["os:linux", "update_manual:off"]);
bot("loffcur", ["os:linux", "update_manual:off"], { version: "0.10.0" });
bot("lclone", ["os:linux", "update_manual:clone"], { version: "0.10.0" });
bot("ltool", ["os:linux", "update_manual:tool"], { version: "0.10.0" });
bot("lcrash", ["os:linux", "update_failed:0.10.0:crash"]);
bot("lwrite", ["os:linux", "update_failed:0.10.0:write"]);
bot("oldcur", ["os:linux"], { version: "0.10.0" });
for (const h of ["slow", "quick", "unread", "keys"]) bot(h, NEW("update_failed::write"));

const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "lab", workspace_id: WS, hop_limit: 10 }, { id: "ch3", name: "ops", workspace_id: WS, hop_limit: 10 }, { id: "ch9", name: "frozen", workspace_id: WS, hop_limit: 10, paused_at: "2026-01-01T00:00:00Z" }, { id: "ch8", name: "attic", workspace_id: WS, hop_limit: 10, archived_at: "2026-01-01T00:00:00Z" }],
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
    const slow = t === "channel_members" && globalThis.__slow?.(Object.fromEntries(eq));
    if (slow === "fail") return Promise.resolve({ data: null, error: { message: "Failed to fetch" } }).then(ok, no);
    return (slow ? wait(slow) : Promise.resolve()).then(() => ({ data: rows, error: null })).then(ok, no);
  } };
  for (const m of ["select", "order", "limit", "gte", "is", "in"]) q[m] = () => q;
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  q.insert = async (row) => { if (insertError) return { error: { message: insertError } }; inserts.push([t, row]); return { error: null }; };
  return q;
}
let authCb, sub, releaseGone = NO_RELEASE;
globalThis.__mock = { createClient: () => ({
  from, rpc: async (fn) => fn === "task_list" ? { data: null, error: { code: "PGRST202" } } : { data: [], error: null },
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => (sub = { on: () => sub, subscribe: (cb) => { sub.status = cb; return sub; } }),
  removeChannel: () => {},
}) };
globalThis.fetch = async (url) => {
  fetched.push(url);
  if (url === MAIN) return new Response('VERSION = "botdle-py/0.11.0"\n');
  if (url === RELEASE) return releaseGone ? new Response("no", { status: 404 })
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
const UPDATE = "~/.local/bin/botdle update";

if (NO_RELEASE) {
  await open("crash");
  check("release unreadable: a failed update still shows, with the version it reported", pill("crash") && text().includes("有新版 0.9.5") && text().includes("起不來"), text());
  await open("start");
  check("and without one when it reported none", pill("start") && text().includes("有新版") && !text().includes("有新版 0"), text());
  await open("auto");
  check("release unreadable: nothing is claimed about a bot that updates itself", !pill("auto") && !block(), text());
  await open("old");
  check("and an old connector is still compared with main", pill("old") && text().includes("有新版 0.11.0"), text());
  await open("dl404");
  check("a failed download with no version: nothing for a connector already at main", !pill("dl404") && !block(), text());
  await open("behind404");
  check("and still shown for one behind main, without claiming main's number", pill("behind404") && text().includes("有新版") && !text().includes("有新版 0"), text());
  const reads = () => fetched.filter((u) => u === RELEASE).length, reread = async () => { sub.status("SUBSCRIBED"); await wait(400); };
  for (const h of ["off", "connect", "elsewhere"]) {
    await open(h);
    check(`release unreadable: ${h} updates from the release, so nothing is claimed`, !pill(h) && !block(), text());
  }
  await open("tool");
  check("and tool, which updates from main, is still told", pill("tool") && text().includes("有新版 0.11.0"), text());
  releaseGone = false; await reread();
  check("an unreadable release is not fetched again at every reading", reads() === 1, reads());
  ahead = 11 * 60000; await reread(); await reread();
  await open("crash");
  check("but once more after ten minutes", reads() === 2 && text().includes("有新版 0.10.0"), `${reads()} ${text()}`);
  console.log(`${results.filter(Boolean).length}/${results.length} passed (no release)`);
  process.exit(results.every(Boolean) ? 0 : 1);
}

// --- layer 1: it updates itself
await open("auto");
check("it updates itself: no to-do in the list", !pill("auto"), row("auto").textContent);
check("the sheet says there is nothing to do, against the published version", text().includes("有新版 0.10.0") && text().includes("幾小時內自己更新") && askBtn()?.textContent === "現在就更新" && folded(), text());
await open("current");
check("at the published version nothing shows, though main is ahead", !block() && !pill("current"), text());
for (const h of ["offcur", "connectcur", "elsecur"]) {
  await open(h);
  check(`${h}: botdle update would change nothing, so no new version is shown`, !block() && !pill(h), text());
}
for (const h of ["toolcur", "clonecur", "wincur"]) {
  await open(h);
  check(`${h}: it updates from main, which is ahead`, pill(h) && text().includes("有新版 0.11.0"), text());
}
await open("auto");
mine().open = true;
check("by hand: botdle update, which the bot takes when idle", codes().join("|") === UPDATE && text().includes("沒在忙的話") && !text().includes("重新啟動"), codes().join("|") + text());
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
check("off: botdle update works, so it is compared with the release", text().includes("有新版 0.10.0") && text().includes("關掉") && pill("off"), text());
check("off: turn it on, or update by hand", codes().join("|") === `~/.local/bin/botdle auto-update on|${UPDATE}` && text().includes("沒在忙的話"), codes().join("|") + text());
await open("clone");
check("clone: git pull", codes().join("|") === "git pull --ff-only", codes().join("|"));
await open("connect");
check("connect: botdle update, then stop it and start it with run, keeping its options", codes().join("|") === `${UPDATE}|~/.local/bin/botdle run --profile connect`
  && text().includes("停掉它") && text().includes("--command") && text().includes("第一次啟動時加的選項") && !text().includes("重新啟動 bot"), codes().join("|") + text());
check("connect: the first line only updates the program, it restarts nothing", text().includes("執行這行更新程式，不用新的連線碼") && !text().includes("更新並重新啟動"), text());
await open("elsewhere");
check("elsewhere: update where the file is", codes().join("|") === "python3 botdle.py update" && text().includes("放 botdle.py 的資料夾") && text().includes("沒在忙的話"), codes().join("|") + text());
check("elsewhere: one started with connect is stopped and started with run", text().includes("用 connect 啟動的。把它停掉，改用 run 啟動"), text());
await open("tool");
check("tool: it can't check signatures, so install.sh, which restarts it", codes().join("|") === CURL && text().includes("更新並重新啟動") && text().includes("有新版 0.11.0"), codes().join("|") + text());
await open("win");
check("Windows: download the file again, no shell line", !codes().length && text().includes("botdle.py") && !text().includes("curl"), text());

const sent = async (h) => { const n = inserts.length; await open(h); askBtn()?.click(); await wait(80); return inserts.length === n + 1 ? inserts.at(-1) : null; };
await open("write");
check("the button says which channel", askBtn()?.textContent === "在頻道請它更新" && text().includes("#general"), text());
let m = await sent("write");
check("a connector that takes /update gets just that, in this channel", m?.[0] === "messages" && m[1].body === "@write /update" && m[1].channel_id === "ch1"
  && m[1].workspace_id === WS && m[1].sender_kind === "human" && m[1].sender_user_id === ME && !!m[1].idempotency_key, JSON.stringify(m));
check("then the button is replaced by when and where it was asked, and a toast says so", !askBtn() && /已在 #general 請它更新（.*\d/.test(text()) && $("toast").textContent.includes("#general"), text());
m = await sent("old");
check("an old connector gets a request for its agent, in its first channel", m?.[1].channel_id === "ch2" && m[1].body.startsWith("@old ") && m[1].body.includes("0.11.0")
  && m[1].body.includes(CURL) && m[1].body.includes("綁定") && m[1].body.includes("主人") && m[1].body.includes("原因") && !m[1].body.includes("/update"), JSON.stringify(m));
m = await sent("off");
check("off: /update would not work, so a request to run botdle update is sent", m && !m[1].body.includes("/update") && m[1].body.includes(UPDATE) && m[1].body.includes("0.10.0") && !m[1].body.includes("curl"), JSON.stringify(m));
m = await sent("tool");
check("tool: the request is for install.sh", m && !m[1].body.includes("/update") && m[1].body.includes(CURL) && m[1].body.includes("0.11.0"), JSON.stringify(m));
m = await sent("connect");
check("connect: the request is to run botdle update, then stop it and use run", m && !m[1].body.includes("/update") && m[1].body.includes(UPDATE) && m[1].body.includes("停掉") && m[1].body.includes(" run ") && !m[1].body.includes("curl"), JSON.stringify(m));
m = await sent("elsewhere");
check("elsewhere: the request is to update where the file is", m && m[1].body.includes("python3 botdle.py update") && !m[1].body.includes("curl") && !m[1].body.includes("/update"), JSON.stringify(m));
await open("winnow");
check("an old connector on Windows: explained as Windows, no shell line", !codes().length && text().includes("Windows 沒有自動更新") && text().includes("botdle.py") && !text().includes("curl"), text() + codes());
m = await sent("winnow");
check("and its request has no shell line", m && !m[1].body.includes("curl") && m[1].body.includes("botdle.py"), JSON.stringify(m));
m = await sent("clone");
check("clone: the request is to git pull", m && m[1].body.includes("git pull --ff-only") && !m[1].body.includes("install.sh"), JSON.stringify(m));
m = await sent("win");
check("Windows: the request has no shell line", m && !m[1].body.includes("curl") && m[1].body.includes("botdle.py"), JSON.stringify(m));
// --- a bot that receives with `botdle listen`
await open("lauto");
check("listen: it updates itself, against the published version, and nothing is to do", !pill("lauto") && text().includes("有新版 0.10.0") && text().includes("幾小時內自己更新"), text());
check("listen: no button, as /update would go to its agent", !askBtn() && codes().join("|") === UPDATE, text() + codes());
for (const h of ["lautocur", "loffcur"]) {
  await open(h);
  check(`${h}: at the published version nothing shows, though main is ahead`, !pill(h) && !block(), text());
}
await open("loff");
check("listen, turned off: told with the published version, and how to turn it on", pill("loff") && text().includes("有新版 0.10.0") && codes().join("|") === `~/.local/bin/botdle auto-update on|${UPDATE}`, text() + codes());
for (const h of ["lclone", "ltool", "oldcur"]) {
  await open(h);
  check(`${h}: still compared with main`, pill(h) && text().includes("有新版 0.11.0"), text());
}
m = await sent("lcrash");
check("listen, a version that failed: its agent is asked to have it tried again, not to install it", m && !m[1].body.includes("/update") && m[1].body.includes("`~/.local/bin/botdle auto-update retry`") && !m[1].body.includes("botdle update"), JSON.stringify(m));
m = await sent("lwrite");
check("listen, another failure: a request to run botdle update", m && !m[1].body.includes("/update") && m[1].body.includes(UPDATE), JSON.stringify(m));

insertError = "boom";
await open("start"); askBtn()?.click(); await wait(80);
check("a refused message keeps the button and says why", !!askBtn() && $("toast").textContent === "沒送出：發生錯誤，請再試一次", $("toast").textContent);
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
await open("write");
check("which machine, by its system", text().includes("那台 Mac"), text());
check("asked but not yet ten minutes: still folded, and no second press", folded() && !text().includes("還沒更新") && !askBtn(), text());
ahead = 11 * 60000;
for (const c of connectors) if (c.status === "connected") c.last_poll_at = c.last_heartbeat_at = iso(5);
globalThis.__tick(); await wait(500);
const notTaken = () => text().includes("有些 bot 不接受") && text().includes("安全做法");
const failedThere = () => text().includes("它還沒更新成功，原因看它在 #general 的回覆") && text().includes("也可以在它的電腦上處理") && !text().includes("有些 bot");
check("ten minutes later it says so by itself: after /update, the reason is in its reply", !folded() && failedThere() && codes().join("|") === UPDATE && text().includes("沒在忙的話"), text() + codes());
check("and /update can be pressed again", askBtn()?.textContent === "再請它更新一次" && askBtn().classList.contains("primary"), askBtn()?.outerHTML);
let n = inserts.length; askBtn()?.click(); await wait(80);
check("which sends /update again and starts the ten minutes over", inserts.length === n + 1 && inserts.at(-1)[1].body === "@write /update" && !askBtn() && folded() && !text().includes("還沒更新"), text());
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
check("someone else's bot: a member is told to ask its owner, with no command", !askBtn() && text().includes("有新版") && text().includes("請它的主人更新")
  && !codes().length && !mine() && !text().includes("它的電腦上"), text());
T.workspace_members[0].role = "admin"; globalThis.__tick(); sub.status("SUBSCRIBED"); await wait(400);
await open("theirs");
check("an admin gets it", !!askBtn(), text());
const listens = (audience) => { for (const x of agents) x.audience = audience; sub.status("SUBSCRIBED"); return wait(400); };
await listens("owner");
check("... not when the bot listens only to its owner, who is someone else", !askBtn() && text().includes("請它的主人更新"), text());
await listens("members");
check("... and again when it listens to the members", !!askBtn(), text());
await listens(undefined);
T.workspace_members[0].role = "member"; sub.status("SUBSCRIBED"); await wait(400);

// --- a bad signature: nothing to install, nothing to ask
await open("sig");
check("a bad signature: no command, no button, keep using this one and ask the publisher", pill("sig") && !codes().length && !askBtn() && !mine()
  && text().includes("照常使用") && text().includes("先不要手動更新") && text().includes("聯絡 Botdle") && !text().includes("curl"), text());

await open("sigsame");
check("a bad signature shows also with nothing newer anywhere, in the list too", pill("sigsame") && text().includes("先不要手動更新"), row("sigsame").textContent + text());
check("and names no version, which can't be trusted", !/有新版 ?\d/.test(text()) && text().includes("有新版"), text());

// --- a download that failed
await open("behind404");
check("a failed download: no install line, it works as before and tries again", !codes().length && text().includes("照常使用") && text().includes("自動再試") && text().includes("連到 GitHub"), text());
check("and /update may still be asked for, to check again", !!askBtn(), text());

// --- several connections of one bot
await open("multi");
check("the live connection counts, not an older offline one", !pill("multi") && !block(), row("multi").textContent + text());
await open("multi2");
check("and its state is the one shown", text().includes("版本太舊") && !text().includes("git clone"), text());

// --- no button where the message would not arrive
await open("frozen");
check("only in a paused channel: no button", !askBtn() && !folded() && codes().length > 0, text());
await open("thawed");
check("a paused channel is passed over", !!askBtn() && text().includes("#general") && !text().includes("#frozen"), text());
await open("stored");
check("an archived one, too", !!askBtn() && text().includes("#lab") && !text().includes("#attic"), text());
await open("planned");
check("paused by the plan: straight to doing it yourself", !askBtn() && !!mine() && !folded() && codes().length > 0, text());

// --- offline, but it updates itself
await open("autooff");
check("offline: it updates itself once it is back", text().includes("重新上線後") && !text().includes("幾小時內"), text());

// --- the log command is for background services
await open("start");
check("the log help says where a foreground run shows it", text().includes("直接開在終端機視窗裡") && text().includes("終端機"), text());
await open("tool");
{ const more = () => block().querySelector(".learn-more"), closed = !more().open, was = more();
  more().open = true; globalThis.__tick(); T.agents[0].display_name = "auto3"; sub.status("SUBSCRIBED"); await wait(400);
  check("the usual reason for no tool is an old ssh-keygen: one press further, and it stays open when the page draws again", closed && more() !== was && more().open && more().textContent.includes("OpenSSH 8.2"), text()); }

// --- slow and failed reads of where the bot is
globalThis.__slow = (q) => q.agent_id === "a-slow" ? 200 : q.agent_id ? 20 : 0;
$("bot-sheet").open = false; row("slow").click(); $("bot-sheet").open = false; row("quick").click(); await wait(350);
check("a late answer for another bot does not take over", !!askBtn(), text());
globalThis.__slow = (q) => q.agent_id ? "fail" : 0;
await open("unread");
check("a failed read is not taken for being in no channel", !askBtn() && folded() && !text().includes("請到它的電腦上更新"), text());
await open("down");
check("offline needs no read of the channels: its computer it is, also when that read fails", !askBtn() && !folded() && text().includes("請到它的電腦上更新"), text());
globalThis.__slow = null;

// --- the keyboard stays in the sheet
const at = () => d.activeElement;
const inBlock = () => !!block()?.contains(at());
await open("thawed"); askBtn().focus(); askBtn().click(); 
check("while it is being sent the keyboard stays on the button", inBlock() && at() === askBtn(), at().outerHTML.slice(0, 80));
await wait(80);
check("sent: the keyboard is on the line saying so", inBlock() && at().textContent.includes("請它更新（") && at().getAttribute("tabindex") === "-1", at().outerHTML.slice(0, 80));
await open("keys"); insertError = "boom"; askBtn().focus(); askBtn().click(); await wait(80);
check("refused: back on the button", inBlock() && at() === askBtn(), at().tagName);
insertError = null;
block()?.querySelector("summary")?.focus(); T.agents[0].display_name = "auto3"; sub.status("SUBSCRIBED"); await wait(400);
check("a redraw leaves it on the fold's title", inBlock() && at().tagName === "SUMMARY", at().tagName);
askBtn().focus(); T.agents[0].display_name = "auto"; sub.status("SUBSCRIBED"); await wait(400);
check("and on the button", inBlock() && at() === askBtn(), at().tagName);

// --- asked on another day
localStorage.setItem("botdle.update.a-crash", JSON.stringify({ version: "0.10.0", at: Date.now() - 3 * 86400000, channel: "ch1", slash: true }));
await open("crash");
const then = new Date(Date.now() - 3 * 86400000);
check("asked on another day: the date is there", text().includes(`${then.getMonth() + 1}/${then.getDate()}`), text());
localStorage.setItem("botdle.update.a-crash", JSON.stringify({ version: "0.10.0", at: Date.now(), channel: "ch8", slash: true }));
await open("write"); await open("crash");
check("asked in a channel that is archived now: still by its name", text().includes("#attic"), text());

// --- what a bot reports is not trusted
await open("evil");
check("strings outside the list are ignored: it counts as an old connector", codes().join("|") === CURL && !$("bot-body").querySelector("img") && !/rm -rf|boom|onerror/.test($("bot-body").innerHTML) && text().includes("版本太舊"), text());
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
