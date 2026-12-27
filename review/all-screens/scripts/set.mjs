// The settings window, the account menu, installing, and signing out.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { x, scene, snap, phone, desk, done, ROOT } from "./base.mjs";

const { U, answer, until } = x, DAY = 86400, WS = "ws1", CH = "c-general", iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const G = "點左上選單 › 齒輪「設定」";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const DOWN = () => [500, { message: "down" }];
const side = async ({ $ }) => { if (await $("body.side-drawer:not(.menu-open)").count()) await $("#menu").click(); };
const settings = async (b) => { await side(b); await b.$("#set-open").click(); await b.$("#settings-sheet").waitFor(); };
/** From the channel to one page of the settings. */
const at = async (b, kind) => { await x.enter(b); await settings(b); if (kind) await into(b, kind); };
const into = async ({ $ }, kind) => { await $(`#${kind}-open`).click(); await $(`#set-${kind}`).waitFor(); };
const asked = async ({ $ }) => { await $("#ask").waitFor(); };
const toast = async ({ $ }, words) => { await $("#toast", { hasText: words }).waitFor(); };
const quiet = ({ $ }) => $("#toast").waitFor({ state: "hidden" });
/** Some requests answered otherwise: { "/auth/v1/passkeys": (p, req) => [status, body] }. */
const but = (paths) => (p, req) => paths[new URL(req.url()).pathname]?.(p, req) ?? answer(p, req);

// ---- the window, and the account menu ----
const full = (p) => { p.tables.channels.push({ ...p.tables.channels[0], id: "c-old", name: "old-trip", archived_at: iso(5 * DAY), archived_by: U, is_default: false }); p.rpc.push_state = x.PUSH; p.hub["/owner/plan"] = () => plan({}); };
await scene("menu", phone(), async (b) => {
  await x.enter(b); await side(b); await b.$("#me").click(); await b.$("#account-menu").waitFor();
  await snap(b, "set-01-account-menu", { title: "帳號選單", how: "點左上選單 › 左下角自己的名字", of: "#account-menu" });
});
await scene("menu without a name", phone(), async (b) => {
  b.p.tables.workspace_members[0].display_name = null;
  await x.enter(b); await side(b); await b.$("#me").click(); await b.$("#account-menu").waitFor();
  await snap(b, "set-02-account-menu-no-name", { title: "帳號選單，還沒設定名字", how: "還沒取名字時，點左上選單 › 左下角「設定你的名字」", of: "#account-menu, #me" });
});
await scene("list", phone(), async (b) => {
  full(b.p); await at(b); await b.$("#push-open").waitFor(); await b.$("#archived-open").waitFor();
  await snap(b, "set-03-list", { title: "設定的清單", how: G });
});
await scene("wide window", desk(), async (b) => {
  full(b.p); await at(b); await b.$("#devices-others").waitFor(); await b.$("#push-open").waitFor();
  await snap(b, "set-04-window-desk", { title: "設定視窗（電腦）", how: "點左下角齒輪「設定」，清單在左邊，內容在右邊" });
});

// ---- the account ----
const passkeys = async (b, list) => { await b.context.addInitScript(x.knowsPasskeys, [true]); b.p.passkeys = list; };
const account = async (b) => { await at(b, "me"); await b.$("#devices .to-account").waitFor(); };
await scene("account", phone(), async (b) => {
  await passkeys(b, x.PASSKEYS.slice(0, 1)); b.p.rpc.my_sign_ins = x.MANY();
  await account(b); await b.$("#passkeys li").waitFor();
  await snap(b, "set-05-account", { title: "帳號", how: `${G} › 帳號` });
  await b.$("#devices-old summary").click(); await b.$("#assistants-all summary").click();
  await snap(b, "set-06-account-unfolded", { title: "帳號，舊裝置和 AI 助理都展開", how: `${G} › 帳號 › 點「超過 14 天沒用的裝置」和「用你帳號登入的 AI 助理」` });
});
await scene("name", phone(), async (b) => {
  b.p.hub["/owner/me/name"] = ({ name }) => name === "小安" ? [409, { message: "name_taken: this name is taken" }] : { display_name: name || null };
  await account(b); await b.$("#me-save").click(); await b.$("#me-msg:not(:empty)").waitFor();
  await snap(b, "set-07-name-failed", { title: "名字沒有存成", how: `${G} › 帳號 › 改名字 › 儲存，那個名字已經有人用` });
  await b.$("#me-input").fill("安安"); await b.$("#me-save").click(); await toast(b, "安安");
  await snap(b, "set-08-name-saved", { title: "名字改好了的提示", how: `${G} › 帳號 › 改名字 › 儲存`, of: "#toast" });
  await quiet(b); await b.$("#me-input").fill(""); await b.$("#me-save").click(); await toast(b, "拿掉");
});
await scene("one device", phone(), async (b) => {
  const s = b.p.rpc.my_sign_ins; s.devices.length = 1; s.assistants = [{ session_id: "s5", name: null, signed_in_at: iso(400000), last_used_at: iso(3600), connector_id: null }];
  b.p.rpc.sign_out_device = { signed_out: 1 };
  await account(b); await b.$("#assistants-all summary").click();
  await snap(b, "set-09-one-device", { title: "帳號，只有這台裝置登入", how: `${G} › 帳號，沒有其他裝置，有一個還沒接 bot 的 AI 助理` });
  await b.$("#assistants li button").click(); await asked(b);
  await snap(b, "set-16-assistant-unused-ask", { title: "撤銷還沒用過的 AI 助理，先問", how: `${G} › 帳號 › AI 助理 › 撤銷` });
  await b.$("#ask-yes").click(); await toast(b, "撤銷了");
});
await scene("devices failed", phone(), async (b) => {
  b.p.rpc.my_sign_ins = DOWN; await account(b);
  await snap(b, "set-10-devices-failed", { title: "讀不到登入中的裝置", how: `${G} › 帳號，伺服器沒有回應` });
});
await scene("sign out a device", phone(), async (b) => {
  await passkeys(b, x.PASSKEYS.slice(0, 1));
  let there = 1; b.p.rpc.sign_out_device = () => [200, { signed_out: there }];
  const press = () => b.$("#devices li", { hasText: "iPhone" }).locator("button").click();
  await account(b); await b.$("#passkeys li").waitFor(); await press(); await asked(b);
  await b.$("#ask-yes").click(); await toast(b, "登出了");
  await snap(b, "set-12-device-done", { title: "那台裝置登出了", how: "在上一個問題按「登出」", of: "#toast" });
  await quiet(b); there = 0; await press(); await asked(b); await b.$("#ask-yes").click(); await toast(b, "已經不在");
  b.p.rpc.sign_out_device = DOWN; await quiet(b); await press(); await asked(b); await b.$("#ask-yes").click(); await toast(b, "登出失敗");
});
await scene("lost device", phone(), async (b) => {
  await passkeys(b, x.PASSKEYS.slice(0, 1)); b.p.rpc.e2e_enabled = true; b.p.tables.e2e_identities = [{ id: "i1", enc: "x", sig: "y", user_id: U, created_at: iso(90000) }];
  await account(b); await b.$("#me-e2e").waitFor(); await b.$("#passkeys li").waitFor(); await b.$("#devices li", { hasText: "iPhone" }).locator("button").click(); await asked(b);
  await snap(b, "set-11-device-ask-keys", { title: "登出一台裝置，先問（有 🔒 鑰匙的人）", how: `用過 🔒 頻道的人：${G} › 帳號 › 其他裝置旁的「登出」` });
});
await scene("sign out others", phone(), async (b) => {
  await passkeys(b, x.PASSKEYS.slice(0, 1)); b.p.rpc.sign_out_other_devices = { signed_out: 2 };
  await account(b); await b.$("#passkeys li").waitFor(); await b.$("#devices-others").click(); await asked(b);
  await snap(b, "set-13-others-ask", { title: "登出其他所有裝置，先問", how: `${G} › 帳號 › 登出其他所有裝置` });
  await b.$("#ask-yes").click(); await toast(b, "登出了 2");
  await snap(b, "set-14-others-done", { title: "其他裝置都登出了", how: "在上一個問題按「登出其他所有裝置」", of: "#toast" });
});
await scene("assistant", phone(), async (b) => {
  Object.assign(b.p.rpc.my_sign_ins.assistants[0], { connector_id: "k1", handle: "scout" });
  await account(b); await b.$("#assistants-all summary").click(); await b.$("#assistants li button").click(); await asked(b);
  await snap(b, "set-15-assistant-ask", { title: "撤銷 AI 助理，先問", how: `${G} › 帳號 › 用你帳號登入的 AI 助理 › 撤銷` });
});

