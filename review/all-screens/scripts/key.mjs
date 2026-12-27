// The keys of 🔒 channels: making them, the recovery code, opening them on another device, passkeys, new keys, signing out.
import { x, scene, snap, phone, done } from "./base.mjs";
const SET = "點左上選單 › 設定 › 帳號", ROW = `${SET} › 🔒 頻道的鑰匙`;
const T = x.zhHant.text, plain = (s) => s.replaceAll("**", "");
const body = "#e2e-body", box = `${body} form input[type=text]`;
const down = (p, req) => (p.broken && req.url().includes("/rest/v1/e2e_identities") ? [503, { message: "down" }] : x.answer(p, req));

// Ready to play: what the server of this person holds, the passkey of the browser, signed in or not yet.
async function begin(b, { from, device = "desk", id = "k1", passkeys, byPasskey } = {}) {
  x.lockable(b.p);
  if (from) for (const t of ["e2e_identities", "e2e_backups", "e2e_passkey_backups"]) b.p.tables[t] = structuredClone(from.tables[t]);
  if (passkeys) { b.p.passkeys = passkeys; await b.context.addInitScript(x.knowsPasskeys, [true]); await b.context.addInitScript(x.devicePasskeys, [device, id]); }
  if (byPasskey) { await b.page.goto(x.home); await b.$("#login-passkey").click(); await b.$("#app").waitFor(); } else await x.enter(b);
  await x.drawn(b); await x.openSettings(b);
}
const press = (b, key, within = body) => b.$(`${within} button`, { hasText: plain(T[key]) }).first().click();
const sees = (b, key) => b.$(`${body} p`, { hasText: plain(T[key]).slice(0, 20) }).first().waitFor();
const keys = (b) => b.$("#me-e2e button").click();
const toast = async (b, key) => { await b.$("#toast", { hasText: T[key].split("{")[0] }).waitFor(); await b.$("#e2e-sheet, #login-card").first().evaluate((n) => Promise.all(n.getAnimations().map((a) => a.finished))); };
const quiet = (b) => b.$("#toast").evaluate((n) => { n.hidden = true; });
const error = (b, key) => b.$(`${body} .error`, { hasText: plain(T[key]).split("{")[0] }).waitFor();
const closeSettings = async (b) => { if (await b.$("#set-back").isVisible()) await b.$("#set-back").click(); await b.$("#settings-sheet .sheet-close:visible").click(); await b.$("#settings-sheet").waitFor({ state: "hidden" }); };
const unfocus = (b) => b.page.evaluate(() => document.activeElement?.blur());
const row = async (b, name, title, how) => { await b.$("#me-e2e").evaluate((n) => n.scrollIntoView({ block: "center" })); await unfocus(b); await snap(b, name, { title, how, tall: false, of: "#me-e2e, #toast" }); };
const mine = x.PASSKEYS.slice(0, 2);

// Keys made once on a first device, with the passkey k1 of "desk" let open them.
let kept;
async function first() {
  if (kept) return kept;
  const b = await x.open(phone()); await begin(b, { passkeys: mine }); await keys(b);
  await b.$(`${body} .primary`).click(); const code = await b.$(`${body} .e2e-code code`).textContent();
  await b.$(`${body} .e2e-also button`).click(); await b.$(`${body} input[type=checkbox]`).waitFor();
  await x.typeCode(b, code); await toast(b, "e2e.made.also");
  kept = { code, tables: structuredClone(b.p.tables) }; await b.context.close(); return kept;
}
const noPasskey = (f) => ({ tables: { ...f.tables, e2e_passkey_backups: [] } });
const wrongCode = "ABCD-EFGH-JKMN-PQRS-TVWX-YZ23-4567-ABCD";

