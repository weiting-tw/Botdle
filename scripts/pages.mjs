// What search engines read at the address of the page about Botdle (www in sites.json): each page with its words in the
// HTML, once for each language at an address of its own, and robots.txt and sitemap.xml.
// A page comes from its template in web/, which has no words, and from web/locales/, which has all of them: nothing is
// written twice. What i18n.js and the page's own script put in place is put there here too, so that it is also read
// without scripts. publish-web.mjs uses it while "search" is true for www.
// Whatever can't be filled in stops publishing. The guides, the prices and the short policies, pages of their own, are
// made in guides.mjs, pricing.mjs and short-policies.mjs.
//   /           English, and then the language of the reader, as ever (i18n.js)
//   /zh-Hant/   always Chinese
import fs from "fs";
import path from "path";

// To add a page: its file in the copy of web/ as prepare() in sites.mjs leaves it, and the keys of its words.
const PAGES = [{ file: "index.html", title: "about.meta", description: "about.hero.lead" }];
export const MAIN = "en"; // at the address itself: what i18n.js shows to a device in any other language. The others get a folder.
export const OG = { "zh-Hant": "zh_TW", en: "en_US" }; // every language, in the order of the picker in i18n.js, as link previews name it

// What can be online from here: publishing takes away what a build doesn't have any more.
export const FOLDERS = [...Object.keys(OG).filter((lang) => lang !== MAIN), "guides", "pricing"]; // the last two: guides.mjs, pricing.mjs
export const FILES = ["robots.txt", "sitemap.xml"];

export const escape = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const MARKS = /\*\*(.+?)\*\*|`([^`]+)`/g; // as parts() in i18n.js
export const inLang = (file, lang) => (lang === MAIN ? file : `${lang}/${file}`);
const folderOf = (file) => file.replace(/index\.html$/, "");
export const urls = (www, file) => Object.fromEntries(Object.keys(OG).map((lang) => [lang, www + folderOf(inLang(file, lang))]));
const alternates = (at) => [...Object.entries(at), ["x-default", at[MAIN]]];

// Changes what must be there exactly once.
function once(text, what, to) {
  const parts = text.split(what);
  if (parts.length !== 2) throw new Error(`${what} must be there once, not ${parts.length - 1} times`);
  return parts.join(typeof to === "function" ? to(what) : to);
}
function find(text, what) {
  const got = [...text.matchAll(what)];
  if (got.length !== 1) throw new Error(`${what} must be there once, not ${got.length} times`);
  return got[0];
}

// t: as in i18n.js, but a text or value that is not there, or an empty text, is an error. html: what parts() makes. plain: without the marks.
export function wording(lang, { text }) {
  const t = (key, params = {}) => {
    if (!Object.hasOwn(text, key) || typeof text[key] !== "string" || !text[key].trim()) throw new Error(`there is no text "${key}" for it in locales/${lang}.js`);
    return text[key].replace(/\{(\w+)\}/g, (all, k) => { if (!Object.hasOwn(params, k)) throw new Error(`the text "${key}" has no value for ${all}`); return params[k]; });
  };
  return { t, html: (key) => escape(t(key)).replace(MARKS, (all, b, code) => (b === undefined ? `<code>${code}</code>` : `<b>${b}</b>`)), plain: (key) => t(key).replace(MARKS, "$1$2") };
}

// Every word of the page in its place.
function fill(page, lang, locales) {
  const { t, html } = wording(lang, locales[lang]);
  let done = 0;
  const wanted = page.match(/\sdata-i18n="/g)?.length ?? 0;
  page = page.replace(/(<(\w+)\b[^>]*?\sdata-i18n="([^"]*)"[^>]*>)[^<]*(<\/\2>)/g, (all, open, tag, key, close) => { done++; return open + html(key) + close; });
  if (done !== wanted) throw new Error(`${wanted - done} of its ${wanted} elements with data-i18n can't be filled: one must have nothing but text in it`);
  for (const [data, attr] of [["label", "aria-label"], ["title", "title"], ["placeholder", "placeholder"]]) page = page.replace(new RegExp(`\\sdata-i18n-${data}="([^"]*)"`, "g"), (all, key) => `${all} ${attr}="${escape(t(key))}"`);
  // The language picker, as draw() in i18n.js makes it. Only the page that is always in one language has it picked.
  const options = ["", ...Object.keys(locales)].map((code) => `<option value="${code}"${code === (lang === MAIN ? "" : lang) ? " selected" : ""}>${escape(code ? locales[code].name : t("lang.auto"))}</option>`).join("");
  page = page.replace(/(<select\b[^>]*\sdata-lang\b[^>]*>)(<\/select>)/g, (all, open, close) => open + options + close);
  // What the script of the page puts in: the pictures, by its own list, and what is said when a bot is stuck.
  if (/\sdata-shot="/.test(page)) {
    const shots = Object.fromEntries([...find(page, /const SHOTS = \{(.*?)\};/g)[1].matchAll(/(\w+): "([\w.]+)"/g)].map((m) => [m[1], m[2]])), [, folder] = find(page, /file = `([\w./]*)\$\{name\}-\$\{lang\}\.webp`/g);
    page = page.replace(/<img\b[^>]*\sdata-shot="(\w+)"[^>]*>/g, (all, name) => { if (!shots[name]) throw new Error(`the picture "${name}" is not in SHOTS`); return once(all, ' alt=""', ` src="${folder}${name}-${lang}.webp" alt="${escape(t(shots[name]))}"`); });
  }
  if (page.includes('id="stuck"')) {
    const [, run] = find(page, /run\.textContent = "([^"]*)";/g);
    page = once(page, 'id="stuck"></p>', `id="stuck">${escape(t("chain.stuck", { why: t("fix.offline") }))}<code>${escape(run)}</code>${escape(t("chain.stuck.after"))}</p>`);
  }
  return page;
}