// ---- passkeys ----
await scene("passkeys none", phone(), async (b) => {
  await passkeys(b, []); await account(b); await b.$("#passkeys-add").waitFor();
  await snap(b, "set-17-passkeys-none", { title: "Passkey，一支都沒有", how: `${G} › 帳號 › 往下到「Passkey」` });
});
const PASSKEY = { ...x.PASSKEYS[1], friendly_name: "舊筆電" };
await scene("passkeys list", phone({ answers: but({
  "/auth/v1/passkeys/k1": (p, req) => p.gone ? [404, { code: "webauthn_credential_not_found", message: "gone" }] : p.down ? DOWN() : (req.method() === "DELETE" && p.passkeys.shift(), [200, {}]),
}) }), async (b) => {
  await passkeys(b, [x.PASSKEYS[0], PASSKEY, x.PASSKEYS[2]]); const { $, p } = b, first = $("#passkeys li").first();
  await account(b); await $("#passkeys li").nth(2).waitFor();
  await snap(b, "set-18-passkeys-list", { title: "Passkey 的清單", how: `${G} › 帳號 › 往下到「Passkey」` });
  await first.locator(".rename").click(); await $("#passkeys form").waitFor();
  await snap(b, "set-19-passkey-rename", { title: "改 passkey 的名稱", how: "在 passkey 旁邊按「改名」" });
  p.down = true; await $("#passkeys form input").fill("公司電腦"); await $("#passkeys form .primary").click(); await toast(b, "沒有改成");
  await snap(b, "set-20-passkey-rename-failed", { title: "passkey 沒有改成", how: "改名後按「儲存」，伺服器沒有回應", of: "#toast" });
  p.down = false; await $("#passkeys form button").first().click(); await first.locator(".danger").click(); await asked(b);
  p.down = true; await $("#ask-yes").click(); await toast(b, "沒有刪掉");
  p.down = false; p.gone = true; await first.locator(".danger").click(); await asked(b); await $("#ask-yes").click(); await toast(b, "已經不在");
  p.gone = false; await first.locator(".danger").click(); await asked(b); await $("#ask-yes").click(); await toast(b, "刪掉了");
  await snap(b, "set-22-passkey-deleted", { title: "passkey 刪掉了", how: "刪除時按「刪除」", of: "#toast" });
});
await scene("passkey that opens", phone(), async (b) => {
  await passkeys(b, [PASSKEY]); x.lockable(b.p);
  await x.enter(b); await x.openSettings(b); await b.$("#me-e2e button").first().click(); await x.makeKeys(b); await until(() => b.p.tables.e2e_identities.length);
  b.p.tables.e2e_passkey_backups = [{ id: "b1", identity_id: b.p.tables.e2e_identities[0].id, passkey_id: "k2", backup: {}, created_at: iso() }];
  await account(b); await b.$("#passkeys .opens").waitFor(); await b.$("#passkeys .danger").click(); await asked(b);
  await snap(b, "set-21-passkey-delete-opens", { title: "刪除 passkey，先問（也能打開 🔒 頻道的那支）", how: `${G} › 帳號 › Passkey › 有「也能打開 🔒 頻道」的那支按「刪除」` });
});
await scene("passkeys failed", phone({ answers: but({ "/auth/v1/passkeys": DOWN }) }), async (b) => {
  await passkeys(b, []); await account(b); await b.$("#passkeys .error").first().waitFor();
  await snap(b, "set-23-passkeys-failed", { title: "讀不到 passkey", how: `${G} › 帳號，伺服器沒有回應` });
});
const OPTIONS = { challenge_id: "ch2", options: { challenge: "Y2hhbGxlbmdl", rp: { id: "127.0.0.1", name: "Botdle" }, user: { id: "dTE", name: "me", displayName: "me" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }], excludeCredentials: [] } };
// The browser's own window: what it answers (an error by its name), or nothing yet.
const says = (b, name) => b.page.evaluate((name) => { (window.kept = navigator.credentials).create = () => name ? Promise.reject(new DOMException("no", name)) : new Promise(() => {}); }, name);
await scene("passkey add", phone({ answers: but({ "/auth/v1/passkeys/registration/options": (p) => p.refuse ?? [200, OPTIONS] }) }), async (b) => {
  await passkeys(b, []); b.p.rpc.must_confirm = () => [200, false]; const { $, p } = b;
  await account(b); await $("#passkeys-add").waitFor();
  const refused = async (words) => { await $("#passkeys-add").click(); await $("#passkeys-msg", { hasText: words }).waitFor(); };
  await says(b, "NotAllowedError"); await refused("沒有加成");
  await snap(b, "set-25-passkey-stopped", { title: "passkey 沒有加成", how: "按「新增 passkey」，再取消手機跳出的視窗" });
  await says(b, "InvalidStateError"); await refused("已經加過");
  await snap(b, "set-26-passkey-already", { title: "這台裝置已經加過 passkey", how: "在加過的裝置再按「新增 passkey」" });
  p.refuse = [422, { code: 422, error_code: "too_many_passkeys", msg: "too many" }]; await refused("上限");
  await snap(b, "set-27-passkey-many", { title: "passkey 的數量到上限", how: "加了很多支後再按「新增 passkey」" });
  p.refuse = [422, { code: 422, error_code: "passkey_disabled", msg: "off" }]; await refused("現在不能用");
  p.refuse = undefined; await says(b, null); await $("#passkeys-add").click(); await $("#passkeys-add", { hasText: "正在新增" }).waitFor();
  await snap(b, "set-24-passkey-adding", { title: "正在新增 passkey", how: "按「新增 passkey」，等手機的視窗" });
});
await scene("passkey lock", phone({ answers: but({ "/auth/v1/passkeys/registration/options": () => [200, { ...OPTIONS, options: { ...OPTIONS.options, authenticatorSelection: { userVerification: "required", residentKey: "required", requireResidentKey: true } } }] }) }), async (b) => {
  await passkeys(b, []); b.p.rpc.must_confirm = () => [200, false];
  await account(b); await says(b, "ConstraintError"); await b.$("#passkeys-add").click(); await b.$("#passkeys-msg:not(:empty)").waitFor();
  await snap(b, "set-28-passkey-lock", { title: "這台裝置沒有螢幕鎖，不能存 passkey", how: "在沒設螢幕鎖的裝置按「新增 passkey」" });
});
await scene("passkey confirm", phone({ answers: but({ "/auth/v1/verify": (p) => p.stranger ? [200, { ...x.session, user: { ...x.user, id: "22222222-1111-4111-8111-111111111111" } }] : p.down ? DOWN() : [403, { code: 403, error_code: "otp_expired", msg: "Token has expired or is invalid" }] }) }), async (b) => {
  await passkeys(b, []); b.p.rpc.must_confirm = () => [200, true]; const { $, p } = b;
  await account(b); await $("#passkeys-add").click(); await $("#confirm-sheet").waitFor();
  await snap(b, "set-29-confirm", { title: "加 passkey 前，先確認是你", how: `${G} › 帳號 › 新增 passkey` });
  await $("#confirm-go").click(); await $("#confirm-digits").waitFor();
  await snap(b, "set-30-confirm-code", { title: "輸入信裡的驗證碼", how: "按「寄驗證碼」" });
  const type = async (code, words) => { await $("#confirm-digits").fill(code); await $("#confirm-go").click(); await $("#confirm-msg", { hasText: words }).waitFor(); };
  await type("123456", /./);
  await snap(b, "set-31-confirm-wrong", { title: "驗證碼不對或過期", how: "輸入錯的驗證碼，按「繼續」" });
  p.stranger = true; await type("123456", "另一個帳號");
  await snap(b, "set-32-confirm-other", { title: "貼了另一個帳號的登入連結", how: "把寄給別的信箱的登入連結貼進來，按「繼續」" });
  p.stranger = false; p.down = true; await type("123456", "沒有確認成功");
  await snap(b, "set-33-confirm-failed", { title: "沒有確認成功", how: "按「繼續」時伺服器沒有回應" });
});
const tip = x.asksOnce();
await scene("passkey tip", phone({ signedIn: false, answers: (p, req) => new URL(req.url()).pathname === "/auth/v1/passkeys/registration/options" ? [200, OPTIONS] : tip.answers(p, req) }), async (b) => {
  await passkeys(b, []); b.p.rpc.must_confirm = false; const { $, page } = b;
  await page.goto(x.home); await $("#login").waitFor(); await x.byCode(b); await $("#passkey-tip").waitFor();
  await snap(b, "set-34-passkey-tip", { title: "登入後，問要不要加 passkey", how: "用信登入，還沒有 passkey，頻道上方會出現", of: "#passkey-tip" });
  await says(b, "NotAllowedError"); await $("#passkey-tip-go").click(); await $("#passkey-tip-msg:not(:empty)").waitFor();
});

