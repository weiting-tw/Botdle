// Files that the hub encrypts and keeps in Cloudflare R2, in a real browser: sent, shown, opened, played, downloaded and
// refused, under the page's own CSP. Needs the stack of flows.sh, which runs this too; MinIO stands in for R2, behind a
// second entrance to that stack that this starts and stops itself (supabase/tests/support/r2_stack.py).
//   SUPABASE_URL=http://127.0.0.1:25421 SUPABASE_ANON_KEY=<publishable key> node web/tests/files-r2.mjs [chromium|webkit]
// PROJECT=<name> is the stack's project (botdle-flows). SHOTS=<dir> keeps pictures. Not while something else uses the
// stack: files through its own entrance are refused meanwhile. Leaves its throwaway users in the scratch database.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as playwright from "playwright";
import { site, server, origin, home, png, check, results, until } from "./site.mjs";
import { SUPABASE_URL as HOSTED, SUPABASE_PUBLISHABLE_KEY as HOSTED_KEY, R2_FILES as HOSTED_R2 } from "../config.js";

const engine = process.argv[2] ?? "chromium", PROJECT = process.env.PROJECT ?? "botdle-flows", KEY = process.env.SUPABASE_ANON_KEY, SHOTS = process.env.SHOTS;
const stop = (why) => { console.log(why); process.exit(2); };
if (!["chromium", "webkit"].includes(engine)) stop("node files-r2.mjs [chromium|webkit]");
if (!KEY || !/^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(process.env.SUPABASE_URL ?? "")) stop("set SUPABASE_ANON_KEY, and SUPABASE_URL to a stack on this computer: this makes users and messages");
const stack = new URL(process.env.SUPABASE_URL).origin, started = Date.now(), run = `${started.toString(36)}${process.pid.toString(36)}`;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const sql = (q) => execFileSync("docker", ["exec", `supabase_db_${PROJECT}`, "psql", "-U", "postgres", "-d", "postgres", "-qtAX", "-v", "ON_ERROR_STOP=1", "-c", q], { encoding: "utf8" }).trim();

// ---- the second entrance ----
let r2 = null, bucket = null, stopping = false; // bucket: where the page finds R2, as in config.js
async function startR2() {
  r2 = spawn("python3", [fileURLToPath(new URL("../../supabase/tests/support/r2_stack.py", import.meta.url)), PROJECT], { stdio: ["ignore", "pipe", "inherit"] });
  r2.ended = new Promise((ok) => { r2.on("exit", ok); r2.on("error", ok); });
  let said = "";
  r2.stdout.on("data", (d) => { said += d; });
  const why = await Promise.race([until(() => said.includes("\n"), 180000).then((up) => up ? null : "it did not start in 3 minutes"), r2.ended.then((code) => `it ended: ${code}`)]);
  if (why || stopping) throw new Error(`r2_stack.py: ${why ?? "stopped"}`);
  const up = JSON.parse(said);
  bucket = up.R2_FILES;
  return up.SUPABASE_URL;
}
// Each new container brings a network interface, whose IPv6 address is ready a second or two later. At that moment Chromium
// drops what it is loading (ERR_NETWORK_CHANGED), so no page is opened before. Without IPv6 there is nothing to wait for.
const unready = () => {
  if (!existsSync("/proc/net/if_inet6")) return [];
  const ready = readFileSync("/proc/net/if_inet6", "utf8").trim().split("\n").map((l) => l.split(/\s+/)).filter((f) => !(parseInt(f[4], 16) & 0x40)).map((f) => f[5]); // 0x40: still tentative
  return readdirSync("/sys/class/net").filter((n) => n.startsWith("veth") && !ready.includes(n) && readFileSync(`/proc/sys/net/ipv6/conf/${n}/disable_ipv6`, "utf8").trim() === "0");
};
async function settled() {
  const from = Date.now(), first = unready().length;
  if (!await until(() => !unready().length, 10000)) throw new Error(`no IPv6 address yet: ${unready()}`);
  console.log(`     ${first} new network interfaces were not ready, all are after ${Date.now() - from} ms`);
}
// It takes the key out of use and removes its containers, also when it is still starting.
const stopR2 = async () => { if (r2) { r2.kill("SIGTERM"); return await r2.ended; } };

