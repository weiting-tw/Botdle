// Records the raw footage of the demo video: the real page of web/, a real local Supabase stack, and the connector of this
// repository with a small script as each bot. record.sh starts the stack and runs it.
//   node promo/record.mjs                    all four takes, one after the other
//   node promo/record.mjs zh portrait        one of them: zh|en, portrait|landscape
//   ONLY=phone node promo/record.mjs en      only one scene: garden, phone or silent (silent needs garden and records both)
// Needs SUPABASE_URL, SUPABASE_ANON_KEY and MAILPIT_URL of a local stack. Every word on the screen that is not the product's
// own comes from content.json. Leaves its throwaway people (@example.test) in that database.
//
// Writes promo/raw/<lang>-<shape>/<scene>/: the frames as Chromium drew them, each held until the next, and clip.json with
// their times, the marks and the taps. compose.mjs makes the video out of that.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { site, server, origin, home, until } from "../web/tests/site.mjs";
import { SUPABASE_URL as HOSTED, SUPABASE_PUBLISHABLE_KEY as HOSTED_KEY } from "../web/config.js";

// The page shows clock times. Whenever this runs, it is about ten in the morning in the zone the pages are given
// (Etc/GMT-3 is three hours ahead of UTC).
const ahead = ((10 - new Date().getUTCHours() + 36) % 24) - 12;
const DAYTIME = `Etc/GMT${ahead > 0 ? "-" : "+"}${Math.abs(ahead)}`;

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const { chromium } = createRequire(here("../web/tests/site.mjs"))("playwright");
const stop = (why) => { console.error(why); process.exit(2); };
const CONTENT = JSON.parse(readFileSync(here("content.json"), "utf8"));

// The page as the video shows it: its size in CSS pixels, and how many pixels of the frame each of them is.
const DESK = { portrait: { width: 400, height: 500, scale: 2.5 }, landscape: { width: 560, height: 490, scale: 2 } };
const PHONE = { portrait: { width: 390, height: 620, scale: 2.15 }, landscape: { width: 378, height: 588, scale: 12 / 7 } }; // narrower than this, a channel name of 15 letters is cut
// How long a bot takes, in seconds. The page prints it, and the video says that the waiting was cut.
const TAKES = { research: 16, drafts: 18, homepc: 15, artwork: 15 };
const HOLD = 5500; // ms that the last picture of a scene stays

const [langs, shapes] = [["zh", "en"], ["portrait", "landscape"]].map((all) => { const some = all.filter((x) => process.argv.slice(2).includes(x)); return some.length ? some : all; });
if (process.argv.slice(2).some((x) => !["zh", "en", "portrait", "landscape"].includes(x))) stop("node promo/record.mjs [zh|en] [portrait|landscape]");
const only = process.env.ONLY;
if (only && !["garden", "phone", "silent"].includes(only)) stop("ONLY is garden, phone or silent");
const local = (name) => {
  let url;
  try { url = new URL(process.env[name]); } catch { stop(`set ${name} (promo/record.sh does)`); }
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname)) stop(`${name} must be http on 127.0.0.1 or localhost: this makes users and messages`);
  return url.origin;
};
const stack = local("SUPABASE_URL"), mailpit = local("MAILPIT_URL"), KEY = process.env.SUPABASE_ANON_KEY;
if (!KEY) stop("set SUPABASE_ANON_KEY");
for (const [lang, { channels }] of Object.entries(CONTENT)) for (const name of Object.values(channels ?? {}))
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(name)) stop(`content.json, ${lang}: Botdle has no channel names like "${name}", only a-z, 0-9, - and _`);

// ---- the page, pointed at the local stack (as in web/tests/flows.mjs) ----
const all = (text, find, replace, what) => { if (!text.includes(find)) throw new Error(`${what}: ${find} is not there`); return text.replaceAll(find, () => replace); };
site.change = (path, body) => {
  if (path === "index.html") return all(all(String(body), HOSTED, stack, path), HOSTED.replace("https:", "wss:"), stack.replace("http:", "ws:"), path);
  if (path === "config.js") return all(all(String(body), HOSTED, stack, path), HOSTED_KEY, KEY, path);
  return body;
};
for (const path of ["index.html", "config.js"]) site.change(path, readFileSync(join(site.root, path)));

