// The short privacy policy and terms while Botdle is by invitation, at botdle.com/privacy/, /terms/ and, in Chinese,
// /zh-Hant/privacy/, /zh-Hant/terms/, made from docs/policies/short/, and the links to them: at the sign-in, in the
// settings and at the foot of the page about Botdle. They are made as the guides are (guides.mjs): each page in one
// language, by its address, with no script but theme.js.
// publish-web.mjs adds them while "search" is true for www (pages.mjs) and the long ones (policies.mjs) are not online:
// those have the same addresses. As long as a value under "short" in docs/policies/values.json is still to be filled
// in, there is no page and no link. What the long ones wait for doesn't matter here, nor the other way round.
//   node scripts/short-policies.mjs           what is still to be filled in; exits with 0 when the pages can go online
//   node scripts/short-policies.mjs sample    values.json with made-up values for what is missing
// To look at the pages before that:
//   node scripts/short-policies.mjs sample > /tmp/v.json && PUBLISH_POLICY_VALUES=/tmp/v.json node scripts/publish-web.mjs build /tmp/site 1 www && python3 -m http.server -d /tmp/site
// A text is the Markdown of policies.mjs, with {{values}}, and its second line is <!-- description: … -->, as in a guide.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { frame, nav } from "./guides.mjs";
import { MAIN, OG, escape, forPrograms, inLang, previews, readLocales, urls, wording } from "./pages.mjs";
import { LEFT, headings, html, nameHeadings, pending, read, reader, sample, words } from "./policies.mjs";

const PAGES = { privacy: "policy.privacy", terms: "policy.terms" }; // the words of each link are in web/locales/
export const SHORT = Object.keys(PAGES);
const LANGS = Object.keys(OG), HERE = "<!-- policies -->"; // where a page gets the links
const fileOf = (name) => `${name}/index.html`;

// What keeps them from going online, one line for each. values: the text of values.json.
const own = (values) => { const { short } = JSON.parse(values); if (!short) throw new Error('values.json has no "short"'); return JSON.stringify({ checks: {}, ...short }); };
export const pendingShort = (values) => pending(own(values));
export const sampleShort = (values) => JSON.stringify({ ...JSON.parse(values), short: JSON.parse(sample(own(values))) }, null, 2);

// The links to both in one language. base: what comes before the name of a page.
const line = (lang, locales, base, more = "") => nav(lang, wording(lang, locales[lang]).t("policy.label"), SHORT.map((name) => [`${base}${name}/`, wording(lang, locales[lang]).t(PAGES[name])]))
  .replace('class="ab-guides"', 'class="policies"').replaceAll("<a ", `<a${more} `);

// The texts in `from`/docs/policies/short/, or null while there are none or something is still to be filled in.
// mark, links, files: as in guides.mjs.
export function readShort(from, values) {
  const dir = path.join(from, "docs/policies/short"), docs = {};
  if (!fs.existsSync(dir) || !values || !JSON.parse(values).short || pendingShort(values).length) return null;
  for (const name of SHORT) {
    docs[name] = Object.fromEntries(LANGS.map((lang) => {
      const file = `${name}.${lang}.md`, text = fs.readFileSync(path.join(dir, file), "utf8"), description = /^<!-- description: (\S.*) -->$/.exec(text.split(/\r?\n/)[1])?.[1];
      try {
        if (!description) throw new Error("the second line must be <!-- description: … -->");
        return [lang, { ...read(text), description }];
      } catch (e) { throw new Error(`docs/policies/short/${file}: ${e.message}`); }
    }));
    try { nameHeadings(...LANGS.map((lang) => docs[name][lang])); } catch (e) { throw new Error(`docs/policies/short/${name}: ${e.message}`); }
    for (const lang of LANGS) for (const h of headings(docs[name][lang])) h.at = h.name; // each language has a page of its own
  }
  // The main page changes its language where it is read, so it has the links of every language, and style.css shows one.
  const links = (lang, locales) => (lang === MAIN ? LANGS : [lang]).map((l) => line(l, locales, l === lang ? "" : `${l}/`)).join("\n");
  return { docs, value: reader(own(values)), mark: HERE, links, files: SHORT.map(fileOf) };
}

// The links in the app, in `web`, a copy of web/. In the settings they open beside it: it may have something half written in it.
export async function linkShort(web, sites) {
  const locales = await readLocales(web), file = path.join(web, "index.html"), text = fs.readFileSync(file, "utf8").split(HERE);
  if (text.length !== 3) throw new Error(`index.html: ${HERE} must be there 2 times, not ${text.length - 1}`);
  const both = (more) => LANGS.map((lang) => line(lang, locales, urls(sites.www.url, "index.html")[lang], more)).join("");
  fs.writeFileSync(file, text[0] + both() + text[1] + both(' target="_blank" rel="noopener"') + text[2]);
}

function render(name, lang, { docs, value }, template, locales, { www, app }) {
  const doc = docs[name][lang], at = urls(www, fileOf(name)), { t } = wording(lang, locales[lang]), title = `${doc.title} · Botdle`;
  const link = (href) => {
    if (/^(?:https:\/\/|mailto:)\S+$/.test(href)) return { href };
    const to = SHORT.find((n) => href === `${n}.${lang}.md`);
    if (!to) throw new Error(`a link to ${href}, which is on no page`);
    return { href: `../${to}/` };
  };
  const to = { link, value: (key) => value(key, lang) };
  const page = frame(template, fileOf(name), lang, {
    title, front: "../", css: "policies.css",
    head: [...previews({ title, description: doc.description, type: "website", image: `${www}about/shots/link.png` }, lang, at),
      forPrograms({ "@type": "WebPage", url: at[lang], name: title, description: doc.description, inLanguage: lang })].join("\n"),
    article: `<article>\n<h1>${words(doc.title, to)}</h1>\n${html(doc.blocks, to)}\n</article>`,
    more: nav(lang, t("policy.label"), [...SHORT.filter((n) => n !== name).map((n) => [`../${n}/`, t(PAGES[n])]), ["../", t("guides.about")]]),
  }, locales, app), bad = LEFT.exec(page);
  if (bad) throw new Error(`the page still has "${page.slice(Math.max(0, bad.index - 30), bad.index + 50).replace(/\s+/g, " ").trim()}"`);
  return page;
}

// Adds the pages to `web`, the copy of web/ for www. from: the folder with scripts/guides/ and scripts/policies/.
export async function addShort(web, sites, short, from) {
  const locales = await readLocales(web), look = (f) => fs.readFileSync(path.join(from, "scripts", f), "utf8"), template = look("guides/page.html");
  for (const name of SHORT) for (const lang of LANGS) {
    const file = path.join(web, inLang(fileOf(name), lang));
    let page;
    try { page = render(name, lang, short, template, locales, { www: sites.www.url, app: sites.app.url }); } catch (e) { throw new Error(`docs/policies/short/${name}.${lang}.md: ${e.message}`); }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, page);
  }
  fs.writeFileSync(path.join(web, "policies.css"), ["policies/page.css", "guides/page.css"].map(look).join("\n"));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const values = fs.readFileSync(new URL("../docs/policies/values.json", import.meta.url), "utf8");
  if (process.argv[2] === "sample") console.log(sampleShort(values));
  else {
    const left = pendingShort(values);
    console.log(left.length ? `Still to be filled in under "short" in docs/policies/values.json (${left.length}):\n${left.map((l) => `  ${l}`).join("\n")}` : "Everything is filled in: the next publish puts the short policy pages online, unless the long ones are ready.");
    process.exitCode = left.length ? 1 : 0;
  }
}