// ---- the first time ----
await scene("make", phone(), async (b) => {
  await begin(b);
  await row(b, "key-01-row-new", "設定裡的那一列：還沒有鑰匙", `${SET}，往下找「🔒 頻道的鑰匙」`);
  await keys(b); await sees(b, "e2e.new.lead"); await unfocus(b);
  await snap(b, "key-02-what", { title: "🔒 保護什麼、保護不了什麼", how: `${ROW} › 開始設定` });
  await b.$(`${body} .primary`).click(); const code = await b.$(`${body} .e2e-code code`).textContent(); await unfocus(b);
  await snap(b, "key-03-code", { title: "顯示救援碼，再輸入一次", how: `${ROW} › 開始設定 › 產生我的救援碼` });
  await x.typeCode(b, code.slice(0, -3)); await error(b, "e2e.code.form"); await unfocus(b);
  await snap(b, "key-06-code-malformed", { title: "救援碼少打了幾個字", how: "在顯示救援碼的畫面，再輸入一次時漏掉幾個字，按「我存好了，完成」" });
  b.p.rpc.e2e_set_identity = () => [503, { message: "down" }];
  await x.typeCode(b, code); await error(b, "save.failed"); await unfocus(b);
  await snap(b, "key-07-code-not-saved", { title: "救援碼對了，但伺服器沒存好", how: "再輸入一次救援碼，按「我存好了，完成」，這時伺服器出錯" });
});
await scene("made", phone(), async (b) => {
  await begin(b); await keys(b); await x.makeKeys(b); await toast(b, "e2e.made");
  await row(b, "key-08-made", "鑰匙做好了", "再輸入一次救援碼，按「我存好了，完成」，回到設定");
});
// Signed in by mail, with a passkey in the account: a button for it on the page of the code.
await scene("make, passkey", phone(), async (b) => {
  await begin(b, { passkeys: mine }); await keys(b); await b.$(`${body} .primary`).click();
  const code = await b.$(`${body} .e2e-code code`).textContent(); await b.$(`${body} .e2e-also button`).waitFor(); await unfocus(b);
  await snap(b, "key-04-code-passkey-offer", { title: "顯示救援碼，也可以讓 passkey 打開", how: "帳號裡有 passkey，這次用電子郵件登入；設定 › 帳號 › 🔒 頻道的鑰匙 › 開始設定 › 產生我的救援碼" });
  await b.$(`${body} .e2e-also button`).click(); await b.$(`${body} input[type=checkbox]`).waitFor(); await unfocus(b);
  await snap(b, "key-05-code-passkey-picked", { title: "顯示救援碼，已選好 passkey", how: "在顯示救援碼的畫面按「也讓 passkey 打開 🔒 頻道」並選好 passkey；用 passkey 登入的人一開始就是這樣" });
  await x.typeCode(b, code); await toast(b, "e2e.made.also");
  await row(b, "key-09-made-passkey", "鑰匙做好了，passkey 也能打開", "勾著「以後用這支 passkey 登入…」，輸入救援碼，按「我存好了，完成」");
});
await scene("not added", phone(), async (b) => {
  await begin(b, { passkeys: mine }); await keys(b); await b.$(`${body} .primary`).click();
  const code = await b.$(`${body} .e2e-code code`).textContent(); await b.$(`${body} .e2e-also button`).click(); await b.$(`${body} input[type=checkbox]`).waitFor();
  b.p.rpc.e2e_add_passkey_backup = () => [400, { code: "55000", message: "e2e_off: not now" }];
  await x.typeCode(b, code); await toast(b, "e2e.passkey.notadded");
  await row(b, "key-10-made-passkey-not", "鑰匙做好了，但 passkey 沒設定成", "選了 passkey 並輸入救援碼，按「我存好了，完成」，但伺服器不接受這支 passkey");
});