async function api(token, path, body, method = "POST") {
  const r = await fetch(stack + path, { method, headers: { apikey: KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json", Prefer: "return=representation" }, body: body && JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

// ---- bots: the connector of this repository, each with a folder of its own and a script that answers ----
const bots = new Set();
function endBot(bot) { bot.child.kill("SIGKILL"); rmSync(bot.dir, { recursive: true, force: true }); bots.delete(bot); }
process.on("exit", () => { for (const b of [...bots]) endBot(b); });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(130));
// Answers with the text in say.json. With a list, it reads that file first and puts in what is not ticked there.
const REPLY = `import json, sys, time
from pathlib import Path
here = Path(__file__).parent
sys.stdin.read()
say = json.loads((here / "say.json").read_text("utf-8"))
text = say["text"]
if say.get("file"):
    rows = (here / say["file"]).read_text("utf-8").splitlines()
    missing = [r[4:] for r in rows if r.startswith("[ ] ")]
    text = text.format(file=say["file"], n=len(missing), missing="\\n".join("- " + m for m in missing))
time.sleep(say["wait"])
sys.stdout.reconfigure(encoding="utf-8")
print(text)
`;
function startBot(code, name, say, file, list) {
  const dir = mkdtempSync(join(tmpdir(), "botdle-promo-"));
  writeFileSync(join(dir, "reply.py"), REPLY);
  writeFileSync(join(dir, "say.json"), JSON.stringify({ text: say, wait: TAKES[name], file }));
  if (file) writeFileSync(join(dir, file), list);
  const child = spawn("python3", ["-u", here("../connector/botdle.py"), "connect", code, "--hub", `${stack}/functions/v1/api`, "--command", `python3 "${join(dir, "reply.py")}"`], {
    cwd: dir, env: { ...process.env, LC_ALL: "C.UTF-8", BOTDLE_CONFIG_DIR: join(dir, "config"), BOTDLE_STATE_DIR: join(dir, "state"), PYTHON_KEYRING_BACKEND: "keyring.backends.null.Keyring" },
  });
  const bot = { child, dir, said: "" };
  for (const out of [child.stdout, child.stderr]) out.on("data", (d) => { bot.said = (bot.said + d).slice(-2000); });
  bots.add(bot);
  return bot;
}

// ---- the browser ----
// The scale is given to the whole browser: pictures of the page as it changes (Page.startScreencast) come in CSS pixels otherwise.
const VERSION = /^VERSION = .*$/m.exec(readFileSync(here("../connector/botdle.py"), "utf8"))[0];
async function open({ width, height, scale }, { locale, touch = false, storageState }) {
  const browser = await chromium.launch({
    args: [`--force-device-scale-factor=${scale}`, "--hide-scrollbars"], env: { ...process.env, FONTCONFIG_FILE: here("fonts.conf") },
    proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1,localhost" }, // nothing leaves this computer
  });
  const context = await browser.newContext({ locale, timezoneId: DAYTIME, storageState, reducedMotion: "no-preference", colorScheme: "light",
    viewport: { width, height }, deviceScaleFactor: scale, isMobile: touch, hasTouch: touch });
  context.setDefaultTimeout(15000);
  await context.route((url) => url.origin !== origin && /^https?:$/.test(url.protocol), async (route) => {
    const url = new URL(route.request().url());
    // The newest connector is the one of this repository: no bot is told to update.
    if (/^\/weiting-tw\/Botdle\/[\w-]+\/(connector\/)?botdle\.py(\.signed)?$/.test(url.pathname)) return route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" }, body: `${VERSION}\n` });
    return url.origin === stack ? route.continue() : route.abort();
  });
  const page = await context.newPage(), live = new Set(); // the channels whose live connection the server says is up
  page.on("websocket", (ws) => ws.on("framereceived", ({ payload }) => {
    const id = String(payload).includes("Subscribed to PostgreSQL") && /botdle-([0-9a-f-]{36})-/.exec(payload)?.[1];
    if (id) live.add(id);
  }));
  return { browser, context, page, live, scale, touch, $: (...s) => page.locator(...s) };
}
const must = async (what, f, ms = 20000) => { const v = await until(f, ms); if (!v) throw new Error(`not seen: ${what}`); return v; };
async function openChannel(b, id, name) {
  b.live.clear();
  await b.page.goto("about:blank"); // so that the page is loaded anew: it knows only the channels it has read
  await b.page.goto(`${home}#c=${id}`);
  await must(`the channel ${name}`, async () => (await b.$("#channel-title").innerText()) === `# ${name}`);
  await must("the live connection", () => b.live.has(id)); // sent before that, a reply could be missed by it
  await b.page.evaluate(() => document.fonts.ready);
  await b.page.waitForTimeout(1500);
  await must("the note that a bot has connected gone", () => b.$("#toast").isHidden());
}

// ---- recording ----
const jpegSize = (b) => { for (let i = 2; i < b.length;) { const kind = b[i + 1]; if (kind >= 0xc0 && kind <= 0xc2) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) }; i += 2 + b.readUInt16BE(i + 2); } };
async function film(b, dir, walk) {
  const { page, scale } = b, fresh = `${dir}.new`, frames = [], marks = {}, taps = [];
  rmSync(fresh, { recursive: true, force: true });
  mkdirSync(fresh, { recursive: true });
  const cdp = await b.context.newCDPSession(page);
  let size, over = false; // a last picture can still be on its way when it is told to stop
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    if (over) return;
    cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
    const picture = Buffer.from(data, "base64"), file = `${String(frames.length + 1).padStart(5, "0")}.jpg`;
    size ??= jpegSize(picture);
    writeFileSync(join(fresh, file), picture);
    frames.push({ t: metadata.timestamp, file });
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 95, everyNthFrame: 2 }); // of 60 a second
  await must("a first frame", () => frames.length);
  // Once what is there now has been drawn.
  const mark = async (name) => { marks[name] = await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok(Date.now() / 1000))))); };
  const tap = async (where) => {
    const box = await where.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
    taps.push({ t: Date.now() / 1000, x: Math.round(x * scale), y: Math.round(y * scale) });
    await (b.touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  };
  await walk({ mark, tap });
  over = true;
  await cdp.send("Page.stopScreencast");
  const from = frames[0].t, at = (t) => Math.max(0, Math.round((t - from) * 1000) / 1000);
  const clip = { ...size, scale, frames: frames.map((f) => ({ ...f, t: at(f.t) })), marks: Object.fromEntries(Object.entries(marks).map(([k, t]) => [k, at(t)])), taps: taps.map((x) => ({ ...x, t: at(x.t) })) };
  writeFileSync(join(fresh, "clip.json"), JSON.stringify(clip, null, 1));
  rmSync(dir, { recursive: true, force: true });
  renameSync(fresh, dir);
  const busy = clip.frames.filter((f) => f.t >= clip.marks.start && f.t <= clip.marks.sent).length / (clip.marks.sent - clip.marks.start);
  console.log(`${dir.split("/").slice(-2).join("/")}: ${clip.width}x${clip.height}, ${frames.length} frames, ${busy.toFixed(0)} fps while typing, marks ${JSON.stringify(clip.marks)}`);
}
// Types "@name ..." as a person does: the name is picked from the list that opens, the rest follows. In about `ms`.
async function type({ page, $, touch }, { tap }, text, ms) {
  const [, name, rest] = /^@(\w+) ([^]*)$/.exec(text), signs = [...rest];
  await tap($("#body"));
  await page.waitForTimeout(350);
  for (const sign of `@${name.slice(0, 2)}`) { await page.keyboard.type(sign); await page.waitForTimeout(120); }
  const row = $(`#mention-row-${name}`);
  await row.waitFor();
  await page.waitForTimeout(450);
  if (touch) await tap(row); else await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
  const from = Date.now();
  for (const [i, sign] of signs.entries()) {
    await page.keyboard.insertText(sign);
    // Not like a clock: every third sign comes a little late.
    await page.waitForTimeout(Math.max(0, from + ms * (i + 1 + (i % 3 === 1 ? 0.6 : 0)) / signs.length - Date.now()));
  }
  const got = await $("#body").inputValue();
  if (got !== text) throw new Error(`the box has ${JSON.stringify(got)}`);
}
async function send(b, cut, text, ms = 1900) {
  await cut.mark("start");
  await b.page.waitForTimeout(700);
  await type(b, cut, text, ms);
  await cut.mark("typed");
  await b.page.waitForTimeout(500);
  await cut.tap(b.$("#send-btn"));
  const mine = b.$("#messages .msg.human").filter({ hasText: text.split(" ").slice(1).join(" ") }).last();
  await must("the message", () => mine.count()); await settled(b);
  await cut.mark("sent");
  return mine;
}
const working = (b, who) => must(`${who} at work`, async () => (await b.$("#messages .typing").innerText({ timeout: 200 }).catch(() => "")).includes(who), 30000);
const replyOf = (b, text) => { // by its first line, without marks
  const first = text.split("\n")[0].replace(/\*/g, "").split("{")[0].trim(), said = b.$("#messages .msg.agent").filter({ hasText: first }).last();
  return must(`the reply "${first}"`, () => said.count(), 60000).then(() => said);
};
// What is new comes in with a short movement, and the page follows it by itself: until all of that is over. What moves
// for ever (the dots, a blinking face) doesn't count.
const settled = (b) => b.page.evaluate(async () => {
  const ol = document.getElementById("messages"), moving = () => document.getAnimations().some((a) => a.playState === "running" && Number.isFinite(a.effect.getComputedTiming().endTime));
  for (let was = NaN, still = 0, n = 0; still < 10 && n < 180; n++) { await new Promise(requestAnimationFrame); still = ol.scrollTop === was && !moving() ? still + 1 : 0; was = ol.scrollTop; }
});

