// What a person reads when pairing is refused: locked out after wrong codes, a
// code tried too often, a reject that did not go through, and the sign-in email
// limit, which has its own words. web/app.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node pair-errors.test.mjs
import { checks, hub, loadPage, opening, openWindow, supabase, wait as waitFor } from "./page.mjs";
const w = openWindow(), { check, done } = checks();
const wait = (ms = 50) => waitFor(ms);

const WS = "ws1", U = "u1";
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: [], connectors: [], channel_members: [], messages: [], message_state_log: [], delivery_events: [], task_assignments: [], approvals: [], workspaces: [],
  workspace_members: [{ workspace_id: WS, user_id: U, role: "member" }],
};
let otpError = "";
const db = supabase(T, { rpc: (fn) => opening({ id: WS, name: "W", owner_id: U })[fn], auth: { signInWithOtp: async () => ({ error: new Error(otpError) }) } });

// What the hub answers to the next pairing calls: [status, body], or "offline".
const OK = {
  lookup: [200, { requested_name: "Echo", requested_mode: "polling", expires_at: new Date(Date.now() + 600e3).toISOString() }],
  approve: [200, { agent: { handle: "echo" } }],
  cancel: [200, { cancelled: true }],
};
const answer = { ...OK }, calls = [];
globalThis.fetch = hub({ id: WS, name: "W", owner_id: U }, (at, body) => {
  const what = /^\/owner\/pair\/(\w+)$/.exec(at)?.[1];
  if (!what) return;
  calls.push({ what, body });
  if (answer[what] === "offline") return new TypeError("Failed to fetch");
  return answer[what];
});
await loadPage(db);
db.auth.tell("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait(400);

const $ = (id) => w.document.getElementById(id);
const msg = () => $("pair-msg").textContent;
const open = () => !$("pair-review").hidden;
const speak = async (code) => { const s = w.document.querySelector("select[data-lang]"); s.value = code; s.dispatchEvent(new w.Event("change", { bubbles: true })); await wait(20); };
const lookup = async (reply = OK.lookup, code = "BCDF-GHJK") => {
  answer.lookup = reply; $("pair-code").value = code;
  $("pair-lookup").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait();
};
const press = async (what, reply) => { answer[what] = reply; $(`pair-${what}`).click(); await wait(); };
// A review that is open and says nothing yet, whatever the last check left behind.
const fresh = async () => { $("pair-review").hidden = true; await lookup(); };
// The message now, and again after changing the language while it is on the page.
const says = async (name, lang, words) => {
  const other = lang === "en" ? "zh-Hant" : "en";
  check(`${lang}: ${name}`, msg() === words[lang], JSON.stringify(msg()));
  await speak(other);
  check(`${lang}: ${name}, re-worded in ${other}`, msg() === words[other], JSON.stringify(msg()));
  await speak(lang);
};

const BLOCKED = [429, { error: "rate_limited", message: "too many wrong codes, wait a few minutes" }];
const USED = [429, { error: "rate_limited", message: "too many attempts on this code; start pairing again" }];
const WAIT = [429, { error: "rate_limited", reason: "pair_wait", message: "boom" }]; // only the code says why
const blocked = { "zh-Hant": "輸錯太多次了，請 10 分鐘後再試", en: "Too many wrong codes. Try again in 10 minutes" };
const used = { "zh-Hant": "這組配對碼試太多次，已經失效，請重新配對", en: "This code was tried too many times and no longer works. Start pairing again" };
const denied = { "zh-Hant": "已拒絕這次配對。", en: "Pairing rejected." };
const gone = { "zh-Hant": "這組碼已經失效或處理過了", en: "This code has expired or was already dealt with" };
const prefixed = (zh, en, why) => ({ "zh-Hant": zh + why["zh-Hant"], en: en + why.en });
const notDenied = (why) => prefixed("沒有拒絕成功：", "Not rejected: ", why);

for (const lang of ["zh-Hant", "en"]) {
  await speak(lang);

  // ---- locked out ----
  $("pair-review").hidden = true;
  await lookup(BLOCKED);
  await says("blocked lookup", lang, blocked);
  check(`${lang}: blocked lookup opens no review`, !open());

  await fresh();
  await press("approve", BLOCKED);
  await says("blocked approve", lang, blocked);

  await fresh();
  await press("cancel", BLOCKED);
  await says("blocked reject", lang, blocked);
  check(`${lang}: blocked reject keeps the review open`, open());
  calls.length = 0;
  await press("cancel", OK.cancel);
  check(`${lang}: the pairing is still pending: rejecting again sends the same code`, calls.length === 1 && calls[0].what === "cancel" && calls[0].body.user_code === "BCDF-GHJK", JSON.stringify(calls));
  await says("that reject is confirmed", lang, denied);
  check(`${lang}: and closes the review`, !open());

  // ---- the same, by the code alone ----
  $("pair-review").hidden = true;
  await lookup(WAIT);
  check(`${lang}: pair_wait, lookup: locked out, and no review`, msg() === blocked[lang] && !open(), msg());
  for (const what of ["approve", "cancel"]) {
    await fresh();
    await press(what, WAIT);
    check(`${lang}: pair_wait, ${what}: locked out`, msg() === blocked[lang], msg());
  }
  await fresh();
  await press("approve", [429, { ...BLOCKED[1], reason: "nobody_knows" }]);
  check(`${lang}: a code that the page doesn't know: the sentence decides`, msg() === blocked[lang], msg());

  // ---- a code that the page knows decides, whatever the sentence ----
  const GONE = [404, { ...BLOCKED[1], reason: "pair_gone" }];
  $("pair-review").hidden = true;
  await lookup(GONE);
  check(`${lang}: pair_gone with the sentence of a lockout, lookup: gone, not locked out`, msg() === prefixed("找不到這組配對碼：", "Pairing code not found: ", gone)[lang], msg());
  for (const [what, says] of [["approve", prefixed("核准失敗：", "Not approved: ", gone)], ["cancel", notDenied(gone)]]) {
    await fresh();
    await press(what, GONE);
    check(`${lang}: pair_gone with the sentence of a lockout, ${what}: gone, not locked out`, msg() === says[lang], msg());
  }
  await fresh();
  await press("approve", [429, { ...BLOCKED[1], reason: ["pair_gone"] }]);
  check(`${lang}: a code that is no text: the sentence decides`, msg() === blocked[lang], msg());

  // ---- reject that fails for another reason ----
  for (const [name, reply, why] of [
    ["offline", "offline", { "zh-Hant": "連不到伺服器，檢查網路後再試一次", en: "Can't reach the server. Check your connection and try again" }],
    ["500", [500, { error: "internal", message: "boom" }], { "zh-Hant": "發生錯誤，請再試一次", en: "Something went wrong. Try again" }],
  ]) {
    await fresh();
    await press("cancel", reply);
    await says(`reject, ${name}`, lang, notDenied(why));
    check(`${lang}: reject, ${name}: the review stays open`, open());
  }
  await fresh();
  await press("cancel", [200, { cancelled: false }]);
  await says("reject of a code already gone", lang, gone);
  check(`${lang}: reject of a code already gone closes the review`, !open());

  // ---- one code tried too often ----
  await fresh();
  await press("approve", USED);
  await says("approve, code used up", lang, prefixed("核准失敗：", "Not approved: ", used));
  $("pair-review").hidden = true;
  await lookup(USED);
  await says("lookup, code used up", lang, prefixed("找不到這組配對碼：", "Pairing code not found: ", used));

  // ---- the sign-in email limit keeps its own words ----
  const often = { "zh-Hant": "寄太多次了，請過幾分鐘再試（每小時只能寄幾封登入信）", en: "Too many emails. Wait a few minutes and try again (only a few sign-in emails can go out per hour)" };
  const soon = { "zh-Hant": "同一個 email 要隔 60 秒才能再寄", en: "the same email address can get one only every 60 seconds" };
  for (const [raw, mail] of [["email rate limit exceeded", often], ["For security purposes, you can only request this after 30 seconds.", soon]]) {
    otpError = raw; $("email").value = "me@example.com";
    $("login-form").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait();
    const said = $("login-msg").textContent;
    check(`${lang}: sign-in "${raw}"`, said.endsWith(mail[lang]) && !said.includes(raw), JSON.stringify(said));
  }
}

done();