// ---- general and appearance, installing ----
await scene("look", phone({ userAgent: IPHONE }), async (b) => {
  await at(b, "look"); await b.$("#set-look .install").waitFor();
  await snap(b, "set-35-look", { title: "一般與外觀", how: `${G} › 一般與外觀` });
  await b.$("#set-look .install").click(); await b.$("#install-sheet").waitFor();
  await snap(b, "set-36-install-iphone", { title: "在 iPhone 把 Botdle 放到主畫面", how: `用 iPhone：${G} › 一般與外觀 › 安裝` });
});

await scene("android install", phone({ userAgent: ANDROID }), async (b) => {
  await at(b, "look"); await b.page.evaluate(() => window.dispatchEvent(new Event("beforeinstallprompt"))); await b.$("#set-look .install").waitFor();
  await snap(b, "set-37-look-android", { title: "一般與外觀，Android 可以安裝", how: `用 Android 的 Chrome：${G} › 一般與外觀，按「安裝」會跳出手機自己的視窗` });
});

// ---- notifications ----
/** The browser's answers about notifications, which it gives in its own window: now, and when it is asked ("wait": it is still open). */
const browserSays = (b, now, then = now) => b.context.addInitScript(([now, then]) => {
  Object.defineProperty(Notification, "permission", { configurable: true, get: () => now });
  Notification.requestPermission = () => then === "wait" ? new Promise(() => {}) : (now = then, Promise.resolve(then));
}, [now, then]);
const push = async (b, now, then, state = {}) => { b.p.rpc.push_state = { ...x.PUSH, ...state }; if (now) { await browserSays(b, now, then); await x.subscribes(b.context); } await at(b); await into(b, "push"); };
const N = `${G} › 通知`;
await scene("push off", phone({ userAgent: ANDROID }), async (b) => {
  await push(b, "default", "wait"); await b.$("#push-on").waitFor();
  await snap(b, "set-38-push-off", { title: "通知，還沒開啟（Android）", how: N });
  await b.$("#set-push details summary").click();
  await snap(b, "set-39-push-off-others", { title: "通知，展開「其他裝置」", how: `${N} › 其他裝置` });
  await b.$("#push-on").click(); await b.$("#push-state", { hasText: "正在問你" }).waitFor();
  await snap(b, "set-40-push-asking", { title: "通知，瀏覽器正在問", how: `${N} › 打開「在這台裝置通知我」` });
});
await scene("push not yet", phone({ userAgent: ANDROID }), async (b) => {
  await push(b, "default", "default"); await b.$("#push-on").click(); await b.$("#push-state", { hasText: "還沒開啟" }).waitFor();
  await snap(b, "set-41-push-notyet", { title: "通知，沒有按允許", how: "打開通知，關掉瀏覽器的問題而沒按「允許」" });
});
await scene("push failed", phone({ userAgent: ANDROID }), async (b) => {
  const no = (word) => () => [400, { message: `${word}: no` }]; b.p.hub["/owner/push/subscribe"] = DOWN;
  await push(b, "default", "granted"); const { $ } = b;
  await $("#push-on").click(); await $("#push-state", { hasText: "沒有開成功" }).waitFor();
  await snap(b, "set-42-push-failed", { title: "通知沒有開成功", how: "打開通知時沒有網路或伺服器沒有回應" });
  for (const [n, name, word, title] of [["set-43", "host", "push_host", "Botdle 還不能通知這個瀏覽器"], ["set-44", "off", "push_off", "現在不能開啟通知"], ["set-45", "session", "push_session", "登入失效，不能開啟通知"], ["set-46", "site", "push_site", "在這個網址不能開啟通知"]]) {
    b.p.hub["/owner/push/subscribe"] = no(word); const was = await $("#push-state").innerText();
    await $("#push-on").click(); await until(async () => await $("#push-state.status-box").count() && await $("#push-state").innerText() !== was);
    await snap(b, `${n}-push-${name}`, { title, how: "打開「在這台裝置通知我」" });
  }
});
await scene("push on", phone({ userAgent: ANDROID }), async (b) => {
  await push(b, "default", "granted"); const { $, p } = b, test = async (words) => { await $("#push-test").click(); await $("#set-push .set-row small", { hasText: words }).waitFor(); };
  await $("#push-on").click(); await $("#push-test").waitFor(); await $("#push-state p").waitFor({ state: "detached" });
  await snap(b, "set-47-push-on", { title: "通知，已開啟", how: `${N} › 打開「在這台裝置通知我」，按「允許」` });
  await test("送出了");
  await snap(b, "set-48-push-test-done", { title: "測試通知送出了", how: `${N} › 送出測試` });
  p.hub["/owner/push/test"] = () => [429, { message: "push_rate: too many" }]; await test("太多次");
  p.hub["/owner/push/test"] = () => [502, { message: "push_refused: no" }]; await test("推播服務");
  p.hub["/owner/push/test"] = DOWN; await test("沒有送出");
  await snap(b, "set-49-push-test-failed", { title: "測試通知沒有送出", how: "按「送出測試」時沒有網路" });
  p.hub["/owner/push/settings"] = DOWN; await $("#push-hide").click(); await toast(b, /./);
  await quiet(b); p.hub["/owner/push/test"] = () => [410, { message: "push_gone: gone" }]; await $("#push-test").click(); await $("#push-state", { hasText: "失效" }).waitFor();
  await snap(b, "set-50-push-gone", { title: "這台裝置的通知失效了", how: "很久沒用後按「送出測試」" });
});
await scene("push blocked", phone({ userAgent: ANDROID }), async (b) => {
  await push(b, "denied");
  await snap(b, "set-51-push-blocked", { title: "瀏覽器封鎖了通知", how: `以前按過「封鎖」：${N}` });
});
await scene("push off in the app", phone({ userAgent: ANDROID, app: true }), async (b) => {
  await push(b, "denied");
  await snap(b, "set-52-push-blocked-app", { title: "手機的系統關掉了 Botdle 的通知", how: `從主畫面的 Botdle 打開，系統設定裡關了通知：${N}` });
});
await scene("push iphone", phone({ userAgent: IPHONE }), async (b) => {
  await push(b);
  await snap(b, "set-53-push-iphone", { title: "通知，iPhone 還沒放到主畫面", how: `用 iPhone 的 Safari：${N}` });
});
const cannot = (context) => context.addInitScript(() => { delete window.PushManager; });
await scene("push old iphone", phone({ userAgent: IPHONE, app: true }), async (b) => {
  await cannot(b.context); await push(b);
  await snap(b, "set-54-push-old-iphone", { title: "通知，iPhone 的系統太舊", how: `用 iOS 16.4 以前的 iPhone，從主畫面打開：${N}` });
});
await scene("push none", phone({ userAgent: ANDROID }), async (b) => {
  await cannot(b.context); await push(b);
  await snap(b, "set-55-push-none", { title: "這個瀏覽器不支援通知", how: `用舊的瀏覽器或無痕視窗：${N}` });
});
await scene("push offer", phone({ userAgent: ANDROID }), async (b) => {
  b.p.rpc.push_state = x.PUSH; await browserSays(b, "default"); await x.enter(b); await b.page.waitForFunction(() => !document.getElementById("push-open").hidden);
  x.arrive(b.p, { ...b.p.tables.messages[0], id: "m9", body: "@小安 訂好了，你看一下", mentioned_people: [{ id: U, at: 0, len: 3 }], created_at: iso() });
  await b.$("#push-note p").waitFor();
  await snap(b, "set-56-push-offer", { title: "第一次有人回覆你，問要不要通知", how: "停在頻道裡，有人提到你或回覆你", of: "#push-note" });
});
await scene("push mute", phone({ userAgent: ANDROID }), async (b) => {
  b.p.rpc.push_state = x.PUSH; await browserSays(b, "default"); await x.enter(b); await b.page.waitForFunction(() => !document.getElementById("push-open").hidden);
  await b.$("#channel-gear").click(); await b.$("#channel-mute").waitFor(); await b.$("#channel-mute").scrollIntoViewIfNeeded();
  await snap(b, "set-57-push-mute", { title: "一個頻道的通知開關", how: "點頻道右上的齒輪 › 往下到「通知」" });
});

