// The move to another address, walked through in a real browser with two (here three) addresses on this computer and a
// real Supabase stack. flows.sh starts the stack and runs it, after flows.mjs.
//   SUPABASE_URL=… SUPABASE_ANON_KEY=… MAILPIT_URL=… node web/tests/move.mjs [chromium|webkit]
// The old address is served as GitHub Pages does it (site.mjs), the two new ones by Cloudflare's own program
// (wrangler dev), all from what scripts/publish-web.mjs builds. The new app is at the stack's site_url.
// SHOTS=<dir> keeps pictures of the page at the old address.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import * as playwright from "playwright";
import { site, server, home, check, results, until } from "./site.mjs";
import { SUPABASE_URL as HOSTED, SUPABASE_PUBLISHABLE_KEY as HOSTED_KEY } from "../config.js";

const engine = process.argv[2] ?? "chromium", started = Date.now();
const { SUPABASE_URL: stack, SUPABASE_ANON_KEY: KEY, MAILPIT_URL: mailpit, SHOTS } = process.env;
for (const [name, value] of Object.entries({ SUPABASE_URL: stack, MAILPIT_URL: mailpit })) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(value ?? "")) { console.log(`set ${name}, on this computer: this makes users and messages`); process.exit(2); }
}
const NEW = "http://127.0.0.1:25430/", WWW = "http://127.0.0.1:25432/";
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
  writeFileSync(sites, JSON.stringify({ moved, old: { url: home, branch: "gh-pages" }, app: { url: NEW, branch: "a", worker: "botdle-app" }, www: { url: WWW, branch: "w", worker: "botdle-www" } }));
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
const wrangler = (name, kind, url, inspector) => start("npx", ["--yes", "wrangler@4.177.0", "dev", "--ip", "127.0.0.1", "--port", new URL(url).port, "--inspector-port", String(inspector)],
  { cwd: build(name, kind, 81, false), env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" } });
const clouds = [wrangler("app", "app", NEW, 25434), wrangler("www", "www", WWW, 25435)];
site.root = before;
const asked = []; // who asked the old address for what
site.answer = (path, req) => { asked.push(`${req.headers["user-agent"]} ${path}`); return false; };

// ---- where connectors come from: the file on main and the signed release. Neither is on the web page's address. ----
const keyFile = join(tmp, "key");
execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "test", "-f", keyFile]);
const PUBLIC = readFileSync(`${keyFile}.pub`, "utf8").split(" ").slice(0, 2).join(" ").trim();
let release = null, callback = null;
const github = createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url, "http://x");
  if (pathname === "/callback") { callback = searchParams; return void res.writeHead(200, { "Content-Type": "text/plain" }).end("done"); }
  const body = pathname === "/main/botdle.py" ? program(VERSION) : pathname === "/botdle.py.signed" ? release : null;
  res.writeHead(body ? 200 : 404, body ? { "Content-Length": Buffer.byteLength(body) } : {}).end(body ?? undefined);
});
await new Promise((ok) => github.listen(0, "127.0.0.1", ok));
const GITHUB = `http://127.0.0.1:${github.address().port}`;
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
  Object.assign(env, { HOME: dir, BOTDLE_CONNECTOR_URL: `${GITHUB}/main/botdle.py`, BOTDLE_HUB: `${stack}/functions/v1/api`, PYTHON_KEYRING_BACKEND: "keyring.backends.null.Keyring", PYTHONUNBUFFERED: "1",
    LC_ALL: "zh_TW.UTF-8" }); // the checks below read the Chinese texts
  const sh = (line) => new Promise((done) => { const p = start("sh", ["-c", line], { env, cwd: dir }); p.child.on("close", (code) => done({ code, said: p.said })); });
  return { dir, sh, start: () => start("sh", [join(dir, ".botdle", readdirSync(join(dir, ".botdle")).find((f) => /^run-.*\.sh$/.test(f)))], { env, cwd: dir }),
    version: () => /^VERSION = "botdle-py\/(.*)"$/m.exec(readFileSync(join(dir, ".botdle/botdle.py"), "utf8"))?.[1] };
}

