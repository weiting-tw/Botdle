// The public page /licenses/ and the links to it: scripts/licenses.mjs, and where publish-web.mjs puts them. What is on it
// comes from scripts/components.mjs: sbom.test.mjs. How it looks, in a browser: browser.mjs.
//   cd web/tests && npm install jsdom@25 && node licenses.test.mjs        (needs git)
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { readComponents } from "../../scripts/components.mjs";
import { page } from "../../scripts/licenses.mjs";
import { NAMES, sample } from "../../scripts/policies.mjs";
import zh from "../locales/zh-Hant.js";
import en from "../locales/en.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../.."), VENDOR = path.join(root, "web/vendor");
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-licenses-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
delete process.env.PUBLISH_NEWS; delete process.env.PUBLISH_POLICY_VALUES;
const put = (dir, all) => { for (const [f, text] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
const files = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort();
const text = (dir, f) => fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "utf8") : null;
const thrown = (f) => { try { f(); return ""; } catch (e) { return e.message; } };
const doc = (html, url = "https://example.com/") => new JSDOM(html, { url }).window.document;
let n = 0;

// The policy pages as they are while something is still to be filled in, and once nothing is.
const FULL = sample(fs.readFileSync(path.join(root, "docs/policies/values.json"), "utf8")), OPEN = JSON.stringify({ ...JSON.parse(FULL), checks: { x: { done: false, what: "still open" } } });
const SITES = JSON.parse(fs.readFileSync(path.join(root, "scripts/sites.json"), "utf8")), { old: { url: OLD }, app: { url: APP }, www: { url: WWW } } = SITES;
function run(kind, sites, values, from) {
  const out = path.join(tmp, `out${++n}`);
  put(tmp, { [`values${n}.json`]: values, [`sites${n}.json`]: JSON.stringify(sites) });
  return { out, ...spawnSync(process.execPath, [path.join(from, "scripts/publish-web.mjs"), "build", out, "81", ...(kind ? [kind] : [])], { encoding: "utf8", env: { ...process.env, PUBLISH_SITES: path.join(tmp, `sites${n}.json`), PUBLISH_POLICY_VALUES: path.join(tmp, `values${n}.json`) } }) };
}
function build(kind, sites = SITES, values = OPEN) {
  const r = run(kind, sites, values, root);
  if (r.status !== 0) throw new Error(`build ${kind ?? ""}: ${r.stderr}`);
  return r.out;
}

// ---- the page and the links, while the policy pages are not online ----
const plain = build(), html = text(plain, "licenses/index.html"), d = doc(html, `${OLD}licenses/`);
const link = (dir, f) => [...doc(text(dir, f)).querySelectorAll('[data-i18n="licenses.title"]')].filter((a) => a.localName === "a");
check("the page and its file are online while the policies have something open", html && text(plain, "licenses/sbom.json") && !NAMES.some((p) => text(plain, `${p}/index.html`)) && !/policy\./.test(html) && !/privacy|terms|acceptable-use/.test([...d.querySelectorAll("a")].map((a) => a.href).join()));
const inApp = link(plain, "index.html"), onAbout = link(plain, "about/index.html");
check("the settings have one link, last in the help, which opens beside the app; the sign-in has none", inApp.length === 1 && inApp[0].getAttribute("href") === "licenses/" && inApp[0].target === "_blank" && inApp[0].rel === "noopener" && inApp[0].closest("#set-help")?.lastElementChild.contains(inApp[0]), inApp.map((a) => a.outerHTML));
check("the page about Botdle has one at its foot", onAbout.length === 1 && onAbout[0].getAttribute("href") === "../licenses/" && !!onAbout[0].closest("footer"));
const raw = (f) => fs.readFileSync(path.join(root, "web", f), "utf8");
check("web/ itself, which has no such page, has no link either", !["index.html", "about/index.html"].some((f) => /licenses\.title/.test(raw(f))));
const filled = build(undefined, SITES, FULL), both = [...doc(text(filled, "index.html")).querySelectorAll("#set-help .policies")];
check("with the policy pages there it comes below their links", both.length === 2 && both[0].children.length === NAMES.length && both[1].contains(both[1].querySelector('a[href="licenses/"]')) && link(filled, "index.html").length === 1);
const feet = (dir, f) => [...doc(text(dir, f)).querySelectorAll("footer a")].map((a) => a.getAttribute("href")).join();
check("and the page has them at its foot, as they have the one to it", feet(filled, "licenses/index.html") === NAMES.map((p) => `../${p}/`).join() && NAMES.every((p) => feet(filled, `${p}/index.html`) === `${feet(filled, "licenses/index.html")},../licenses/`), feet(filled, "privacy/index.html"));

// ---- what is on it ----
const same = (s) => s.replace(/\r\n?/g, "\n"); // as a page is read
const items = [...d.querySelectorAll("main details")], { web } = readComponents(root);
const shown = items.map((x) => ({ name: x.querySelector("summary b").textContent, head: x.querySelector("summary").textContent, text: x.querySelector("pre").textContent, inside: x.parentNode.parentNode.closest("li")?.querySelector("summary b").textContent ?? null }));
check("each component of the web page is there once, with its version, license and all of its text, under the one that contains it", web.length > 8 && shown.length === web.length && web.every((c) => shown.filter((s) => s.name === c.name && s.head === `${c.name} ${c.version} ${c.license}` && s.text === same(c.text) && s.inside === (c.inside ?? null)).length === 1), web.filter((c) => !shown.some((s) => s.name === c.name && s.text === same(c.text))).map((c) => c.name).join(" ") || JSON.stringify(shown.map(({ text: _, ...s }) => s)));
// Without components.mjs: the table and the license files themselves.
const rows = [...raw("vendor/README.md").matchAll(/^\| (\S+) \| (\d\S*) \|/gm)], all = shown.map((s) => s.text).join("\n");
check("every row of the table in web/vendor/README.md is there", rows.length >= 3 && rows.every(([, name, version]) => shown.some((s) => s.head.startsWith(`${name} ${version} `))), rows.map((r) => r[1]).join(" "));
const theirs = files(VENDOR).filter((f) => /(^|\/)LICENSE/.test(f)).flatMap((f) => { const s = same(fs.readFileSync(path.join(VENDOR, f), "utf8")); return (/bundled/.test(f) ? s.split(/^===== .* =====$/m).slice(1) : [s]).map((part) => [f, part.trim()]); });
const missing = theirs.filter(([, s]) => !s || !all.includes(s)).map(([f]) => f);
check("every license file of web/vendor/ can be read there in full", theirs.length > 12 && !missing.length, missing.join(" "));
check("the license texts are marked as English, once each, and all start closed", items.every((x) => !x.open && x.querySelectorAll("pre").length === 1 && x.querySelector('pre[lang="en"]')));
const download = [...d.querySelectorAll("main a")];
check("the last thing is the file to download", download.length === 1 && download[0].getAttribute("href") === "sbom.json" && download[0].getAttribute("download") === "botdle-sbom.json" && d.querySelector("main").lastElementChild.contains(download[0]));
const bom = JSON.parse(text(plain, "licenses/sbom.json")), said = JSON.stringify(bom);
check("the file has all of them too, and the build is the same each time", web.every((c) => said.includes(JSON.stringify(c.version))) && text(build(), "licenses/sbom.json") === text(plain, "licenses/sbom.json"));
const words = [...d.querySelectorAll("[data-i18n]")].filter((x) => x.dataset.i18n.startsWith("licenses."));
check("without scripts its words are there in both languages, the same as in web/locales/", words.length > 4 && [...words, ...inApp, ...onAbout].every((x) => x.textContent === `${zh.text[x.dataset.i18n]} · ${en.text[x.dataset.i18n]}`), words.map((x) => x.textContent).join("\n"));
check("its name is as agreed", zh.text["licenses.title"] === "第三方授權" && en.text["licenses.title"] === "Third-party licenses");
const csp = (s) => /Content-Security-Policy" content="([^"]*)"/.exec(s)[1], loads = [...d.querySelectorAll("[src], link[href]:not([rel=canonical])")].map((x) => x.src || x.href);
check("it loads nothing from elsewhere, under the rules of the policy pages", loads.length > 7 && loads.every((u) => u.startsWith(OLD)) && !d.querySelector("[style], style, script:not([src])") && csp(html) === csp(text(filled, "privacy/index.html")), loads.join(" "));

// ---- text is only text, and what can't be shown stops it ----
const one = (more) => ({ name: "x", version: "1", license: "MIT", text: "t", inside: null, ...more }), T = "<main>{{list}}</main>";
const odd = doc(page(T, [one({ name: "<i>a</i>", version: "\"&", license: "<b>", note: "<img src=x>", text: "\n<script>1</script> $& $1 &lt;\n  </pre> {{list}}" })]));
check("what means something in HTML is only text", odd.querySelector("summary").textContent === "<i>a</i> \"& <b>" && odd.querySelector("pre").textContent === "\n<script>1</script> $& $1 &lt;\n  </pre> {{list}}" && odd.querySelector("details p").textContent === "<img src=x>" && !odd.querySelector("script, img, i"), odd.body.innerHTML);
check("one without a version, license or text stops it, by its name", ["version", "license", "text"].every((k) => new RegExp(`^x: it has no ${k}`).test(thrown(() => page(T, [one({ [k]: " " })])))));
check("and one inside something that is not there, or inside each other", /^y: it is inside z/.test(thrown(() => page(T, [one(), one({ name: "y", inside: "z" })]))) && /^a, b: not on the page/.test(thrown(() => page(T, [one({ name: "a", inside: "b" }), one({ name: "b", inside: "a" })]))));

// ---- where it is, for each address ----
const moved = { ...SITES, moved: true }, { www: _, ...single } = { ...SITES, app: { ...SITES.app, url: WWW } };
// The files a page asks for, and the pages it links to on its own site, that are not there.
const lost = (dir, f, home) => [...doc(text(dir, f), new URL(path.posix.dirname(f) === "." ? "" : `${path.posix.dirname(f)}/`, home).href).querySelectorAll("[src], [href]")].map((x) => x.src || x.href).filter((u) => u.startsWith(home))
  .map((u) => decodeURIComponent(new URL(u).pathname.slice(new URL(home).pathname.length))).map((at) => at.endsWith("/") || !at ? `${at}index.html` : at).filter((at) => text(dir, at) === null);
for (const [state, values] of [["policies open", OPEN], ["with the policies", FULL]]) {
  const at = { "GitHub Pages": [build("old", { ...SITES, moved: false }, values), OLD, `${OLD}about/`, OLD], www: [build("www", SITES, values), WWW, WWW, APP], "one address": [build("app", single, values), WWW, `${WWW}about/`, WWW] };
  for (const [name, [dir, home, about, signin]] of Object.entries(at)) {
    const page = doc(text(dir, "licenses/index.html"), `${home}licenses/`), gone = lost(dir, "licenses/index.html", home);
    check(`${name}, ${state}: every file and page it names is there, and it says its own address`, !gone.length && text(dir, "licenses/sbom.json") && page.querySelector("link[rel=canonical]").href === `${home}licenses/` && page.querySelector('meta[property="og:url"]').content === `${home}licenses/` && page.querySelector(".ab-brand").href === about && page.querySelector(".ab-signin").href === signin, gone.join(" "));
    const from = name === "www" ? "index.html" : "about/index.html";
    check(`${name}, ${state}: the page about Botdle leads to it`, link(dir, from).length === 1 && !lost(dir, from, home).length, lost(dir, from, home).join(" "));
  }
  const app = build("app", SITES, values), to = text(app, "_redirects").trim().split("\n").map((l) => l.split(" "));
  // As Cloudflare does: the first line that fits.
  const sent = (where) => to.find(([from]) => from.endsWith("/*") ? where.startsWith(from.slice(0, -1)) : from === where)?.[1];
  check(`app, ${state}: has a link and no page, and sends each address to the same one at www`, link(app, "index.html").length === 1 && !fs.existsSync(path.join(app, "licenses")) && ["/licenses", "/licenses/", "/licenses/x"].every((x) => sent(x) === `${WWW}licenses/`) && sent("/licenses/sbom.json") === `${WWW}licenses/sbom.json` && !files(app).some((f) => sent(`/${f}`)), to.join(" | "));
  const gone = build("old", moved, values);
  check(`the old address after the move, ${state}: sends people to the same page at www, and keeps the file`, text(gone, "licenses/index.html").includes(`<a id="go" href="${WWW}licenses/">`) && !lost(gone, "licenses/index.html", OLD).length && text(gone, "licenses/sbom.json"));
}
check("until the move, GitHub Pages gets the same as without a name", text(build("old", { ...SITES, moved: false }), "licenses/index.html") === html);

// ---- a repository of its own: something that is not written down stops it ----
const repo = path.join(tmp, "repo");
for (const dir of ["web", "scripts", "supabase/functions", "connector", "proxy", "docs/policies"]) fs.cpSync(path.join(root, dir), path.join(repo, dir), { recursive: true, filter: (f) => !/\/(tests|node_modules|\.\w+|__pycache__)$/.test(f) });
// All that comes with it: compared with a repository that has no such list.
const never = path.join(tmp, "never"), LINKS = [["index.html", `<p class="policies">${inApp[0]?.outerHTML}</p>`], ["about/index.html", onAbout[0]?.outerHTML]];
fs.cpSync(repo, never, { recursive: true }); fs.rmSync(path.join(never, "scripts/components"), { recursive: true });
const without = run(undefined, SITES, OPEN, never).out, unlike = [...new Set([...files(plain), ...files(without)])].filter((f) => text(plain, f) === null || text(without, f) === null || !fs.readFileSync(path.join(plain, f)).equals(fs.readFileSync(path.join(without, f)))).sort();
check("without a list all is as before; with it the page, what it needs, and a link on two pages are all that is new", unlike.join() === ["about/index.html", "index.html", "licenses/index.html", "licenses/sbom.json", "v81/licenses.css", "v81/licenses.js", "v81/licenses/sbom.json"].join()
  && LINKS.every(([f, a]) => text(plain, f) === text(without, f).replace("<!-- licenses -->", () => a)), unlike.join(" "));
const README = "web/vendor/README.md", table = text(repo, README), noHpke = table.replace(/^\| hpke .*\n/m, "");
check("the copy is as this one", text(run(undefined, SITES, OPEN, repo).out, "licenses/index.html") === html);
put(repo, { [README]: noHpke });
let r = run(undefined, SITES, OPEN, repo);
check("a package without its row in the table stops the build, by its name", noHpke !== table && r.status > 0 && /hpke/.test(r.stderr) && !/\n {4}at /.test(r.stderr) && !text(r.out, "index.html"), r.stderr);
put(repo, { [README]: table, "web/about/index.html": raw("about/index.html").replace("<!-- licenses -->", "") });
r = run(undefined, SITES, OPEN, repo);
check("a page of web/ that has lost its place for the link stops it", r.status > 0 && /about\/index\.html: <!-- licenses --> must be there once, not 0/.test(r.stderr), r.stderr);
put(repo, { "web/about/index.html": raw("about/index.html") });

// ---- publishing: what main has counts, not this checkout ----
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.com", GIT_COMMITTER_DATE: "2026-05-06T07:08:09+02:00" };
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8", stdio: "pipe" }).trim();
const bare = path.join(tmp, "remote.git"), online = path.join(tmp, "online"), head = () => { try { return git(bare, "rev-parse", "-q", "--verify", "refs/heads/gh-pages"); } catch { return ""; } };
let at = "";
const show = (f) => { // from a checkout of gh-pages as it is now
  // --no-local: asks git for it. Else it links the files on disk, also one that git, tidying up after a push, is still writing.
  if (head() !== at) { at = head(); fs.rmSync(online, { recursive: true, force: true }); git(tmp, "clone", "-q", "--no-local", "-b", "gh-pages", bare, online); }
  try { return fs.readFileSync(path.join(online, f)); } catch { return null; }
};
const server = http.createServer((req, res) => { const body = show(decodeURIComponent(new URL(req.url, "http://x").pathname.slice(1)) || "index.html"); res.writeHead(body ? 200 : 404).end(body ?? undefined); });
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const site = `http://127.0.0.1:${server.address().port}/`;
git(tmp, "init", "-q", "--bare", bare); git(repo, "init", "-q"); git(repo, "remote", "add", "origin", bare);
put(repo, { "scripts/sites.json": JSON.stringify({ ...SITES, moved: false, old: { url: site, branch: "gh-pages" } }), "docs/policies/values.json": OPEN });
const commit = () => { git(repo, "add", "-A", "-f"); git(repo, "commit", "-qm", "x"); git(repo, "push", "-q", "origin", "HEAD:refs/heads/main"); };
const publish = () => new Promise((done) => {
  const p = spawn(process.execPath, [path.join(repo, "scripts/publish-web.mjs"), "publish", site], { env: { ...env, PUBLISH_WAIT_SECONDS: "60" } });
  let said = "";
  for (const out of [p.stdout, p.stderr]) out.on("data", (x) => { said += x; });
  p.on("close", (status) => done({ status, said }));
});
commit();
put(repo, { [README]: noHpke, "scripts/licenses/page.html": "only here" }); // only in this checkout
r = await publish();
const time = JSON.parse(show("licenses/sbom.json") ?? "{}").metadata?.timestamp;
check("publish takes the list and the page from main, whatever this checkout has, and the time of main", r.status === 0 && String(show("licenses/index.html")).includes("<b>hpke</b>") && !String(show("licenses/index.html")).includes("only here") && String(show("licenses/index.html")).includes("../v81/licenses.css") && /href="licenses\/"/.test(String(show("index.html"))) && +new Date(time) === Date.UTC(2026, 4, 6, 5, 8, 9), `${time} ${r.said}`);
git(repo, "checkout", "-q", "--", "scripts/licenses");
commit();
const before = head();
r = await publish();
check("something on main that is not written down stops it by its name, and nothing changes", r.status > 0 && /hpke/.test(r.said) && /Nothing changed/.test(r.said) && head() === before, r.said);
git(repo, "rm", "-rq", "scripts/components");
commit();
git(repo, "checkout", "-q", "HEAD~1", "--", "scripts/components"); // only in this checkout
r = await publish();
check("a main that has no list is published as before, without the page and the links", r.status === 0 && !show("licenses/index.html") && !show("licenses/sbom.json") && !!show("v82/app.js") && String(show("index.html")).includes("<!-- licenses -->"), r.said);
server.close();

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
