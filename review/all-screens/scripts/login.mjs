// Signing in, what stands in its way, invites, the page for an assistant's permission, the page about Botdle, the old address.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { x, ROOT, scene as walk, snap as picture, phone, desk, done } from "./base.mjs";

// In parts, to run one at a time: login.mjs a: (the way in), b: (code, link, password, passkey), c: (signed out, first channel), d: (old address, long texts), join, oauth, about.
let part = "a";
const scene = (name, ...more) => walk(`${part}: ${name}`, ...more);
/** The sign-in page may be longer than the phone: all of it, to its last line. */
const snap = async (b, name, about) => picture(b, name, { tall: await b.page.evaluate(() => !!document.getElementById("login")?.checkVisibility()) || undefined, ...about });
const { home, answer, token, site } = x;
const out = (more = {}) => phone({ signedIn: false, ...more });
const path = (req) => new URL(req.url()).pathname;
/** The server as it is, but for the paths in `other`: (p, req) => [status, body], or null for no network. */
const but = (other) => (p, req) => { const f = other[path(req)]; const got = f && f(p, req); return got === undefined ? answer(p, req) : got; };
const byLink = `${home}#access_token=${token}&refresh_token=sample&expires_in=3600&expires_at=${Math.floor(Date.now() / 1000) + 3600}&token_type=bearer&type=magiclink`;
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const signIn = async ({ page, $ }, to = home) => { await page.goto(to); await $("#login").waitFor(); };
const mailed = async (b, to) => { await signIn(b, to); await b.$("#email").fill("demo@example.com"); await b.$("#login-send").click(); await b.$("#login-digits").waitFor(); };
const says = (b, id, words) => b.page.waitForFunction(([id, words]) => document.querySelector(id)?.innerText.includes(words), [id, words]);
const never = new Promise(() => {});
const MAIL = "打開 Botdle › 輸入 Email › 點「寄登入信給我」";

// ---- the first moments ----
const held = async (options, to, name, about) => scene(name.replace(/^login-\d+-/, ""), options, async (b) => {
  const usual = site.answer, waiting = [];
  site.answer = (p, req, res) => { if (usual(p, req, res)) return true; if (!/\.js$/.test(p) || /\/(theme|early|boot|config)\.js$/.test(p)) return false; waiting.push(res); return true; };
  try { await b.page.goto(to, { waitUntil: "commit" }); await b.page.waitForFunction(() => document.getElementById("app") && document.getElementById("loading-text")?.innerText.trim()); await snap(b, name, about); }
  finally { site.answer = usual; for (const res of waiting) res.writeHead(404).end(); }
});
await held(out(), home, "login-01-loading", { title: "打開中（還沒登入）", how: "還沒登入時打開 Botdle，程式還在下載的那一下" });
await scene("opening-channels", phone(), async (b) => {
  await b.page.route(/\/owner\/bootstrap$|\/rest\/v1\/workspace_members/, () => never);
  await b.page.goto(home, { waitUntil: "commit" }); await says(b, "#loading-text", "載入你的頻道");
  await snap(b, "login-02-loading-channels", { title: "打開中（已登入）", how: "登入過的裝置再打開 Botdle，頻道還沒讀到的那一下" });
});

