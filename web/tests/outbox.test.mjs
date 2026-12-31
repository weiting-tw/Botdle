// Your own message is on the page at once, and is there once, whatever comes first or gets lost: web/app.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node outbox.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-outbox-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
w.HTMLElement.prototype.scrollIntoView = () => {};
URL.createObjectURL = () => "blob:x"; URL.revokeObjectURL = () => {};
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
// A send without an answer is only said to have failed after 3 seconds (MAY_GO in app.js); up to 6, for a slow machine.
const until = async (ok) => { for (const end = Date.now() + 6000; Date.now() < end; await wait(20)) if (ok()) return true; return false; };

const WS = "ws1", U = "u1";
const T = {
  channels: ["general", "dev"].map((name, i) => ({ id: `ch${i + 1}`, name, workspace_id: WS, hop_limit: 10 })),
  agents: [{ id: "a1", handle: "orca", display_name: "Orca", workspace_id: WS }], connectors: [], workspace_members: [],
  channel_members: [{ id: "m1", kind: "agent", agent_id: "a1", channel_id: "ch1" }],
  messages: [{ id: "first", workspace_id: WS, channel_id: "ch1", sender_kind: "agent", sender_user_id: null, sender_agent_id: "a1", type: "text", body: "hi", created_at: new Date(Date.now() - 60000).toISOString(), hop: 1, reply_to_id: null, attachments: [], meta: {}, idempotency_key: null }],
};
const inserts = [], slots = [];
let uploadError = null, offline = false, stuckUpload = false, stuckSlot = false, noSlot = null;
// How the next message goes. store: does it reach the database; answer: what the page is told, and when.
let next = [];
const lost = () => new Error("Failed to fetch"); // supabase-js gives no code when there was no answer
function from(t) {
  const test = [];
  const q = { then: async (ok, no) => Promise.resolve(offline ? { data: null, error: lost() } : { data: structuredClone(T[t] ?? []).filter((r) => test.every((f) => f(r))), error: null }).then(ok, no) };
  for (const m of ["select", "gte", "is", "gt", "lte", "in", "limit"]) q[m] = () => q;
  q.order = (_k, { ascending = true } = {}) => { if (t === "messages" && !ascending) { const then = q.then; q.then = (ok, no) => then((r) => ({ ...r, data: r.data?.reverse() ?? null })).then(ok, no); } return q; };
  q.eq = (k, v) => { test.push((r) => !(k in r) || r[k] === v); return q; };
  q.insert = (row) => { q.then = async (ok, no) => {
    inserts.push(row);
    const { store = true, answer = null } = next.shift() ?? {};
    const twice = store && T.messages.some((m) => m.idempotency_key === row.idempotency_key);
    if (store && !twice) { T.messages.push({ id: `real-${inserts.length}`, type: "text", hop: 0, reply_to_id: null, attachments: [], meta: {}, sender_agent_id: null, created_at: new Date().toISOString(), ...row }); heard.messages?.({}); }
    const error = await answer;
    return Promise.resolve({ data: null, error: error ?? (twice ? Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" }) : null) }).then(ok, no);
  }; return q; };
  return q;
}
let authCb; const heard = {};
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => ({ data: [], error: null }), auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => ({ error: null }) },
  channel: () => { const c = { on: (_e, f, cb) => { heard[f.table] = cb; return c; }, subscribe: () => c }; return c; }, removeChannel: () => {},
  storage: { from: () => ({ uploadToSignedUrl: async () => { if (stuckUpload) await new Promise(() => {}); return { error: uploadError }; } }) },
}) };
let toHub = null; // why the hub refuses a file that it is to encrypt itself; "": it takes it
globalThis.fetch = async (url, { body }) => {
  if (url === "hub-file") return { ok: !toHub, status: toHub ? 422 : 200, json: async () => ({ message: toHub }) };
  if (!url.endsWith("/attachments")) return { ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: U } }) };
  if (stuckSlot) await new Promise(() => {});
  const f = JSON.parse(body); slots.push(f.name);
  if (noSlot) return { ok: false, status: 400, json: async () => ({ message: noSlot }) };
  return { ok: true, json: async () => ({ path: `p${slots.length}`, ...(toHub === null ? { token: "t" } : { upload_url: "hub-file", method: "PUT", headers: {} }), attachment: { name: f.name, mime: f.mime, size: f.size, path: `p${slots.length}` } }) };
};
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "/api";')
  .replaceAll("within(30000,", "within(700,").replace("60000 + f.size", "700 + f.size").replace("setInterval(", "(() => {})("));
