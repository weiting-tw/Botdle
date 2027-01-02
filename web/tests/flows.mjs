// Whole flows in a real browser against a real local Supabase stack: the sign-in mail, RLS, the live connection,
// Storage, the edge functions and the connector as it is in this repository. flows.sh starts the stack and runs it.
//   SUPABASE_URL=http://127.0.0.1:25421 SUPABASE_ANON_KEY=<publishable key> MAILPIT_URL=http://127.0.0.1:25424 PSQL="docker exec -i supabase_db_botdle-flows psql -U postgres -d postgres" node web/tests/flows.mjs [chromium|webkit]
// SHOTS=<dir> keeps pictures. BREAK=<name> breaks the served page on purpose, runs the part that must notice, and so
// must end with 1; BREAK=list prints the names. ONLY=<part> walks through one part: mail, channel, drafts, tabs, menu, switch,
// threads, phone, bots, rename, password, devices, passkeys, locked (both Chromium), update, limit, pro or dm. Leaves its throwaway users in the scratch database.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as playwright from "playwright";
import { site, server, origin, home, png, check, results, until } from "./site.mjs";
import { CHECK_HOSTS, standIn } from "./turnstile.mjs";
import { RESIZES, watchResizes } from "./resizes.mjs";
import { BREAKS, PARTS, breakIt, once } from "./breaks.mjs";
import { SUPABASE_URL as HOSTED, SUPABASE_PUBLISHABLE_KEY as HOSTED_KEY } from "../config.js";

const engine = process.argv[2] ?? "chromium";
const broken = process.env.BREAK;
const stop = (why) => { console.log(why); process.exit(2); };
if (broken === "list") { console.log(Object.keys(BREAKS).join("\n")); process.exit(0); }
if (broken && !Object.hasOwn(BREAKS, broken)) stop(`no such BREAK: ${broken} (BREAK=list prints them)`);
if (!["chromium", "webkit"].includes(engine)) stop("node flows.mjs [chromium|webkit]");
const only = broken ? BREAKS[broken][0] : process.env.ONLY;
if (only && !PARTS.includes(only)) stop(`no such ONLY: ${only} (mail, channel, drafts, tabs, menu, switch, threads, phone, bots, rename, password, devices, passkeys, locked, update, limit, pro or dm)`);
const local = (name) => {
  let url;
  try { url = new URL(process.env[name]); } catch { stop(`set ${name}`); }
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname)) stop(`${name} must be http on 127.0.0.1 or localhost: this makes users and messages`);
  return url.origin;
};
const stack = local("SUPABASE_URL"), mailpit = local("MAILPIT_URL"), KEY = process.env.SUPABASE_ANON_KEY;
if (!KEY) stop("set SUPABASE_ANON_KEY");
if (!process.env.PSQL) stop("set PSQL to a command that runs psql on the stack's database");
const started = Date.now(), run = `${Date.now().toString(36)}${process.pid.toString(36)}`;
const word = (name) => `${name}${run}`;
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

// ---- the page, pointed at the local stack ----
function all(text, find, replace, what) {
  if (!text.includes(find)) throw new Error(`${what}: ${JSON.stringify(find)} is not there`);
  return text.replaceAll(find, () => replace);
}
site.change = (path, body) => {
  const file = BREAKS[broken]?.[1];
  if (!["index.html", "oauth/consent/index.html", "config.js", file].includes(path)) return body;
  let text = String(body);
  if (path === "index.html") text = all(all(text, HOSTED, stack, path), HOSTED.replace("https:", "wss:"), stack.replace("http:", "ws:"), path);
  if (path === "oauth/consent/index.html") text = all(text, HOSTED, stack, path);
  if (path === "config.js") text = all(all(text, HOSTED, stack, path), HOSTED_KEY, KEY, path);
  if (path === file) text = breakIt(broken, text);
  return text;
};
// Here, so that a swap that finds nothing stops the run instead of becoming a 404.
for (const path of new Set(["index.html", "oauth/consent/index.html", "config.js", ...(broken ? [BREAKS[broken][1]] : [])])) site.change(path, readFileSync(join(site.root, path)));

// ---- bots: the connector of this repository ----
const bots = new Set();
function endBot(bot) {
  bot.child.kill("SIGKILL"); // a throwaway: nothing of it is wanted any more
  rmSync(bot.dir, { recursive: true, force: true });
  bots.delete(bot);
}
process.on("exit", () => { for (const b of [...bots]) endBot(b); });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(130));
// script: given the bot's own folder, the Python that answers a message (stdin -> stdout); without one, the built-in echo.
function startBot(code, script) {
  const dir = mkdtempSync(join(tmpdir(), "botdle-flows-"));
  if (script) writeFileSync(join(dir, "reply.py"), script(dir));
  const how = script ? ["--command", `python3 "${join(dir, "reply.py")}"`] : ["--echo"];
  const child = spawn("python3", ["-u", fileURLToPath(new URL("../../connector/botdle.py", import.meta.url)), "connect", code, "--hub", `${stack}/functions/v1/api`, ...how, "--interval", "2"], {
    env: { ...process.env, LC_ALL: "zh_TW.UTF-8", BOTDLE_CONFIG_DIR: join(dir, "config"), BOTDLE_STATE_DIR: join(dir, "state"), PYTHON_KEYRING_BACKEND: "keyring.backends.null.Keyring" },
  });
  const bot = { child, dir, said: "" };
  for (const out of [child.stdout, child.stderr]) out.on("data", (d) => { bot.said = (bot.said + d).slice(-2000); });
  child.on("error", (e) => { bot.said += e.message; });
  bots.add(bot);
  return bot;
}

// ---- the public API, with the signed-in person's own token ----
async function api(token, method, path, body) {
  const r = await fetch(stack + path, { method, headers: { apikey: KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json", Prefer: "return=representation" }, body: body && JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
// The workspace the page made at sign-in, with a second channel in it.
async function fixtures(page) {
  const token = await page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => /^sb-.+-auth-token$/.test(k)))).access_token);
  const uid = (await api(token, "GET", "/auth/v1/user")).id;
  const ws = (await api(token, "POST", "/functions/v1/api/owner/bootstrap", {})).workspace.id;
  const [general] = await api(token, "GET", `/rest/v1/channels?workspace_id=eq.${ws}&name=eq.general&select=id`);
  const [lab] = await api(token, "POST", "/rest/v1/channels", { workspace_id: ws, name: "lab", created_by: uid });
  return { token, uid, ws, general: general.id, lab: lab.id,
    messages: () => api(token, "GET", `/rest/v1/messages?workspace_id=eq.${ws}&select=channel_id,body:body_text,attachments,mentioned_people`) };
}

// ---- the browser ----
// An Auth with CAPTCHA protection on, for the same accounts (with_captcha.py): the pages talk to that one then.
const captcha = process.env.CAPTCHA_AUTH, wanted = { refused: 0, passed: 0 };
const tried = []; // the hosts a browser asked the proxy for: none should
const broke = []; // the answers of 500 and up, shown at the end when a check failed: the console says neither the method nor when
const proxy = createServer((req, res) => { tried.push(req.url); res.writeHead(502).end(); });
proxy.on("connect", (req, socket) => { tried.push(req.url); socket.on("error", () => {}); socket.end("HTTP/1.1 502 no\r\n\r\n"); });
await new Promise((ok) => proxy.listen(0, "127.0.0.1", ok));
const browser = await playwright[engine].launch({ proxy: { server: `http://127.0.0.1:${proxy.address().port}`, bypass: "127.0.0.1,localhost" } });
const REFUSED = "securitypolicyviolation";
// WebKit on Linux says so about a word in index.html that only other browsers know, and goes on.
const NOISE = /^error: Viewport argument key "interactive-widget" not recognized and ignored\.$/;
const URLS = "/functions/v1/api/owner/attachments/urls";

// Cloudflare's check for robots at the sign-in, played here: everybody passes, and the stack doesn't ask for it.
const playCheck = (context) => standIn(context, [origin, process.env.PASSKEY_ORIGIN].filter(Boolean));

// What went wrong in a page. The stack begins with the name and the message, but it is empty when no line of code is
// known for the error; then these two, and the file if that is known. Addresses without the query, as in note().
function errorIn(e) {
  const error = e.error(), { url, line } = e.location();
  const said = error.stack || `${[error.name, error.message].filter(Boolean).join(": ")} (no stack)${url ? `\n    at ${url}:${line + 1}` : ""}`;
  return said.split("\n").slice(0, 4).join("\n").replace(/((?:https?:\/)?\/[^\s?#]*)[?#]\S*?((?::\d+){0,2}[)"',\]>]*)(?=\s|$)/g, "$1$2");
}

// A person's browser of its own, and a new person for it. noTick: without the page's own timed re-read.
async function open({ width, height, touch = false, noTick = false, motion = "reduce", locale = "zh-TW", userAgent }) {
  const log = [], strays = [], resizes = [], answered = [], live = new Set(); // live: the channels whose live connection the server says is up
  const context = await browser.newContext({ locale, userAgent, reducedMotion: motion, viewport: { width, height }, isMobile: touch, hasTouch: touch });
  context.setDefaultTimeout(15000);
  const b = { context, log, strays, resizes, live, touch, width, height, leaving: false };
  // While a page is loaded again, what it was still reading is cut off; that is not a fault. Nor is it one that a
  // read under way while signing out is refused, with 401 or 403: the session is gone before the page is.
  // where: for the reader of the log, without the query: that can have a token in it.
  const note = (text, where) => { if (!NOISE.test(text) && !(captcha && /status of 400/.test(text)) && !(b.leaving && /Load failed|Failed to fetch|NetworkError|access control checks|websocket/i.test(text)) && !(b.signingOut && /status of 40[13]|\b42501\b/.test(text)) && !(b.refusing && /status of 403/.test(text)) && !(b.wrongCodes && /status of 40[03]/.test(text)) && !((b.twice || b.full) && /status of 409/.test(text)) && !(b.cut && /ERR_INTERNET_DISCONNECTED|Failed to load resource|Load failed|Failed to fetch|access control checks|websocket/i.test(text)) && !(b.gone && /status of 400/.test(text))) log.push(where ? `${text} (${where.split(/[?#]/)[0]})` : text); };
  // The record of a task that is gone: the database says so with P0002, which comes here as a 500, and the page tells it.
  context.on("console", (m) => { if (b.taskGone && /status of 500/.test(m.text()) && /\/rpc\/task_history$/.test(m.location().url)) return; if (m.type() === "error" || /content.security.policy|refused to/i.test(m.text())) note(`${m.type()}: ${m.text()}`, m.location().url); });
  context.on("response", (r) => { if (r.status() >= 500) broke.push(`${new Date().toISOString()} ${r.request().method()} ${r.url().split(/[?#]/)[0]}: ${r.status()}`); });
  // Only told next to a check that failed: what a ResizeObserver missed, and where in the run that was.
  context.on("console", (m) => { if (m.text().startsWith(RESIZES)) resizes.push(`${new Date().toISOString()} after ${results.length} checks, ${m.text()}\n    answered before:\n    ${answered.join("\n    ")}`); });
  context.on("response", (r) => { answered.push(`${new Date().toISOString()} ${r.request().method()} ${r.url().split(/[?#]/)[0]}: ${r.status()}`); if (answered.length > 12) answered.shift(); });
  await context.addInitScript(watchResizes, RESIZES);
  context.on("weberror", (e) => note(`pageerror: ${errorIn(e)}`, e.page()?.url()));
  await context.addInitScript(([name, off]) => {
    addEventListener(name, (e) => console.error(`${name}: ${e.effectiveDirective} ${e.blockedURI} at ${e.sourceFile}:${e.lineNumber}`), true);
    if (!off) return;
    const real = window.setInterval.bind(window);
    window.setInterval = (f, ms, ...args) => ms === 5000 ? 0 : real(f, ms, ...args);
  }, [REFUSED, noTick]);
  const outside = async (route) => {
    const url = new URL(route.request().url());
    if (url.href === "https://raw.githubusercontent.com/weiting-tw/Botdle/main/connector/botdle.py") return route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" }, body: 'VERSION = "botdle-py/0.12.0"\n' });
    if (url.href === "https://raw.githubusercontent.com/weiting-tw/Botdle/connector-release/botdle.py.signed") return route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" }, body: 'VERSION = "botdle-py/0.12.0"\n' });
    if (url.origin !== stack) { strays.push(url.href); return route.abort(); }
    if (captcha && url.pathname.startsWith("/auth/v1/")) return b.offline ? route.abort("internetdisconnected") : route.fetch({ url: captcha + url.pathname.slice("/auth/v1".length) + url.search }).then((response) => route.fulfill({ response }), () => route.abort().catch(() => {}));
    if (url.pathname !== URLS || route.request().method() !== "POST") return route.continue();
    // Only on a local stack: the function knows Storage by its name inside Docker, and signs links with that.
    const response = await route.fetch();
    return route.fulfill({ response, body: (await response.text()).replaceAll("http://kong:8000", stack) });
  };
  await context.route((url) => url.origin !== origin && url.origin !== process.env.PASSKEY_ORIGIN && /^https?:$/.test(url.protocol), outside);
  const human = await playCheck(context);
  if (captcha) context.on("response", async (r) => {
    if (!/"captcha_token":/.test(r.request().postData() ?? "") && r.status() !== 400) return;
    if (r.ok()) wanted.passed++; else if ((await r.text().catch(() => "")).includes("captcha_failed")) wanted.refused++;
  });
  const page = await context.newPage();
  page.on("websocket", (ws) => {
    if (!ws.url().startsWith(`${stack.replace("http:", "ws:")}/realtime/`)) strays.push(ws.url());
    ws.on("framereceived", ({ payload }) => { const id = String(payload).includes("Subscribed to PostgreSQL") && /botdle-([0-9a-f-]{36})-/.exec(payload)?.[1]; if (id) live.add(id); });
  });
  Object.assign(b, { page, human, $: (...s) => page.locator(...s), press: (where) => touch ? where.tap() : where.click() });
  return b;
}
async function part(name, options, walk) {
  const b = await open(options), before = results.length;
  try { await walk(b); } catch (e) { check(`${name}: walked to the end`, false, `${e.message}\n  ${[...b.log, ...b.strays, ...b.resizes].join("\n  ")}`); }
  check(`${name}: nothing refused, no error in the console, no other host`, !b.log.length && !b.strays.length, [...b.log, ...b.strays, ...b.resizes].join("\n  "));
  const failed = results.slice(before).includes(false);
  if (SHOTS) await b.page.screenshot({ path: join(SHOTS, `${engine}-${name.replace(/\W+/g, "-")}${failed ? "-failed" : ""}.png`) }).catch((e) => console.log(`no picture: ${e.message}`));
  await b.context.close();
  for (const bot of [...bots]) endBot(bot);
}

// ---- signing in, through the mail ----
// Auth goes by when it sent the mail.
const later = (email, minutes) => execFileSync("sh", ["-c", `${process.env.PSQL} -v ON_ERROR_STOP=1 -v email=${email} -v minutes=${minutes}`], { input: "update auth.users set recovery_sent_at = recovery_sent_at - make_interval(mins => :minutes) where email = :'email';\n" });
const seenMail = new Set();
const mailed = async (email) => (await (await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)).json()).messages ?? [];
// The page asks for the mail; the mail and the link in it.
async function askMail({ page, $, press, home: at = home }, email) {
  if (page.url() !== at) await page.goto(at);
  await press($("#email"));
  await page.keyboard.type(email);
  // The mail can be there before the page has its answer, and its link before it holds: a person is slower than that.
  await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === "/auth/v1/otp" && r.request().method() === "POST"), press($("#login-send"))]);
  const mail = await nextMail(email, () => $("#login-msg").innerText(), at);
  await $("#login-code").waitFor(); // the page has dealt with its answer: what is typed from here on stays
  return mail;
}
async function nextMail(email, said = () => "", at = home) {
  const mail = await until(async () => (await mailed(email)).find((m) => !seenMail.has(m.ID)), 20000);
  if (!mail) throw new Error(`no sign-in mail for ${email} in Mailpit; the page says: ${await said()}`);
  seenMail.add(mail.ID);
  const { HTML, Text } = await (await fetch(`${mailpit}/api/v1/message/${mail.ID}`)).json();
  const link = /href="([^"]+#token_hash=[^"]+)"/.exec(HTML)?.[1].replaceAll("&amp;", "&"), code = /(?<!\d)\d{6}(?!\d)/.exec(Text)?.[0];
  if (!link || !code) throw new Error(`no sign-in link or no code in the mail: ${Text}`);
  if (link.split(/[?#]/)[0] !== at) throw new Error(`the link goes to ${link.split(/[?#]/)[0]}, not ${at}: the stack's auth settings (site_url, additional_redirect_urls) must allow that address`);
  return { ID: mail.ID, Subject: mail.Subject, HTML, link, code };
}
const inChannel = (url, page = home) => url.startsWith(`${page}#c=`) && /^[0-9a-f-]{36}$/.test(url.slice(page.length + 3)); // signed in, the address is that of the open channel
async function signedIn({ $ }) {
  await $("#app").waitFor();
  await until(async () => (await $("#channel-title").innerText()).startsWith("#"), 15000);
}
async function enter({ $, press }, text) {
  await $("#login-digits").fill(text);
  await press($("#login-code-go"));
}
async function signIn(b, email) {
  await enter(b, (await askMail(b, email)).code);
  await signedIn(b);
}
async function loadAgain(b) {
  b.leaving = true;
  // A request the old page starts while the new one is on its way can get past context.route, to the proxy: the old
  // page starts none outside from here on.
  await b.page.evaluate(() => {
    const real = window.fetch.bind(window);
    window.fetch = (to, ...more) => String(to).startsWith("https://raw.githubusercontent.com/") ? new Promise(() => {}) : real(to, ...more);
  });
  await b.page.reload();
  await b.$("#app").waitFor();
  await until(async () => (await b.$("#channel-title").innerText()).startsWith("#"), 15000);
  b.leaving = false;
}
async function ready(b, email) {
  await signIn(b, email);
  const f = await fixtures(b.page);
  // The first steps a new person is shown are put away, as their ✕ would; from the next load on.
  await b.page.evaluate((id) => localStorage.setItem(`botdle.guide.${id}`, "off"), f.uid);
  return f;
}
async function pickFile({ page, $, press }, file) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), press($("#attach-btn"))]);
  await chooser.setFiles(file);
}

