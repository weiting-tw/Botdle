// Small things a person sees: the last step of a message that was only read,
// answering an approval request, how many bots the header counts, the send
// button, and the handle fields. web/app.js with a mocked Supabase client.
// Colours and places are not checked here: jsdom has no layout.
//   cd web/tests && npm install jsdom@25 && node display.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-display-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", U = "u1";
const ask = (id, agent, ago) => ({ id, workspace_id: WS, channel_id: "ch1", sender_kind: "agent", sender_agent_id: agent, type: "approval_request", body: `do ${id}`, created_at: iso(ago), hop: 1, attachments: [], meta: {} });
const approval = (id, x = {}) => ({ id: `id-${id}`, request_message_id: id, action_summary: null, payload: {}, status: "pending", expires_at: iso(-3600), approver_ids: [], note: null, decided_by: null, decided_at: null, ...x });
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "small", workspace_id: WS, hop_limit: 10 }, { id: "ch3", name: "quiet", workspace_id: WS, hop_limit: 10 }],
  agents: ["scout", "coder", "editor", "muse", "away"].map((handle, i) => ({ id: `a${i + 1}`, handle, display_name: handle, workspace_id: WS })),
  connectors: [],
  channel_members: [["a1", "ch1"], ["a2", "ch1"], ["a3", "ch1"], ["a4", "ch1"], ["a1", "ch2"], ["a2", "ch2"], ["a1", "ch3"]].map(([agent_id, channel_id], i) => ({ id: `m${i}`, kind: "agent", agent_id, channel_id })),
  messages: [
    { id: "said", workspace_id: WS, channel_id: "ch1", sender_kind: "human", sender_user_id: U, type: "text", body: "@scout @coder thanks", created_at: iso(900), hop: 0, attachments: [], meta: {} },
    ask("open", "a1", 800), ask("late", "a1", 700), ask("done", "a1", 600), ask("not-here", "a5", 500), ask("gone", "a1", 400), ask("no", "a1", 300)],
  message_state_log: [
    { id: 1, message_id: "said", channel_id: "ch1", connector_id: "c1", state: "dispatched", at: iso(900), detail: { agent_id: "a1" } },
    { id: 2, message_id: "said", channel_id: "ch1", connector_id: "c1", state: "replied", at: iso(890), detail: { agent_id: "a1", no_reply: true } },
    { id: 3, message_id: "said", channel_id: "ch1", connector_id: "c2", state: "dispatched", at: iso(900), detail: { agent_id: "a2" } },
    { id: 4, message_id: "said", channel_id: "ch1", connector_id: "c2", state: "replied", at: iso(880), detail: { agent_id: "a2" } }],
  delivery_events: [], task_assignments: [],
  approvals: [approval("open"), approval("late", { expires_at: iso(60) }), approval("done", { status: "approved", decided_by: U, decided_at: iso(1) }), approval("not-here"), approval("gone", { status: "cancelled" }), approval("no")],
  workspace_members: [{ workspace_id: WS, user_id: U, role: "member" }],
};
const inserts = [];
let failing = null; // a table that can't be read
function from(t) {
  let cols = null; // approvals: only what the page asks for comes back
  const picked = (r) => cols ? Object.fromEntries(cols.map((k) => [k, r[k]])) : r;
  const test = [], q = { then: (ok, no) => Promise.resolve(t === failing ? { data: null, error: new Error("no") } : { data: structuredClone(T[t]).filter((r) => test.every((f) => f(r))).map(picked).sort((a, b) => (t === "messages" ? (a.created_at < b.created_at ? 1 : -1) : 0)), error: null }).then(ok, no) };
  q.select = (list) => { if (t === "approvals") cols = list.startsWith("*") ? null : list.split(",").map((c) => c.split(":")[0]); return q; };
  for (const k of ["gte", "is", "gt", "lte", "order", "limit"]) q[k] = () => q;
  q.eq = (k, v) => { test.push((r) => !(k in r) || r[k] === v); return q; };
  q.in = (k, v) => { test.push((r) => !(k in r) || v.includes(r[k])); return q; };
  q.insert = (row) => { q.then = async (ok, no) => { await wait(30); inserts.push(row); return Promise.resolve({ data: null, error: null }).then(ok, no); }; return q; };
  return q;
}
let authCb, owner = U;
const hubCalls = [], sent = [];
let refuse = null; // what the hub answers instead of deciding
globalThis.__mock = { createClient: () => ({
  from,
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
  removeChannel: () => {},
}) };
globalThis.fetch = async (url, init) => {
  hubCalls.push(url); sent.push([url, JSON.parse(init?.body ?? "null")]);
  if (url.endsWith("/decide")) {
    await wait(30);
    if (refuse) return { ok: false, status: 409, json: async () => ({ message: refuse }) };
    const a = T.approvals.find((x) => url.includes(`/${x.id}/`)), { decision, note } = sent.at(-1)[1];
    Object.assign(a, { status: decision, note, decided_by: U, decided_at: iso(0) });
    T.messages.push({ id: `said-${a.request_message_id}`, workspace_id: WS, channel_id: "ch1", sender_kind: "human", sender_user_id: U, type: "status", reply_to_id: a.request_message_id, body: `${decision === "approved" ? "已核准" : "已拒絕"}\n${note}`, created_at: iso(0), hop: 0, attachments: [], meta: { event: "approval_decided", status: decision } });
    return { ok: true, json: async () => ({}) };
  }
  return { ok: true, json: async () => url.endsWith("/lookup") ? { requested_name: "Echo", requested_mode: "polling", expires_at: iso(-600) } : url.endsWith("/approve") ? { agent: { handle: "echo" } } : { workspace: { id: WS, name: "W", owner_id: owner } } };
};
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "(() => {})(");
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));
// Sign in again as someone with this role.
const signIn = async (who) => { owner = who === "owner" ? U : "u9"; T.workspace_members[0].role = who; authCb("SIGNED_OUT", null); authCb("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.com" } }); await wait(400); };
await signIn("owner");