// ---- another device ----
await scene("second, code", phone({ answers: down }), async (b) => {
  const f = await first(); await begin(b, { from: noPasskey(f) });
  await row(b, "key-11-row-locked", "設定裡的那一列：這台裝置還沒打開", `在另一台裝置登入後，${SET}`);
  await keys(b); await sees(b, "e2e.locked.lead"); await unfocus(b);
  await snap(b, "key-12-locked", { title: "在另一台裝置輸入救援碼", how: `在另一台裝置登入後，${ROW} › 輸入救援碼` });
  await x.typeCode(b, wrongCode); await b.$(`${body} .error`, { hasText: /./ }).waitFor(); await unfocus(b);
  await snap(b, "key-13-locked-wrong", { title: "救援碼不對", how: "輸入別組救援碼，按「打開」" });
  await press(b, "e2e.lost.go"); await b.$(`${body} .warn-box`).waitFor(); await unfocus(b);
  await snap(b, "key-14-lost", { title: "救援碼不見了，換一組新的鑰匙", how: "在輸入救援碼的畫面按「救援碼不見了」" });
  await press(b, "e2e.back"); await sees(b, "e2e.locked.lead"); await x.typeCode(b, f.code); await toast(b, "e2e.opened");
  await row(b, "key-15-opened", "救援碼對了，打開了", "輸入正確的救援碼，按「打開」，回到設定");
});
await scene("second, not read", phone({ answers: down }), async (b) => {
  const f = await first(); await begin(b, { from: noPasskey(f) }); await keys(b); await sees(b, "e2e.locked.lead");
  b.p.broken = true; await x.typeCode(b, f.code); await toast(b, "e2e.kept.failed");
  await row(b, "key-16-opened-not-read", "打開了，但現在讀不到", "輸入正確的救援碼，按「打開」，這時伺服器出錯");
});
await scene("second, passkey", phone(), async (b) => {
  const f = await first(); await begin(b, { from: f, passkeys: mine });
  await row(b, "key-17-row-locked-passkey", "設定裡的那一列：可以用 passkey 打開", `設定過 passkey 的人，在另一台裝置用電子郵件登入後，${SET}`);
  await keys(b); await sees(b, "e2e.locked.passkey.lead"); await unfocus(b);
  await snap(b, "key-18-locked-passkey", { title: "用 passkey 或救援碼打開", how: `設定過 passkey 的人，在另一台裝置用電子郵件登入後，${ROW} › 打開` });
  await b.page.evaluate(() => { window.device.says = "NotAllowedError"; }); await press(b, "e2e.passkey.open"); await error(b, "e2e.passkey.stopped"); await unfocus(b);
  await snap(b, "key-19-locked-passkey-stopped", { title: "用 passkey 打開，但取消了", how: "按「用 passkey 打開」，在瀏覽器的視窗按取消，或等太久" });
  await b.page.evaluate(() => { window.device.says = "SecurityError"; }); await press(b, "e2e.passkey.open"); await error(b, "e2e.passkey.off"); await unfocus(b);
  await snap(b, "key-20-locked-passkey-off", { title: "現在不能用 passkey", how: "按「用 passkey 打開」，但瀏覽器在這裡不能用 passkey" });
  await b.page.evaluate(() => { window.device.says = null; }); await press(b, "e2e.passkey.open"); await toast(b, "e2e.opened");
});
// This one gives nothing that could open the keys, as some passkeys do.
const gives = (b, nothing) => b.page.evaluate((nothing) => { const c = navigator.credentials, real = window.really ??= c.get; c.get = nothing ? async (o) => ({ ...await real(o), getClientExtensionResults: () => ({}) }) : real; }, nothing);
await scene("second, other passkey", phone(), async (b) => {
  const f = await first(); await begin(b, { from: f, passkeys: x.PASSKEYS, device: "tablet", id: "k3" }); await keys(b); await sees(b, "e2e.locked.passkey.lead");
  await gives(b, true); await press(b, "e2e.passkey.open"); await error(b, "e2e.passkey.none"); await unfocus(b);
  await snap(b, "key-21-locked-passkey-none", { title: "這支 passkey 在這台裝置上不能用", how: "按「用 passkey 打開」，選了一支不支援這個功能的 passkey" });
  await gives(b, false); await press(b, "e2e.passkey.open"); await sees(b, "e2e.locked.other.lead"); await unfocus(b);
  await snap(b, "key-22-locked-passkey-other", { title: "這支 passkey 打不開，換一支試試", how: "按「用 passkey 打開」，選了一支沒設定過的 passkey" });
  await press(b, "e2e.lost.go"); await b.$(`${body} .warn-box`).waitFor(); await unfocus(b);
  await snap(b, "key-23-lost-passkey", { title: "救援碼不見了，先試試每支 passkey", how: "設定過 passkey 的人，在輸入救援碼的畫面按「救援碼不見了」" });
});
await scene("second, held", phone({ signedIn: false }), async (b) => {
  const f = await first(); await begin(b, { from: noPasskey(f), passkeys: mine, byPasskey: true }); await keys(b); await sees(b, "e2e.locked.held"); await unfocus(b);
  await snap(b, "key-24-locked-held", { title: "用 passkey 登入，但它還不能打開 🔒", how: `在另一台裝置用 passkey 登入，這支還沒設定過；${ROW} › 輸入救援碼` });
  await x.typeCode(b, f.code); await toast(b, "e2e.opened.also");
  await row(b, "key-27-opened-passkey", "打開了，下次不用救援碼", "勾著「以後用這支 passkey 登入…」，輸入救援碼，按「打開」");
});
await scene("second, unopened", phone({ signedIn: false }), async (b) => {
  const f = await first(); await begin(b, { from: f, passkeys: mine, device: "laptop", byPasskey: true }); await keys(b); await sees(b, "e2e.locked.unopened"); await unfocus(b);
  await snap(b, "key-25-locked-unopened", { title: "設定過的 passkey 這次打不開", how: `換了裝置或瀏覽器，用設定過的 passkey 登入；${ROW} › 輸入救援碼` });
});
const five = (f) => ({ tables: { ...f.tables, e2e_passkey_backups: [1, 2, 3, 4, 5].map((n) => ({ ...f.tables.e2e_passkey_backups[0], id: `old${n}`, created_at: new Date(Date.now() - (9e6 - n * 9e5) * 1000).toISOString() })) } });
await scene("second, full", phone({ signedIn: false }), async (b) => {
  const f = await first(); await begin(b, { from: five(f), passkeys: mine, device: "laptop", byPasskey: true }); await keys(b); await sees(b, "e2e.passkey.full"); await unfocus(b);
  await snap(b, "key-26-locked-full", { title: "這支 passkey 的備份滿了，會換掉最舊的", how: `同一支 passkey 已經在 5 台裝置設定過，又用它登入另一台；${ROW} › 輸入救援碼` });
});