// ---- the sign-in mail: ours, in the language of the page, with a code and a button of which only one works ----
const MAILS = {
  "zh-TW": { subject: "登入 Botdle", lang: "zh-Hant", words: ["驗證碼：", "1 小時內有效", "不是你要登入的？"], not: "Your code", wrong: "驗證碼不對，或已經失效", over: "這個登入連結已經失效" },
  "en-US": { subject: "Sign in to Botdle", lang: "en", words: ["Your code:", "within 1 hour", "Didn't ask for this?"], not: "驗證碼", wrong: "That code is wrong or no longer works", over: "This sign-in link no longer works" },
};
const mail = (locale) => async (b) => {
  const { page, $, press } = b, want = MAILS[locale], email = `flows-mail-${want.lang.toLowerCase()}-${run}@example.test`;
  b.wrongCodes = true; // Supabase answers them with 403, and the browser notes that
  // The mail as a mail program without pictures and scripts shows it.
  const reader = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const read = async (when) => {
    const m = await askMail(b, email), p = await reader.newPage();
    await p.setContent(m.HTML);
    const text = await p.locator("body").innerText(), links = await p.locator("a").evaluateAll((n) => n.map((a) => ({ href: a.href, text: a.textContent })));
    check(`mail ${locale}, ${when}: the subject`, m.Subject === want.subject, m.Subject);
    check(`mail ${locale}, ${when}: the text, in this language only`, want.words.every((w) => text.replaceAll("’", "'").includes(w)) && !text.includes(want.not), text.replace(/\d{6}|token_hash=\w+/g, "…"));
    check(`mail ${locale}, ${when}: a button, and the same link to copy`, links.length === 2 && links.every((l) => l.href === m.link) && links[0].text === want.subject && links[1].text === m.link, links.map((l) => l.text.split("#")[0]));
    check(`mail ${locale}, ${when}: fits a phone`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (SHOTS) writeFileSync(join(SHOTS, `mail-${want.lang}-${when.replace(/\W+/g, "-")}.html`), m.HTML);
    await p.close();
    return m;
  };
  const leave = async () => {
    await page.evaluate(() => { window.beforeSignOut = true; });
    b.signingOut = b.leaving = true;
    await page.evaluate(() => document.getElementById("signout").click());
    // The old page shows the sign-in card too, just before it is loaded again: what it was still reading is cut off then.
    await until(() => page.evaluate(() => !window.beforeSignOut && document.readyState === "complete").catch(() => false), 10000);
    await $("#login-form").waitFor();
    b.signingOut = b.leaving = false;
    later(email, 2); // the next mail is not asked for in the same second
  };
  const says = (where, words) => until(async () => (await $(where).innerText()).includes(words));
  const other = (code) => code === "111111" ? "222222" : "111111";

  const first = await read("the first time");
  await enter(b, other(first.code));
  check(`mail ${locale}: a wrong code: refused, and it says so`, await says("#login-code-msg", want.wrong), await $("#login-code-msg").innerText());
  await fetch(first.link); // a mail program that opens links to check them
  await enter(b, first.code);
  await signedIn(b);
  check(`mail ${locale}: the right code signs a new person in, also after a wrong one and after the link was checked`, inChannel(page.url()), page.url().split("#")[0]);
  // The code was used: the button says that it is over.
  await leave();
  await page.goto(first.link);
  await press($("#login-link-go"));
  check(`mail ${locale}: the button after the code: over, and it says so`, await says("#login-msg", want.over) && await $("#login-form").isVisible(), await $("#login-msg").innerText());

  const again = await read("coming back"), browserTab = await b.context.newPage();
  await browserTab.goto(again.link);
  await browserTab.waitForLoadState("networkidle");
  check(`mail ${locale}: the button alone signs nobody in, and its token is out of the address`, await browserTab.locator("#login-link").isVisible() && browserTab.url() === home, browserTab.url().split("#")[0]);
  // That another tab signed in can be known here before what it stored is there to read: some ms in WebKit, here always.
  await page.evaluate(() => {
    const get = Storage.prototype.getItem;
    let since = 0;
    Storage.prototype.getItem = function (key) {
      const kept = get.call(this, key);
      if (!kept || !/^sb-.+-auth-token$/.test(key)) return kept;
      since ||= performance.now();
      return performance.now() - since < 150 ? null : kept;
    };
  });
  // Another device waits for the code while the button is pressed here.
  const far = await browser.newContext({ locale });
  await playCheck(far);
  const there = await far.newPage();
  await there.goto(home);
  await there.evaluate((to) => localStorage.setItem("botdle.mailed", JSON.stringify({ email: to, at: Date.now() })), email);
  await there.reload();
  await browserTab.locator("#login-link-go").click();
  await browserTab.locator("#app").waitFor();
  await there.locator("#login-digits").fill(again.code);
  await there.locator("#login-code-go").click();
  check(`mail ${locale}: the code after the button: over, and it says so`, await until(async () => (await there.locator("#login-code-msg").innerText()).includes(want.wrong)));
  await far.close(); await browserTab.close();
  await signedIn(b); // this tab shares the sign-in
  await leave();

  // Sent again: the page is opened anew, as an iPhone does with an app that was closed, a minute later.
  const old = await askMail(b, email);
  later(email, 2);
  await page.evaluate(() => { const m = JSON.parse(localStorage.getItem("botdle.mailed")); localStorage.setItem("botdle.mailed", JSON.stringify({ ...m, at: m.at - 120000 })); });
  await page.reload();
  await $("#login-again").waitFor();
  await press($("#login-again"));
  const newer = await nextMail(email);
  // The button is off from the press on; it counts down once the page has its answer, and what is typed before that is cleared.
  await until(async () => /\d/.test(await $("#login-again").innerText()));
  await enter(b, old.code);
  check(`mail ${locale}: sent again: the older code is over`, old.code !== newer.code && await says("#login-code-msg", want.wrong), await $("#login-code-msg").innerText());
  await enter(b, newer.code);
  await signedIn(b);
  check(`mail ${locale}: and the newer one signs in`, await $("#app").isVisible());
  await leave();

  // An hour later, by the clock of the database.
  const late = await askMail(b, email);
  later(email, 61);
  await enter(b, late.code);
  check(`mail ${locale}: after an hour the code is over`, await says("#login-code-msg", want.wrong), await $("#login-code-msg").innerText());

  // Before the hosted project has this mail, the one that arrives has only a link that signs in at once.
  later(email, 2);
  await press($("#login-other"));
  await $("#email").fill("");
  const direct = (m) => `${stack}/auth/v1/verify?token=${m.link.split("token_hash=")[1]}&type=magiclink&redirect_to=${encodeURIComponent(home)}`;
  await enter(b, direct(await askMail(b, email)));
  await signedIn(b);
  check(`mail ${locale}: a mail without a code: its link, pasted where the code goes, signs in`, inChannel(page.url()));
  await leave();
  await page.goto(direct(await askMail(b, email)));
  await signedIn(b);
  check(`mail ${locale}: and opened, too`, inChannel(page.url()), page.url().split("#")[0]);
  await reader.close();
};

// ---- drafts: what is typed in one channel stays there, and in no storage while the page is open ----
// What this page's storages hold, as one text each. Throws where they can't be read.
const stored = (page) => page.evaluate(async () => {
  const text = async (v) => {
    if (typeof v === "string") return v;
    if (v instanceof Blob) return v.text();
    if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return new TextDecoder().decode(v);
    if (v instanceof Map || v instanceof Set) return text([...v]);
    if (v && typeof v === "object") return (await Promise.all(Object.entries(v).flat().map(text))).join("\n");
    return String(v);
  };
  const done = (request) => new Promise((ok, no) => { request.onsuccess = () => ok(request.result); request.onerror = () => no(request.error); });
  if (!indexedDB.databases) throw new Error("indexedDB.databases() is not there: IndexedDB can't be gone through");
  const records = [];
  for (const { name } of await indexedDB.databases()) {
    const db = await done(indexedDB.open(name));
    for (const s of db.objectStoreNames) {
      const store = db.transaction(s).objectStore(s);
      records.push(...await Promise.all([done(store.getAllKeys()), done(store.getAll())]));
    }
    db.close();
  }
  return { localStorage: await text({ ...localStorage }), sessionStorage: await text({ ...sessionStorage }), indexedDB: await text(records) };
});
const holding = async (page, words) => Object.entries(await stored(page)).filter(([, all]) => words.some((w) => all.includes(w))).map(([where]) => where);
// The control: the search finds what is there, in each of the three.
async function control(page) {
  const known = word("control");
  await page.evaluate(async (w) => {
    localStorage.setItem("flows-control", w); sessionStorage.setItem("flows-control", w);
    const db = await new Promise((ok, no) => { const r = indexedDB.open("flows-control"); r.onupgradeneeded = () => r.result.createObjectStore("s"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
    await new Promise((ok, no) => { const t = db.transaction("s", "readwrite"); t.objectStore("s").put({ deep: [new TextEncoder().encode(w)] }, "k"); t.oncomplete = ok; t.onerror = () => no(t.error); });
    db.close();
  }, known);
  const found = await holding(page, [known]);
  check("drafts: the search of the storages finds a word put there, in all three", found.length === 3, found);
  await page.evaluate(async () => {
    localStorage.removeItem("flows-control"); sessionStorage.removeItem("flows-control");
    await new Promise((ok, no) => { const r = indexedDB.deleteDatabase("flows-control"); r.onsuccess = ok; r.onerror = () => no(r.error); });
  });
}

async function drafts(b) {
  const { page, $ } = b;
  const email = `flows-drafts-${run}@example.test`;
  const f = await ready(b, email);
  // A message of its own in each channel tells when the page shows that channel.
  for (const name of ["general", "lab"]) await api(f.token, "POST", "/rest/v1/messages", { workspace_id: f.ws, channel_id: f[name], sender_kind: "human", sender_user_id: f.uid, body: word(`here-${name}`) });
  await loadAgain(b);
  const box = async () => ({ text: await $("#body").inputValue(), files: await $("#attach-list .tile").evaluateAll((n) => n.map((x) => x.title).join()) });
  const is = (got, text, files = "") => got.text === text && got.files === files;
  const empty = (got) => is(got, "");
  // To a channel, and until the page shows its messages. atOnce: the box as it is before that.
  const here = (name) => $("#messages .msg").filter({ hasText: word(`here-${name}`) }).waitFor();
  const go = async (name, atOnce) => {
    await $("#channels button", { hasText: name }).click();
    const got = atOnce && await box();
    await here(name);
    return got;
  };
  const type = async (...lines) => {
    await $("#body").click();
    for (const [i, line] of lines.entries()) { if (i) await page.keyboard.press("Shift+Enter"); await page.keyboard.type(line); }
  };
  const shown = (text) => $("#messages .msg").filter({ hasText: text });
  const first = `first ${word("alpha")}`, second = `  second line ${word("beta")}`, a = `${first}\n${second}`, other = `for the lab ${word("gamma")}`, file = `${word("notes")}.txt`;

  await here("general");
  await type(first, second);
  await pickFile(b, { name: file, mimeType: "text/plain", buffer: Buffer.from("a note\n") });
  const atOnce = await go("lab", true);
  check("drafts: in the other channel the box is empty, without a file, at once", empty(atOnce), atOnce);
  check("drafts: and stays so once it is read", empty(await box()), await box());
  await type(other);
  await go("general");
  check("drafts: back in the first: its text to the letter, and its file", is(await box(), a, file), await box());
  await go("lab");
  check("drafts: back in the second: its own", is(await box(), other), await box());

  await $("#send-btn").click();
  const sentB = await until(async () => (await f.messages()).filter((m) => m.body === other).map((m) => m.channel_id).join(), 15000);
  check("drafts: what is sent in the second is in it, and not in the first (database)", sentB === f.lab, sentB);
  check("drafts: and shows there", await until(async () => await shown(word("gamma")).count() === 1));
  await go("general");
  check("drafts: and not on the first channel's page", !await shown(word("gamma")).count());
  check("drafts: whose draft is still there", is(await box(), a, file), await box());

  await $("#send-btn").click();
  const sentA = await until(async () => { const m = (await f.messages()).filter((x) => x.body?.includes(word("alpha"))); return m.length ? m : null; }, 15000);
  check("drafts: then it arrives, text and file, in the first only (database)", sentA?.length === 1 && sentA[0].channel_id === f.general && sentA[0].body === a && sentA[0].attachments.map((x) => x.name).join() === file, sentA);
  check("drafts: and shows with its file", await until(async () => await shown(word("alpha")).filter({ hasText: file }).count() === 1));
  await go("lab");
  const elsewhere = await box(), onB = await shown(word("alpha")).count();
  check("drafts: it is not on the second channel's page", !onB, onB);
  await go("general");
  check("drafts: the box stays empty, going back and forth", empty(elsewhere) && empty(await box()), [elsewhere, await box()]);

  // Kept in memory (#134). The page that goes hands it to the next one in this tab, which takes it out of the storage.
  await control(page);
  const both = async (mark) => { // a draft kept for general, and one in the open box of lab
    const words = [word(`${mark}kept`), word(`${mark}open`)];
    await go("general"); await type(words[0]); await go("lab"); await type(words[1]);
    return words;
  };
  let words = await both("one");
  check("drafts: unsent drafts are in no storage", !(await holding(page, words)).length, await holding(page, words));
  const at = page.url();
  await loadAgain(b);
  await here("lab");
  check("drafts: after a reload the channel that was open is open again", page.url() === at && inChannel(at), page.url());
  let open = await box();
  check("drafts: with its draft", is(open, words[1]), open);
  await go("general"); open = await box();
  check("drafts: and the other channel has its own", is(open, words[0]), open);
  check("drafts: and the storages do not have them any more", !(await holding(page, words)).length, await holding(page, words));

  words = [...words, ...await both("two")];
  await page.evaluate(() => { window.beforeSignOut = true; });
  b.leaving = b.signingOut = true;
  await $("#me").click(); // devices() gets to the menu from the settings
  await $("#signout").click();
  // The page is loaded again; where it is not, what follows looks at the one that stayed.
  await until(() => page.evaluate(() => !window.beforeSignOut && document.readyState === "complete").catch(() => false), 10000);
  await $("#login").waitFor();
  b.leaving = b.signingOut = false;
  const typed = await page.evaluate(() => [...document.querySelectorAll("input, textarea")].map((x) => x.value).join("\n"));
  check("drafts: after signing out no box of the page has them", !words.some((w) => typed.includes(w)), typed);
  check("drafts: and no storage", !(await holding(page, words)).length, await holding(page, words));
  b.leaving = true;
  await signIn(b, email);
  b.leaving = false;
  await here("general");
  open = await box(); await go("lab");
  check("drafts: signed in again, both boxes are empty", empty(open) && empty(await box()), [open, await box()]);
}

// ---- tabs: one person, two workspaces, a tab for each ----
async function tabs(b) {
  const { page, $, context } = b, f = await ready(b, `flows-tabs-${run}@example.test`), name = word("Club ");
  // As one of their own: RLS lets them make it.
  const clubId = crypto.randomUUID();
  await fetch(`${stack}/rest/v1/workspaces`, { method: "POST", headers: { apikey: KEY, Authorization: `Bearer ${f.token}`, "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify({ id: clubId, name, owner_id: f.uid }) }).then(async (r) => { if (!r.ok) throw new Error(`no second workspace: ${r.status} ${await r.text()}`); });
  const [club] = await api(f.token, "POST", "/rest/v1/channels", { workspace_id: clubId, name: "club", created_by: f.uid });
  const all = async (text) => (await api(f.token, "GET", "/rest/v1/messages?select=workspace_id,channel_id,body:body_text")).filter((m) => m.body === text);
  const other = await context.newPage(), o = (s) => other.locator(s), first = await $("#ws-name").innerText();
  const at = (where, channel) => until(async () => (await where("#app").isVisible()) && await where("#channel-title").innerText() === `# ${channel}`, 15000);
  const box = (where, text) => until(async () => await where("#body").inputValue() === text);
  const bare = (p) => p.evaluate(() => history.replaceState(null, "", location.pathname)); // then only the tab itself knows where it was
  const again = async (p) => { b.leaving = true; await p.reload(); await p.locator("#app").waitFor(); b.leaving = false; };
  await loadAgain(b);
  await other.goto(`${home}#c=${club.id}`);
  check("tabs: the second one opens the other workspace, the first stays in its own", await at(o, "club") && await o("#ws-name").innerText() === name && await $("#ws-name").innerText() === first && first !== name, [first, await o("#ws-name").innerText()]);

  const mine = word("general"), lab = word("lab"), theirs = word("theirs");
  await $("#body").fill(mine); await $("#channels button", { hasText: "lab" }).first().click(); await at($, "lab"); await $("#body").fill(lab); await o("#body").fill(theirs);
  for (const p of [page, other]) await bare(p);
  await again(page); await again(other);
  check("tabs: both loaded again: each is in its workspace", await until(async () => await $("#ws-name").innerText() === first && await o("#ws-name").innerText() === name), [await $("#ws-name").innerText(), await o("#ws-name").innerText()]);
  check("tabs: and has its own draft", await at(o, "club") && await box(o, theirs), await o("#body").inputValue());
  for (const [channel, text] of [["lab", lab], ["general", mine]]) {
    await $("#channels button", { hasText: channel }).first().click(); await at($, channel);
    check(`tabs: the first has the one of #${channel}`, await box($, text), await $("#body").inputValue());
  }
  check("tabs: nothing of it is in a storage", !(await holding(page, [mine, lab, theirs])).length && !(await holding(other, [mine, lab, theirs])).length, await stored(page));

  // A message is on its way while the page goes: once the database has it already, once it never got there.
  b.twice = true; // the second time the database says 409, and the browser notes that
  for (const [how, reaches] of [["the database has it, the page never heard", true], ["it never got there", false]]) {
    const text = word(reaches ? "heard " : "unheard "), keys = [];
    let gone; const left = new Promise((ok) => { gone = ok; });
    await context.route(`${stack}/rest/v1/messages*`, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      keys.push(route.request().postDataJSON().idempotency_key);
      if (keys.length > 1) return route.continue();
      if (reaches) await route.fetch();
      gone(); // no answer
    });
    await $("#channels button", { hasText: "lab" }).first().click(); await at($, "lab");
    await $("#body").fill(text); await $("#send-btn").click(); await left;
    // The second time the page opens in the other workspace.
    if (!reaches) await page.evaluate((id) => history.replaceState(null, "", `#c=${id}`), club.id);
    await again(page); await at($, reaches ? "lab" : "club");
    const there = await until(async () => { const got = await all(text); return keys.length > 1 && got.length ? got : null; }, 15000);
    await until(async () => !await $("#messages .msg", { hasText: "傳送中" }).count());
    check(`tabs: loaded again while a message is sent (${how}): it is there once, in its own channel`, there?.length === 1 && there[0].channel_id === f.lab && there[0].workspace_id === f.ws && (await all(text)).length === 1, there);
    check("tabs: ... with the same key", keys.length === 2 && keys[0] === keys[1], keys);
    check(`tabs: ... and ${reaches ? "shows once" : "does not show in the other workspace"}`, await until(async () => await $("#messages .msg").filter({ hasText: text }).count() === (reaches ? 1 : 0)), await $("#messages").innerText());
    await context.unroute(`${stack}/rest/v1/messages*`);
  }
  check("tabs: nothing was sent by itself but those", (await f.messages()).filter((m) => [mine, lab].includes(m.body)).length === 0);

  // Links. The first tab is in the club now.
  b.leaving = true;
  await page.evaluate((id) => { location.hash = `c=${id}`; }, f.general);
  check("tabs: a link to a channel of the other workspace opens it there, with its draft", await until(async () => await $("#ws-name").innerText().catch(() => "") === first, 15000) && await at($, "general") && await box($, mine), [page.url(), await $("#body").inputValue()]);
  await page.evaluate((id) => { location.hash = `c=${id}`; }, club.id);
  await until(async () => await $("#ws-name").innerText().catch(() => "") === name, 15000); await at($, "club");
  await page.goBack();
  check("tabs: Back goes to the workspace before", await until(async () => await $("#ws-name").innerText().catch(() => "") === first, 15000) && await at($, "general"), page.url());

  // The database has it, and the answer got lost: the page says that it was not sent. To the other workspace and back.
  {
    const text = word("answerless "), keys = [], noise = b.log.length, row = $("#messages .msg").filter({ hasText: text });
    let hidden = true; // until it is sent again no read tells that it is there
    await context.route(`${stack}/rest/v1/messages*`, async (route) => {
      const asked = route.request();
      if (asked.method() === "POST") {
        keys.push(asked.postDataJSON().idempotency_key);
        if (keys.length > 1) { hidden = false; return route.continue(); }
        await route.fetch(); return route.abort();
      }
      if (!hidden || asked.method() !== "GET") return route.continue();
      if (new URL(asked.url()).searchParams.get("select") === "idempotency_key") return route.abort(); // whether it arrived
      try {
        const response = await route.fetch(), rows = await response.json();
        await route.fulfill({ response, json: Array.isArray(rows) ? rows.filter((m) => !keys.includes(m.idempotency_key)) : rows });
      } catch { await route.abort().catch(() => { /* its page is gone */ }); }
    });
    const failed = () => until(async () => await row.count() === 1 && await row.locator(".out-failed").isVisible(), 15000);
    await $("#channels button", { hasText: "lab" }).first().click(); await at($, "lab");
    await $("#body").fill(text); await $("#send-btn").click();
    check("tabs: no answer came: it says that it was not sent, and the database has it", await failed() && (await all(text)).length === 1, await $("#messages").innerText());
    await page.evaluate((id) => { location.hash = `c=${id}`; }, club.id);
    await until(async () => await $("#ws-name").innerText().catch(() => "") === name, 15000);
    check("tabs: ... in the other workspace nothing shows of it", await at($, "club") && !await row.count() && await box($, ""), await $("#messages").innerText());
    await page.evaluate((id) => { location.hash = `c=${id}`; }, f.lab);
    await until(async () => await $("#ws-name").innerText().catch(() => "") === first, 15000);
    check("tabs: ... back again it still says so, and is no draft", await at($, "lab") && await failed() && await box($, "") && keys.length === 1, [keys, await $("#messages").innerText()]);
    await row.getByRole("button", { name: "重送" }).click();
    check("tabs: ... sent again: with the same key, and it shows once", await until(async () => keys.length === 2 && await row.count() === 1 && !await row.locator(".out-failed, .out-now").count() && !/傳送中/.test(await row.innerText()), 15000) && keys[0] === keys[1], [keys, await $("#messages").innerText()]);
    const there = await all(text);
    check("tabs: ... and is in the database once", there.length === 1 && there[0].channel_id === f.lab, there);
    await context.unroute(`${stack}/rest/v1/messages*`);
    b.log.push(...b.log.splice(noise).filter((line) => !/Failed to load resource|access control checks/.test(line))); // the two that were cut off here
    await $("#channels button", { hasText: "general" }).first().click(); await at($, "general");
  }
  b.leaving = false;
  await bare(other); await again(other);
  check("tabs: the other tab is where it was all the time", await at(o, "club") && await o("#ws-name").innerText() === name && await box(o, theirs), [other.url(), await o("#body").inputValue()]);
  const none = "00000000-0000-4000-8000-000000000000";
  await page.evaluate((id) => { location.hash = `c=${id}`; }, none);
  check("tabs: a channel they may not open: they stay", await until(async () => page.url().endsWith(f.general)) && await $("#ws-name").innerText() === first, page.url());
  await other.close();
}

// ---- menu: another workspace made and gone to from the name at the top of the sidebar, and what is new in it ----
async function menu(b) {
  const { page, $, press } = b, f = await ready(b, `flows-menu-${run}@example.test`);
  await loadAgain(b);
  const names = async () => { await press($("#menu")); await press($("#ws-name")); }; // on a phone the sidebar comes first
  const opens = async (step, wanted) => check(`menu: ${step}`, await until(async () => await $("#app").isVisible() && await name() === wanted, 15000), await name());
  b.leaving = true; // going to a workspace loads the page again
  const name = () => $("#ws-name").textContent(), first = await name(), mw = () => api(f.token, "POST", "/rest/v1/rpc/my_workspaces", {});
  await names(); await press($('#ws-menu [data-key="add"]')); await page.keyboard.type("Second one"); await press($("#ws-new-go"));
  check("menu: made, opened, with #general", await until(async () => await $("#app").isVisible() && await name() === "Second one", 15000) && await until(async () => /general/.test(await $("#channels").textContent()), 5000), await name());
  const all = await mw(), two = all.workspaces.find((w) => w.name === "Second one");
  check("menu: the hub has the two, no news", all.owned === 2 && all.workspaces.length === 2 && !all.workspaces.some((w) => w.news), all);
  const m = await open({ width: b.width, height: b.height });
  try {
    const g = await ready(m, `flows-menu-guest-${run}@example.test`);
    const { token: link } = await api(f.token, "POST", "/functions/v1/api/owner/workspace-invites/create", { workspace_id: f.ws, role: "member", channel_ids: [f.general], max_uses: 1, valid_days: 1 });
    await api(g.token, "POST", "/functions/v1/api/owner/workspace-invites/accept", { token: link });
    const post = () => api(g.token, "POST", "/rest/v1/messages", { workspace_id: f.ws, channel_id: f.general, sender_kind: "human", sender_user_id: g.uid, type: "text", body: "hello there" });
    await post();
    await names();
    check("menu: news of the other one shows in the menu", await until(async () => /有新訊息|New messages/.test(await $(`#ws-menu [data-key="${f.ws}"]`).innerText()), 5000), await $("#ws-menu").innerText());
    await press($(`#ws-menu [data-key="${f.ws}"]`)); await opens("pressed, the first one opens", first);
    check("menu: open, it counts as looked at", await until(async () => !(await mw()).workspaces.find((w) => w.id === f.ws).news, 5000), await mw());
    await post(); await until(async () => /hello there[^]*hello there/.test(await $("#messages").innerText()), 8000);
    check("menu: a second message in the same minute is news for the hub until the page is left", (await mw()).workspaces.find((w) => w.id === f.ws).news === true);
    await names(); await press($(`#ws-menu [data-key="${two.id}"]`)); await opens("pressed, the other one opens", "Second one");
    check("menu: left, it was looked at", await until(async () => !(await mw()).workspaces.find((w) => w.id === f.ws).news, 4000), await mw());
    await names(); await press($(`#ws-menu [data-key="${f.ws}"]`)); await opens("and back", first);
  } finally { await m.context.close(); }
}

// Nothing wider than the screen, and what is tapped next is on it.
function walker({ page, width, height, press }, say) {
  const fits = async (step, next) => {
    let got;
    const ok = await until(async () => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth), r = await next.boundingBox();
      got = { wide, next: r };
      return wide <= width && r && r.x >= -0.5 && r.y >= -0.5 && r.x + r.width <= width + 0.5 && r.y + r.height <= height + 0.5;
    }, 5000);
    check(`${say}: ${step}: nothing runs off the side, and what to tap next is on the screen`, ok, got);
  };
  return { fits, tap: async (step, next) => { await fits(step, next); await press(next); } };
}

// ---- the product from end to end: sign in, make a channel with a bot in it, talk, and be answered ----
async function channel(b) {
  const { page, $ } = b;
  const f = await ready(b, `flows-channel-${run}@example.test`);
  check("channel: signed in through the mail, in #general", await $("#channel-title").innerText() === "# general", await $("#channel-title").innerText());
  const { connect_code } = await api(f.token, "POST", "/functions/v1/api/owner/connect", { workspace_id: f.ws, handle: "flowbot", channel_ids: [f.general], capabilities: ["echo"] });
  const bot = startBot(connect_code);
  const up = await until(async () => bot.child.exitCode !== null || (await api(f.token, "GET", `/rest/v1/connectors?workspace_id=eq.${f.ws}&select=last_poll_at`)).some((c) => c.last_poll_at), 30000);
  if (!up || bot.child.exitCode !== null) throw new Error(`the connector did not come up:\n${bot.said}`);
  await loadAgain(b);

  await $("#new-open").click();
  await $("#new-channel-name").click();
  await page.keyboard.type("launch");
  await $("#new-channel-bots label", { hasText: "flowbot" }).click();
  await $("#new-channel-submit").click();
  check("channel: the new channel opens", await until(async () => await $("#channel-title").innerText() === "# launch", 15000), [await $("#channel-title").innerText(), await $("#new-channel-msg").textContent()]);
  const [made] = await api(f.token, "GET", `/rest/v1/channels?workspace_id=eq.${f.ws}&name=eq.launch&select=id`);
  if (!made) throw new Error("the new channel is not in the database");
  // Sent before the server listens, a reply could be missed by the live connection.
  await until(() => b.live.has(made.id), 15000);

  const say = async (text) => { await $("#body").click(); await page.keyboard.type(text); await $("#send-btn").click(); };
  const plain = word("plain"), asked = word("asked");
  await say(`good morning ${plain}`);
  check("channel: a message without a name shows", await until(() => $("#messages .msg.human").filter({ hasText: plain }).count(), 15000));
  await say(`@flowbot ${asked}`);
  check("channel: the message to the bot shows", await until(() => $("#messages .msg.human").filter({ hasText: asked }).count(), 15000));
  // Without the page's timed re-read, only the live connection brings this in.
  const reply = $("#messages .msg.agent").filter({ hasText: "echo（收到" });
  const inDatabase = async () => (await f.messages()).filter((m) => m.channel_id === made.id && m.body?.includes("echo（收到")).map((m) => m.body);
  check("channel: the bot's reply shows, without a reload", await until(() => reply.filter({ hasText: asked }).filter({ visible: true }).count(), 30000), { "replies in the database": await inDatabase(), live: [...b.live], bot: bot.said });
  check("channel: it answered once, and only what was said to it", await reply.count() === 1 && !(await reply.allInnerTexts()).join().includes(plain), await reply.allInnerTexts());

  // The first message becomes a task for the bot. Its answer brings it to what waits, and a person says that it is done.
  const mine = $("#messages .msg.human").filter({ hasText: plain }).first(), /* what gives it to the bot quotes it */ task = $("#work li").filter({ hasText: plain }), waiting = () => $("#work-count [aria-hidden]").allTextContents().then((x) => x.join());
  check("work: nothing waits yet, and no number says so", await $("#work-open").isVisible() && await $("#work-count").isHidden());
  await mine.hover(); await mine.locator(".more-btn").click(); await $("#msg-menu button:last-child").click();
  await until(() => $("#task-add-bot option", { hasText: "flowbot" }).count());
  check("work: the title is filled in", await $("#task-add-title").inputValue() === `good morning ${plain}`, await $("#task-add-title").inputValue());
  await $("#task-add-goal").selectOption("new"); await $("#task-add-goal-name").fill("Spring trip");
  await $("#task-add-bot").selectOption({ label: "@flowbot" }); await $("#task-add-go").click();
  await $("#task-add-sheet").waitFor({ state: "hidden" });
  const inTable = async () => api(f.token, "POST", "/rest/v1/rpc/task_list", { p_workspace_id: f.ws });
  check("work: the bot replies, and by itself the side says that one waits", await until(async () => await waiting() === "1", 30000), { task: await inTable(), bot: bot.said });
  await mine.hover(); await mine.locator(".more-btn").click();
  check("work: the message knows its task", await $("#msg-menu button:last-child").innerText() === "打開任務", await $("#msg-menu button:last-child").innerText()); await page.keyboard.press("Escape");
  await $("#work-open").click(); await task.waitFor();
  const row = await task.innerText();
  check("work: it waits for me, by reply, with its bot and its channel", ["回覆了，請看是不是做完", "待你確認", "@flowbot", "launch"].every((x) => row.includes(x)) && await $('#work [data-group="you"] li').count() === 1, row);
  await picture(b, "work");
  await task.locator(".work-more").click(); await until(() => $("#task-log li").count().then((n) => n > 2));
  const log = await $("#task-log").innerText();
  check("work: its record says who did what", ["你 加入任務", "@flowbot 交回來"].every((x) => log.includes(x)), log); await page.keyboard.press("Escape");
  await task.locator("[data-do=return]").click();
  check("work: sent back, the bot gets it again and answers again", await until(async () => (await inTable())[0]?.state === "review" && (await api(f.token, "POST", "/rest/v1/rpc/task_history", { p_task_id: (await inTable())[0].task_id })).filter((x) => x.kind === "handed_in").length === 2 && await waiting() === "1", 30000), await inTable());
  await task.locator("[data-do=done]").click();
  check("work: done, nothing waits, and it is under its goal", await until(async () => await $("#work-count").isHidden() && await $("#work h2").allInnerTexts().then((x) => x.join()) === "Spring trip") && (await inTable())[0].state === "done", await inTable());
  await $("#work summary:visible").click(); await task.locator(".work-row").click();
  check("work: pressed, it leads to its message, marked", await until(() => $("#messages .msg.found").filter({ hasText: plain }).count()) && await $("#channel-title").innerText() === "# launch");
  // Failing somewhere this page does not look: only the connection of the work brings it.
  await $("#channels button", { hasText: "general" }).first().click(); await until(async () => await $("#channel-title").innerText() === "# general");
  const [again] = await inTable(); await api(f.token, "POST", `/functions/v1/api/owner/tasks/${again.task_id}/decide`, { decision: "return", note: "once more" });
  check("work: sent back elsewhere, the number comes here too", await until(async () => await waiting() === "1", 30000), await inTable());
  // Deleted elsewhere while its window is open here. The database tells no page of a row that is gone, only the note it writes.
  const said = async () => (await api(f.token, "GET", `/rest/v1/messages?channel_id=eq.${again.channel_id}&select=id`)).length, before = await said();
  await $("#work-open").click(); await task.locator(".work-more").click(); await until(() => $("#task-log li").count().then((n) => n > 2));
  b.taskGone = true;
  await api(f.token, "POST", `/functions/v1/api/owner/tasks/${again.task_id}/delete`, {});
  check("work: deleted elsewhere: the open window closes and says so, and the row and the number go", await until(async () => await $("#task-sheet").isHidden() && await $("#toast").innerText() === "這個任務看不到了" && !await task.count() && await $("#work-count").isHidden(), 10000), await $("#work").innerText());
  b.taskGone = false;
  // The same message again, and this time it is deleted here.
  await api(f.token, "POST", "/functions/v1/api/owner/tasks", { message_id: again.source_message_id });
  check("work: its message is still there and becomes a task again, which comes here by itself", await until(() => task.count(), 10000) && (await inTable())[0].state === "open");
  await task.locator(".work-more").click(); await $('#task-acts [data-do="delete"]').click(); await $("#ask").waitFor();
  check("work: it asks first", await $("#ask").innerText().then((x) => x.split(/\s*\n\s*/).join("|")) === "刪除這個任務？|原訊息會留著。|取消|刪除", await $("#ask").innerText());
  await $("#ask-no").click();
  check("work: not deleted when they think better of it", await $("#task-sheet").isVisible() && (await inTable()).length === 1);
  await $('#task-acts [data-do="delete"]').click(); await $("#ask-yes").click();
  check("work: deleted: the window and the row are gone, the messages are not", await until(async () => await $("#task-sheet").isHidden() && !await task.count()) && (await inTable()).length === 0 && await said() === before, await inTable());
}

// ---- a thread: opened from a message, answered, left, come back to, and read on another device ----
async function threads(b) {
  const { page, $, press, touch, width, height } = b, say = `threads ${width}`;
  const sql = (input) => execFileSync("sh", ["-c", `${process.env.PSQL} -qtAX -v ON_ERROR_STOP=1`], { input, encoding: "utf8" }).trim();
  const f = await ready(b, `flows-threads${width}-${run}@example.test`);
  const post = async (body, more) => (await api(f.token, "POST", "/rest/v1/messages", { workspace_id: f.ws, channel_id: f.general, sender_kind: "human", sender_user_id: f.uid, body, ...more }))[0];
  const rows = (where = "") => api(f.token, "GET", `/rest/v1/messages?channel_id=eq.${f.general}&select=id,body:body_text,thread_root_id,sender_kind${where}`);
  const title = word("title "), inLab = word("lab "), root = await post(title);
  await post(inLab, { channel_id: f.lab });
  // Messages to press on. Before the bot is here, so that the one with its name is not handed to it.
  const second = word("second "), choose = `pick a wonderful word ${word("choose ")}`, asksBot = word("named "), linked = word("linked ");
  const nextOne = await post(second);
  await post(choose); await post(`@flowbot ${asksBot}`); await post(`${linked} https://example.com/a`);
  await post([word("tall "), ...Array(30).fill("one more line")].join("\n"));
  const { connect_code } = await api(f.token, "POST", "/functions/v1/api/owner/connect", { workspace_id: f.ws, handle: "flowbot", channel_ids: [f.general], capabilities: ["echo"] });
  const bot = startBot(connect_code);
  const up = await until(async () => bot.child.exitCode !== null || (await api(f.token, "GET", `/rest/v1/connectors?workspace_id=eq.${f.ws}&select=last_poll_at`)).some((c) => c.last_poll_at), 30000);
  if (!up || bot.child.exitCode !== null) throw new Error(`the connector did not come up:\n${bot.said}`);
  await page.evaluate((id) => localStorage.setItem(`botdle.passkey-tip.${id}`, "off"), f.uid); // it would push the messages down under the mouse
  await loadAgain(b);
  await until(() => b.live.has(f.general), 15000);

  const said = (text) => $("#messages .msg").filter({ hasText: text }), under = (text) => $("#second-messages .msg").filter({ hasText: text });
  const row = said(title).locator(".thread-row"), pane = $("#thread"), box = $("#second-body");
  const shows = (what, ms = 15000) => until(async () => await what.count() === 1 && await what.isVisible(), ms);
  const opened = () => until(async () => await pane.isVisible() && await under(title).count() === 1, 15000);
  const closed = () => until(async () => await pane.isHidden() && await $("#body").isVisible(), 15000);
  const write = async (text, where = "#second-") => { await press($(`${where}body`)); await page.keyboard.type(text); };
  const answer = async (text) => { await write(text); await press($("#second-send-btn")); };
  const go = async (name) => { if (touch) await press($("#menu")); await press($("#channels button", { hasText: name }).first()); await until(async () => await $("#channel-title").innerText() === `# ${name}`, 15000); };

  // --- a press on the words of a message
  const bubble = (text) => said(text).locator(":scope > .text"), active = () => page.evaluate(() => document.activeElement?.id ?? "");
  const openedOn = (text, id) => until(async () => await pane.isVisible() && await under(text).count() === 1 && page.url() === `${home}#c=${f.general}&t=${id}`, 15000);
  const shut = async () => { await press($("#thread-close")); await closed(); };
  const stays = async () => { await page.waitForTimeout(600); return await pane.isHidden() && !page.url().includes("&t="); }; // one that opened late would be here by then
  const draft = word("kept ");
  await write(draft, "#");
  if (touch) await $("#body").blur();
  await press(bubble(title));
  check(`${say}: a press on its words opens the thread, and what was being written stays`, await openedOn(title, root.id) && await $("#body").inputValue() === draft, [page.url(), await $("#body").inputValue()]);
  if (!touch) {
    check(`${say}: with the cursor in the thread's box, and the channel still in use`, await until(async () => await active() === "second-body") && !await $("#channel").evaluate((x) => x.inert), await active());
    await press(bubble(second));
    check(`${say}: a press on another message changes to its thread`, await openedOn(second, nextOne.id), page.url());
    const size = await bubble(title).boundingBox();
    await bubble(title).click({ position: { x: 5, y: size.height / 2 } });
    check(`${say}: the bubble beside the words opens it too`, await openedOn(title, root.id), page.url());
  }
  await shut();
  await $("#body").fill("");

  if (!touch) {
    // Where a word of the message is on the screen.
    const at = async (word) => {
      await bubble(choose).scrollIntoViewIfNeeded();
      return bubble(choose).evaluate((x, word) => {
        const walk = document.createTreeWalker(x, NodeFilter.SHOW_TEXT);
        let n = walk.nextNode();
        while (!n.data.includes(word)) n = walk.nextNode();
        const range = document.createRange();
        range.setStart(n, n.data.indexOf(word)); range.setEnd(n, n.data.indexOf(word) + word.length);
        const r = range.getBoundingClientRect();
        return { x: r.x, y: r.y + r.height / 2, width: r.width };
      }, word);
    };
    const picked = () => page.evaluate(() => getSelection().toString().trim());
    let w = await at("wonderful");
    await page.mouse.dblclick(w.x + w.width / 2, w.y);
    check(`${say}: two presses open its thread, and select the word they were on`, await pane.isVisible() && await picked() === "wonderful", await picked());
    await shut();
    w = await at("wonderful");
    await page.mouse.move(w.x, w.y); await page.mouse.down(); await page.mouse.move(w.x + w.width, w.y, { steps: 5 }); await page.mouse.up();
    check(`${say}: a drag over its words opens nothing`, await stays() && await picked() !== "", await picked());
    await page.mouse.click(w.x + w.width / 2, w.y);
    check(`${say}: nor does the press that puts the selection away`, await stays() && await picked() === "", await picked());

    const looks = (what) => what.evaluate((x) => [getComputedStyle(x).backgroundColor, getComputedStyle(x).cursor]);
    const hovered = async (what) => {
      await page.mouse.move(0, 0);
      const before = await looks(what);
      await what.hover();
      await page.waitForTimeout(300); // a change of colour would be over
      return [before, await looks(what)];
    };
    const [was, is] = await hovered(bubble(second));
    check(`${say}: under the mouse, a message that opens changes colour and shows a hand`, was[0] !== is[0] && is[1] === "pointer", [was, is]);
    const notice = $("#messages .notice-line").first(), [n0, n1] = await hovered(notice);
    check(`${say}: a notice does neither`, String(n0) === String(n1) && n1[1] !== "pointer", [n0, n1]);
    await press(bubble(second)); await openedOn(second, nextOne.id);
    const [t0, t1] = await hovered($("#second-messages .msg > .text").first());
    check(`${say}: nor does a message that is in a thread`, String(t0) === String(t1) && t1[1] !== "pointer", [t0, t1]);
    await shut();
  }

  await press(bubble(asksBot).locator(".at-bot"));
  check(`${say}: the name of a bot opens the bot, not the thread`, await until(() => $("#bot-sheet").isVisible()) && await stays());
  await page.keyboard.press("Escape");
  await until(() => $("#bot-sheet").isHidden());
  // Kept from going there: no other host is asked.
  await page.evaluate(() => addEventListener("click", (e) => { if (e.target.closest("a")) e.preventDefault(); }, { capture: true, once: true }));
  await press(bubble(linked).locator("a"));
  check(`${say}: a link opens no thread`, await stays(), page.url());

  if (touch) {
    await press($("#body"));
    await press(bubble(second));
    check(`${say}: with the keyboard up, a press on a message only puts it away`, await stays() && await active() !== "body", await active());
    await press(bubble(second));
    check(`${say}: and the next one opens its thread`, await openedOn(second, nextOne.id), page.url());
    await shut();
  }
  if (touch && engine === "chromium") { // a finger that is held or moved: only Chromium's protocol can play it
    const cdp = await b.context.newCDPSession(page);
    const finger = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    await bubble(second).scrollIntoViewIfNeeded();
    const held = await bubble(second).boundingBox();
    await finger("touchStart", held.x + held.width / 2, held.y + held.height / 2);
    await page.waitForTimeout(800); // held down
    await finger("touchEnd");
    check(`${say}: a finger held on a message opens nothing`, await stays(), page.url());
    await page.evaluate(() => getSelection().removeAllRanges());
    if (await $("#msg-menu").isVisible()) await page.keyboard.press("Escape");

    const list = $("#messages"), top = () => list.evaluate((x) => x.scrollTop);
    await list.evaluate((x) => { x.scrollTop = x.scrollHeight; });
    const from = await top(), r = await list.boundingBox(), x = r.x + r.width / 2, y = r.y + r.height / 3;
    await finger("touchStart", x, y);
    for (let i = 1; i <= 8; i++) await finger("touchMove", x, y + i * 25);
    await finger("touchEnd");
    check(`${say}: a finger that scrolls the list opens nothing`, await until(async () => await top() < from) && await stays(), [from, await top()]);
    await cdp.detach();
  }
  // Gone again: what follows looks at a channel with the one message.
  sql(`delete from public.messages where channel_id = '${f.general}' and sender_kind = 'human' and id <> '${root.id}'`);
  b.live.clear(); await loadAgain(b);
  await until(() => b.live.has(f.general), 15000);

  // --- from a message
  check(`${say}: a message without answers has no row under it`, await shows(said(title)) && !await row.count());
  if (!touch) await said(title).hover();
  await press(said(title).locator(".more-btn"));
  const first = $("#msg-menu > *").first();
  check(`${say}: the menu of a message begins with it`, await first.innerText() === "開討論串", await $("#msg-menu").innerText());
  // The clipboard can't be read in every engine: what the page writes there is taken on its way.
  const link = `${home}#c=${f.general}&t=${root.id}`;
  const copies = async (step, button) => {
    await page.evaluate(() => {
      document.getElementById("toast").replaceChildren(); window.copied = null;
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.copied = text; } } });
    });
    await press(button);
    const told = await until(async () => (await $("#toast").textContent()).includes("討論串連結"));
    const got = await page.evaluate(() => window.copied);
    check(`${say}: copied ${step}: the link to the thread, and it says so`, told && got === link, [got, await $("#toast").textContent()]);
  };
  await copies("from the menu of a message", $("#msg-menu > *").filter({ hasText: "複製連結" }));
  check(`${say}: and no thread opens for that`, await pane.isHidden(), page.url());
  if (!touch) await said(title).hover();
  await press(said(title).locator(".more-btn"));
  await press(first);
  check(`${say}: the thread opens with its message, and the address has it`, await opened() && page.url() === link, page.url());
  await copies("above the thread", $("#thread-copy"));
  const arrived = (p) => until(async () => await p.locator("#thread").isVisible() && await p.locator("#second-messages .msg").filter({ hasText: title }).count() === 1 && p.url() === link, 15000);
  const tab = await b.context.newPage();
  await tab.goto(link);
  check(`${say}: the link in a new tab of who is signed in opens the thread`, await arrived(tab), tab.url());
  await tab.close();

  // --- the link, by someone who has to sign in first
  for (const way of ["the code of the mail", "the button of the mail, in a new tab"]) {
    const o = await open({ width, height, touch, noTick: true });
    try {
      await o.page.goto(link);
      await o.$("#login-form").waitFor();
      const email = `flows-threads${width}-${run}@example.test`;
      later(email, 2); // the next mail is not asked for in the same second
      const sent = await askMail(o, email);
      let there = o.page;
      if (way.startsWith("the code")) await enter(o, sent.code);
      else {
        there = await o.context.newPage();
        await there.goto(sent.link);
        await there.locator("#login-link-go").click();
      }
      check(`${say}: signed out, then in with ${way}: in the thread of the link`, await arrived(there), there.url().split("token_hash")[0]);
      check(`${say}: ${way}: no error in its console`, !o.log.length && !o.strays.length, [...o.log, ...o.strays]);
    } finally { await o.context.close(); }
  }
  const at = await pane.boundingBox(), talk = await $("#talk").boundingBox(), reachable = () => $("#channel").evaluate((x) => !x.inert);
  check(`${say}: ${touch ? "over the whole page" : "beside the channel, which can still be written in"}`, touch
    ? at.x === 0 && at.y === 0 && at.width === width && at.height === height && !await reachable()
    : at.x + at.width === width && at.width >= 320 && talk.x + talk.width <= at.x + 1 && talk.width >= 320 && await reachable(), [at, talk]);

  // --- answers: only there, and a bot only when it is named
  const plain = word("plain "), asked = word("asked ");
  await answer(plain);
  check(`${say}: my answer shows in it`, await shows(under(plain)));
  check(`${say}: and is under that message in the database`, await until(async () => (await rows()).find((m) => m.body === plain)?.thread_root_id === root.id), await rows());
  await answer(`@flowbot ${asked}`);
  const echo = under("echo（收到");
  check(`${say}: the bot that is named answers in it, without a reload`, await until(async () => await echo.filter({ hasText: asked }).count() === 1, 30000), { rows: await rows(), bot: bot.said });
  const bots = (await rows("&sender_kind=eq.agent")).filter((m) => m.body?.includes("echo（收到"));
  check(`${say}: once, and it heard nothing of the answer without its name`, bots.length === 1 && bots[0].thread_root_id === root.id && !bots[0].body.includes(plain), bots);
  check(`${say}: none of it is in the channel`, !await said(plain).count() && !await said(asked).count(), await $("#messages").innerText());

  // --- what a finger or a mouse has to hit, and that the second box and list look like the first
  // The clear edge around a small button (::before) can be pressed too.
  const small = await page.evaluate((least) => [...document.querySelectorAll("#thread button, #thread textarea, .thread-row")].flatMap((x) => {
    const r = x.getBoundingClientRect(), edge = getComputedStyle(x, "::before"), more = edge.position === "absolute" && edge.content !== "none";
    const [w, h] = ["width", "height"].map((k) => Math.max(r[k], more ? parseFloat(edge[k]) : 0));
    return r.width && r.height && (w < least - 0.5 || h < least - 0.5) ? [[x.id || x.className, w, h]] : [];
  }), touch ? 44 : 24);
  check(`${say}: everything to press in it is large enough`, !small.length, small);
  if (!touch) {
    const unlike = await page.evaluate(() => {
      const looks = ["display", "position", "flexDirection", "alignItems", "gap", "paddingTop", "paddingBottom", "paddingLeft", "paddingRight", "fontSize", "fontWeight", "lineHeight", "color", "backgroundColor", "borderTopWidth", "borderTopColor", "borderRadius", "overflowY", "zIndex", "listStyleType"], off = [];
      for (const x of document.querySelectorAll("#thread [data-part]")) {
        const like = document.getElementById(x.dataset.part);
        if (!like) { off.push(`${x.id}: nothing like it`); continue; }
        if (like.hidden !== x.hidden || [x, like].some((y) => y.matches(":focus-within"))) continue; // the one written in has its ring
        const a = getComputedStyle(like), c = getComputedStyle(x);
        const apart = (k) => k === "backgroundColor" && x.dataset.part === "reply-to"; // on the ground of a thread it needs another one
        for (const k of looks) if (apart(k) ? c[k] === getComputedStyle(document.getElementById("thread")).backgroundColor : a[k] !== c[k]) off.push(`${x.id} ${k}: ${a[k]} / ${c[k]}`);
      }
      return off;
    });
    check(`${say}: the second list and box look like those of the channel`, !unlike.length, unlike);
  }

  // --- Back, and the row
  await page.goBack();
  check(`${say}: Back closes it and stays in the channel`, await closed() && page.url() === `${home}#c=${f.general}`, page.url());
  check(`${say}: the message says how many answers it has, none of them new`, await until(async () => /3 則回覆/.test(await row.innerText())) && !/則新/.test(await row.innerText()), await row.innerText());
  await press(row);
  check(`${say}: the row opens it`, await opened() && await shows(under(plain)));

  // --- the page is open already, as an installed app is, and only what is after # changes
  const follow = (hash) => page.evaluate((to) => { document.getElementById("toast").replaceChildren(); window.stayed = true; location.hash = to; }, hash);
  await press($("#thread-close")); await closed();
  await go("lab");
  await follow(`c=${f.general}&t=${root.id}`);
  check(`${say}: a link followed with the page open: in its thread, without loading again`, await opened() && page.url() === link && await page.evaluate(() => window.stayed === true), page.url());
  await press($("#thread-close")); await closed();

  // --- links to what isn't there, or isn't theirs
  const outsider = await open({ width, height, touch, noTick: true });
  let notMine;
  try {
    const g = await ready(outsider, `flows-threads${width}-other-${run}@example.test`);
    const [m1] = await api(g.token, "POST", "/rest/v1/messages", { workspace_id: g.ws, channel_id: g.general, sender_kind: "human", sender_user_id: g.uid, body: word("not yours ") });
    notMine = `c=${g.general}&t=${m1.id}`;
  } finally { await outsider.context.close(); }
  const nothing = async (from, hash, wanted, ends = from) => {
    await go(from);
    await follow(hash);
    const got = await until(async () => await $("#toast").textContent());
    const stays = await until(async () => await pane.isHidden() && page.url() === `${home}#c=${f[ends]}`);
    check(`${say}: ${wanted[0]}: says so, and #${ends} is open`, got === wanted[1] && stays, [got, page.url()]);
  };
  const noChannel = "沒有這個頻道，或你沒有權限打開。", noThread = "沒有這個討論串，或你沒有權限打開。", none = crypto.randomUUID();
  await nothing("general", notMine, ["a link to another person's channel", noChannel]);
  await nothing("general", `c=${none}&t=${none}`, ["a link to a channel that isn't there, in the same words", noChannel]);
  await nothing("lab", `c=${f.general}&t=${none}`, ["a link to a thread that isn't there, from another channel", noThread], "general");
  await nothing("general", `c=${f.general}&t=${none}`, ["a link to a thread that isn't there, in the open channel", noThread]);
  await shows(row); await press(row); await opened();

  if (touch) { // the page is made lower than the window, as where a browser counts a bar of its own that isn't there
    const ends = () => page.evaluate(() => ["body", "#thread", '#thread [data-part="composer"]'].map((q) => Math.round(document.querySelector(q).getBoundingClientRect().bottom)));
    const whole = await ends();
    await page.evaluate(() => { document.body.style.height = `${innerHeight - 56}px`; });
    const lower = await ends();
    await page.evaluate(() => { document.body.style.height = ""; });
    check(`${say}: the thread and its text box end where the page ends, also when that is lower`, whole.every((y) => y === height) && lower.every((y) => y === height - 56), { whole, lower });
  }

  // --- drafts: one for the channel, one for the thread
  const mine = word("draft"), theirs = word("channel");
  await write(mine);
  if (touch) { await press($("#thread-close")); await closed(); }
  await write(theirs, "#");
  await go("lab");
  check(`${say}: another channel closes the thread and has none of its text`, await closed() && await shows(said(inLab)) && await $("#body").inputValue() === "", await $("#body").inputValue());
  await go("general");
  check(`${say}: back again: the text for the channel is there`, await until(async () => await $("#body").inputValue() === theirs), await $("#body").inputValue());
  await shows(row); await press(row); await opened();
  check(`${say}: and that for the thread is in the thread`, await until(async () => await box.inputValue() === mine), await box.inputValue());
  b.leaving = true; await loadAgain(b);
  check(`${say}: loaded again, the thread is open, with its answers and its text`, await opened() && await shows(under(plain)) && await box.inputValue() === mine && await $("#body").inputValue() === theirs, [page.url(), await box.inputValue(), await $("#body").inputValue()]);
  check(`${say}: and the channel still has none of the answers`, await said(title).count() === 1 && !await said(plain).count() && !await said(asked).count(), await $("#messages").innerText());
  await box.fill("");

  // --- the connection is gone for a while
  const away = word("away "), other = word("meanwhile ");
  b.cut = true; await b.context.setOffline(true);
  await answer(away);
  const again = under(away).locator(".out-failed button").first();
  check(`${say}: without a connection the answer says that it wasn't sent`, await until(() => again.isVisible(), 20000), await $("#second-messages").innerText());
  await post(other, { thread_root_id: root.id });
  await b.context.setOffline(false);
  await until(async () => !await again.count() || await again.click({ timeout: 1000 }).then(() => true, () => false));
  check(`${say}: connected again, it goes out, once`, await until(async () => (await rows()).filter((m) => m.body === away && m.thread_root_id === root.id).length === 1) && await until(async () => !await under(away).locator(".out-failed").count() && await under(away).count() === 1), await rows());
  check(`${say}: and what was said meanwhile comes in, here only`, await shows(under(other), 30000) && !await said(other).count() && !await said(away).count(), await $("#second-messages").innerText());
  b.cut = false;

  // --- read on one device is read on the other
  const m = await open({ width, height, touch, noTick: true });
  try {
    await m.page.goto(home);
    const session = await page.evaluate(() => Object.entries(localStorage).filter(([k]) => /^sb-.+-auth-token$|^botdle\.(guide|passkey-tip)\./.test(k)));
    await m.page.evaluate((all) => { for (const [k, v] of all) localStorage.setItem(k, v); }, session);
    m.leaving = true; await m.page.reload(); await signedIn(m); m.leaving = false;
    const theirRow = m.$("#messages .msg").filter({ hasText: title }).locator(".thread-row"), says = () => theirRow.innerText();
    check(`${say}: another device: nothing is new there`, await until(async () => /5 則回覆/.test(await says())) && !/則新/.test(await says()), await says());
    await until(() => m.live.has(f.general), 15000);
    if (touch) await press($("#thread-close")); else await page.keyboard.press("Escape");
    await closed();
    await post(`@flowbot ${word("more ")}`, { thread_root_id: root.id });
    check(`${say}: the bot answers while the thread is closed: both say that one is new`, await until(async () => /1 則新/.test(await row.innerText()) && /1 則新/.test(await says()), 30000), [await row.innerText(), await says(), bot.said]);
    await press(row); await opened(); await until(async () => await echo.count() === 2);
    await until(async () => sql(`select count(*) from private.thread_reads where root_id = '${root.id}' and seen_at >= (select max(created_at) from public.messages where thread_root_id = '${root.id}' and sender_kind = 'agent')`) !== "0", 10000);
    await m.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    check(`${say}: read here, the other device says so when it is looked at again`, await until(async () => !/則新/.test(await says()), 10000), await says());
    check(`${say}: another device: no error in its console`, !m.log.length && !m.strays.length, [...m.log, ...m.strays]);
  } finally { await m.context.close(); }

  // --- a hit of the search is opened in its thread
  await page.goBack(); await closed();
  await press($("#search-open")); await $("#search-text").waitFor(); await page.keyboard.type(plain.trim());
  const hit = $("#search-results .hit").filter({ hasText: plain.trim() }); await hit.first().waitFor(); await press(hit.first());
  check(`${say}: found by the search, an answer is shown in its thread`, await opened() && await until(() => $("#second-messages .msg.found").filter({ hasText: plain }).count()), page.url());
  await picture(b, "found");

  // --- another workspace, and back
  await page.goBack(); await closed();
  b.leaving = true; // going to a workspace loads the page again
  const names = async () => { if (touch) await press($("#menu")); await press($("#ws-name")); }, named = (want) => until(async () => await $("#app").isVisible() && (await $("#ws-name").textContent() === want), 15000);
  const here = await $("#ws-name").textContent();
  await press(row); await opened();
  if (touch) { await press($("#thread-close")); await closed(); }
  await names(); await press($('#ws-menu [data-key="add"]')); await page.keyboard.type("Second one"); await press($("#ws-new-go"));
  check(`${say}: another workspace: no thread is open there`, await named("Second one") && await closed() && !page.url().includes("&t="), page.url());
  await names(); await press($(`#ws-menu [data-key="${f.ws}"]`));
  check(`${say}: and back, the message still has its answers`, await named(here) && await until(async () => /7 則回覆/.test(await row.innerText())), page.url());
  await names(); await press($("#ws-menu [data-key]").filter({ hasText: "Second one" })); await named("Second one");
  await follow(`c=${f.general}&t=${root.id}`);
  check(`${say}: a link followed in another workspace goes back and opens the thread`, await named(here) && await arrived(page), page.url());
  await press($("#thread-close")); await closed();
  b.leaving = false;

  // --- the message is deleted while an answer to it is being written
  await press(row); await opened(); await shows(under(plain));
  await write(word("late "));
  b.gone = true; // the database refuses the answer
  sql(`delete from public.messages where id = '${root.id}'`);
  await press($("#second-send-btn"));
  check(`${say}: its message deleted this moment: said in words`, await until(async () => /原訊息(剛被刪除|已刪除)/.test(await $("#second-messages").innerText())), await $("#second-messages").innerText());
}

