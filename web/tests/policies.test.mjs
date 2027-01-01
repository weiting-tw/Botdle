// The public pages made from docs/policies/ and the links to them: scripts/policies.mjs, and where publish-web.mjs puts
// them. How they look, in a browser: browser.mjs.
//   cd web/tests && npm install jsdom@25 && node policies.test.mjs        (needs git)
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { NAMES, addPolicies, pending, sample } from "../../scripts/policies.mjs";
import { readRedirects } from "./redirects.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../.."), DOCS = path.join(root, "docs/policies"), TEMPLATES = path.join(root, "scripts/policies"), LANGS = ["zh-Hant", "en"];
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-policies-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
delete process.env.PUBLISH_NEWS; delete process.env.PUBLISH_POLICY_VALUES;
const put = (dir, all) => { for (const [f, text] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
const files = (dir) => fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort();
const text = (dir, f) => fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "utf8") : null;
const unlike = (a, b) => [...new Set([...files(a), ...files(b)])].filter((f) => !text(a, f) === !text(b, f) ? !fs.readFileSync(path.join(a, f)).equals(fs.readFileSync(path.join(b, f))) : true).sort();
const thrown = (f) => { try { f(); return ""; } catch (e) { return e.message; } };
let n = 0;

// values.json as it is now, with everything filled in. The tests never ask what is still open today: that changes.
const NOW = fs.readFileSync(path.join(DOCS, "values.json"), "utf8"), FULL = sample(NOW);
check("filled in, nothing is pending, and what was there is kept", !pending(FULL).length && Object.entries(JSON.parse(NOW).values).every(([k, v]) => v.value === null || JSON.stringify(JSON.parse(FULL).values[k].value) === JSON.stringify(v.value)), pending(FULL));

// ---- what publish-web.mjs builds ----
const SITES = JSON.parse(fs.readFileSync(path.join(root, "scripts/sites.json"), "utf8")), { old: { url: OLD }, app: { url: APP }, www: { url: WWW } } = SITES;
SITES.mcp.shown = false; // the other switch, which changes files too: mcp-address.test.mjs
function build(values, kind, sites = SITES, from = root) {
  const out = path.join(tmp, `out${++n}`);
  put(tmp, { [`values${n}.json`]: values, [`sites${n}.json`]: JSON.stringify(sites) });
  const r = spawnSync(process.execPath, [path.join(from, "scripts/publish-web.mjs"), "build", out, "81", ...(kind ? [kind] : [])], { encoding: "utf8", env: { ...process.env, PUBLISH_SITES: path.join(tmp, `sites${n}.json`), PUBLISH_POLICY_VALUES: path.join(tmp, `values${n}.json`) } });
  if (r.status !== 0) throw new Error(`build ${kind ?? ""}: ${r.stderr}`);
  return out;
}
const without = (key, change) => { const all = JSON.parse(FULL); change(all.values[key] ?? all.checks[key]); return JSON.stringify(all); };
const { effectiveDate } = JSON.parse(FULL).values;
const OPEN = without("effectiveDate", (v) => { v.value = null; });
// A repo without docs/policies/, as it was before there were any.
const bare0 = path.join(tmp, "before");
for (const dir of ["scripts", "web", "docs/guides", "supabase/functions", "connector", "proxy"].filter((d) => d !== "docs/guides" || fs.existsSync(path.join(root, d)))) fs.cpSync(path.join(root, dir), path.join(bare0, dir), { recursive: true, filter: (f) => f !== path.join(root, "web/tests") }); // the page of licenses is made from all of these
const moved = { ...SITES, moved: true }, { www: _, ...single } = { ...SITES, app: { ...SITES.app, url: WWW } };
for (const [name, kind, sites] of [["plain"], ["old", "old", { ...SITES, moved: false }], ["app", "app"], ["www", "www"], ["moved", "old", moved], ["one address", "app", single]]) {
  const off = build(OPEN, kind, sites), never = build(OPEN, kind, sites, bare0);
  check(`${name}, something still open: byte for byte as without any policies, no page and no link`, !unlike(off, never).length && !NAMES.some((p) => files(off).some((f) => f.startsWith(`${p}/`))) && !files(off).some((f) => /policies\.(css|js)$/.test(f) || (/\.html$/.test(f) && /policy\.privacy/.test(text(off, f)))), unlike(off, never).join(" "));
}

const doc = (html, url = OLD) => new JSDOM(html, { url }).window.document;
// The files a page asks for, and the pages it links to on its own site, that are not there.
const lost = (dir, f, home) => {
  const d = doc(text(dir, f), new URL(path.posix.dirname(f) === "." ? "" : `${path.posix.dirname(f)}/`, home).href);
  return [...d.querySelectorAll("[src], [href]")].map((x) => x.src || x.href).filter((u) => u.startsWith(home)).map((u) => new URL(u)).filter((u) => {
    const at = decodeURIComponent(u.pathname.slice(new URL(home).pathname.length)), file = at.endsWith("/") || !at ? `${at}index.html` : at;
    if (text(dir, file) === null) return true;
    return u.hash.length > 1 && NAMES.includes(path.posix.dirname(file)) && !doc(text(dir, file)).getElementById(u.hash.slice(1));
  }).map((u) => u.href);
};
const nav = (dir, f) => [...doc(text(dir, f)).querySelectorAll("nav.policies")].map((x) => [...x.children].map((a) => a.getAttribute("href")).join());
const HREFS = (up) => NAMES.map((p) => `${up}${p}/`).join();
const plain = build(FULL), was = build(OPEN);
check("filled in: the four pages, what they need, and links on the two pages and the page of licenses are all that is new", unlike(plain, was).join() === [...NAMES.map((p) => `${p}/index.html`), "about/index.html", "index.html", "licenses/index.html", "v81/policies.css", "v81/policies.js"].sort().join(), unlike(plain, was).join(" "));
check("the links are at the sign-in, in the settings and at the foot of the page about Botdle", nav(plain, "index.html").join("|") === `${HREFS("")}|${HREFS("")}` && nav(plain, "about/index.html").join() === HREFS("../")
  && !!doc(text(plain, "index.html")).querySelector("#login-card nav.policies") && !!doc(text(plain, "index.html")).querySelector("#set-help nav.policies") && !!doc(text(plain, "about/index.html")).querySelector("footer nav.policies"), nav(plain, "index.html"));
check("in the settings they open beside the app", [...doc(text(plain, "index.html")).querySelectorAll("#set-help .policies a")].every((a) => a.target === "_blank" && a.rel === "noopener"));
const old = build(FULL, "old", { ...SITES, moved: false });
check("until the move, GitHub Pages gets the same, but not what shows notifications", unlike(plain, old).join() === "human-check/index.html,sw.js,v81/human-check/check.css,v81/human-check/check.js", unlike(plain, old).join(" "));
const one = build(FULL, "app", single), app = build(FULL, "app"), www = build(FULL, "www"), gone = build(FULL, "old", moved);
for (const [name, dir, home, at] of [["GitHub Pages", plain, OLD, OLD], ["www", www, WWW, WWW], ["one address", one, WWW, WWW]]) for (const p of NAMES) {
  const html = text(dir, `${p}/index.html`), d = doc(html, `${at}${p}/`), missing = lost(dir, `${p}/index.html`, home);
  check(`${name}, ${p}: every file and heading it names is there, and it says its own address`, !missing.length && d.querySelector("link[rel=canonical]").href === `${at}${p}/` && d.querySelector('meta[property="og:url"]').content === `${at}${p}/` && d.querySelector('meta[property="og:image"]').content === `${at}about/shots/link.png`, missing.join(" "));
}
for (const f of ["index.html", "about/index.html"]) check(`GitHub Pages, ${f}: its links lead somewhere`, !lost(plain, f, OLD).length, lost(plain, f, OLD).join(" "));
check("www: the page about Botdle has the links, and what they name is there", nav(www, "index.html").join() === HREFS("./") && !lost(www, "index.html", WWW).length, nav(www, "index.html"));
const top = (dir, p, home) => { const d = doc(text(dir, `${p}/index.html`), `${home}${p}/`); return [d.querySelector(".ab-brand").href, d.querySelector(".ab-signin").href].join(" "); };
check("signing in is at the app, and the name leads to the page about Botdle", NAMES.every((p) => top(plain, p, OLD) === `${OLD}about/ ${OLD}` && top(www, p, WWW) === `${WWW} ${APP}` && top(one, p, WWW) === `${WWW}about/ ${WWW}`), top(www, "privacy", WWW));
check("www: they are no app to install", NAMES.every((p) => !/manifest"/.test(text(www, `${p}/index.html`))));
const { late, sent } = readRedirects(text(app, "_redirects"));
check("app: has none of the pages and sends each to www, and no file is where it sends people away", !NAMES.some((p) => fs.existsSync(path.join(app, p))) && NAMES.every((p) => [`/${p}`, `/${p}/`, `/${p}/x`].every((at) => sent(at) === `${WWW}${p}/`)) && !late.length && !files(app).some((f) => sent(`/${f}`)) && nav(app, "index.html").length === 2, `${NAMES.map((p) => sent(`/${p}`)).join(" ")}; plain after a *: ${late.join(" ")}`);
check("with one address nothing is sent away", text(one, "_redirects") === null);
check("the old address after the move: each page sends people to the same one at www, the others as before", NAMES.every((p) => text(gone, `${p}/index.html`).includes(`<a id="go" href="${WWW}${p}/">`)) && text(gone, "oauth/consent/index.html").includes(`href="${APP}oauth/consent/"`) && !NAMES.some((p) => lost(gone, `${p}/index.html`, OLD).length));
check("nothing at the new addresses names the old one", [app, www].every((dir) => !files(dir).some((f) => /\.(html|css|js|txt)$/.test(f) && text(dir, f).includes("weiting-tw.github.io") && !/^v\d+\/human-check\/check\.js$/.test(f)))); // that one says who may ask it: move.test.mjs

// ---- the real documents ----
const pages = Object.fromEntries(NAMES.map((p) => [p, doc(text(plain, `${p}/index.html`))]));
for (const p of NAMES) {
  const html = text(plain, `${p}/index.html`), d = pages[p], [zh, en] = LANGS.map((l) => d.querySelector(`article[lang="${l}"]`));
  check(`${p}: no mark of a draft is left`, !/待填|\{\{|律師確認|Lawyer to confirm|TBD|[（(](草稿|draft)|<!-- ?\/?draft/i.test(html) && d.querySelectorAll("article").length === 2);
  const shape = (a) => [...a.querySelectorAll("h1, h2, h3, p, ul, ol, table")].map((x) => x.localName === "table" ? `table ${x.rows.length}x${x.rows[0].cells.length}` : /^[uo]l$/.test(x.localName) ? `${x.localName} ${x.children.length}` : x.localName);
  const [a, b] = [shape(zh), shape(en)], part = a.findIndex((x, i) => x !== b[i]);
  check(`${p}: both languages have the same headings, paragraphs, lists and rows`, a.join() === b.join(), `Chinese ${a[part]}, English ${b[part]}, after ${a.slice(Math.max(0, part - 3), part)}`);
  const ids = [...d.querySelectorAll("[id]")].map((x) => x.id);
  check(`${p}: every heading has an address, no two the same, and the English one ends in -en`, new Set(ids).size === ids.length && [...zh.querySelectorAll("h2, h3")].every((h, i) => h.id && en.querySelectorAll("h2, h3")[i].id === `${h.id}-en`), ids.join(" "));
  check(`${p}: no Chinese in the English text`, !/[\u3000-\u9fff]/.test(en.textContent.replaceAll("範例", "")), en.textContent.match(/.{0,20}[\u3000-\u9fff]+/g)?.slice(0, 5).join(" | "));
}
const used = NAMES.flatMap((p) => LANGS.flatMap((l) => fs.readFileSync(path.join(DOCS, `${p}.${l}.md`), "utf8").match(/\{\{\w+\}\}/g) ?? []));
const idle = Object.keys(JSON.parse(NOW).values).filter((k) => !used.includes(`{{${k}}}`));
check("every value of values.json is in the documents", !idle.length, idle.join(" "));
const [y, m, d] = effectiveDate.value.split("-").map(Number), article = (p, l) => pages[p].querySelector(`article[lang="${l}"]`).textContent;
check("the day they start is written as each language does", article("privacy", "zh-Hant").includes(`${y} 年 ${m} 月 ${d} 日`) && article("privacy", "en").includes(`${new Date(effectiveDate.value).toLocaleString("en-US", { timeZone: "UTC", month: "long" })} ${d}, ${y}`));
const mail = JSON.parse(FULL).values.contactEmail.value;
check("the address to write to is a link", NAMES.includes("support") && LANGS.every((l) => pages.support.querySelector(`article[lang="${l}"] a[href="mailto:${mail}"]`)));

// ---- anything still open keeps all of it back ----
const small = (docs = {}, values = SMALL) => { // a small web/ and small documents
  const dir = path.join(tmp, `small${++n}`);
  put(dir, { "web/index.html": "a<!-- policies -->b<!-- policies -->c", "web/about/index.html": "d<!-- policies -->e", "docs/values.json": values });
  for (const p of NAMES) for (const l of LANGS) put(dir, { [`docs/${p}.${l}.md`]: docs[`${p}.${l}`] ?? docs[p] ?? `# ${p}\n\n## One\n\ntext\n` });
  return { dir, run: () => addPolicies(path.join(dir, "web"), path.join(dir, "docs"), TEMPLATES), page: (p, l = "zh-Hant") => { const at = doc(text(dir, `web/${p}/index.html`)).querySelector(`article[lang="${l}"]`); at.querySelector("h1").remove(); return at.innerHTML.trim(); } };
};
const SMALL = JSON.stringify({ values: { effectiveDate: { value: "2027-01-31" }, contactEmail: { value: "a@example.com" }, days: { value: 0 }, who: { value: "A & <b>B</b> **C**" }, two: { value: { "zh-Hant": "甲", en: "first" } } }, checks: { lawyer: { done: true, what: "x" } } });
const held = (values) => { const s = small({}, values), left = s.run(); return left.length === 1 && files(path.join(s.dir, "web")).join() === "about/index.html,index.html" && text(s.dir, "web/index.html") === "a<!-- policies -->b<!-- policies -->c" ? left[0] : ""; };
const real = JSON.parse(FULL);
for (const key of Object.keys(real.values)) {
  const ways = [["no value", (v) => { v.value = null; }], ["an empty one", (v) => { v.value = " "; }], ["one language only", (v) => { v.value = { en: "x" }; }], ["pending", (v) => { v.pending = "why"; }], ["none at all", (v) => { delete v.value; }]];
  const slipped = ways.filter(([, change]) => !held(without(key, change)).startsWith(`${key}: `)).map(([what]) => what);
  check(`${key} alone keeps the pages back: ${ways.map(([w]) => w).join(", ")}`, !slipped.length, slipped.join(", "));
}
for (const key of Object.keys(real.checks)) check(`the check ${key} alone keeps the pages back, unless it is done: true`, [false, "true", 1, undefined].every((done) => held(without(key, (c) => { c.done = done; })).startsWith(`${key}: `)));
check("a value of 0 is a value", !small().run().length);
const cli = (dir, ...args) => spawnSync(process.execPath, [path.join(dir, "scripts/policies.mjs"), ...args], { encoding: "utf8" });
const repo = path.join(tmp, "cli");
fs.cpSync(path.join(root, "scripts"), path.join(repo, "scripts"), { recursive: true }); fs.cpSync(DOCS, path.join(repo, "docs/policies"), { recursive: true });
put(repo, { "docs/policies/values.json": OPEN });
let r = cli(repo);
check("node scripts/policies.mjs names what is open and exits with 1", r.status === 1 && r.stdout.includes("(1)") && r.stdout.includes("effectiveDate: ") && !/can't be made/.test(r.stdout), r.stdout + r.stderr);
put(repo, { "docs/policies/values.json": cli(repo, "sample").stdout });
r = cli(repo);
check("and with 0 when all is filled in", r.status === 0 && /Everything is filled in/.test(r.stdout), r.stdout + r.stderr);

// ---- the Markdown ----
const made = (body, l = "zh-Hant") => { const s = small({ privacy: `# T\n\n${body}\n` }); s.run(); return s.page("privacy", l); };
const is = (what, body, want, l) => { let got; try { got = made(body, l); } catch (e) { got = e.message; } check(`${what}`, got === want, `\n  ${got}\n  ${want}`); };
is("a paragraph over two lines, with a space only where there is no Chinese", "一行\n接著 one\ntwo", "<p>一行接著 one two</p>");
is("bold, code and a link, also in each other", "**a `b` c** [**x**](https://example.com/?a=1&b=2)", '<p><b>a <code>b</code> c</b> <a href="https://example.com/?a=1&amp;b=2"><b>x</b></a></p>');
is("what means something in HTML is only text", `a & b < c > "d" \`<i>\``, "<p>a &amp; b &lt; c &gt; \"d\" <code>&lt;i&gt;</code></p>");
is("a value is only text", "{{who}} {{days}}", "<p>A &amp; &lt;b&gt;B&lt;/b&gt; **C** 0</p>");
is("a value and the day in Chinese", "{{two}} {{effectiveDate}}", "<p>甲 2027 年 1 月 31 日</p>");
is("and in English", "{{two}} {{effectiveDate}}", "<p>first January 31, 2027</p>", "en");
is("the address to write to is a link by itself, and not twice in a link", "{{contactEmail}} [write to {{contactEmail}}](mailto:{{contactEmail}})", '<p><a href="mailto:a@example.com">a@example.com</a> <a href="mailto:a@example.com">write to a@example.com</a></p>');
is("a list in a list, and one that goes on after an empty line", "1. a\n   - b\n   - c\n     d\n\n2. e\n\nf", "<ol>\n<li>a\n<ul>\n<li>b</li>\n<li>c d</li>\n</ul>\n</li>\n<li>e</li>\n</ol>\n<p>f</p>");
is("a list right after a paragraph", "a:\n- b", "<p>a:</p>\n<ul>\n<li>b</li>\n</ul>");
is("a table", "| a | b |\n|---|---|\n| c | **d** |", '<table>\n<thead><tr><th scope="col">a</th><th scope="col">b</th></tr></thead>\n<tbody>\n<tr><td>c</td><td><b>d</b></td></tr>\n</tbody>\n</table>');
check("a table of three columns says in each cell which it is, and still is one to a screen reader", /<td role="cell" data-label="b &amp; c"><span>2<\/span><\/td>/.test(made("| a | b & c | d |\n|---|---|---|\n| 1 | 2 | 3 |")), made("| a | b & c | d |\n|---|---|---|\n| 1 | 2 | 3 |"));
is("the draft note, comments and what a lawyer has to confirm are left out", "<!-- draft -->\n> 草稿 {{nothing}}\n<!-- /draft -->\n\n<!-- a note 待填 -->\na 【需律師確認 L1：為什麼】 b。<!-- x -->\n\n- 【需律師確認 L2】\n- c [Lawyer to confirm L3: why]\n\n【需律師確認 L4：一】【需律師確認 L5】\n\nd", "<p>a b。</p>\n<ul>\n<li>c</li>\n</ul>\n<p>d</p>");
is("a heading's address, given and from the English one, and links to both", "## 1. One Two\n\n### x <!-- #here -->\n\n[a](#here) [b](#1-one-two)", '<h2 id="one-two">1. One Two</h2>\n<h3 id="here">x</h3>\n<p><a href="#here">a</a> <a href="#one-two">b</a></p>');
is("the English ones have their own", "## 1. One Two\n\n[a](#one-two)", '<h2 id="one-two-en">1. One Two</h2>\n<p><a href="#one-two-en">a</a></p>', "en");
const across = small({ "privacy.zh-Hant": "# T\n\n[a](terms.zh-Hant.md) [b](terms.zh-Hant.md#one) [c](terms.en.md#one)\n", "privacy.en": "# T\n\n[a](terms.en.md) [b](terms.en.md#one) [c](terms.zh-Hant.md#one)\n" });
across.run();
check("a link to another document stays in its language, also with a heading", across.page("privacy") === '<p><a data-keep="" href="../terms/">a</a> <a data-keep="" href="../terms/#one">b</a> <a href="../terms/?lang=en#one-en">c</a></p>'
  && across.page("privacy", "en") === '<p><a data-keep="" href="../terms/">a</a> <a data-keep="" href="../terms/#one-en">b</a> <a href="../terms/?lang=zh-Hant#one">c</a></p>', across.page("privacy") + across.page("privacy", "en"));
for (const [what, body, says] of [
  ["a quote", "> a"], ["another title", "a\n\n# b", /heading/], ["a deeper heading", "#### a", /heading/], ["a line", "a\n\n---"], ["a fence", "```\na\n```"], ["an indented line", "    a"], ["a list with *", "* a"], ["a check box", "- [ ] a"],
  ["a list in a list in a list", "- a\n  - b\n    - c", /list inside a list/], ["a list that is not under its item", "1. a\n  - b", /list inside a list/], ["a wrong number", "1. a\n3. b", /number 2/], ["a paragraph in a list", "- a\n\n  b"],
  ["a picture", "![a](https://example.com/a.png)", /picture/], ["HTML", "a <br> b"], ["italics", "a *b* c"], ["italics with _", "a _b_ c"], ["a bold that does not end", "**a"], ["a code that does not end", "`a"], ["a backslash", "a \\* b"], ["an entity", "a&nbsp;b"], ["a bare address", "see https://example.com/"], ["a line break of two spaces", "a  \nb"], ["a reference", "[a][b]"], ["a table without its second row", "| a |\n| b |", /under the first row/], ["a row that is too short", "| a | b |\n|---|---|\n| c |", /has 1 cells/],
  ["a value that is not there", "{{nothing}}", /\{\{nothing\}\} is not in values\.json/], ["a name with spaces", "{{ who }}"], ["a link to another file", "[a](README.md)", /on no page/], ["one to a folder", "[a](../x.en.md)", /on no page/], ["one that is not https", "[a](http://example.com)", /on no page/], ["a script", "[a](javascript:alert)", /on no page/], ["a heading that is not there", "[a](terms.en.md#nowhere)", /no heading #nowhere/],
  ["a 待填 in the text", "【待填 F1：x】", /still has/], ["one in brackets", "[TBD F1: x]"], ["a TODO", "a TODO b", /still has/], ["a name not decided", "經營者：未定", /still has/], ["a draft in the title of a part", "## a (draft)", /still has/], ["a draft note that does not end", "<!-- draft -->\na", /in pairs/], ["two headings with one address", "## a\n\n## A", /id of its own/], ["an id that ends in -en", "## a <!-- #b-en -->", /-en/],
]) {
  const said = thrown(() => made(body)), where = /^docs\/policies\/|^privacy: /;
  check(`it stops at ${what}, and says where`, where.test(said) && (says ?? /not known here/).test(said), said || made(body));
}
check("it stops when the two languages have other headings", /same headings/.test(thrown(small({ "terms.en": "# T\n\n## One\n\n## Two\n" }).run)));
check("it stops when a document is not there", /support\.en\.md/.test(thrown(() => { const s = small(); fs.rmSync(path.join(s.dir, "docs/support.en.md")); s.run(); })));
const wrong = (key, value) => { const all = JSON.parse(SMALL); all.values[key].value = value; return thrown(small({}, JSON.stringify(all)).run); };
check("it stops at a day there is not, or not written 2027-01-31", ["2027-02-30", "2027-13-01", "2027/01/31", "31 January 2027", "2027-1-31", 20270131].every((v) => /effectiveDate must be a day/.test(wrong("effectiveDate", v))) && !wrong("effectiveDate", "2028-02-29"));
check("and at an address that is none", ["support", "a@b", "a b@example.com", "x"].every((v) => /contactEmail must be/.test(wrong("contactEmail", v))));
check("a page of web/ that has lost its place for the links stops it", /index\.html: <!-- policies --> must be there 2 times, not 1/.test(thrown(() => { const s = small(); put(s.dir, { "web/index.html": "a<!-- policies -->b" }); s.run(); })));

// ---- publishing: what main has counts, not this checkout or its settings ----
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.com" };
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8", stdio: "pipe" }).trim();
const bare = path.join(tmp, "remote.git"), clone = path.join(tmp, "clone");
const show = (f) => { try { return execFileSync("git", ["-C", bare, "show", `gh-pages:${f}`], { env, stdio: "pipe" }); } catch { return null; } };
const server = http.createServer((req, res) => { const body = show(decodeURIComponent(new URL(req.url, "http://x").pathname.slice(1)) || "index.html"); res.writeHead(body ? 200 : 404).end(body ?? undefined); });
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const site = `http://127.0.0.1:${server.address().port}/`;
git(tmp, "init", "-q", "--bare", bare); git(tmp, "init", "-q", clone); git(clone, "remote", "add", "origin", bare);
fs.cpSync(path.join(root, "scripts"), path.join(clone, "scripts"), { recursive: true, filter: (f) => f !== path.join(root, "scripts/components") }); // without the page of licenses: licenses.test.mjs
const start = small({}, OPEN);
fs.cpSync(path.join(start.dir, "docs"), path.join(clone, "docs/policies"), { recursive: true });
put(clone, { "scripts/sites.json": JSON.stringify({ ...SITES, moved: false, old: { url: site, branch: "gh-pages" } }), "web/index.html": '<!-- policies --><!-- policies --><script src="app.js"></script>', "web/app.js": "", "web/about/index.html": "<!-- policies -->", "web/about/about.css": "", "web/theme.js": "", "web/i18n.js": "", "web/style.css": "", "web/icons/site.webmanifest": "{}" });
const commit = () => { git(clone, "add", "-A"); git(clone, "commit", "-qm", "x"); git(clone, "push", "-q", "origin", "HEAD:refs/heads/main"); };
const publish = () => new Promise((done) => {
  put(tmp, { "filled.json": SMALL });
  const p = spawn(process.execPath, [path.join(clone, "scripts/publish-web.mjs"), "publish", site], { env: { ...env, PUBLISH_WAIT_SECONDS: "20", PUBLISH_POLICY_VALUES: path.join(tmp, "filled.json") } });
  let said = "";
  for (const out of [p.stdout, p.stderr]) out.on("data", (d) => { said += d; });
  p.on("close", (status) => done({ status, said }));
});
const there = () => NAMES.filter((p) => show(`${p}/index.html`));
commit();
put(clone, { "docs/policies/values.json": SMALL }); // only in this checkout
r = await publish();
check("publish leaves the pages out while main has something open, whatever this checkout says, and says how much", r.status === 0 && !there().length && /Without the policy pages: 1 things/.test(r.said) && show("index.html").includes("<!-- policies -->"), r.said);
commit();
put(clone, { "docs/policies/privacy.en.md": "# only here\n", "scripts/policies/page.html": "only here" });
r = await publish();
check("once main has it all, the pages of main are online with the links", r.status === 0 && there().length === 4 && !/Without/.test(r.said) && !show("privacy/index.html").includes("only here") && show("privacy/index.html").includes("../v82/policies.css") && /href="privacy\/"/.test(show("index.html")), r.said);
git(clone, "checkout", "-q", "--", ".");
put(clone, { "docs/policies/values.json": OPEN });
commit();
r = await publish();
check("something open again: the pages and links are gone", r.status === 0 && !there().length && !/href="privacy/.test(show("index.html")) && !!show("v82/policies.css") && show("about/index.html"), r.said);
put(clone, { "docs/policies/values.json": SMALL, "docs/policies/terms.en.md": "# T\n\n> a quote\n" });
commit();
const before = git(bare, "for-each-ref", "refs/heads/gh-pages");
r = await publish();
check("a document that can't be made into a page stops it, and nothing changes", r.status > 0 && /terms\.en\.md/.test(r.said) && /Nothing changed/.test(r.said) && git(bare, "for-each-ref", "refs/heads/gh-pages") === before, r.said);
server.close();

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
