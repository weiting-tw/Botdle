// The move to another address, walked through in a real browser with two (here three) addresses on this computer and a
// real Supabase stack. flows.sh starts the stack and runs it, after flows.mjs.
//   SUPABASE_URL=… SUPABASE_ANON_KEY=… MAILPIT_URL=… node web/tests/move.mjs [chromium|webkit]
// The old address is served as GitHub Pages does it (site.mjs), the two new ones by Cloudflare's own program
// (wrangler dev), all from what scripts/publish-web.mjs builds. The new app is at the stack's site_url.
// SHOTS=<dir> keeps pictures of the page at the old address.
import { execFileSync, spawn } from "node:child_process";
import { createECDH, createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import * as playwright from "playwright";
import { site, server, origin, home, check, results, until } from "./site.mjs";
import { standIn } from "./turnstile.mjs";
import { SUPABASE_URL as HOSTED, SUPABASE_PUBLISHABLE_KEY as HOSTED_KEY } from "../config.js";

const engine = process.argv[2] ?? "chromium", started = Date.now();
const { SUPABASE_URL: stack, SUPABASE_ANON_KEY: KEY, MAILPIT_URL: mailpit, SHOTS } = process.env;
for (const [name, value] of Object.entries({ SUPABASE_URL: stack, MAILPIT_URL: mailpit })) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(value ?? "")) { console.log(`set ${name}, on this computer: this makes users and messages`); process.exit(2); }
}
const NEW = "http://127.0.0.1:25430/", WWW = "http://127.0.0.1:25432/", MCP = "http://127.0.0.1:25436/mcp";
const repo = fileURLToPath(new URL("../..", import.meta.url)), tmp = mkdtempSync(join(tmpdir(), "botdle-move-"));
const run = `${Date.now().toString(36)}${process.pid.toString(36)}`;

const running = new Set(); // each leads a process group of its own
function start(cmd, args, options) {
  const child = spawn(cmd, args, { ...options, detached: true, stdio: ["ignore", "pipe", "pipe"] }), p = { child, said: "" };
  for (const out of [child.stdout, child.stderr]) out.on("data", (d) => { p.said = (p.said + d).slice(-6000); });
  child.on("error", (e) => { p.said += e.message; });
  running.add(p);
  return p;
}
process.on("exit", () => {
  for (const { child } of running) try { process.kill(-child.pid, "SIGKILL"); } catch { /* it ended by itself */ }
  rmSync(tmp, { recursive: true, force: true });
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(130));

// ---- what is published, for the addresses here ----
function build(name, kind, version, moved) {
  const sites = join(tmp, "sites.json"), out = join(tmp, name);
  writeFileSync(sites, JSON.stringify({ moved, old: { url: home, branch: "gh-pages" }, app: { url: NEW, branch: "a", worker: "botdle-app" }, www: { url: WWW, branch: "w", worker: "botdle-www", search: true }, mcp: { url: MCP, shown: kind !== "old" } }));
  execFileSync(process.execPath, [join(repo, "scripts/publish-web.mjs"), "build", out, String(version), kind], { env: { ...process.env, PUBLISH_SITES: sites } });
  for (const f of readdirSync(out, { recursive: true }).filter((f) => /(^|\/)(index|old)\.html$|(^|\/)config\.js$/.test(f) && !f.includes("vendor/"))) {
    const text = readFileSync(join(out, f), "utf8");
    writeFileSync(join(out, f), text.replaceAll(HOSTED, stack).replaceAll(HOSTED.replace("https:", "wss:"), stack.replace("http:", "ws:")).replaceAll(HOSTED_KEY, KEY));
  }
  // Cloudflare takes only https addresses there, which nothing answers at here: that one is only read.
  if (kind === "app") writeFileSync(join(out, "_redirects"), readFileSync(join(out, "_redirects"), "utf8").replaceAll("http:", "https:"));
  return out;
}
const before = build("before", "old", 81, false), moved = build("moved", "old", 82, true), back = build("back", "old", 83, false);
const wrangler = (cwd, url, inspector) => start("npx", ["--yes", "wrangler@4.177.0", "dev", "--ip", "127.0.0.1", "--port", new URL(url).port, "--inspector-port", String(inspector)],
  { cwd, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" } });
const clouds = [wrangler(build("app", "app", 81, false), NEW, 25434), wrangler(build("www", "www", 81, false), WWW, 25435)];
site.root = before;
const asked = []; // who asked the old address for what
site.answer = (path, req) => { asked.push(`${req.headers["user-agent"]} ${path}`); return false; };

// ---- where connectors come from: the file on main and the signed release. Neither is on the web page's address. ----
const keyFile = join(tmp, "key");
execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "test", "-f", keyFile]);
const PUBLIC = readFileSync(`${keyFile}.pub`, "utf8").split(" ").slice(0, 2).join(" ").trim();
let release = null, callback = null, more = null;
const passed = []; // what the Worker of the MCP address sent on: its headers
const github = createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, "http://x");
  if (pathname === "/functions/v1/mcp") {
    passed.push(req.headers);
    if (req.headers["x-test"] === "stream") { // the function has no streams today: one from here, in three parts
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (let i = 1; i <= 3; i++) { res.write(`data: ${i}\n\n`); if (i < 3) await new Promise((ok) => { more = ok; }); }
      return void res.end();
    }
    const parts = [];
    for await (const part of req) parts.push(part);
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !/^(host|connection|content-length|transfer-encoding)$/.test(k)));
    const r = await fetch(`${stack}${pathname}`, { method: req.method, headers, ...(parts.length && { body: Buffer.concat(parts) }) });
    const out = Object.fromEntries([...r.headers].filter(([k]) => !/^(content-encoding|content-length|transfer-encoding|connection)$/.test(k)));
    return void res.writeHead(r.status, out).end(Buffer.from(await r.arrayBuffer()));
  }
  if (pathname === "/callback") { callback = searchParams; return void res.writeHead(200, { "Content-Type": "text/plain" }).end("done"); }
  const body = pathname === "/main/botdle.py" ? program(VERSION) : pathname === "/botdle.py.signed" ? release : null;
  res.writeHead(body ? 200 : 404, body ? { "Content-Length": Buffer.byteLength(body) } : {}).end(body ?? undefined);
});
await new Promise((ok) => github.listen(0, "127.0.0.1", ok));
const GITHUB = `http://127.0.0.1:${github.address().port}`;
// proxy/, as it is but for the addresses. What it sends on goes through the server above, to be looked at.
const front = join(tmp, "mcp");
mkdirSync(front);
for (const f of ["wrangler.jsonc", "mcp-worker.js"]) writeFileSync(join(front, f), readFileSync(join(repo, "proxy", f), "utf8").replace("const UPSTREAM = `${SUPABASE}/", `const UPSTREAM = \`${GITHUB}/`).replaceAll(HOSTED, stack)
  .replace(/^ +"routes": .*\n/m, "")); // with it, wrangler dev tells the Worker that it is at that host