// ---- one take ----
async function take(lang, shape) {
  const { locale, workspace, bots: names, channels, say } = CONTENT[lang], raw = here(`raw/${lang}-${shape}`), started = {};
  const desk = await open(DESK[shape], { locale });
  let phone;
  try {
    // Signed in through the mail, with the code in it.
    const { page, $ } = desk, email = `promo-${lang}-${shape}-${Date.now().toString(36)}@example.test`;
    await page.goto(home);
    await $("#email").fill(email);
    await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === "/auth/v1/otp" && r.request().method() === "POST"), $("#login-send").click()]);
    const mail = await must("the sign-in mail", async () => (await (await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)).json()).messages?.[0]);
    const { Text } = await (await fetch(`${mailpit}/api/v1/message/${mail.ID}`)).json();
    await $("#login-digits").fill(/(?<!\d)\d{6}(?!\d)/.exec(Text)[0]);
    await $("#login-code-go").click();
    await $("#app").waitFor();
    await must("a channel", async () => (await $("#channel-title").innerText()).startsWith("#"));

    // The workspace, its two channels and its bots.
    const token = await page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => /^sb-.+-auth-token$/.test(k)))).access_token);
    const uid = (await api(token, "/auth/v1/user", undefined, "GET")).id, ws = (await api(token, "/functions/v1/api/owner/bootstrap", {})).workspace.id;
    await api(token, "/functions/v1/api/owner/workspaces/rename", { workspace_id: ws, name: workspace });
    const ids = {};
    for (const [key, name] of Object.entries(channels)) ids[key] = (await api(token, "/rest/v1/channels", { workspace_id: ws, name, created_by: uid }))[0].id;
    const wanted = only === "phone" ? ["homepc"] : only ? ["research", "drafts", "artwork"] : Object.keys(names);
    for (const key of wanted) {
      const { handle, name } = names[key];
      const { connect_code } = await api(token, "/functions/v1/api/owner/connect", { workspace_id: ws, handle, display_name: name, channel_ids: [key === "homepc" ? ids.camping : ids.garden], capabilities: [] });
      started[key] = startBot(connect_code, key, say[key], ...(key === "homepc" ? [say.homepcFile, say.homepcList] : []));
    }
    const up = await until(async () => (await api(token, `/rest/v1/connectors?workspace_id=eq.${ws}&select=last_poll_at`, undefined, "GET")).filter((c) => c.last_poll_at).length === wanted.length, 40000);
    if (!up) throw new Error("the connectors did not come up");
    await page.evaluate((id) => localStorage.setItem(`botdle.guide.${id}`, "off"), uid); // the first steps, put away as their ✕ does
    // Then the page asks once whether to add a passkey. "Not now", as a person would press; the account keeps that answer.
    await page.reload();
    await $("#passkey-tip-no").click();
    await must("the answer about a passkey, kept", async () => (await api(token, "/auth/v1/user", undefined, "GET")).user_metadata?.passkey_tip === "off");

    if (only !== "phone") {
      await openChannel(desk, ids.garden, channels.garden);
      await film(desk, join(raw, "garden"), async (cut) => {
        await send(desk, cut, say.ask);
        await working(desk, names.research.name); await settled(desk); await cut.mark("working");
        await replyOf(desk, say.research); await settled(desk); await cut.mark("reply1");
        await working(desk, names.drafts.name); await settled(desk); await cut.mark("working2");
        await replyOf(desk, say.drafts); await settled(desk); await cut.mark("reply2");
        await page.waitForTimeout(HOLD); await cut.mark("end");
      });
      // Stopped as Ctrl-C or a shutdown stops it: it says goodbye to the hub, and the page finds it away.
      const gone = new Promise((ok) => started.artwork.child.once("exit", ok));
      started.artwork.child.kill("SIGTERM");
      await gone;
      await openChannel(desk, ids.garden, channels.garden);
      await film(desk, join(raw, "silent"), async (cut) => {
        const mine = await send(desk, cut, say.artwork, 1300), line = mine.locator(".target.stuck");
        await must("the reason under the message", () => line.count()); await settled(desk); await cut.mark("reason");
        await page.waitForTimeout(2500);
        await cut.tap(line.locator("summary"));
        await cut.mark("tap");
        await line.locator(".hint").waitFor();
        await line.evaluate((n) => n.scrollIntoView({ block: "nearest", behavior: "smooth" }));
        await settled(desk); await cut.mark("detail");
        await page.waitForTimeout(HOLD); await cut.mark("end");
      });
    }
    if (!only || only === "phone") {
      phone = await open(PHONE[shape], { locale, touch: true, storageState: await desk.context.storageState() });
      await openChannel(phone, ids.camping, channels.camping);
      await film(phone, join(raw, "phone"), async (cut) => {
        await send(phone, cut, say.phone, 1600);
        await working(phone, names.homepc.name); await settled(phone); await cut.mark("working");
        await replyOf(phone, say.homepc); await settled(phone); await cut.mark("reply");
        await phone.page.waitForTimeout(HOLD); await cut.mark("end");
      });
    }
  } catch (e) {
    const b = phone ?? desk, picture = join(tmpdir(), `promo-failed-${lang}-${shape}.png`);
    await b.page.screenshot({ path: picture }).catch(() => {});
    for (const [name, bot] of Object.entries(started)) console.error(`${name}: ${bot.said}`);
    throw new Error(`${lang} ${shape}: ${e.message} (the page then: ${picture})`);
  } finally {
    await desk.browser.close();
    await phone?.browser.close();
    for (const bot of Object.values(started)) endBot(bot);
  }
}

for (const lang of langs) for (const shape of shapes) await take(lang, shape);
server.close();
process.exit(0);