// ---- a phone ----
async function phone(b) {
  const { page, $, press, width, height } = b, say = `phone ${width}`;
  // What a bot said that the live connection told the page of, and the page's reads of messages: `gate` holds them back.
  const told = new Set(), reads = { open: new Set(), gate: null };
  page.on("websocket", (ws) => ws.on("framereceived", ({ payload }) => {
    if (!String(payload).includes('"postgres_changes"')) return;
    const frame = JSON.parse(payload), { type, table, record } = (frame.payload ?? frame[4])?.data ?? {};
    if (type !== "INSERT" || table !== "messages" || record.sender_kind !== "agent") return;
    told.add(record.id);
    reads.gate?.release();
  }));
  for (const end of ["requestfinished", "requestfailed"]) page.on(end, (r) => reads.open.delete(r));
  page.on("framenavigated", () => reads.open.clear()); // what the page before was still reading may never be said to end
  await page.route((url) => url.href.startsWith(`${stack}/rest/v1/messages?`), async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await reads.gate?.held;
    reads.open.add(route.request());
    await route.fallback().catch(() => {}); // the page may have been loaded again meanwhile
  });
  const f = await ready(b, `flows-phone${width}-${run}@example.test`);
  const needle = word("needle");
  await api(f.token, "POST", "/rest/v1/messages", { workspace_id: f.ws, channel_id: f.general, sender_kind: "human", sender_user_id: f.uid, body: `keep ${needle} here` });
  const { connect_code } = await api(f.token, "POST", "/functions/v1/api/owner/connect", { workspace_id: f.ws, handle: "flowbot", channel_ids: [f.general, f.lab], capabilities: ["echo"] });
  const bot = startBot(connect_code);
  const up = await until(async () => bot.child.exitCode !== null || (await api(f.token, "GET", `/rest/v1/connectors?workspace_id=eq.${f.ws}&select=last_poll_at`)).some((c) => c.last_poll_at), 30000);
  if (!up || bot.child.exitCode !== null) throw new Error(`the connector did not come up:\n${bot.said}`);
  await loadAgain(b);

  const { fits, tap } = walker(b, say);
  const title = $("#channel-title"), lab = $("#channels button", { hasText: "lab" });
  const within = async (sheet) => { const r = await $(sheet).boundingBox(); return r && r.x >= -0.5 && r.y >= -0.5 && r.x + r.width <= width + 0.5 && r.y + r.height <= height + 0.5; };

  await tap("signed in", $("#menu"));
  check(`${say}: the drawer opens with the channel list`, await until(async () => await lab.isVisible() && await $("#channels button", { hasText: "general" }).isVisible()));
  await tap("drawer open", lab);
  check(`${say}: a tap on the other channel closes the drawer`, await until(() => $("#sidebar").isHidden(), 5000));
  check(`${say}: and the title is that channel's`, await until(async () => await title.innerText() === "# lab", 5000), await title.innerText());

  // Sent before the server listens, a reply could be missed by the live connection.
  check(`${say}: the live connection of the channel is up`, await until(() => b.live.has(f.lab), 15000), [...b.live]);
  // The page reads again by itself after sending, and a quick bot's reply can be in that. So the bot sleeps until those
  // reads are answered, and any later one waits until the live connection has told of the reply: without that, never.
  bot.child.kill("SIGSTOP");
  const said = word("hello");
  await tap("in the channel", $("#body"));
  await page.keyboard.type(`@flowbot ${said}`);
  await pickFile(b, { name: "shot.png", mimeType: "image/png", buffer: png(64, 48) });
  await tap("with a picture picked", $("#send-btn"));
  const sent = Date.now();
  const mine = $("#messages .msg.human").filter({ hasText: said });
  check(`${say}: the message shows`, await until(() => mine.count(), 15000));
  if (!await until(() => mine.and($(':not([data-id^="out-"])')).count(), 15000)) throw new Error("the page never read its own message back");
  reads.gate = hold();
  if (!await until(() => !reads.open.size, 15000)) throw new Error("a read of the messages was never answered");
  bot.child.kill("SIGCONT");
  const reply = $("#messages .msg.agent").filter({ hasText: "echo（收到" }).filter({ hasText: said });
  const replied = await until(() => reply.count(), 30000);
  if (replied) console.log(`     the bot's reply showed after ${((Date.now() - sent) / 1000).toFixed(1)} s`);
  check(`${say}: the bot's reply shows without a reload, over the live connection`, replied && told.has(await reply.getAttribute("data-id")), { live: [...b.live], told: [...told], bot: bot.said });
  reads.gate.release();
  const loaded = () => mine.locator("img").evaluateAll((n, from) => n.map((i) => i.src.startsWith(from) ? i.naturalWidth : 0), `${stack}/storage/v1/`);
  check(`${say}: its picture loads from Storage`, await until(async () => (await loaded()).includes(64), 15000), [await loaded(), await mine.innerHTML().catch(() => "")]);

  await tap("after the reply", $("#search-open"));
  const sheet = await until(async () => { const r = await $("#search-sheet").boundingBox(); return r && Math.abs(r.x) <= 1 && Math.abs(r.y) <= 1 && Math.abs(r.width - width) <= 1 && Math.abs(r.height - height) <= 1; }, 5000);
  check(`${say}: search fills the whole screen`, sheet, await $("#search-sheet").boundingBox());
  await fits("search open", $("#search-text"));
  await page.keyboard.type(needle);
  const hit = $("#search-results .hit").filter({ hasText: needle });
  await hit.waitFor();
  await tap("found", hit);
  const found = $("#messages .msg").filter({ hasText: `keep ${needle} here` });
  check(`${say}: the hit opens its channel`, await until(async () => await title.innerText() === "# general", 8000), await title.innerText());
  check(`${say}: and shows the message`, await until(async () => { const r = await found.boundingBox({ timeout: 500 }).catch(() => null); return r && r.y >= 0 && r.y + r.height <= height; }, 8000));

  const name = `Flow ${width}`, gear = $("#set-open"), language = $("#account-lang"), menu = $("#set-look .to-account");
  await tap("back from search", $("#menu"));
  await tap("drawer open again", gear);
  await tap("settings open", $("#me-open"));
  await tap("the account", $("#me-input"));
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(name);
  await tap("name typed", $("#me-save"));
  check(`${say}: the name is saved`, await until(async () => await $("#me-name").textContent() === name, 8000), await $("#me-name").textContent());
  await tap("back to the kinds", $("#set-back"));
  await tap("to the language", $("#look-open"));
  await tap("general and appearance", menu);
  await fits("the account menu, from the settings", language);
  await language.selectOption("en");
  check(`${say}: the language changes`, await until(async () => await page.evaluate(() => document.documentElement.lang) === "en"));
  await loadAgain(b);
  await tap("after a reload", $("#menu"));
  await tap("drawer after a reload", gear);
  await tap("the account after a reload", $("#me-open"));
  check(`${say}: the name is kept`, await until(async () => await $("#me-input").inputValue() === name, 8000), await $("#me-input").inputValue());
  await tap("back to the kinds, after a reload", $("#set-back"));
  await tap("the language after a reload", $("#look-open"));
  check(`${say}: the settings fit on the screen`, await until(() => within("#settings-sheet"), 5000), await $("#settings-sheet").boundingBox());
  await fits("in the settings", $("#set-main .sheet-close"));
  await tap("general and appearance after a reload", menu);
  check(`${say}: the language is kept`, await language.inputValue() === "en" && await page.evaluate(() => document.documentElement.lang) === "en", await language.inputValue());
  await fits("at the end", $("#signout"));
}