// ---- what is changed in the database for all, and put back at the end ----
const undo = [];
let puttingBack = null;
const putBack = () => puttingBack ??= (async () => {
  for (const q of undo.reverse()) try { sql(q); } catch (e) { check("the database is put back", false, e.message); }
  const code = await stopR2();
  if (r2) check("the second entrance ended by itself, and no key is in use any more", code === 0 && sql("select count(*) from private.file_keys") === "0", code);
})();

// ---- the page, pointed at one of the two entrances ----
let hub = stack;
const all = (text, find, replace, what) => { if (!text.includes(find)) throw new Error(`${what}: ${find} is not there`); return text.replaceAll(find, () => replace); };
site.change = (path, body) => {
  if (path === "index.html") return all(all(String(body), HOSTED, hub, path), HOSTED.replace("https:", "wss:"), hub.replace("http:", "ws:"), path);
  if (path === "config.js") return all(all(all(String(body), HOSTED, hub, path), HOSTED_KEY, KEY, path), `R2_FILES = "${HOSTED_R2}"`, 'R2_FILES = ""', path); // through the hub
  return body;
};
// For a page with this cookie: it gets files from R2 itself (files.js), as config.js and the CSP say it. By the server and not
// by the browser's routing: Chromium lets a page that it was handed that way reach no address of this machine.
site.answer = (path, req, res) => {
  const file = path.slice("/Botdle/".length);
  if (!/\bdirect=1\b/.test(req.headers.cookie ?? "") || !["index.html", "config.js"].includes(file)) return false;
  const body = site.change(file, readFileSync(join(site.root, file)));
  res.writeHead(200, { "Content-Type": file === "index.html" ? "text/html" : "text/javascript", "Cache-Control": "no-store" })
    .end(file === "index.html" ? all(body, "connect-src 'self'", `connect-src 'self' ${bucket}`, file) : all(body, 'R2_FILES = ""', `R2_FILES = "${bucket}"`, file));
  return true;
};
for (const path of ["index.html", "config.js"]) site.change(path, readFileSync(join(site.root, path)));

