// What scripts/publish-web.mjs makes for each address in scripts/sites.json, before and after the move, and where it
// publishes it. The move itself, in a browser and with a real stack: move.mjs.
//   cd web/tests && node move.test.mjs        (needs nothing installed but git)
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readRedirects } from "./redirects.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../.."), script = path.join(root, "scripts/publish-web.mjs");
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-move-test-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
delete process.env.PUBLISH_NEWS;
fs.writeFileSync(path.join(tmp, "values.json"), '{ "values": { "x": { "value": null } }, "checks": {} }'); // without the policy pages, also once they are online: policies.test.mjs
process.env.PUBLISH_POLICY_VALUES = path.join(tmp, "values.json");

const SITES = JSON.parse(fs.readFileSync(path.join(root, "scripts/sites.json"), "utf8"));
SITES.mcp.shown = false; // the other switches, which change files too: mcp-address.test.mjs and pages.test.mjs
SITES.www.search = true;
const OLD = "https://weiting-tw.github.io/Botdle/", APP = "https://app.botdle.com/", WWW = "https://botdle.com/";
check("sites.json has the three addresses, and the move has been made", SITES.moved && SITES.old.url === OLD && SITES.old.branch === "gh-pages" && SITES.app.url === APP && SITES.www.url === WWW, JSON.stringify(SITES));

const files = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort();
const bytes = (dir, f) => fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "latin1") : null;
const unlike = (a, b) => [...new Set([...files(a), ...files(b)])].filter((f) => bytes(a, f) !== bytes(b, f)).sort();
let n = 0;
function build(kind, sites = SITES, env = {}) {
  const out = path.join(tmp, `out${++n}`), json = path.join(tmp, `sites${n}.json`);
  fs.writeFileSync(json, JSON.stringify(sites));
  const r = spawnSync(process.execPath, [script, "build", out, "81", ...(kind ? [kind] : [])], { encoding: "utf8", env: { ...process.env, PUBLISH_SITES: json, ...env } });
  if (r.status !== 0) throw new Error(`build ${kind}: ${r.stderr}`);
  return out;
}
const plain = build(), old = build("old", { ...SITES, moved: false }), app = build("app"), www = build("www"), moved = build("old", { ...SITES, moved: true });

const HUMAN = ["human-check/index.html", "v81/human-check/check.css", "v81/human-check/check.js"];
check("until the move, GitHub Pages gets web/ as before, byte for byte, but not what shows notifications nor the human check", unlike(plain, old).join() === [HUMAN[0], "sw.js", ...HUMAN.slice(1)].join() && bytes(old, "sw.js") === null && files(old).length > 200, unlike(plain, old).join(" "));

check("notifications: only the app has sw.js, at the top, the same for every version", bytes(app, "sw.js") === fs.readFileSync(path.join(root, "web/sw.js"), "latin1") && [app, www, old, moved].every((dir) => !files(dir).some((f) => /\/sw\.js$/.test(f))) && [www, moved].every((dir) => bytes(dir, "sw.js") === null));