// ---- the workspace ----
const spaces = (p, ...more) => { p.tables.workspaces = [{ id: WS, name: "我的工作區", owner_id: U }, { id: "ws2", name: "讀書會", owner_id: "u2" }, ...more]; };
await scene("workspace", phone(), async (b) => {
  spaces(b.p); const { $, p } = b; p.hub["/owner/workspaces/rename"] = ({ name }) => ({ name });
  await at(b, "ws"); await $("#ws-rename").waitFor();
  await snap(b, "set-58-workspace", { title: "工作區", how: `${G} › 工作區` });
  await $("#ws-rename").fill("小安的家"); await $("#ws-body form button").click(); await toast(b, "小安的家");
  await snap(b, "set-59-workspace-renamed", { title: "工作區改名了", how: `${G} › 工作區 › 改名稱 › 儲存`, of: "#toast" });
  await quiet(b); p.hub["/owner/workspaces/rename"] = DOWN; await $("#ws-rename").fill("另一個名字"); await $("#ws-body form button").click(); await toast(b, /./);
});
await scene("switch with files", phone(), async (b) => {
  spaces(b.p); await x.enter(b); await b.$("#attach-input, #file, input[type=file]").first().setInputFiles(x.pick("notes.txt")); await b.$("#attach-list .x").first().waitFor();
  await settings(b); await into(b, "ws"); await b.$("#ws-mine .small-btn").click(); await asked(b);
  await snap(b, "set-60-workspace-files", { title: "換工作區，還有檔案沒送出，先問", how: "選了檔案還沒送出，再到設定 › 工作區 › 切換" });
});
const theirs = (p, role = "member") => { spaces(p); p.tables.workspaces[0].owner_id = "u2"; Object.assign(p.tables.workspace_members[0], { role }); p.tables.workspace_members.push({ user_id: "u2", workspace_id: WS, role: "owner", display_name: "阿德" }); p.hub["/owner/bootstrap"] = () => ({ workspace: { id: WS, name: "我的工作區", owner_id: "u2" } }); };
await scene("no own workspace", phone(), async (b) => {
  theirs(b.p); let why = [500, { message: "down" }]; b.p.hub["/owner/workspaces/own"] = () => why; const own = () => b.$("#ws-mine .link-btn").click();
  await at(b, "ws"); await b.$("#ws-mine .link-btn").waitFor();
  await snap(b, "set-61-workspace-none-own", { title: "工作區，只加入了別人的", how: `被邀請來的人：${G} › 工作區` });
  await own(); await toast(b, "沒有建立成功");
  why = [403, { message: "invite_required: an invite code" }]; await quiet(b); await own(); await b.$("#invite-form").waitFor();
  await snap(b, "set-62-workspace-own-invite", { title: "建立自己的工作區要邀請碼", how: `${G} › 工作區 › 建立自己的工作區` });
});
await scene("workspace failed", phone({ answers: but({ "/rest/v1/workspaces": (p) => p.down && DOWN() }) }), async (b) => {
  await x.enter(b); b.p.down = true; await settings(b); await into(b, "ws"); await b.$("#ws-body .error").waitFor();
  await snap(b, "set-63-workspace-failed", { title: "讀不到工作區（成員頁也一樣）", how: `${G} › 工作區，伺服器沒有回應` });
});