clouds.push(wrangler(front, MCP, 25437));
const SOURCE = readFileSync(join(repo, "connector/botdle.py"), "utf8"), VERSION = /^VERSION = "botdle-py\/(.*)"$/m.exec(SOURCE)[1];
// The connector as it is in this repository, with the release server and its key of this test, and shorter waits.
function program(version) {
  let text = SOURCE;
  const put = (find, by) => {
    if (text.match(new RegExp(find, `${find.flags}g`))?.length !== 1) throw new Error(`botdle.py: ${find} is not there once`);
    text = text.replace(find, () => by);
  };
  put(/^VERSION = "botdle-py\/.*"$/m, `VERSION = "botdle-py/${version}"`);
  put(/^RELEASE_URL = .*$/m, `RELEASE_URL = "${GITHUB}/botdle.py.signed"`);
  put(/^RELEASE_KEYS = \([^]*?^\)$/m, `RELEASE_KEYS = (${JSON.stringify(PUBLIC)},)`);
  put(/startswith\("https:\/\/"\)/, 'startswith("http://")');
  put(/^FIRST_CHECK = .*$/m, "FIRST_CHECK = (1, 2)");
  put(/^CHECK_EVERY = .*$/m, "CHECK_EVERY = (2, 3)");
  return text;
}
function publishRelease(version) {
  const body = program(version);
  release = execFileSync("ssh-keygen", ["-Y", "sign", "-n", "botdle-connector", "-f", keyFile], { input: body, stdio: ["pipe", "pipe", "ignore"] }).toString() + body;
}

// A computer of its own for each bot: the line from the web page is run there, as it is but for the pace.
function computer(name) {
  const dir = join(tmp, name);
  mkdirSync(dir);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("BOTDLE_") && !/_proxy$/i.test(k)));
  Object.assign(env, { HOME: dir, LC_ALL: "zh_TW.UTF-8", BOTDLE_CONNECTOR_URL: `${GITHUB}/main/botdle.py`, BOTDLE_HUB: `${stack}/functions/v1/api`, PYTHON_KEYRING_BACKEND: "keyring.backends.null.Keyring", PYTHONUNBUFFERED: "1" });
  const sh = (line) => new Promise((done) => { const p = start("sh", ["-c", line], { env, cwd: dir }); p.child.on("close", (code) => done({ code, said: p.said })); });
  return { dir, sh, start: () => start("sh", [join(dir, ".botdle", readdirSync(join(dir, ".botdle")).find((f) => /^run-.*\.sh$/.test(f)))], { env, cwd: dir }),
    version: () => /^VERSION = "botdle-py\/(.*)"$/m.exec(readFileSync(join(dir, ".botdle/botdle.py"), "utf8"))?.[1] };
}