// --- the new addresses
for (const [name, dir] of [["app", app], ["www", www]]) {
  const left = files(dir).filter((f) => /weiting-tw\.github\.io|"\/Botdle\//.test(bytes(dir, f))).filter((f) => dir !== www || !["_headers", HUMAN[2]].includes(f)); // who may use the human check: below
  check(`${name}: nothing names the old address`, !left.length, left.join(" "));
}
const code = unlike(plain, app).filter((f) => f.startsWith("v81/") && !HUMAN.includes(f));
check("app: of the program only these differ", code.join() === ["app.js", "icons/site.webmanifest", "install.sh", "licenses/sbom.json", "llms.txt"].map((f) => `v81/${f}`).join(), code.join(" "));
check("app: the lines to copy name the new home of install.sh and llms.txt", bytes(app, "v81/app.js") === bytes(plain, "v81/app.js").replace(`const SITE = "${OLD}"`, `const SITE = "${WWW}"`));
const llms = bytes(app, "llms.txt");
check("llms.txt names the app, and the host that serves install.sh", llms.includes(`The web page is ${APP} `) && llms.includes(`curl -fsSL ${WWW}install.sh`) && llms.includes("reach `botdle.com`"));
check("app: the installed app is one of the new address", JSON.parse(bytes(app, "icons/site.webmanifest")).id === "/");
check("app: the page about Botdle and the one of licenses are on the other host", bytes(app, "about/index.html") === null && bytes(app, "licenses/index.html") === null && bytes(app, "v81/licenses/sbom.json") === null
  && bytes(app, "_redirects") === `/about ${WWW} 302\n/licenses/sbom.json ${WWW}licenses/sbom.json 302\n/licenses ${WWW}licenses/ 302\n/about/* ${WWW} 302\n/licenses/* ${WWW}licenses/ 302\n`, bytes(app, "_redirects"));
const { late, sent } = readRedirects(bytes(app, "_redirects")), away = (f) => sent(`/${f}`);
const GOES = { "/about": WWW, "/about/": WWW, "/about/x": WWW, "/licenses": `${WWW}licenses/`, "/licenses/": `${WWW}licenses/`, "/licenses/x": `${WWW}licenses/`, "/licenses/sbom.json": `${WWW}licenses/sbom.json`, "/": undefined };
const astray = Object.keys(GOES).filter((at) => sent(at) !== GOES[at]).map((at) => `${at} -> ${sent(at)}`);
check("app: each address there is sent to the same one at www, the list of licenses to the file itself", !astray.length, astray.join(", "));
check("app: no plain line comes after one with a *, where Cloudflare takes it for a pattern", !late.length, late.join(" "));
check("app: no file is where people are sent away, which Cloudflare would never show", !files(app).some(away), files(app).filter(away).join(" "));
check("www: has no sign-in, so that nobody's keys end up there", bytes(www, "oauth/consent/index.html") === null && !/app\.js/.test(bytes(www, "index.html")));

// Every address in the page about Botdle, now one folder up: there, or another site.
const page = bytes(www, "index.html");
const refs = [...page.matchAll(/(?:\s(?:src|href)\s*=\s*|\b(?:from|import)\s*\(?\s*)["'`]([^"'`]+)["'`]/g)].map((m) => m[1]).filter((r) => !/^(#|https:)/.test(r)).map((r) => r.replace(/\/$/, "/index.html"));
const gone = refs.filter((r) => bytes(www, path.posix.normalize(r)) === null);
check("www: every file its page asks for is there", refs.length > 7 && !gone.length && !page.includes("../"), gone.join(" "));
check("www: and its picture, in both languages", (page.match(/file = `about\/shots\/\$\{name\}-\$\{lang\}\.webp`/g) ?? []).length === 1 && ["zh-Hant", "en"].every((l) => bytes(www, `about/shots/add-${l}.webp`)));
check("www: signing in is at the app", (page.match(new RegExp(`data-signin href="${APP}"`, "g")) ?? []).length === 3 && page.includes(`\`${APP}?lang=`), page.match(/data-signin[^>]*/g)?.join(" "));
check("www: link previews name the new address", page.includes(`og:url" content="${WWW}"`) && page.includes(`og:image" content="${WWW}about/shots/link.png"`));
for (const [kind, dir] of [["app", app], ["www", www]]) {
  const headers = bytes(dir, "_headers").split("\n").map((l) => l.trim());
  check(`${kind}: nobody else may show it in a frame, and any origin may read its files`, headers[0] === "/*" && headers.includes("Content-Security-Policy: frame-ancestors 'self'") && headers.includes("Access-Control-Allow-Origin: *"), headers.join(" | "));
  const made = JSON.parse(bytes(dir, "wrangler.jsonc"));
  check(`${kind}: Cloudflare is told the name, the host, and to offer no other address`, made.name === SITES[kind].worker && made.routes[0].pattern === new URL(SITES[kind].url).host && made.routes[0].custom_domain && made.workers_dev === false && made.preview_urls === false, JSON.stringify(made));
  const big = files(dir).filter((f) => fs.statSync(path.join(dir, f)).size > 25 * 1024 * 1024);
  check(`${kind}: fits Cloudflare's free plan with 30 versions kept: 20,000 files, 25 MiB each`, files(dir).length * 30 < 20000 && !big.length, `${files(dir).length} ${big}`);
}

// --- the human check of the sign-in page: at an origin of its own, for our sign-in pages only
const SIGN_INS = [new URL(APP).origin, new URL(OLD).origin], human = (dir) => files(dir).filter((f) => f.includes("human-check"));
check("the human check is only at www, never beside the keys, and nothing sends people on to it", human(www).join() === HUMAN.join() && [app, old, moved].every((dir) => !human(dir).length) && !sent("/human-check/"), [app, old, moved].map(human).join(" "));
const PARENTS = (dir) => /^const PARENTS = (.*?);/m.exec(bytes(dir, HUMAN[2]))?.[1];
check("it listens to the app and the old address, and to nobody before publishing", PARENTS(www) === JSON.stringify(SIGN_INS) && PARENTS(plain) === "[]", PARENTS(www));
check("its script and style come from the version folder, which stays for frames that are open", ["check.js", "check.css"].every((f) => bytes(www, HUMAN[0]).includes(`"../v81/human-check/${f}"`)));
// The headers of an address as Cloudflare gives them: all rules that fit, by the bytes of their pattern, "!" first in each; a header set twice is joined.
// https://developers.cloudflare.com/workers/static-assets/headers/
function headersOf(dir, at) {
  const rules = {}, got = {};
  let lines;
  for (const line of bytes(dir, "_headers").split("\n").filter(Boolean)) if (/^\S/.test(line)) lines = rules[line] ??= []; else lines.push(line.trim());
  for (const pattern of Object.keys(rules).sort()) {
    if (!new RegExp(`^${pattern.replaceAll("*", ".*")}$`).test(at)) continue;
    for (const line of rules[pattern]) if (line.startsWith("! ")) delete got[line.slice(2)];
    for (const [, name, value] of rules[pattern].map((line) => /^([\w-]+): (.*)$/.exec(line)).filter(Boolean)) got[name] = got[name] ? `${got[name]}, ${value}` : value;
  }
  return got;
}
const frames = (dir, at) => headersOf(dir, at)["Content-Security-Policy"];
check("only the sign-in pages may show it in a frame, said once", ["/human-check/", "/human-check"].every((at) => frames(www, at) === `frame-ancestors ${SIGN_INS.join(" ")}` && headersOf(www, at)["X-Content-Type-Options"] === "nosniff"), JSON.stringify(headersOf(www, "/human-check/")));
check("every other page stays closed to other sites", ["/", "/licenses/", "/human-checks", "/v81/app.js"].every((at) => frames(www, at) === "frame-ancestors 'self'") && ["/", "/human-check/", "/oauth/consent/"].every((at) => frames(app, at) === "frame-ancestors 'self'"));

// --- all of it at one address, if that is what is wanted
const { www: _, ...single } = { ...SITES, app: { ...SITES.app, url: WWW } };
const one = build("app", single);
check("without www in sites.json everything is at one address", bytes(one, "about/index.html")?.includes(`og:url" content="${WWW}about/"`) && bytes(one, "_redirects") === null && bytes(one, "v81/app.js").includes(`const SITE = "${WWW}"`)
  && !files(one).some((f) => !["_headers", HUMAN[2]].includes(f) && /weiting-tw\.github\.io/.test(bytes(one, f))));
check("and so is the human check, for the same pages", human(one).join() === HUMAN.join() && PARENTS(one) === JSON.stringify([new URL(WWW).origin, SIGN_INS[1]]) && frames(one, "/human-check/") === `frame-ancestors ${new URL(WWW).origin} ${SIGN_INS[1]}`, PARENTS(one));

// --- the old address after the move
const changed = unlike(old, moved);
check("after the move only the pages differ, and what they need is added", changed.join() === ["about/index.html", "index.html", "licenses/index.html", "oauth/consent/index.html", "old.html", "v81/moved.css", "v81/moved.js"].join(), changed.join(" "));
check("install.sh, llms.txt and every version folder stay", ["install.sh", "llms.txt", "v81/app.js"].every((f) => bytes(moved, f) === bytes(plain, f)));
check("the app stays at old.html, and only tells search engines to leave it out", bytes(moved, "old.html") === bytes(plain, "index.html").replace("</head>", '<meta name="robots" content="noindex">\n</head>'));
for (const [file, to, up, known = to] of [["index.html", APP, "", WWW], ["about/index.html", WWW, "../"], ["licenses/index.html", `${WWW}licenses/`, "../"], ["oauth/consent/index.html", `${APP}oauth/consent/`, "../../"]]) {
  const text = bytes(moved, file), local = [...text.matchAll(/\s(?:src|href)="([^"]*)"/g)].map((m) => m[1]).filter((r) => r && !/^https:/.test(r));
  const lost = local.filter((r) => !r.startsWith(up) || bytes(moved, path.posix.join(path.posix.dirname(file), r)) === null);
  // known: the address for search engines. The app is not for them (pages.test.mjs), so the main page has the one of the page about Botdle.
  check(`${file} sends people to ${to}, also without scripts`, text.includes(`<a id="go" href="${to}">`) && text.includes(`rel="canonical" href="${known}"`) && !text.includes("{{") && !lost.length, `${lost.join(" ")} ${text.slice(0, 400)}`);
}
check("open pages and installed apps find a newer version there, and load it", /app\.js\?v=(\d+)/.exec(bytes(moved, "index.html"))?.[1] === "81");
check("only the main page looks for keys", bytes(moved, "index.html").includes('id="old" href="old.html"') && bytes(moved, "about/index.html").includes('id="old" href=""'));
check("a shared link of the page about Botdle keeps its preview", /og:title/.test(bytes(moved, "about/index.html")));
const told = build("old", { ...SITES, moved: true }, { PUBLISH_NEWS: "搬家了" });
check("the news reach open pages", bytes(told, "index.html").includes(`<meta name="botdle-news" content="${encodeURIComponent("搬家了")}">`));

// --- the words of that page: both languages, all of them
const text = await import(`data:text/javascript,${encodeURIComponent(`${/const TEXT = \{[^]*?\n\};/.exec(fs.readFileSync(path.join(root, "scripts/moved/moved.js"), "utf8"))[0]}export default TEXT;`)}`);
check("the page has every text in both languages", Object.keys(text.default["zh-Hant"]).join() === Object.keys(text.default.en).join() && Object.values(text.default).every((l) => Object.values(l).every(Boolean)));

// --- what that page does: who is sent on, and who is stopped first
const program = fs.readFileSync(path.join(root, "scripts/moved/moved.js"), "utf8").replace(/^import .*$/gm, "");
async function visit({ keys = 0, app = false, main = true, blocked = false, search = "?a=1", hash = "#invite=x" } = {}) {
  const nodes = {}, node = (id) => nodes[id] ??= { hidden: true, href: APP, getAttribute: () => (main ? "old.html" : "") };
  let gone = null;
  const names = { lang: "en", onLang: () => {}, identityOwners: async () => { if (blocked) throw new Error("blocked"); return Array(keys).fill("x"); }, document: { getElementById: node, querySelector: () => node("lang") },
    location: { search, hash, replace: (to) => { gone = to; } }, navigator: { standalone: app }, matchMedia: () => ({ matches: false }), addEventListener: () => {} };
  await new (async () => {}).constructor(...Object.keys(names), program)(...Object.values(names));
  return { gone, old: !nodes.old.hidden, why: !nodes.why?.hidden && nodes.why?.textContent, go: nodes.go.href };
}
const there = `${APP}?a=1#invite=x`;
let seen = await visit();
check("without keys it goes straight on, with what is after ? and #", seen.gone === there, JSON.stringify(seen));
seen = await visit({ keys: 1 });
check("with keys it stays, says why, and offers the old page", seen.gone === null && seen.old && /recovery code/.test(seen.why) && seen.go === there, JSON.stringify(seen));
seen = await visit({ app: true });
check("in the installed app it stays and says to add the new one", seen.gone === null && !seen.old && /Home Screen/.test(seen.why) && seen.go === there, JSON.stringify(seen));
check("a page that needs no keys goes on also with them, and so does a browser that blocks storage", (await visit({ keys: 1, main: false })).gone === there && (await visit({ blocked: true })).gone === there);

const bad = [];
for (const asks of ["?to=https://evil.example/", "?next=//evil.example/", "?redirect_to=https%3A%2F%2Fevil.example", "?@evil.example/"]) for (const at of [{ search: asks }, { search: "", hash: asks.replace("?", "#") }]) {
  const { gone, go } = await visit(at);
  if (![gone, go].every((x) => x === `${APP}${at.search}${at.hash ?? "#invite=x"}`)) bad.push(gone, go);
}
check("nothing in the address can lead to another site", !bad.length, bad.join(" "));

// --- publishing: what main says counts, and each site has a branch of its own
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.com" };
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8", stdio: "pipe" }).trim();
const bare = path.join(tmp, "remote.git"), clone = path.join(tmp, "clone");
const show = (branch, file) => { try { return execFileSync("git", ["-C", bare, "show", `${branch}:${file}`], { env, stdio: "pipe" }); } catch { return null; } };
// /old/, /app/ and /www/ each show their branch, as GitHub Pages and Cloudflare do.
const BRANCH = { old: "gh-pages", app: "site-app", www: "site-www" };
const server = http.createServer((req, res) => {
  const [, kind, file] = /^\/(\w+)\/(.*)$/.exec(decodeURIComponent(new URL(req.url, "http://x").pathname)) ?? [], body = BRANCH[kind] && show(BRANCH[kind], file || "index.html");
  res.writeHead(body ? 200 : 404).end(body ?? undefined);
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const at = `http://127.0.0.1:${server.address().port}`;
const here = (moved) => JSON.stringify({ moved, ...Object.fromEntries(Object.entries(BRANCH).map(([k, branch]) => [k, { url: `${at}/${k}/`, branch, ...(k !== "old" && { worker: `botdle-${k}` }) }])) });
const put = (file, body) => { fs.mkdirSync(path.dirname(path.join(clone, file)), { recursive: true }); fs.writeFileSync(path.join(clone, file), body); };
const commit = () => { git(clone, "add", "-A"); git(clone, "commit", "-qm", "x"); git(clone, "push", "-q", "origin", "HEAD:refs/heads/main"); };
git(tmp, "init", "-q", "--bare", bare); git(tmp, "init", "-q", clone); git(clone, "remote", "add", "origin", bare);
fs.cpSync(path.join(root, "scripts"), path.join(clone, "scripts"), { recursive: true, filter: (f) => f !== path.join(root, "scripts/components") }); // without the page of licenses: licenses.test.mjs
// A small web/ with every page and file that the addresses are about.
const small = { "index.html": `<head></head><script type="module" src="app.js"></script>`, "about/index.html": `<link rel="stylesheet" href="about.css"><a data-signin href="../"></a>`, "oauth/consent/index.html": "consent",
  "app.js": `const SITE = "${OLD}";`, "about/about.css": "", "oauth/consent/consent.css": "", "style.css": "", "theme.js": "", "install.sh": `${OLD}install.sh`, "llms.txt": OLD, "icons/site.webmanifest": `{ "id": "/Botdle/" }` };
for (const [f, body] of Object.entries(small)) put(`web/${f}`, body);
put("scripts/sites.json", here(false));
commit();
put("scripts/sites.json", here(true)); // only in this checkout
const publish = (kind) => new Promise((done) => {
  const p = spawn(process.execPath, [path.join(clone, "scripts/publish-web.mjs"), "publish", `${at}/${kind}/`], { cwd: tmp, env: { ...env, PUBLISH_WAIT_SECONDS: "20" } });
  let said = "";
  for (const out of [p.stdout, p.stderr]) out.on("data", (d) => { said += d; });
  p.on("close", (status) => done({ status, said }));
});
let r = await publish("old");
check("publish goes by sites.json on main, not by the one in this checkout", r.status === 0 && show("gh-pages", "index.html")?.includes("v81/app.js?v=81") && !show("gh-pages", "old.html"), r.said);
r = await publish("app");
check("the first publish of a new address makes its branch, and says to connect it", r.status === 0 && /new branch site-app.*Connect it/.test(r.said) && show("site-app", "v81/app.js")?.toString() === `const SITE = "${at}/www/";` && !!show("site-app", "wrangler.jsonc"), r.said);
r = await publish("app");
check("the next one checks the site, and keeps the version before", r.status === 0 && /Published version 82/.test(r.said) && !!show("site-app", "v81/app.js") && show("site-app", "index.html").includes("v82/"), r.said);
r = await publish("www");
check("each address has a branch of its own", r.status === 0 && show("site-www", "index.html")?.includes(`href="${at}/app/"`) && !show("gh-pages", "wrangler.jsonc"), r.said);
const before = git(bare, "for-each-ref");
r = await publish("elsewhere");
check("an address that is not in sites.json is refused, and nothing changes", r.status > 0 && /none of the addresses/.test(r.said) && git(bare, "for-each-ref") === before, r.said);
commit(); // the move
r = await publish("old");
check("after the move is on main, the same command sends people on", r.status === 0 && show("gh-pages", "index.html")?.includes(`<a id="go" href="${at}/app/">`) && show("gh-pages", "old.html")?.includes("v82/app.js?v=82") && !!show("gh-pages", "v81/app.js"), r.said);
put("scripts/sites.json", here(false));
commit();
r = await publish("old");
check("and moving back is the same command again", r.status === 0 && show("gh-pages", "index.html")?.includes("v83/app.js?v=83") && !show("gh-pages", "index.html").includes('id="go"') && !show("gh-pages", "old.html") && !!show("gh-pages", "v82/moved.js"), r.said);
server.close();

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