// ---- the members ----
const LINKS = [["i1", "member", "open"], ["i2", "admin", "used_up"], ["i3", "member", "expired"], ["i4", "member", "revoked"]].map(([id, role, status], i) => ({ id, role, status, max_uses: 1, uses: i === 1 ? 1 : 0, created_by: U, expires_at: iso(i === 2 ? 60000 : -600000), channels: role === "admin" ? [] : [{ id: CH, name: "general" }] }));
const members = (p) => {
  spaces(p); p.tables.workspace_members.push({ user_id: "u2", workspace_id: WS, role: "admin", display_name: "阿德" }, { user_id: "u3", workspace_id: WS, role: "member", display_name: "小美" });
  p.tables.channels.push({ ...p.tables.channels[0], id: "c-trip", name: "trip" }); p.tables.channel_members.push({ id: "g-u3", kind: "human", user_id: "u3", agent_id: null, channel_id: CH, workspace_id: WS, permission: "post" });
  Object.assign(p.hub, { "/owner/workspace-invites/list": () => ({ invites: LINKS }), "/owner/workspace-invites/create": () => ({ id: "i1", token: "x".repeat(43) }) });
};
const M = `${G} › 成員`;
await scene("members", phone(), async (b) => {
  const { $, p } = b; members(p); await at(b, "people"); await $("#link-form").waitFor();
  await snap(b, "set-64-members", { title: "成員和邀請連結", how: M });
  await $("#link-form .picks input:checked").uncheck(); await $("#link-form .primary").click(); await $("#link-form .error:not(:empty)").waitFor();
  await snap(b, "set-65-link-no-channel", { title: "建立邀請連結，沒有選頻道", how: `${M} › 建立邀請連結，一個頻道都沒勾` });
  await $("#link-role").selectOption("admin");
  p.hub["/owner/workspace-invites/create"] = () => [409, { message: "too many open invite links" }]; await $("#link-form .primary").click(); await $("#link-form .error", { hasText: "太多" }).waitFor();
  await snap(b, "set-66-link-admin-failed", { title: "邀請管理員的連結，沒有建立成功", how: `${M} › 加入後是「管理員」 › 建立邀請連結，連結已經太多` });
});
await scene("link made", phone(), async (b) => {
  members(b.p); await at(b, "people"); await b.$("#link-form .primary").click(); await b.$("#link-url").waitFor();
  await snap(b, "set-67-link-made", { title: "邀請連結建立好了", how: `${M} › 建立邀請連結` });
  await b.$("#ws-links .member .small-btn").click(); await toast(b, "收回");
});
await scene("one member", phone(), async (b) => {
  const { $ } = b; members(b.p); await at(b, "people"); const one = $('#ws-people details[data-user="u3"]'), two = $('#ws-people details[data-user="u2"]');
  await one.locator("summary").click();
  await snap(b, "set-68-member", { title: "一個成員，展開", how: `${M} › 點一個人的名字` });
  await one.getByRole("button", { name: "設為管理員" }).click(); await asked(b);
  await snap(b, "set-70-member-admin-ask", { title: "設為管理員，先問", how: `${M} › 點一個人 › 設為管理員` });
  await $("#ask-yes").click(); await toast(b, "現在是");
  await quiet(b); await one.locator(".picks input").nth(1).click(); await toast(b, "看得到的頻道");
  await quiet(b); await one.getByRole("button", { name: "移出工作區" }).click(); await asked(b);
  await snap(b, "set-71-member-remove-ask", { title: "移出工作區，先問", how: `${M} › 點一個人 › 移出工作區` });
  await $("#ask-yes").click(); await toast(b, "已經移出");
  await quiet(b); await one.locator("summary").click(); await two.locator("summary").click();
  await snap(b, "set-69-member-admin", { title: "一個管理員，展開", how: `${M} › 點一位管理員` });
  b.p.hub["/owner/members/u2/role"] = () => [403, { message: "workspace owner required" }]; await two.getByRole("button", { name: "改成一般成員" }).click(); await toast(b, /./);
  await snap(b, "set-72-member-failed", { title: "成員的設定沒有存成", how: "改角色時已經沒有權限", of: "#toast" });
});
await scene("plain member", phone(), async (b) => {
  theirs(b.p); await at(b);
  await into(b, "people"); await b.$("#ws-people summary").click();
  await snap(b, "set-73-members-as-member", { title: "成員（一般成員看到的）", how: `一般成員：${M} › 點自己的名字` });
  await b.$("#ws-people .danger").click(); await asked(b);
  await snap(b, "set-74-leave-ask", { title: "離開工作區，先問", how: `一般成員：${M} › 點自己的名字 › 離開這個工作區` });
  await b.$("#ask-yes").click(); await toast(b, "你已經不在");
  await snap(b, "set-75-left", { title: "離開了工作區", how: "在上一個問題按「離開這個工作區」", of: "#toast" });
});