// ---- the keys are here ----
await scene("ready", phone(), async (b) => {
  await begin(b, { passkeys: [] }); await keys(b); const code = await x.makeKeys(b); await toast(b, "e2e.made"); await quiet(b);
  await row(b, "key-28-row-ready", "設定裡的那一列：可以用了", `鑰匙做好以後，${SET}`);
  await keys(b); await b.$(`${body} p`, { hasText: T["e2e.passkey.first"] }).waitFor(); await unfocus(b);
  await snap(b, "key-29-ready", { title: "鑰匙的頁面（帳號裡沒有 passkey）", how: `${ROW} › 查看鑰匙` });
  await b.$(`${body} summary`).nth(0).click(); await b.$(`${body} .e2e-number span`).first().waitFor(); await unfocus(b);
  await snap(b, "key-30-ready-number", { title: "鑰匙的頁面：打開「你的核對碼」", how: `${ROW} › 查看鑰匙 › 你的核對碼` });
  await b.$(`${body} summary`).nth(0).click(); await b.$(`${body} summary`).nth(1).click(); await unfocus(b);
  await snap(b, "key-31-ready-facts", { title: "鑰匙的頁面：打開「保護什麼、保護不了什麼」", how: `${ROW} › 查看鑰匙 › 🔒 頻道保護什麼、保護不了什麼` });
  await press(b, "e2e.check.go"); await sees(b, "e2e.check.lead"); await unfocus(b);
  await snap(b, "key-33-check", { title: "確認救援碼對不對", how: `${ROW} › 查看鑰匙 › 確認救援碼對不對` });
  await x.typeCode(b, wrongCode); await b.$(`${body} .error`, { hasText: /./ }).waitFor(); await unfocus(b);
  await snap(b, "key-34-check-wrong", { title: "確認救援碼：不對", how: "在確認救援碼的畫面輸入別組，按「確認」" });
  await x.typeCode(b, code); await toast(b, "e2e.check.ok"); await unfocus(b);
  await snap(b, "key-35-check-ok", { title: "確認救援碼：可以用", how: "在確認救援碼的畫面輸入正確的，按「確認」" });
  await quiet(b); await press(b, "e2e.renew.go"); await b.$(`${body} .warn-box`).waitFor(); await unfocus(b);
  await snap(b, "key-46-renew", { title: "換一組新的鑰匙（沒設定過 passkey）", how: `${ROW} › 查看鑰匙 › 換一組新的鑰匙` });
});
// A device that has the keys, whose passkey k1 opens them.
const readyHere = async (b, { full } = {}) => {
  const f = await first(); await begin(b, { from: full ? five(f) : f, passkeys: mine }); await keys(b);
  await sees(b, "e2e.locked.passkey.lead"); await x.typeCode(b, f.code); await toast(b, "e2e.opened"); await quiet(b); await keys(b);
  await b.$(`${body} button`, { hasText: T["e2e.passkey.go"] }).waitFor(); await unfocus(b); return f;
};
await scene("passkey, pick", phone(), async (b) => {
  await readyHere(b);
  await snap(b, "key-32-ready-passkey", { title: "鑰匙的頁面（帳號裡有 passkey）", how: `帳號裡有 passkey；${ROW} › 查看鑰匙` });
  await press(b, "e2e.passkey.go"); await sees(b, "e2e.passkey.lead"); await unfocus(b);
  await snap(b, "key-36-passkey", { title: "讓 passkey 打開 🔒 頻道", how: `${ROW} › 查看鑰匙 › 讓 passkey 打開 🔒 頻道` });
  await press(b, "e2e.passkey.pick"); await error(b, "e2e.passkey.already"); await unfocus(b);
  await snap(b, "key-37-passkey-already", { title: "選了已經設定過的 passkey", how: "在這個畫面按「選 passkey」，選了已經能打開的那支" });
  await gives(b, true); await press(b, "e2e.passkey.pick"); await error(b, "e2e.passkey.none"); await gives(b, false); await unfocus(b);
  await snap(b, "key-38-passkey-none", { title: "選了不能用的 passkey", how: "在這個畫面按「選 passkey」，選了一支不支援這個功能的" });
  await b.page.evaluate(() => { window.device.says = "NotAllowedError"; }); await press(b, "e2e.passkey.pick"); await error(b, "e2e.passkey.stopped"); await unfocus(b);
  await snap(b, "key-39-passkey-stopped", { title: "選 passkey 時取消了", how: "在這個畫面按「選 passkey」，在瀏覽器的視窗按取消，或等太久" });
});
await scene("passkey, code", phone(), async (b) => {
  const f = await readyHere(b), refuse = (message) => () => [400, { code: "55000", message }], real = b.p.rpc.e2e_add_passkey_backup;
  await b.page.evaluate(() => { window.device.id = "k2"; }); await press(b, "e2e.passkey.go"); await press(b, "e2e.passkey.pick"); await sees(b, "e2e.passkey.code"); await unfocus(b);
  await snap(b, "key-40-passkey-code", { title: "最後一步：輸入救援碼", how: "按「選 passkey」並選好以後" });
  for (const [name, key, message, title, how] of [
    ["key-42-passkey-gone", "e2e.passkey.why.gone", "e2e_passkey_gone: x", "這支 passkey 不在帳號裡", "選好 passkey、輸入救援碼，按「完成設定」，但這支剛剛從帳號刪掉了"],
    ["key-43-passkey-keys-changed", "e2e.passkey.why.keys", "e2e_identity_changed: x", "鑰匙剛剛在別的地方換過", "選好 passkey、輸入救援碼，按「完成設定」，但剛剛在別台裝置換了鑰匙"],
    ["key-44-passkey-moved", "e2e.passkey.why.moved", "e2e_limit: x", "這支 passkey 剛剛在別處改過", "選好 passkey、輸入救援碼，按「完成設定」，但剛剛在別台裝置設定了同一支"],
  ]) {
    b.p.rpc.e2e_add_passkey_backup = refuse(message); await x.typeCode(b, f.code);
    await b.$(`${body} .error`, { hasText: T[key] }).waitFor(); await unfocus(b); await snap(b, name, { title, how });
  }
  b.p.rpc.e2e_add_passkey_backup = real; await x.typeCode(b, f.code); await toast(b, "e2e.passkey.added"); await unfocus(b);
  await snap(b, "key-45-passkey-added", { title: "passkey 設定好了", how: "選好 passkey、輸入救援碼，按「完成設定」" });
});
await scene("passkey, full", phone(), async (b) => {
  const f = await first(); await begin(b, { from: five(f), passkeys: mine, device: "laptop" }); await keys(b); await sees(b, "e2e.locked.passkey.lead");
  await x.typeCode(b, f.code); await toast(b, "e2e.opened"); await quiet(b); await keys(b); await press(b, "e2e.passkey.go"); await press(b, "e2e.passkey.pick"); await sees(b, "e2e.passkey.code"); await unfocus(b);
  await snap(b, "key-41-passkey-code-full", { title: "最後一步：備份滿了，會換掉最舊的", how: "選的那支 passkey 已經在 5 台裝置設定過" });
});

