// The guides at botdle.com/guides/<name>/ and /zh-Hant/guides/<name>/, made from docs/guides/, and the links to them.
// publish-web.mjs adds them to the copy of web/ for www while "search" is true there (pages.mjs). Each page is in one
// language, by its address, and runs no script but theme.js. Whatever is wrong in a text stops publishing.
// A text is the Markdown of policies.mjs, without values:
//   # Title                                   the first line
//   <!-- description: One or two sentences --> the second: for search results and link previews
//   ## Heading <!-- #name -->                 both languages have the same headings, by these names
//   [words](other-guide.en.md)                another guide in the same language, also with #name
// To look at them: node scripts/publish-web.mjs build /tmp/site 1 www && python3 -m http.server -d /tmp/site
import fs from "fs";
import path from "path";
import { MAIN, OG, escape, forPrograms, inLang, previews, readLocales, urls, wording } from "./pages.mjs";
import { LEFT, headings, html, nameHeadings, onGitHub, read, words } from "./policies.mjs";

// To add a guide: its name, and its two texts in docs/guides/. In this order they are linked.
export const GUIDES = ["several-ai-bots", "claude-code-chat-room", "hand-tasks-to-ai"];
const LANGS = Object.keys(OG);
// What search results have room for, in letters. A Chinese one takes the room of two.
const MOST = { title: 60, description: 160 };
const CJK = /[\u2e80-\u9fff\uff00-\uffef]/;
const room = (s) => [...s].reduce((n, c) => n + (CJK.test(c) ? 2 : 1), 0);

const fileOf = (name) => `guides/${name}/index.html`;
const titled = (doc) => `${doc.title} · Botdle`;
export const nav = (lang, label, links) => `<nav class="ab-guides" lang="${lang}" aria-label="${escape(label)}">${links.map(([href, text]) => `<a href="${href}">${escape(text)}</a>`).join("")}</nav>`;