// ---- people, and the public API as they use it ----
async function api(who, method, path, body, at = hub) {
  const r = await fetch(at + path, { method, headers: { apikey: KEY, ...(who ? { Authorization: `Bearer ${who.access_token}` } : {}), "Content-Type": "application/json", Prefer: "return=representation" }, body: body && JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
// The session as supabase-js keeps it. This stack wants an address confirmed first; the mail for that, and signing in on
// the page itself, are in flows.mjs.
async function person(name) {
  const who = { email: `r2-${name}-${run}@example.test`, password: `r2-${run}` };
  await api(null, "POST", "/auth/v1/signup", who);
  sql(`update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()) where email = '${who.email}'`);
  return api(null, "POST", "/auth/v1/token?grant_type=password", who);
}

// ---- the browser ----
const tried = []; // the hosts a browser asked the proxy for: none should
const proxy = createServer((req, res) => { tried.push(req.url); res.writeHead(502).end(); });
proxy.on("connect", (req, socket) => { tried.push(req.url); socket.on("error", () => {}); socket.end("HTTP/1.1 502 no\r\n\r\n"); });
await new Promise((ok) => proxy.listen(0, "127.0.0.1", ok));
const browser = await playwright[engine].launch({ proxy: { server: `http://127.0.0.1:${proxy.address().port}`, bypass: "127.0.0.1,localhost,172.17.0.1" }, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
// Without its browser walk() goes no further.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, async () => { stopping = true; await browser.close(); await putBack(); process.exit(130); });
const REFUSED = "securitypolicyviolation", URLS = "/functions/v1/api/owner/attachments/urls", FILES = "/functions/v1/api/files/";
// WebKit on Linux says so about a word in index.html that only other browsers know, and goes on.
const NOISE = /^error: Viewport argument key "interactive-widget" not recognized and ignored\./;

// The page of a signed-in person, in a browser of its own, at the entrance that `hub` names.
const pages = [];
// direct: it gets files from R2 itself. cut: and can't reach R2.
async function open(name, who, ws, locale, { direct = false, cut = false } = {}) {
  const log = [], got = [], saved = [], kept = { [`sb-${new URL(hub).hostname.split(".")[0]}-auth-token`]: JSON.stringify(who), [`botdle.workspace.${who.user.id}`]: ws, [`botdle.guide.${who.user.id}`]: "off" };
  const context = await browser.newContext({ locale, reducedMotion: "reduce", viewport: { width: 1280, height: 900 }, storageState: { cookies: direct ? [{ name: "direct", value: "1", domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }] : [], origins: [{ origin, localStorage: Object.entries(kept).map(([name, value]) => ({ name, value })) }] } });
  context.setDefaultTimeout(15000);
  const note = (text) => { if (!NOISE.test(text)) log.push(text); };
  context.on("console", (m) => { if (m.type() === "error" || /content.security.policy|refused to/i.test(m.text())) note(`${m.type()}: ${m.text()} ${m.location().url}`); });
  context.on("weberror", (e) => note(`pageerror: ${String(e.error()?.stack ?? e.error())}`));
  await context.addInitScript((type) => addEventListener(type, (e) => console.error(`${type}: ${e.effectiveDirective} ${e.blockedURI}`), true), REFUSED);
  const at = hub;
  await context.route((url) => /^https?:$/.test(url.protocol) && ![origin, at, direct && new URL(bucket).origin].includes(url.origin), (route) => {
    const url = route.request().url();
    if (url.startsWith("https://raw.githubusercontent.com/weiting-tw/Botdle/")) return route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" }, body: 'VERSION = "botdle-py/0.12.0"\n' });
    note(`another host: ${url}`);
    return route.abort();
  });
  // Only at the stack's own entrance: the function there knows Storage by its name inside Docker, and signs links with that.
  if (at === stack) await context.route((url) => url.pathname === URLS, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    return route.fulfill({ response, body: (await response.text()).replaceAll("http://kong:8000", stack) });
  });
  if (cut) await context.route(`${bucket}**`, (route) => route.abort());
  context.on("response", (r) => got.push(r));
  context.on("page", (p) => p.on("download", (d) => saved.push(d))); // a download link opens a tab, which goes away again
  const page = await context.newPage();
  const b = { name, context, page, log, got, saved, direct: direct && !cut, $: (...s) => page.locator(...s) };
  b.said = (text) => b.$("#messages .msg:not(.out)").filter({ hasText: text });
  pages.push(b);
  await page.goto(home);
  await b.$("#app").waitFor();
  await until(async () => (await b.$("#channel-title").innerText()).startsWith("#"), 15000);
  return b;
}
async function close(b) {
  if (SHOTS) await b.page.screenshot({ path: join(SHOTS, `${engine}-r2-${b.name}.png`) }).catch((e) => console.log(`no picture: ${e.message}`));
  await b.context.close();
  pages.splice(pages.indexOf(b), 1);
}
async function send({ page, $ }, text, ...files) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), $("#attach-btn").click()]);
  await chooser.setFiles(files);
  await $("#body").fill(text);
  await $("#send-btn").click();
}
// The picture in a message, once it is drawn: its address and width.
const picture = async (b, text) => {
  const img = b.said(text).locator(".photo img");
  let seen = null;
  await until(async () => { seen = await img.count() === 1 && await img.isVisible() ? await img.evaluate((n) => ({ src: n.src, width: n.naturalWidth })) : null; return seen?.width; }, 15000);
  return seen;
};
const viewerPicture = async (b) => {
  let width = 0;
  await until(async () => { width = await b.$("#viewer-body .stage img").evaluateAll((n) => n[0]?.naturalWidth); return width; });
  return await b.$("#viewer").isVisible() && width;
};
const shut = async (b) => { await b.$("#viewer-close").click(); await b.$("#viewer").waitFor({ state: "hidden" }); };
const textFile = (name, text) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
const pictureFile = (name, w, h) => ({ name, mimeType: "image/png", buffer: png(w, h) });