// ---- new keys ----
const renewing = async (b) => { // up to the new code, on a device whose account has passkeys k1 and k3 that open them
  const f = await first(), one = f.tables.e2e_passkey_backups[0];
  await begin(b, { from: { tables: { ...f.tables, e2e_passkey_backups: [one, { ...one, id: "second", passkey_id: "k3" }] } }, passkeys: x.PASSKEYS }); await keys(b);
  await sees(b, "e2e.locked.passkey.lead"); await x.typeCode(b, f.code); await toast(b, "e2e.opened"); await quiet(b); await keys(b);
  await press(b, "e2e.renew.go"); await b.$(`${body} .warn-box`).waitFor(); await unfocus(b);
};
await scene("renew", phone(), async (b) => {
  await renewing(b);
  await snap(b, "key-47-renew-passkeys", { title: "換一組新的鑰匙（設定過 passkey）", how: `設定過 passkey 的人，${ROW} › 查看鑰匙 › 換一組新的鑰匙` });
  await press(b, "e2e.renew.yes"); const code = await b.$(`${body} .e2e-code code`).textContent(); await x.typeCode(b, code);
  await b.$(`${body} .e2e-old li`).first().waitFor(); await b.page.waitForFunction(() => !document.querySelector("#e2e-body .wide:disabled")); await unfocus(b);
  await snap(b, "key-48-renewed", { title: "鑰匙換好了，還要換掉舊的 passkey", how: "按「我知道，產生新的救援碼」，再輸入一次新的救援碼，按「我存好了，完成」" });
});
await scene("renewed, closed", phone(), async (b) => {
  await renewing(b); await press(b, "e2e.renew.yes"); const code = await b.$(`${body} .e2e-code code`).textContent();
  let go; const gate = new Promise((ok) => { go = ok; }); await b.page.route("**/rest/v1/rpc/e2e_set_identity", async (r) => { if (r.request().method() === "POST") await gate; await r.fallback(); });
  const asked = b.page.waitForRequest((r) => r.url().endsWith("/rpc/e2e_set_identity") && r.method() === "POST"); await x.typeCode(b, code); await asked;
  await b.$("#e2e-sheet .sheet-close").click(); await b.$("#e2e-sheet").waitFor({ state: "hidden" }); go(); await toast(b, "e2e.renewed.toast");
  await row(b, "key-49-renewed-toast", "鑰匙換好了（還在存的時候就關掉視窗）", "換鑰匙時輸入新的救援碼，按「我存好了，完成」，馬上按右上角的 ✕");
});
await scene("replaced", phone(), async (b) => {
  await begin(b); await keys(b); await x.makeKeys(b); await toast(b, "e2e.made");
  Object.assign(b.p.tables.e2e_identities[0], { enc: "made-elsewhere", sig: "made-elsewhere" }); // as after making new ones on another device
  await x.enter(b); await x.drawn(b); await x.openSettings(b);
  await row(b, "key-50-row-replaced", "設定裡的那一列：鑰匙在別的地方換過", `在別台裝置換過鑰匙以後，回到原本這台，${SET}`);
  await keys(b); await sees(b, "e2e.replaced.lead"); await unfocus(b);
  await snap(b, "key-51-replaced", { title: "鑰匙在別的地方換過", how: `在別台裝置換過鑰匙以後，回到原本這台，${ROW} › 查看怎麼處理` });
});
await scene("failed", phone({ answers: down }), async (b) => {
  b.p.broken = true; await begin(b);
  await row(b, "key-52-row-failed", "設定裡的那一列：讀不到狀態", `伺服器出錯時，${SET}`);
  await closeSettings(b); await x.openNew(b); await b.$("#new-channel-name").fill("secret-trip"); await b.$("#new-kind-keys").click(); await toast(b, "e2e.state.failed"); await unfocus(b);
  await snap(b, "key-53-new-channel-failed", { title: "開新頻道時讀不到鑰匙", how: "伺服器出錯時，點左上選單 › 「頻道」旁的 ＋，填好名稱，按「先設定你的鑰匙」" });
});

