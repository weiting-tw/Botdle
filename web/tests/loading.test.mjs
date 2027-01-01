// What is there before app.js is: what early.js and boot.js do, and that no file is found out about late.
// What it looks like in a browser is in browser.mjs ("loading"), and how long it takes is measured by sign-in-speed.mjs.
//   cd web/tests && npm install jsdom@25 && node loading.test.mjs
import { JSDOM } from "jsdom";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.existsSync(path.join(web, f)) ? fs.readFileSync(path.join(web, f), "utf8") : "";
const results = [];
const check = (name, ok, detail) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${typeof detail === "string" ? detail : JSON.stringify(detail) ?? ""}`}`); };

// --- every file is asked for as soon as index.html is there, not one after the other
const html = read("index.html"), head = html.slice(0, html.indexOf("</head>"));
const refs = (rel) => [...head.matchAll(new RegExp(`<link rel="${rel}"[^>]* href="([^"]+)"`, "g"))].map((m) => m[1]);
const needed = new Set();
function follow(file) {
  if (needed.has(file)) return;
  needed.add(file);
  if (file.startsWith("vendor/")) return; // in one piece
  for (const m of read(file).matchAll(/^import\s[^;]*?["'](\.\.?\/[^"']+)["'];/gm)) follow(path.posix.join(path.posix.dirname(file), m[1]));
}
follow("app.js");
for (const [, src] of html.matchAll(/<script type="module" src="([^"]+)"/g)) needed.add(src);
const early = refs("modulepreload");
check("the page has nine modules or more to find", needed.size >= 9, [...needed]);
check("index.html names every module that app.js needs, in its head", [...needed].every((f) => early.includes(f)), [...needed].filter((f) => !early.includes(f)));
check("and none that it does not need, none twice", early.length === needed.size && early.every((f) => needed.has(f)), early.filter((f) => !needed.has(f)));
// supabase-js is no module: supabase.js finds only the global that the file has set before.
for (const [page, module] of [["index.html", "app.js"], ["oauth/consent/index.html", "consent.js"]]) {
  const text = read(page).replace(/<!--[\s\S]*?-->/g, ""), tag = /<script defer src="([^"]*vendor\/supabase-js-[^"]+)"><\/script>/.exec(text);
  check(`${page}: supabase-js is a plain script before ${module}`, tag && read(path.posix.join(path.posix.dirname(page), tag[1])) && tag.index < text.indexOf(`<script type="module" src="${module}"`), tag?.[1]);
  if (page === "index.html") check("and it is asked for as early as the modules", refs("preload").includes(tag?.[1]), refs("preload"));
}
const first = head.search(/<script\b/);
check("style.css and the small scripts don't wait for one another", ["theme.js", "early.js", "style.css", "boot.js"].every((f) => refs("preload").includes(f) && head.indexOf(`href="${f}"`) < first), refs("preload"));
check("early.js does not wait for style.css", head.includes('<script src="early.js"></script>') && head.indexOf('<script src="early.js">') < head.indexOf('<link rel="stylesheet"'));
const hub = /SUPABASE_URL = "([^"]+)"/.exec(read("config.js"))[1];
check("the connection to the project of config.js is opened at once", head.includes(`<link rel="preconnect" href="${hub}" crossorigin>`));

// --- the words, before i18n.js is there
const KEY = `sb-${new URL(hub).host.split(".")[0]}-auth-token`, b64 = (x) => Buffer.from(JSON.stringify(x)).toString("base64url");
const TOKEN = `x.${b64({ sub: "u1" })}.y`, LINK = `#access_token=${TOKEN}&refresh_token=r&expires_in=3600&token_type=bearer&type=magiclink`;
function open({ hash = "", search = "", device = ["zh-TW"], kept = {}, tab = {}, blocked = false } = {}) {
  const w = new JSDOM(html.replace(/<script[^>]*><\/script>/g, ""), { url: `http://localhost/${search}${hash}`, runScripts: "outside-only" }).window, asked = [];
  Object.defineProperty(w.navigator, "languages", { value: device });
  for (const [k, v] of Object.entries(kept)) w.localStorage.setItem(k, v);
  for (const [k, v] of Object.entries(tab)) w.sessionStorage.setItem(k, v);
  if (blocked) for (const name of ["localStorage", "sessionStorage"]) Object.defineProperty(w, name, { get() { throw new Error("storage is blocked"); } });
  w.fetch = (url, init) => { asked.push([String(url), init]); return Promise.reject(new Error("offline")); };
  // jsdom has no import(); config.js is read here instead
  w.config = Object.fromEntries([...read("config.js").matchAll(/export const (\w+) = ["`]([^"`]+)["`]/g)].map((m) => [m[1], m[2].replace("${SUPABASE_URL}", hub)]));
  let error = null;
  try { w.eval(read("early.js").replace('import("./config.js")', "Promise.resolve(config)")); w.eval(read("boot.js")); } catch (e) { error = e; }
  const box = w.document.getElementById("loading");
  return { w, asked, error, box, says: w.document.getElementById("loading-text")?.textContent ?? "", frame: box.classList.contains("frame"), gone: w.document.getElementById("login").hidden };
}
{ // The page about Botdle has early.js too, for the language alone (scripts/pages.mjs).
  const { w, asked } = open({ hash: LINK }), root = w.document.documentElement;
  await new Promise((ok) => setTimeout(ok));
  const before = asked.length;
  root.dataset.words = "en"; root.lang = ""; w.botdleEarly = undefined;
  w.eval(read("early.js").replace('import("./config.js")', "Promise.resolve(config)"));
  await new Promise((ok) => setTimeout(ok));
  check("on a page with its words in the HTML early.js picks the language, and asks for nothing", before > 0 && asked.length === before && root.lang === "zh-Hant" && !w.botdleEarly, [before, asked.length, root.lang]);
}
const words = async (lang) => (await import(`../locales/${lang}.js`)).default.text;
const LANGS = Object.fromEntries(await Promise.all(["zh-Hant", "en"].map(async (l) => [l, await words(l)])));
for (const [lang, device] of [["zh-Hant", ["zh-TW"]], ["en", ["en-US"]]]) {
  const T = LANGS[lang];
  const link = open({ hash: LINK, device });
  check(`${lang}: back from the mail it says that it is signing in, in the frame of the main page`, link.says === T["login.busy"] && link.frame && !link.box.hidden && link.gone, [link.says, link.error?.message]);
  const none = open({ device });
  check(`${lang}: signed out it says that it is loading, without that frame`, none.says === T.loading && !none.frame, none.says);
  const known = open({ device, kept: { [KEY]: "{}" } });
  check(`${lang}: signed in it says so in the frame`, known.says === T.loading && known.frame, known.says);
  const old = open({ device, hash: "#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired" });
  check(`${lang}: a link that has expired is said to have`, old.says === T["login.expired"] && !old.frame, old.says);
  const asks = open({ hash: "#token_hash=abc", device });
  check(`${lang}: opened with the button in the mail it says so, and not that it signs in: they have to press first`, asks.says === T["login.opening"] && !asks.frame, asks.says);
  const wrong = open({ device, hash: "#error=server_error&error_description=Something+%3Cb%3E$%26+broke" });
  check(`${lang}: another error is told as it came, as text`, wrong.says === T["login.error"].replace("{why}", () => "Something <b>$& broke"), wrong.says);
}
const shut = open({ hash: LINK, blocked: true });
check("blocked storage doesn't stop it", !shut.error && shut.says === LANGS["zh-Hant"]["login.busy"], shut.error?.message ?? shut.says);
check("the left side is not drawn for who has put it away", open({ hash: LINK, kept: { "botdle.side": "off" } }).box.classList.contains("no-side"));