// ---- switching channels ----
// Settled: the title is the channel's, every message on the page is its own, its latest one among them, and the view is
// at the bottom. Timed in the page, from the click event itself to the first frame of which all that holds, and holds
// for two more: that is how we know it stayed, not time anyone waits, so those are not counted. If it does not, it
// starts over.
// What only moves for show (the 200 ms of the change, a drawer sliding away) is not waited for: the content is there.
// Then watched for `stay` ms more: `strayed` counts samples off that lasted two frames (one can be taken between a
// picture arriving and the page following it). `turns`: how long each animation of the conversation takes.
const arm = (page, name, tag, stay) => page.evaluate(([name, tag, stay]) => {
  window.switched = new Promise((done) => addEventListener("click", () => {
    const from = performance.now(), ol = document.getElementById("messages"), title = document.getElementById("channel-title");
    const moving = new Map();
    let held = 0, since = null, ms = null, off = 0, strayed = 0;
    requestAnimationFrame(function frame() {
      const passed = performance.now() - from;
      for (const a of document.getAnimations()) moving.set(a, a.effect.target === ol && !a.effect.pseudoElement ? a.effect.getComputedTiming().endTime : null);
      const rows = [...ol.querySelectorAll(":scope > li.msg")];
      const got = { title: title.textContent, rows: rows.length, others: rows.filter((r) => !r.textContent.includes(tag)).length,
        latest: !!rows.at(-1)?.textContent.includes(`last ${tag}`), gap: Math.round(ol.scrollHeight - ol.scrollTop - ol.clientHeight) };
      const ok = got.title === `# ${name}` && got.rows > 0 && !got.others && got.latest && got.gap < 2;
      if (ms === null) {
        if (!ok) held = 0; else if (!held++) since = passed;
        if (held === 3) ms = since;
      }
      else { off = ok ? 0 : off + 1; if (off === 2) strayed++; }
      if (ms === null ? passed < 6000 : passed < ms + stay) requestAnimationFrame(frame);
      else done({ ms: ms === null ? null : Math.round(ms), strayed, got, animations: moving.size, turns: [...moving.values()].filter((x) => x !== null) });
    });
  }, { capture: true, once: true }));
}, [name, tag, stay]);
// How far the view is from the newest message over 30 frames, at the most; the first two are left to the page. `seen`
// tells a failure apart, one frame off from staying off: gap@scrollTop/scrollHeight, each time it changed.
const offNewest = (page) => page.evaluate(() => new Promise((done) => {
  const ol = document.getElementById("messages"), frames = [];
  requestAnimationFrame(function frame() {
    frames.push([Math.round(ol.scrollHeight - ol.scrollTop - ol.clientHeight), Math.round(ol.scrollTop), ol.scrollHeight]);
    if (frames.length < 32) return requestAnimationFrame(frame);
    const seen = frames.map(([gap, top, tall], i) => `${i}: ${gap}@${top}/${tall}`).filter((x, i, all) => !i || x.split(" ")[1] !== all[i - 1].split(" ")[1]);
    done({ off: Math.max(...frames.slice(2).map((x) => x[0])), seen: seen.join(", ") });
  });
}));
const median = (all) => { const a = [...all].sort((x, y) => x - y), mid = a.length >> 1; return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2; };
function hold() { let release; const held = new Promise((ok) => { release = ok; }); return { held, release }; }