// ---- the sign-in page ----
await scene("start", out(), async (b) => { await signIn(b); await snap(b, "login-03-start", { title: "登入", how: "還沒登入時打開 Botdle" }); });
await scene("bots-talk", out({ reducedMotion: "no-preference" }), async (b) => {
  await signIn(b); await b.$("#login-art .ask").waitFor();
  await snap(b, "login-04-bots-ask", { title: "登入：上方動畫，有人問 bot", how: "還沒登入時打開 Botdle，看上方的動畫" });
  await b.$("#login-art .say:not(.dots):not(.done)").waitFor();
  await snap(b, "login-05-bots-answer", { title: "登入：上方動畫，bot 回答", how: "還沒登入時打開 Botdle，看上方的動畫幾秒" });
});
await scene("start-passkey", out(), async (b) => {
  b.p.passkeys = []; await b.context.addInitScript(x.knowsPasskeys, [true]);
  await signIn(b); await b.$("#login-passkey").waitFor();
  await snap(b, "login-06-start-passkey", { title: "登入：可以用 passkey", how: "還沒登入時，用支援 passkey 的瀏覽器打開 Botdle" });
});
await scene("start-iphone", out({ userAgent: IPHONE }), async (b) => {
  await signIn(b); await b.$("#login-card .install").waitFor();
  await snap(b, "login-07-start-iphone", { title: "登入：iPhone，可以安裝成 app", how: "還沒登入時，用 iPhone 的瀏覽器打開 Botdle" });
});
await scene("sending", out(), async (b) => {
  await b.page.route(/\/auth\/v1\/otp/, () => never);
  await signIn(b); await b.$("#email").fill("demo@example.com"); await b.$("#login-send").click(); await says(b, "#login-send", "寄送中");
  await snap(b, "login-08-sending", { title: "登入信寄送中", how: MAIL });
});
for (const [name, words, got, title, how] of [
  ["login-09-no-account", "還沒有 Botdle 帳號", [422, { code: "otp_disabled", msg: "Signups not allowed for otp" }], "沒寄出去：沒有帳號", "打開 Botdle › 輸入沒有帳號的 Email › 點「寄登入信給我」"],
  ["login-10-mail-limit", "寄太多次了", [429, { code: "over_email_send_rate_limit", msg: "email rate limit exceeded" }], "沒寄出去：寄太多次", "短時間內點很多次「寄登入信給我」"],
  ["login-11-mail-offline", "連不到伺服器", null, "沒寄出去：沒有網路", `沒有網路時${MAIL}`],
]) await scene(name.slice(9), out({ answers: but({ "/auth/v1/otp": () => got }) }), async (b) => {
  await signIn(b); await b.$("#email").fill("demo@example.com"); await b.$("#login-send").click(); await says(b, "#login-msg", words);
  await snap(b, name, { title, how });
});

part = "b";
// ---- the code from the mail ----
await scene("code", out(), async (b) => {
  await mailed(b); await snap(b, "login-12-code", { title: "信已寄出，輸入驗證碼", how: MAIL });
  await b.$("#login-digits").fill("12"); await b.$("#login-code-go").click(); await says(b, "#login-code-msg", "6 位數");
  await b.page.evaluate(() => { const m = JSON.parse(localStorage.getItem("botdle.mailed")); localStorage.setItem("botdle.mailed", JSON.stringify({ ...m, at: m.at - 61000 })); }); // a minute later
  await snap(b, "login-13-code-short", { title: "驗證碼沒打完", how: `${MAIL} › 驗證碼少打幾個字 › 點「登入」` });
  await b.page.reload(); await b.$("#login-again:enabled").waitFor();
  await snap(b, "login-14-code-again", { title: "等了 1 分鐘，可以再寄一次", how: `${MAIL} › 等 1 分鐘` });
});
await scene("code-iphone", out({ userAgent: IPHONE, app: true }), async (b) => { await mailed(b); await snap(b, "login-15-code-iphone", { title: "信已寄出，輸入驗證碼（iPhone 主畫面的 app）", how: `在 iPhone 主畫面的 Botdle 裡，${MAIL}` }); });
for (const [name, words, got, title, how] of [
  ["login-16-code-wrong", "驗證碼不對", [403, { code: "otp_expired", msg: "Token has expired or is invalid" }], "驗證碼不對", "打錯或用舊的驗證碼 › 點「登入」"],
  ["login-17-code-many", "試太多次", [429, { code: "over_request_rate_limit", msg: "Request rate limit reached" }], "驗證碼試太多次", "5 分鐘內打錯超過 30 次"],
  ["login-18-code-offline", "沒有登入成功", null, "驗證碼：沒有網路", "輸入驗證碼後沒有網路 › 點「登入」"],
]) await scene(name.slice(9), out({ answers: but({ "/auth/v1/verify": () => got }) }), async (b) => {
  await mailed(b); await b.$("#login-digits").fill("123456"); await b.$("#login-code-go").click(); await says(b, "#login-code-msg", words);
  await snap(b, name, { title, how: `${MAIL} › ${how}` });
});
await scene("signing-in", out(), async (b) => {
  await b.page.route(/\/auth\/v1\/verify/, () => never);
  await mailed(b); await b.$("#login-digits").fill("123456"); await b.$("#login-code-go").click(); await says(b, "#loading-text", "正在登入");
  await snap(b, "login-19-signing-in", { title: "正在登入", how: `${MAIL} › 輸入驗證碼 › 點「登入」` });
});