// ---- signing out ----
const askOut = async (b) => { await closeSettings(b); if (await b.$("body.side-drawer:not(.menu-open)").count()) await b.$("#menu").click(); await b.$("#me").click(); await b.$("#signout").click(); await b.$("#ask").waitFor(); await unfocus(b); };
const breakStorage = (b) => b.page.evaluate(() => { IDBFactory.prototype.open = () => { throw new DOMException("broken", "UnknownError"); }; });
await scene("sign out", phone(), async (b) => {
  await begin(b); await keys(b); await x.makeKeys(b); await toast(b, "e2e.made"); await quiet(b);
  await askOut(b);
  await snap(b, "key-54-signout", { title: "登出前：會刪掉這台裝置上的鑰匙", how: `這台裝置有鑰匙；點左上選單 › 左下自己的名字 › 登出這台裝置` });
  await breakStorage(b); await b.$("#ask-yes").click(); await toast(b, "e2e.out.failed"); await unfocus(b);
  await snap(b, "key-56-signout-failed", { title: "鑰匙刪不掉，還沒登出", how: "按「登出這台裝置」並確認，但瀏覽器刪不掉存著的鑰匙", tall: false });
});
await scene("sign out, passkey", phone(), async (b) => {
  await readyHere(b); await b.$("#e2e-sheet .sheet-close").click(); await b.$("#e2e-sheet").waitFor({ state: "hidden" });
  await askOut(b);
  await snap(b, "key-55-signout-passkey", { title: "登出前：會刪掉鑰匙（設定過 passkey）", how: `設定過 passkey 的人，這台裝置有鑰匙；點左上選單 › 左下自己的名字 › 登出這台裝置` });
});
await scene("left", phone(), async (b) => {
  await begin(b); await keys(b); await x.makeKeys(b); await toast(b, "e2e.made");
  await b.page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.endsWith("-auth-token")) localStorage.removeItem(k); }); // its time is over
  await b.page.goto(x.home); await b.$("#left-keys").waitFor(); await unfocus(b);
  await snap(b, "key-57-left", { title: "登入畫面：這台裝置還留著鑰匙", how: "太久沒用，登入自己過期了（不是按登出），再打開 Botdle", tall: true });
  await b.$("#left-keys button").click(); await b.$("#ask").waitFor(); await unfocus(b);
  await snap(b, "key-58-left-ask", { title: "刪掉留著的鑰匙前再問一次", how: "在登入畫面按「刪掉鑰匙」" });
  await b.$("#ask-yes").click(); await toast(b, "e2e.left.done"); await unfocus(b);
  await snap(b, "key-59-left-done", { title: "留著的鑰匙刪掉了", how: "在登入畫面按「刪掉鑰匙」，再確認一次", tall: true });
});
await done();