async function switching(b) {
  const { page, $, press, touch, width } = b, say = `switch ${width}`;
  const f = await ready(b, `flows-switch${width}-${run}@example.test`);
  const names = ["general", "lab", "ops", "qa"], tags = Object.fromEntries(names.map((n) => [n, word(`in-${n}-`)]));
  for (const name of ["ops", "qa"]) f[name] = (await api(f.token, "POST", "/rest/v1/channels", { workspace_id: f.ws, name, created_by: f.uid }))[0].id;
  // 85 messages in each, the one before the latest with a picture. A request each: rows of one request share their
  // created_at, and the page asks for nothing else to order by, so two reads could give them in two orders and move
  // the view. What has to come last is sent after the rest.
  const shot = png(360, 240);
  for (const name of names) {
    const row = (body, more) => ({ workspace_id: f.ws, channel_id: f[name], sender_kind: "human", sender_user_id: f.uid, body: `${tags[name]} ${body}`, ...more });
    for (let from = 0; from < 83; from += 8) await Promise.all(Array.from({ length: Math.min(8, 83 - from) }, (_, i) => api(f.token, "POST", "/rest/v1/messages", row(`message ${from + i}`))));
    const slot = await api(f.token, "POST", "/functions/v1/api/owner/attachments", { channel_id: f[name], name: `${name}.png`, mime: "image/png", size: shot.length });
    const put = await fetch(slot.upload_url.replace("http://kong:8000", stack), { method: "PUT", headers: { apikey: KEY, "Content-Type": "image/png" }, body: shot });
    if (!put.ok) throw new Error(`upload: ${put.status} ${await put.text()}`);
    await api(f.token, "POST", "/rest/v1/messages", row("picture", { attachments: [slot.attachment] }));
    await api(f.token, "POST", "/rest/v1/messages", { ...row(""), body: `last ${tags[name]}` });
  }

  // The network of a real visit: a local stack answers in no time, which would hide a channel that is read before it is
  // shown. Every read takes 150 ms more; how far messages are with the bots takes `slow`. And what a step holds back.
  const net = { pictures: null, reads: new Map(), open: new Set(), held: 0, at: 0, slow: 150 };
  // No read under way but those held back, and for long enough that none is about to follow.
  const quiet = () => until(() => net.open.size === net.held && Date.now() - net.at > 400, 15000);
  const done = (r) => { if (net.open.delete(r)) net.at = Date.now(); };
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  await page.route(`${stack}/rest/v1/**`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const url = new URL(route.request().url()), slow = /\/(message_state_log|delivery_events)$/.test(url.pathname);
    net.open.add(route.request());
    net.at = Date.now();
    await new Promise((ok) => setTimeout(ok, slow ? net.slow : 150));
    const gate = net.reads.get(url.searchParams.get("channel_id")?.slice(3));
    if (gate) { net.held++; await gate.held; net.held--; }
    await route.fallback().catch(() => {}); // the page may have been loaded again meanwhile
  });
  await page.route(`${stack}/storage/v1/object/sign/**`, async (route) => {
    await net.pictures?.held;
    await route.fallback().catch(() => {});
  });

  const button = (name) => $("#channels button", { hasText: name });
  const click = async (name) => {
    if (touch) await press($("#menu"));
    await press(button(name));
  };
  const go = async (name, stay = 300) => {
    if (touch) await press($("#menu"));
    await button(name).waitFor();
    await arm(page, name, tags[name], stay);
    await press(button(name));
    return page.evaluate(() => window.switched);
  };
  // Read to the end and listening: from then on the page keeps the channel.
  const read = (name) => until(() => b.live.has(f[name]), 15000);
  const fresh = async () => {
    await quiet();
    b.live.clear();
    page.once("framenavigated", () => net.open.clear()); // what the page before was still reading may never be said to end
    await loadAgain(b);
    await read("general");
  };

  // Opened for the first time, the first of them with the page's first click. How far the messages are with the bots
  // takes 1.5 s here: showing them must not wait for that.
  const firsts = [], seen = [];
  await fresh();
  net.slow = 1500;
  for (const name of names.slice(1)) {
    b.live.delete(f[name]);
    firsts.push({ name, ...await go(name) });
    await read(name);
  }
  net.slow = 150;

  // Pictures that arrive late: on a first open, and after coming back to a channel that was left scrolled up. All of it
  // with less motion asked for, so that nothing may move; the other switches are without that, and each must.
  await quiet();
  net.pictures = hold();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await fresh();
  const picture = () => page.evaluate(() => { const ol = document.getElementById("messages"), img = ol.querySelector(".photo img"); return img && { loaded: img.naturalWidth, height: img.getBoundingClientRect().height, tall: ol.scrollHeight }; });
  const arrives = async (when) => {
    const before = await until(picture);
    check(`${say}: ${when}: the picture is still on its way`, before && !before.loaded, before);
    net.pictures.release();
    await until(async () => (await picture())?.loaded, 15000);
    const after = await picture();
    check(`${say}: ${when}: its arrival moves the end of the conversation`, after?.tall > before?.tall + 80, [before, after]);
    const { off, seen } = await offNewest(page);
    check(`${say}: ${when}: the view is at the newest message and stays there`, off < 2, `${off} px from it; frame ${seen}`);
  };
  const late = await go("lab");
  check(`${say}: a first open with its picture held back settles`, late.ms !== null && !late.strayed, late);
  await arrives("a late picture on a first open");

  net.pictures = hold();
  b.live.delete(f.ops);
  const still = [late, await go("ops")];
  await read("ops");
  await page.evaluate(() => { const ol = document.getElementById("messages"); ol.scrollTop = ol.scrollHeight / 3; });
  check(`${say}: scrolled up, the way down is offered`, await until(() => $("#to-latest").isVisible()), await picture());
  still.push(await go("qa"));
  await read("qa"); // all four have now been read, and are kept
  const back = await go("ops", 1000); // until it has been read again
  check(`${say}: back in a channel left scrolled up: at the newest message, and it stays there`, back.ms !== null && !back.strayed, back);
  await arrives("a late picture after coming back");
  net.pictures = null;
  still.push(back);
  check(`${say}: with reduced motion nothing is animated`, await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches) && still.every((x) => x.got.rows > 0 && !x.animations), still.map((x) => [x.got.title, x.got.rows, x.animations]));
  await page.emulateMedia({ reducedMotion: "no-preference" });

  // Seen before.
  for (let i = 0; i < 12; i++) { const name = names[i % names.length]; seen.push({ name, ...await go(name) }); }

  const settled = (all) => all.filter((x) => x.ms === null || x.strayed);
  const times = (all) => all.map((x) => x.ms ?? Infinity);
  const told = (what, all) => console.log(`     ${say}: ${what}, ${all.length} times: fastest ${Math.min(...times(all))} ms, median ${median(times(all))} ms, slowest ${Math.max(...times(all))} ms (${times(all).sort((x, y) => x - y).join(" ")})`);
  told("seen channel, click to settled", seen);
  told("first open, click to settled", firsts);
  check(`${say}: a channel seen before is settled within 100 ms, median of ${seen.length}`, seen.length >= 12 && median(times(seen)) <= 100, `${median(times(seen))} ms: ${times(seen).join(" ")}`);
  check(`${say}: a channel opened for the first time shows its messages within 1 s, all ${firsts.length} times`, Math.max(...times(firsts)) <= 1000, firsts.map((x) => [x.name, x.ms]));
  const all = [...firsts, ...seen];
  check(`${say}: after every switch the view is at the newest message and stays there`, !settled(all).length, settled(all));
  const turns = all.map((x) => x.turns), took = turns.flat().map(Math.round);
  console.log(`     ${say}: the change takes ${took.length ? `${Math.min(...took)}-${Math.max(...took)}` : "no"} ms (${took.length} animations)`);
  check(`${say}: every change of channel is animated, for 180 to 260 ms`, turns.every((t) => t.length === 1 && t[0] >= 180 && t[0] <= 260), turns);

  // Several channels quickly after each other. The reads of those passed by are answered after the last one's.
  await fresh();
  await quiet();
  const passed = ["lab", "ops"].map((name) => { const h = hold(); net.reads.set(f[name], h); return h; });
  await click("lab");
  await click("ops");
  const last = await go("qa");
  check(`${say}: clicked through quickly, never read before: the last one is there`, last.ms !== null && !last.strayed, last);
  await read("qa");
  await quiet(); // all of the last one is here: what comes now comes too late
  net.reads.clear();
  passed.forEach((h) => h.release());
  await quiet();
  const shows = async (name) => {
    const { off, seen } = await offNewest(page);
    const got = await page.evaluate((tag) => { const rows = [...document.querySelectorAll("#messages > li.msg")]; return { title: document.getElementById("channel-title").textContent, others: rows.filter((r) => !r.textContent.includes(tag)).length, latest: !!rows.at(-1)?.textContent.includes(`last ${tag}`) }; }, tags[name]);
    return { ok: got.title === `# ${name}` && !got.others && got.latest && off < 2, ...got, off, seen };
  };
  let end = await shows("qa");
  check(`${say}: and still there once the earlier ones are answered`, end.ok, end);
  for (const name of ["general", "ops", "qa"]) await click(name);
  await click("lab");
  await quiet();
  end = await shows("lab");
  check(`${say}: clicked through quickly again: ends on the last one, with its messages`, end.ok, end);
  check(`${say}: and no error in the console`, !b.log.length, b.log);
}

// ---- several bots: long answers fold, their statuses become one line (#136) ----
// The words of each rule are fold.test.mjs; here the real connector, hub and live connection.
const BOTS = ["ada", "bob", "cyd"];
const rows = Array.from({ length: 8 }, (_, i) => `row mid${i + 1} of the walk`);
// What each bot says, by the round named in the message. ada at length, cyd not before the test lets it, bob fails in round two.
const answers = (name) => (dir) => `import os, sys, time
asked = sys.stdin.read()
turn = "two" if "round-two" in asked else "one"
name = ${JSON.stringify(name)}
if name == "bob" and turn == "two":
    sys.exit(1)
if name == "cyd":
    gate, began = ${JSON.stringify(join(dir, "go"))}, time.time()
    while not os.path.exists(gate):
        if time.time() - began > 120 or not os.path.isdir(os.path.dirname(gate)):
            sys.exit(1)
        time.sleep(0.1)
if name == "ada":
    print("ada-" + turn + " starts here\\n\\n" + ${JSON.stringify(rows.join("\n"))} + "\\n\\nThe walk ends at the zebra")
else:
    print(name + "-" + turn + " is here")
`;