// ---- the button in the mail ----
await held(out(), `${home}#token_hash=abc123`, "login-20-link-opening", { title: "從信裡打開登入", how: "點登入信裡的按鈕，程式還在下載的那一下" });
await scene("link-press", out(), async (b) => { await signIn(b, `${home}#token_hash=abc123`); await b.$("#login-link-go").waitFor(); await snap(b, "login-21-link-press", { title: "從信裡打開，再按一次登入", how: "點登入信裡的按鈕" }); });
await scene("link-over", out({ answers: but({ "/auth/v1/verify": () => [403, { code: "otp_expired", msg: "Email link is invalid or has expired" }] }) }), async (b) => {
  await signIn(b, `${home}#token_hash=abc123`); await b.$("#login-link-go").click(); await says(b, "#login-msg", "已經失效");
  await snap(b, "login-22-link-over", { title: "登入連結失效", how: "點舊的登入信裡的按鈕 › 點「登入」" });
});
await scene("link-offline", out({ answers: but({ "/auth/v1/verify": () => null }) }), async (b) => {
  await signIn(b, `${home}#token_hash=abc123`); await b.$("#login-link-go").click(); await says(b, "#login-msg", "沒有登入成功");
  await snap(b, "login-23-link-offline", { title: "從信裡登入：沒有網路", how: "點登入信裡的按鈕 › 沒有網路時點「登入」" });
});
await scene("link-refused", out(), async (b) => {
  await signIn(b, `${home}#error=server_error&error_code=unexpected_failure&error_description=Error+confirming+user`); await says(b, "#login-msg", "登入沒有成功");
  await snap(b, "login-24-link-refused", { title: "登入連結沒有成功", how: "點登入信裡的連結，伺服器那邊出錯" });
});
await scene("link-already", phone(), async (b) => {
  await x.enter(b); await b.page.evaluate(() => { location.hash = "token_hash=abc123"; }); await says(b, "#toast", "你已經登入");
  await snap(b, "login-25-link-already", { title: "已經登入，又點了登入信", how: "已經登入時，點登入信裡的按鈕" });
});

// ---- a password ----
for (const [name, words, got, title, how] of [
  ["login-26-password", null, undefined, "用密碼登入", "打開網址結尾是 ?signin=password 的登入頁（只給審查用的帳號）"],
  ["login-27-password-wrong", "密碼不對", [400, { code: "invalid_credentials", msg: "Invalid login credentials" }], "密碼不對", "密碼登入頁 › 打錯密碼 › 點「用密碼登入」"],
  ["login-28-password-many", "試太多次", [429, { code: "over_request_rate_limit", msg: "Request rate limit reached" }], "密碼試太多次", "密碼登入頁 › 5 分鐘內打錯超過 30 次"],
]) await scene(name.slice(9), out({ answers: but({ "/auth/v1/token": () => got }) }), async (b) => {
  await b.page.goto(`${home}?signin=password`); await b.$("#login-password").waitFor();
  if (words) { await x.byPassword(b, "demo@example.com", "not-it"); await says(b, "#password-msg", words); }
  await snap(b, name, { title, how });
});

// ---- a passkey ----
const refusedBy = (code) => but({ "/auth/v1/passkeys/authentication/verify": () => [400, { code: 400, error_code: code, msg: code }] });
for (const [name, words, code, title, how] of [
  ["login-29-passkey-stopped", "沒有用 passkey 登入", null, "passkey 沒有登入成功", "按了取消，或這台裝置沒有 passkey"],
  ["login-30-passkey-gone", "不能用了", "webauthn_credential_not_found", "passkey 已經刪除", "選了已經刪除的 passkey"],
  ["login-31-passkey-slow", "等太久了", "webauthn_challenge_expired", "passkey 等太久", "過了 5 分鐘才完成"],
]) await scene(name.slice(9), out({ answers: code ? refusedBy(code) : answer }), async (b) => {
  b.p.passkeys = []; await b.context.addInitScript(x.knowsPasskeys, [true]); await b.context.addInitScript(x.devicePasskeys, ["desk", "k1"]); // the browser's own window is played
  await signIn(b); await b.$("#login-passkey").waitFor();
  if (!code) await b.page.evaluate(() => { window.device.says = "NotAllowedError"; });
  await b.$("#login-passkey").click(); await b.page.waitForFunction((w) => { const s = document.getElementById("login-msg").innerText; return s && s.includes(w); }, words);
  await snap(b, name, { title, how: `登入頁 › 點「用 passkey 登入」› ${how}` });
});

