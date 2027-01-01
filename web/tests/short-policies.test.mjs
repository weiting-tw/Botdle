// The short privacy policy and terms at botdle.com, made from docs/policies/short/: scripts/short-policies.mjs, and that
// nothing of them goes online while a value is missing. How they look, in a browser: browser.mjs.
//   cd web/tests && npm install jsdom@25 && node short-policies.test.mjs        (needs git)
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { LEFT, NAMES, pending, sample } from "../../scripts/policies.mjs";
import { SHORT, pendingShort, readShort, sampleShort } from "../../scripts/short-policies.mjs";
import zh from "../locales/zh-Hant.js";
import en from "../locales/en.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../.."), results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-short-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
delete process.env.PUBLISH_NEWS; delete process.env.PUBLISH_POLICY_VALUES;
const put = (dir, all) => { for (const [f, text] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
const text = (dir, f) => fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "utf8") : null;
const files = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort();
const unlike = (a, b) => [...new Set([...files(a), ...files(b)])].filter((f) => text(a, f) === null || text(b, f) === null || !fs.readFileSync(path.join(a, f)).equals(fs.readFileSync(path.join(b, f)))).sort();
const thrown = (f) => { try { f(); return ""; } catch (e) { return e.message; } };
const LOCALES = { en, "zh-Hant": zh }, LANGS = Object.keys(LOCALES), CJK = /[\u3000-\u9fff\uff00-\uffef]/;

// ---- the values: made up here, and with the long ones open, whatever values.json says today ----
const NOW = text(root, "docs/policies/values.json"), long = (values, change) => { const all = JSON.parse(values); change(all); return JSON.stringify(all); };
const READY = sampleShort(long(NOW, (all) => { all.checks.open = { done: false, what: "still open" }; for (const v of Object.values(all.short.values)) v.value = null; }));
const without = (key, change) => long(READY, (all) => change(all.short.values[key]));
const BOTH = JSON.stringify({ ...JSON.parse(sample(NOW)), short: JSON.parse(READY).short }), KEYS = Object.keys(JSON.parse(READY).short.values);
check("the short ones wait for who runs Botdle, how to reach them and the day they start", KEYS.join() === "operatorName,contactEmail,effectiveDate" && !pendingShort(READY).length, pendingShort(READY));
check("what they wait for doesn't hold back the long ones, and theirs not these", pending(READY).length && !pending(BOTH).length && !pending(long(BOTH, (all) => { all.short.values.contactEmail.value = null; })).length);

// ---- what is built ----
const SITES = JSON.parse(text(root, "scripts/sites.json")), { app: { url: APP }, www: { url: WWW } } = SITES;
SITES.www.search = true;
let n = 0;
function build(kind, values, sites = SITES) {
  const out = path.join(tmp, `out${++n}`);
  put(tmp, { [`values${n}.json`]: values, [`sites${n}.json`]: JSON.stringify(sites) });
  const r = spawnSync(process.execPath, [path.join(root, "scripts/publish-web.mjs"), "build", out, "81", kind], { encoding: "utf8", env: { ...process.env, PUBLISH_SITES: path.join(tmp, `sites${n}.json`), PUBLISH_POLICY_VALUES: path.join(tmp, `values${n}.json`) } });
  if (r.status !== 0) throw new Error(`build ${kind}: ${r.stderr}`);
  return out;
}
const PAGES = SHORT.flatMap((name) => [`${name}/index.html`, `zh-Hant/${name}/index.html`]).sort();
const at = (name, lang) => `${WWW}${lang === "en" ? "" : `${lang}/`}${name}/`, front = (lang) => lang === "en" ? WWW : `${WWW}${lang}/`;
const fileOf = (url) => { const f = decodeURIComponent(new URL(url).pathname.slice(1)); return f.endsWith("/") || !f ? `${f}index.html` : f; };
const navs = (html) => [...new JSDOM(html, { url: WWW }).window.document.querySelectorAll("nav.policies")];
const never = long(READY, (all) => { delete all.short; });
const ways = [["no value", (v) => { v.value = null; }], ["an empty one", (v) => { v.value = " "; }], ["one language only", (v) => { v.value = { en: "x" }; }], ["pending", (v) => { v.pending = "why"; }]];
for (const key of KEYS) check(`${key} alone keeps them back: ${ways.map(([w]) => w).join(", ")}`, ways.every(([, change]) => pendingShort(without(key, change)).join().startsWith(`${key}: `) && readShort(root, without(key, change)) === null));
const bare = Object.fromEntries(["www", "app", "old"].map((kind) => [kind, build(kind, never)]));
for (const key of KEYS) for (const kind of ["www", "app", "old"]) {
  const off = build(kind, without(key, (v) => { v.value = null; }));
  check(`${kind}, without ${key}: byte for byte as if there were none: no page, no link, not on the map`, !unlike(off, bare[kind]).length && !PAGES.some((f) => text(off, f) !== null), unlike(off, bare[kind]).join(" "));
}
const www = build("www", READY), app = build("app", READY), old = build("old", READY);
check("filled in: the four pages, their style, and the links on the two pages about Botdle and the map are all that is new", unlike(www, bare.www).join() === [...PAGES, "index.html", "sitemap.xml", "v81/policies.css", "zh-Hant/index.html"].sort().join(), unlike(www, bare.www).join(" "));
check("in the app and at the old address only the links are", unlike(app, bare.app).join() === "index.html" && unlike(old, bare.old).join() === "old.html", `${unlike(app, bare.app)} ${unlike(old, bare.old)}`);
const switched = { ...SITES, www: { ...SITES.www, search: false } };
check("with search switched off there are no pages in one language, so none of it", ["www", "app"].every((kind) => !unlike(build(kind, READY, switched), build(kind, never, switched)).length));
// The two kinds of page have the same addresses.
const full = build("www", BOTH), onlyFull = build("www", sample(NOW));
check("once the long ones are ready, they alone are there, as if there were no short ones", !unlike(full, onlyFull).length && !text(full, "zh-Hant/privacy/index.html") && NAMES.every((p) => text(full, `${p}/index.html`)?.includes('<article lang="zh-Hant">')) && !unlike(build("app", BOTH), build("app", sample(NOW))).length, unlike(full, onlyFull).join(" "));

// ---- the links ----
const wanted = (lang, base) => `${lang} ${LOCALES[lang].text["policy.label"]}: ${SHORT.map((name) => `${base}${name}/ ${LOCALES[lang].text[`policy.${name}`]}`).join("|")}`;
const said = (nav) => `${nav.lang} ${nav.getAttribute("aria-label")}: ${[...nav.children].map((a) => `${a.getAttribute("href")} ${a.textContent}`).join("|")}`;
check("the page about Botdle has them in both languages, the Chinese one in Chinese", navs(text(www, "index.html")).map(said).join() === [wanted("en", ""), wanted("zh-Hant", "zh-Hant/")].sort().reverse().join() && navs(text(www, "zh-Hant/index.html")).map(said).join() === wanted("zh-Hant", ""), navs(text(www, "index.html")).map(said).join("\n"));
for (const [name, html] of [["the app", text(app, "index.html")], ["the app that is left at the old address", text(old, "old.html")]]) {
  const d = new JSDOM(html, { url: APP }).window.document, of = (where) => [...d.querySelectorAll(`${where} nav.policies`)];
  check(`${name}: at the sign-in and in the settings, each language to its own page`, ["#login-card", "#set-help"].every((where) => of(where).map(said).sort().join() === LANGS.map((lang) => wanted(lang, front(lang))).sort().join()), of("#login-card").map(said).join("\n"));
  check(`${name}: in the settings they open beside it`, [...d.querySelectorAll("#set-help nav.policies a")].every((a) => a.target === "_blank" && a.rel === "noopener"));
}
check("of the links in both languages only those of the one picked are shown", text(root, "web/style.css").includes('html[lang="en"] .policies[lang="zh-Hant"], html[lang="zh-Hant"] .policies[lang="en"] { display: none; }'));

// ---- each page ----
const page = (url) => new JSDOM(text(www, fileOf(url)), { url }).window.document;
const made = JSON.parse(READY).short.values, shape = {};
for (const name of SHORT) for (const lang of LANGS) {
  const d = page(at(name, lang)), T = LOCALES[lang].text, other = LANGS.find((l) => l !== lang), says = (what, ok, extra) => check(`${name}, ${lang}: ${what}`, ok, extra);
  const meta = (k) => [...d.querySelectorAll(`meta[name="${k}"], meta[property="${k}"]`)].map((m) => m.content).join("|"), h1 = d.querySelectorAll("h1");
  says("no mark of something still to be filled in is left", !LEFT.test(text(www, fileOf(at(name, lang)))) && !/\*\*|\]\(/.test(d.body.textContent));
  says("its language, its title and one first heading, as its link calls it", d.documentElement.lang === lang && h1.length === 1 && h1[0].textContent === T[`policy.${name}`] && d.title === `${h1[0].textContent} · Botdle`, d.title);
  const links = [...d.querySelectorAll("link[rel=alternate][hreflang]")].map((l) => `${l.hreflang} ${l.href}`).sort().join();
  says("it is the main address of itself, and names both languages and the one for all others", d.querySelectorAll("link[rel=canonical]").length === 1 && d.querySelector("link[rel=canonical]").href === at(name, lang) && meta("og:url") === at(name, lang) && links === [`en ${at(name, "en")}`, `x-default ${at(name, "en")}`, `zh-Hant ${at(name, "zh-Hant")}`].join(), links);
  says("it is on the map", text(www, "sitemap.xml").includes(`<loc>${at(name, lang)}</loc>`));
  const there = [...d.querySelectorAll("[src], [href]")].map((x) => x.src || x.href).filter((u) => u.startsWith(WWW)), lost = there.filter((u) => text(www, fileOf(u)) === null);
  says("everything it names is there", there.length > 10 && !lost.length, lost.join(" "));
  const inside = [...d.querySelectorAll("a[href]")].filter((a) => a.href.startsWith(WWW) && !a.matches(".gu-lang")).map((a) => a.href), to = d.querySelector(".gu-lang");
  says("its links stay in the language, and one leads to the same page in the other", inside.length > 3 && inside.every((u) => [front(lang), ...SHORT.map((p) => at(p, lang))].includes(u)) && to.href === at(name, other) && to.lang === other && d.querySelector(".ab-signin").href === `${APP}?lang=${lang}`, inside.join(" "));
  const code = [...d.querySelectorAll("script:not([type='application/ld+json']), link[rel=stylesheet]")].map((x) => new URL(x.src || x.href).pathname).join();
  says("it runs nothing but what picks the colours, and loads nothing from elsewhere", code === ["theme.js", "style.css", "about/about.css", "policies.css"].map((f) => `/v81/${f}`).join() && [...d.querySelectorAll("script, img, link[rel=stylesheet]")].every((x) => !(x.src || x.href) || (x.src || x.href).startsWith(WWW)), code);
  const article = d.querySelector("article"), value = (key) => typeof made[key].value === "string" ? made[key].value : made[key].value[lang];
  says("who runs Botdle, the day, and a link to write to", article.textContent.includes(value("operatorName")) && article.textContent.includes(lang === "en" ? "January 31, 2027" : "2027 年 1 月 31 日") && article.querySelector(`a[href="mailto:${value("contactEmail")}"]`));
  says("the headings are in order", [...article.querySelectorAll("h1, h2, h3")].every((h, i, all) => !i || h.localName[1] - all[i - 1].localName[1] <= 1) && new Set([...d.querySelectorAll("[id]")].map((x) => x.id)).size === d.querySelectorAll("[id]").length);
  shape[lang] = [...article.querySelectorAll("h1, h2, h3, p, ul, ol, li")].map((x) => x.localName + (x.id ? `#${x.id}` : ""));
  for (const x of d.querySelectorAll(".gu-lang, script")) x.remove();
  says("nothing is in the other language", lang === "en" ? !CJK.test(d.body.textContent) : [...article.querySelectorAll("h1, h2, p, li")].every((x) => CJK.test(x.textContent)));
  // About 450 Chinese characters or 230 words in a minute. Kept short on purpose: take a sentence out before raising this.
  const most = name === "privacy" ? 2 : 1.5;
  const long = lang === "en" ? article.textContent.match(/[\w’'-]+/g).length / 230 : article.textContent.replace(/\s/g, "").length / 450;
  says(`it can be read in ${most} minutes`, long <= most, long.toFixed(3));
  if (shape.en && shape["zh-Hant"]) { check(`${name}: both languages have the same headings, paragraphs and lists`, shape.en.join() === shape["zh-Hant"].join(), `${shape.en}\n${shape["zh-Hant"]}`); delete shape.en; delete shape["zh-Hant"]; }
}

// ---- what is wrong in a text or a value stops publishing ----
const tried = (file, change, values = READY) => { const r = path.join(tmp, `try${++n}`); fs.cpSync(path.join(root, "docs/policies/short"), path.join(r, "docs/policies/short"), { recursive: true }); if (file) put(r, { [`docs/policies/short/${file}`]: change(text(r, `docs/policies/short/${file}`)) }); return thrown(() => readShort(r, values)?.value("effectiveDate", "en")); };
check("as they are, they go through", tried() === "");
check("it stops at a heading that only one language has", /privacy: .*same headings/.test(tried("privacy.en.md", (s) => `${s}\n## One more <!-- #more -->\n\nText.\n`)));
check("and at a text without a description", /terms\.en\.md: the second line must be/.test(tried("terms.en.md", (s) => s.replace(/^<!-- description.*\n/m, ""))));
check("and at a day or an address that is none", /effectiveDate must be a day/.test(tried(null, null, without("effectiveDate", (v) => { v.value = "31 January"; }))) && /contactEmail must be/.test(tried(null, null, without("contactEmail", (v) => { v.value = "here"; }))));
const cli = (values, ...args) => { const r = path.join(tmp, `cli${++n}`); fs.cpSync(path.join(root, "scripts"), path.join(r, "scripts"), { recursive: true }); put(r, { "docs/policies/values.json": values }); return spawnSync(process.execPath, [path.join(r, "scripts/short-policies.mjs"), ...args], { encoding: "utf8" }); };
const open = cli(without("contactEmail", (v) => { v.value = null; })), done = cli(READY);
check("node scripts/short-policies.mjs names what is open, and exits with 0 once nothing is", open.status === 1 && /\(1\)/.test(open.stdout) && open.stdout.includes("contactEmail: ") && done.status === 0, open.stdout + open.stderr + done.stdout + done.stderr);
check("its sample fills in the short ones alone", (() => { const s = cli(without("contactEmail", (v) => { v.value = null; }), "sample").stdout; return !pendingShort(s).length && pending(s).length === pending(READY).length; })());

// ---- publishing: what main has counts ----
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.com" };
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8", stdio: "pipe" }).trim();
const remote = path.join(tmp, "remote.git"), clone = path.join(tmp, "clone"), show = (f) => { try { return execFileSync("git", ["-C", remote, "show", `site-www:${f}`], { env, stdio: "pipe" }); } catch { return null; } };
const server = http.createServer((req, res) => { const body = show(decodeURIComponent(new URL(req.url, "http://x").pathname.slice(5)).replace(/^$|\/$/, "$&index.html")); res.writeHead(body ? 200 : 404).end(body ?? undefined); });
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const site = `http://127.0.0.1:${server.address().port}/www/`;
git(tmp, "init", "-q", "--bare", remote); git(tmp, "init", "-q", clone); git(clone, "remote", "add", "origin", remote);
fs.cpSync(path.join(root, "scripts"), path.join(clone, "scripts"), { recursive: true, filter: (f) => f !== path.join(root, "scripts/components") }); // without the page of licenses: licenses.test.mjs
for (const f of ["docs/policies", "web/about", "web/locales", "web/icons"]) fs.cpSync(path.join(root, f), path.join(clone, f), { recursive: true }); // and without the guides, which they must not need
const OPEN = without("operatorName", (v) => { v.value = null; });
put(clone, { ...Object.fromEntries(["theme.js", "early.js", "i18n.js", "faces.js", "style.css"].map((f) => [`web/${f}`, ""])), "web/app.js": text(root, "web/app.js"), "web/llms.txt": text(root, "web/llms.txt"), "web/index.html": text(root, "web/index.html"), "web/oauth/consent/index.html": "consent", "docs/policies/values.json": OPEN,
  "scripts/sites.json": JSON.stringify({ moved: true, old: { url: "https://old.example/", branch: "gh-pages" }, app: { url: "https://app.example/", branch: "site-app", worker: "a" }, www: { url: site, branch: "site-www", worker: "w", search: true } }) });
const commit = () => { git(clone, "add", "-A"); git(clone, "commit", "-qm", "x"); git(clone, "push", "-q", "origin", "HEAD:refs/heads/main"); };
put(tmp, { "filled.json": READY });
const publish = () => new Promise((end) => {
  const p = spawn(process.execPath, [path.join(clone, "scripts/publish-web.mjs"), "publish", site], { env: { ...env, PUBLISH_WAIT_SECONDS: "20", PUBLISH_POLICY_VALUES: path.join(tmp, "filled.json") } });
  let all = "";
  for (const out of [p.stdout, p.stderr]) out.on("data", (d) => { all += d; });
  p.on("close", (status) => end({ status, said: all }));
});
const online = () => PAGES.filter((f) => show(f)), linked = () => /class="policies"/.test(show("index.html")) || show("sitemap.xml").includes("/privacy/");
commit(); await publish(); // makes the branch
put(clone, { "docs/policies/values.json": READY }); // only in this checkout
let r = await publish();
check("publish leaves them out while main has a value open, whatever this checkout says", r.status === 0 && !online().length && !linked(), r.said);
commit(); r = await publish();
check("once main has all of them, the four pages are online with the links", r.status === 0 && online().length === 4 && linked() && show("privacy/index.html").includes("../v83/policies.css"), `${r.said}\n${online()}`);
put(clone, { "docs/policies/values.json": OPEN }); commit(); r = await publish();
check("a value open again: the pages and the links are gone", r.status === 0 && !online().length && !linked(), `${r.said}\n${online()}`);
server.close();

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