// The same for programs: only what can be read on the page.
function facts(page, { title, description }, lang, at, www, { plain }) {
  const site = { "@type": "WebSite", "@id": `${www}#website`, name: "Botdle", url: www, inLanguage: Object.keys(OG) };
  const asked = [...page.matchAll(/<summary data-i18n="([\w.]+)"><\/summary><p data-i18n="([\w.]+)"><\/p>/g)];
  const about = { "@type": asked.length ? "FAQPage" : "WebPage", "@id": `${at[lang]}#webpage`, url: at[lang], name: plain(title), description: plain(description), inLanguage: lang, isPartOf: { "@id": site["@id"] },
    ...(asked.length && { mainEntity: asked.map(([, q, a]) => ({ "@type": "Question", name: plain(q), acceptedAnswer: { "@type": "Answer", text: plain(a) } })) }) };
  return forPrograms({ "@graph": [site, about] });
}
// No "<": nothing in it can end the script.
export const forPrograms = (what) => `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", ...what }).replaceAll("<", "\\u003c")}</script>`;

// The lines in the head of a page in `lang`, one of those that are the same in every language, `at`.
export function previews({ title, description, type, image }, lang, at) {
  const meta = (kind, name, content) => `<meta ${kind}="${name}" content="${escape(content)}">`;
  return [
    meta("name", "description", description), `<link rel="canonical" href="${at[lang]}">`,
    ...alternates(at).map(([code, url]) => `<link rel="alternate" hreflang="${code}" href="${url}">`),
    meta("property", "og:title", title), meta("property", "og:description", description), meta("property", "og:type", type), meta("property", "og:url", at[lang]), meta("property", "og:site_name", "Botdle"),
    meta("property", "og:locale", OG[lang]), ...Object.keys(OG).filter((l) => l !== lang).map((l) => meta("property", "og:locale:alternate", OG[l])),
    meta("property", "og:image", image), meta("name", "twitter:card", "summary_large_image"),
  ];
}

// What link previews and search engines read, in place of the lines in both languages that the template has for the old address.
const PREVIEW = /^<!-- Read by link previews[^]*?-->\n((?:<meta [^\n]*>\n)+)/gm;
function head(page, it, lang, at, www, words) {
  const [all, old] = find(page, PREVIEW), names = [...old.matchAll(/^<meta (?:name|property)="([^"]+)"/gm)].map((m) => m[1]).join();
  if (names !== "description,og:title,og:description,og:type,og:url,og:image,twitter:card") throw new Error(`the preview has other lines than known here: ${names}`);
  const [, image] = find(old, /^<meta property="og:image" content="([^"]+)">$/gm);
  return once(page, all, () => `${[
    ...previews({ title: words.plain(it.title), description: words.plain(it.description), type: "website", image }, lang, at), facts(page, it, lang, at, www, words),
  ].join("\n")}\n`);
}