part = "c";
// ---- signed out from elsewhere ----
await scene("signed-out", phone({ answers: x.REFUSES }), async (b) => {
  await x.enter(b); await b.$("#body").fill("你好"); b.p.out = true; await b.$("#send-btn").click(); await says(b, "#login-msg", "已經登出");
  await snap(b, "login-32-signed-out", { title: "這台裝置被登出了", how: "在別台裝置把這台登出，再回到這台用 Botdle" });
});
const withKeys = async (b) => { x.lockable(b.p); await x.enter(b); await x.drawn(b); await x.openSettings(b); await b.$("#me-e2e button").first().click(); await x.makeKeys(b); await b.$("#e2e-sheet").waitFor({ state: "hidden" }); };
await scene("left-keys", phone({ answers: x.REFUSES }), async (b) => {
  await withKeys(b); b.p.out = true; await b.page.goto("about:blank"); await b.page.goto(home); await b.$("#left-keys").waitFor();
  await snap(b, "login-33-left-keys", { title: "被登出，🔒 頻道的鑰匙還在", how: "用過 🔒 頻道的裝置，被別台登出後再打開 Botdle" });
  await b.$("#left-keys button").click(); await b.$("#ask").waitFor();
  await snap(b, "login-34-left-keys-ask", { title: "確認刪掉 🔒 頻道的鑰匙", how: "被登出後的登入頁 › 點「刪掉鑰匙」" });
  await b.$("#ask-yes").click(); await b.$("#left-keys").waitFor({ state: "detached" });
  await snap(b, "login-35-left-keys-done", { title: "🔒 頻道的鑰匙刪掉了", how: "被登出後的登入頁 ›「刪掉鑰匙」› 確認" });
});

// ---- signed in, on the way to the first channel ----
await scene("load-failed", phone({ answers: but({ "/functions/v1/api/owner/bootstrap": () => null, "/rest/v1/workspace_members": () => null }) }), async (b) => {
  await b.page.goto(home); await says(b, "#loading", "載入失敗");
  await snap(b, "login-36-load-failed", { title: "載入失敗", how: "登入後，沒有網路時打開 Botdle" });
});
await scene("channel-failed", phone({ answers: but({ "/rest/v1/messages": () => null }) }), async (b) => {
  await b.page.goto(home); await b.$("#app").waitFor(); await says(b, "#toast", "載入失敗");
  await snap(b, "login-37-channel-failed", { title: "頻道的訊息讀不到", how: "登入後，讀訊息時斷線" });
});
await scene("invite-code", out(), async (b) => {
  b.p.hub = { "/owner/bootstrap": () => [403, { message: "invite_required: enter an invite code to start using Botdle" }], "/owner/invites/redeem": () => [409, { message: "invite_invalid: no such code" }] };
  await b.page.goto(byLink); await b.$("#invite-form").waitFor();
  await snap(b, "login-38-invite-code", { title: "要輸入邀請碼", how: "第一次登入，需要邀請碼時" });
  await b.$("#invite-code").fill("AAAA"); await b.$("#invite-form button").click(); await says(b, "#invite-form [role=status]", "找不到");
  await snap(b, "login-39-invite-code-wrong", { title: "邀請碼不對", how: "第一次登入 › 打錯邀請碼 › 點「開始使用」" });
});
await scene("first-channel", phone({ guide: null }), async (b) => {
  const T = b.p.tables; T.messages.length = 0; T.agents = [{ ...T.agents[0], id: "a1", handle: "echo", display_name: "Echo", icon: null }];
  T.connectors = [{ ...T.connectors[0], capabilities: ["hosted"] }]; T.channel_members = T.channel_members.slice(0, 1);
  await b.page.goto(home); await b.$("#guide").waitFor();
  await snap(b, "login-40-first-channel", { title: "全新的人第一次進來", how: "第一次登入後看到的第一個畫面", tall: true });
});
{
  const it = x.asksOnce();
  await scene("passkey-tip", out({ answers: it.answers }), async (b) => {
    b.p.passkeys = []; b.p.rpc.must_confirm = false; await b.context.addInitScript(x.knowsPasskeys, [true]);
    await signIn(b); await x.byCode(b); await b.$("#passkey-tip").waitFor(); await b.$("#messages .msg").first().waitFor();
    await snap(b, "login-41-passkey-tip", { title: "登入後，建議加一支 passkey", how: "用信裡的驗證碼登入後，看頻道上方" });
  });
}
await scene("link-missing", phone(), async (b) => {
  await b.page.goto(`${home}#c=33333333-3333-4333-8333-333333333333`); await says(b, "#toast", "沒有這個頻道");
  await snap(b, "login-42-link-missing", { title: "打開的頻道連結不能用", how: "點別人傳的頻道連結，但你沒有加入那個頻道" });
});