// ---- the archived channels ----
await scene("archived", phone(), async (b) => {
  const { $, p } = b; full(p); p.tables.channels.push({ ...p.tables.channels[0], id: "c-old2", name: "party", archived_at: iso(40 * DAY), archived_by: null, is_default: false });
  p.rpc.set_channel_archived = p.rpc.archive_channel = {};
  await at(b, "archived"); await $("#archived-list details summary").first().click();
  await snap(b, "set-76-archived", { title: "封存頻道", how: `${G} › 封存頻道 › 點「⋯」` });
  await $("#set-back").click(); await settingsStay(b);
});
async function settingsStay({ $, p, page }) { // the last one is restored while the list is open: it says that there are none
  await $("#archived-open").click(); p.tables.channels = p.tables.channels.filter((c) => !c.archived_at);
  await page.evaluate(() => window.dispatchEvent(new Event("focus"))); await $("#archived-none").waitFor();
  await snap({ $, p, page }, "set-77-archived-none", { title: "沒有封存的頻道", how: `${G} › 封存頻道，還原最後一個之後` });
}

// ---- the plan ----
function plan(more, choice = {}, plans = {}) { return { ...x.PLAN, plan: "free", source: "default", bot_messages: { used: 12 }, plans: [{ ...x.PLAN.plans[0], ...plans.free }, { ...x.PLAN.plans[1], intro_price_month: 3, intro_until: null, price_year: 50, ...plans.pro }], ...more, choice: { plan: "free", units: 3, from: null, made: false, bots: [], ...choice } }; }
const has = (n, kept = true) => ["scout", "coder", "writer", "ada"].slice(0, n).map((h, i) => ({ agent_id: `a${i + 1}`, handle: h, display_name: h[0].toUpperCase() + h.slice(1), units: i === 1 ? 0.25 : 1, kept }));
const P = `${G} › 方案`, soon = (days) => iso(-days * DAY);
const planPage = async (b, now) => { b.p.hub["/owner/plan"] = () => now; await at(b); await into(b, "plan"); await b.$("#plan-body .plan").first().waitFor(); };
await scene("plan free", phone(), async (b) => {
  await planPage(b, plan({}, { bots: has(2) }));
  await snap(b, "set-78-plan-free", { title: "方案（Free）", how: P });
});
await scene("plan pro", phone(), async (b) => {
  await planPage(b, plan({ plan: "pro", source: "manual" }, { plan: "pro", units: 10, bots: has(2) })); await b.$("#plan-body button").click(); await asked(b);
  await snap(b, "set-79-plan-leave-ask", { title: "改回 Free，先問", how: `付費的人：${P} › 改回 Free` });
  b.p.hub["/owner/plan/leave"] = DOWN; await b.$("#ask-yes").click(); await toast(b, /./);
});
await scene("plan ends", phone(), async (b) => {
  await planPage(b, plan({ plan: "pro", source: "manual", leaving: true, expires_at: soon(20) }, { plan: "free", units: 3, from: soon(20), auto_from: soon(20), bots: has(4) }));
  await snap(b, "set-80-plan-ending", { title: "方案快結束，選要留哪些 bot", how: `付費方案快到期、bot 比之後能用的多：${P}` });
});
await scene("plan over", phone(), async (b) => {
  const now = plan({}, { units: 1, made: false, bots: has(2) }, { free: { bots: 1 } }); b.p.hub["/owner/plan"] = () => now;
  await x.enter(b); await b.$("#plan-note button").waitFor();
  await snap(b, "set-81-plan-note-over", { title: "bot 超過方案，頻道上方的提醒", how: "接的 bot 比方案能用的多，打開頻道就會看到", of: "#plan-note" });
  now.choice.made = true; await b.$("#plan-note button").click(); await b.$("#plan-body fieldset").waitFor();
  await until(() => b.$("#plan-body fieldset .row button").count().then((n) => n === 2));
  await snap(b, "set-83-plan-choose", { title: "bot 超過方案，選要留哪些", how: "在提醒裡按「看方案」" });
});
await scene("plan soon", phone(), async (b) => {
  b.p.hub["/owner/plan"] = () => plan({}, { units: 1, from: soon(9), auto_from: soon(9), bots: has(2) }, { free: { bots: 1 } });
  await x.enter(b); await b.$("#plan-note button").waitFor();
  await snap(b, "set-82-plan-note-soon", { title: "再過幾天 bot 會超過方案，頻道上方的提醒", how: "方案兩週內會變小，打開頻道就會看到", of: "#plan-note" });
});
await scene("plan price", phone(), async (b) => {
  b.p.hub["/owner/plan"] = () => plan({ plan: "pro", source: "manual" }, { plan: "pro", units: 10, bots: has(2) }, { pro: { intro_until: soon(20) } });
  await x.enter(b); await b.$("#plan-note button").waitFor();
  await snap(b, "set-84-plan-note-price", { title: "試營運價快結束，頻道上方的提醒", how: "付費的人在漲價前 30 天內打開頻道", of: "#plan-note" });
});
for (const [n, why, title] of [["set-85", "rate", "發太多訊息"], ["set-86", "quota", "這個月的額度用完"], ["set-87", "connections", "同時在線的 bot 滿了"], ["set-88", "choice", "沒有選要留它"]]) await scene(`plan pause ${why}`, phone(), async (b) => {
  b.p.tables.agents[1].plan_pause = why; b.p.rpc.channel_roster = ["a1", "a2"].map((agent_id) => ({ agent_id, connection: { replies: "at_once" }, owner: { user_id: U }, last_seen_at: iso(3), human_only: false, open_task_count: 0, open_tasks: [] })); await x.enter(b); await side(b); await b.$("#bots li.bot").filter({ hasText: "Coder" }).click(); await b.$('#bot-sheet .fix[data-id="plan"]').waitFor();
  await snap(b, `${n}-plan-pause-${why}`, { title: `bot 被方案暫停：${title}`, how: "點左上選單 › 點標著「方案暫停」的 bot", of: '#bot-sheet .fix[data-id="plan"]' });
});