function make(template, it, lang, locales, { www, app }, more) {
  const at = urls(www, it.file), mine = inLang(it.file, lang), words = wording(lang, locales[lang]);
  let page = head(template, it, lang, at, www, words);
  if (lang === MAIN) {
    // early.js picks the language before anything is drawn, and about.css shows nothing while the words are in another one.
    page = once(page, "<html>", `<html lang="${lang}" data-words="${lang}">`);
    page = once(page, '<script src="./theme.js"></script>\n', (all) => `${all}<script src="./early.js"></script>\n`);
  } else {
    // One folder further down. data-home: i18n.js stays in this language, and goes there when another one is picked.
    page = page.replace(/(["'`])(\.\.?\/)/g, (all, quote, to) => quote + (to === "./" ? "../" : "../../")).replaceAll("`about/shots/", "`../about/shots/");
    page = once(page, "<html>", `<html lang="${lang}" data-home="${path.posix.relative(path.posix.dirname(mine), path.posix.dirname(it.file))}/">`);
    // Signing in goes on in this language. Without data-signin the script of the page leaves the link as it is.
    page = page.replaceAll(` data-signin href="${app}"`, ` href="${app}?lang=${lang}"`);
    if (page.includes("data-signin href=")) throw new Error("a link to sign in leads somewhere else than to the app");
  }
  page = fill(page, lang, locales);
  return more.reduce((all, { mark, links }) => [mark].flat().reduce((all, one) => once(all, one, () => links(lang, locales)), all), page);
}

// The texts of every language in web/locales/.
export async function readLocales(web) {
  const locales = {}, there = fs.readdirSync(path.join(web, "locales")).map((f) => f.replace(/\.js$/, ""));
  if (there.sort().join() !== Object.keys(OG).sort().join()) throw new Error(`scripts/pages.mjs knows ${Object.keys(OG).join(", ")}, and web/locales/ has ${there.join(", ")}`);
  // Node takes a .js file for CommonJS where no package.json says otherwise; as an address of its own it is a module.
  for (const lang of Object.keys(OG)) locales[lang] = (await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(fs.readFileSync(path.join(web, `locales/${lang}.js`), "utf8"))}`)).default;
  return locales;
}

// The pages in every language, in `web`, the copy of web/ for www that sites.mjs has prepared. more: what readGuides()
// readPricing() and readShort() give, for the links to those pages: mark is where the page gets them, one place or several.
export async function addPages(web, sites, more = []) {
  const locales = await readLocales(web);
  for (const it of PAGES) {
    const template = fs.readFileSync(path.join(web, it.file), "utf8");
    for (const lang of Object.keys(OG)) {
      let page;
      try { page = make(template, it, lang, locales, { www: sites.www.url, app: sites.app.url }, more); } catch (e) { throw new Error(`${it.file} in ${lang}: ${e.message}`); }
      fs.mkdirSync(path.join(web, path.dirname(inLang(it.file, lang))), { recursive: true });
      fs.writeFileSync(path.join(web, inLang(it.file, lang)), page);
    }
  }
}

// robots.txt and sitemap.xml in `out`, the finished build. added: the pages with both languages at one address, as in sites.mjs. more: as above.
export function addFiles(out, sites, added = [], more = []) {
  const www = sites.www.url, entry = (url, more = "") => `<url><loc>${escape(url)}</loc>${more}</url>`;
  const all = [
    ...[...PAGES.map((it) => it.file), ...more.flatMap(({ files }) => files)].flatMap((file) => { const at = urls(www, file), links = alternates(at).map(([code, url]) => `<xhtml:link rel="alternate" hreflang="${code}" href="${escape(url)}"/>`).join(""); return Object.values(at).map((url) => entry(url, links)); }),
    ...added.map((name) => entry(`${www}${name}/`)),
  ];
  fs.writeFileSync(path.join(out, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${all.join("\n")}\n</urlset>\n`);
  fs.writeFileSync(path.join(out, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${www}sitemap.xml\n`);
}