localStorage.setItem("botdle.lang", "zh-Hant");
await import(path.join(tmp, "app.mjs"));
const ME = { access_token: "jwt", user: { id: U, email: "me@example.com" } };
authCb("INITIAL_SESSION", ME);
await wait(400);

const $ = (id) => w.document.getElementById(id), results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const click = (name) => [...w.document.querySelectorAll("#channels button")].find((n) => n.textContent.includes(name)).click();
const go = async (name) => { click(name); await wait(); };
const type = (text) => { $("body").value = text; $("body").dispatchEvent(new Event("input", { bubbles: true })); };
const submit = async () => { $("composer").dispatchEvent(new Event("submit", { cancelable: true })); await wait(); };
const pick = (name, size = 3) => { Object.defineProperty($("attach-input"), "files", { configurable: true, value: [new File(["a".repeat(size)], name, { type: "application/pdf" })] }); $("attach-input").dispatchEvent(new Event("change")); };
const files = () => [...w.document.querySelectorAll("#attach-list .tile")].map((n) => n.title).join();
const box = () => JSON.stringify([$("body").value, files(), $("reply-to").textContent]);

const rows = (text) => [...$("messages").querySelectorAll(".msg")].filter((n) => n.querySelector(".text, .attachments")?.textContent.includes(text));
const one = (text) => rows(text).length === 1 ? rows(text)[0] : null;
const real = (text) => !!one(text)?.dataset.id.startsWith("real-");
const failed = (text) => until(() => one(text)?.classList.contains("failed"));
const show = (text) => rows(text).map((n) => `${n.dataset.id.slice(0, 6)} ${n.className} ${n.textContent}`).join(" | ") || "none";
const press = async (text, name) => { [...one(text).querySelectorAll("button")].find((b) => b.textContent === name).click(); await wait(); };
const held = () => { let go; const answer = new Promise((r) => { go = r; }); return { answer, go }; };
const keys = (text) => inserts.filter((m) => m.body === text).map((m) => m.idempotency_key);
const say = async (text, how) => { if (how) next.push(how); type(text); await submit(); };