async function several(b) {
  const { page, $, press, width } = b, say = `bots ${width}`;
  const f = await ready(b, `flows-bots${width}-${run}@example.test`);
  const started = {};
  for (const handle of BOTS) {
    const { connect_code } = await api(f.token, "POST", "/functions/v1/api/owner/connect", { workspace_id: f.ws, handle, channel_ids: [f.general], capabilities: [] });
    started[handle] = startBot(connect_code, answers(handle));
  }
  const said = () => Object.entries(started).map(([name, bot]) => `${name}: ${bot.said}`).join("\n");
  const up = await until(async () => (await api(f.token, "GET", `/rest/v1/connectors?workspace_id=eq.${f.ws}&select=last_poll_at`)).filter((c) => c.last_poll_at).length === BOTS.length, 30000);
  if (!up || Object.values(started).some((bot) => bot.child.exitCode !== null)) throw new Error(`the connectors did not come up:\n${said()}`);
  await loadAgain(b);
  // Sent before the server listens, a reply could be missed by the live connection.
  await until(() => b.live.has(f.general), 15000);

  const walk = walker(b, say);
  // A conversation is scrolled to what is tapped next.
  const tap = async (step, next) => { await next.scrollIntoViewIfNeeded(); await walk.tap(step, next); };
  const send = async (step, lines) => {
    await tap(step, $("#body"));
    for (const [i, line] of lines.entries()) { if (i) await page.keyboard.press("Shift+Enter"); await page.keyboard.type(line); }
    await tap(`${step}, typed`, $("#send-btn"));
  };
  const mention = BOTS.map((h) => `@${h}`).join(" ");
  const first = word("round-one"), second = word("round-two");
  const own = Array.from({ length: 8 }, (_, i) => `my own line ${i + 1}`);
  await send("to all three", [`${mention} ${first}`, "", ...own, "", "my own last words"]);

  const mine = $("#messages .msg.human").filter({ hasText: first });
  const reply = (token) => $("#messages .msg.agent").filter({ has: page.locator(".text", { hasText: token }) });
  const counts = async (turn) => Promise.all(BOTS.map((h) => reply(`${h}-${turn}`).count()));
  const summary = mine.locator(".chain > details.box > summary"), alone = mine.locator(":scope > .chain > .target, .eyes"), inside = mine.locator("details.box .target");
  const line = async () => (await summary.allInnerTexts()).join("|").trim();

  check(`${say}: the replies of those that are done arrive without a reload`, await until(async () => (await counts("one")).join() === "1,1,0", 30000), [await counts("one"), said()]);
  check(`${say}: one line for all three, which counts the one at work and those that answered`, await until(async () => await line() === "3 個 bot：1 個處理中 · 2 個看過或結束", 15000), await line());
  check(`${say}: and no bot has a line or a 👀 of its own`, await alone.count() === 0 && !await inside.filter({ visible: true }).count(), [await alone.count(), await inside.filter({ visible: true }).count()]);
  writeFileSync(join(started.cyd.dir, "go"), "");
  check(`${say}: the last reply arrives without a reload`, await until(() => reply("cyd-one").count(), 30000), said());
  check(`${say}: and the line's count follows`, await until(async () => await line() === "3 個 bot 看過或結束" && !await alone.count(), 15000), [await line(), await alone.count()]);
  check(`${say}: each bot's reply is there once`, (await counts("one")).join() === "1,1,1", await counts("one"));

  const own1 = mine.locator(":scope > .text");
  check(`${say}: a person's own long message is not folded`, !await mine.locator(".fold-btn").count() && await own1.innerText().then((t) => own.every((x) => t.includes(x))), await own1.innerText());

  await tap("the line of the statuses", summary);
  check(`${say}: opening it shows each bot by name`, await until(async () => { const t = await inside.filter({ visible: true }).locator("summary").allInnerTexts(); return t.length === 3 && BOTS.every((h) => t.some((x) => x.includes(`@${h}`))); }, 5000), await inside.locator("summary").allInnerTexts());
  const one = inside.first();
  await tap("the line of one bot", one.locator("summary"));
  const steps = async () => (await one.locator(".steps").filter({ visible: true }).allInnerTexts()).join(" ");
  check(`${say}: opening one shows its steps`, await until(async () => { const t = await steps(); return /已送出/.test(t) && /處理中/.test(t) && /已回覆/.test(t) && /\d:\d\d/.test(t); }, 5000), await steps());

  const long = reply("ada-one"), text = long.locator(".text"), button = long.locator(".fold-btn");
  const shows = async () => { const t = await text.first().innerText(); return { start: t.includes("starts here"), middle: rows.filter((x) => t.includes(x)).length, end: t.includes("ends at the zebra") }; };
  const folded = (s) => s.start && s.end && s.middle <= 4;
  const whole = (s) => s.start && s.end && s.middle === rows.length;
  check(`${say}: the long reply shows its start and its last paragraph only`, await until(async () => folded(await shows()), 5000), await shows());
  check(`${say}: the short replies have no button`, !await reply("bob-one").locator(".fold-btn").count() && !await reply("cyd-one").locator(".fold-btn").count(), [await reply("bob-one").locator(".fold-btn").count(), await reply("cyd-one").locator(".fold-btn").count()]);
  if (!await button.count()) throw new Error("no button to open the long reply with");
  await tap("the long reply", button.first());
  check(`${say}: the button opens all of it, to the last word`, await until(async () => whole(await shows()) && (await button.first().getAttribute("aria-expanded")) === "true", 5000), await shows());
  await tap("the long reply, open", button.first());
  check(`${say}: and folds it again`, await until(async () => folded(await shows()) && (await button.first().getAttribute("aria-expanded")) === "false", 5000), await shows());

  await send("to all three again", [`${mention} ${second}`]);
  const again = $("#messages .msg.human").filter({ hasText: second });
  const failed = again.locator(".box .target.fail");
  check(`${say}: the two that can still answer do`, await until(async () => (await counts("two")).join() === "1,0,1", 30000), [await counts("two"), said()]);
  const rest = async () => (await again.locator(".chain > details.box > summary").allInnerTexts()).join("|").trim();
  check(`${say}: the line counts the one that failed first`, await until(async () => await rest() === "3 個 bot：1 個失敗 · 2 個看過或結束", 15000), await rest());
  await tap("the line for the second round", again.locator(".chain > details.box > summary"));
  const why = async () => (await failed.filter({ visible: true }).allInnerTexts()).join("|");
  check(`${say}: opened, the one that failed is there with its reason`, await until(async () => { const t = await why(); return await failed.count() === 1 && t.includes("@bob") && t.includes("bot 回報失敗") && !t.includes("看 bot 那邊的日誌"); }, 15000), [await why(), await again.innerText()]);
  await tap("the line of the one that failed", failed.locator("summary"));
  check(`${say}: opening it says what to do`, await until(async () => (await why()).includes("看 bot 那邊的日誌"), 5000), await why());
  await walk.fits("at the end", $("#send-btn"));
  await asksForChannel(b, f, say, tap);
}
// A bot asks for a channel, as it does over MCP: its card, the channel once a person agreed, and what the bot may do after its rights were changed.
async function asksForChannel({ page, $, live }, f, say, tap) {
  const { connect_code } = await api(f.token, "POST", "/functions/v1/api/owner/connect", { workspace_id: f.ws, handle: "dex", channel_ids: [f.general], capabilities: [] });
  const paired = await (await fetch(`${stack}/functions/v1/api/v1/pair/token`, { method: "POST", headers: { apikey: KEY, "Content-Type": "application/json" }, body: JSON.stringify({ device_code: connect_code }) })).json();
  if (!/^[\w.-]+$/.test(paired.token ?? "")) throw new Error(`dex was not paired: ${JSON.stringify(paired)}`);
  const asks = (name) => execFileSync("sh", ["-c", `${process.env.PSQL} -qtAX -v ON_ERROR_STOP=1`],
    { input: `select public.hub_create_channel('${paired.token}', '${f.general}', null, '${name}', '整理**測試**結果', '{ada}');`, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  const name = word("made-"), rows = async () => (await api(f.token, "GET", `/rest/v1/channels?workspace_id=eq.${f.ws}&name=eq.${name}&select=id,created_by`));
  await until(() => live.has(f.general), 15000);
  asks(name);
  const card = $("#messages .card").filter({ hasText: `#${name}` }), said = () => card.innerText();
  check(`${say}: a bot asks for a channel: the card says what it would be`, await until(async () => { const text = (await card.allInnerTexts()).join("|"); return await card.count() === 1 && ["建立頻道", "待核准", "@dex", "整理**測試**結果", "@ada", "同意後才會建立，由你管理"].every((x) => text.includes(x)); }, 15000)
    && !(await rows()).length, await card.allInnerTexts());
  await tap("agree to the channel", card.getByRole("button", { name: "同意建立" }));
  const go = card.getByRole("button", { name: `打開 #${name}` });
  check(`${say}: once agreed it is there and in the list, and the page stays where it was`, await until(async () => await go.count() === 1 && await $("#channels").evaluate((n, x) => n.textContent.includes(x), name), 15000)
    && await $("#channel-title").innerText() === "# general", [await said(), await $("#channel-title").innerText()]);
  check(`${say}: it belongs to who agreed`, (await rows())[0]?.created_by === f.uid, await rows());
  await $("#messages .msg").filter({ has: page.locator(".card", { hasText: `#${name}` }) }).locator(".name-btn").first().click(); await $("#bot-tab-rights").click();
  const rule = $("#bot-body .guard-picks select").first(), effect = $("#bot-body .guard-ask > div").first();
  check(`${say}: its rights say that an admin is asked first`, await until(async () => await rule.inputValue() === "ask" && (await effect.innerText()).includes("同意後才會建立"), 5000), await effect.allInnerTexts());
  await rule.selectOption("off");
  check(`${say}: they can be taken away`, await until(async () => (await effect.innerText()).includes("bot 的主人關掉了"), 15000), await effect.allInnerTexts());
  let refused = ""; try { asks(word("not-made-")); } catch (e) { refused = String(e.stderr); }
  check(`${say}: and then it may not even ask`, refused.includes("bot_permission: this bot may not create channels"), refused);
  await $("#bot-sheet .sheet-close:visible").click();
  await tap("the new channel", go);
  check(`${say}: one press on the card opens it`, await until(async () => (await $("#channel-title").innerText()).includes(name), 5000), await $("#channel-title").innerText());
}

// ---- the workspace's name: its owner changes it, a member sees it at once, nobody outside hears of it ----
// A subscription of its own to the whole table, with no filter: what Row Level Security alone lets this person hear.
const listen = (page, token) => page.evaluate(async ([url, key, token]) => {
  const { createClient } = await import("./supabase.js");
  const sb = createClient(url, key, { accessToken: async () => token });
  await sb.realtime.setAuth();
  window.heard = [];
  await new Promise((ok, no) => sb.channel(`flows-${crypto.randomUUID()}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "workspaces" }, (c) => window.heard.push(c.new))
    .on("system", {}, ({ extension, status, message }) => { if (extension === "postgres_changes") (status === "ok" ? ok : no)(message); })
    .subscribe((status) => { if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") no(status); }));
}, [stack, KEY, token]);
const heard = (page) => page.evaluate(() => window.heard.map(({ id, name }) => ({ id, name })));
// For every picture in the middle of a walk. WebKit refuses the style that Playwright puts in the page to take it,
// under the page's CSP; what is said about that while taking it is not the page's fault.
async function picture(b, name) {
  if (!SHOTS) return;
  const from = b.log.length;
  await b.page.screenshot({ path: join(SHOTS, `${engine}-${name}.png`) }).catch((e) => console.log(`no picture: ${e.message}`));
  await b.page.waitForTimeout(300);
  b.log.push(...b.log.splice(from).filter((line) => !/Refused to apply a stylesheet|securitypolicyviolation: style-src/.test(line)));
}

// Two people write to each other, and the owner of the workspace, who isn't one of them, sees nothing of it. Off in the
// database at first, as it comes: nothing of it is there then.
const sql = (text) => execFileSync("sh", ["-c", `${process.env.PSQL} -v ON_ERROR_STOP=1 -At`], { input: text, encoding: "utf8" }).trim();
async function direct(b) {
  const size = { width: b.width, height: b.height, noTick: true }, small = { width: 390, height: 844, touch: true, noTick: true };
  const f = await ready(b, `flows-dm-owner-${run}@example.test`), two = await open(size), three = await open(small);
  try {
    const join = async (who, name) => {
      const m = await ready(who, `flows-dm-${name}-${run}@example.test`);
      const { token } = await api(f.token, "POST", "/functions/v1/api/owner/workspace-invites/create", { workspace_id: f.ws, role: "member", channel_ids: [f.general], max_uses: 1, valid_days: 1 });
      await api(m.token, "POST", "/functions/v1/api/owner/workspace-invites/accept", { token });
      await who.page.evaluate(([uid, ws]) => { for (const kept of [sessionStorage, localStorage]) kept.setItem(`botdle.workspace.${uid}`, ws); localStorage.setItem(`botdle.guide.member.${uid}`, "off"); history.replaceState(null, "", location.pathname); }, [m.uid, f.ws]);
      const called = word(name); await api(m.token, "POST", "/functions/v1/api/owner/me/name", { workspace_id: f.ws, name: called });
      return { ...m, name: called };
    };
    const ann = await join(two, "Ann"), ben = await join(three, "Ben");
    await loadAgain(b); await loadAgain(two); await loadAgain(three);
    const hidden = (who) => who.page.evaluate(() => ["dms-head", "dms-rows", "dm-open", "channel-face"].every((id) => !document.getElementById(id).checkVisibility()) && !document.querySelector(".dm-name, .dm-write"));
    check("dm: turned off, as it comes: nothing of it is there", await hidden(b) && await hidden(two) && await hidden(three));
    sql(`update private.dm_settings set enabled = true, workspaces = array['${f.ws}']::uuid[];`);
    await loadAgain(b); await loadAgain(two); await loadAgain(three);

    // Ann finds Ben with the +, and writes.
    await two.$("#dm-open").click(); await two.$("#dm-find").fill(ben.name); await two.page.keyboard.press("Enter");
    check("dm: a new conversation, with the name of the other one", await until(async () => await two.$("#channel-title").innerText() === ben.name, 10000), await two.$("#channel-title").innerText());
    const first = word("only for you "), answer = word("got it "), id = two.page.url().split("#c=")[1];
    await two.$("#body").fill(first); await two.page.keyboard.press("Enter");
    check("dm: sent", await until(() => two.$("#messages .msg", { hasText: first }).isVisible(), 10000));
    // Ben hears of it by the live connection alone, and a second page of his too.
    const row = three.$(`#dms li[data-id="${id}"]`);
    check("dm: the other one has it in the list, with 1 new, without reading the page again", await until(async () => (await row.count()) === 1 && (await row.locator(".dm-count").textContent())?.startsWith("1"), 15000), await three.$("#dms").innerHTML());
    const other = await three.context.newPage();
    await other.goto(home); await other.locator("#app").waitFor();
    const there = other.locator(`#dms li[data-id="${id}"] .dm-count`);
    check("dm: also on another page of the same person", await until(async () => await there.count() === 1, 15000));
    await three.press(three.$("#menu")); await three.press(row.locator("button").first());
    check("dm: opened, it is there to read", await until(() => three.$("#messages .msg", { hasText: first }).isVisible(), 10000) && await three.$("#channel-title").innerText() === ann.name);
    await picture(three, "dm-phone");
    check("dm: read on one page, the number goes on the other", await until(async () => await there.count() === 0, 15000));
    await other.close();
    await three.$("#body").fill(answer); await three.press(three.$("#send-btn"));
    check("dm: the answer comes by itself", await until(() => two.$("#messages .msg", { hasText: answer }).isVisible(), 15000));
    await picture(two, "dm-desktop");

    // The owner: no row, no message, not by its address either.
    check("dm: the owner has no row of it, and none of its words", await b.$("#dms li[data-id]:not([data-id=none])").count() === 0 && !(await b.page.content()).includes(first));
    const seen = await api(f.token, "GET", `/rest/v1/messages?channel_id=eq.${id}&select=id`);
    await b.page.evaluate((to) => { location.hash = `#c=${to}`; }, id);
    check("dm: nor by its address", !seen.length && await until(() => b.$("#toast").isVisible(), 10000) && (await b.$("#channel-title").innerText()).startsWith("#") && !(await b.page.content()).includes(first), seen);

    // Ben leaves the workspace: what was written stays, nothing new.
    await three.page.goto("about:blank"); // put away: what a page says to who was removed is another flow
    await api(f.token, "POST", `/functions/v1/api/owner/members/${ben.uid}/remove`, { workspace_id: f.ws });
    check("dm: the other one left: it says so and the box is gone", await until(async () => await two.$("#composer").isHidden() && (await two.$("#archived-note").innerText()).includes(ben.name), 15000), await two.$("#archived-note").innerText());
    check("dm: what was written is still there", await two.$("#messages .msg", { hasText: answer }).isVisible());
    await picture(two, "dm-left");
  } finally {
    sql("update private.dm_settings set enabled = false, workspaces = null;");
    for (const who of [two, three]) { check("dm: nothing refused, no error in the console of the others", !who.log.length && !who.strays.length, [...who.log, ...who.strays].join("\n  ")); await who.context.close(); }
  }
}
async function rename(b) {
  const { page, $, press } = b;
  const f = await ready(b, `flows-owner-${run}@example.test`);
  await loadAgain(b);
  // noTick: without the page's timed re-read, only the live connection can bring the new name to the member.
  const size = { width: b.width, height: b.height, noTick: true }, member = await open(size), outsider = await open(size);
  try {
    const m = await ready(member, `flows-member-${run}@example.test`);
    const { token: link } = await api(f.token, "POST", "/functions/v1/api/owner/workspace-invites/create", { workspace_id: f.ws, role: "member", channel_ids: [f.general], max_uses: 1, valid_days: 1 });
    await api(m.token, "POST", "/functions/v1/api/owner/workspace-invites/accept", { token: link });
    await member.page.evaluate(([uid, ws]) => {
      for (const kept of [sessionStorage, localStorage]) kept.setItem(`botdle.workspace.${uid}`, ws); // this tab is in their own
      history.replaceState(null, "", location.pathname); // the address is of a channel in their own workspace, and counts more
    }, [m.uid, f.ws]);
    await loadAgain(member);
    // What only a real server shows: that someone invited, who said nothing here, is welcomed, and that the account keeps it.
    const welcome = await until(async () => (await member.$("#guide").isVisible()) && member.$("#guide").innerText(), 10000);
    check("member: someone invited gets the one step, about this workspace, and not how to connect a bot", welcome && welcome.includes(await member.$("#ws-name").innerText()) && await member.$("#add-open").isHidden() && !await member.$("#guide ol").count(), welcome);
    await member.press(member.$("#guide").getByRole("button", { name: /^(先跳過|Skip for now)$/ }));
    const kept = await until(async () => (await api(m.token, "GET", "/auth/v1/user")).user_metadata?.guide_member === "off", 10000);
    await member.page.evaluate((id) => localStorage.removeItem(`botdle.guide.member.${id}`), m.uid);
    await loadAgain(member); await until(() => member.$("#messages > li").first().isVisible(), 10000);
    check("member: put away, it stays away when only the account knows", kept && await member.$("#guide").isHidden(), kept);
    const out = await ready(outsider, `flows-outsider-${run}@example.test`);
    await until(() => member.live.has(f.general), 15000);
    await listen(member.page, m.token);
    await listen(outsider.page, out.token);
    await member.page.evaluate(() => { window.stayed = true; });
    const before = await member.$("#ws-name").innerText();

    const name = word("Renamed ");
    await press($("#ws-name")); await press($('#ws-menu [data-key="settings"]'));
    const focused = await until(() => page.evaluate(() => { const n = document.activeElement; return n?.id === "ws-rename" && n.selectionStart === 0 && n.selectionEnd === n.value.length; }), 8000);
    check("rename: the menu under the name in the side bar leads to the form, focused, with the name selected", focused);
    await picture(b, "rename-owner-form");
    await page.keyboard.type(name);
    const sent = Date.now();
    await page.keyboard.press("Enter");
    const seen = await until(async () => await member.$("#ws-name").innerText() === name, 10000);
    if (seen) console.log(`     the member saw the new name after ${((Date.now() - sent) / 1000).toFixed(1)} s`);
    check("rename: the member's side bar changes by itself", seen && before !== name && await member.page.evaluate(() => window.stayed === true), [before, await member.$("#ws-name").innerText(), [...member.live]]);
    check("rename: and the owner's", await until(async () => await $("#ws-name").innerText() === name));
    await picture(member, "rename-member");
    // The other person is picked after an @. The hub notes who by the id, and their open page marks it, live.
    const theirs = word("Ann "), said = word("called ");
    await api(m.token, "POST", "/functions/v1/api/owner/me/name", { workspace_id: f.ws, name: theirs });
    await loadAgain(b);
    await until(() => member.live.has(f.general), 15000);
    await $("#body").click(); await page.keyboard.type("@");
    const row = $("#mention-list [role=option]").filter({ hasText: theirs });
    check("mention: @ lists the other person, and nobody else", await until(() => row.count(), 10000) && await $("#mention-list .person").count() === 1, await $("#mention-list").innerText());
    await press(row); await page.keyboard.type(said);
    await picture(b, "mention-owner");
    await page.keyboard.press("Enter");
    const marked = member.$("#messages .msg").filter({ hasText: said }).locator(".at-me");
    check("mention: their open page marks it, without a reload", await until(() => marked.count(), 15000) && /^@(你|you)$/i.test(await marked.innerText()), await member.$("#messages").innerText());
    const [noted] = (await f.messages()).filter((x) => x.body?.includes(said));
    check("mention: the hub keeps who it is by the id, and the name as text", noted?.body === `@${theirs} ${said}` && noted.mentioned_people?.length === 1 && noted.mentioned_people[0].id === m.uid, noted);
    await picture(member, "mention-member");
    const got = await until(async () => (await heard(member.page)).find((w) => w.id === f.ws && w.name === name), 10000);
    check("rename: a member who listens to the whole table hears of it", got, await heard(member.page));
    await new Promise((ok) => setTimeout(ok, 2000));
    // Their own workspace was made a moment ago, and Realtime may hand that to them still: only another's counts.
    const others = (await heard(outsider.page)).filter((w) => w.id !== out.ws);
    check("rename: an outsider who listens the same way hears nothing of it", !others.length, others);
    // The control for the outsider's own subscription: it does hear of their own workspace.
    const mine = word("Outside ");
    await api(out.token, "POST", "/functions/v1/api/owner/workspaces/rename", { workspace_id: out.ws, name: mine });
    const own = await until(async () => (await heard(outsider.page)).some((w) => w.name === mine), 10000);
    const all = await heard(outsider.page);
    check("rename: and that subscription does work: their own, and only that", own && all.every((w) => w.id === out.ws), all);
  } finally {
    for (const [who, other] of [["member", member], ["outsider", outsider]]) {
      check(`rename: the ${who}'s page: nothing refused, no error in the console, no other host`, !other.log.length && !other.strays.length, [...other.log, ...other.strays].join("\n  "));
      await other.context.close();
    }
  }
}

// One person in three browsers: one signs the others out, one while its page is open and one while it is closed.
async function devices(b) {
  const { page, $, press } = b, email = `flows-devices-${run}@example.test`, sql = (input) => execFileSync("sh", ["-c", `${process.env.PSQL} -qtAX -v ON_ERROR_STOP=1`], { input, encoding: "utf8" }).trim();
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
  const { uid } = await ready(b, email);
  const phone = await open({ width: 390, height: 844, touch: true, userAgent: IPHONE }), shut = await open({ width: 1024, height: 768 });
  for (const other of [phone, shut]) other.signingOut = other.wrongCodes = other.leaving = true; // refused from the moment they are signed out
  const asked = async (x, name) => { if (SHOTS) for (const mode of ["dark", "light"]) { await x.page.emulateMedia({ colorScheme: mode }); await picture(x, `${name}-${mode}`); } };
  try {
    for (const other of [phone, shut]) { later(email, 5); await signIn(other, email); }
    if (SHOTS) {
      await phone.press(phone.$("#menu")); await phone.press(phone.$("#set-open")); await phone.press(phone.$("#me-open")); await phone.$("#devices-others").waitFor();
      for (const mode of ["light", "dark"]) {
        await phone.page.emulateMedia({ colorScheme: mode });
        for (const [at, id] of [["top", "me-form"], ["end", "devices"]]) {
          await phone.page.evaluate(([id, at]) => document.getElementById(id).scrollIntoView({ block: at === "top" ? "start" : "end" }), [id, at]);
          await picture(phone, `devices-phone-${mode}-${at}`);
        }
      }
      await phone.page.emulateMedia({ colorScheme: "light" });
      await phone.press(phone.$("#devices li button[aria-label]").first()); await phone.$("#ask").waitFor(); await asked(phone, "devices-phone-asked"); await phone.press(phone.$("#ask-no"));
      await phone.page.keyboard.press("Escape"); await phone.page.keyboard.press("Escape"); await phone.press(phone.$("#menu-close"));
    }
    await phone.$("#body").fill("not sent yet");
    await shut.page.goto("about:blank");
    // An assistant that signed in with the same account, as Auth writes it down.
    sql(`insert into auth.oauth_clients (id, registration_type, redirect_uris, grant_types, client_name, client_type, token_endpoint_auth_method) values (gen_random_uuid(), 'dynamic', 'https://a.example/cb', 'authorization_code', 'Flow Assistant ${run}', 'public', 'none');
      insert into auth.sessions (id, user_id, created_at, updated_at, oauth_client_id) select gen_random_uuid(), '${uid}', now(), now(), id from auth.oauth_clients where client_name = 'Flow Assistant ${run}';`);
    const signIns = () => sql(`select count(*) filter (where oauth_client_id is null) || ' ' || count(oauth_client_id) from auth.sessions where user_id = '${uid}'`);
    await press($("#set-open")); await $("#devices-others").waitFor();
    const rows = $("#devices li:not([aria-current])"), iphone = rows.filter({ hasText: "iPhone · Safari" });
    check("devices: the two others are listed by name, the assistant apart from them", await rows.count() === 2 && await iphone.count() === 1 && (await $("#assistants").textContent()).includes(`Flow Assistant ${run}`) && signsIn(signIns(), 3), await $("#devices").innerText());
    await picture(b, "devices-list");
    if (SHOTS) { await page.emulateMedia({ colorScheme: "dark" }); await picture(b, "devices-list-dark"); await page.emulateMedia({ colorScheme: "light" }); }
    await press(iphone.locator("button")); await $("#ask").waitFor();
    await asked(b, "devices-asked");
    // Whichever comes first takes the phone to the sign-in page: a refused request, or the page's own question to Auth.
    // Here that has to be the message, so all that the page asks by itself waits for it.
    let sent = false, over = false;
    const own = [], itself = (url) => url.origin === stack && /^\/(rest|functions|auth)\/v1\//.test(url.pathname), toAuth = (route) => new URL(route.request().url()).pathname.startsWith("/auth/");
    await phone.page.route(itself, async (route) => {
      if (over) return route.fallback();
      if (route.request().method() === "POST" && new URL(route.request().url()).pathname === "/rest/v1/messages") {
        sent = true;
        for (const r of own.filter(toAuth)) await r.fallback();
      } else if (!sent || !toAuth(route)) return own.push(route);
      return route.fallback();
    });
    await press($("#ask-yes"));
    check("devices: signed out, it leaves the list", await until(async () => await rows.count() === 1 && await iphone.count() === 0) && signsIn(signIns(), 2), signIns());
    // The phone sends what was typed: its next request is refused, and the page asks no later than that. That request may
    // also be one the page makes by itself just before: then the button is gone already.
    await Promise.race([phone.press(phone.$("#send-btn")).catch(() => {}), phone.$("#login").waitFor()]);
    const why = async (x) => await until(async () => await x.$("#login").isVisible() && /已經登出/.test(await x.$("#login-msg").innerText()), 15000);
    check("devices: the phone, whose page was open, is at the sign-in page and told why", await why(phone), await phone.$("body").innerText());
    // Not page.unroute(): Playwright then sends every request of the page that is still being answered straight to the
    // network, past context.route. For the check for robots of the sign-in page that is the proxy, and its 502.
    over = true; for (const route of own) await route.fallback().catch(() => { /* let go before, or its page is gone */ });
    check("devices: the message never arrived", sql(`select count(*) from public.messages where sender_user_id = '${uid}'`) === "0");
    check("devices: what was typed there and not sent is gone, as after any signing out", !await phone.$("#body").inputValue() && !await phone.page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes("not sent yet")));
    await picture(phone, "devices-phone-out");
    await press($("#devices-others")); await press($("#ask-yes"));
    check("devices: all others out: only this one is left, and the assistant", await until(async () => /只有這台裝置登入/.test(await $("#devices").innerText())) && signsIn(signIns(), 1) && (await $("#assistants").textContent()).includes(`Flow Assistant ${run}`), [signIns(), await $("#devices").innerText()]);
    await shut.page.goto(home);
    check("devices: one whose page was closed is told why when it opens again", await why(shut), await shut.$("body").innerText());
    b.leaving = b.signingOut = true;
    await press($("#devices .to-account")); await press($("#signout")); await $("#login").waitFor();
    await new Promise((ok) => setTimeout(ok, 1000));
    check("devices: who pressed it here is told no reason", !await $("#login-msg").innerText() && signsIn(signIns(), 0), await $("#login-msg").innerText());
  } finally { for (const [who, other] of [["phone", phone], ["closed", shut]]) {
    check(`devices: the ${who} one: nothing else refused, no error in the console, no other host`, !other.log.length && !other.strays.length, [...other.log, ...other.strays].join("\n  "));
    await other.context.close();
  } }
}
const signsIn = (got, people) => got === `${people} 1`; // and the assistant, always

// Passkeys, with the virtual authenticator of Chromium as the phone or computer that keeps them: added after a sign-in by
// mail or a code from one, used to sign in, renamed, deleted. Only Chromium has one that a test can drive.
async function passkeys(b) {
  const { page, $, press, context } = b, email = `flows-passkeys-${run}@example.test`, there = `${process.env.PASSKEY_ORIGIN}/Botdle/`;
  const sql = (input) => execFileSync("sh", ["-c", `${process.env.PSQL} -qtAX -v ON_ERROR_STOP=1`], { input, encoding: "utf8" }).trim();
  const door = createServer(server.listeners("request")[0]);
  await new Promise((ok, no) => door.on("error", no).listen(new URL(there).port, "127.0.0.1", ok));
  b.home = there; b.wrongCodes = true; // refused on purpose below: a wrong code, and a passkey that was deleted
  // Whether the browser waits already with what it suggests: a touch before that would go to it, not to the button.
  await context.addInitScript(() => { const c = navigator.credentials, get = c?.get.bind(c); if (!c) return; c.get = (o) => { const got = get(o); if (o?.mediation === "conditional") window.suggesting = true; return got; }; });
  const suggesting = () => page.waitForFunction(() => window.suggesting);
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable", { enableUI: false });
  const device = async () => (await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: false } })).authenticatorId;
  let at = await device();
  const holds = async () => (await cdp.send("WebAuthn.getCredentials", { authenticatorId: at })).credentials.length;
  const swap = async () => { await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: at }); at = await device(); };
  // The person touches it, or lets it be ("no": not the right finger), while something is asked of it.
  const touching = async (go, yes = true) => {
    await cdp.send("WebAuthn.setUserVerified", { authenticatorId: at, isUserVerified: yes });
    await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: at, enabled: true });
    try { return await go(); } finally { await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: at, enabled: false }); }
  };
  const rows = $("#passkeys li"), add = $("#passkeys-add"), text = (where) => $(where).innerText(), idle = () => until(async () => await add.isVisible() && await add.isEnabled());
  const settings = async () => { await press($("#set-open")); await add.waitFor(); };
  const shots = async (name) => { if (SHOTS) for (const mode of ["dark", "light"]) { await page.emulateMedia({ colorScheme: mode }); await picture(b, `passkeys-${name}-${mode}`); } };
  const inAuth = () => sql(`select count(*) from auth.webauthn_credentials where user_id = '${uid}'`), signIns = () => sql(`select count(*) from auth.sessions where user_id = '${uid}'`);
  const longAgo = () => sql(`update auth.mfa_amr_claims set created_at = created_at - interval '11 minutes' where session_id in (select id from auth.sessions where user_id = '${uid}')`);
  const justNow = () => sql(`insert into auth.mfa_amr_claims (id, session_id, created_at, updated_at, authentication_method) select gen_random_uuid(), id, now(), now(), 'otp' from auth.sessions where user_id = '${uid}' on conflict (session_id, authentication_method) do update set created_at = now()`); // as if this were a sign-in by mail
  const signOut = async () => {
    b.signingOut = b.leaving = true;
    if (await $("#settings-sheet").evaluate((d) => d.open)) await press($("#devices .to-account")); else await press($("#me"));
    await page.evaluate(() => { window.beforeSignOut = true; });
    await press($("#signout"));
    await page.waitForFunction(() => !window.beforeSignOut && document.getElementById("login")?.hidden === false);
    b.signingOut = b.leaving = false;
  };
  const said = (what, where = "#login-msg") => until(async () => (await text(where)).includes(what));
  const { token, uid, ws, lab } = await ready(b, email);

  // --- asked once whether to add one, and one press adds it
  const tip = $("#passkey-tip"), off = () => sql(`select raw_user_meta_data->>'passkey_tip' from auth.users where id = '${uid}'`) === "off";
  check("passkeys: not asked beside the first steps", await $("#guide").isVisible() && !await tip.isVisible());
  await loadAgain(b); await tip.waitFor();
  await shots("tip");
  await press($("#passkey-tip-no"));
  check("passkeys: asked after signing in by mail; not now is kept with the account", !await tip.isVisible() && await until(off));
  sql(`update auth.users set raw_user_meta_data = raw_user_meta_data - 'passkey_tip' where id = '${uid}'`);
  const [start] = await api(token, "POST", "/rest/v1/messages", { workspace_id: ws, channel_id: lab, sender_kind: "human", sender_user_id: uid, body: word("by passkey ") });
  await signOut(); later(email, 5); await signIn(b, email); await tip.waitFor();
  await touching(async () => { await press($("#passkey-tip-go")); await until(async () => !await tip.isVisible()); });
  check("passkeys: one press there adds it, without a code, and it is not asked again", inAuth() === "1" && await holds() === 1 && !await $("#confirm-sheet").isVisible() && await until(off), [inAuth(), await holds()]);
  sql(`delete from auth.webauthn_credentials where user_id = '${uid}'`); await swap(); await loadAgain(b);

  // --- the first one, right after signing in by mail
  await settings();
  check("passkeys: without any, one line says what they are for, and there is one button", await rows.count() === 0 && (await text("#passkeys")).includes("不用等信") && await $("#passkeys button").count() === 1, await text("#passkeys"));
  await shots("none");
  const before = Date.now();
  await touching(async () => { await press(add); await rows.first().waitFor(); });
  check("passkeys: after signing in by mail it is added with one press", inAuth() === "1" && await holds() === 1 && !await $("#confirm-sheet").isVisible(), [inAuth(), await holds()]);
  const clock = await page.evaluate((ms) => [0, 1, 2].map((n) => new Date(ms + n * 60000).toLocaleString("zh-TW", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })), before);
  const first = await rows.first().innerText();
  check("passkeys: it is marked as new, with day and time", first.includes("新加入") && clock.some((x) => first.includes(`${x}加入`)) && first.includes("還沒用過"), [first, clock]);
  check("passkeys: and it has a name that tells it apart", /^Linux · Chrome/.test(first), first);
  await shots("one");

  // --- signing in with it: to where they were going
  await signOut();
  await $("#login-passkey").waitFor(); // once the server has said that there are any
  check("passkeys: the sign-in page offers it, below the mail", await $("#login-passkey").isVisible() && await page.evaluate(() => document.getElementById("login-send").getBoundingClientRect().bottom <= document.getElementById("login-passkey").getBoundingClientRect().top));
  await shots("login");
  await suggesting();
  await touching(async () => { await press($("#login-passkey")); await said("沒有用 passkey 登入"); }, false);
  check("passkeys: refused by the device: says so, and nobody is signed in", (await text("#login-msg")).includes("用信登入") && await $("#login").isVisible(), await text("#login-msg"));
  await shots("login-stopped");
  const linked = `${there}#c=${lab}&t=${start.id}`;
  b.leaving = true; await page.goto("about:blank"); await page.goto(linked); await $("#login-passkey").waitFor(); b.leaving = false;
  await suggesting();
  await touching(async () => { await press($("#login-passkey")); await signedIn(b); });
  check("passkeys: signed in with it, in the thread of the link", await until(async () => await $("#second-messages .msg").filter({ hasText: word("by passkey ") }).count() === 1) && page.url() === linked && (await text("#channel-title")).includes("lab"), page.url());
  await press($("#thread-close"));
  check("passkeys: no other account was made", sql(`select count(*) from auth.users where email = '${email}'`) === "1" && sql(`select count(*) from auth.sessions s join auth.mfa_amr_claims c on c.session_id = s.id where s.user_id = '${uid}' and c.authentication_method = 'passkey'`) === "1");

  // --- another one, long after the mail: a code first, then it goes on by itself
  longAgo(); later(email, 5);
  await settings();
  check("passkeys: the list says that it was used", (await rows.first().innerText()).includes("最近使用"), await rows.first().innerText());
  await swap();
  const had = signIns();
  await press(add); await $("#confirm-sheet").waitFor();
  check("passkeys: long after the mail it asks for a code first, in one line, before the device is asked", (await text("#confirm-text")).includes(email) && !await $("#confirm-digits").isVisible() && await holds() === 0, await text("#confirm-text"));
  await shots("confirm");
  await press($("#confirm-go"));
  const m = await nextMail(email, () => text("#confirm-msg"), there);
  await $("#confirm-digits").waitFor();
  await shots("confirm-code");
  await press($("#confirm-no")); await idle(); await press(add); await $("#confirm-sheet").waitFor();
  check("passkeys: closed and opened again: the code that was sent can still be typed", await $("#confirm-digits").isVisible() && await $("#confirm-again").isDisabled(), await text("#confirm-text"));
  await $("#confirm-digits").fill(m.code === "000000" ? "111111" : "000000"); await press($("#confirm-go"));
  check("passkeys: a wrong code is told, and it can be typed again", await said("驗證碼不對", "#confirm-msg") && await $("#confirm-sheet").isVisible() && inAuth() === "1", await text("#confirm-msg"));
  await touching(async () => { await $("#confirm-digits").fill(m.code); await page.keyboard.press("Enter"); await until(async () => await rows.count() === 2); });
  check("passkeys: with the right one it goes on and adds it, without another press", await rows.count() === 2 && inAuth() === "2" && !await $("#confirm-sheet").isVisible(), [await rows.count(), inAuth(), await text("#passkeys")]);
  check("passkeys: the sign-in that the code made has ended, the one of the page goes on", await until(() => signIns() === had) && !await $("#login").isVisible(), [had, signIns()]);

  // --- what can go wrong, and that it is told
  justNow(); await idle();
  await touching(async () => { await press(add); await said("已經加過", "#passkeys-msg"); });
  check("passkeys: a device that has one is told so", (await text("#passkeys-msg")).includes("已經加過") && inAuth() === "2", await text("#passkeys-msg"));
  await swap(); await idle();
  await touching(async () => { await press(add); await said("沒有加成", "#passkeys-msg"); }, false);
  check("passkeys: cancelled: says how to start again", (await text("#passkeys-msg")).includes("再按一次") && inAuth() === "2", await text("#passkeys-msg"));
  await shots("stopped");
  b.leaving = true; const noise = b.log.length;
  await context.setOffline(b.offline = true); await idle(); await press(add);
  check("passkeys: no network: says that", await said("檢查網路", "#passkeys-msg"), await text("#passkeys-msg"));
  await context.setOffline(b.offline = false); b.log.length = noise; b.leaving = false;

  // --- renaming, a long name, many
  const long = "放在客廳書桌左邊抽屜裡的那台很舊但還能用的筆記型電腦 the-old-laptop-in-the-left-drawer";
  await press(rows.nth(1).locator(".rename")); await $("#passkeys form input").fill("手機"); await page.keyboard.press("Escape");
  check("passkeys: Esc leaves the name as it was, and the window open", !(await text("#passkeys")).includes("手機") && await $("#settings-sheet").isVisible(), await text("#passkeys"));
  await press(rows.nth(1).locator(".rename")); await $("#passkeys form input").fill(long); await page.keyboard.press("Enter");
  const kept = [...long].slice(0, 60).join("").trim();
  check("passkeys: renamed, and kept by Auth", await until(async () => (await text("#passkeys")).includes(kept)) && sql(`select count(*) from auth.webauthn_credentials where user_id = '${uid}' and friendly_name = '${kept}'`) === "1", await text("#passkeys"));
  check("passkeys: a long name stays inside", await page.evaluate(() => { const b = document.getElementById("set-body"); return b.scrollWidth <= b.clientWidth; }));
  await shots("many");

  // --- deleting: asked once, then it no longer signs in
  await swap(); justNow(); await idle();
  await touching(async () => { await press(add); await until(async () => await rows.count() === 3); });
  await press(rows.first().locator(".danger")); await $("#ask").waitFor(); await shots("delete");
  await press($("#ask-no"));
  check("passkeys: asked before deleting, and no leaves it", inAuth() === "3" && await rows.count() === 3);
  await press(rows.first().locator(".danger")); await press($("#ask-yes"));
  check("passkeys: deleted", await until(async () => await rows.count() === 2) && inAuth() === "2", inAuth());
  await signOut();
  check("passkeys: the device still has it", await holds() === 1);
  await suggesting();
  await touching(async () => { await press($("#login-passkey")); await said("不能用了"); });
  check("passkeys: signing in with it is refused, and the page says to use the mail", (await text("#login-msg")).includes("可能已經刪除") && await $("#email").isVisible(), await text("#login-msg"));
  await shots("login-gone");

  // --- picked from what the browser suggests, and the network is gone by then
  const lines = b.log.length; b.leaving = true;
  let tried = 0, offers = 0;
  page.on("response", (r) => { if (/passkeys\/authentication\/options$/.test(r.url())) offers++; });
  await context.route("**/passkeys/authentication/verify", (route) => { tried++; return route.abort("internetdisconnected"); });
  // Touched before it is asked, as below: the virtual one takes no touch for a request that waits already.
  await page.goto("about:blank"); offers = 0; // the page before this one had asked too
  await touching(async () => { await page.goto(there); await until(() => tried > 0); });
  check("passkeys: one that was suggested, and the network is gone: says so", await said("檢查網路"), [tried, await text("#login-msg")]);
  await context.unroute("**/passkeys/authentication/verify");
  check("passkeys: and the browser may suggest again", await until(() => offers > tried), [offers, tried]);
  b.log.length = lines; b.leaving = false;

  // --- an AI assistant that sent them to sign in
  await swap(); later(email, 5); await signIn(b, email); await settings();
  await touching(async () => { await press(add); await until(async () => await rows.count() === 3); });
  await signOut();
  const callback = "http://127.0.0.1:9/callback";
  const client = await (await fetch(`${stack}/auth/v1/oauth/clients/register`, { method: "POST", headers: { apikey: KEY, "Content-Type": "application/json" }, body: JSON.stringify({ client_name: "Passkey Agent", redirect_uris: [callback], token_endpoint_auth_method: "none" }) })).json();
  const ask = new URLSearchParams({ client_id: client.client_id, redirect_uri: callback, response_type: "code", state: "flows", code_challenge_method: "S256", code_challenge: createHash("sha256").update("passkey-verifier-passkey-verifier-passkey-verifier").digest("base64url") });
  const id = new URL((await fetch(`${stack}/auth/v1/oauth/authorize?${ask}`, { headers: { apikey: KEY }, redirect: "manual" })).headers.get("location")).searchParams.get("authorization_id");
  b.leaving = true;
  await page.goto(`${there}oauth/consent/?authorization_id=${id}`);
  // Picked from what the browser suggests for the address: the virtual one takes it as soon as somebody touches it.
  await touching(async () => { await press($("#msg a")); await $("#approve").waitFor(); });
  check("passkeys: signed in with one the browser suggests, back on the consent page for the same request", page.url() === `${there}oauth/consent/?authorization_id=${id}`, page.url());
  await page.goto("about:blank");
  await new Promise((ok) => { door.close(ok); door.closeAllConnections(); });
}

