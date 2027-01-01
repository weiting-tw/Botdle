// The guides at botdle.com, made from docs/guides/: scripts/guides.mjs, and that what they say about the app is so.
// How they look, in a browser: browser.mjs.
//   cd web/tests && npm install jsdom@25 && node guides.test.mjs        (needs git)
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { GUIDES, addGuides, readGuides } from "../../scripts/guides.mjs";
import zh from "../locales/zh-Hant.js";
import en from "../locales/en.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../.."), web = path.join(root, "web");
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-guides-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
delete process.env.PUBLISH_NEWS; delete process.env.PUBLISH_POLICY_VALUES;
const put = (dir, all) => { for (const [f, text] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
const text = (dir, f) => fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "utf8") : null;
const files = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile());
const LOCALES = { en, "zh-Hant": zh }, LANGS = Object.keys(LOCALES), CJK = /[\u3000-\u9fff\uff00-\uffef]/;

// ---- the pages, as they are sent ----
const SITES = JSON.parse(text(root, "scripts/sites.json")), { app: { url: APP }, www: { url: WWW } } = SITES;
SITES.www.search = true;
let n = 0;
function build(kind, sites = SITES) {
  const out = path.join(tmp, `out${++n}`);
  put(tmp, { [`sites${n}.json`]: JSON.stringify(sites) });
  const r = spawnSync(process.execPath, [path.join(root, "scripts/publish-web.mjs"), "build", out, "81", kind], { encoding: "utf8", env: { ...process.env, PUBLISH_SITES: path.join(tmp, `sites${n}.json`) } });
  if (r.status !== 0) throw new Error(`build ${kind}: ${r.stderr}`);
  return out;
}
const www = build("www"), at = (name, lang) => `${WWW}${lang === "en" ? "" : `${lang}/`}guides/${name}/`, front = (lang) => lang === "en" ? WWW : `${WWW}${lang}/`;
const fileOf = (url) => { const f = decodeURIComponent(new URL(url).pathname.slice(1)); return f.endsWith("/") || !f ? `${f}index.html` : f; };
const page = (url) => new JSDOM(text(www, fileOf(url)), { url }).window.document;
const source = (name, lang) => text(root, `docs/guides/${name}.${lang}.md`);
const titleOf = (name, lang) => /^# (.+)$/m.exec(source(name, lang))[1];
for (const lang of LANGS) for (const name of GUIDES) {
  const d = page(at(name, lang)), T = LOCALES[lang].text, other = LANGS.find((l) => l !== lang), says = (what, ok, extra) => check(`${name}, ${lang}: ${what}`, ok, extra);
  const meta = (k) => [...d.querySelectorAll(`meta[name="${k}"], meta[property="${k}"]`)].map((m) => m.content).join("|");
  const title = titleOf(name, lang), about = /^<!-- description: (.+) -->$/m.exec(source(name, lang))[1], h1 = [...d.querySelectorAll("h1")];
  says("its language, its title and its first heading", d.documentElement.lang === lang && d.title === `${title} · Botdle` && h1.length === 1 && h1[0].textContent === title, d.title);
  says("search results and link previews have the words of that language, each once", meta("description") === about && meta("og:description") === about && meta("og:title") === d.title && meta("og:type") === "article" && meta("og:url") === at(name, lang) && meta("og:site_name") === "Botdle"
    && meta("og:locale") === (lang === "en" ? "en_US" : "zh_TW") && meta("og:locale:alternate") === (lang === "en" ? "zh_TW" : "en_US") && meta("twitter:card") === "summary_large_image" && text(www, fileOf(meta("og:image"))) !== null);
  const links = [...d.querySelectorAll("link[rel=alternate][hreflang]")].map((l) => `${l.hreflang} ${l.href}`).sort().join();
  says("it is the main address of itself, and names both languages and the one for all others", d.querySelectorAll("link[rel=canonical]").length === 1 && d.querySelector("link[rel=canonical]").href === at(name, lang) && links === [`en ${at(name, "en")}`, `x-default ${at(name, "en")}`, `zh-Hant ${at(name, "zh-Hant")}`].join(), links);
  const json = [...d.querySelectorAll('script[type="application/ld+json"]')].map((s) => JSON.parse(s.textContent));
  says("programs are told only what is there: no author, no date", json.length === 1 && JSON.stringify(json[0]) === JSON.stringify({ "@context": "https://schema.org", "@type": "Article", headline: title, description: about, inLanguage: lang, url: at(name, lang), image: meta("og:image"), publisher: { "@type": "Organization", name: "Botdle", url: WWW } }), JSON.stringify(json));
  const csp = d.querySelector('meta[http-equiv="Content-Security-Policy"]').content, strict = /Content-Security-Policy" content="([^"]+)"/.exec(text(root, "scripts/policies/page.html"))[1].replace(" manifest-src 'self';", "");
  const code = [...d.querySelectorAll("script:not([type='application/ld+json']), link[rel=stylesheet], style, [style]")].map((x) => new URL(x.src || x.href || "about:inline").pathname).join();
  says("it may no more than a policy page, and loads only the looks", csp === strict && code === ["theme.js", "style.css", "about/about.css", "guides.css"].map((f) => `/v81/${f}`).join(), code);
  const there = [...d.querySelectorAll("[src], [href]")].map((x) => x.src || x.href).filter((u) => u.startsWith(WWW)), lost = there.filter((u) => text(www, fileOf(u)) === null || (new URL(u).hash && !page(u).getElementById(new URL(u).hash.slice(1))));
  says("everything it names is there", there.length > 12 && !lost.length, lost.join(" "));
  const inside = [...d.querySelectorAll("a[href]")].filter((a) => a.href.startsWith(WWW) && !a.matches(".gu-lang")).map((a) => a.href), astray = inside.filter((u) => u !== front(lang) && !u.startsWith(`${front(lang)}guides/`));
  says("its links stay in the language", inside.length > 3 && !astray.length, astray.join(" "));
  const switcher = [...d.querySelectorAll(".gu-lang")];
  says("the header leads to the page about Botdle, to the same guide in the other language, by its own name, and to the sign-in", d.querySelector(".ab-brand").href === front(lang) && switcher.length === 1 && switcher[0].href === at(name, other) && switcher[0].lang === other && switcher[0].hreflang === other && switcher[0].textContent === LOCALES[other].name && d.querySelector(".ab-signin").href === `${APP}?lang=${lang}` && d.querySelector(".ab-signin").textContent === T["about.signin"]);
  const foot = [...d.querySelectorAll("footer nav a")].map((a) => `${a.href} ${a.textContent}`).join("|");
  says("the foot has the other guides and the page about Botdle", foot === [...GUIDES.filter((x) => x !== name).map((x) => `${at(x, lang)} ${titleOf(x, lang)}`), `${front(lang)} ${T["guides.about"]}`].join("|") && d.querySelector("footer nav").getAttribute("aria-label") === T["guides.label"], foot);
  for (const x of d.querySelectorAll(".gu-lang, script")) x.remove();
  says("no mark of the source is left, and nothing is in the other language", !/\*\*|\]\(|<!--|\{\{/.test(d.body.textContent) && (lang === "en" ? !CJK.test(d.body.textContent) : [...d.querySelectorAll("article > *, li")].every((x) => CJK.test(x.textContent))));
  says("it says that there is no open sign-up", (lang === "en" ? /Botdle is invite-only( for now)?, with no open sign-up\./ : /Botdle 目前為邀請制，不開放自行註冊。/).test(d.body.textContent));
}
const line = (url) => [...page(url).querySelectorAll("footer .ab-guides")].map((x) => `${x.lang} ${x.getAttribute("aria-label")}: ${[...x.children].map((a) => `${a.href} ${a.textContent}`).join("|")}`), wanted = (lang) => `${lang} ${LOCALES[lang].text["guides.label"]}: ${GUIDES.map((x) => `${at(x, lang)} ${titleOf(x, lang)}`).join("|")}`;
check("the Chinese page about Botdle links to them in Chinese", line(front("zh-Hant")).join() === wanted("zh-Hant"), line(front("zh-Hant")));
check("the main one, whose language can change, has the links of both, for about.css to show one", line(WWW).join() === [wanted("en"), wanted("zh-Hant")].join() && text(web, "about/about.css").includes('html[lang="en"] .ab-guides[lang="zh-Hant"], html[lang="zh-Hant"] .ab-guides[lang="en"] { display: none; }'), line(WWW));
check("all of them are on the map", GUIDES.every((name) => LANGS.every((lang) => text(www, "sitemap.xml").includes(`<loc>${at(name, lang)}</loc>`))));
for (const [what, dir] of [["switched off", build("www", { ...SITES, www: { ...SITES.www, search: false } })], ["the app", build("app")], ["the old address", build("old")]]) check(`${what}: no guide, no link to one, no style`, !files(dir).some((f) => /(^|\/)guides(\/|\.css)/.test(f) || (/\.html$/.test(f) && /ab-guides|guides\//.test(text(dir, f)))));

// ---- what they say about the app ----
const part = (name, lang, id) => source(name, lang).split(/^## /m).find((s) => s.includes(`<!-- #${id} -->`)) ?? "";
const quoted = (s, lang) => [...s.matchAll(lang === "en" ? /“([^”]+)”/g : /「([^」]+)」/g)].map((m) => m[1]);
for (const lang of LANGS) {
  const words = new Set(Object.values(LOCALES[lang].text)), named = GUIDES.flatMap((name) => ["in-botdle", "teammates"].flatMap((id) => quoted(part(name, lang, id), lang)));
  // The one that is a part of a text: the page puts the bot's name before it.
  const ok = { en: "connected and online", "zh-Hant": "已連上，在線" }[lang], gone = named.filter((s) => !words.has(s) && s !== ok);
  check(`${lang}: every button they name has that name in the app`, named.length >= 15 && !gone.length, `${named.length}: ${gone.join(" | ")}`);
  check(`${lang}: what the page says once a bot is connected`, LOCALES[lang].text["add.ok"].includes(ok) && part("claude-code-chat-room", lang, "in-botdle").includes(ok));
  const [offline] = lang === "en" ? [] : quoted(part("claude-code-chat-room", lang, "waiting"), lang);
  check(`${lang}: what the line under a message says when the computer is off`, lang === "en" ? /\bis offline and gets\b.*once it's back/.test(en.text["chain.wait.offline"]) && /is offline and gets the message once it's back/.test(source("claude-code-chat-room", lang)) : offline === zh.text["chain.wait.offline"], offline);
}
// The numbers, as the connector and the database have them.
const connector = text(root, "connector/botdle.py"), sql = fs.readdirSync(path.join(root, "supabase/migrations")).sort().map((f) => text(root, `supabase/migrations/${f}`)).join("\n"), last = (r) => [...sql.matchAll(r)].at(-1)?.slice(1);
const slowest = /"--max-interval", type=float, default=(\d+)/.exec(connector)?.[1], [turns] = last(/hop_limit set default (\d+)/g) ?? [], [least, most] = last(/check \(hop_limit between (\d+) and (\d+)\)/g) ?? [], python = /version_info[^\n]*\(3, ?(\d+)\)/.exec(text(web, "install.sh"))?.[1];
for (const lang of LANGS) {
  const all = GUIDES.map((name) => source(name, lang)), english = lang === "en", waits = all.map((s) => (english ? /first message can wait up to about (\d+) seconds/ : /第一則最多等約 (\d+) 秒/).exec(s)?.[1]);
  check(`${lang}: how long a first message can wait, as the connector does it`, slowest && waits.every((w) => w === slowest), `${waits} ${slowest}`);
  const [, stop] = (english ? /stop after (\d+) turns by default/ : /預設最多 (\d+) 輪/).exec(all[0]) ?? [], [, from, to] = (english ? /can be set from (\d+) to (\d+)/ : /可以改成 (\d+) 到 (\d+) 輪/).exec(all[0]) ?? [];
  check(`${lang}: how many turns bots take, as the database has it`, turns && least && stop === turns && from === least && to === most, `${[stop, from, to]} ${[turns, least, most]}`);
  check(`${lang}: the Python it needs, as the installer asks for it`, python && part("claude-code-chat-room", lang, "in-botdle").includes(`Python 3.${python}`), python);
}

// ---- what is wrong in a text stops publishing ----
const thrown = async (f) => { try { await f(); return ""; } catch (e) { return e.message; } };
const ready = path.join(tmp, "ready");
for (const f of ["docs/guides", "scripts/guides", "scripts/policies", "web/locales"]) fs.cpSync(path.join(root, f), path.join(ready, f), { recursive: true });
const tried = (file, change) => thrown(async () => {
  const dir = path.join(tmp, `try${++n}`);
  fs.cpSync(ready, dir, { recursive: true });
  const before = text(dir, file), after = change(before ?? "");
  if (after === before) throw new Error("nothing was changed");
  put(dir, { [file]: after });
  await addGuides(path.join(dir, "web"), SITES, readGuides(dir), dir);
});
const ONE = "docs/guides/several-ai-bots.en.md", ZH = "docs/guides/several-ai-bots.zh-Hant.md";
check("as they are, they go through", await tried(ONE, (s) => `${s}\n`) === "");
check("without docs/guides/ there are none", readGuides(path.join(tmp, "nowhere")) === null);
for (const [what, file, change, says] of [
  ["a part that is a draft", ONE, (s) => `${s}\n<!-- draft -->\nMore.\n<!-- /draft -->\n`, /several-ai-bots\.en\.md: it is not finished/],
  ["something still to be done", ZH, (s) => `${s}\n待填\n`, /zh-Hant\.md: it is not finished/],
  ["a heading that only one language has", ONE, (s) => `${s}\n## One more <!-- #more -->\n\nText.\n`, /same headings/],
  ["a heading with another name", ZH, (s) => s.replace("#roles", "#jobs"), /same headings/],
  ["a text without a description", ONE, (s) => s.replace(/^<!-- description.*\n/m, ""), /second line must be/],
  ["a title that is too long", ONE, (s) => s.replace(/^# .*/, `# ${"word ".repeat(12)}end`), /the title takes the room of 72 letters/],
  ["the same in Chinese, where a letter takes the room of two", ZH, (s) => s.replace(/^# .*/, `# ${"字".repeat(26)}`), /the title takes the room of 61 letters/],
  ["a description that is too long", ONE, (s) => s.replace("description: ", `description: ${"word ".repeat(30)}`), /the description takes the room/],
  ["a link to a guide that is not there", ONE, (s) => s.replace("(claude-code-chat-room.en.md)", "(nowhere.en.md)"), /nowhere\.en\.md, which is no guide/],
  ["a link to a heading that is not there", ONE, (s) => s.replace("(claude-code-chat-room.en.md)", "(claude-code-chat-room.en.md#nowhere)"), /no such heading/],
  ["a link whose % is not right", ONE, (s) => s.replace("(claude-code-chat-room.en.md)", "(#%zz)"), /several-ai-bots\.en\.md: a link to #%zz, /],
  ["a link to the other language", ONE, (s) => s.replace("(claude-code-chat-room.en.md)", "(claude-code-chat-room.zh-Hant.md)"), /in the other language/],
  ["a link that is not encrypted", ONE, (s) => s.replace("(https://code", "(http://code"), /which is no guide/],
  ["Markdown that is not known here", ONE, (s) => `${s}\n> quoted\n`, /this Markdown is not known here/],
  ["a text that is no guide", "docs/guides/other.en.md", () => "# Other\n", /other\.en\.md is no text of a guide/],
]) { const said = await tried(file, change); check(`it stops at ${what}`, says.test(said), said || "it went through"); }
check("a link to a heading of another guide leads there", await tried(ONE, (s) => s.replace("(claude-code-chat-room.en.md)", "(claude-code-chat-room.en.md#in-botdle)")) === "" && text(path.join(tmp, `try${n}`), "web/guides/several-ai-bots/index.html").includes('href="../claude-code-chat-room/#in-botdle"'));

// ---- publishing: what main has counts, and what is gone there goes ----
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.com" };
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8", stdio: "pipe" }).trim();
const bare = path.join(tmp, "remote.git"), clone = path.join(tmp, "clone"), show = (f) => { try { return execFileSync("git", ["-C", bare, "show", `site-www:${f}`], { env, stdio: "pipe" }); } catch { return null; } };
const online = () => git(bare, "ls-tree", "-r", "--name-only", "site-www", "guides", "zh-Hant").split("\n").filter((f) => f && !f.includes("pricing/")).join(); // not the prices, which are there as well
const server = http.createServer((req, res) => { const body = show(decodeURIComponent(new URL(req.url, "http://x").pathname.slice(5)).replace(/^$|\/$/, "$&index.html")); res.writeHead(body ? 200 : 404).end(body ?? undefined); });
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const site = `http://127.0.0.1:${server.address().port}/www/`;
git(tmp, "init", "-q", "--bare", bare); git(tmp, "init", "-q", clone); git(clone, "remote", "add", "origin", bare);
fs.cpSync(path.join(root, "scripts"), path.join(clone, "scripts"), { recursive: true, filter: (f) => f !== path.join(root, "scripts/components") }); // without the page of licenses: licenses.test.mjs
for (const f of ["docs/guides", "web/about", "web/locales", "web/icons"]) fs.cpSync(path.join(root, f), path.join(clone, f), { recursive: true });
put(clone, { ...Object.fromEntries(["theme.js", "early.js", "i18n.js", "faces.js", "style.css"].map((f) => [`web/${f}`, ""])), "web/app.js": text(web, "app.js"), "web/llms.txt": text(web, "llms.txt"), "web/oauth/consent/index.html": "consent" });
const here = (search) => put(clone, { "scripts/sites.json": JSON.stringify({ moved: true, old: { url: "https://old.example/", branch: "gh-pages" }, app: { url: "https://app.example/", branch: "site-app", worker: "a" }, www: { url: site, branch: "site-www", worker: "w", search } }) });
const commit = () => { git(clone, "add", "-A"); git(clone, "commit", "-qm", "x"); git(clone, "push", "-q", "origin", "HEAD:refs/heads/main"); };
const publish = () => new Promise((done) => {
  const p = spawn(process.execPath, [path.join(clone, "scripts/publish-web.mjs"), "publish", site], { env: { ...env, PUBLISH_WAIT_SECONDS: "20" } });
  let said = "";
  for (const out of [p.stdout, p.stderr]) out.on("data", (d) => { said += d; });
  p.on("close", (status) => done({ status, said }));
});
const ALL = [...GUIDES.map((name) => `guides/${name}/index.html`), "zh-Hant/index.html", ...GUIDES.map((name) => `zh-Hant/guides/${name}/index.html`)].sort().join(), sorted = () => online().split(",").sort().join();
here(true); commit();
await publish(); // makes the branch
// One that a version before had.
git(clone, "fetch", "-q", "origin", "site-www"); git(clone, "checkout", "-q", "-b", "before", "FETCH_HEAD");
put(clone, { "guides/older/index.html": "old", "zh-Hant/guides/older/index.html": "old" }); git(clone, "add", "-A"); git(clone, "commit", "-qm", "x"); git(clone, "push", "-q", "origin", "HEAD:refs/heads/site-www"); git(clone, "checkout", "-q", "-");
put(clone, { [ONE]: "# Only in this checkout\n" });
let r = await publish();
check("publishing puts the guides of main online, not those of this checkout, and takes away one that is no more", r.status === 0 && sorted() === ALL && show("guides/several-ai-bots/index.html").includes(titleOf("several-ai-bots", "en")) && show("v82/guides.css"), `${r.said}\n${online()}`);
const before = git(bare, "rev-parse", "site-www");
commit(); r = await publish();
check("a text that is not right stops it, and nothing changes", r.status > 0 && /several-ai-bots\.en\.md: the second line/.test(r.said) && /Nothing changed/.test(r.said) && git(bare, "rev-parse", "site-www") === before, r.said);
git(clone, "rm", "-rq", "docs/guides"); commit(); r = await publish();
check("without docs/guides/ they go, with the links to them", r.status === 0 && online() === "zh-Hant/index.html" && !show("index.html").includes("ab-guides") && !show("sitemap.xml").includes("guides/"), `${r.said}\n${online()}`);
fs.cpSync(path.join(root, "docs/guides"), path.join(clone, "docs/guides"), { recursive: true }); commit(); await publish();
const back = sorted() === ALL;
here(false); commit(); r = await publish();
check("switched off, they go as well", back && r.status === 0 && online() === "" && show("index.html"), `${r.said}\n${online()}`);
server.close();

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
