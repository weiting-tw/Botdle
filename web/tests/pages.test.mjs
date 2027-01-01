// What search engines read at botdle.com: the page about Botdle in each language, robots.txt, sitemap.xml and the headers:
// scripts/pages.mjs and sites.mjs. How the two pages behave, in a browser: browser.mjs.
//   cd web/tests && npm install jsdom@25 && node pages.test.mjs        (needs git)
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { GUIDES, readGuides } from "../../scripts/guides.mjs";
import { addPages } from "../../scripts/pages.mjs";
import { NAMES, sample } from "../../scripts/policies.mjs";
import { prepare, readSites } from "../../scripts/sites.mjs";
import zh from "../locales/zh-Hant.js";
import en from "../locales/en.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../.."), web = path.join(root, "web");
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-pages-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
delete process.env.PUBLISH_NEWS; delete process.env.PUBLISH_POLICY_VALUES;
const put = (dir, all) => { for (const [f, text] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
const text = (dir, f) => fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "utf8") : null;
const LOCALES = { "zh-Hant": zh, en }, CJK = /[\u3000-\u9fff\uff00-\uffef]/;
const plain = (s) => s.replace(/\*\*|`/g, "");

// ---- what is built ----
const SITES = JSON.parse(fs.readFileSync(path.join(root, "scripts/sites.json"), "utf8")), { old: { url: OLD }, app: { url: APP }, www: { url: WWW } } = SITES;
const FULL = sample(fs.readFileSync(path.join(root, "docs/policies/values.json"), "utf8")), OPEN = JSON.stringify({ ...JSON.parse(FULL), checks: { x: { done: false, what: "still open" } } });
let n = 0;
function build(kind, { sites = SITES, values = OPEN } = {}) {
  const out = path.join(tmp, `out${++n}`);
  put(tmp, { [`values${n}.json`]: values, [`sites${n}.json`]: JSON.stringify(sites) });
  const r = spawnSync(process.execPath, [path.join(root, "scripts/publish-web.mjs"), "build", out, "81", kind], { encoding: "utf8", env: { ...process.env, PUBLISH_SITES: path.join(tmp, `sites${n}.json`), PUBLISH_POLICY_VALUES: path.join(tmp, `values${n}.json`) } });
  if (r.status !== 0) throw new Error(`build ${kind}: ${r.stderr}`);
  return out;
}
check("sites.json has it on", SITES.www.search === true);
SITES.www.search = true; // the rest is about what it does
const www = build("www"), AT = { en: WWW, "zh-Hant": `${WWW}zh-Hant/` }, FILE = { en: "index.html", "zh-Hant": "zh-Hant/index.html" };
const page = (dir, lang) => new JSDOM(text(dir, FILE[lang]), { url: AT[lang] }).window.document;
const fileOf = (url) => { const at = decodeURIComponent(new URL(url).pathname.slice(1)); return at.endsWith("/") || !at ? `${at}index.html` : at; };
const meta = (d, name) => [...d.querySelectorAll(`meta[name="${name}"], meta[property="${name}"]`)].map((m) => m.content).join("|");

// ---- each page, as it is sent: nothing here runs a script ----
for (const lang of ["en", "zh-Hant"]) {
  const d = page(www, lang), { text: T } = LOCALES[lang], marked = [...d.querySelectorAll("[data-i18n]")];
  const wrong = marked.filter((x) => x.textContent !== plain(T[x.dataset.i18n] ?? ""));
  check(`${lang}: every text is in the HTML as web/locales/ has it`, marked.length > 80 && !wrong.length, wrong.map((x) => `${x.dataset.i18n}: ${x.textContent}`).join("\n"));
  const h1 = d.querySelector("h1").textContent;
  check(`${lang}: the title reads well without its line break`, h1 === (lang === "en" ? "Send a message, your AI helpers do it" : "傳個訊息，AI 幫手就去做事"), h1);
  const note = d.querySelector('[data-i18n="about.hero.note"]');
  check(`${lang}: what is bold there is bold here`, note.querySelector("b").textContent === T["about.hero.note"].split("**")[1] && !note.textContent.includes("*"));
  const labels = [...d.querySelectorAll("[data-i18n-label]")];
  check(`${lang}: also what a screen reader says`, labels.length && labels.every((x) => x.getAttribute("aria-label") === T[x.dataset.i18nLabel]));
  const shot = d.querySelector("[data-shot]"), stuck = d.getElementById("stuck");
  check(`${lang}: and what the script puts in: the picture with its text, and the help for a bot that is stuck`, shot.src === `${WWW}about/shots/add-${lang}.webp` && shot.alt === T["about.shot.add"] && stuck.textContent === `${T["chain.stuck"].replace("{why}", T["fix.offline"])}botdle run --profile coder${T["chain.stuck.after"]}` && stuck.querySelector("code"), stuck.innerHTML);
  const picker = d.querySelector("select[data-lang]"), options = [...picker.options].map((o) => `${o.value}:${o.textContent}`).join();
  check(`${lang}: the picker has every language`, options === `:${T["lang.auto"]},zh-Hant:${zh.name},en:${en.name}` && picker.value === (lang === "en" ? "" : lang), options);
  picker.remove();
  for (const x of d.querySelectorAll("script:not([type='application/ld+json']), style")) x.remove();
  for (const x of d.body.querySelectorAll(`[lang]:not([lang="${lang}"])`)) x.remove(); // the links to the guides in the other language, shown only in that one: guides.test.mjs
  const all = `${d.body.textContent}\n${[...d.querySelectorAll("title, meta, [alt], [aria-label]")].map((x) => [x.textContent, x.content, x.getAttribute("alt"), x.getAttribute("aria-label")].join(" ")).join("\n")}`;
  const mixed = lang === "en" ? all.match(new RegExp(`.{0,20}${CJK.source}+`, "g")) : marked.map((x) => x.textContent).filter((s) => !CJK.test(s) && s === plain(en.text[marked.find((x) => x.textContent === s).dataset.i18n]));
  check(`${lang}: nothing is in the other language`, !mixed?.length, mixed?.join(" | "));
  check(`${lang}: says its language, and is the main address of itself`, d.documentElement.lang === lang && d.querySelectorAll("link[rel=canonical]").length === 1 && d.querySelector("link[rel=canonical]").href === AT[lang]);
  const links = [...d.querySelectorAll("link[rel=alternate][hreflang]")].map((l) => `${l.hreflang} ${l.href}`).sort().join();
  check(`${lang}: names both pages, itself too, and the one for all others`, links === [`en ${WWW}`, `x-default ${WWW}`, `zh-Hant ${AT["zh-Hant"]}`].join(), links);
  const title = plain(T["about.meta"]), lead = plain(T["about.hero.lead"]);
  check(`${lang}: title, description and link preview are in that language, each there once`, d.title === title && meta(d, "description") === lead && meta(d, "og:title") === title && meta(d, "og:description") === lead && meta(d, "og:type") === "website" && meta(d, "og:url") === AT[lang] && meta(d, "og:site_name") === "Botdle"
    && meta(d, "og:locale") === (lang === "en" ? "en_US" : "zh_TW") && meta(d, "og:locale:alternate") === (lang === "en" ? "zh_TW" : "en_US") && meta(d, "twitter:card") === "summary_large_image", [...d.querySelectorAll("meta")].map((m) => m.outerHTML).join("\n"));
  check(`${lang}: the picture of the preview is there`, text(www, fileOf(meta(d, "og:image"))) !== null && meta(d, "og:image").startsWith(WWW));
  // What programs are told can all be read by people.
  const json = [...d.querySelectorAll('script[type="application/ld+json"]')].map((x) => JSON.parse(x.textContent)), [site, about] = json[0]["@graph"];
  check(`${lang}: programs are told about the site and this page`, json.length === 1 && json[0]["@context"] === "https://schema.org" && site["@type"] === "WebSite" && site.url === WWW && about["@type"] === "FAQPage" && about.url === AT[lang] && about.inLanguage === lang && about.isPartOf["@id"] === site["@id"]);
  const keys = new Set(), said = [];
  JSON.stringify(json[0], (k, v) => { if (k && !/^\d+$/.test(k)) keys.add(k); if (["name", "description", "text"].includes(k)) said.push(v); return v; });
  const seen = `${d.title}\n${[...d.body.querySelectorAll("[data-i18n]")].map((x) => x.textContent).join("\n")}`, hidden = said.filter((s) => !seen.includes(s));
  check(`${lang}: ... only what can be read on the page`, said.length === 3 + 2 * about.mainEntity.length && !hidden.length, hidden.join("\n"));
  check(`${lang}: ... with every question of the page, and nothing of another kind, such as a rating or a price`, about.mainEntity.length === d.querySelectorAll("#faq details").length && [...keys].sort().join() === "@context,@graph,@id,@type,acceptedAnswer,description,inLanguage,isPartOf,mainEntity,name,text,url", [...keys].sort().join());
  const local = [...d.querySelectorAll("[src], [href]")].map((x) => x.src || x.href).filter((u) => u.startsWith(WWW)), code = [...text(www, FILE[lang]).matchAll(/from "([^"]+)"/g)].map((m) => new URL(m[1], AT[lang]).href);
  const lost = [...local, ...code].filter((u) => text(www, fileOf(u)) === null);
  check(`${lang}: every file and page it names is there`, local.length > 10 && code.length === 2 && !lost.length, lost.join(" "));
  const shots = /file = `([^`]*)`/.exec(text(www, FILE[lang]))[1].replace("${name}", "add");
  check(`${lang}: also the picture for the script, in both languages`, Object.keys(LOCALES).every((l) => text(www, fileOf(new URL(shots.replace("${lang}", l), AT[lang]))) !== null), shots);
  const signIn = [...d.querySelectorAll(".ab-signin, .ab-cta")].map((a) => a.href);
  check(`${lang}: signing in is at the app${lang === "en" ? "" : ", in the same language"}`, signIn.length === 3 && signIn.every((u) => u === (lang === "en" ? APP : `${APP}?lang=${lang}`)), signIn.join(" "));
}
{
  const [d, z] = [page(www, "en"), page(www, "zh-Hant")], early = d.querySelector('script[src$="/early.js"]');
  check("/ picks the language before it is drawn, and /zh-Hant/ never does", d.documentElement.dataset.words === "en" && early && !early.type && d.head.contains(early) && !("home" in d.documentElement.dataset) && !z.querySelector('script[src$="/early.js"]') && !("words" in z.documentElement.dataset) && new URL(z.documentElement.dataset.home, AT["zh-Hant"]).href === WWW);
  const names = (x) => [...x.querySelectorAll("script[src], link[rel=stylesheet]")].map((s) => new URL(s.src || s.href).pathname).filter((s) => !/early\.js$/.test(s)).join();
  check("nothing else is loaded that was not before, and nothing from elsewhere", names(d) === names(z) && names(d) === ["theme.js", "i18n.js", "style.css", "about/about.css"].map((f) => `/v81/${f}`).join(), names(d));
  // The colours and the words in between are those of web/about/index.html.
  const css = text(web, "about/about.css");
  check("the page waits for the words of the language picked, but not for ever", /\[data-words="en"\]:not\(\[lang="en"\]\) > \.ab \{ animation: ab-wait \d+s !important; \}/.test(css) && /@keyframes ab-wait \{ from, to \{ visibility: hidden; \} \}/.test(css));
}

// ---- what is on the map, and who may look ----
const map = (dir) => {
  const d = new JSDOM(text(dir, "sitemap.xml"), { contentType: "text/xml" }).window.document;
  return [...d.getElementsByTagName("url")].map((u) => ({ at: u.getElementsByTagName("loc")[0].textContent, links: [...u.getElementsByTagName("xhtml:link")].map((l) => `${l.getAttribute("hreflang")} ${l.getAttribute("href")}`).sort().join() }));
};
const online = (dir) => map(dir).every(({ at }) => text(dir, fileOf(at)) !== null && new JSDOM(text(dir, fileOf(at))).window.document.querySelector("link[rel=canonical]").href === at);
const places = (dir) => map(dir).map((u) => u.at).filter((u) => !/\/(guides|pricing)\//.test(u)).sort().join();
check("sitemap.xml has the pages that are online, by their main address, and no policy page while something is open", places(www) === [WWW, `${WWW}licenses/`, AT["zh-Hant"]].join() && online(www), places(www));
const pairs = map(www).filter((u) => u.links), asSaid = (u) => [...new JSDOM(text(www, fileOf(u.at))).window.document.querySelectorAll("link[rel=alternate][hreflang]")].map((l) => `${l.hreflang} ${l.href}`).sort().join();
check("and which two are one page in two languages, as the pages say it", pairs.length === 2 + 2 + (readGuides(root) ? 2 * GUIDES.length : 0) && pairs.every((u) => u.links === asSaid(u)) && pairs.filter((u) => u.links === [`en ${WWW}`, `x-default ${WWW}`, `zh-Hant ${AT["zh-Hant"]}`].join()).length === 2);
const filled = build("www", { values: FULL });
check("once the policy pages are online they are in it", places(filled) === [WWW, `${WWW}licenses/`, AT["zh-Hant"], ...NAMES.map((p) => `${WWW}${p}/`)].sort().join() && online(filled), places(filled));
const nav = page(filled, "zh-Hant").querySelector("footer nav.policies");
check("and the Chinese page has the links to them in Chinese", nav.getAttribute("aria-label") === zh.text["policy.label"] && nav.children.length === NAMES.length && [...nav.children].every((a) => a.textContent === zh.text[a.dataset.i18n] && text(filled, fileOf(a.href))), nav.outerHTML);
check("robots.txt lets everyone in and names the map", text(www, "robots.txt") === `User-agent: *\nAllow: /\n\nSitemap: ${WWW}sitemap.xml\n`);
const app = build("app"), moved = build("old", { sites: { ...SITES, moved: true } });
const rules = (dir) => Object.fromEntries(text(dir, "_headers").split(/\n(?=\/)/).map((r) => [r.split("\n")[0], r.trim().split("\n").slice(1).map((l) => l.trim())]));
const NOINDEX = "X-Robots-Tag: noindex", noindex = (dir) => Object.entries(rules(dir)).filter(([, r]) => r.includes(NOINDEX)).map(([at]) => at).join();
check("the app is not for search engines: the header says so for all of it, and no robots.txt keeps them from reading that", noindex(app) === "/*" && !["robots.txt", "sitemap.xml", "zh-Hant/index.html"].some((f) => text(app, f) !== null), noindex(app));
check("of www only the human check is not", noindex(www) === "/human-check,/human-check/*", noindex(www));
{
  const head = (f) => new JSDOM(text(moved, f), { url: OLD }).window.document, link = (f) => head(f).querySelector("link[rel=canonical]").href;
  check("the old address names the page about Botdle as its main one, and still sends people to the app", link("index.html") === WWW && link("about/index.html") === WWW && link("licenses/index.html") === `${WWW}licenses/` && head("index.html").getElementById("go").href === APP && !meta(head("index.html"), "robots"));
  check("the app that is left there is not for search engines", meta(head("old.html"), "robots") === "noindex" && !["robots.txt", "sitemap.xml", "zh-Hant/index.html"].some((f) => text(moved, f) !== null));
}

// ---- switched off ----
for (const [name, more] of [["false", { search: false }], ["not there", { search: undefined }]]) {
  const sites = { ...SITES, www: { ...SITES.www, ...more } }, off = build("www", { sites }), html = text(off, "index.html");
  check(`search ${name}: www has the page as it is in web/, for the browser to fill in`, !["robots.txt", "sitemap.xml", "zh-Hant/index.html"].some((f) => text(off, f) !== null) && /<html>/.test(html) && !/early\.js|hreflang|canonical|ld\+json/.test(html) && page(off, "en").querySelector("h1").textContent === "" && CJK.test(meta(page(off, "en"), "description")));
  const gone = build("old", { sites: { ...sites, moved: true } });
  const appOff = build("app", { sites }), all = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort(), unlike = all(app).filter((f) => text(app, f) !== text(appOff, f));
  check(`search ${name}: of the app only the header is different, so a link to it looks the same where it is shared`, unlike.join() === "_headers" && all(app).join() === all(appOff).join(), unlike.join(" "));
  check(`search ${name}: the app and the old address are as before`, !noindex(appOff) && !noindex(off) && text(gone, "index.html").includes(`rel="canonical" href="${APP}"`) && !/noindex/.test(text(gone, "old.html")));
}
const thrown = async (f) => { try { await f(); return ""; } catch (e) { return e.message; } };
check("search is true or false, nothing else", /www\.search must be/.test(await thrown(() => readSites(JSON.stringify({ ...SITES, www: { ...SITES.www, search: "yes" } })))) && readSites(JSON.stringify(SITES)).www.search);

// ---- what can't be filled in stops it ----
const ready = path.join(tmp, "ready");
for (const f of ["about", "locales", "icons", "app.js", "llms.txt", "oauth", "human-check"]) fs.cpSync(path.join(web, f), path.join(ready, f), { recursive: true });
prepare(ready, SITES, "www");
const tried = (file, change) => thrown(async () => {
  const dir = path.join(tmp, `try${++n}`);
  fs.cpSync(ready, dir, { recursive: true });
  const before = text(dir, file), after = change(before);
  if (after === before) throw new Error("nothing was changed");
  put(dir, { [file]: after });
  await addPages(dir, SITES);
});
check("as it is, it goes through", await tried("index.html", (s) => `${s}\n`) === "");
for (const [what, file, change, says] of [
  ["a text that one language lacks", "locales/zh-Hant.js", (s) => s.replace(/^ {4}"about\.end\.title".*\n/m, ""), /in zh-Hant: there is no text "about\.end\.title"/],
  ["a text that no language has", "index.html", (s) => s.replace('data-i18n="about.end.title"', 'data-i18n="about.nowhere"'), /no text "about\.nowhere"/],
  ["an empty text", "locales/en.js", (s) => s.replace(/^( {4}"about\.end\.title": )".*?"/m, '$1" "'), /in en: there is no text "about\.end\.title"/],
  ["a label without a text", "index.html", (s) => s.replace('data-i18n-label="lang.label"', 'data-i18n-label="lang.nowhere"'), /no text "lang\.nowhere"/],
  ["a text with a value that nobody gives", "locales/en.js", (s) => s.replace('"about.end.title": "', '"about.end.title": "{n} '), /"about\.end\.title" has no value for \{n\}/],
  ["an element that has more than text in it", "index.html", (s) => s.replace('data-i18n="about.end.title">', 'data-i18n="about.end.title"><br>'), /can't be filled/],
  ["a picture without a text", "index.html", (s) => s.replace('data-shot="add"', 'data-shot="other"'), /"other" is not in SHOTS/],
  ["a page without its lines for previews", "index.html", (s) => s.replace("<!-- Read by link previews", "<!-- "), /must be there once, not 0/],
  ["a line for previews that is not known here", "index.html", (s) => s.replace("<meta name=\"twitter:card\"", '<meta property="og:video" content="x">\n$&'), /other lines than known here/],
  ["a page that says a language by itself", "index.html", (s) => s.replace("<html>", '<html lang="en">'), /<html> must be there once/],
  ["another way to sign in", "index.html", (s) => s.replace(`data-signin href="${APP}"`, 'data-signin href="https://example.com/"'), /somewhere else than to the app/],
]) { const said = await tried(file, change); check(`it stops at ${what}`, says.test(said), said || "it went through"); }
check("and at a language that it does not know", /knows .* has .*fr/.test(await thrown(async () => { const dir = path.join(tmp, "french"); fs.cpSync(ready, dir, { recursive: true }); put(dir, { "locales/fr.js": "export default {}" }); await addPages(dir, SITES); })));

// ---- a text may have any sign in it, and stays a text ----
{
  const ODD = '</script><script>odd()</script><img src="odd"> "two" \'one\' a < b & c &lt; $& $1 $$', KEYS = ["about.meta", "about.hero.lead", "about.faq.new", "about.faq.new.text", "about.end.title", "about.shot.add", "lang.label", "lang.auto", "fix.offline"];
  const made = async (name, texts) => {
    const dir = path.join(tmp, name);
    fs.cpSync(ready, dir, { recursive: true });
    for (const lang of ["zh-Hant", "en"]) put(dir, { [`locales/${lang}.js`]: `${text(dir, `locales/${lang}.js`).replace("export default", "const it =")}\nObject.assign(it.text, ${JSON.stringify(texts)});\nexport default it;\n` });
    await addPages(dir, SITES);
    return dir;
  };
  const was = await made("plain", {}), odd = await made("odd", Object.fromEntries(KEYS.map((k) => [k, ODD])));
  for (const lang of ["en", "zh-Hant"]) {
    const [a, b] = [was, odd].map((dir) => page(dir, lang)), many = (d) => ["script", "img", "*"].map((s) => d.querySelectorAll(s).length).join();
    check(`${lang}: a text with tags in it adds no script, no picture, nothing`, many(a) === many(b) && !b.querySelector('[src="odd"]'), `${many(a)} ${many(b)}`);
    const said = { title: b.title, description: meta(b, "description"), "og:title": meta(b, "og:title"), "og:description": meta(b, "og:description"), text: b.querySelector('[data-i18n="about.end.title"]').textContent, label: b.querySelector("[data-i18n-label]").getAttribute("aria-label"), picture: b.querySelector("[data-shot]").alt, picker: b.querySelector("select[data-lang]").options[0].textContent };
    const other = Object.entries(said).filter(([, s]) => s !== ODD);
    check(`${lang}: and is read as it was written, in attributes too`, !other.length && b.getElementById("stuck").textContent.includes(ODD), JSON.stringify(other));
    let it; try { it = JSON.parse(b.querySelector('script[type="application/ld+json"]').textContent)["@graph"][1]; } catch (e) { it = { name: e.message }; }
    check(`${lang}: also by programs`, [it.name, it.description, it.mainEntity?.[0].name, it.mainEntity?.[0].acceptedAnswer.text].every((s) => s === ODD), JSON.stringify(it).slice(0, 300));
  }
}

// ---- publishing: what Cloudflare puts before robots.txt, and what goes when it is switched off ----
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.com" };
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8", stdio: "pipe" }).trim();
const bare = path.join(tmp, "remote.git"), clone = path.join(tmp, "clone");
const show = (f, branch = "site-www") => { try { return execFileSync("git", ["-C", bare, "show", `${branch}:${f}`], { env, stdio: "pipe" }); } catch { return null; } };
let robots = (ours) => Buffer.concat([Buffer.from("# Content signals\nUser-agent: *\nContent-Signal: search=yes\n\n"), ours]);
const tags = { app: "noindex", www: "" }; // what the two say to search engines
const server = http.createServer((req, res) => {
  const [, kind, name] = /^\/(app|www)\/(.*)$/.exec(decodeURIComponent(new URL(req.url, "http://x").pathname)) ?? [], file = name || "index.html", body = kind && show(file, `site-${kind}`);
  res.writeHead(body ? 200 : 404, tags[kind] ? { "X-Robots-Tag": tags[kind] } : {}).end(body ? (file === "robots.txt" ? robots(body) : body) : undefined);
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const site = `http://127.0.0.1:${server.address().port}/www/`, appSite = site.replace("/www/", "/app/");
git(tmp, "init", "-q", "--bare", bare); git(tmp, "init", "-q", clone); git(clone, "remote", "add", "origin", bare);
fs.cpSync(path.join(root, "scripts"), path.join(clone, "scripts"), { recursive: true, filter: (f) => f !== path.join(root, "scripts/components") }); // without the page of licenses: licenses.test.mjs
fs.cpSync(ready, path.join(clone, "web"), { recursive: true, filter: (f) => !f.startsWith(path.join(ready, "human-check")) });
fs.rmSync(path.join(clone, "web/index.html"));
put(clone, { "web/about/index.html": text(web, "about/index.html"), ...Object.fromEntries(["theme.js", "early.js", "i18n.js", "faces.js", "style.css"].map((f) => [`web/${f}`, ""])), "web/oauth/consent/index.html": "consent", "web/index.html": "<html><head></head>the app</html>" });
const here = (search) => put(clone, { "scripts/sites.json": JSON.stringify({ moved: true, old: { url: "https://old.example/", branch: "gh-pages" }, app: { url: appSite, branch: "site-app", worker: "a" }, www: { url: site, branch: "site-www", worker: "w", search } }) });
const commit = () => { git(clone, "add", "-A"); git(clone, "commit", "-qm", "x"); git(clone, "push", "-q", "origin", "HEAD:refs/heads/main"); };
const publish = (seconds = 20, to = site) => new Promise((done) => {
  const p = spawn(process.execPath, [path.join(clone, "scripts/publish-web.mjs"), "publish", to], { env: { ...env, PUBLISH_WAIT_SECONDS: String(seconds) } });
  let said = "";
  for (const out of [p.stdout, p.stderr]) out.on("data", (d) => { said += d; });
  p.on("close", (status) => done({ status, said }));
});
here(true); commit();
await publish(); // makes the branch
let r = await publish();
check("publishing goes through with lines of Cloudflare before ours in robots.txt", r.status === 0 && /Published version 82/.test(r.said) && show("robots.txt")?.includes(`Sitemap: ${site}sitemap.xml`) && show("zh-Hant/index.html")?.includes("../v82/i18n.js") && show("pricing/index.html")?.includes("../v82/pricing.css") && show("zh-Hant/pricing/index.html") && show("sitemap.xml"), r.said);
const AI = "User-agent: GPTBot\nUser-agent: Google-Extended\nDisallow: /\n\nUser-agent: *\nDisallow: /private/\nAllow: /\n\n";
robots = (ours) => Buffer.concat([Buffer.from(AI), ours]);
r = await publish();
check("nor do lines that keep only AI crawlers away stop it", r.status === 0, r.said);
for (const [what, change] of [["others in place of ours", () => Buffer.from("User-agent: *\nDisallow: /\n")], ["ours behind something in the same line", (ours) => Buffer.concat([Buffer.from("# "), ours])], ["lines after ours", (ours) => Buffer.concat([ours, Buffer.from("User-agent: *\nDisallow: /\n")])]]) {
  robots = change; r = await publish(1);
  check(`but not with ${what}`, r.status > 0 && /such as robots\.txt/.test(r.said), r.said);
}
for (const lines of ["User-agent: *\nDisallow: /\n\n", "user-agent: GPTBot\r\nUser-Agent: Googlebot # search\r\nCrawl-delay: 1\r\ndisallow: /*\r\n"]) {
  robots = (ours) => Buffer.concat([Buffer.from(lines), ours]); r = await publish();
  check(`lines before ours that keep search engines away stop it, and are shown: ${JSON.stringify(lines)}`, r.status > 0 && /keeps search engines away/.test(r.said) && r.said.includes(lines.trim()), r.said);
}
robots = (ours) => ours;
tags.www = "noindex"; r = await publish(1);
check("botdle.com must not tell search engines to leave it out", r.status > 0 && /must not tell search engines to leave it out, and does: "noindex"/.test(r.said), r.said);
tags.www = "";
await publish(20, appSite); // makes the branch
r = await publish(20, appSite);
check("the app must, and does", r.status === 0 && /Published version 82/.test(r.said), r.said);
tags.app = ""; r = await publish(1, appSite);
check("and when it doesn't, publishing says so", r.status > 0 && /must tell search engines to leave it out .* and doesn't/.test(r.said), r.said);
const locale = text(clone, "web/locales/en.js"), before = git(bare, "rev-parse", "site-www");
put(clone, { "web/locales/en.js": locale.replace(/^ {4}"about\.meta".*\n/m, "") }); commit();
r = await publish();
check("a text that is missing stops it, and nothing changes", r.status > 0 && /in en: there is no text "about\.meta"/.test(r.said) && /Nothing changed/.test(r.said) && git(bare, "rev-parse", "site-www") === before, r.said);
put(clone, { "web/locales/en.js": locale }); here(false); commit();
r = await publish();
check("switched off, the next one takes the pages and files away again", r.status === 0 && !["robots.txt", "sitemap.xml", "zh-Hant/index.html", "pricing/index.html", "zh-Hant/pricing/index.html"].some(show) && show("index.html")?.includes("<html>") && show("v82/i18n.js"), r.said);
server.close();

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