// ---- a new version of the page: who signed in with the one before stays signed in ----
// The supabase-js that was published until December 2026, as npm has it: it writes down the login that the page finds.
const BEFORE = { version: "2.49.4", integrity: "sha512-jUF0uRUmS8BKt37t01qaZ88H9yV1mbGYnqLeuFWLcdV+x1P4fl0yP9DGtaEhFPZcwSom7u16GkLEH9QJZOqOkw==" };
async function before() {
  const tgz = Buffer.from(await (await fetch(`https://registry.npmjs.org/@supabase/supabase-js/-/supabase-js-${BEFORE.version}.tgz`)).arrayBuffer());
  const got = `sha512-${createHash("sha512").update(tgz).digest("base64")}`;
  if (got !== BEFORE.integrity) throw new Error(`supabase-js ${BEFORE.version} from npm is not the file that was published here: ${got}`);
  return execFileSync("tar", ["-xzO", "package/dist/umd/supabase.js"], { input: tgz, maxBuffer: 1e7 });
}
async function update(b) {
  const { page, $, press } = b, email = `flows-update-${run}@example.test`, old = await before(), change = site.change;
  const sql = (input) => execFileSync("sh", ["-c", `${process.env.PSQL} -qtAX -v ON_ERROR_STOP=1`], { input, encoding: "utf8" }).trim();
  const kept = () => page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => /^sb-.+-auth-token$/.test(k)) ?? "") ?? "null"));
  const of = (s) => s && JSON.parse(Buffer.from(s.access_token.split(".")[1], "base64url")).session_id;
  const newer = () => page.evaluate(() => typeof globalThis.supabase.createClient(location.origin, "k", { auth: { storageKey: "none", persistSession: false } }).auth.signInWithPasskey === "function");
  const mine = async (uid) => (await $("#login").isHidden()) && (await $("#channel-title").innerText()).startsWith("#") && sql(`select count(*) from auth.sessions where user_id = '${uid}'`) === "1";
  // Ways of the new file that this one lacks don't matter here: the page is only signed in with it. As in Botdle, each
  // version has its own address: under one address, a browser that keeps files would go on with the old one.
  const file = /vendor\/supabase-js-[^/"]+\/supabase\.js/g, address = `vendor/supabase-js-${BEFORE.version}/supabase.js`, answer = site.answer;
  site.change = (path, body) => path === "index.html" ? String(change(path, body)).replace(file, address)
    : path === "app.js" ? once(String(change(path, body)), "showHome(true); checkHere(); offering = offerPasskey();", "showHome(true);", "the page as it was, without passkeys") : change(path, body);
  site.answer = (path, req, res) => path.endsWith(`/${address}`) ? (res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "max-age=600" }).end(old), true) : answer(path, req, res);
  let was, uid;
  try {
    await signIn(b, email); ({ uid } = await fixtures(page));
    was = await kept();
    check(`update: signed in with supabase-js ${BEFORE.version}`, was?.refresh_token && !await newer(), Object.keys(was ?? {}));
  } finally { Object.assign(site, { change, answer }); }
  const forLogin = b.human.asked.splice(0).length;
  await loadAgain(b);
  await page.waitForLoadState("networkidle");
  check("update: the check for robots is asked for on the sign-in page, and nothing of it once signed in", forLogin && !b.human.asked.length && !await $("#login-check iframe").count(), [forLogin, b.human.asked]);
  check("update: the new version opens signed in, with the same sign-in", await newer() && of(await kept()) === of(was) && await mine(uid), [await newer(), of(await kept()) === of(was)]);
  // Closed for longer than a token lasts, as over a night: the old one kept is over when the new version opens.
  await page.evaluate((s) => localStorage.setItem(Object.keys(localStorage).find((k) => /^sb-.+-auth-token$/.test(k)), JSON.stringify({ ...s, expires_at: Math.floor(Date.now() / 1000) - 60 })), was);
  await loadAgain(b);
  const now = await kept();
  check("update: the same when the token had run out: it is renewed", now.refresh_token !== was.refresh_token && of(now) === of(was) && await mine(uid), [now.refresh_token !== was.refresh_token, of(now) === of(was)]);
  await $("#body").fill(word("after")); await press($("#send-btn"));
  check("update: and they can write", await until(() => sql(`select count(*) from public.messages where sender_user_id = '${uid}'`) === "1"));
  // Two tabs find a token that has run out at the same moment. supabase-js has no lock between them any more: both may
  // ask for a new one with the same refresh token, and Auth has to take that for one person's two tabs.
  const second = await b.context.newPage();
  await second.goto(home); await second.locator("#app").waitFor();
  const last = await kept();
  await page.evaluate((s) => localStorage.setItem(Object.keys(localStorage).find((k) => /^sb-.+-auth-token$/.test(k)), JSON.stringify({ ...s, expires_at: Math.floor(Date.now() / 1000) - 60 })), last);
  b.leaving = true;
  await Promise.all([page, second].map(async (p) => { await p.reload(); await p.locator("#app").waitFor(); await until(async () => (await p.locator("#channel-title").innerText()).startsWith("#")); }));
  b.leaving = false;
  const both = await kept();
  check("update: two tabs that renew it at once both stay signed in", both.refresh_token !== last.refresh_token && of(both) === of(was) && await mine(uid) && await second.locator("#login").isHidden(), [both.refresh_token !== last.refresh_token, of(both) === of(was)]);
  await second.close();
  // Signing out ends it on the server too, also over a slow line.
  await b.context.route(`${stack}/auth/v1/logout*`, async (route) => { await new Promise((ok) => setTimeout(ok, 400)); await route.continue().catch(() => {}); });
  b.leaving = b.signingOut = true;
  await press($("#me")); await press($("#signout")); await $("#login-form").waitFor();
  check("update: signed out here, the sign-in is over on the server", await until(() => sql(`select count(*) from auth.sessions where user_id = '${uid}'`) === "0", 3000));
  check("update: and nothing of it is kept", !await kept());
}

// ---- a plan with room for two tasks: limits are on for the whole database meanwhile, and off again after it ----
async function limit(b) {
  const sql = (input) => execFileSync("sh", ["-c", `${process.env.PSQL} -qtAX -v ON_ERROR_STOP=1`], { input, encoding: "utf8" }).trim();
  const { page, $ } = b, f = await ready(b, `flows-limit-${run}@example.test`), FULL = "Free 方案同時最多 2 個任務，完成一個就能再加";
  await api(f.token, "POST", "/functions/v1/api/owner/connect", { workspace_id: f.ws, handle: "flowbot", channel_ids: [f.general], capabilities: ["echo"] });
  const post = async (channel_id, body, more) => (await api(f.token, "POST", "/rest/v1/messages", { workspace_id: f.ws, channel_id, sender_kind: "human", sender_user_id: f.uid, body, ...more }))[0];
  const one = word("one"), two = word("two"), three = word("three"), off = word("off");
  for (const [channel, body] of [[f.general, one], [f.lab, two]]) await api(f.token, "POST", "/functions/v1/api/owner/tasks", { message_id: (await post(channel, body)).id });
  await post(f.general, three);
  const quota = () => $("#work-quota [aria-hidden]").innerText(), row = (text) => $("#work li").filter({ hasText: text }), said = (text) => $("#messages .msg").filter({ hasText: text });
  const work = async () => { await loadAgain(b); await $("#work-open").click(); await row(one).waitFor(); };
  await work();
  check("limit: limits are off: both tasks, and nothing of a limit", await row(two).count() === 1 && await $("#work-quota").isHidden() && await $("#work-full").isHidden());
  try {
    sql("update private.plan_settings set enforce = true");
    await work(); await $("#work-quota").waitFor();
    check("limit: on: how many of how many, on which plan, all of them listed", await quota() === "未完成的任務 2 / 2" && await $("#work-full").innerText() === FULL && await $("#work-unlisted").isHidden(), await $("#work").innerText());
    await picture(b, "limit-full");
    await $("#ws-name").click();
    check("limit: on Free the one workspace is all there is room for, and the menu says so", await until(async () => (await $('#ws-menu [data-key="add"]').innerText()).includes("Free 可以開 1 個，Pro 最多 5 個")) && await $('#ws-menu [data-key="add"]').getAttribute("aria-disabled") === "true", await $("#ws-menu").innerText());
    await page.keyboard.press("Escape");
    await $("#channels button", { hasText: "general" }).first().click();
    await said(three).hover(); await said(three).locator(".more-btn").click(); await $("#msg-menu button:last-child").click();
    b.full = true; await $("#task-add-go").click(); // the hub answers 409, and the browser notes that
    check("limit: a third is refused, in the same words, and the window stays", await until(async () => await $("#task-add-msg").textContent() === FULL) && await $("#task-add-title").inputValue() === three, await $("#task-add-msg").textContent());
    await page.keyboard.press("Escape");
    await post(f.general, `@flowbot ${off}, then tell <@${f.uid}>`, { type: "task_request" });
    const card = said(off).locator(".card").first(), text = async () => await card.count() ? card.innerText() : "";
    check("limit: a hand-off comes all the same: its card says that it is not in the list, and whom it calls", await until(async () => (await text()).includes("沒有進任務清單"), 15000) && /then tell @\S/.test(await text()), await text());
    await api(f.token, "POST", `/functions/v1/api/owner/channels/${f.lab}/archive`, { archived: true });
    await work(); await $("#work-quota").waitFor();
    check("limit: what is in an archived channel counts, and that is said", await quota() === "未完成的任務 2 / 2" && await row(two).count() === 0 && (await $("#work-unlisted").innerText()).includes("封存頻道"), await $("#work").innerText());
    await row(one).locator(".work-more").click(); await $('#task-acts [data-do="done"]').click(); await page.keyboard.press("Escape");
    check("limit: one is done: there is room again", await until(async () => await quota() === "未完成的任務 1 / 2") && await $("#work-full").isHidden(), await $("#work").innerText());
    await $("#channels button", { hasText: "general" }).first().click();
    await said(off).first().hover(); await said(off).first().locator(".more-btn").click(); await $("#msg-menu button:last-child").click(); await $("#task-add-go").click();
    check("limit: the hand-off is added after all, and its card says no more of it", await until(async () => await $("#task-add-sheet").isHidden() && !(await text()).includes("沒有進任務清單"), 15000), [await text(), await $("#task-add-msg").textContent()]);
  } finally { sql("update private.plan_settings set enforce = false"); }
}

// ---- a reviewer: an account with a password, an agent that asks for access, and Auth's own answers ----
async function password(b) {
  const { page, $, press } = b, email = `flows-password-${run}@example.test`, secret = word("pass-");
  b.wrongCodes = true; // Auth answers a wrong password with 400, and the browser notes that
  await signIn(b, email);
  const { token } = await fixtures(page);
  await api(token, "PUT", "/auth/v1/user", { password: secret }); // as the operator gives it one
  // Signed out behind the conversation's back: from a page that reads nothing, or what is still being read is refused.
  b.leaving = true;
  await page.goto(`${home}about/`);
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  b.leaving = false;
  // As an MCP client does it: Auth sends the browser to the consent page with an id.
  const callback = `${home}about/`;
  const client = await api(token, "POST", "/auth/v1/oauth/clients/register", { client_name: "Flows Agent", redirect_uris: [callback], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" });
  const query = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: callback, state: "flows", code_challenge: createHash("sha256").update("v".repeat(43)).digest("base64url"), code_challenge_method: "S256" });
  const to = (await fetch(`${stack}/auth/v1/oauth/authorize?${query}`, { redirect: "manual" })).headers.get("location");
  const id = to && new URL(to).searchParams.get("authorization_id");
  if (!id) throw new Error(`Auth did not send the browser to the consent page but to ${to}`);
  await page.goto(`${home}oauth/consent/?authorization_id=${id}&signin=password`);
  await press($("#msg a"));
  await $("#login-password").waitFor();
  const people = () => execFileSync("sh", ["-c", `${process.env.PSQL} -qtAX -c "select count(*) from auth.users"`], { input: "" }).toString().trim(), had = people();
  const enterPassword = async (who, what) => {
    await $("#password-email").fill(who); await $("#password").fill(what);
    await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === "/auth/v1/token" && r.request().method() === "POST"), press($("#password-go"))]);
  };
  for (const [who, what] of [[email, "not-it-at-all"], [`nobody-${email}`, secret]]) {
    await enterPassword(who, what);
    check(`password: ${who === email ? "a wrong one" : "an address without an account"}: refused, in the same words`, await until(async () => await $("#password-msg").innerText() === "Email 或密碼不對。"), await $("#password-msg").innerText());
  }
  check("password: no account was made", people() === had);
  b.leaving = true; // signed in, the app goes on to the consent page while it is still reading
  await enterPassword(email, secret);
  await $("#approve").waitFor();
  b.leaving = false;
  check("password: signed in, and back on the consent page for the same request", page.url() === `${home}oauth/consent/?authorization_id=${id}`, page.url());
  check("password: it names the agent", (await $("#title").innerText()).includes("Flows Agent"), await $("#title").innerText());
  await press($("#approve"));
  await page.waitForURL((u) => u.searchParams.has("code"));
  check("password: allowed, the agent gets its code", page.url().startsWith(callback) && new URL(page.url()).searchParams.get("state") === "flows");
}

// Who may make a 🔒 channel: the server says it, the page only shows it. Someone new, with the plan, and once it is over.
async function pro(b) {
  const makesKeys = async ({ $, press }) => {
    await press($("#e2e-body .primary")); const code = await $("#e2e-body .e2e-code code").textContent();
    await $("#e2e-body form input").fill(code); await press($("#e2e-body form .primary")); await $("#e2e-sheet").waitFor({ state: "hidden" });
  };
  const { page, $, press } = b, email = `flows-pro-${run}@example.test`, sql = (input) => execFileSync("sh", ["-c", `${process.env.PSQL} -qtAX -v ON_ERROR_STOP=1`], { input, encoding: "utf8" }).trim();
  const { token, uid, ws, general } = await ready(b, email), made = () => sql(`select count(*) from public.channels where workspace_id = '${ws}' and e2e`), noted = () => $("#new-kind-note").innerText();
  const direct = (fn, body) => api(token, "POST", `/rest/v1/rpc/${fn}`, body).then(() => "let through", (e) => e.message);
  const opens = async () => { await press($("#new-open")); await $("#new-sheet").waitFor(); }, shuts = () => press($("#new-sheet .sheet-close"));
  sql(`delete from private.account_plans where user_id = '${uid}'`); // a new account may be given a plan: here it has none
  await loadAgain(b); await opens(); await $("#new-kind-plan").waitFor(); await $("#new-channel-name").fill("secret"); await press($("#new-kind-locked"));
  check("pro: free: the switch is there with the plan's name, stays off and says why", await $("#new-kind-plan").innerText() === "Pro" && await until(async () => (await noted()).includes("Pro 方案的功能")) && !await $("#new-kind-locked").isChecked(), await noted());
  const upload = { h: "x", s: "x", wraps: {} }, asked = [await direct("e2e_create_channel", { p_workspace_id: ws, p_channel_id: crypto.randomUUID(), p_name: "secret", p_upload: upload }), await direct("e2e_set_identity", { p_enc: "x", p_sig: "x", p_backup: {} })];
  check("pro: free: the server refuses both a channel and keys when asked directly", asked.every((x) => x.includes("e2e_plan:")) && made() === "0" && sql(`select count(*) from public.e2e_identities where user_id = '${uid}'`) === "0", asked);
  await shuts(); sql(`insert into private.account_plans (user_id, plan_id) values ('${uid}', 'pro')`);
  await opens(); await $("#new-channel-name").fill("secret"); await $("#new-kind-plan").waitFor({ state: "hidden" }); await press($("#new-kind-locked"));
  await makesKeys(b); await until(() => $("#new-kind-locked").isChecked());
  await press($("#new-channel-submit")); await $("#new-sheet").waitFor({ state: "hidden" });
  check("pro: on Pro, without loading the page again: keys and a 🔒 channel", await until(async () => (await $("#channel-title").innerText()).includes("secret")) && made() === "1", await $("#channel-title").innerText());
  // The plan ends while the window is open: the page still offers it, the server doesn't.
  await opens(); await $("#new-channel-name").fill("another"); await press($("#new-kind-locked")); await until(() => $("#new-kind-locked").isChecked());
  sql(`delete from private.account_plans where user_id = '${uid}'`); b.refusing = true; await press($("#new-channel-submit"));
  check("pro: the plan ended just before: refused in words, the name still there, the switch still on", await until(async () => (await $("#new-channel-msg").innerText()).includes("方案沒有這個功能")) && made() === "1" && await $("#new-channel-name").inputValue() === "another" && await $("#new-kind-locked").isChecked() && (await noted()).includes("不受影響"), await $("#new-channel-msg").innerText());
  b.refusing = false; await shuts(); await loadAgain(b); await until(async () => await $("#me-e2e").count());
  if (!(await $("#channel-title").innerText()).includes("secret")) await press($("#channels button", { hasText: "secret" }).first());
  await $("#body").fill("還在這裡說話"); await press($("#send-btn"));
  const room = sql(`select id from public.channels where workspace_id = '${ws}' and e2e`);
  check("pro: Pro over: what they write in their 🔒 channel arrives, encrypted", await until(() => sql(`select count(*) from public.messages where channel_id = '${room}' and sender_user_id = '${uid}' and e2e is not null`) === "1") && (await $("#messages").innerText()).includes("還在這裡說話") && await $("#e2e-note").isHidden() && general !== room);
  await loadAgain(b);
  check("pro: Pro over: and is read again after loading the page", await until(async () => (await $("#messages").innerText()).includes("還在這裡說話")));
  // Someone new comes into the workspace, without a plan.
  const guest = await open({ width: 1024, height: 768 }), mail = `flows-pro-guest-${run}@example.test`;
  try {
    const { token: theirs, uid: who } = await ready(guest, mail), plan = (on) => sql(on ? `insert into private.account_plans (user_id, plan_id) values ('${who}', 'pro')` : `delete from private.account_plans where user_id = '${who}'`);
    const asks = (fn, body) => api(theirs, "POST", `/rest/v1/rpc/${fn}`, body).then(() => "let through", (e) => e.message), inIt = () => sql(`select count(*) from public.e2e_roster r join public.e2e_channels c using (channel_id, epoch) where r.channel_id = '${room}' and r.user_id = '${who}'`);
    plan(false); sql(`insert into public.workspace_members (workspace_id, user_id, role, display_name) values ('${ws}', '${who}', 'member', 'Mei Flow')`);
    await loadAgain(guest); await loadAgain(b);
    await guest.press(guest.$("#set-open")); await guest.$("#settings-sheet").waitFor();
    check("pro: free, in a workspace with a 🔒 channel: nothing about keys in the settings", !await guest.$("#me-e2e button").count());
    const refused = [await asks("e2e_set_identity", { p_enc: "x", p_sig: "x", p_backup: {} }), await asks("e2e_joinable", { p_channel_id: room })];
    check("pro: ... the server gives them no keys, and doesn't tell them who could be in the channel", refused[0].includes("e2e_plan:") && /42501|only who manages/.test(refused[1]), refused);
    const mei = $(".e2e-pick .member", { hasText: "Mei Flow" }), lists = async () => { if (await $("#e2e-sheet").isVisible()) await press($("#e2e-sheet .sheet-close")); if (!await $("#e2e-add").isVisible()) await press($("#channel-gear")); await press($("#e2e-add")); await mei.waitFor(); return await mei.innerText(); };
    let says = await lists();
    check("pro: who manages the channel sees that they need Pro, and has no button for them", says.includes("要 Pro 方案") && !await mei.locator("button").count(), says);
    plan(true); await guest.press(guest.$("#settings-sheet .sheet-close:visible")); await guest.press(guest.$("#new-open")); await guest.$("#new-kind-plan").waitFor({ state: "hidden" }); await guest.press(guest.$("#new-kind-locked")); await makesKeys(guest);
    says = await lists();
    check("pro: on Pro and with keys: they can be added", await mei.locator("button").count() === 1 && !says.includes("方案"), says);
    await press(mei.locator("button")); const yes = $("#e2e-body .primary"); await until(() => yes.isEnabled()); await press($("#e2e-body input[type=checkbox]"));
    plan(false); await press(yes); // over since the list was read
    const error = () => $("#e2e-body .error").innerText(); await until(error);
    check("pro: their plan ended while the numbers were compared: the server refuses, and it says what they need", (await error()).includes("對方要有 Pro 方案才能加入") && inIt() === "0", await error());
    says = await lists();
    check("pro: ... and with keys but no plan the list says Pro again", says.includes("要 Pro 方案") && !await mei.locator("button").count(), says);
    b.log.splice(0, b.log.length, ...b.log.filter((x) => !/status of 500/.test(x))); // that refusal: the API answers a 55000 so
    plan(true); await lists();
    check("pro: until then the only manager is told so", await $("#e2e-sole").count() === 1);
    await press(mei.locator("button")); await until(() => yes.isEnabled()); await press($("#e2e-body input[type=checkbox]")); await press(yes);
    check("pro: on Pro again: they are in", await until(() => inIt() === "1"), await $("#e2e-body").innerText());
    check("pro: ... as a second manager, so nothing is said about being the only one", await until(async () => await $("#e2e-sole").count() === 0));
    check("pro: the other browser: nothing refused, no other host", !guest.log.length && !guest.strays.length, [...guest.log, ...guest.strays]);
  } finally { await guest.context.close(); }
}