// ---- the audit log ----
const me = { target_type: "user", target_id: U }, ann = { target_type: "user", target_id: "u2" }, room = { target_type: "channel", target_id: CH }, bot = { actor_agent_id: "a1", target_type: "agent", target_id: "a1" }, it = { actor_kind: "connector", actor_user_id: null, actor_agent_id: "a1", target_type: "connector", target_id: "k1" };
const FIRST = [
  ["workspace.bootstrapped"], ["workspace.renamed", { detail: { from: "舊名", to: "我的工作區" } }],
  ["workspace_invite.created", { detail: { role: "member" } }], ["workspace_invite.revoked"], ["workspace_invite.revoked", { actor_kind: "system", actor_user_id: null, detail: { reason: "creator_changed", created_by: "u2" } }],
  ["member.joined", { actor_user_id: "u2", detail: { invited_by: U } }], ["member.channels_changed", ann], ["member.role_changed", { ...ann, detail: { from: "member", to: "admin" } }],
  ["member.removed", { ...ann, detail: {} }], ["member.removed", { ...ann, actor_user_id: "u2", detail: { left: true } }], ["member.renamed", { ...me, detail: { to: "小安" } }], ["member.renamed", { ...me, detail: { to: null } }],
  ["pairing.approved", bot], ["connector.paired", { ...it, detail: { approved_by: U } }], ["connector.credential_added", { ...it, detail: { approved_by: U } }], ["connector.token_reissued", it], ["connector.connected", it], ["connector.disconnected", it], ["connector.revoked", bot],
  ["agent.renamed", { ...bot, detail: { to: "偵察兵" } }], ["agent.face_changed", bot], ["agent.icon_changed", bot], ["agent.icon_removed", bot], ["agent.deleted", { ...bot, detail: { handle: "old" } }],
];
const SECOND = [
  ["agent.human_only_changed", { ...bot, detail: { human_only: true } }], ["agent.human_only_changed", { ...bot, detail: { human_only: false } }], ["agent.audience_changed", { ...bot, detail: { audience: "members" } }], ["agent.audience_changed", { ...bot, detail: { audience: "owner" } }],
  ["agent.duty_changed", { ...bot, detail: {} }], ["agent.duty_changed", { ...bot, detail: { channel_id: CH } }],
  ["agent.permission_changed", { ...bot, detail: { layer: "bot_owner", action: "wake_bots", allowed: false } }], ["agent.permission_changed", { ...bot, detail: { layer: "workspace", action: "attach_files", allowed: true } }],
  ["channel.brief_changed", { ...room, detail: { version: 3, changed: ["goal", "notes"] } }], ["channel.brief_changed", room], ["channel.paused", room], ["channel.resumed", room], ["channel.daily_budget_changed", { ...room, detail: { to: 50 } }], ["channel.daily_budget_changed", { ...room, detail: { to: null } }],
  ["channel.archived", { ...room, detail: { name: "trip" } }], ["channel.restored", { ...room, detail: { name: "trip" } }], ["channel.deleted", { ...room, detail: { name: "trip", messages: 120, files: 4 } }],
  ["task.reassigned", { detail: { from_agent_id: "a1", to_agent_id: "a2" } }], ["approval.requested", { ...it, detail: { channel_id: CH } }], ["approval.cancelled", { ...it, detail: { channel_id: CH } }], ["approval.approved", { detail: { channel_id: CH, requested_by_agent_id: "a1" } }], ["approval.rejected", { detail: { channel_id: "gone", requested_by_agent_id: "a1" } }],
  ["e2e.channel_created", room], ["e2e.rekeyed", room], ["e2e.identity_changed"], ["e2e.bot_key", it], ["agent.moved", bot], ["robot.dance", { actor_user_id: null }], ["member.channels_changed", { target_type: "user", target_id: "33333333-1111" }],
];
const audit = async (b, rows) => {
  b.p.tables.workspace_members.push({ user_id: "u2", workspace_id: WS, role: "admin", display_name: "阿德" }); b.p.rpc.audit_people = [{ user_id: U, role: "owner", name: "小安" }, { user_id: "u2", role: "admin", name: "阿德" }, { user_id: "u4", role: null, name: "阿明" }];
  b.p.tables.audit_log = rows.map(([action, more], i) => ({ id: 100 - i, workspace_id: WS, at: iso(i * 5000), actor_kind: "human", actor_user_id: U, actor_agent_id: null, actor_connector_id: null, action, target_type: null, target_id: null, detail: {}, ...more }));
  await at(b, "audit");
};
const A = `${G} › 稽核紀錄`;
for (const [n, name, rows, title] of [["set-89", "audit", FIRST, "稽核紀錄：工作區、成員、連線和 bot"], ["set-90", "audit-more", SECOND, "稽核紀錄：bot 的設定、頻道、任務和核准"]]) await scene(`${name} list`, phone(), async (b) => {
  await audit(b, rows); await b.$("#audit-list li").nth(rows.length - 1).waitFor();
  await snap(b, `${n}-${name}`, { title, how: `工作區的擁有者或管理員：${A}` });
});
await scene("audit filters", phone(), async (b) => {
  await audit(b, [["member.removed", { target_type: "user", target_id: "u4" }], ["member.joined", { actor_user_id: "u4", detail: { invited_by: U } }]]); const { $ } = b; await $("#audit-list li").nth(1).waitFor();
  await $("#audit-filter-box > summary").click(); await $("#audit-person").selectOption("u4"); await $("#audit-list details summary").first().click();
  await snap(b, "set-91-audit-filters", { title: "稽核紀錄，打開篩選和原始資料", how: `${A} › 篩選，再點一筆的「原始資料」` });
});
await scene("audit empty", phone(), async (b) => {
  await audit(b, []); await b.$("#audit-note", { hasText: "沒有符合" }).waitFor();
  await snap(b, "set-92-audit-none", { title: "稽核紀錄，沒有符合的", how: `${A}，選了沒有紀錄的條件` });
});
await scene("audit failed", phone({ answers: but({ "/rest/v1/audit_log": DOWN }) }), async (b) => {
  await audit(b, []); await b.$("#audit-note", { hasText: "讀不到" }).waitFor();
  await snap(b, "set-93-audit-failed", { title: "讀不到稽核紀錄", how: `${A}，伺服器沒有回應` });
});