part = "d";
// ---- the old address ----
const moved = async (b) => { // what is published there: scripts/publish-web.mjs, with the address of this run as the old one
  const dir = mkdtempSync(join(tmpdir(), "botdle-shots-")), sites = join(dir, "sites.json"), usual = site.root;
  writeFileSync(sites, JSON.stringify({ ...JSON.parse(readFileSync(join(ROOT, "scripts/sites.json"), "utf8")), moved: true, old: { url: home, branch: "gh-pages" } }));
  execFileSync(process.execPath, [join(ROOT, "scripts/publish-web.mjs"), "build", join(dir, "old"), "82", "old"], { env: { ...process.env, PUBLISH_SITES: sites } });
  site.root = join(dir, "old");
  return () => { site.root = usual; rmSync(dir, { recursive: true, force: true }); };
};
await scene("moved-app", out({ app: true }), async (b) => {
  const back = await moved(b);
  try { await b.page.goto(home); await b.$("#why:not([hidden])").waitFor(); await snap(b, "login-43-moved-app", { title: "舊網址：裝在主畫面的 app", how: "打開從舊網址裝到主畫面的 Botdle" }); } finally { back(); }
});
await scene("moved-keys", phone(), async (b) => {
  await withKeys(b); await b.page.goto("about:blank"); const back = await moved(b);
  try { await b.page.goto(home); await b.$("#old:not([hidden])").waitFor(); await snap(b, "login-44-moved-keys", { title: "舊網址：瀏覽器裡有 🔒 頻道的鑰匙", how: "用過 🔒 頻道的瀏覽器，打開舊網址" }); } finally { back(); }
});

// ---- the long texts, only their top ----
await scene("licences", out(), async (b) => {
  await b.page.goto(`${home}licenses/`); await b.$("main details").first().waitFor();
  await snap(b, "login-45-licences", { title: "第三方授權（最上面）", how: "「關於 Botdle」頁最下面 › 點「第三方授權」", tall: false });
});
await scene("policy", out(), async (b) => {
  const { sample } = await import(join(ROOT, "scripts/policies.mjs")), dir = mkdtempSync(join(tmpdir(), "botdle-shots-")), values = join(dir, "values.json"), usual = site.root;
  writeFileSync(values, sample(readFileSync(join(ROOT, "docs/policies/values.json"), "utf8")));
  execFileSync(process.execPath, [join(ROOT, "scripts/publish-web.mjs"), "build", join(dir, "site"), "81"], { env: { ...process.env, PUBLISH_POLICY_VALUES: values } });
  site.root = join(dir, "site");
  try { await b.page.goto(`${home}privacy/`); await b.$("article h1 >> visible=true").first().waitFor(); await snap(b, "login-46-policy", { title: "隱私權政策（最上面，還沒上線）", how: "政策上線後：登入頁最下面 › 點「隱私權政策」", tall: false }); }
  finally { site.root = usual; rmSync(dir, { recursive: true, force: true }); }
});