// --- the language is the one i18n.js picks
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-loading-"));
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(path.join(web, "i18n.js"), path.join(tmp, "i18n.js")); fs.cpSync(path.join(web, "locales"), path.join(tmp, "locales"), { recursive: true });
let n = 0;
for (const how of [{ device: ["zh-CN"] }, { device: ["ja-JP", "zh-TW"] }, { device: ["fr"] }, { device: ["en-GB", "zh-TW"] }, { device: [] }, { device: ["yue-Hant-HK", "en-HK"] }, { device: ["cmn-Hans-CN"] }, { device: ["zh-TW"], kept: { "botdle.lang": "en" } },
  { device: ["en"], kept: { "botdle.lang": "toString" } }, { device: ["en"], search: "?lang=zh-Hant" }, { device: ["zh-TW"], search: "?lang=en" }, { device: ["zh-TW"], search: "?lang=xx" }, { device: ["en"], blocked: true }]) {
  const { w, says } = open(how);
  for (const k of ["document", "location", "history", "navigator"]) Object.defineProperty(globalThis, k, { value: w[k], configurable: true });
  Object.defineProperty(globalThis, "localStorage", { get: () => w.localStorage, configurable: true });
  const { lang } = await import(`${path.join(tmp, "i18n.js")}?${++n}`);
  check(`the same language as i18n.js: ${JSON.stringify(how)}`, says === LANGS[lang].loading, [lang, says]);
}

// --- what it asks for while app.js is on its way
const calls = async (how) => { const { asked } = open(how); await new Promise((go) => setTimeout(go, 5)); return asked; };
const api = `${hub}/functions/v1/api/owner/bootstrap`, me = `${hub}/auth/v1/user`, table = (c) => /\/rest\/v1\/(\w+)/.exec(c[0])?.[1] ?? c[0];
// The words must be those of app.js, or both ask: that is in browser.mjs, and here for the longest of them.
const COLUMNS = /^const CONNECTOR = "([^"]+)"/m.exec(read("app.js"))[1], WHOLE = /^const WHOLE = `([^`]+)`/m.exec(read("app.js"))[1].replace("${CONNECTOR}", COLUMNS);
const selects = (c) => new URL(c[0]).searchParams.get("select");
let got = await calls({ hash: LINK });
check("back from the mail: who this is and their workspace, all at once and with their own token", got.map(table).sort().join() === [me, "channel_members", "workspace_members", api].sort().join() && selects(got.find((c) => table(c) === "workspace_members")) === `role,workspace:workspaces(${WHOLE})` && got.every((c) => c[1].headers.Authorization === `Bearer ${TOKEN}`), got);
got = await calls({ hash: LINK, kept: { "botdle.workspace.u1": "ws7" } });
check("the workspace they were in last, where this device knows it", got.map(table).sort().join() === [me, "channel_members", "workspaces"].sort().join() && got.some((c) => c[0].includes("id=eq.ws7") && selects(c) === WHOLE), got);
got = await calls({ hash: LINK, kept: { "botdle.workspace.u1": "ws7" }, tab: { "botdle.workspace.u1": "ws8" } });
check("in a tab that was in another one: that one", got.some((c) => c[0].includes("id=eq.ws8")) && !got.some((c) => c[0].includes("ws7")), got);
got = await calls({ hash: LINK, kept: { "botdle.invite": JSON.stringify({ token: "t", until: Date.now() + 1e6 }) } });
check("with an invite waiting no workspace is made before they answered", got.map((c) => c[0]).join() === me, got);
check("nothing without a link: not signed in, signed in, or with an expired one", !(await Promise.all([{}, { kept: { [KEY]: "{}" } }, { hash: "#error=access_denied" }, { hash: "#token_hash=abc" }].map(calls))).flat().length);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