// ---- the browser ----
const browser = await playwright[engine].launch();
async function person(name) {
  const context = await browser.newContext({ locale: "zh-TW", reducedMotion: "reduce", viewport: { width: 1280, height: 800 } }), log = [];
  context.setDefaultTimeout(20000);
  await context.route(/^https:\/\//, (route) => route.request().url().startsWith("https://raw.githubusercontent.com/weiting-tw/Botdle/")
    ? route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" }, body: 'VERSION = "botdle-py/0.12.0"\n' }) : (log.push(route.request().url()), route.abort()));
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

const up = await until(async () => { for (const url of [NEW, WWW]) if (!(await fetch(url).catch(() => null))?.ok) return false; return true; }, 90000);
if (!up) { console.log(clouds.map((c) => c.said).join("\n")); throw new Error("wrangler dev did not start"); }

const ann = await person("ann"), bob = await person("bob");
let code, link, invite, pc;

await step("before the move", async () => {
  await ann.page.goto(home);
  await ann.page.goto(await mailLink(ann));
  await enter(ann);
  check("before: signing in at the old address works", await inside(ann) && ann.page.url() === home, ann.page.url());
  const who = await token(ann), ws = (await api(who, "POST", "/functions/v1/api/owner/bootstrap", {})).workspace.id, uid = (await api(who, "GET", "/auth/v1/user")).id;
  // Ann may try 🔒 channels, and makes her keys at the old address.
  execFileSync("docker", ["exec", "supabase_db_botdle-flows", "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-c", `insert into private.e2e_people (user_id) values ('${uid}')`]);
  await ann.page.reload();
  await inside(ann);
  await ann.$("#me").click();
  await ann.$("#me-e2e button").click();
  await ann.$("#e2e-body button.primary").click();
  code = (await ann.$(".e2e-code code").innerText()).replace(/\s/g, "");
  await ann.$(".e2e-code-box").fill(code);
  await ann.$("#e2e-body form button.primary").click();
  await ann.$(".e2e-number").waitFor();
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

  await bob.page.goto(`${home}about/?lang=en`);
  await bob.page.waitForURL((u) => u.href.startsWith(WWW));
  await bob.$(".ab-cta").first().waitFor();
  check("the page about Botdle goes to its new address with ?lang=, and its button to the new app", bob.page.url() === `${WWW}?lang=en` && await bob.$(".ab-cta").first().getAttribute("href") === `${NEW}?lang=en`, bob.page.url());
  check("its pictures are there", await until(() => bob.page.evaluate(() => { const i = document.querySelector("[data-shot=wide]"); return i.complete && i.naturalWidth > 0; })));
  const to = (await fetch(`${NEW}about/?lang=en`, { redirect: "manual" })).headers.get("location");
  check("about/ of the new app goes there too", to === `${WWW.replace("http:", "https:")}?lang=en`, to);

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
  check("moved back: the old address is the app again, and Ann is still signed in", await inside(ann) && ann.page.url() === home, ann.page.url());
  site.root = moved;
  await ann.page.goto(home);
  await ann.$("#go").click();
  await ann.page.waitForURL(NEW);
  link = await mailLink(ann);
  check("a sign-in mail asked for at the new address leads there", link.split(/[?#]/)[0] === NEW, link);
  await ann.page.goto(link);
  await enter(ann);
  await inside(ann);
  await ann.$("#me").click();
  await ann.$("#me-e2e button").click();
  await ann.$(".e2e-code-box").fill(code);
  await ann.$("#e2e-body form button.primary").click();
  check("the recovery code opens the keys at the new address", await ann.$(".e2e-number").waitFor().then(() => true));
  await ann.page.evaluate(() => { for (const d of document.querySelectorAll("dialog[open]")) d.close(); });
  // What was left at the old address: still usable there, until she signs out.
  const old = { page: await ann.context.newPage() };
  old.$ = (...s) => old.page.locator(...s);
  await old.page.goto(home);
  await old.$("#old").click();
  check("the old page is still there for keys that are only in this browser", await inside(old) && old.page.url() === `${home}old.html`, old.page.url());
  await old.$("#me").click();
  await old.$("#me-e2e button").click();
  await old.$(".e2e-number").waitFor();
  await old.page.evaluate(() => document.getElementById("e2e-sheet").close());
  await old.$("#signout").click();
  await old.$("dialog[open] button.primary, dialog[open] button.danger").last().click();
  await old.$("#login").waitFor();
  await old.page.goto(home);
  await old.page.waitForURL((u) => u.href.startsWith(NEW));
  check("once she signed out there, the old address goes straight to the new one", await inside(old), old.page.url());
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

await step("an agent signs in", async () => {
  const mcp = `${stack}/functions/v1/mcp`, outside = (url) => url.replace("http://kong:8000", stack); // the function knows the stack by its name inside Docker
  const call = (method, headers = {}) => fetch(mcp, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} }) });
  const hint = /resource_metadata="([^"]+)"/.exec((await call("tools/list")).headers.get("www-authenticate"))[1];
  const auth = outside((await (await fetch(outside(hint))).json()).authorization_servers[0]);
  const back = `${GITHUB}/callback`;
  const client = await (await fetch(`${auth}/oauth/clients/register`, { method: "POST", headers: { "Content-Type": "application/json", apikey: KEY },
    body: JSON.stringify({ client_name: "Move test", redirect_uris: [back], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }) })).json();
  const verifier = randomBytes(32).toString("base64url");
  const authorize = `${auth}/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: back, scope: "email", state: "s1",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" })}`;
  const first = (await fetch(authorize, { redirect: "manual" })).headers.get("location");
  check("the sign-in server sends an agent's person to the new address", first?.startsWith(`${NEW}oauth/consent/?authorization_id=`), first);
  // One that was sent to the old address, just before.
  await ann.page.goto(first.replace(NEW, home));
  await ann.page.waitForURL((u) => u.href.startsWith(NEW));
  check("the consent page at the old address goes on with the request, keys or not", ann.page.url() === first, ann.page.url());
  await ann.$("#approve").click();
  await until(() => callback, 15000);
  check("saying yes there goes back to the agent with a code", callback?.get("code") && callback.get("state") === "s1", `${callback} ${await ann.$("body").innerText()}`);
  const got = await (await fetch(`${auth}/oauth/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", apikey: KEY },
    body: new URLSearchParams({ grant_type: "authorization_code", code: callback?.get("code"), redirect_uri: back, client_id: client.client_id, code_verifier: verifier }) })).json();
  const r = await call("tools/list", { Authorization: `Bearer ${got.access_token}` }), list = await r.json();
  check("and the agent uses the MCP server with it", r.status === 200 && list.result?.tools.length > 0, JSON.stringify([got.error, list]).slice(0, 400));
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

check("nothing was refused and no page had an error", !ann.log.length && !bob.log.length, [...ann.log, ...bob.log].join("\n"));
await browser.close(); server.close(); github.close();
console.log(`${results.filter(Boolean).length}/${results.length} passed (${engine}, the move, ${Math.round((Date.now() - started) / 1000)} s)`);
process.exit(results.every(Boolean) ? 0 : 1);