part = "join";
// ---- an invite to a workspace ----
const INVITE = `${home}#invite=sample`;
const asked = (more) => () => ({ status: "ok", role: "member", workspace: { id: "ws1", name: "讀書會" }, invited_by: "小安", channels: ["general", "trip"], ...more });
const look = (f) => ({ "/owner/workspace-invites/look": f, "/owner/workspace-invites/accept": () => ({ status: "ok", workspace_id: "ws1", role: "member" }) });
const LINKED = "點別人傳來的邀請連結";
await scene("join-signin", out({ answers: but({ "/auth/v1/otp": () => [422, { code: "otp_disabled", msg: "Signups not allowed for otp" }] }) }), async (b) => {
  await signIn(b, INVITE); await b.$("#login-invited").waitFor();
  await snap(b, "join-01-signin", { title: "有人邀請你，先登入", how: `還沒登入時${LINKED}` });
  await b.$("#email").fill("demo@example.com"); await b.$("#login-send").click(); await says(b, "#login-msg", "聯絡邀請你的人");
  await snap(b, "join-02-no-account", { title: "有人邀請你，但還沒有帳號", how: `${LINKED} › 輸入沒有帳號的 Email › 點「寄登入信給我」` });
});
await scene("join-busy", phone(), async (b) => {
  await b.page.route(/workspace-invites\/look$/, () => never);
  await b.page.goto(INVITE); await says(b, "#loading-text", "正在讀取邀請"); await snap(b, "join-03-busy", { title: "正在讀取邀請", how: `已經登入時${LINKED}` });
});
await scene("join-member", phone(), async (b) => {
  b.p.hub = look(asked()); await b.page.goto(INVITE); await b.$("#join form").waitFor();
  await snap(b, "join-04-member", { title: "要加入工作區嗎（成員）", how: `已經登入時${LINKED}` });
  await b.$("#join form .primary").click(); await says(b, "#toast", "你加入");
  await b.$("#messages .msg").first().waitFor(); await snap(b, "join-05-done", { title: "加入工作區了", how: `${LINKED} › 點「加入」` });
});
await scene("join-admin", phone(), async (b) => { b.p.hub = look(asked({ role: "admin", channels: [] })); await b.page.goto(INVITE); await b.$("#join form").waitFor(); await snap(b, "join-06-admin", { title: "要加入工作區嗎（管理員）", how: `已經登入時，${LINKED}，對方邀請你當管理員` }); });
await scene("join-already", phone(), async (b) => {
  b.p.hub = look(() => ({ status: "already_member", workspace_id: "ws1" })); await b.page.goto(INVITE); await says(b, "#toast", "已經在這個工作區"); await b.$("#messages .msg").first().waitFor();
  await snap(b, "join-07-already", { title: "已經在這個工作區", how: `已經是成員時${LINKED}` });
});
for (const [name, got, words, title, how] of [
  ["join-08-expired", [410, { message: "join_expired: over" }], "過期了", "邀請連結過期", "點過期的邀請連結"],
  ["join-09-invalid", [404, { message: "join_invalid: no such invite" }], "找不到這個邀請", "找不到邀請", "點沒有複製完整的邀請連結"],
  ["join-10-left", [403, { message: "join_left: left it" }], "你離開過", "離開過的工作區", "離開工作區後，再點舊的邀請連結"],
  ["join-11-down", [500, { message: "internal error" }], "伺服器現在有問題", "邀請讀不到，可以再試", `伺服器有問題時${LINKED}`],
]) await scene(name, phone(), async (b) => { b.p.hub = look(() => got); await b.page.goto(INVITE); await says(b, "#join", words); await snap(b, name, { title, how }); });

part = "oauth";
// ---- an assistant asks for permission ----
const consent = `${home}oauth/consent/?authorization_id=auth1`, AGENT = "在 AI 助理（agent）裡新增 Botdle 的網址，瀏覽器會打開這一頁";
await scene("oauth-signin", out(), async (b) => { await b.page.goto(consent); await b.$("#msg a").waitFor(); await snap(b, "oauth-01-signin", { title: "允許 agent 連線：先登入", how: `還沒登入時，${AGENT}`, tall: true }); });
await scene("oauth-ask", phone(), async (b) => { await b.page.goto(consent); await b.$("#details").waitFor(); await snap(b, "oauth-02-ask", { title: "允許 agent 連到你的 Botdle？", how: AGENT, tall: true }); });
for (const [name, button, words, title] of [["oauth-03-allowed", "#approve", "已允許", "已允許"], ["oauth-04-denied", "#deny", "已拒絕", "已拒絕"]])
  await scene(name, phone({ answers: but({ "/auth/v1/oauth/authorizations/auth1/consent": () => [200, { redirect_url: "https://agent.example/cb?did=it" }] }) }), async (b) => {
    await b.page.route("https://agent.example/**", (r) => r.fulfill({ status: 204 })); // the browser stays, as while the next page is on its way
    await b.page.goto(consent); await b.$("#details").waitFor(); await b.$(button).click({ noWaitAfter: true }); await says(b, "#msg", words);
    await snap(b, name, { title, how: `${AGENT} › 點「${button === "#deny" ? "拒絕" : "允許"}」`, tall: true });
  });