function readOne(text) {
  const draft = LEFT.exec(text);
  if (draft) throw new Error(`it is not finished: it has "${text.slice(draft.index, draft.index + 40).split("\n")[0]}"`);
  const description = /^<!-- description: (\S.*) -->$/.exec(text.split(/\r?\n/)[1])?.[1];
  if (!description) throw new Error("the second line must be <!-- description: … -->");
  const doc = { ...read(text), description };
  if (/[*`[\]]/.test(doc.title + description)) throw new Error("the title and the description are plain text");
  for (const [what, said] of [["title", titled(doc)], ["description", description]]) if (room(said) > MOST[what]) throw new Error(`the ${what} takes the room of ${room(said)} letters, and there is some for ${MOST[what]}: "${said}"`);
  return doc;
}

// The texts in `from`/docs/guides/, or null without that folder. links: the line with all of them at the foot of the
// front page in `lang`. The main one changes its language where it is read, so it has the lines of every language.
export function readGuides(from) {
  const dir = path.join(from, "docs/guides"), docs = {};
  if (!fs.existsSync(dir)) return null;
  const inFile = (file, f) => { try { return f(); } catch (e) { throw new Error(`docs/guides/${file}: ${e.message}`); } };
  const known = GUIDES.flatMap((name) => LANGS.map((lang) => `${name}.${lang}.md`)), other = fs.readdirSync(dir).find((f) => !known.includes(f));
  if (other) throw new Error(`docs/guides/${other} is no text of a guide in scripts/guides.mjs`);
  for (const name of GUIDES) {
    docs[name] = Object.fromEntries(LANGS.map((lang) => [lang, inFile(`${name}.${lang}.md`, () => readOne(fs.readFileSync(path.join(dir, `${name}.${lang}.md`), "utf8")))]));
    inFile(name, () => nameHeadings(...LANGS.map((lang) => docs[name][lang])));
    for (const lang of LANGS) for (const h of headings(docs[name][lang])) h.at = h.name; // each language has a page of its own
  }
  const links = (lang, locales) => (lang === MAIN ? [MAIN, ...LANGS.filter((l) => l !== MAIN)] : [lang])
    .map((l) => nav(l, wording(l, locales[l]).t("guides.label"), GUIDES.map((name) => [`${l === lang ? "" : `${l}/`}guides/${name}/`, docs[name][l].title]))).join("\n");
  return { docs, mark: "<!-- guides -->", links, files: GUIDES.map(fileOf) };
}

// A page in page.html, in one language, with the header that leads to the other one. pricing.mjs and short-policies.mjs use it too.
// more: what else page.html names. front is the page about Botdle, seen from here; css the style, in `web`.
export function frame(template, file, lang, { title, ...more }, locales, app) {
  const put = {
    lang, up: "../".repeat(inLang(file, lang).split("/").length - 1), signin: `${app}?lang=${lang}`, title: escape(title), "about.signin": escape(wording(lang, locales[lang]).t("about.signin")),
    other: LANGS.filter((l) => l !== lang).map((l) => `<a class="gu-lang" lang="${l}" hreflang="${l}" href="${path.posix.relative(path.dirname(inLang(file, lang)), path.dirname(inLang(file, l)))}/">${escape(locales[l].name)}</a>`).join("\n    "),
    ...more,
  };
  return template.replace(/\{\{([\w.]+)\}\}/g, (all, k) => { if (!Object.hasOwn(put, k)) throw new Error(`page.html has ${all}, which is not known`); return put[k]; });
}

function render(name, lang, { docs }, template, locales, { www, app }) {
  const doc = docs[name][lang], file = fileOf(name), at = urls(www, file), { t } = wording(lang, locales[lang]);
  const link = (href) => {
    if (/^https:\/\/\S+$/.test(href)) return { href };
    const [, to, l, hash] = /^(?:([\w-]+)\.(zh-Hant|en)\.md)?(?:#(.+))?$/.exec(href) ?? [], there = to ? docs[to]?.[l] : hash && doc;
    if (!there) throw new Error(`a link to ${href}, which is no guide`);
    if (to && l !== lang) throw new Error(`a link to ${href}, which is in the other language`);
    let named;
    try { named = hash && decodeURIComponent(hash); } catch { throw new Error(`a link to ${href}, whose % is not right`); }
    const h = hash && headings(there).find((x) => [x.name, onGitHub(x.text)].includes(named));
    if (hash && !h) throw new Error(`a link to ${href}, which has no such heading`);
    return { href: `${to ? `../${to}/` : ""}${h ? `#${h.at}` : ""}` };
  };
  const to = { link, value: (key) => { throw new Error(`{{${key}}} has no value here`); } };
  const image = `${www}about/shots/link.png`;
  return frame(template, file, lang, {
    title: titled(doc), front: "../../", css: "guides.css",
    head: [...previews({ title: titled(doc), description: doc.description, type: "article", image }, lang, at),
      forPrograms({ "@type": "Article", headline: doc.title, description: doc.description, inLanguage: lang, url: at[lang], image, publisher: { "@type": "Organization", name: "Botdle", url: www } })].join("\n"),
    article: `<article>\n<h1>${words(doc.title, to)}</h1>\n${html(doc.blocks, to)}\n</article>`,
    more: nav(lang, t("guides.label"), [...GUIDES.filter((n) => n !== name).map((n) => [`../${n}/`, docs[n][lang].title]), ["../../", t("guides.about")]]),
  }, locales, app);
}

// Adds the pages to `web`, the copy of web/ for www. from: the folder with scripts/guides/ and scripts/policies/.
export async function addGuides(web, sites, guides, from) {
  const locales = await readLocales(web), templates = path.join(from, "scripts/guides"), template = fs.readFileSync(path.join(templates, "page.html"), "utf8");
  for (const name of GUIDES) for (const lang of LANGS) {
    const file = path.join(web, inLang(fileOf(name), lang));
    let page;
    try { page = render(name, lang, guides, template, locales, { www: sites.www.url, app: sites.app.url }); } catch (e) { throw new Error(`docs/guides/${name}.${lang}.md: ${e.message}`); }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, page);
  }
  // They look like the policy pages, whose style is there only once those are.
  fs.writeFileSync(path.join(web, "guides.css"), ["scripts/policies/page.css", "scripts/guides/page.css"].map((f) => fs.readFileSync(path.join(from, f), "utf8")).join("\n"));
}