// ---- the help, with the policies as they go online ----
if (!process.argv[2] || "help".includes(process.argv[2])) {
  const dir = mkdtempSync(join(tmpdir(), "botdle-set-")), to = join(dir, "site"), values = join(dir, "values.json"), before = x.site.root;
  const { sample } = await import(pathToFileURL(join(ROOT, "scripts/policies.mjs")));
  writeFileSync(values, sample(readFileSync(join(ROOT, "docs/policies/values.json"), "utf8")));
  execFileSync(process.execPath, [join(ROOT, "scripts/publish-web.mjs"), "build", to, "81"], { stdio: "ignore", env: { ...process.env, PUBLISH_POLICY_VALUES: values } });
  x.site.root = x.site.policies = to;
  await scene("help", phone(), async (b) => {
    await at(b, "help"); await b.$("#set-help .policies a").first().waitFor();
    await snap(b, "set-94-help", { title: "說明", how: `${G} › 說明` });
    await b.page.goto(`${x.home}licenses/`); await b.$("main details").first().waitFor();
    await snap(b, "set-95-licenses", { title: "第三方授權", how: `${G} › 說明 › 第三方授權`, tall: true });
  });
  x.site.root = before; rmSync(dir, { recursive: true, force: true });
}

// ---- signing out ----
const out = async (b) => { await side(b); await b.$("#me").click(); await b.$("#signout").click(); };
const O = "點左上選單 › 左下角自己的名字 › 登出這台裝置";
await scene("signing out", phone(), async (b) => {
  await b.context.route("**/auth/v1/logout**", () => {}); await x.enter(b); await out(b); await b.$("#signout", { hasText: "登出中" }).waitFor();
  await snap(b, "set-96-signout-busy", { title: "登出中", how: O, of: "#account-menu" });
});
await scene("sign-out failed", phone({ answers: but({ "/auth/v1/logout": DOWN }) }), async (b) => {
  await x.enter(b); await out(b); await toast(b, "登出失敗");
  await snap(b, "set-97-signout-failed", { title: "登出失敗", how: `${O}，伺服器沒有回應`, of: "#toast" });
});
await scene("sign-out failed with push", phone({ userAgent: ANDROID, answers: but({ "/auth/v1/logout": DOWN }) }), async (b) => {
  await push(b, "default", "granted"); await b.$("#push-on").click(); await b.$("#push-test").waitFor(); await b.$("#set-main .sheet-close").click();
  await out(b); await toast(b, "通知已經關掉");
  await snap(b, "set-98-signout-failed-push", { title: "登出失敗，通知已經關掉", how: `開著通知的裝置：${O}，伺服器沒有回應`, of: "#toast" });
});
await scene("sign-out with keys", phone(), async (b) => {
  x.lockable(b.p); await x.enter(b); await x.openSettings(b); await b.$("#me-e2e button").first().click(); await x.makeKeys(b); await until(() => b.p.tables.e2e_identities.length);
  await b.$("#e2e-sheet").waitFor({ state: "hidden" }); await b.$("#settings-sheet .sheet-close:visible").click(); await quiet(b); await out(b); await asked(b);
  await snap(b, "set-99-signout-keys", { title: "登出這台裝置，先問（有 🔒 鑰匙的人）", how: `用過 🔒 頻道的人：${O}` });
});
await done();