const $ = (id) => w.document.getElementById(id);
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const li = (id) => $("messages").querySelector(`[data-id="${id}"]`);
const type = (text) => { $("body").value = text; $("body").dispatchEvent(new w.Event("input", { bubbles: true })); };
const submit = async () => { $("composer").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(90); };
const open = async (name) => { [...$("channels").children].find((x) => x.textContent.includes(name)).click(); await wait(); };

// ---- the last step ----
const steps = [...li("said").querySelectorAll(".steps")].map((x) => x.textContent).sort((a, b) => a.includes("已回覆") - b.includes("已回覆")); // in the order of what each bot did
check("read without a reply: the last step says so", steps[0].includes("看過了，沒有回覆") && !steps[0].includes("已回覆"), steps[0]);
check("a real reply is still called one", steps[1].includes("已回覆") && !steps[1].includes("看過了"), steps[1]);

// ---- approval requests ----
const buttons = (id = "open") => [...li(id).querySelectorAll(".card-decide button")];
const why = (id = "open") => li(id).querySelector(".card-decide textarea");
const note = (id = "open") => li(id).querySelector(".card-note")?.textContent ?? "";
const pill = (id = "open") => li(id).querySelector(".card .pill").textContent;
const refresh = async () => { w.document.dispatchEvent(new w.Event("visibilitychange")); await wait(400); };
const decided = () => sent.filter(([u]) => u.endsWith("/decide"));
check("the owner gets both buttons and room for a reason", buttons().map((b) => b.textContent).join() === "核准,拒絕" && !!why() && !note(), li("open").textContent);
check("the buttons are named after what is asked", li("open").querySelector('.card-decide[role="group"]')?.getAttribute("aria-label") === "do open");
check("none once it is decided, withdrawn or its time has passed", ["done", "late", "gone"].every((id) => !buttons(id).length && !note(id)));
check("also for a bot that has left the channel", buttons("not-here").length === 2);
check("a waiting one says until when", /\d/.test(li("open").querySelector(".card").textContent.split("期限")[1] ?? ""), li("open").textContent);
// Its line under the card's head, in gray, with the reader's own clock.
const ended = (id = "late") => [...li(id).querySelectorAll(".card > .muted.small:not(.card-route)")].map((x) => x.textContent).join("|");
const lateAt = (locale) => new Date(T.approvals.find((a) => a.id === "id-late").expires_at).toLocaleString(locale, { dateStyle: "short", timeStyle: "short", ...(locale !== "en" && { hourCycle: "h23" }) });
check("one whose time has passed says when", pill("late") === "已過期" && ended() === `已於 ${lateAt("zh-Hant")} 過期`, ended());
T.approvals.find((a) => a.id === "id-late").status = "expired";
for (const id of ["id-done", "id-gone"]) T.approvals.find((a) => a.id === id).expires_at = iso(0.5);
await refresh();
check("also once the hub has marked it expired", pill("late") === "已過期" && ended() === `已於 ${lateAt("zh-Hant")} 過期`, ended());
check("a decided or withdrawn one does not, when that time comes", !/過期/.test(li("done").textContent + li("gone").textContent) && pill("done") === "已核准", li("done").textContent + li("gone").textContent);
const pickLang = async (to) => { const s = w.document.querySelector("[data-lang]"); s.value = to; s.dispatchEvent(new w.Event("change")); await wait(); };
await pickLang("en");
check("and in English", pill("late") === "Expired" && ended() === `Expired at ${lateAt("en")}`, ended());
await pickLang("zh-Hant");
type("寫到一半");
why().value = "預算內"; buttons()[0].click();
check("the buttons and the reason are locked while it is sent", [why(), ...buttons()].every((x) => x.disabled));
buttons()[0].click(); buttons()[1].click();
await wait(500);
check("one press sends one decision, with the reason", decided().length === 1 && decided()[0][0].endsWith("/owner/approvals/id-open/decide") && JSON.stringify(decided()[0][1]) === '{"decision":"approved","note":"預算內"}', JSON.stringify(sent));
check("and says it is approved", $("toast").textContent === "已核准", $("toast").textContent);
check("nothing goes into the message box or the channel", $("body").value === "寫到一半" && !inserts.length);
check("the card then shows the result, who and why, and no buttons", pill() === "已核准" && !buttons().length && /你在 .*\d.* 核准/.test(li("open").textContent) && li("open").textContent.includes("理由：預算內"), li("open").textContent);
check("the decision in the channel is said in the page's language, with the reason", li("said-open").querySelector(".text").textContent === "核准了這個請求\n預算內" && li("said-open").querySelector(".quote").textContent.includes("open"), li("said-open").textContent);
why("no").value = "太貴"; buttons("no")[1].click();
await wait(500);
check("拒絕 sends rejected, with the reason", decided().length === 2 && decided()[1][0].endsWith("/owner/approvals/id-no/decide") && JSON.stringify(decided()[1][1]) === '{"decision":"rejected","note":"太貴"}', JSON.stringify(decided()));
check("and the toast, the card and the channel say rejected", $("toast").textContent === "已拒絕" && pill("no") === "已拒絕" && /你在 .* 拒絕/.test(li("no").textContent) && li("said-no").querySelector(".text").textContent === "拒絕了這個請求\n太貴", `${$("toast").textContent} ${li("no").textContent} ${li("said-no").textContent}`);
T.message_state_log.push(...[["said-open", "budget_exceeded", { reply_refused: true }], ["said-no", "channel_paused", { not_woken: true }]].map(([message_id, reason_code, detail], i) => ({ id: 10 + i, message_id, channel_id: "ch1", connector_id: null, state: "failed", reason_code, at: iso(0), detail: { agent_id: "a1", ...detail } })));
await refresh();
const stopped = (id) => li(id).querySelector(".chain")?.textContent ?? "";
check("a bot not woken by a decision, or that could not answer it: the reason is under it", stopped("said-no").includes("頻道已暫停") && stopped("said-open").includes("頻道今日額度用完"), `${stopped("said-no")} | ${stopped("said-open")}`);
T.message_state_log.push(...[["said-open", "no_code"], ["said-no", "stale_epoch"], ["not-here", "constructor"]].map(([message_id, e2e], i) => ({ id: 20 + i, message_id, channel_id: "ch1", connector_id: null, state: "failed", reason_code: "other", at: iso(-1), detail: { agent_id: "a1", e2e } })));
await refresh();
check("a bot that did nothing in a 🔒 channel: why, and what to do", stopped("said-open").includes("執行 botdle join") && stopped("said-no").includes("再發一次") && stopped("not-here").includes("botdle status"), ["said-open", "said-no", "not-here"].map(stopped).join(" | "));
// What its computer said, and what there is to do about it: the lines to run, and those folded under them.
let told = 30;
const says = async (e2e, agent_id = "a1", connector_id = null) => {
  T.message_state_log = T.message_state_log.filter((l) => l.message_id !== "not-here");
  T.message_state_log.push({ id: told++, message_id: "not-here", channel_id: "ch1", connector_id, state: "failed", reason_code: "other", at: iso(-1), detail: { agent_id, e2e } });
  await refresh();
  const hint = li("not-here").querySelector(".chain .hint"), fold = hint?.querySelector("details");
  const text = hint?.textContent ?? "", folded = fold?.textContent ?? "";
  return { line: stopped("not-here"), lead: text.replace(folded, ""), folded, open: !!fold?.open, copy: [...hint?.querySelectorAll(".cmd") ?? []].filter((x) => x.querySelector("button")).map((x) => x.querySelector("code").textContent) };
};
T.connectors.push(...[["k1", "a1", ["os:linux"]], ["k2", "a2", ["os:macos"]], ["k3", "a3", ["os:windows"]]].map(([id, agent_id, capabilities]) => ({ id, agent_id, capabilities, status: "online", last_poll_at: iso(0), created_at: iso(900) })));
T.agents.find((a) => a.id === "a4").handle = "Odd Name";
let off = await says("owner_off", "a1", "k1");
check("not allowed by its owner: stop the one that runs, its own line with the name and --sealed, and send it again", ["先停掉", "開機會自己啟動的，看下面", "~/.local/bin/botdle run --profile scout 〈原本的參數〉 --sealed", "不會補送", "再發一次"].every((x) => off.lead.includes(x)), JSON.stringify(off));
check("nothing to copy that leaves out its options", !off.copy.some((x) => x.includes("botdle run")), off.copy.join());
check("folded: the file of a service and how to start that again, listen, and where its name is", !off.open && ["sh ~/.botdle/run-scout.sh", "最後一行的最後面", "--minutes", "ls ~/.config/botdle"].every((x) => off.folded.includes(x)) && !/不用先停掉|再跑起來/.test(off.folded) && off.copy.join() === "systemctl --user restart botdle-scout,~/.local/bin/botdle listen --profile scout --sealed", JSON.stringify(off));
li("not-here").querySelector(".chain .hint details")?.setAttribute("open", ""); await wait(50);
off = await says("owner_off", "a1", "k1");
check("it stays open when the page is drawn again", off.open, JSON.stringify(off));
off = await says("owner_off", "a2", "k2");
check("on a Mac the service has another name", off.copy[0] === "launchctl kickstart -k gui/$(id -u)/dev.botdle.coder", off.copy.join());
off = await says("owner_off", "a3", "k3");
check("on Windows there is no such file, nor a word of it", !off.folded.includes("run-") && !off.lead.includes("開機") && !off.line.includes("~/.local") && off.copy.length === 1 && /^botdle listen --profile \S+ --sealed$/.test(off.copy[0]), JSON.stringify(off));
off = await says("owner_off", "a4");
check("a name that can't go into a command: a word for it, and nothing to copy", off.lead.includes("--profile 名稱 ") && !off.line.includes("Odd Name --") && !off.copy.length, JSON.stringify(off));
let back = await says("removed", "a1", "k1");
check("removed and added again: join with the code of now, and send it again", back.line.includes("還沒有重新加入") && ["頻道設定 › 成員 › 頻道代碼", "再發一次"].every((x) => back.lead.includes(x)) && back.copy.join() === "~/.local/bin/botdle join --bot scout", JSON.stringify(back));
back = await says("removed", "a4");
check("the same without a name that fits", back.copy.join() === "botdle join", back.copy.join());
for (const code of ["fork", "prev_mismatch", "other_roster", "grant_mismatch", "anchor_mismatch", "missing_roster", "epoch_gap", "bad_state"]) {
  const x = await says(code, "a1", "k1");
  check(`${code}: compare the code first, and a status that names the bot`, x.lead.includes("核對頻道代碼") && x.lead.indexOf("核對") < x.lead.indexOf("botdle join") && x.copy[0] === "~/.local/bin/botdle status --profile scout", JSON.stringify(x));
}
// One message that is refused stops no channel, so a status doesn't tell of it: only what the bot prints does.
for (const code of ["from_future", "not_encrypted", "bad_signature", "replay"]) {
  const x = await says(code, "a1", "k1");
  check(`${code}: where else the reason is, as a status doesn't tell it`, /沒有列出原因的話.*執行畫面.*開機會自己啟動的.*紀錄/.test(x.lead), JSON.stringify(x));
}
// Where install.sh leaves the log: a file on a Mac, the journal on Linux. Else one sentence that is true of both.
for (const [os, agent_id, connector_id, log] of [["Linux", "a1", "k1", "journalctl --user -u botdle-scout -n 50"], ["a Mac", "a2", "k2", "tail -n 50 ~/.botdle/logs/coder.log"]]) {
  const x = await says("replay", agent_id, connector_id);
  check(`the log on ${os}: a line to copy`, x.copy.length === 2 && x.copy[1] === log && !x.lead.includes("紀錄檔"), JSON.stringify(x));
}
for (const [what, agent_id, connector_id] of [["Windows", "a3", "k3"], ["a system that isn't known", "a1", null], ["a name that can't go into a command", "a4", null]]) {
  const x = await says("replay", agent_id, connector_id);
  check(`the log, ${what}: no place is named`, /沒有列出原因的話，看 bot 的執行畫面，或執行紀錄的最後幾行。/.test(x.lead) && !/journalctl|logs\/|紀錄檔/.test(x.line), JSON.stringify(x));
}
T.connectors.length = 0; T.agents.find((a) => a.id === "a4").handle = "muse"; await refresh();
refuse = "the hub is busy"; why("not-here").value = "再想想"; why("not-here").dispatchEvent(new w.Event("input")); buttons("not-here")[0].click();
await wait(500);
check("after an error it can be tried again, the reason kept", [why("not-here"), ...buttons("not-here")].every((x) => !x.disabled) && why("not-here").value === "再想想" && pill("not-here") === "待核准", li("not-here").textContent);
refuse = "this approval request is already rejected";
buttons("not-here")[1].click();
Object.assign(T.approvals.find((a) => a.id === "id-not-here"), { status: "rejected", decided_by: "u9", decided_at: iso(0) });
await wait(500);
check("someone else was first: it says so and shows theirs", $("toast").textContent.includes("已經有結果") && pill("not-here") === "已拒絕" && /成員在 .* 拒絕/.test(li("not-here").textContent), $("toast").textContent);
refuse = null; type("");
Object.assign(T.approvals.find((a) => a.id === "id-open"), { status: "pending", decided_by: null, decided_at: null, note: null });
await signIn("admin");
check("an admin gets the buttons", buttons().length === 2);
await signIn("member");
check("a member only reads who decides", !buttons().length && note() === "等擁有者或管理員決定。", note());
T.approvals.find((a) => a.id === "id-open").approver_ids = ["u7"]; await refresh();
check("also when it names someone else", !buttons().length && note().includes("指定的人") && li("open").querySelector(".card-route").textContent.includes("指定的人"), li("open").textContent);
T.approvals.find((a) => a.id === "id-open").approver_ids = ["u7", U]; await refresh();
check("a member it names gets the buttons", buttons().length === 2 && li("open").querySelector(".card-route").textContent.includes("你"), li("open").textContent);
T.approvals.find((a) => a.id === "id-open").approver_ids = [];
failing = "workspace_members";
await signIn("admin");
check("if the role can't be read, the page still opens, without buttons", $("loading").hidden && !buttons().length && note().includes("等擁有者"), $("loading").textContent);
failing = null;
await signIn("owner");

