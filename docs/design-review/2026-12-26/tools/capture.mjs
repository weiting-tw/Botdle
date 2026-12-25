// 目前畫面的截圖：真的網頁程式、假的伺服器和假資料（sample.mjs）。什麼都不會連到外面。
//   node docs/design-review/2026-12-26/tools/capture.mjs [只拍這個名字開頭的]
// 需要 playwright、Chromium、cwebp 和一套繁中字型。結果在 ../screens/，每張都先等畫面和圖片載完。
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { server, origin, home } from "../../../../web/tests/site.mjs";
import { SUPABASE_URL } from "../../../../web/config.js";
import { ME, NOW, tables, hub, rpc } from "./sample.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const out = fileURLToPath(new URL("../screens/", import.meta.url)), only = process.argv[2] ?? "";
mkdirSync(out, { recursive: true });
const user = { id: ME, aud: "authenticated", role: "authenticated", email: "an@example.com", app_metadata: {}, user_metadata: {}, identities: [], created_at: "2026-10-01T00:00:00Z" };
const b64 = (x) => Buffer.from(JSON.stringify(x)).toString("base64url"), expires_at = Math.floor(NOW / 1000) + 3600;
const session = { access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: ME, role: "authenticated", exp: expires_at })}.c2FtcGxl`, token_type: "bearer", expires_in: 3600, expires_at, refresh_token: "sample", user };

function answer(req) {
  const url = new URL(req.url()), path = url.pathname;
  if (path.startsWith("/functions/v1/api/")) return hub[path.slice(17)]?.(req.postDataJSON() ?? {}) ?? {};
  if (path.startsWith("/auth/v1/")) return path.endsWith("/user") ? user : session;
  if (path.startsWith("/storage/")) return picture;
  if (path.startsWith("/rest/v1/rpc/")) return rpc[path.slice(13)]?.(req.postDataJSON() ?? {}) ?? [];
  const rows = tables[path.slice(9)];
  if (!rows) { console.log("沒有假資料：", path); return []; }
  const kept = rows.filter((r) => [...url.searchParams].every(([k, v]) => !(k in r) || !/^(eq|in)\./.test(v) || (v.startsWith("eq.") ? v === `eq.${r[k]}` : v.slice(4, -1).split(",").includes(String(r[k])))));
  const keys = (url.searchParams.get("order") ?? "").split(",").filter(Boolean).map((k) => k.split("."));
  return keys.length ? kept.toSorted((a, b) => { for (const [by, way] of keys) if (a[by] !== b[by]) return (a[by] < b[by] ? -1 : 1) * (way === "desc" ? -1 : 1); return 0; }) : kept;
}
const browser = await chromium.launch({ env: { ...process.env, LANGUAGE: "zh_TW" }, args: ["--lang=zh-TW"] }); // 日期欄的格式跟著瀏覽器
// 訊息裡附的那張圖：兩個首頁並排的草圖
const sketch = await browser.newPage({ viewport: { width: 960, height: 540 } });
await sketch.setContent(`<style>body{margin:0;height:540px;display:flex;gap:40px;padding:36px;box-sizing:border-box;background:#e8eef5;font:600 24px sans-serif;color:#182026}div{flex:1;background:#fff;border-radius:14px;padding:26px}i{display:block;border-radius:8px;background:#d9e2ec;margin-top:18px}</style>
<div>現在<i style="height:26px"></i><i style="height:26px;width:80%"></i><i style="height:26px;width:60%"></i><i style="height:190px"></i><i style="height:40px;width:40%"></i></div><div>建議<i style="height:34px;width:70%"></i><i style="height:50px;width:52%;background:#3a4fe0"></i><i style="height:240px"></i></div>`);
const picture = await sketch.screenshot(); await sketch.close();
async function open(size, mode) {
  const phone = size === "phone";
  const context = await browser.newContext({ locale: "zh-TW", timezoneId: "Asia/Taipei", reducedMotion: "reduce", viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone, storageState: { cookies: [], origins: [{ origin, localStorage: [
    { name: "botdle.guide.u1", value: "off" }, { name: "botdle.mode", value: mode }, { name: "botdle.lang", value: "zh-Hant" }, { name: `sb-${new URL(SUPABASE_URL).host.split(".")[0]}-auth-token`, value: JSON.stringify(session) }] }] } });
  context.setDefaultTimeout(8000);
  await context.clock.install({ time: NOW }); // 每次拍都是同一個下午
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log(`${size} ${mode} 網頁錯誤：`, e.message));
  await context.route((u) => u.origin !== origin && /^https?:$/.test(u.protocol), (route) => {
    const url = route.request().url(), headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*, authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "*" };
    if (url.includes("raw.githubusercontent.com")) return route.fulfill({ headers, body: 'VERSION = "botdle-py/0.12.0"\n' });
    if (!url.startsWith(SUPABASE_URL)) { console.log("擋下：", url); return route.abort(); }
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const got = answer(route.request());
    return route.fulfill({ headers: { ...headers, "Content-Type": Buffer.isBuffer(got) ? "image/png" : "application/json" }, body: Buffer.isBuffer(got) ? got : JSON.stringify(got) });
  });
  await context.routeWebSocket(/.*/, (ws) => ws.onMessage((text) => {
    const { topic, event, ref, payload } = JSON.parse(text);
    ws.send(JSON.stringify({ topic, ref, event: "phx_reply", payload: { status: "ok", response: event === "phx_join" ? { postgres_changes: payload.config.postgres_changes.map((c, i) => ({ ...c, id: i + 1 })) } : {} } }));
  }));
  return { page, context, phone, $: (...s) => page.locator(...s) };
}
const sheet = async ({ page, $ }, id) => { await $(`#${id}[open]`).waitFor(); await page.waitForLoadState("networkidle"); };
const side = async ({ $, phone }) => { if (phone) await $("#menu").click(); };
const enter = async (b, channel = "website") => {
  await b.page.goto(home); await b.$("#messages .msg").first().waitFor();
  await side(b); await b.$("#channels li button:not(.channel-more)", { hasText: channel }).click();
  await b.$("#messages .msg").first().waitFor(); await b.page.waitForLoadState("networkidle"); await b.page.waitForTimeout(300);
};
// 名字：怎麼走到那裡。scroll：設定頁除了看得到的那一屏，再拍一張整頁（看它有多長）。
const SCENES = {
  "01-main": async (b) => { await enter(b); await side(b); },
  "02-main-more": async (b) => { await enter(b); await side(b); await b.$("#more-fold").click(); },
  "03-channel": async (b) => { await enter(b); },
  "04-channel-long": async (b) => { await enter(b); await b.$(".fold-btn").first().click(); await b.page.evaluate(() => document.querySelector(".fold-btn[aria-expanded=true]").closest(".msg").scrollIntoView({ block: "start" })); },
  "05-channel-menu": async (b) => { await enter(b); await side(b); await b.$("#channels li.active .channel-more").click(); },
  "06-channel-settings": async (b) => { await enter(b); await b.$("#channel-gear").click(); await sheet(b, "channel-sheet"); await b.$("#channel-brief dl").waitFor(); return "#channel-panel"; },
  "07-bot-card": async (b) => { await enter(b); await b.$("#messages .name-btn", { hasText: "Coder" }).first().click(); await sheet(b, "bot-card"); await b.$("#bot-card-body .facts").waitFor(); },
  "08-bot-settings": async (b) => { await enter(b); await side(b); await b.$("#bots li", { hasText: "小幫手" }).click(); await sheet(b, "bot-sheet"); await b.$("#bot-body .guard").waitFor(); return "#bot-body"; },
  "09-me": async (b) => { await enter(b); await side(b); await b.$("#me").click(); await sheet(b, "me-sheet"); },
  "10-look": async (b) => { await enter(b); await side(b); await b.$("#more-fold").click(); await b.$("#look-open").click(); await sheet(b, "look-sheet"); },
  "11-workspace": async (b) => { await enter(b); await side(b); await b.$("#ws-open").click(); await sheet(b, "ws-sheet"); await b.$("#ws-people").waitFor(); return "#ws-body"; },
  "12-member": async (b) => { await enter(b); await side(b); await b.$("#ws-open").click(); await b.$("#ws-people details", { hasText: "怡君" }).locator("summary").click(); await b.page.waitForTimeout(200); },
  "13-add-bot": async (b) => { await enter(b); await side(b); await b.$("#add-open").click(); await sheet(b, "add-sheet"); },
  "14-add-bot-name": async (b) => { await enter(b); await side(b); await b.$("#add-open").click(); await b.$("#pick-code").click(); await b.$("#connect-name").fill("Designer"); },
  "15-add-bot-paste": async (b) => { await enter(b); await side(b); await b.$("#add-open").click(); await b.$("#pick-code").click(); await b.$("#connect-name").fill("Designer"); await b.$("#connect-submit").click(); await b.$("#connect-prompt").waitFor(); },
  "16-search": async (b) => { await enter(b); await b.$("#search-open").click(); await b.$("#search-text").fill("首頁"); await b.$("#search-results [role=option]").first().waitFor(); },
  "16-search-empty": async (b) => { await enter(b); await b.$("#search-open").click(); await b.$("#search-jumps [role=option]").first().waitFor(); },
  "17-audit": async (b) => { await enter(b); await side(b); await b.$("#more-fold").click(); await b.$("#audit-open").click(); await sheet(b, "audit-sheet"); await b.$("#audit-list li").first().waitFor(); },
  "18-plan": async (b) => { await enter(b); await side(b); await b.$("#plan-line button").click(); await sheet(b, "plan-sheet"); },
  "19-new-channel": async (b) => { await enter(b); await side(b); await b.$("#new-open").click(); await sheet(b, "new-sheet"); },
  "20-about": async (b) => { await b.page.goto(`${home}about/`); await b.page.evaluate(async () => { for (const i of document.images) i.loading = "eager"; await Promise.all([...document.images].filter((i) => i.src).map((i) => i.decode())); }); return "page"; },
};
// 一段文字有沒有掉字、圖有沒有破
const broken = (page) => page.evaluate(() => [...document.images].filter((i) => i.src && i.checkVisibility() && !(i.complete && i.naturalWidth)).map((i) => i.src));
const save = async (page, name, options = {}) => {
  const png = `${out}${name}.png`;
  await page.screenshot({ path: png, animations: "disabled", ...options });
  const tall = readFileSync(png).readUInt32BE(20) > 16000; // WebP 最高 16383 點
  execFileSync("cwebp", ["-quiet", "-q", "82", "-m", "4", ...(tall ? ["-resize", "0", "16000"] : []), png, "-o", `${out}${name}.webp`]); rmSync(png);
};
let failed = 0; const tall = {};
const jobs = Object.entries(SCENES).filter(([n]) => n.startsWith(only)).flatMap(([name, go]) => ["phone", "desktop"].flatMap((size) => ["light", "dark"].map((mode) => async () => {
  const b = await open(size, mode), called = `${name}-${size}-${mode}`;
  try {
    const long = await go(b);
    await b.page.waitForLoadState("networkidle"); await b.page.evaluate(() => document.fonts.ready); await b.page.waitForTimeout(400);
    const bad = await broken(b.page); if (bad.length) throw new Error(`破圖 ${bad}`);
    if (long === "page") { await save(b.page, called); await save(b.page, `${called}-full`, { fullPage: true }); tall[called] = await b.page.evaluate(() => document.documentElement.scrollHeight / innerHeight); }
    else {
      await save(b.page, called);
      if (long) { // 視窗拉高到整個設定頁都看得到
        const { all, seen } = await b.$(long).evaluate((n) => ({ all: n.scrollHeight, seen: n.clientHeight })); tall[called] = all / seen;
        await b.$("dialog[open]").evaluate((n) => { n.style.maxHeight = "none"; });
        await b.page.setViewportSize({ width: b.phone ? 390 : 1440, height: Math.ceil(all) + 240 }); await b.page.waitForTimeout(300);
        if (await b.$(long).evaluate((n) => n.scrollHeight > n.clientHeight + 1)) throw new Error("整頁版還有內容沒露出來");
        await save(b.page, `${called}-full`);
      }
    }
  } catch (e) { failed++; console.log("失敗", called, e.message.split("\n").slice(0, 4).join(" ")); }
  await b.context.close();
})));
await Promise.all(Array.from({ length: 4 }, async () => { while (jobs.length) await jobs.shift()(); }));
console.log("幾屏高：", Object.fromEntries(Object.entries(tall).filter(([k]) => k.endsWith("light")).map(([k, v]) => [k, +v.toFixed(1)])));
await browser.close(); server.close();
console.log(failed ? `${failed} 張失敗` : "全部拍好"); process.exitCode = failed ? 1 : 0;
