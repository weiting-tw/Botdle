// How long it takes from the link in the sign-in mail until one can type, against a local Supabase stack:
//   KEEP=1 ONLY=channel web/tests/flows.sh chromium                        starts the stack and prints the three exports
//   node web/tests/sign-in-speed.mjs [phone] [phone-slow] [desktop]        5 times each, first visit and again; without a name: phone and desktop
//   FROM=<another checkout> node web/tests/sign-in-speed.mjs phone         the page of that one, for the numbers before a change
//   OLD=1 node web/tests/sign-in-speed.mjs phone                           instead: a link that signs in by itself, as the mails had it before the button on the page
//   PLAIN=1 node web/tests/sign-in-speed.mjs phone                         instead: the page opened as usual (signed in, signed out, with an invite link)
//   RUNS=9  SHOTS=<dir>  JSON=<file>
// The mail leads to a page with a button. The time in which a person finds and presses it is not in the numbers: it
// is pressed once the page has been quiet for a second, and what comes after counts from the press.
// It measures and passes no judgement: the checks are in loading.test.mjs and browser.mjs. The page is the published copy
// (scripts/publish-web.mjs build), sent as GitHub Pages does: HTTP/2, gzip, ETag. A local stack answers at once,
// so both servers stand behind a line with the round trip and the speed below. It delays the bytes themselves, so
// a new connection costs its three round trips (TCP, TLS, the request) as it does outside. Looking up names is not in it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import net from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { chromium } from "playwright";