// ---- the header ----
const more = () => $("channel-faces").querySelector(".more")?.textContent;
check("four bots, room for two faces on a phone: +2", more() === "+2", more());
await open("small");
check("two bots: no number", more() === undefined, more());

// ---- the send button ----
const pale = () => $("send-btn").getAttribute("aria-disabled") === "true";
type("");
check("nothing to send: pale, but named and within reach", pale() && !$("send-btn").disabled && $("send-btn").textContent === "送出");
type("  \n");
check("spaces are nothing", pale());
type("嗨");
check("normal with text", !pale());
const sending = submit();
check("empty again at once, and never locked", pale() && !$("send-btn").disabled);
await sending;
check("still so after sending", pale() && !$("send-btn").disabled);
const pick = (files) => { Object.defineProperty($("attach-input"), "files", { value: files, configurable: true }); $("attach-input").dispatchEvent(new w.Event("change")); };
pick([new File(["hi"], "a.txt", { type: "text/plain" })]);
check("normal with only an attachment", !pale());
$("attach-list").querySelector(".x").click();
check("pale when it is taken out", pale());
await open("quiet");
$("messages").querySelector(".empty button").click();
check("normal when the page writes the first hello", $("body").value.startsWith("@scout") && !pale(), $("body").value);

// ---- handles ----
for (const id of ["connect-handle", "pair-handle"]) {
  // Browsers read a pattern with the v flag, and skip one that is not valid.
  let re = null;
  try { re = new RegExp(`^(?:${$(id).getAttribute("pattern")})$`, "v"); } catch { /* not valid */ }
  check(`${id}: a pattern browsers accept, with the hub's rule`, re && ["a", "good-name_1", "a".repeat(40)].every((x) => re.test(x)) && ["Wrong", "a b", "-x", "_x", "", "a".repeat(41)].every((x) => !re.test(x)), $(id).getAttribute("pattern"));
}
$("pair-code").value = "BCDF-GHJK";
$("pair-lookup").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(50);
$("pair-handle").value = "Wrong Name"; $("pair-approve").click(); await wait(50);
check("pairing with a wrong handle is stopped before it is sent", !hubCalls.some((u) => u.endsWith("/pair/approve")));
$("pair-handle").value = "echo"; $("pair-approve").click(); await wait(50);
check("and goes through with a right one", hubCalls.some((u) => u.endsWith("/pair/approve")));

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
