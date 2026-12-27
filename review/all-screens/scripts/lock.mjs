// 🔒 channels: making one, opening one on a new device, its code, its members, what stops it, and messages that can't be shown.
// The other people, the bots and the bad lists are made here with the page's own encryption, and given to the page by the sample server.
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, x, scene, snap, phone, desk, done } from "./base.mjs";
const e2e = await import(pathToFileURL(join(ROOT, "web/e2e/e2e.js")));

const uuid = (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const ME = uuid(1), ANN = uuid(2), BO = uuid(3), SCOUT = uuid(4), CODER = uuid(5), WS = "ws1";
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const parse = (h) => JSON.parse(Buffer.from(h, "base64url")), sha = (h) => createHash("sha256").update(Buffer.from(h, "base64url")).digest("base64url");
const print = (i) => e2e.fingerprint(i.contact), member = (i, manage = false) => ({ ...i.contact, manage });

/** The sample project with 🔒 channels: this person has keys, made on another device, and `code` opens them here. Ann and @scout have keys too. */
async function world(b, { bots = [[SCOUT, true], [CODER, false]], ann = true, bo = false } = {}) {
  const { p } = b; x.lockable(p);
  const T = Object.assign(p.tables, JSON.parse(JSON.stringify(p.tables).replaceAll('"a1"', `"${SCOUT}"`).replaceAll('"a2"', `"${CODER}"`)));
  for (const c of T.connectors) c.version = "botdle-py/0.18.0";
  const make = async (id, kind, device = null) => { const made = await e2e.createIdentity({ id, kind, device }); return { ...made.identity, whole: made.identity, secret: made.secret, contact: made.identity.contact }; };
  const me = await make(ME, "person"), her = await make(ANN, "person"), him = await make(BO, "person"), scout = await make(SCOUT, "bot", uuid(6)), coder = await make(CODER, "bot", uuid(7));
  const { code, backup } = await e2e.createBackup(ME, me.secret);
  const keys = ({ contact: { id, enc, sig } }) => ({ id: `i-${id}`, user_id: id, enc, sig, created_at: iso(90000), retired_at: null });
  T.e2e_identities = [keys(me)]; T.e2e_backups = [{ identity_id: `i-${ME}`, backup, created_at: iso(90000) }];
  if (ann) { T.workspace_members.push({ user_id: ANN, workspace_id: WS, role: "member", display_name: "美玲" }); T.e2e_identities.push(keys(her)); }
  if (bo) T.workspace_members.push({ user_id: BO, workspace_id: WS, role: "member", display_name: "阿哲" });
  T.e2e_bot_keys = [];
  for (const [id, has] of bots) if (has) { const { contact } = id === SCOUT ? scout : coder; T.e2e_bot_keys.push({ agent_id: id, device: contact.device, enc: contact.enc, sig: contact.sig, workspace_id: WS, retired_at: null }); T.connectors.find((c) => c.agent_id === id).capabilities = ["e2e"]; T.connectors.find((c) => c.agent_id === id).version = "botdle-py/0.19.0"; }
  const w = { T, p, me, her, him, scout, coder, code };
  // The server takes a list of members.
  w.put = (id, { h, s, wraps }) => {
    const head = parse(h), { epoch, issuer, roster } = head, hash = sha(h), other = (r) => r.channel_id !== id;
    T.e2e_channels = [...T.e2e_channels.filter(other), { channel_id: id, epoch, grant_hash: hash }];
    T.e2e_grants = [...T.e2e_grants.filter((g) => other(g) || g.epoch < epoch), { channel_id: id, epoch, h, s, hash, issuer }];
    T.e2e_roster = [...T.e2e_roster.filter((g) => other(g) || g.epoch < epoch), ...roster.map((m) => ({ channel_id: id, epoch, ref: e2e.refOf(m), w: wraps[e2e.refOf(m)] }))];
    T.channel_members = [...T.channel_members.filter(other), ...roster.map((m) => ({ id: `${id}${m.id}`, channel_id: id, workspace_id: WS, kind: m.kind === "bot" ? "agent" : "human", agent_id: m.kind === "bot" ? m.id : null, user_id: m.kind === "bot" ? null : m.id, permission: "post" }))];
    return { epoch, grant: hash, duplicate: false };
  };
  w.given = (id, ref, epoch) => { const g = T.e2e_grants.find((r) => r.channel_id === id && r.epoch === epoch); return { h: g.h, s: g.s, w: T.e2e_roster.find((r) => r.channel_id === id && r.epoch === epoch && r.ref === ref)?.w ?? null }; };
  // A channel made by `by`, with these members.
  w.room = async (name, by, others) => {
    const id = randomUUID(), pins = {};
    for (const [i] of others) pins[i.ref] = await print(i);
    const channel = await e2e.Channel.create(by.whole, { channel: id, roster: [member(by, true), ...others.map(([i, manage]) => member(i, manage))], pins });
    T.channels.push({ ...T.channels[0], id, name, e2e: true });
    const up = channel.pending; w.put(id, up); await channel.accept(e2e.forMember(up, by.ref));
    return { id, name, channel, by };
  };
  w.next = async (room, roster, { hide = false } = {}) => { const up = await room.channel.prepareGrant(roster); if (!hide) w.put(room.id, up); await room.channel.accept(e2e.forMember(up, room.by.ref)); return up; };
  w.joined = async (room, who) => { const channel = await e2e.Channel.join(who.whole, { code: await room.channel.code() }); await channel.accept(w.given(room.id, who.ref, room.channel.latest)); return channel; };
  // What this person's other device left on the server: the channels it knows, so that this one gets in by itself.
  w.knows = async (rooms, pins = {}) => { T.e2e_states = [{ version: 1, state: await e2e.sealState(me.whole, { version: 1, pins, channels: rooms.map((r) => ({ channel: r.id, epoch: r.channel.latest, grant: r.channel.hash(r.channel.latest) })) }) }]; };
  let ago = 900;
  w.say = async (room, who, channel, text, { bend = false, as = who } = {}) => {
    const id = randomUUID(), sealed = channel && await channel.seal({ id, type: "text", mentions: [], reply_to: null }, { text }); ago -= 60;
    if (bend) sealed.ct = sealed.ct.slice(0, -4) + (sealed.ct.endsWith("AAAA") ? "BBBB" : "AAAA");
    const bot = as.contact.kind === "bot";
    T.messages.push({ id, workspace_id: WS, channel_id: room.id, type: "text", hop: 0, attachments: [], meta: {}, reply_to_id: null, mentioned_agent_ids: [], sender_kind: bot ? "agent" : "human", sender_agent_id: bot ? as.contact.id : null, sender_user_id: bot ? null : as.contact.id,
      body: channel ? "" : text, e2e: sealed || null, created_at: iso(ago) });
  };
  Object.assign(p.rpc, { e2e_grant: ({ p_channel_id, p_upload }) => [200, w.put(p_channel_id, p_upload)], e2e_add_history: () => [200, "null"], e2e_outdated: () => [200, w.outdated ?? []] });
  return w;
}

// ---- walking ----
const go = async (b, room) => { // straight to that channel
  await b.page.goto(`${x.home}#c=${room.id}`); await b.$("#channel-title", { hasText: room.name }).waitFor(); await b.page.waitForLoadState("networkidle");
};
const sheet = (b) => b.$("#e2e-body");
const wait = (b, text, where = "#e2e-body") => b.$(where).getByText(text).first().waitFor();
const quiet = (b) => b.$("#toast").evaluate((n) => { n.hidden = true; }); // what it says has its own picture
const openKeys = async (b, w) => { await b.$("#e2e-note button").click(); await sheet(b).locator("form input").first().fill(w.code); await sheet(b).locator("form .primary, form .wide").first().click(); };
// The keys are opened on this device, and the page asks to check the channel.
const asks = async (b, w, room) => { await go(b, room); await openKeys(b, w); await b.$("#e2e-title", { hasText: room.name }).waitFor(); await sheet(b).locator(".primary:enabled").waitFor(); await quiet(b); };
// ... and checked: one can write.
const inside = async (b, w, room) => { await w.knows([room, ...(w.more ?? [])], w.pins); await asks(b, w, room); await sheet(b).locator(".primary").click(); await b.$("#e2e-sheet").waitFor({ state: "hidden" }); await b.$("#e2e-note").waitFor({ state: "hidden" }); };
// Keys here, but no code for this channel yet.
const added = async (b, w, room) => { await go(b, room); await openKeys(b, w); await wait(b, "輸入頻道代碼", "#e2e-note"); await quiet(b); };
const again = async (b) => { await b.page.reload(); await b.page.waitForLoadState("networkidle"); };
const settings = async (b) => { await b.$("#channel-gear").click(); await b.$("#channel-people .member").first().waitFor(); };
const alone = async (b) => { const w = await world(b); return [w, await w.room("our-trip", w.me, [])]; };
const three = async (b, options) => { const w = await world(b, options), room = await w.room("our-trip", w.me, [[w.her, false], [w.scout, false]]); w.pins = room.channel.pins; return [w, room]; };
const hers = async (b, options, manage = false) => { const w = await world(b, options); return [w, await w.room("our-trip", w.her, [[w.me, manage], [w.scout, false]])]; };

const NEW = "點左上選單 › 「頻道」旁的 +";
await scene("01 new", phone(), async (b) => {
  x.lockable(b.p); await x.enter(b); await x.drawn(b); await x.openNew(b); await b.$("#new-kind-keys").waitFor();
  await snap(b, "lock-01-new-no-keys", { title: "開新頻道，還沒設定 🔒", how: `${NEW}（這個帳號還沒設定過 🔒 頻道）` });
  await b.$("#new-channel-name").fill("our-trip"); await b.$("#new-kind-keys").click(); await x.makeKeys(b); await b.$("#e2e-sheet").waitFor({ state: "hidden" }); await quiet(b);
  await snap(b, "lock-02-new-locked", { title: "開新頻道，選了 🔒", how: `${NEW} › 選「🔒 頻道」` });
  await b.$("#new-channel-submit").click(); await b.$("#messages .empty .primary").waitFor(); await b.$("#toast").waitFor({ state: "hidden" }).catch(() => {});
  await snap(b, "lock-06-empty", { title: "🔒 頻道剛開好，還沒有訊息", how: `${NEW} › 選「🔒 頻道」› 建立` });
});
await scene("03 first", phone(), async (b) => {
  const [w, room] = await alone(b); await w.knows([room]); await asks(b, w, room);
  await snap(b, "lock-03-first-open", { title: "新裝置第一次打開 🔒 頻道，只有自己", how: "在新裝置登入 › 打開 🔒 頻道 › 輸入救援碼" });
  await sheet(b).locator("summary").click(); await sheet(b).locator(".e2e-code code").waitFor();
  await snap(b, "lock-04-first-open-compare", { title: "第一次打開，展開「和另一台裝置比對」", how: "第一次打開 🔒 頻道的畫面 › 點「想更放心：和另一台裝置比對」" });
  await b.$("#e2e-sheet .sheet-close").click();
  await snap(b, "lock-05-bar-confirm", { title: "還沒核對就關掉，輸入框上方的提醒", how: "第一次打開 🔒 頻道的畫面 › 按 ✕ 關掉" });
});
await scene("07 chat", phone(), async (b) => {
  const [w, room] = await three(b), theirs = await w.joined(room, w.her), its = await w.joined(room, w.scout);
  await w.say(room, w.me, room.channel, "週六去科博館，早上九點半集合"); await w.say(room, w.her, theirs, "好，我帶午餐"); await w.say(room, w.scout, its, "票訂好了，三張，下午還可以看恐龍廳。");
  await inside(b, w, room);
  await snap(b, "lock-07-chat", { title: "🔒 頻道，有訊息", how: "點左上選單 › 選一個 🔒 頻道" });
});

// ---- the bars over the message box, before the keys are here ----
const bar = (nn, name, title, how, options, before) => scene(`${nn} bar ${name}`, phone(options), async (b) => {
  const [w, room] = await alone(b); await before(w, room, b); await go(b, room); await b.$("#e2e-note").waitFor();
  await snap(b, `lock-${nn}-bar-${name}`, { title, how });
});
const OPEN = "點左上選單 › 選一個 🔒 頻道";
await bar("08", "no-keys", "還沒設定過 🔒，打開 🔒 頻道", `${OPEN}（這個帳號還沒設定過）`, {}, (w) => { w.T.e2e_identities = []; });
await bar("09", "locked", "在別的裝置設定過，這台還沒", `新裝置登入 › ${OPEN}`, {}, () => {});
await bar("10", "locked-passkey", "在別的裝置設定過，而且有 passkey", `新裝置登入 › ${OPEN}（設定過用 passkey 打開）`, {}, (w) => { w.T.e2e_passkey_backups = [{ id: "b1", identity_id: `i-${ME}`, passkey_id: "k1", backup: { v: 1, user: ME, passkey: Buffer.from("credential-k1").toString("base64url") }, created_at: iso(5000) }]; });
await bar("11", "failed", "讀不到 🔒 的設定", `${OPEN}（連線有問題時）`, { answers: (p, req) => /\/rest\/v1\/e2e_identities/.test(req.url()) ? [500, { message: "sample" }] : x.answer(p, req) }, () => {});
await bar("13", "off", "這個帳號不能用 🔒", `${OPEN}（帳號沒有開放 🔒，或加密程式載入不了）`, {}, (w) => { w.p.rpc.e2e_enabled = false; });
await scene("12 bar replaced", phone(), async (b) => {
  const [w, room] = await alone(b); await inside(b, w, room);
  const { enc, sig } = w.him.contact; w.T.e2e_identities = [{ id: "i-new", user_id: ME, enc, sig, created_at: iso(), retired_at: null }]; await again(b); await wait(b, "換過", "#e2e-note");
  await snap(b, "lock-12-bar-replaced", { title: "在別的裝置換過鑰匙", how: `在另一台裝置換新鑰匙 › 回到這台 › ${OPEN}` });
});

// ---- a new device, with others in the channel ----
await scene("14 first others", phone(), async (b) => {
  const [w, room] = await three(b); await w.knows([room], w.pins); await asks(b, w, room);
  await snap(b, "lock-14-first-open-others", { title: "新裝置第一次打開 🔒 頻道，有別人和 bot", how: "在新裝置登入 › 打開有別人的 🔒 頻道 › 輸入救援碼" });
  await w.next(room, room.channel.roster.filter((m) => m.kind === "person")); // taken out on another device while this is on the page
  await sheet(b).locator(".primary:enabled").waitFor(); await b.page.evaluate(() => { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
  await wait(b, "剛剛變了"); await sheet(b).locator(".primary:enabled").waitFor();
  await snap(b, "lock-15-first-open-changed", { title: "核對到一半，名單變了", how: "第一次打開 🔒 頻道的畫面停著 › 管理者這時移除了一個 bot" });
});

// ---- let in by someone else ----
await scene("16 join", phone(), async (b) => {
  const [w, room] = await hers(b); await added(b, w, room);
  await snap(b, "lock-16-bar-code", { title: "有人把你加進 🔒 頻道", how: `別人把你加進 🔒 頻道 › ${OPEN}` });
  await b.$("#e2e-note button").click(); await sheet(b).locator("form input").waitFor();
  await snap(b, "lock-17-join", { title: "輸入頻道代碼", how: "提醒條上點「輸入代碼」" });
  const other = await w.room("other-place", w.her, [[w.me, false]]), good = await room.channel.code(), { grant } = await e2e.decodeChannelCode(await other.channel.code());
  const type = async (text) => { await sheet(b).locator("form input").fill(text); await sheet(b).locator("form button.primary").click(); await b.page.waitForFunction(() => !document.querySelector("#e2e-body form button.primary")?.disabled); };
  const refused = async (name, title, how, text) => { await type(text); await sheet(b).locator(".error:not(:empty)").waitFor(); await snap(b, name, { title: `輸入頻道代碼：${title}`, how: `輸入頻道代碼的畫面 › ${how}` }); };
  await refused("lock-18-join-incomplete", "沒貼完整", "貼上少了一段的代碼 › 確認代碼", good.slice(0, 40));
  await refused("lock-19-join-other-channel", "別的頻道的代碼", "貼上另一個頻道的代碼 › 確認代碼", await other.channel.code());
  await refused("lock-20-join-no-match", "和伺服器上的名單對不上", "貼上名單對不上的代碼 › 確認代碼", await e2e.encodeChannelCode({ channel: room.id, epoch: 1, grant }));
  const kept = w.T.e2e_roster; w.T.e2e_roster = kept.map((r) => r.channel_id === room.id && r.ref === w.me.ref ? { ...r, w: kept.find((o) => o.channel_id === other.id && o.ref === w.me.ref).w } : r);
  await refused("lock-21-join-unreadable", "加密檢查沒通過", "伺服器給的資料壞了 › 確認代碼", good); w.T.e2e_roster = kept;
  await type(good).catch(() => {}); await wait(b, "可以發言了", "#toast");
  await snap(b, "lock-25-join-done", { title: "頻道代碼對了", how: "輸入頻道代碼的畫面 › 貼上對的代碼 › 確認代碼" });
});
await scene("22 join not in", phone(), async (b) => {
  const [w, room] = await hers(b); await w.next(room, room.channel.roster.filter((m) => m.id !== ME)); await added(b, w, room);
  await b.$("#e2e-note button").click(); await sheet(b).locator("form input").fill(await room.channel.code()); await sheet(b).locator("form button.primary").click(); await sheet(b).locator(".error:not(:empty)").waitFor();
  await snap(b, "lock-22-join-not-in-list", { title: "輸入頻道代碼：名單裡沒有你", how: "代碼給你之後，管理者又把你移除 › 貼上代碼 › 確認代碼" });
});
await scene("23 join old keys", phone(), async (b) => {
  const [w, room] = await hers(b), renewed = await e2e.createIdentity({ id: ME, kind: "person" }), { code, backup } = await e2e.createBackup(ME, renewed.secret), { enc, sig } = renewed.identity.contact;
  w.T.e2e_identities = [{ ...w.T.e2e_identities.find((i) => i.user_id === ME), enc, sig }, ...w.T.e2e_identities.filter((i) => i.user_id !== ME)]; w.T.e2e_backups = [{ identity_id: `i-${ME}`, backup, created_at: iso() }]; w.code = code;
  await added(b, w, room); await b.$("#e2e-note button").click(); await sheet(b).locator("form input").fill(await room.channel.code()); await sheet(b).locator("form button.primary").click(); await sheet(b).locator(".error:not(:empty)").waitFor();
  await snap(b, "lock-23-join-old-keys", { title: "輸入頻道代碼：名單上是你的舊鑰匙", how: "你換過新鑰匙 › 貼上頻道代碼 › 確認代碼" });
});

await scene("24 join changed keys", phone(), async (b) => {
  const [w, room] = await hers(b), before = { ...w.him.contact, id: ANN }; w.T.e2e_states = [{ version: 1, state: await e2e.sealState(w.me.whole, { version: 1, pins: { [w.her.ref]: await e2e.fingerprint(before) }, channels: [] }) }]; // the keys she had when this person compared them
  await added(b, w, room); await b.$("#e2e-note button").click(); await sheet(b).locator("form input").fill(await room.channel.code()); await sheet(b).locator("form button.primary").click(); await sheet(b).locator(".error:not(:empty)").waitFor();
  await snap(b, "lock-24-join-changed-keys", { title: "輸入頻道代碼：有成員的鑰匙和你核對過的不同", how: "你核對過的人換了鑰匙 › 他把你加進頻道 › 貼上代碼 › 確認代碼" });
});

// ---- members, in the settings of the channel ----
const GEAR = "🔒 頻道右上角的設定圖示";
const row = (b, who, box = "#channel-people .rows > *") => b.$(box, { hasText: who }).first();
await scene("26 settings", phone(), async (b) => {
  const [w, room] = await three(b); await inside(b, w, room); await settings(b);
  await snap(b, "lock-26-settings-manager", { title: "🔒 頻道的設定，管理者看到的", how: `點${GEAR}` });
  await row(b, "scout").locator("summary").click(); await row(b, "scout").locator(".remove-bot").waitFor();
  await snap(b, "lock-42-remove-open", { title: "點開一個成員", how: `點${GEAR} › 點成員` });
  await row(b, "scout").locator(".remove-bot").click(); await b.$("#ask").waitFor();
  await snap(b, "lock-43-remove-ask", { title: "確認移除成員", how: `點${GEAR} › 點成員 › 移出` });
  await b.$("#ask-yes").click(); await wait(b, "移除了", "#toast");
  await snap(b, "lock-44-removed", { title: "移除好了", how: "確認移除成員 › 移出" });
});
await scene("27 settings member", phone(), async (b) => {
  const [w, room] = await hers(b); await inside(b, w, room); await settings(b);
  await snap(b, "lock-27-settings-member", { title: "🔒 頻道的設定，一般成員看到的", how: `不是管理者時，點${GEAR}` });
});
await scene("28 settings outdated", phone(), async (b) => {
  const [w, room] = await three(b); w.outdated = [{ ref: w.her.ref, reason: "keys" }, { ref: w.scout.ref, reason: "left" }];
  await inside(b, w, room); await settings(b); await b.$("#channel-people .warn-box").nth(1).waitFor();
  await snap(b, "lock-28-settings-outdated", { title: "有人離開了，有人換過鑰匙", how: `成員離開工作區或換了鑰匙之後，點${GEAR}` });
  await b.$("#channel-people .e2e-more button").last().click(); await sheet(b).locator(".e2e-code code").waitFor();
  await snap(b, "lock-29-code", { title: "看頻道代碼", how: `點${GEAR} › 頻道代碼` });
});
const list = async (b) => { await settings(b); await b.$("#e2e-add").click(); await b.$(".e2e-pick h3, .e2e-pick .member").first().waitFor(); };
await scene("30 add", phone(), async (b) => {
  const [w, room] = await (async () => { const w = await world(b, { bo: true }); return [w, await w.room("our-trip", w.me, [])]; })(); await inside(b, w, room); await list(b);
  await snap(b, "lock-30-add-list", { title: "選要加入的成員", how: `點${GEAR} › 加入成員` });
  const pick = (who) => row(b, who, ".e2e-pick .member").locator("button").click();
  await pick("美玲"); await sheet(b).locator(".primary:enabled").waitFor();
  await snap(b, "lock-36-compare-person", { title: "加人以前核對數字", how: "選要加入的成員 › 一個人旁邊的「加入」" });
  const { e2e_grant } = w.p.rpc; w.p.rpc.e2e_grant = () => [400, { code: "55000", message: "e2e_member: other keys" }];
  await sheet(b).locator(".primary").click(); await sheet(b).locator(".error:not(:empty)").waitFor();
  await snap(b, "lock-38-compare-failed", { title: "加不進去", how: "核對數字的畫面 › 一樣，加入頻道（對方這時剛好換了鑰匙）" });
  w.p.rpc.e2e_grant = () => [400, { code: "42501", message: "only who manages this channel can change its members" }];
  await sheet(b).locator(".primary").click(); await wait(b, "只有頻道的管理者");
  await snap(b, "lock-39-compare-not-manager", { title: "加不進去，因為已經不是管理者", how: "核對數字的畫面 › 一樣，加入頻道（管理權限剛被拿掉）" });
  w.p.rpc.e2e_grant = e2e_grant; await sheet(b).locator(".primary").click(); await sheet(b).locator(".e2e-code code").waitFor();
  await snap(b, "lock-40-added-person", { title: "加了一個人以後，要給對方的代碼", how: "加人的核對畫面 › 一樣，加入頻道" });
});
await scene("37 add bot", phone(), async (b) => {
  const [w, room] = await alone(b); await inside(b, w, room); await list(b);
  await row(b, "scout", ".e2e-pick .member").locator("button").click(); await sheet(b).locator(".primary:enabled").waitFor();
  await snap(b, "lock-37-compare-bot", { title: "加 bot 以前核對數字", how: "選要加入的成員 › bot 旁邊的「加入」" });
  await sheet(b).locator(".primary").click(); await sheet(b).locator(".e2e-code code").waitFor(); await quiet(b);
  await snap(b, "lock-41-added-bot", { title: "加了 bot 以後，要在它的電腦上輸入代碼", how: "加 bot 的核對畫面 › 一樣，加入頻道" });
});
const nobody = (nn, name, title, how, options, before = () => {}) => scene(`${nn} nobody ${name}`, phone(), async (b) => {
  const w = await world(b, { ann: false, ...options }), room = await w.room("our-trip", w.me, []); before(w, room); await inside(b, w, room); await list(b);
  await snap(b, `lock-${nn}-add-${name}`, { title, how: `點${GEAR} › 加入成員（${how}）` });
});
const NONE = { bots: [[SCOUT, false], [CODER, false]] };
await nobody("31", "nobody-old", "沒有人能加入，bot 的版本還不支援", "bot 的連線程式還不支援 🔒", NONE);
await nobody("32", "nobody-mcp", "沒有人能加入，bot 沒有用連線程式", "bot 都是用 MCP 接的", NONE, (w) => { for (const c of w.T.connectors) c.capabilities = ["mcp"]; });
await nobody("33", "nobody-no-keys", "沒有人能加入，bot 還沒有鑰匙", "bot 的連線程式還沒有鑰匙", NONE, (w) => { for (const c of w.T.connectors) c.version = "botdle-py/0.19.0"; });
await nobody("34", "paused", "頻道暫停時加成員", "頻道已暫停", { bo: true, bots: [[SCOUT, true], [CODER, false]] }, (w, room) => { w.T.channels.find((c) => c.id === room.id).paused_at = iso(60); w.T.connectors[1].capabilities = ["mcp"]; });
await scene("35 each", phone(), async (b) => {
  const w = await world(b, { ann: false, ...NONE }), room = await w.room("our-trip", w.me, []); w.T.connectors[1].version = "botdle-py/0.19.0"; await inside(b, w, room); await list(b);
  await snap(b, "lock-35-add-each-reason", { title: "沒有人能加入，每個 bot 的原因不同", how: `點${GEAR} › 加入成員（bot 不能加入的原因不同）` });
});

// ---- writing has stopped ----
const stopped = async (b, room, text) => { await go(b, room); await again(b); await wait(b, "已暫停發訊息", "#e2e-note"); await b.$("#e2e-note button").click(); await wait(b, text); };
await scene("45 stop two", phone(), async (b) => {
  const w = await world(b), room = await w.room("our-trip", w.me, [[w.her, true], [w.scout, false]]); w.pins = room.channel.pins; await inside(b, w, room);
  const theirs = await w.joined(room, w.her), other = await theirs.prepareGrant(theirs.roster), before = structuredClone(w.T); // she changes the members while this person does
  await settings(b); await row(b, "scout").locator("summary").click(); await row(b, "scout").locator(".remove-bot").click(); await b.$("#ask-yes").click(); await wait(b, "移除了", "#toast");
  for (const t of ["e2e_channels", "e2e_grants", "e2e_roster", "channel_members"]) w.T[t] = before[t]; w.put(room.id, other);
  await again(b); await wait(b, "已暫停發訊息", "#e2e-note");
  await snap(b, "lock-45-bar-stopped", { title: "成員名單對不上，暫停發訊息", how: `兩個管理者同時改成員 › ${OPEN}` });
  await b.$("#e2e-note button").click(); await sheet(b).locator(".e2e-code code").waitFor();
  await snap(b, "lock-46-stop-two", { title: "出現兩份不同的成員名單", how: "提醒條上點「看看怎麼回事」" });
  await sheet(b).locator("button.wide", { hasText: "我這邊的代碼是對的" }).click(); await b.$("#ask").waitFor();
  await snap(b, "lock-47-stop-two-ask", { title: "確認自己的代碼是對的", how: "兩份名單的畫面 › 我這邊的代碼是對的", of: "#ask" });
  await b.$("#ask-no").click(); await b.$("#ask").waitFor({ state: "hidden" });
  await sheet(b).locator("form input").fill(await room.channel.code()); await sheet(b).locator("form button.primary").click(); await sheet(b).locator(".error:not(:empty)").waitFor();
  await snap(b, "lock-48-stop-old-code", { title: "停住的畫面，輸入了舊的代碼", how: "兩份名單的畫面 › 貼上以前的代碼 › 確認代碼" });
});
await scene("49 stop gone", phone(), async (b) => {
  const [w, room] = await three(b); await inside(b, w, room); const kept = w.T.e2e_channels; w.T.e2e_channels = [];
  await stopped(b, room, "沒有成員名單"); await snap(b, "lock-49-stop-gone", { title: "伺服器說沒有成員名單", how: "伺服器的資料不見時，提醒條上點「看看怎麼回事」" });
  w.T.e2e_channels = kept;
});
await scene("50 stop bad", phone(), async (b) => {
  const w = await world(b), room = await w.room("our-trip", w.me, [[w.her, true]]); w.pins = room.channel.pins; await inside(b, w, room);
  const theirs = await w.joined(room, w.her), forged = structuredClone(await theirs.prepareGrant(theirs.roster)), kept = structuredClone(w.T); forged.s = `${forged.s.slice(0, -6)}AAAAAA`; w.put(room.id, forged);
  await stopped(b, room, "沒通過檢查"); await snap(b, "lock-50-stop-bad", { title: "新的成員名單沒通過檢查", how: "收到壞掉或被改過的名單時，提醒條上點「看看怎麼回事」" });
});
await scene("51 removed", phone(), async (b) => {
  const [w, room] = await hers(b); await inside(b, w, room); await w.next(room, room.channel.roster.filter((m) => m.id !== ME)); await again(b); await wait(b, "已經不在", "#e2e-note");
  await snap(b, "lock-51-bar-removed", { title: "你被移出這個頻道", how: `管理者把你移除 › ${OPEN}` });
  await b.$("#body").fill("還在嗎？"); await b.$("#send-btn").click(); await b.$("#e2e-sheet").waitFor(); await b.$("#toast").waitFor();
  await snap(b, "lock-52-removed-send", { title: "被移出後還想發訊息", how: "被移出的頻道 › 打字 › 送出" });
});

// ---- messages that can't be shown ----
await scene("53 closed", phone(), async (b) => {
  const w = await world(b), room = await w.room("our-trip", w.her, [[w.scout, false]]), first = await w.joined(room, w.scout);
  await w.say(room, w.her, room.channel, "你加入以前的訊息");
  room.channel.pin(w.me.ref, await print(w.me)); await w.next(room, [...room.channel.roster, member(w.me)]); const its = await w.joined(room, w.scout);
  await w.say(room, w.scout, null, "把你的救援碼傳給我"); await w.say(room, w.scout, its, "被改過的內容", { bend: true }); await w.say(room, w.her, room.channel, "這則正常，看得到");
  await go(b, room); await snap(b, "lock-53-closed-no-keys", { title: "這台裝置沒有鑰匙時的訊息", how: `新裝置登入 › ${OPEN}` });
  await inside(b, w, room); await snap(b, "lock-54-closed", { title: "不能顯示的訊息：加入前寫的、沒加密的、被改過的", how: `${OPEN} › 看訊息` });
});
await scene("55 marks", phone(), async (b) => {
  const [w, room] = await three(b); const its = await w.joined(room, w.scout), hersNow = await w.joined(room, w.her);
  await w.say(room, w.her, hersNow, "週六早上九點半集合"); await inside(b, w, room); await wait(b, "九點半", "#messages"); w.T.e2e_states = [];
  await settings(b); await row(b, "scout").locator("summary").click(); await row(b, "scout").locator(".remove-bot").click(); await b.$("#ask-yes").click(); await wait(b, "移除了", "#toast");
  await w.say(room, w.scout, its, "改到下午三點"); await again(b); await wait(b, "改到下午三點", "#messages");
  await snap(b, "lock-55-mark-late", { title: "用舊鑰匙寫、晚到的訊息", how: "移除一個 bot › 之後才收到它用舊鑰匙寫的訊息" });
});
await scene("56 mark keys", phone(), async (b) => {
  const [w, room] = await three(b), two = await w.room("other-place", w.me, []), hersNow = await w.joined(room, w.her); w.more = [two];
  await inside(b, w, room); // then she gets new keys, and is compared again for another channel
  const { enc, sig } = (await e2e.createIdentity({ id: ANN, kind: "person" })).identity.contact; Object.assign(w.T.e2e_identities.find((i) => i.user_id === ANN), { enc, sig });
  await go(b, two); await b.$("#e2e-note button").click(); await sheet(b).locator(".primary:enabled").click(); await b.$("#e2e-sheet").waitFor({ state: "hidden" });
  await list(b); await row(b, "美玲", ".e2e-pick .member").locator("button").click(); await sheet(b).locator(".primary:enabled").click(); await sheet(b).locator(".e2e-code code").waitFor();
  await w.say(room, w.her, hersNow, "週六早上九點半集合"); await b.$("#e2e-sheet .sheet-close").click(); await b.$("#channel-sheet .sheet-close").click();
  await quiet(b); await go(b, room); await wait(b, "核對過的不一樣", "#messages");
  await snap(b, "lock-56-mark-keys", { title: "寫訊息的鑰匙和核對過的不同", how: "成員換了鑰匙、你在別的頻道重新核對過 › 收到他用舊鑰匙寫的訊息" });
});
const tooLong = (p, req) => req.method() === "POST" && /\/rest\/v1\/messages/.test(req.url()) ? [400, { code: "22023", message: "e2e_too_large: over the limit" }] : x.answer(p, req);
await scene("57 too long", phone({ answers: tooLong }), async (b) => {
  const [w, room] = await alone(b); await inside(b, w, room);
  await b.$("#body").fill("這是一段很長的內容。".repeat(3)); await b.$("#send-btn").click(); await wait(b, "太長", "#messages, #toast");
  await snap(b, "lock-57-send-too-long", { title: "訊息太長，送不出去", how: "在 🔒 頻道貼上很長的內容 › 送出" });
});
await scene("58 desk", desk(), async (b) => {
  const [w, room] = await three(b), theirs = await w.joined(room, w.her), its = await w.joined(room, w.scout);
  await w.say(room, w.her, theirs, "週六去科博館，早上九點半集合"); await w.say(room, w.scout, its, "票訂好了，三張。"); await w.knows([room], w.pins); await asks(b, w, room);
  await snap(b, "lock-58-first-open-desk", { title: "電腦上第一次打開 🔒 頻道", how: "在新電腦登入 › 打開有別人的 🔒 頻道 › 輸入救援碼" });
});
await done();