// ---- the browser ----
// Nothing answers at that proxy: a request that gets past context.route, as one just before the page is loaded again can, ends there.
const browser = await playwright[engine].launch({ proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1,localhost" } });
async function person(name) {
  const context = await browser.newContext({ locale: "zh-TW", reducedMotion: "reduce", viewport: { width: 1280, height: 800 } }), log = [];
  context.setDefaultTimeout(20000);
  await context.route(/^https:\/\//, (route) => route.request().url().startsWith("https://raw.githubusercontent.com/weiting-tw/Botdle/")
    ? route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" }, body: 'VERSION = "botdle-py/0.12.0"\n' }) : (log.push(route.request().url()), route.abort()));
  await standIn(context, [origin, new URL(NEW).origin]); // the two addresses with a sign-in page
  await context.addInitScript(() => addEventListener("securitypolicyviolation", (e) => console.error(`refused: ${e.effectiveDirective} ${e.blockedURI}`), true));
  context.on("console", (m) => { if (/^refused: /.test(m.text())) log.push(m.text()); });
  context.on("weberror", (e) => log.push(String(e.error()?.stack ?? e.error())));
  const page = await context.newPage();
  return { page, log, context, email: `move-${name}-${run}@example.test`, $: (...s) => page.locator(...s) };
}
const seenMail = new Set();
// Asks for the sign-in mail on the page that is open, and gives the link in it.
async function mailLink({ page, $, email }) {
  await $("#email").fill(email);
  await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === "/auth/v1/otp" && r.request().method() === "POST"), $("#login-send").click()]);
  const mail = await until(async () => (await (await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)).json()).messages?.find((m) => !seenMail.has(m.ID)), 20000);
  if (!mail) throw new Error(`no mail for ${email}: ${await $("#login-msg").innerText()}`);
  seenMail.add(mail.ID);
  const { HTML, Text } = await (await fetch(`${mailpit}/api/v1/message/${mail.ID}`)).json();
  const link = /href="([^"]+#token_hash=[^"]+)"/.exec(HTML)?.[1].replaceAll("&amp;", "&");
  if (!link) throw new Error(`no sign-in link in the mail: ${Text}`);
  return link;
}
// The link only opens the page: signing in is the button there.
const enter = ({ $ }) => $("#login-link-go").click();
const inChannel = (url, page = home) => url.startsWith(`${page}#c=`) && /^[0-9a-f-]{36}$/.test(url.slice(page.length + 3)); // signed in, the address is that of the open channel
const inside = async ({ $ }) => { await $("#app").waitFor(); return until(async () => (await $("#channel-title").innerText()).startsWith("#"), 15000); };
const token = ({ page }) => page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => /^sb-.+-auth-token$/.test(k)))).access_token);
async function api(who, method, path, body) {
  const r = await fetch(stack + path, { method, headers: { apikey: KEY, Authorization: `Bearer ${who}`, "Content-Type": "application/json", Prefer: "return=representation" }, body: body && JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
// Adds a bot on the page and runs the line it shows on that computer.
async function addBot({ page, $ }, handle, host, where) {
  await page.evaluate(() => document.getElementById("add-open").click());
  if (await $("#connect-other").isVisible()) await $("#connect-other").click();
  await $("#pick-code").click();
  await $("#connect-name").fill(handle);
  await $("#connect-handle").fill(handle);
  await $("#connect-submit").click();
  await $("#connect-result").waitFor();
  await page.evaluate(() => { const s = document.getElementById("connect-run"); s.value = "--echo"; s.dispatchEvent(new Event("change")); });
  const line = await $("#connect-cmd").textContent();
  check(`the line for a new bot at the ${where} address names ${host}install.sh`, line.startsWith(`curl -fsSL ${host}install.sh | sh -s -- bdd_`), line);
  const pc = computer(handle), r = await pc.sh(`${line} --interval 2`);
  check(`and installs the connector and connects the bot (${where})`, r.code === 0 && pc.version() === VERSION, r.said);
  pc.bot = pc.start();
  await page.evaluate(() => document.getElementById("add-sheet").close());
  return pc;
}
const sql = (text) => execFileSync("docker", ["exec", "supabase_db_botdle-flows", "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-c", text]);
const PUSH_KEY = createECDH("prime256v1").generateKeys("base64url");
// Loads the page anew and says whether its settings have notifications, once the page knows what the server offers.
async function pushOffered(who) {
  const url = who.page.url();
  await who.page.goto("about:blank"); // what the page there still asked for is no answer to this
  const [answer] = await Promise.all([who.page.waitForResponse((r) => new URL(r.url()).pathname === "/rest/v1/rpc/push_state" && r.request().method() === "POST"), who.page.goto(url)]);
  const state = await answer.json();
  if (state.offered !== true || state.site !== new URL(NEW).origin) throw new Error(`the server doesn't offer notifications: ${JSON.stringify(state)}`);
  await inside(who);
  return until(() => who.page.evaluate(() => !document.getElementById("push-open").hidden), 1500);
}
const workers = ({ page }) => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((r) => r.scope));
const settings = async ({ $ }) => { await $("#set-open").click(); if (await $("#set-main").isHidden()) await $("#me-open").click(); };
let asks = 0;
// Asks a bot on the page, and waits for its answer there.
async function answers({ $ }, handle, pc) {
  const words = `question${++asks}${run}`;
  await $("#body").fill(`@${handle} ${words}`);
  await $("#send-btn").click();
  await $("#messages .msg.agent, #messages .msg:not(.human)").filter({ hasText: words }).first().waitFor({ timeout: 40000 }).catch(() => {});
  return await $("#messages .msg:not(.human)").filter({ hasText: words }).count() > 0 || `${await $("#messages").innerText()}\n${pc.bot.said}`;
}
// Each step goes on from the one before, so nothing is walked after one that broke off.
let broke = false;
const step = async (name, f) => { if (!broke) try { await f(); } catch (e) { broke = true; check(`${name}: walked to the end`, false, `${e.stack}\n${[...ann.log, ...bob.log].join("\n")}`); } };
// WebKit refuses the style that Playwright puts in the page to take a picture, under the page's CSP. That one
// refusal is waited for and taken out of the log; any other stays in it.
const shot = async ({ page, context, log }, name) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const own = "refused: style-src-elem inline", from = log?.length;
  const said = log && engine === "webkit" && context.waitForEvent("console", (m) => m.text() === own);
  await Promise.all([said, page.screenshot({ path: join(SHOTS, `${engine}-move-${name}.png`) })]);
  if (said) log.splice(log.indexOf(own, from), 1);
};

const up = await until(async () => { for (const url of [NEW, WWW, new URL("/.well-known/oauth-protected-resource", MCP)]) if (!(await fetch(url).catch(() => null))?.ok) return false; return true; }, 90000);
if (!up) { console.log(clouds.map((c) => c.said).join("\n")); throw new Error("wrangler dev did not start"); }

const ann = await person("ann"), bob = await person("bob");
let code, link, invite, pc;

await step("before the move", async () => {
  await ann.page.goto(home);
  await ann.page.goto(await mailLink(ann));
  await enter(ann);
  check("before: signing in at the old address works", await inside(ann) && inChannel(ann.page.url()), ann.page.url());
  const who = await token(ann), ws = (await api(who, "POST", "/functions/v1/api/owner/bootstrap", {})).workspace.id, uid = (await api(who, "GET", "/auth/v1/user")).id;
  // Ann may try 🔒 channels, and makes her keys at the old address.
  sql(`insert into private.e2e_people (user_id) values ('${uid}')`);
  // And she may have notifications, which are for the new address, as the hosted project has it.
  sql(`update private.push_setup set enabled = true, public_key = '${PUSH_KEY}', site = '${new URL(NEW).origin}'; insert into private.push_people (user_id) values ('${uid}')`);
  check("before: notifications are not offered at the old address", !await pushOffered(ann));
  await settings(ann);
  await ann.$("#me-e2e button").click();
  await ann.$("#e2e-body button.primary").click();
  code = (await ann.$(".e2e-code code").innerText()).replace(/\s/g, "");
  await ann.$(".e2e-code-box").fill(code);
  await ann.$("#e2e-body form button.primary").click();
  await ann.$("#e2e-sheet").waitFor({ state: "hidden" });
  await ann.page.evaluate(() => { for (const d of document.querySelectorAll("dialog[open]")) d.close(); });
  pc = await addBot(ann, "early", home, "old");
  check("before: the bot answers", await answers(ann, "early", pc) === true);
  const channels = await api(who, "GET", `/rest/v1/channels?workspace_id=eq.${ws}&name=eq.general&select=id`);
  invite = (await api(who, "POST", "/functions/v1/api/owner/workspace-invites/create", { workspace_id: ws, role: "member", channel_ids: [channels[0].id], max_uses: 5, valid_days: 7 })).token;
  await bob.page.goto(home);
  link = await mailLink(bob); // not opened yet
});

// ---- the move: from here on the old address has the pages that send people on ----
const text = (dir, f) => readFileSync(join(dir, f), "latin1");
site.root = moved;
asked.length = 0;

await step("the old address after the move", async () => {
  check("install.sh and llms.txt at the old address are what they were", ["install.sh", "llms.txt"].every((f) => text(moved, f) === text(before, f)));
  // Bob has an invite to the old address, and a sign-in mail that leads there.
  await bob.page.goto("about:blank"); // as in a tab of its own: from the page itself only what is after # would change
  await bob.page.goto(`${home}#invite=${invite}`);
  await bob.page.waitForURL((u) => u.href.startsWith(NEW));
  await bob.$("#login-invited").waitFor();
  check("an invite link to the old address opens the new one, which knows the invite", bob.page.url() === NEW, bob.page.url());
  await bob.page.goto(link);
  await bob.page.waitForURL((u) => u.href.startsWith(NEW));
  await enter(bob);
  await bob.$("#join form button.primary").click();
  check("a sign-in mail from before the move signs in at the new address, and the invite is taken there", await inside(bob) && new URL(bob.page.url()).origin === new URL(NEW).origin && !/access_token|token_hash/.test(bob.page.url()), bob.page.url());
  const channel = await until(() => /#c=(.+)$/.exec(bob.page.url())?.[1]);
  await bob.page.goto("about:blank");
  await bob.page.goto(`${home}#c=${channel}`);
  await bob.page.waitForURL((u) => u.href.startsWith(NEW));
  check("a link to a channel at the old address opens that channel at the new one", await inside(bob) && await until(() => bob.page.url() === `${NEW}#c=${channel}`), bob.page.url());

  await bob.page.goto(`${home}about/?lang=en`);
  await bob.page.waitForURL((u) => u.href.startsWith(WWW));
  await bob.$(".ab-cta").first().waitFor();
  check("the page about Botdle goes to its new address with ?lang=, and its button to the new app", bob.page.url() === `${WWW}?lang=en` && await bob.$(".ab-cta").first().getAttribute("href") === `${NEW}?lang=en`, bob.page.url());
  await bob.$('.ab-foot a[href="#connect"]').click(); await bob.$("[data-shot=add]").scrollIntoViewIfNeeded(); // it is loaded when it comes near
  check("its pictures are there", await until(() => bob.page.evaluate(() => { const i = document.querySelector("[data-shot=add]"); return i.complete && i.naturalWidth > 0; })));
  const to = (await fetch(`${NEW}about/?lang=en`, { redirect: "manual" })).headers.get("location");
  check("about/ of the new app goes there too", to === `${WWW.replace("http:", "https:")}?lang=en`, to);
  // What search engines are told, by Cloudflare's own server: only the app and the human check are left out, and each page has its words in it.
  const told = async (url) => { const r = await fetch(url); return [r.status, r.headers.get("x-robots-tag"), await r.text()]; };
  const [main, chinese, robots, map, ...out] = await Promise.all([WWW, `${WWW}zh-Hant/`, `${WWW}robots.txt`, `${WWW}sitemap.xml`, NEW, `${NEW}oauth/consent/`, `${WWW}human-check/`].map(told));
  check("search engines read both pages about Botdle with their words, and where all pages are", [main, chinese, robots, map].every(([status, tag]) => status === 200 && tag === null) && main[2].includes('<html lang="en"') && main[2].includes(">Sign in</a>") && chinese[2].includes('<html lang="zh-Hant"') && chinese[2].includes(">登入</a>") && robots[2].includes(`Sitemap: ${WWW}sitemap.xml`) && map[2].includes(`<loc>${WWW}zh-Hant/</loc>`), [main, chinese, robots, map].map((x) => x.slice(0, 2)));
  check("and leave out the app and the human check", out.every(([status, tag]) => status === 200 && tag === "noindex") && (await fetch(`${NEW}robots.txt`)).status === 404, out.map((x) => x.slice(0, 2)));
  const page = await fetch(`${WWW}human-check/`), html = await page.text(), code = await (await fetch(new URL(/src="([^"]+\/check\.js)"/.exec(html)?.[1] ?? "", `${WWW}human-check/`))).text(), signIns = [new URL(NEW).origin, origin];
  check("the check for robots is there, for the two addresses with a sign-in page alone", page.status === 200 && page.headers.get("content-security-policy") === `frame-ancestors ${signIns.join(" ")}` && code.includes(`const PARENTS = ${JSON.stringify(signIns)};`), [page.status, page.headers.get("content-security-policy"), /const PARENTS.*/.exec(code)?.[0]]);
  const beside = [(await fetch(`${NEW}human-check/`)).status, (await fetch(`${home}human-check/`)).status];
  check("and not beside the keys, at the app or the old address", beside.join() === "404,404", beside);

  // Installed from the old address: the app can't take the new one, so it says what to do.
  const context = await browser.newContext({ locale: "en-US", viewport: { width: 390, height: 844 } });
  await context.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  const app = await context.newPage();
  await app.goto(`${home}#invite=x`);
  await app.locator("#why").waitFor();
  check("the app installed from the old address says to add the new one", app.url() === `${home}#invite=x` && /add it to your Home Screen again/.test(await app.locator("#why").innerText())
    && await app.locator("#go").getAttribute("href") === `${NEW}#invite=x` && await app.locator("#go").getAttribute("target") === "_blank" && !await app.locator("#old").isVisible(), await app.locator("main").innerText());
  await shot({ page: app }, "app");
  await context.close();
});

await step("a browser with keys", async () => {
  await ann.page.goto(home);
  await ann.$("#old").waitFor();
  check("a browser with keys for 🔒 channels stays at the old address, and says why", ann.page.url() === home && (await ann.$("#why").innerText()).includes("救援碼"), ann.page.url());
  await shot(ann, "keys");
  // Back again: the old site as it was, with the same people signed in.
  site.root = back;
  await ann.page.goto(home);
  check("moved back: the old address is the app again, and Ann is still signed in", await inside(ann) && inChannel(ann.page.url()), ann.page.url());
  site.root = moved;
  await ann.page.goto(home);
  await ann.$("#go").click();
  await ann.page.waitForURL(NEW);
  link = await mailLink(ann);
  check("a sign-in mail asked for at the new address leads there", link.split(/[?#]/)[0] === NEW, link);
  await ann.page.goto(link);
  await enter(ann);
  await inside(ann);
  await settings(ann);
  await ann.$("#me-e2e button").click();
  await ann.$(".e2e-code-box").fill(code);
  await ann.$("#e2e-body form button.primary").click();
  check("the recovery code opens the keys at the new address", await ann.$("#e2e-sheet").waitFor({ state: "hidden" }).then(() => true, () => false) && (await ann.$("#me-e2e").innerText()).includes("可以讀"));
  await ann.page.evaluate(() => { for (const d of document.querySelectorAll("dialog[open]")) d.close(); });
  check("notifications are offered at the new address", await pushOffered(ann));
  check("and what shows them runs there", (await ann.page.evaluate(async () => { await navigator.serviceWorker.register("sw.js"); return (await navigator.serviceWorker.ready).scope; })) === NEW, await workers(ann));
  // What was left at the old address: still usable there, until she signs out.
  const old = { page: await ann.context.newPage() };
  old.$ = (...s) => old.page.locator(...s);
  await old.page.goto(home);
  await old.$("#old").click();
  check("the old page is still there for keys that are only in this browser", await inside(old) && inChannel(old.page.url(), `${home}old.html`), old.page.url());
  check("no notifications there either: not offered, nothing registered, and no file for it", !await pushOffered(old) && !(await workers(old)).length && (await fetch(`${home}sw.js`)).status === 404, await workers(old));
  await settings(old);
  await old.$("#me-e2e button").click();
  await old.$("#e2e-body .e2e-fold").first().waitFor();
  await old.page.evaluate(() => document.getElementById("e2e-sheet").close());
  await old.$("#devices .to-account").click(); await old.$("#signout").click();
  await old.page.evaluate(() => { window.beforeSignOut = true; });
  await old.$("dialog[open] button.primary, dialog[open] button.danger").last().click();
  // The way in shows at once, and then the page loads itself again: only after that can it be sent elsewhere.
  await old.page.waitForFunction(() => !window.beforeSignOut && document.getElementById("login")?.hidden === false);
  await old.page.goto(home);
  await old.page.waitForURL((u) => u.href.startsWith(NEW));
  check("once she signed out there, the old address goes straight to the new one", await inside(old), old.page.url());

  // Someone who needs the old page again signs in on it: the mail leads back there, not to the new address.
  await old.page.goto(`${home}old.html`);
  await old.page.goto(await mailLink({ ...old, email: ann.email }));
  await enter(old);
  check("signing in on the old page ends there", await inside(old) && inChannel(old.page.url(), `${home}old.html`), old.page.url());
  await settings(old);
  await old.$("#me-e2e button").click();
  await old.$(".e2e-code-box").fill(code);
  await old.$("#e2e-body form button.primary").click();
  await old.$("#e2e-sheet").waitFor({ state: "hidden" });
  // In the list of devices the old address is one more. Ended from the new one, its keys stay until she takes them away.
  await ann.page.reload();
  await inside(ann);
  await settings(ann);
  const rows = ann.$("#devices li:not([aria-current])");
  await rows.first().waitFor();
  check("the sign-in at the old address is in the list of devices at the new one", await rows.count() === 1, await ann.$("#devices").innerText());
  await ann.$("#devices-others").click();
  await ann.$("#ask-yes").click();
  check("and can be ended from there", await until(async () => await rows.count() === 0));
  await ann.page.evaluate(() => { for (const d of document.querySelectorAll("dialog[open]")) d.close(); });
  await old.page.goto(home);
  await old.$("#old").waitFor();
  await old.$("#old").click();
  await old.$("#left-keys button").click();
  await old.$("#ask-yes").click();
  await old.$("#left-keys").waitFor({ state: "detached" });
  await old.page.goto(home);
  await old.page.waitForURL((u) => u.href.startsWith(NEW));
  check("signed out like that, the old page offers to delete the keys, and then the old address goes straight on", await inside(old), old.page.url());
  await old.page.close();
});

await step("the connector", async () => {
  check("a bot that was installed before the move answers at the new address", await answers(ann, "early", pc) === true);
  publishRelease("9.0.0");
  check("and updates itself", await until(() => pc.version() === "9.0.0", 60000), pc.bot.said);
  check("and answers as the new version", await answers(ann, "early", pc) === true);
  check("in the same process", pc.bot.child.exitCode === null);
  check("without asking the old address for anything", !asked.some((a) => /python|botdle-py/i.test(a)), asked.filter((a) => !/Mozilla/.test(a)));
  release = null;
  const again = await pc.sh(`curl -fsSL ${home}install.sh | sh`);
  check("the update line with the old address still works", again.code === 0 && /已更新，綁定不變：9\.0\.0/.test(again.said) && pc.version() === VERSION, again.said);
  const later = await addBot(ann, "later", WWW, "new");
  check("a bot added at the new address answers", await answers(ann, "later", later) === true);
});

const outside = (url) => url.replace("http://kong:8000", stack); // the function knows the stack by its name inside Docker
const OLD_MCP = `${stack}/functions/v1/mcp`;
const call = (mcp, token, method, params = {}, headers = {}) => fetch(mcp, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token && { Authorization: `Bearer ${token}` }), ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const hintOf = (r) => r.status === 401 && /resource_metadata="([^"]+)"/.exec(r.headers.get("www-authenticate") ?? "")?.[1];
// As an MCP client does it: it knows only the address of the server. `consent` looks at the page in between.
async function agent(mcp, name, consent = (first) => ann.page.goto(first)) {
  const about = await (await fetch(outside(hintOf(await call(mcp, null, "initialize"))))).json(), auth = outside(about.authorization_servers[0]);
  const back = `${GITHUB}/callback`, resource = about.resource;
  const client = await (await fetch(`${auth}/oauth/clients/register`, { method: "POST", headers: { "Content-Type": "application/json", apikey: KEY },
    body: JSON.stringify({ client_name: name, redirect_uris: [back], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }) })).json();
  const verifier = randomBytes(32).toString("base64url");
  const authorize = `${auth}/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: back, scope: "email", state: name, resource,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" })}`;
  callback = null;
  await consent((await fetch(authorize, { redirect: "manual" })).headers.get("location"));
  await ann.$("#approve").click();
  await until(() => callback, 15000);
  check(`${name}: saying yes there goes back to the agent with a code`, callback?.get("code") && callback.get("state") === name, `${callback} ${await ann.$("body").innerText()}`);
  const ask = async (body) => (await fetch(`${auth}/oauth/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", apikey: KEY }, body: new URLSearchParams({ client_id: client.client_id, resource, ...body }) })).json();
  const got = await ask({ grant_type: "authorization_code", code: callback?.get("code"), redirect_uri: back, code_verifier: verifier });
  return { token: got.access_token, resource, renew: async () => (await ask({ grant_type: "refresh_token", refresh_token: got.refresh_token })).access_token };
}
// Which bot a token is, asked with a tool. An error is what it says.
const bot = async (mcp, token) => { const r = await call(mcp, token, "tools/call", { name: "list_channels", arguments: {} }), text = await r.text(); try { return JSON.parse(text).result.structuredContent.you.handle; } catch { return `${r.status} ${text.slice(0, 300)}`; } };

let first, second;
await step("an agent signs in", async () => {
  first = await agent(OLD_MCP, "early-agent", async (to) => {
    check("the sign-in server sends an agent's person to the new address", to?.startsWith(`${NEW}oauth/consent/?authorization_id=`), to);
    // One that was sent to the old address, just before.
    await ann.page.goto(to.replace(NEW, home));
    await ann.page.waitForURL((u) => u.href.startsWith(NEW));
    check("the consent page at the old address goes on with the request, keys or not", ann.page.url() === to, ann.page.url());
  });
  const list = await (await call(OLD_MCP, first.token, "tools/list")).json();
  check("and the agent uses the MCP server with it", list.result?.tools.length > 0, JSON.stringify(list).slice(0, 400));
});

await step("the MCP server's own address", async () => {
  const origin = new URL(MCP).origin, metadata = `${origin}/.well-known/oauth-protected-resource/mcp`;
  check("the page to add a bot shows it", await (async () => { await ann.page.goto(NEW); await inside(ann); return ann.$("#mcp-url").textContent(); })() === MCP);
  check("without a token it says where to sign in, at its own address", hintOf(await call(MCP, null, "initialize")) === metadata && hintOf(await fetch(MCP)) === metadata);
  second = await agent(MCP, "new-agent");
  check("the sign-in is for that address", second.resource === MCP, second.resource);
  const [one, two] = [await bot(OLD_MCP, first.token), await bot(MCP, second.token)];
  check("signed in there, an agent calls a tool", /^[\w-]+$/.test(two) && two !== one, `${one} ${two}`);
  check("and after it renewed its token", await bot(MCP, await second.renew()) === two);
  check("a token from the old address goes on there, and is the same bot at both", /^[\w-]+$/.test(one) && await bot(MCP, first.token) === one && await bot(OLD_MCP, second.token) === two, `${one} ${two}`);

  // Ann writes to the new agent; it reads that and answers, all at the new address, and she sees the answer.
  const tool = async (name, args = {}) => { const got = await (await call(MCP, second.token, "tools/call", { name, arguments: args })).json(); return got.result?.structuredContent ?? got; };
  await ann.page.goto(NEW);
  const key = await token(ann), [general] = await api(key, "GET", "/rest/v1/channels?name=eq.general&select=id,workspace_id,created_by");
  await api(key, "POST", "/rest/v1/messages", { workspace_id: general.workspace_id, channel_id: general.id, sender_kind: "human", sender_user_id: general.created_by, body: `@${two} what is six times seven?` });
  const { messages: [asked] = [] } = await tool("get_new_messages");
  check("it gets a message that a person wrote to it", asked?.text.endsWith("what is six times seven?") && asked.channel === "general", JSON.stringify(asked));
  const said = await tool("reply", { event_id: asked?.event_id, text: "six times seven is 42" }), again = await tool("reply", { event_id: asked?.event_id, text: "six times seven is 42" });
  check("and its reply is posted, once", said.posted && !said.duplicate && again.duplicate, JSON.stringify([said, again]));
  const answer = await ann.page.getByText("six times seven is 42").first().waitFor({ timeout: 15000 }).then(() => true, () => false);
  check("and appears on her page", answer, (await ann.$("body").innerText()).slice(0, 300));
  const wrote = await tool("post_message", { channel: "general", text: "a new message of its own" }), list = await tool("read_channel", { channel: "general" });
  check("it writes one of its own, and reads the channel", wrote.posted && ["six times seven is 42", "a new message of its own"].every((t) => JSON.stringify(list.messages).includes(t)), JSON.stringify(wrote));

  const big = "x".repeat(8 << 20), r = await call(MCP, first.token, "tools/call", { name: "attach_file", arguments: { channel: "general", name: "big.txt", mime: "text/plain", data_base64: Buffer.from(big).toString("base64") } });
  const put = await r.json();
  check("a file of 8 MB goes through", put.result?.structuredContent?.attachment?.size === big.length, JSON.stringify(put).slice(0, 300));

  // Parts of an answer arrive as they are sent: the next one is only sent once this one was here.
  const reader = (await call(MCP, first.token, "tools/list", {}, { "x-test": "stream" })).body.getReader(), parts = [];
  for (let part; !(part = await reader.read()).done;) { parts.push(Buffer.from(part.value).toString().trim()); await until(() => more, 5000); more?.(); more = null; if (parts.length > 3) break; }
  check("a stream comes through part by part", parts.join() === "data: 1,data: 2,data: 3", parts.join());
  const lie = "203.0.113.9";
  passed.length = 0;
  await call(MCP, first.token, "tools/list", {}, { "X-Forwarded-For": lie, "X-Real-IP": lie, "CF-Connecting-IP": lie, "True-Client-IP": lie, Forwarded: `for=${lie}` });
  check("an address that a caller makes up is not passed on", passed.length === 1 && !JSON.stringify(passed).includes(lie), JSON.stringify(passed));

  // Ann takes the new agent back.
  await ann.page.goto(NEW);
  const who = await token(ann), mine = (await api(who, "GET", "/rest/v1/agents?select=id,handle")).find((a) => a.handle === two);
  const [conn] = await api(who, "GET", `/rest/v1/connectors?agent_id=eq.${mine.id}&select=id`);
  await api(who, "POST", `/functions/v1/api/owner/connectors/${conn.id}/revoke`, { reason: "test" });
  const no = await call(MCP, second.token, "tools/list"), there = await call(OLD_MCP, second.token, "tools/list");
  check("revoked: 401 at both, each with the way to sign in at that address", hintOf(no) === metadata && outside(hintOf(there) || "") === `${OLD_MCP}/.well-known/oauth-protected-resource`, `${no.status} ${hintOf(no)} ${there.status} ${hintOf(there)}`);
  check("and the other agent goes on", await bot(OLD_MCP, first.token) === one);
});

await step("what the new host serves", async () => {
  await ann.page.goto(NEW);
  await inside(ann);
  // The PDF preview is a frame without an origin: it needs the header that lets any origin read the files.
  const seen = await ann.page.evaluate(() => new Promise((done) => {
    const frame = Object.assign(document.createElement("iframe"), { src: "v81/pdf-view.html?v=4" });
    frame.setAttribute("sandbox", "allow-scripts");
    setTimeout(() => done("nothing in 15 s"), 15000);
    addEventListener("message", (e) => {
      if (e.source !== frame.contentWindow) return;
      if (e.data.type !== "ready") return done(`${e.data.type} ${e.data.code ?? ""}`.trim());
      const pdf = "%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF";
      const { buffer } = new TextEncoder().encode(pdf);
      frame.contentWindow.postMessage({ bytes: buffer, lang: "en", text: {} }, "*", [buffer]);
    });
    document.body.append(frame);
  }));
  check("the PDF preview works at the new address", seen === "shown", seen);
  // As publish-web.mjs asks for them, which waits until all are there.
  for (const [name, url] of [["app", NEW], ["www", WWW]]) {
    const all = readdirSync(join(tmp, name), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => relative(join(tmp, name), join(f.parentPath, f.name)))
      .filter((f) => !/^(_headers|_redirects|wrangler\.jsonc|\.assetsignore|\.nojekyll|\.wrangler\/.*)$/.test(f)), unlike = [], queue = [...all];
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let f; (f = queue.pop());) {
        const got = await fetch(`${url}${f}?chk=1`).then(async (r) => r.ok && Buffer.from(await r.arrayBuffer()), () => null);
        if (!got || !got.equals(readFileSync(join(tmp, name, f)))) unlike.push(f);
      }
    }));
    check(`${name}: every file that was published is there, as it is`, all.length > 200 && !unlike.length, `${all.length} files, not: ${unlike.join(" ")}`);
  }
  const { headers } = await fetch(NEW);
  check("no other site may show the page in a frame", headers.get("content-security-policy") === "frame-ancestors 'self'", headers.get("content-security-policy"));
  const manifest = await (await fetch(`${NEW}icons/site.webmanifest`)).json();
  check("the installed app starts and stays at the new address", manifest.id === "/" && manifest.start_url === "../" && manifest.scope === "../", manifest);
});

sql("update private.push_setup set enabled = false, public_key = null, site = default"); // as the next run of the flows expects it
check("nothing was refused and no page had an error", !ann.log.length && !bob.log.length, [...ann.log, ...bob.log].join("\n"));
await browser.close(); server.close(); github.close();
console.log(`${results.filter(Boolean).length}/${results.length} passed (${engine}, the move, ${Math.round((Date.now() - started) / 1000)} s)`);
process.exit(results.every(Boolean) ? 0 : 1);