for (const [name, to, other, press, words, title, how] of [
  ["oauth-05-no-id", `${home}oauth/consent/`, {}, false, "沒有授權編號", "連線：網址不完整", "打開的連線網址少了後面一段"],
  ["oauth-06-invalid", consent, { "/auth/v1/oauth/authorizations/auth1": () => [404, { msg: "authorization not found" }] }, false, "無效或已過期", "連線：要求過期", "太久才打開 agent 給的連線網址"],
  ["oauth-07-session", consent, { "/auth/v1/oauth/authorizations/auth1": () => [401, { msg: "invalid JWT" }] }, false, "登入過期了", "連線：登入過期", "登入過期後，打開 agent 給的連線網址"],
  ["oauth-08-offline", consent, { "/auth/v1/oauth/authorizations/auth1/consent": () => null }, true, "連不到伺服器", "連線：按了允許但沒有網路", `${AGENT} › 沒有網路時點「允許」`],
  ["oauth-09-no-url", consent, { "/auth/v1/oauth/authorizations/auth1/consent": () => [200, {}] }, true, "沒有回傳網址", "連線：回不到 agent", `${AGENT} › 點「允許」，伺服器沒有給回去的網址`],
]) await scene(name, phone({ answers: but(other) }), async (b) => {
  await b.page.goto(to); if (press) { await b.$("#details").waitFor(); await b.$("#approve").click(); }
  await says(b, "#msg", words); await snap(b, name, { title, how, tall: true });
});

part = "about";
// ---- the page about Botdle ----
const about = async (b) => { await b.page.goto(`${home}about/`); await b.$(".ab-foot a").first().waitFor(); };
/** Pictures that are loaded when they come near: all of them now. */
const pictures = async (b) => { await b.page.evaluate(() => { for (const i of document.images) i.loading = "eager"; }); await b.page.waitForFunction(() => [...document.images].every((i) => !i.checkVisibility() || i.complete)); };
await scene("about-page", out(), async (b) => {
  await about(b); await pictures(b); await snap(b, "about-01-page", { title: "關於 Botdle", how: "登入頁 › 點「看看 Botdle 能做什麼」", tall: true });
});
await scene("about-faq", out(), async (b) => {
  await about(b); for (const s of await b.$("details:not(.ab-help) > summary").all()) await s.click();
  await pictures(b); await b.page.evaluate(() => document.querySelector("details:not(.ab-help)").closest("section").scrollIntoView());
  await b.page.setViewportSize({ width: 390, height: 1300 }); await b.page.evaluate(() => document.querySelector("details:not(.ab-help)").closest("section").scrollIntoView()); await b.page.evaluate(() => scrollBy(0, 24));
  await snap(b, "about-02-faq", { title: "關於 Botdle：常見問題打開", how: "「關於 Botdle」頁 › 常見問題，每一題都點開", tall: false });
});
await scene("about-connect", out(), async (b) => {
  await about(b); await b.$(".ab-help > summary").click(); await pictures(b);
  const high = await b.$(".ab-help").evaluate((n) => Math.ceil(n.getBoundingClientRect().height));
  await b.page.setViewportSize({ width: 390, height: Math.min(4000, high + 90) }); await b.page.evaluate(() => scrollTo(0, document.querySelector(".ab-help").getBoundingClientRect().top + scrollY - 70));
  await snap(b, "about-03-connect", { title: "關於 Botdle：接 bot 的說明打開", how: "「關於 Botdle」頁 › 點「接 bot 的說明」", tall: false });
});
await scene("about-desk", desk({ signedIn: false }), async (b) => { await about(b); await pictures(b); await snap(b, "about-04-page-desk", { title: "關於 Botdle（電腦）", how: "用電腦打開登入頁 › 點「看看 Botdle 能做什麼」", tall: true }); });
await scene("start-desk", desk({ signedIn: false }), async (b) => { await signIn(b); await snap(b, "login-47-start-desk", { title: "登入（電腦）", how: "用電腦打開 Botdle，還沒登入" }); });
await done();