const PROFILES = { // rtt in ms, down in Mbit/s, cpu: how many times slower
  phone: { rtt: 70, down: 12, cpu: 4, width: 390, height: 844, touch: true }, // 4G
  "phone-slow": { rtt: 165, down: 9, cpu: 4, width: 390, height: 844, touch: true }, // what Chrome calls Fast 4G
  desktop: { rtt: 20, down: 50, cpu: 1, width: 1280, height: 800, touch: false },
};
// ms more for each answer of Supabase: from the edge near the person to the region of the project, and back. An edge
// function asks there twice, for the person and for the data. That one may have to be started first is not in it.
const REGION = 40, FUNCTION = 80;
const RUNS = Number(process.env.RUNS || 5), { SHOTS, JSON: OUT, PLAIN, OLD } = process.env;
const stop = (why) => { console.error(why); process.exit(2); };
const names = process.argv.slice(2).length ? process.argv.slice(2) : ["phone", "desktop"];
for (const n of names) if (!PROFILES[n]) stop(`no such profile: ${n} (${Object.keys(PROFILES).join(", ")})`);
const local = (name) => {
  const url = URL.parse(process.env[name] ?? "");
  if (url?.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname)) stop(`set ${name} to http on 127.0.0.1: this makes a user and messages`);
  return url.origin;
};
const stack = local("SUPABASE_URL"), mailpit = local("MAILPIT_URL"), KEY = process.env.SUPABASE_ANON_KEY || stop("set SUPABASE_ANON_KEY");
const from = resolve(process.env.FROM ?? fileURLToPath(new URL("../..", import.meta.url)));
const tmp = mkdtempSync(join(tmpdir(), "botdle-speed-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

// ---- the line: everything on it shares the speed, and arrives half a round trip later ----
let line = PROFILES[names[0]], free = 0;
const open = new Set();
const hangUp = () => { for (const s of open) s.destroy(); }; // who comes again later has no connection left
function behind(port) {
  const front = net.createServer((client) => {
    const server = net.connect(port, "127.0.0.1"), opened = performance.now();
    open.add(client); client.on("close", () => open.delete(client));
    client.setNoDelay(true); server.setNoDelay(true);
    // Two timers may end the other way round, so each only sends what is first in its queue.
    const queues = new Map([[client, []], [server, []]]);
    const later = (to, at, data) => {
      queues.get(to).push(data);
      setTimeout(() => { const next = queues.get(to).shift(); if (!to.destroyed) next ? to.write(next) : to.end(); }, Math.max(0, at - performance.now()));
    };
    // What the client sends waits for the handshake of TCP, one round trip.
    client.on("data", (d) => later(server, Math.max(performance.now(), opened + line.rtt) + line.rtt / 2, d));
    let last = 0;
    server.on("data", (d) => {
      for (let i = 0; i < d.length; i += 14600) {
        const part = d.subarray(i, i + 14600);
        free = Math.max(free, performance.now()) + part.length * 8 / (line.down * 1000);
        later(client, last = free + line.rtt / 2, part);
      }
    });
    client.on("end", () => later(server, performance.now() + line.rtt / 2)); server.on("end", () => later(client, Math.max(last, performance.now() + line.rtt / 2) + 1));
    for (const [a, b] of [[client, server], [server, client]]) a.on("error", () => b.destroy());
  });
  return new Promise((ok) => front.listen(0, "127.0.0.1", () => ok(`https://127.0.0.1:${front.address().port}`)));
}
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=127.0.0.1", "-keyout", join(tmp, "key"), "-out", join(tmp, "cert")], { stdio: "pipe" });
const tls = { key: readFileSync(join(tmp, "key")), cert: readFileSync(join(tmp, "cert")), allowHTTP1: true };
const serve = async (answer) => {
  const server = http2.createSecureServer(tls, answer);
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return { server, url: await behind(server.address().port) };
};

// ---- Supabase ----
const back = new URL(stack);
let site;
const headers = (h) => Object.fromEntries(Object.entries(h).filter(([k]) => !k.startsWith(":") && !["connection", "keep-alive", "transfer-encoding", "host", "upgrade"].includes(k)));
const agent = new http.Agent({ keepAlive: true });
const hub = await serve((req, res) => {
  const out = http.request({ host: back.hostname, port: back.port, method: req.method, path: req.url, agent, headers: { ...headers(req.headers), host: back.host } }, (r) => setTimeout(() => {
    const h = headers(r.headers);
    if (h.location) h.location = h.location.replace(/^http:\/\/127\.0\.0\.1:3000/, site.url); // the link leads back to the page
    res.writeHead(r.statusCode, h); r.pipe(res);
  }, req.url.startsWith("/functions/") ? FUNCTION : REGION));
  out.on("error", () => res.writeHead(502).end());
  req.pipe(out);
});
hub.server.on("upgrade", (req, socket) => { // the live connection
  const to = net.connect(back.port, back.hostname, () => {
    to.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries({ ...req.headers, host: back.host }).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`);
    to.pipe(socket); socket.pipe(to);
  });
  for (const s of [to, socket]) s.on("error", () => { to.destroy(); socket.destroy(); });
});

// ---- the page ----
execFileSync("node", [join(from, "scripts/publish-web.mjs"), "build", join(tmp, "site"), "99"], { stdio: "pipe" });
const config = readFileSync(join(from, "web/config.js"), "utf8"), HOSTED = /SUPABASE_URL = "([^"]+)"/.exec(config)[1], HOSTED_KEY = /PUBLISHABLE_KEY = "([^"]+)"/.exec(config)[1];
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };
const ready = new Map(); // zipped once, not while someone waits
function file(path) {
  if (ready.has(path)) return ready.get(path);
  const full = join(tmp, "site", path);
  if (!existsSync(full)) return null;
  let body = readFileSync(full);
  if (/\.(html|js|css)$/.test(path)) body = Buffer.from(String(body).replaceAll(HOSTED, hub.url).replaceAll(HOSTED.replace("https:", "wss:"), hub.url.replace("https:", "wss:")).replaceAll(HOSTED_KEY, KEY));
  const zip = /\.(html|js|css|svg|webmanifest)$/.test(path), made = { body: zip ? gzipSync(body) : body, zip, etag: `"${createHash("sha1").update(body).digest("hex")}"`, type: TYPES[extname(path)] ?? "application/octet-stream" };
  ready.set(path, made);
  return made;
}
site = await serve((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "https://x").pathname)).replace(/\/$/, "/index.html"), f = path.startsWith("/Botdle/") && file(path.slice(8));
  if (!f) return res.writeHead(404).end();
  // GitHub Pages says 10 minutes. Whoever comes again does so later: then each file is asked for again and answered with 304.
  const h = { etag: f.etag, "cache-control": "max-age=0", "content-type": f.type, vary: "Accept-Encoding", ...(f.zip ? { "content-encoding": "gzip" } : {}) };
  if (req.headers["if-none-match"] === f.etag) return res.writeHead(304, h).end();
  res.writeHead(200, h).end(f.body);
});

// ---- a person with a few channels and a conversation ----
const PAGE = "http://127.0.0.1:3000/Botdle/?mail=zh-Hant"; // Supabase must allow it; the line has the page elsewhere
const EMAIL = `speed-${Date.now().toString(36)}@example.com`, seen = new Set();
async function api(token, method, path, body) {
  const r = await fetch(stack + path, { method, headers: { apikey: KEY, Authorization: `Bearer ${token ?? KEY}`, "Content-Type": "application/json", Prefer: "return=representation" }, body: body && JSON.stringify(body) }), text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
async function newLink(old = OLD) {
  for (;;) { // Supabase sends one address at most one mail a second
    const r = await fetch(`${stack}/auth/v1/otp?redirect_to=${encodeURIComponent(PAGE)}`, { method: "POST", headers: { apikey: KEY, "Content-Type": "application/json" }, body: JSON.stringify({ email: EMAIL, create_user: true }) });
    if (r.ok) break;
    if (r.status !== 429) throw new Error(`no mail: ${r.status} ${await r.text()}`);
    await new Promise((go) => setTimeout(go, 250));
  }
  for (const end = Date.now() + 15000; Date.now() < end; await new Promise((go) => setTimeout(go, 50))) {
    const { messages } = await (await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${EMAIL}"`)}`)).json(), mail = messages?.find((m) => !seen.has(m.ID));
    if (!mail) continue;
    seen.add(mail.ID);
    const { HTML } = await (await fetch(`${mailpit}/api/v1/message/${mail.ID}`)).json();
    const token = /#token_hash=([^"&]+)/.exec(HTML)[1];
    return old ? `${hub.url}/auth/v1/verify?token=${token}&type=email&redirect_to=${encodeURIComponent(PAGE)}` : `${site.url}/Botdle/?mail=zh-Hant#token_hash=${token}`;
  }
  throw new Error("no sign-in mail");
}
{
  const r = await fetch((await newLink(true)).replace(hub.url, stack), { redirect: "manual" });
  const token = new URLSearchParams(r.headers.get("location").split("#")[1]).get("access_token");
  const ws = (await api(token, "POST", "/functions/v1/api/owner/bootstrap", { lang: "zh-Hant" })).workspace.id, uid = (await api(token, "GET", "/auth/v1/user")).id;
  const [general] = await api(token, "GET", `/rest/v1/channels?workspace_id=eq.${ws}&select=id`);
  for (const name of ["design", "launch", "support"]) await api(token, "POST", "/rest/v1/channels", { workspace_id: ws, name, created_by: uid });
  for (let i = 0; i < 20; i++) await api(token, "POST", "/rest/v1/messages", { workspace_id: ws, channel_id: general.id, sender_kind: "human", sender_user_id: uid, body: `第 ${i + 1} 則：週五上線前要看過的項目，先整理成一份清單。` });
}

// ---- what the person sees, looked at before every picture the browser draws ----
function watch() {
  if (top !== window) return;
  let seen = globalThis.__seen = {}, from = 0;
  const note = (what) => { seen[what] ??= performance.now() - from; };
  addEventListener("click", (e) => { if (e.target.id === "login-link-go") { from = globalThis.__pressed = e.timeStamp; seen = globalThis.__after = {}; } }, true);
  const shown = (n) => !!n && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== "hidden";
  const look = () => {
    const by = (id) => document.getElementById(id), text = by("loading")?.innerText ?? "";
    if (shown(by("loading")) && text.trim()) note("words");
    if (shown(by("loading")) && /正在登入|載入你的頻道/.test(text)) note("signing");
    if (shown(by("login"))) note("login");
    if (shown(by("app"))) note("app");
    const box = by("body"), r = shown(box) && box.getBoundingClientRect();
    if (r && !box.disabled && !box.closest("[inert]") && by("channel-title").textContent.startsWith("#") && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === box) note("type");
    if (by("messages")?.querySelector(".msg")) note("messages");
    if (shown(by("login-link-go")) && by("login-link-go").textContent) note("button");
    if (shown(by("email")) && by("login-send").textContent) note("email");
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
async function once(context, profile, shot, to = null) {
  const link = to ?? await newLink(), page = await context.newPage(), cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: profile.cpu });
  const said = [];
  page.on("console", (m) => said.push(m.text())); page.on("pageerror", (e) => said.push(e.stack || e.message || `an error of type ${e.name}`)); page.on("requestfailed", (r) => said.push(`${r.url().replace(/[?#].*/, "")}: ${r.failure()?.errorText}`));
  await page.goto(link, { waitUntil: "commit" });
  try {
    await page.waitForFunction(() => { const s = globalThis.__seen; return s?.email || s?.button || (s?.type && s?.messages); }, null, { timeout: 30000, polling: 100 });
    if (await page.evaluate(() => globalThis.__seen.button)) {
      await page.waitForLoadState("networkidle"); await page.waitForTimeout(1000); // a person looks first
      await page.locator("#login-link-go").click();
      await page.waitForFunction(() => globalThis.__after?.type && globalThis.__after.messages, null, { timeout: 30000, polling: 100 });
    }
  } catch {
    throw new Error(`the page did not get there: ${JSON.stringify(await page.evaluate(() => [globalThis.__seen, document.body.innerText.slice(0, 200), performance.getEntriesByType("resource").map((e) => `${e.name.replace(/[?#].*$/, "")} ${Math.round(e.responseEnd)}`)]), null, 1)}\n${said.join("\n")}`);
  }
  const got = await page.evaluate(() => ({ ...globalThis.__seen, after: globalThis.__after, pressed: globalThis.__pressed, first: performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
    files: performance.getEntries().filter((e) => ["navigation", "resource"].includes(e.entryType)).map((e) => ({ url: e.name.replace(/[?#].*$/, ""), type: e.initiatorType, start: e.fetchStart, end: e.responseEnd })) }));
  if (shot) await page.screenshot({ path: shot });
  return { page, got };
}
const middle = (all) => { const s = all.filter((x) => x !== undefined).sort((a, b) => a - b); return s.length ? s[s.length >> 1] : undefined; };
const STEPS = [ // [what, the files or requests it is about]: from the first start to the last end
  ["the link itself and index.html", (f) => f.type === "navigation"],
  ["style.css", (f) => /\/style\.css$/.test(f.url)],
  ["the scripts", (f) => /\/v99\/.*\.js$/.test(f.url)],
  ["Supabase: signing in (/verify)", (f) => /\/auth\/v1\/verify$/.test(f.url)],
  ["Supabase: who is this (/user)", (f) => /\/auth\/v1\/user$/.test(f.url)],
  ["Supabase: which workspace", (f) => /\/owner\/bootstrap$|\/rest\/v1\/(workspaces|workspace_members)$/.test(f.url)], // the last two are also read with the channels
  ["Supabase: channels, bots, people", (f) => /\/rest\/v1\/(channels|agents|connectors)$/.test(f.url)],
  ["Supabase: the messages", (f) => /\/rest\/v1\/messages$/.test(f.url)],
];
const MARKS = [["first", "first content"], ["words", "says it is loading"], ["signing", "says it is signing in"], ["login", "the sign-in page"], ["button", "one can press the button"], ["email", "one can type the address"], ["app", "the main page"], ["type", "one can type"], ["messages", "the messages"]];
// No context.route(): with it Playwright answers every CORS preflight itself, which costs a round trip outside, and turns the cache off.
const browser = await chromium.launch({ args: [
  "--ignore-certificate-errors", // for a connection opened ahead, where ignoreHTTPSErrors is not asked
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", // the page asks GitHub for the connector's version, and botdle.com for the check for robots
  "--no-proxy-server", // that would look up the names itself
] }), all = {};
for (const name of names) {
  const profile = line = PROFILES[name], runs = PLAIN ? { "signed in": [], "signed out": [], "invite link": [] } : { first: [], again: [] };
  const person = async () => {
    const c = await browser.newContext({ ignoreHTTPSErrors: true, locale: "zh-TW", viewport: { width: profile.width, height: profile.height }, isMobile: profile.touch, hasTouch: profile.touch, reducedMotion: "reduce" });
    await c.addInitScript(watch);
    return c;
  };
  for (let i = 0; i < RUNS; i++) {
    const c = await person();
    if (PLAIN) { // signed out without a cache, signed in with one
      const page = `${site.url}/Botdle/`;
      for (const [kind, to] of [["signed out", page], ["invite link", `${page}#invite=${"x".repeat(32)}`]]) {
        const c = await person();
        runs[kind].push((await once(c, profile, null, to)).got);
        await c.close(); hangUp();
      }
      await (await once(c, profile)).page.close(); hangUp();
      runs["signed in"].push((await once(c, profile, null, page)).got);
      hangUp();
    } else for (const kind of ["first", "again"]) {
      const { page, got } = await once(c, profile, SHOTS && !i && join(SHOTS, `${name}-${kind}.png`));
      runs[kind].push(got);
      // Next time they are signed out, and all else the browser kept is there.
      await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (/^sb-/.test(k)) localStorage.removeItem(k); });
      await page.close();
      hangUp();
    }
    await c.close();
  }
  all[name] = runs;
  for (const [kind, got] of Object.entries(runs)) {
    console.log(`\n${name}, ${kind === "first" ? "first visit" : kind}: ${got.length} runs; ${profile.rtt} ms round trip, ${profile.down} Mbit/s, CPU ${profile.cpu}x slower, ${REGION} ms more for Supabase, ${FUNCTION} for its functions`);
    const row = (what, a, b) => console.log(`  ${what}`.padEnd(42) + String(typeof a === "number" ? Math.round(a) : a).padStart(8) + String(typeof b === "number" ? Math.round(b) : b).padStart(9));
    const table = (since, runs) => { // runs: [marks, files] of each
      row(`ms since ${since}`, "median", "slowest");
      for (const [key, what] of MARKS) {
        const v = runs.map(([marks]) => marks[key]).filter((x) => x !== undefined);
        if (v.length) row(what, middle(v), Math.max(...v));
      }
      row("step", "from", "to");
      for (const [what, is] of STEPS) {
        const v = runs.map(([, files]) => files.filter(is)).filter((f) => f.length);
        if (v.length) row(what, middle(v.map((f) => Math.min(...f.map((x) => x.start)))), middle(v.map((f) => Math.max(...f.map((x) => x.end)))));
      }
    };
    table("the page was asked for", got.map((g) => [g, g.files.filter((f) => !(f.start > g.pressed))]));
    if (got[0].after) {
      table("the button was pressed", got.map((g) => [g.after, g.files.filter((f) => f.start > g.pressed).map((f) => ({ ...f, start: f.start - g.pressed, end: f.end - g.pressed }))]));
      const both = got.map((g) => g.button + g.after.type);
      row("both together, until one can type", middle(both), Math.max(...both));
    }
  }
}
if (OUT) writeFileSync(OUT, JSON.stringify(all));
await browser.close();
process.exit(0);