// ---- at once ----
{
  const a = held(); type("馬上看到");
  next.push({ store: false, answer: a.answer }); $("composer").dispatchEvent(new Event("submit", { cancelable: true }));
  check("it is on the page the moment send is pressed, as being sent", one("馬上看到")?.classList.contains("me") && one("馬上看到").textContent.includes("傳送中"), show("馬上看到"));
  check("the box is free for the next one", $("body").value === "" && !$("send-btn").disabled);
  check("it can't be answered or marked before it is there", !one("馬上看到").querySelector(".reply-btn, .react-btn"));
  await wait(); a.go(Object.assign(new Error("new row violates row-level security policy"), { code: "42501" })); await wait(200);
  check("refused: it says so at once and why, with a way to send it again", one("馬上看到")?.classList.contains("failed") && one("馬上看到").textContent.includes("沒送出") && one("馬上看到").textContent.includes("重送") && !one("馬上看到").textContent.includes("傳送中"), show("馬上看到"));
  await press("馬上看到", "重送"); await wait(400);
  check("sent again: the real one, once", real("馬上看到"), show("馬上看到"));
  check("with the same key both times", keys("馬上看到").length === 2 && new Set(keys("馬上看到")).size === 1, keys("馬上看到").join());
}
// ---- which comes first ----
{
  const a = held(); await say("事件先到", { answer: a.answer }); await wait(400);
  check("the event comes before the answer: the real one, once, no longer being sent", real("事件先到") && !one("事件先到").textContent.includes("傳送中"), show("事件先到"));
  a.go(null); await wait(400);
  check("then the answer: still once", real("事件先到"), show("事件先到"));
}
{
  const a = held(); await say("事件先到，回應丟了", { answer: a.answer }); await wait(400);
  a.go(lost()); await wait(3400); // past the 3 seconds before a failure is said
  check("the event comes, the answer gets lost: not called a failure", real("事件先到，回應丟了") && $("toast").hidden | !$("toast").textContent.includes("事件"), show("事件先到，回應丟了"));
}
{
  const on = heard.messages; heard.messages = null; const a = held();
  await say("回應先到", { answer: a.answer }); a.go(null); await wait(20);
  check("the answer comes first: once, no longer being sent", one("回應先到") && !one("回應先到").textContent.includes("傳送中"), show("回應先到"));
  await wait(400); check("the read after it: the real one, once", real("回應先到"), show("回應先到"));
  on({}); await wait(400); check("and the event last: still once", real("回應先到"), show("回應先到"));
  heard.messages = on;
}
// ---- it arrived, but no answer came ----
{
  const on = heard.messages; heard.messages = null;
  await say("到了但沒回應", { answer: lost() }); await until(() => real("到了但沒回應"));
  check("no answer, but it is there: found by its key and not called a failure", real("到了但沒回應"), show("到了但沒回應"));
  const a = held(); await say("斷線了", { answer: a.answer }); offline = true; a.go(lost()); await failed("斷線了");
  check("offline: not sent, as far as can be told", one("斷線了")?.classList.contains("failed"), show("斷線了"));
  await press("斷線了", "放回輸入框"); await wait();
  check("nor can it go back into the box then: it may have arrived", $("body").value === "" && one("斷線了")?.classList.contains("failed") && $("toast").textContent.includes("查不到"), `${$("body").value} ${$("toast").textContent}`);
  offline = false; await press("斷線了", "重送"); await wait(400);
  check("sent again after it had arrived: one message, not two", real("斷線了") && T.messages.filter((m) => m.body === "斷線了").length === 1 && new Set(keys("斷線了")).size === 1, show("斷線了"));
  const b = held(); await say("其實到了", { answer: b.answer }); offline = true; b.go(lost()); await failed("其實到了"); offline = false;
  await press("其實到了", "放回輸入框"); await wait(400);
  check("taking back one that did arrive: it says so, and the box stays empty", $("body").value === "" && real("其實到了") && $("toast").textContent.includes("已經送到"), `${$("body").value} ${show("其實到了")}`);
  heard.messages = on;
}
{
  await say("要改字", { store: false, answer: lost() }); await failed("要改字");
  type("後來打的"); await press("要改字", "放回輸入框"); await wait();
  check("taking back one that did not: in the box, before what was typed since, and off the page", $("body").value === "要改字\n後來打的" && !rows("要改字").length, `${$("body").value} ${show("要改字")}`);
  await submit(); await wait(300);
  check("it is a new message then, with a key of its own", real("後來打的") && !keys("要改字").includes(keys("要改字\n後來打的")[0]), show("後來打的"));
}
// ---- a request that hangs ----
{
  await say("卡住", { store: false, answer: new Promise(() => {}) }); await wait(300);
  await say("排在後面"); await wait(100);
  check("the next one is shown too, and waits its turn", one("排在後面")?.textContent.includes("傳送中") && !keys("排在後面").length, show("排在後面"));
  await until(() => one("卡住")?.classList.contains("failed") && real("排在後面"));
  check("no answer for long: not sent, and the next one goes", one("卡住")?.classList.contains("failed") && real("排在後面"), `${show("卡住")} / ${show("排在後面")}`);
  await press("卡住", "重送"); await wait(400);
}
// ---- order ----
{
  const a = held(); next.push({ answer: a.answer }); type("甲一"); submit(); type("甲二"); await submit();
  check("two in a row: both shown, in order", [...$("messages").querySelectorAll(".msg")].slice(-2).map((n) => n.querySelector(".text").textContent).join() === "甲一,甲二", show("甲"));
  a.go(null); await wait(400);
  check("and they arrive in that order", T.messages.slice(-2).map((m) => m.body).join() === "甲一,甲二" && real("甲一") && real("甲二"), T.messages.slice(-2).map((m) => m.body).join());
}
// ---- files, and a reply ----
{
  w.document.querySelector('[data-id="first"] .reply-btn').click();
  pick("a.pdf"); pick("b.pdf"); await say("有附件", { store: false, answer: lost() }); await failed("有附件");
  check("files and the message it answers are shown while it is not there yet", one("有附件")?.textContent.includes("a.pdf") && one("有附件").textContent.includes("b.pdf") && !!one("有附件").querySelector(".quote"), show("有附件"));
  await press("有附件", "重送"); await wait(400);
  check("sent again without uploading them again", slots.join() === "a.pdf,b.pdf" && inserts.at(-1).attachments.length === 2 && inserts.at(-1).reply_to_id === "first", slots.join());
  slots.length = 0; uploadError = new Error("offline"); pick("c.pdf"); await say("上傳失敗"); await failed("上傳失敗");
  check("an upload that fails: not sent, nothing was written", one("上傳失敗")?.classList.contains("failed") && !keys("上傳失敗").length, show("上傳失敗"));
  uploadError = null; await press("上傳失敗", "重送"); await wait(400);
  check("the upload is tried again too", slots.join() === "c.pdf,c.pdf" && keys("上傳失敗").length === 1 && T.messages.at(-1).body === "上傳失敗", slots.join());
}
// ---- a file the server doesn't take, though the page did ----
{
  const program = "file_blocked: programs and installers (.exe) are not allowed. Don't send this file again: leave it out, or post a link to where it can be downloaded";
  const quiet = async () => { for (const tell of [() => heard.messages?.({}), () => w.document.dispatchEvent(new Event("visibilitychange")), () => w.dispatchEvent(new Event("online"))]) { tell(); await wait(200); } await wait(1600); };
  for (const [what, text, refuse, asks] of [
    ["when asking for its place", "位置不給", () => { noSlot = program; }, [1, 0]],
    ["when the hub gets it", "檔案不收", () => { toHub = program; }, [1, 0]],
    ["when the message is written", "訊息不收", () => { next.push({ store: false, answer: Object.assign(new Error(program), { code: "22023" }) }); }, [1, 1]],
  ]) {
    slots.length = 0; refuse(); pick("c.pdf"); await say(text); await wait(200);
    check(`refused ${what}: it says so at once`, one(text)?.classList.contains("failed"), show(text));
    await quiet();
    check(`refused ${what}: it stays, with its text and file, and says why`, one(text)?.classList.contains("failed") && one(text).textContent.includes("c.pdf") && one(text).textContent.includes("不能傳程式或安裝檔（exe、apk、msi、dmg 等）"), show(text));
    check(`refused ${what}: it isn't sent again by itself`, slots.length === asks[0] && keys(text).length === asks[1], `${slots} ${keys(text)}`);
    noSlot = toHub = null; type(""); await press(text, "放回輸入框"); await wait(200);
    check(`refused ${what}: back in the box, the file can be taken out and the text sent`, box() === JSON.stringify([text, "c.pdf", ""]), box());
    w.document.querySelector("#attach-list .x").click(); await submit(); await wait(300);
    check(`refused ${what}: and it goes without the file`, real(text) && !inserts.at(-1).attachments, show(text));
  }
}
// ---- another channel ----
{
  const a = held(); await say("在 general 送", { store: false, answer: a.answer }); await go("dev");
  check("another channel doesn't show it", !rows("在 general 送").length, show("在 general 送"));
  a.go(lost()); await until(() => !$("toast").hidden && $("toast").textContent.includes("#general"));
  check("a failure is said there, with the channel's name", $("toast").textContent.includes("#general") && !$("toast").hidden && !rows("在 general 送").length, $("toast").textContent);
  await go("general");
  check("and it waits in its own channel", one("在 general 送")?.classList.contains("failed"), show("在 general 送"));
  const { setLang } = await import(path.join(tmp, "i18n.js"));
  await setLang("en"); await wait();
  check("in English", /Not sent/.test(one("在 general 送").textContent) && one("在 general 送").textContent.includes("Send again") && one("在 general 送").textContent.includes("Back to the box"), show("在 general 送"));
  await setLang("zh-Hant"); await wait();
  await press("在 general 送", "重送"); await go("dev"); await go("general"); await wait(300);
  check("sent while another channel was open: there on return, once", real("在 general 送"), show("在 general 送"));
}
// ---- an upload that hangs ----
{
  stuckUpload = true; pick("stuck.pdf"); await say("上傳卡住"); await say("同頻道的下一則");
  check("the next one in its own channel waits its turn", one("上傳卡住")?.textContent.includes("上傳") && !keys("同頻道的下一則").length, show("同頻道的下一則"));
  await go("dev"); await say("別的頻道照送"); await wait(200);
  check("an upload that hangs holds up no other channel", real("別的頻道照送"), show("別的頻道照送"));
  await go("general");
  await until(() => one("上傳卡住")?.classList.contains("failed") && real("同頻道的下一則"));
  check("after a while it is not sent, with a way to send it again, and the next one goes", one("上傳卡住")?.classList.contains("failed") && one("上傳卡住").textContent.includes("重送") && one("上傳卡住").textContent.includes("沒送出：等太久沒有回應") && real("同頻道的下一則"), `${show("上傳卡住")} / ${show("同頻道的下一則")}`);
  pick("big.pdf", 60000); await say("大檔"); await wait(3840); // a small one has failed by now: after 0.7 seconds here, and the 3 before it is said
  check("a big file gets longer", !one("大檔")?.classList.contains("failed"), show("大檔"));
  await failed("大檔");
  check("but not for ever", one("大檔")?.classList.contains("failed"), show("大檔"));
  stuckUpload = false; await press("上傳卡住", "重送"); await press("大檔", "重送"); await wait(400);
  check("sent again, both arrive once with their file", real("上傳卡住") && real("大檔") && inserts.at(-1).attachments.length === 1, `${show("上傳卡住")} / ${show("大檔")}`);
  stuckSlot = true; pick("slot.pdf"); await say("位置卡住"); await failed("位置卡住"); stuckSlot = false;
  check("nor is the place for a file waited for without end", one("位置卡住")?.classList.contains("failed"), show("位置卡住"));
  await press("位置卡住", "重送"); await wait(300);
}
check("nothing was written twice", new Set(T.messages.map((m) => m.idempotency_key)).size === T.messages.length);
// ---- signing out ----
{
  await say("還沒送出", { store: false, answer: lost() }); await failed("還沒送出");
  const a = held(); await say("在路上", { store: false, answer: a.answer }); await say("在排隊");
  const before = inserts.length;
  authCb("SIGNED_OUT", null); await wait();
  authCb("SIGNED_IN", { access_token: "jwt2", user: { id: "u2", email: "next@example.com" } }); await wait(400);
  a.go(lost()); await wait(3400); // past the 3 seconds before a failure is said
  check("the next person sees nothing of it, and nothing goes out in their name", !$("app").hidden && !rows("還沒送出").length && !rows("在路上").length && !rows("在排隊").length && inserts.length === before, `${inserts.length - before} ${show("在")}`);
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