// ---- 🔒 with a passkey: a device that has never been here, one touch, and the messages can be read ----
async function locked(b) {
  const { page, $, press, context } = b, email = `flows-locked-${run}@example.test`, there = `${process.env.PASSKEY_ORIGIN}/Botdle/`;
  const sql = (input) => execFileSync("sh", ["-c", `${process.env.PSQL} -qtAX -v ON_ERROR_STOP=1`], { input, encoding: "utf8" }).trim();
  const door = createServer(server.listeners("request")[0]);
  await new Promise((ok, no) => door.on("error", no).listen(new URL(there).port, "127.0.0.1", ok));
  b.home = there;

  // What the passkey gives for the keys, noted here before the page has it, and all that the page lets out.
  // `other`: the same passkey answers with something else, as has been seen between two devices.
  const given = [], out = [], asked = []; let other = false;
  await context.exposeBinding("noteGiven", (_, bytes, how) => { asked.push(how); if (bytes) given.push(Buffer.from(bytes.map((x) => other ? x ^ 90 : x))); return other; });
  await context.addInitScript(() => {
    const note = window.noteGiven, c = navigator.credentials; delete window.noteGiven;
    if (!c) return; // not on an empty page
    for (const how of ["get", "create"]) {
      const real = c[how].bind(c);
      c[how] = async (o) => {
        const asking = real(o);
        if (o?.mediation === "conditional") window.suggesting = true;
        const got = await asking, first = got?.getClientExtensionResults?.().prf?.results?.first;
        const verify = o.publicKey?.userVerification ?? o.publicKey?.authenticatorSelection?.userVerification;
        const change = await note(first ? Array.from(new Uint8Array(first)) : null, `${how} ${verify} ${o.publicKey?.rpId ?? o.publicKey?.rp?.id}`);
        if (first && change) new Uint8Array(first).forEach((x, i, all) => { all[i] = x ^ 90; });
        return got;
      };
    }
  });
  context.on("request", (r) => out.push(`${r.url()}\n${JSON.stringify(r.headers())}\n${r.postDataBuffer()?.toString("latin1") ?? ""}`));
  context.on("console", (m) => out.push(m.text()));
  page.on("websocket", (ws) => ws.on("framesent", ({ payload }) => out.push(String(payload))));
  // Everything kept in this browser. Keys are named by what may be done with them: their bytes can't be had.
  const kept = () => page.evaluate(async () => {
    const all = [location.href, JSON.stringify(history.state), document.cookie, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })], keys = [];
    const walk = (x) => {
      if (x instanceof CryptoKey) { keys.push(`${x.type} ${x.algorithm.name} ${x.type === "private" && x.extractable ? "can be read out" : "stays"}`); return "key"; }
      if (x instanceof ArrayBuffer || ArrayBuffer.isView(x)) return Array.from(new Uint8Array(x.buffer ?? x, x.byteOffset ?? 0, x.byteLength)).join();
      return x && typeof x === "object" ? Object.entries(x).map(([k, v]) => `${k}:${walk(v)}`).join("|") : String(x);
    };
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise((ok, no) => { const r = indexedDB.open(name); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
      for (const store of db.objectStoreNames) all.push(walk(await new Promise((ok, no) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); })));
      db.close();
    }
    return { all, keys };
  });
  const forms = (x) => [x.toString("base64"), x.toString("base64url"), x.toString("base64").replaceAll("=", ""), x.toString("hex"), x.toString("hex").toUpperCase(), Array.from(x).join(), Array.from(x).join(", "), x.toString("latin1")];
  const found = (texts) => given.flatMap((x) => forms(x)).filter((f) => texts.some((s) => s.includes(f) || s.includes(encodeURIComponent(f)))).length;

  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable", { enableUI: false });
  const device = async (hasPrf = true) => (await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf, automaticPresenceSimulation: false } })).authenticatorId;
  let at = await device();
  const holds = async () => (await cdp.send("WebAuthn.getCredentials", { authenticatorId: at })).credentials;
  const swap = async (hasPrf) => { await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: at }); at = await device(hasPrf); };
  const touching = async (go) => {
    await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: at, enabled: true });
    try { return await go(); } finally { await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: at, enabled: false }); }
  };
  const text = (where) => $(where).innerText(), says = (what, where) => until(async () => (await text(where)).includes(what));
  const shots = async (name) => { if (SHOTS) for (const mode of ["dark", "light"]) { await page.emulateMedia({ colorScheme: mode }); await picture(b, `locked-${name}-${mode}`); } };
  const rows = $("#passkeys li"), add = $("#passkeys-add"), row = $("#me-e2e"), sheet = $("#e2e-sheet"), button = (name) => sheet.getByRole("button", { name, exact: true });
  const settings = async () => { if (!await $("#settings-sheet").evaluate((d) => d.open)) await press($("#set-open")); await add.waitFor(); await row.waitFor(); };
  const shut = async () => { await page.keyboard.press("Escape"); await until(async () => !await $("#settings-sheet").evaluate((d) => d.open)); };
  const addPasskey = async () => {
    // As if they had just come by mail, which is asked for before one is added.
    sql(`insert into auth.mfa_amr_claims (id, session_id, created_at, updated_at, authentication_method) select gen_random_uuid(), id, now(), now(), 'otp' from auth.sessions where user_id = '${uid}' on conflict (session_id, authentication_method) do update set created_at = now()`);
    const had = await rows.count();
    await touching(async () => { await press(add); await until(async () => await rows.count() === had + 1); });
  };
  const signOut = async () => {
    b.signingOut = b.leaving = true;
    if (await $("#settings-sheet").evaluate((d) => d.open)) await press($("#devices .to-account")); else await press($("#me"));
    await page.evaluate(() => { window.beforeSignOut = true; });
    await press($("#signout"));
    // Asked first when there are keys here.
    const left = () => page.evaluate(() => !window.beforeSignOut && document.getElementById("login")?.hidden === false).catch(() => false);
    await until(async () => await $("#ask").isVisible() || await left());
    if (await $("#ask").isVisible()) await press($("#ask-yes"));
    await until(left);
    b.signingOut = b.leaving = false;
  };
  // Signed out, and nothing left in the browser: as a device that has never been here. Then in, with one touch.
  const newDevice = async () => {
    b.leaving = true;
    await page.goto("about:blank"); await cdp.send("Storage.clearDataForOrigin", { origin: process.env.PASSKEY_ORIGIN, storageTypes: "all" });
    await page.goto(there); b.leaving = false;
    await $("#login-passkey").waitFor();
  };
  const withPasskey = async () => {
    await page.waitForFunction(() => window.suggesting); // a touch before that would go to what the browser suggests, not to the button
    await touching(async () => { await press($("#login-passkey")); await signedIn(b); });
  };
  const copies = () => sql(`select coalesce(string_agg(id::text, ',' order by created_at), '') from public.e2e_passkey_backups where user_id = '${uid}'`).split(",").filter(Boolean);
  const readCode = async () => (await text(".e2e-code code")).replace(/\s/g, "");
  const typeCode = async (code, name) => { await sheet.locator(".e2e-code-box").fill(code); await press(button(name)); };

  const { uid } = await ready(b, email);
  sql(`insert into private.e2e_people (user_id) values ('${uid}')`);
  await loadAgain(b);

  // --- the first keys, by someone who came with a passkey: one code, and the passkey opens them too
  await settings(); await addPasskey();
  await signOut(); await withPasskey(); await settings();
  await press(row.locator("button")); await press(button("產生我的救援碼")); await $(".e2e-code").waitFor();
  const code = await readCode();
  check("locked: making the first keys says who else could read, before anything is sent", (await text("#e2e-body")).includes("能用這支 passkey 的人，也讀得到你的 🔒 頻道") && await sheet.locator("input[type=checkbox]").isChecked() && !copies().length, await text("#e2e-body").then((x) => x.replaceAll(code, "…")));
  await typeCode(code, "我存好了，完成");
  check("locked: the keys are made, and one copy for the passkey is on the server", await until(() => copies().length === 1) && await says("這台裝置可以讀", "#me-e2e"), [copies().length, await text("#me-e2e")]);
  check("locked: the list of passkeys says so", await until(async () => (await rows.first().innerText()).includes("也能打開 🔒 頻道")), await rows.first().innerText());
  await shut();
  const secret = word("只有我們-");
  await press($("#new-open")); await $("#new-channel-name").fill("vault"); await press($('label:has(#new-kind-locked)')); await until(() => $("#new-kind-locked").isChecked()); await press($("#new-channel-submit"));
  await until(async () => (await text("#channel-title")).includes("vault"));
  await $("#body").fill(secret); await $("#body").press("Enter");
  check("locked: a message in a 🔒 channel, unreadable in the database", await says(secret, "#messages") && await until(() => sql(`select count(*) from public.messages m join public.channels c on c.id = m.channel_id where c.name = 'vault' and c.created_by = '${uid}'`) === "1") && sql(`select count(*) from public.messages where to_jsonb(messages)::text like '%${secret}%'`) === "0");
  const here = page.url();

  // --- signing out takes the keys away
  await signOut();
  const after = await kept();
  check("locked: signed out: no key is left on this device", !after.keys.some((k) => k.startsWith("private")), after.keys);

  // --- a new device: one touch
  await newDevice(); await withPasskey();
  check("locked: and the page says that it was opened", await says("打開了，這台裝置可以讀", "#toast"), await text("#toast"));
  b.leaving = true; await page.goto(here); b.leaving = false; await until(async () => (await text("#channel-title")).includes("vault"));
  check("locked: on a device that has never been here one touch signs in and opens 🔒: nobody typed a code", await says(secret, "#messages"), [await text("#messages"), await text("#e2e-note")]);
  const now = await kept();
  check("locked: the private keys there can't be read out", now.keys.filter((k) => k.startsWith("private")).length === 2 && now.keys.every((k) => k.endsWith("stays")), now.keys);
  check("locked: and before writing the channel is to be checked, as after the code", await $("#e2e-note").isVisible() && (await text("#e2e-note")).includes("先確認成員名單"), await text("#e2e-note"));
  await shots("opened");

  // --- the same passkey that answers differently there: signed in all the same, the code, and nothing is overwritten
  const first = copies(), credentials = await holds();
  await signOut(); other = true; await newDevice(); await withPasskey(); await settings();
  check("locked: another answer: signed in, and the code is asked for", await says("救援碼", "#me-e2e"), await text("#me-e2e"));
  await press(row.locator("button")); await sheet.locator("form").waitFor();
  check("locked: it says that this passkey did not open it", (await text("#e2e-body")).includes("這次打不開"), await text("#e2e-body"));
  check("locked: and the copy is as it was", copies().join() === first.join(), copies());
  await shots("other-answer");
  await typeCode(code, "打開");
  check("locked: the code opens it, and that adds a copy beside the first", await says("這台裝置可以讀", "#me-e2e") && await until(() => copies().length === 2) && copies()[0] === first[0], copies());
  await signOut(); await newDevice(); await withPasskey(); await settings();
  check("locked: from then on this one opens it too", await says("這台裝置可以讀", "#me-e2e"), await text("#me-e2e"));
  other = false;
  await signOut(); await newDevice(); await withPasskey(); await settings();
  check("locked: and so does the first device", await says("這台裝置可以讀", "#me-e2e"), await text("#me-e2e"));

  // --- from the settings, for another passkey; deleting that one deletes its copy, not the others
  await swap(true); await addPasskey();
  await press(row.locator("button")); await press(button("讓 passkey 打開 🔒 頻道"));
  await touching(async () => { await press(button("選 passkey")); await sheet.locator(".e2e-code-box").waitFor(); });
  await typeCode("AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA", "完成設定");
  check("locked: without the right code no passkey is added", await says("打不開你的鑰匙", "#e2e-body") && copies().length === 2, [copies().length, await text("#e2e-body")]);
  await typeCode(code, "完成設定");
  check("locked: with it, it is", await until(() => copies().length === 3), copies().length);
  await page.keyboard.press("Escape"); await settings();
  await press(rows.first().locator(".danger")); await $("#ask").waitFor();
  check("locked: deleting that passkey says that it opens them no more", (await text("#ask")).includes("不能再打開 🔒 頻道"), await text("#ask"));
  await press($("#ask-yes"));
  check("locked: and it does, that one alone", await until(() => copies().length === 2) && copies()[0] === first[0], copies());

  // --- one that knows nothing of it
  await swap(false); await addPasskey(); await signOut(); await newDevice(); await withPasskey(); await settings();
  check("locked: a passkey that can't do it signs in just the same", await rows.count() === 2, await rows.count());
  await press(row.locator("button")); await sheet.locator(".e2e-code-box").waitFor();
  await typeCode(code, "用救援碼打開");
  check("locked: and the recovery code opens 🔒 as before", await says("這台裝置可以讀", "#me-e2e") && copies().length === 2, await text("#me-e2e"));

  // --- new keys: what the passkeys had is over
  await press(row.locator("button")); await press(button("換一組新的鑰匙")); await press(button("我知道，產生新的救援碼")); await $(".e2e-code").waitFor();
  const newer = await readCode();
  await typeCode(newer, "我存好了，完成");
  check("locked: new keys: the copies of the old ones are gone", await until(() => !copies().length), copies());

  // --- signed in by mail: one more press, and the code is typed for the last time
  await until(async () => (await text("#e2e-title")) === "鑰匙換好了");
  const renewed = await text("#e2e-body");
  check("locked: ... and the last page says which passkeys to delete, and why", renewed.includes("舊的 passkey 打不開 🔒 頻道了") && await sheet.locator(".e2e-old li").count() >= 1, renewed);
  await shots("renewed");
  await press(button("去換 passkey"));
  check("locked: ... and leads to the list of them", await until(async () => !await sheet.evaluate((d) => d.open) && await page.evaluate(() => document.activeElement?.id === "passkeys")));
  await swap(true); await addPasskey(); await signOut(); await newDevice(); later(email, 5); await signIn(b, email); await settings();
  await press(row.locator("button")); await sheet.locator(".e2e-code-box").fill(newer);
  await touching(async () => { await press(button("也讓 passkey 打開 🔒 頻道")); await sheet.locator("input[type=checkbox]").waitFor(); });
  await press(button("打開"));
  check("locked: signed in by mail, the same step lets a passkey open them", await until(() => copies().length === 1) && await says("這台裝置可以讀", "#me-e2e"), [copies().length, await text("#me-e2e")]);
  await signOut(); await newDevice(); await withPasskey(); await settings();
  check("locked: and the next time it does", await says("這台裝置可以讀", "#me-e2e"), await text("#me-e2e"));

  // --- all along
  const end = await kept(), all = [...out, ...end.all, ...now.all, ...after.all];
  check("locked: every time a finger, a face or a PIN was asked for, for the address the server names", asked.length > 6 && asked.every((x) => x.endsWith(" required localhost")), asked);
  check("locked: the passkeys gave something each time, and what goes out was looked at", given.length > 5 && out.some((x) => x.includes("/passkeys/authentication/verify") && x.includes(credentials[0].credentialId.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""))), [given.length, out.length]);
  check("locked: what they gave is in no request, header, address, log or storage", found(all) === 0, `${found(all)} forms found`);
  check("locked: nor is a recovery code", ![code, newer].some((c) => all.some((x) => x.replaceAll("-", "").includes(c.replaceAll("-", "")))));
  await page.goto("about:blank");
  await new Promise((ok) => { door.close(ok); door.closeAllConnections(); });
}

{ // an error that has no stack is still told, and where; what signs somebody in is not
  const b = await open({ width: 390, height: 844 }), at = `${origin}/no-stack`, thrown = `new DOMException("cut off at ${origin}/verify(1)?a=f(1)&q=it's&token=abc123", "AbortError")`;
  await b.context.route(`${at}*`, (route) => route.fulfill({ contentType: "text/html", body: `<script>Promise.reject(${thrown})</script>` }));
  await b.page.goto(`${at}?code=123456#token_hash=abc123`);
  await until(() => b.log.length);
  check("an error in a page: its name, its message and where, without a code or a token", b.log.length === 1 && ["AbortError", `cut off at ${origin}/verify(1)`, `(${at})`].every((x) => b.log[0].includes(x)) && !/abc123|123456/.test(b.log[0]), b.log);
  await b.context.close();
}
{ // a size that no ResizeObserver was told of: which element, from what to what, and whose observer
  const b = await open({ width: 390, height: 844 }), at = `${origin}/resizes`;
  await b.context.route(`${at}*`, (route) => route.fulfill({ contentType: "text/html", body: '<div id="grows" class="a b" style="height:10px;padding:5px"></div><p id="stays">.</p><script>const o = new ResizeObserver(() => { document.getElementById("grows").style.height = "30px"; }); for (const n of document.querySelectorAll("[id]")) o.observe(n);</script>' }));
  await b.page.goto(`${at}?code=123456#token_hash=abc123`);
  await until(() => b.resizes.length);
  const said = b.resizes[0]?.split("told before")[0] ?? "";
  check("a resize that was not told: the element, its sizes and the observer, and no other element", b.resizes.length === 1 && /a script in the page: div#grows\.a\.b was told [\d.]+x10 in [\d.]+x20, is [\d.]+x30 in [\d.]+x40/.test(said) && !said.includes("p#stays"), b.resizes);
  check("a resize that was not told: what was told and answered before, without a code or a token", /ms a script in the page: div#grows\.a\.b .*p#stays/.test(b.resizes[0]) && b.resizes[0].includes(`GET ${at}: 200`) && !/abc123|123456/.test(b.resizes[0]), b.resizes);
  await b.context.close();
}
for (const locale of Object.keys(MAILS)) if (!only || only === "mail") await part(`mail ${locale}`, { width: 390, height: 844, touch: true, noTick: true, locale }, mail(locale));
if (!only || only === "channel") await part("channel", { width: 1440, height: 900, noTick: true }, channel);
if (!only || only === "drafts") await part("drafts", { width: 1440, height: 900 }, drafts);
if (!only || only === "tabs") await part("tabs", { width: 1440, height: 900 }, tabs);
if (!only || only === "menu") await part("menu", { width: 390, height: 844, touch: true }, menu);
for (const [width, height, touch] of [[1440, 900, false], [390, 844, true]]) {
  if (!only || only === "switch") await part(`switch ${width}`, { width, height, touch, motion: "no-preference" }, switching);
}
if (!only || only === "password") await part("password", { width: 1280, height: 800 }, password);
if (!only || only === "rename") await part("rename", { width: 1280, height: 800 }, rename);
if (!only || only === "devices") await part("devices", { width: 1280, height: 800 }, devices);
if (engine === "chromium" && (!only || only === "passkeys")) await part("passkeys", { width: 1280, height: 800 }, passkeys);
if (engine === "chromium" && (!only || only === "locked")) await part("locked", { width: 1280, height: 800 }, locked);
if (!only || only === "pro") await part("pro", { width: 1280, height: 800 }, pro);
if (!only || only === "update") await part("update", { width: 1280, height: 800 }, update);
if (!only || only === "dm") await part("dm", { width: 1280, height: 800, noTick: true }, direct);
if (!only || only === "limit") await part("limit", { width: 1280, height: 800 }, limit);
for (const [width, height, touch] of [[390, 844, true], [1280, 800, false]]) {
  if (!only || only === "threads") await part(`threads ${width}`, { width, height, touch, noTick: true }, threads);
}
for (const [width, height] of [[360, 740], [390, 844]]) {
  if (only && (only !== "phone" || width !== 390)) continue;
  await part(`phone ${width}`, { width, height, touch: true, noTick: true }, phone);
}
for (const [width, height, touch] of [[390, 844, true], [1440, 900, false]]) {
  if (only && (only !== "bots" || width !== 390)) continue;
  await part(`bots ${width}`, { width, height, touch, noTick: true }, several);
}

await browser.close(); server.close(); proxy.close();
// The page asks this one for the connector's version. The answer above is missed now and then, when the page is loaded
// again at that moment; any other address there still ends up in strays. So
// is one of the check for robots when its page is let go: the proxy sees only the host, any other address there is in strays too.
const out = tried.filter((host) => !["raw.githubusercontent.com:443", ...CHECK_HOSTS].includes(host));
check("nothing tried to leave this computer", !out.length, out);
if (captcha) check("Auth wanted a token of the check, and got one", wanted.refused > 0 && wanted.passed > 0, wanted);
check("every file the pages ask for is there", !site.missing.length, site.missing);
if (results.includes(false) && broke.length) console.log(`answers of 500 and up:\n  ${broke.join("\n  ")}`);
console.log(`${results.filter(Boolean).length}/${results.length} passed (${engine}${broken ? `, BREAK=${broken}` : ""}, ${Math.round((Date.now() - started) / 1000)} s)`);
process.exit(results.every(Boolean) ? 0 : 1);