// ---- a video of 30 seconds and 6 MB. Every frame is the same VP8 picture; what makes it big stands between them, so that
// a browser has to ask for the end of the file to show the end of the film.
const FRAME = "8AUAnQEqoABaAABHCIWFiIWEiAICAnWqA/gCBpoT4Iaqk13EOqpNdxDqqTXcQ6qk13EOqpNdxBgA/u3O3/7kA9kA9kA/hP//eAv7wF/eAv/u7wA=";
function film() { // WebM
  const box = (id, ...parts) => { // with its size in 8 bytes
    const data = Buffer.concat(parts.map((p) => typeof p === "string" ? Buffer.from(p) : typeof p === "number" ? num(p) : p)), size = Buffer.alloc(8);
    size.writeBigUInt64BE((1n << 56n) | BigInt(data.length));
    return Buffer.concat([Buffer.from(id, "hex"), size, data]);
  };
  const num = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
  const length = Buffer.alloc(8); length.writeDoubleBE(30000);
  const clusters = Array.from({ length: 30 }, (_, s) => Buffer.concat([box("1f43b675", box("e7", s * 1000), ...[0, 250, 500, 750].map((ms) =>
    box("a3", Buffer.from([0x81, ms >> 8, ms & 255, 0x80]), Buffer.from(FRAME, "base64")))), box("ec", Buffer.alloc(200000))]));
  const info = box("1549a966", box("2ad7b1", 1000000), box("4489", length), box("4d80", "test"), box("5741", "test"));
  const tracks = box("1654ae6b", box("ae", box("d7", 1), box("73c5", 1), box("83", 1), box("86", "V_VP8"), box("e0", box("b0", 160), box("ba", 90))));
  const cues = (from) => { let at = from; return box("1c53bb6b", ...clusters.map((c, s) => { const cue = box("bb", box("b3", s * 1000), box("b7", box("f7", 1), box("f1", at))); at += c.length; return cue; })); };
  const before = info.length + tracks.length + cues(0).length;
  return Buffer.concat([box("1a45dfa3", box("4286", 1), box("42f7", 1), box("42f2", 4), box("42f3", 8), box("4282", "webm"), box("4287", 2), box("4285", 2)),
    box("18538067", info, tracks, cues(before), ...clusters)]);
}
async function walk() {
  // ---- before any key ----
  if (sql("select count(*) from private.file_keys") !== "0") throw new Error(`a file key is there already: another r2_stack.py on ${PROJECT}, or what one left`);
  const [owner, member] = await Promise.all([person("owner"), person("member")]);
  const ws = (await api(owner, "POST", "/functions/v1/api/owner/bootstrap", {})).workspace.id;
  const [general] = await api(owner, "GET", `/rest/v1/channels?workspace_id=eq.${ws}&name=eq.general&select=id`);
  const { token } = await api(owner, "POST", "/functions/v1/api/owner/workspace-invites/create", { workspace_id: ws, role: "member", channel_ids: [general.id], max_uses: 1, valid_days: 1 });
  await api(member, "POST", "/functions/v1/api/owner/workspace-invites/accept", { token });
  const { connect_code } = await api(owner, "POST", "/functions/v1/api/owner/connect", { workspace_id: ws, handle: "painter", channel_ids: [general.id] });
  await api(null, "POST", "/functions/v1/api/v1/pair/token", { device_code: connect_code });
  const [bot] = await api(owner, "GET", `/rest/v1/agents?workspace_id=eq.${ws}&handle=eq.painter&select=id`);
  const messages = () => api(owner, "GET", `/rest/v1/messages?workspace_id=eq.${ws}&sender_kind=eq.human&select=body:body_text,attachments`);
  const inR2 = (path) => sql(`select count(*) from private.files where path = '${path}' and stored_at is not null`) === "1";
  const inStorage = (path) => sql(`select count(*) from storage.objects where name = '${path}'`) === "1";
  const pathOf = async (text) => (await messages()).find((m) => m.body === text)?.attachments[0]?.path;

  const early = await open("before", owner, ws, "zh-TW");
  await send(early, "from before", pictureFile("以前.png", 90, 60), textFile("以前.txt", "寫在換地方之前\n"));
  const was = await picture(early, "from before");
  check("before a key: a picture goes to Supabase Storage and shows", was?.width === 90 && was.src.startsWith(`${stack}/storage/v1/object/sign/`) && inStorage(await pathOf("from before")), was);
  await close(early);

  // ---- a key is in use ----
  hub = await startR2();
  await settled();
  console.log(`     the second entrance is up after ${Math.round((Date.now() - started) / 1000)} s`);
  // A bot's own picture is for some plans only.
  undo.push(`update private.plan_settings set enforce = ${sql("select enforce from private.plan_settings") === "t"}`, `delete from private.account_plans where user_id = '${owner.user.id}'`);
  sql(`update private.plan_settings set enforce = true; insert into private.account_plans (user_id, plan_id) values ('${owner.user.id}', 'pro')`);
  const { icon } = await api(owner, "POST", `/functions/v1/api/owner/agents/${bot.id}/icon`, { image: png(256, 256).toString("base64") });

  const [a, b] = await Promise.all([open("owner", owner, ws, "zh-TW"), open("member", member, ws, "en-US", { direct: true })]);
  const address = (src) => src?.startsWith(`${hub}${FILES}attachments/`), from = (p, src) => p.direct ? src?.startsWith("blob:") : address(src);

  // ---- from before ----
  const old = await picture(b, "from before");
  check("the picture from before a key still shows", old?.width === 90 && old.src.startsWith(`${hub}/storage/v1/object/sign/`), old);
  await b.said("from before").locator(".photo").click();
  check("and opens", await viewerPicture(b) === 90);
  await shut(b);
  await b.said("from before").locator(".file-main").click();
  check("and so does the text from before", await b.$("#viewer-body pre").innerText() === "寫在換地方之前\n");
  await shut(b);

  // ---- a bot's own picture ----
  for (const p of [a, b]) {
    const own = p.$('.face.own[data-bot="painter"] img').first();
    const drawn = await until(async () => await own.count() && await own.evaluate((n) => n.naturalWidth) === 256, 15000);
    check(`the bot's own picture shows on the ${p.name}'s page, from R2`, drawn && await own.isVisible() && icon.startsWith("r2/") && p.got.some((r) => r.url().startsWith(`${hub}${FILES}bot-icons/${icon.slice(3)}?`) && r.status() === 200), icon);
  }

  // ---- a picture ----
  await send(a, "a picture", pictureFile("照片.png", 120, 80));
  for (const p of [a, b]) {
    const seen = await picture(p, "a picture");
    check(`a picture shows on the ${p.name}'s page, ${p.direct ? "from R2" : "through the hub"}`, seen?.width === 120 && from(p, seen.src), seen);
  }
  const path = await pathOf("a picture");
  check("it is in R2 and not in Supabase Storage", inR2(path) && !inStorage(path), path);
  await b.said("a picture").locator(".photo").click();
  check("it opens in the viewer", await viewerPicture(b) === 120 && from(b, await b.$("#viewer-body .stage img").getAttribute("src")));
  await shut(b);

  // ---- a text ----
  const name = "會議記錄（十二月）.txt", text = "第一行：你好\nsecond line\n";
  await send(a, "a text", textFile(name, text));
  const card = b.said("a text").locator(".file-card");
  await card.locator(".file-main").click();
  check("a text opens in the preview", await b.$("#viewer-body pre").innerText() === text);
  await shut(b);
  await card.locator(".file-dl").click();
  const file = await until(() => b.saved[0], 15000);
  const bytes = file && readFileSync(await file.path());
  check("and is saved under its own name, byte for byte", file?.suggestedFilename() === name && bytes.equals(Buffer.from(text)), [file?.suggestedFilename(), String(bytes)]);

  // ---- a video ----
  const movie = film();
  await send(a, "a video", { name: "影片.webm", mimeType: "video/webm", buffer: movie });
  const through = a.said("a video").locator("video");
  await until(async () => await through.count() && await through.evaluate((v) => v.videoWidth && v.duration), 30000);
  check("a video shows through the hub", address(await through.getAttribute("src")) && Math.round(await through.evaluate((v) => v.duration)) === 30);
  const video = b.said("a video").locator("video");
  await video.waitFor({ timeout: 30000 });
  const state = () => video.evaluate((v) => ({ src: v.src, width: v.videoWidth, length: v.duration, at: v.currentTime, ready: v.readyState, seeking: v.seeking, error: v.error?.message }));
  await until(async () => { const s = await state(); return s.width && s.length; }); // webkit has the size first
  let now = await state();
  check("a video from R2 knows its size and length", now.src.startsWith(`${home}opened/`) && now.width === 160 && Math.round(now.length) === 30 && !now.error, now);
  await video.evaluate((v) => { v.muted = true; return v.play(); });
  const plays = await until(async () => (await state()).at > 0.5);
  await video.evaluate((v) => v.pause());
  check("it plays, from its beginning", plays, await state());
  const parts = () => b.got.filter((r) => r.url() === now.src && r.status() === 206).map((r) => Number(/^bytes (\d+)-/.exec(r.headers()["content-range"])?.[1]));
  check("what was read of it so far does not begin near its end", parts().every((from) => from < movie.length * 0.8), parts());
  // The time of the frame that is drawn, as the browser says it, each time; the first can still be one from before.
  await video.evaluate((v) => { const drawn = (_, frame) => { v.drawn = frame.mediaTime; v.requestVideoFrameCallback(drawn); }; v.requestVideoFrameCallback(drawn); v.currentTime = 28; });
  await until(async () => Math.round(await video.evaluate((v) => v.drawn)) === 28, 15000);
  const drawn = await video.evaluate((v) => v.drawn);
  now = await state();
  check("near its end it shows the picture from there", Math.round(drawn) === 28 && Math.round(now.at) === 28 && !now.error, [drawn, now]);
  check("for which only that part was asked for (Range)", await until(() => parts().some((from) => from > movie.length * 0.8)), parts());

  // ---- what still went through the hub ----
  const hubs = b.got.filter((r) => r.url().startsWith(`${hub}${FILES}attachments/`)), whole = hubs.filter((r) => !r.url().endsWith("&direct"));
  check("the page that opens files itself got no file through the hub, only keys", hubs.length >= 3 && !whole.length && b.got.some((r) => r.url().startsWith(bucket) && r.status() === 206), whole.map((r) => r.url()));
  check("and no key of a workspace, or anything else, with them", (await hubs[0].json().then(Object.keys)).sort().join() === "key,mime,size,url");
  const c = await open("cut", member, ws, "en-US", { direct: true, cut: true });
  const other = await picture(c, "a picture");
  check("where R2 can't be reached a picture comes through the hub", other?.width === 120 && address(other.src), other);
  await close(c);

  // ---- the key is not the right one any more ----
  for (const p of [a, b]) check(`until here on the ${p.name}'s page: nothing refused, no error in the console, no other host`, !p.log.length, p.log.join("\n  "));
  const secret = sql("select secret_id from private.file_keys"), right = sql(`select decrypted_secret from vault.decrypted_secrets where id = '${secret}'`);
  const keyBack = `select vault.update_secret('${secret}', '${right}')`;
  undo.push(keyBack);
  sql(`select vault.update_secret('${secret}', '${"0".repeat(64)}')`);
  for (const [p, body, says, again] of [
    [a, "refused to the owner", "沒送出：現在不能傳檔案，請通知管理這個 Botdle 的人", "重送"],
    [b, "refused to the member", "Not sent: Files can't be sent right now. Tell whoever runs this Botdle", "Send again"],
  ]) {
    await send(p, body, pictureFile("later.png", 70, 50));
    const li = p.$("#messages .msg.out.failed").filter({ hasText: body });
    await li.waitFor();
    p.failed = li;
    p.again = li.getByRole("button", { name: again, exact: true });
    const why = await li.locator(".out-failed p").innerText();
    check(`without the key the ${p.name} reads why a file is not sent`, why === says, why);
    check("and the message stays, with its picture", await li.locator(".photo img").evaluate((n) => n.naturalWidth) === 70 && await p.again.isVisible());
    const expected = `error: Failed to load resource: the server responded with a status of 409 (Conflict) ${hub}/functions/v1/api/owner/attachments`;
    await until(() => p.log.length);
    check("the console says that the hub refused it, once, and nothing else", p.log.length === 1 && p.log[0] === expected, p.log);
  }
  check("and nothing of it is with the others (database)", !(await messages()).some((m) => m.body.startsWith("refused")));

  // ---- the key is back ----
  sql(keyBack);
  for (const [p, other, body] of [[a, b, "refused to the owner"], [b, a, "refused to the member"]]) {
    await p.again.click();
    const [mine, theirs] = [await picture(p, body), await picture(other, body)];
    check(`with the key back the ${p.name} sends it again, and both see it`, mine?.width === 70 && theirs?.width === 70 && from(other, theirs.src) && !await p.failed.count(), [mine, theirs]);
    check("once (database)", (await messages()).filter((m) => m.body === body).length === 1);
  }
  for (const p of [a, b]) check(`to the end on the ${p.name}'s page: only that one refusal in the console`, p.log.length === 1, p.log.join("\n  "));
}

try {
  await walk();
} catch (e) {
  check("walked to the end", false, `${e.stack}\n  ${pages.map((p) => `${p.name}: ${p.log.join("\n  ")}`).join("\n  ")}`);
} finally {
  await putBack();
  for (const p of [...pages]) await close(p).catch(() => {});
  await browser.close(); server.close(); proxy.close();
}
check("nothing tried to leave this computer", !tried.length, tried);
check("every file the pages ask for is there", !site.missing.length, site.missing);
console.log(`${results.filter(Boolean).length}/${results.length} passed (${engine}, files in R2, ${Math.round((Date.now() - started) / 1000)} s)`);
process.exit(results.every(Boolean) ? 0 : 1);
