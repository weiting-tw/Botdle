// The public pages /privacy/, /terms/, /acceptable-use/ and /support/, made from docs/policies/, and the links to them.
// publish-web.mjs adds them to the copy of web/ it publishes. As long as anything in docs/policies/values.json is still
// to be filled in (or a check there is not done) it adds nothing at all, and web/ goes out as it is.
//   node scripts/policies.mjs           what is still to be filled in; exits with 0 when the pages can go online
//   node scripts/policies.mjs sample    values.json with made-up values for what is missing
// guides.mjs reads the texts of docs/guides/ with the same Markdown, and short-policies.mjs the short privacy policy and terms,
// which are online until these are. What those wait for is in values.json too, under "short", and holds nothing back here.
// To look at the pages before that:
//   node scripts/policies.mjs sample > /tmp/v.json && PUBLISH_POLICY_VALUES=/tmp/v.json node scripts/publish-web.mjs build /tmp/site 1 && python3 -m http.server -d /tmp/site
// The documents use little Markdown: headings, paragraphs, lists (one inside another), tables, **bold**, `code`, links
// and comments. Anything else is an error, so that nothing is published that looks other than it was written. Also:
//   {{key}}                        a value of values.json
//   <!-- draft --> … <!-- /draft -->, 【需律師確認 …】, [Lawyer to confirm …]    left out of the page
//   ## Heading <!-- #name -->      its address, /privacy/#name. Without it the English heading gives one
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { NAME as LICENSES, lineTo } from "./licenses.mjs";

const LANGS = ["zh-Hant", "en"];
// The words of each link are in web/locales/. The descriptions are for link previews, which have one for both languages.
const PAGES = [
  { name: "privacy", key: "policy.privacy", about: "Botdle 收集哪些資料、交給誰、留多久，怎麼查詢和刪除。 What Botdle collects, who gets it, how long it is kept, and how to see or delete it." },
  { name: "terms", key: "policy.terms", about: "使用 Botdle 的條件，以及你和我們各自的責任。 The terms for using Botdle, and what you and we are responsible for." },
  { name: "acceptable-use", key: "policy.use", about: "在 Botdle 不能做的事，以及怎麼檢舉。 What is not allowed on Botdle, and how to report it." },
  { name: "support", key: "policy.support", about: "怎麼聯絡 Botdle、中斷 AI 助理的連線、刪除帳號。 How to reach Botdle, disconnect an AI assistant and delete your account." },
];
export const NAMES = PAGES.map((p) => p.name);
const HERE = "<!-- policies -->"; // where a page of web/ gets the links

// ---- the values ----
const isText = (v) => (typeof v === "string" && !!v.trim()) || Number.isFinite(v);
const isFilled = (v) => isText(v) || (!!v && typeof v === "object" && LANGS.every((l) => isText(v[l])));
const parse = (text) => {
  const all = JSON.parse(text);
  if (!all.values || !all.checks) throw new Error("values.json needs values and checks");
  return all;
};
// What keeps the pages from going online, one line for each.
export function pending(text) {
  const { values, checks } = parse(text);
  return [
    ...Object.entries(values).filter(([, v]) => v.pending || !isFilled(v.value)).map(([k, v]) => `${k}: ${v.pending || v.note || "no value"}`),
    ...Object.entries(checks).filter(([, c]) => c.done !== true).map(([k, c]) => `${k}: ${c.what}`),
  ];
}
// The same with something made up for all that is missing, for the tests and for a look at the pages.
export function sample(text) {
  const all = parse(text);
  delete all.short; // what short-policies.mjs fills in: with these pages online, the short ones are not
  const made = { operatorName: { "zh-Hant": "範例工作室", en: "Example Studio" }, contactEmail: "support@example.com", effectiveDate: "2027-01-31" };
  for (const [k, v] of Object.entries(all.values)) {
    delete v.pending;
    if (!isFilled(v.value)) v.value = made[k] ?? (/Days$|Age$/.test(k) ? 7 : { "zh-Hant": `範例 ${k}`, en: `sample ${k}` });
  }
  for (const c of Object.values(all.checks)) c.done = true;
  return JSON.stringify(all, null, 2);
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
// -> value(key, language), as it is shown
export function reader(text) {
  const { values } = parse(text), { effectiveDate: on, contactEmail: mail } = values;
  if (on) {
    const day = new Date(`${on.value}T00:00:00Z`);
    if (!/^\d{4}-\d\d-\d\d$/.test(on.value) || Number.isNaN(+day) || !day.toISOString().startsWith(on.value)) throw new Error(`values.json: effectiveDate must be a day such as 2027-01-31, not "${on.value}"`);
  }
  if (mail && !/^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>().]+$/.test(mail.value)) throw new Error(`values.json: contactEmail must be an email address, not "${mail.value}"`);
  return (key, lang) => {
    if (!Object.hasOwn(values, key)) throw new Error(`{{${key}}} is not in values.json`);
    const { value } = values[key];
    if (key !== "effectiveDate") return String(typeof value === "object" ? value[lang] : value);
    const [y, m, d] = value.split("-").map(Number); // not with Date: its day depends on where this runs
    return lang === "en" ? `${MONTHS[m - 1]} ${d}, ${y}` : `${y} 年 ${m} 月 ${d} 日`;
  };
}

// ---- Markdown ----
const escape = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const no = (what, where) => { throw new Error(`"${where.trim().slice(0, 80)}": ${what}`); };
const MARK = "(?:【需律師確認[^】]*】|\\[Lawyer to confirm[^\\]]*\\])";
// The document without what is only for those who work on it.
function clean(text) {
  const out = text.replace(/\r\n/g, "\n").replace(/^<!-- draft -->\n[\s\S]*?^<!-- \/draft -->(?:\n|$)/gm, "");
  if (/<!--\s*\/?\s*draft\b/i.test(out)) throw new Error("<!-- draft --> and <!-- /draft --> must each have a line of their own, in pairs");
  const note = "<!--(?!\\s*#[\\w-]+\\s*-->)[\\s\\S]*?-->";
  return out.replace(new RegExp(`^[ \\t]*${note}[ \\t]*\\n`, "gm"), "").replace(new RegExp(`[ \\t]*${note}`, "g"), "")
    .replace(new RegExp(`^[ \\t]*(?:- |\\d+\\. )?(?:[ \\t]*${MARK})+[ \\t]*(?:\\n|$)`, "gm"), "").replace(new RegExp(`[ \\t]*${MARK}`, "g"), "");
}
const ITEM = /^( *)(-|\d+\.) +(\S.*)$/, HEADING = /^(#{2,3}) (.+?)(?: <!-- #([\w-]+) -->)?$/;
const CJK = /[\u2e80-\u9fff\uff00-\uffef]/;
// Lines of one paragraph. Between two Chinese ones there is no space.
const join = (a, b) => a + (CJK.test(a.at(-1)) && CJK.test(b[0]) ? "" : " ") + b;
// -> { title, blocks }
export function read(text) {
  const lines = clean(text).split("\n"), title = /^# (\S.*)$/.exec(lines[0])?.[1], blocks = [];
  if (!title) throw new Error("the first line must be the title, # …");
  const item = (line) => {
    if (/^(?:[-*+>] |#{1,6} |\d+[.)] |\[[ xX]\])/.test(ITEM.exec(line)[3])) no("this kind of list is not known here", line);
    return ITEM.exec(line);
  };
  const add = (list, [, indent, sign, words], line) => {
    if (list.ordered && Number.parseInt(sign, 10) !== list.items.length + 1) no(`this should be number ${list.items.length + 1}`, line);
    list.items.push({ text: words, inset: indent.length + sign.length + 1 });
  };
  const isOrdered = (m) => m[2] !== "-";
  let i = 1;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (line.startsWith("#")) {
      const [, signs, words, id] = HEADING.exec(line) ?? no("a heading is ## or ###", line);
      if (/#$/.test(words)) no("a heading has no # at its end", line);
      if (/-en$/.test(id ?? "")) no("an id must not end in -en: that is the English one's", line);
      blocks.push({ type: "heading", level: signs.length, text: words, id });
      i++;
    } else if (line.startsWith("|")) {
      const rows = [];
      for (; lines[i]?.startsWith("|"); i++) rows.push(/^\|(.*)\|\s*$/.exec(lines[i])?.[1].split("|").map((c) => c.trim()) ?? no("a row of a table ends with |", lines[i]));
      const [head, rule, ...body] = rows;
      if (!rule?.every((c) => /^-+$/.test(c)) || !body.length) no("under the first row of a table comes |---|---|, and then more rows", line);
      const odd = rows.find((r) => r.length !== head.length);
      if (odd) no(`this row has ${odd.length} cells, the first one has ${head.length}`, odd.join(" | "));
      blocks.push({ type: "table", head, body });
    } else if (ITEM.test(line)) {
      const first = item(line), list = { type: "list", ordered: isOrdered(first), items: [] };
      if (first[1]) no("a list starts at the left edge", line);
      for (; i < lines.length; i++) {
        const now = lines[i], last = list.items.at(-1);
        if (!now.trim()) { // more items of the same list may follow
          const next = lines.slice(i).find((l) => l.trim());
          if (next && ITEM.test(next) && (ITEM.exec(next)[1] || isOrdered(ITEM.exec(next)) === list.ordered)) continue;
          break;
        }
        if (ITEM.test(now)) {
          const m = item(now);
          if (!m[1]) { if (isOrdered(m) !== list.ordered) break; add(list, m, now); continue; }
          last.inner ??= { type: "list", ordered: isOrdered(m), items: [], at: m[1].length };
          if (m[1].length !== last.inner.at || m[1].length < last.inset || m[1].length > last.inset + 3 || isOrdered(m) !== last.inner.ordered) no("a list inside a list starts under the words of the item it belongs to, and has none inside it", now);
          add(last.inner, m, now);
        } else if (/^ {2,}\S/.test(now) && lines[i - 1].trim()) {
          const to = last.inner?.items.at(-1) ?? last;
          to.text = join(to.text, plain(now.trim()));
        } else break;
      }
      blocks.push(list);
    } else {
      let words = plain(line);
      for (i++; lines[i]?.trim() && !/^[#|]/.test(lines[i]) && !ITEM.test(lines[i]); i++) words = join(words, plain(lines[i]));
      blocks.push({ type: "paragraph", text: words });
    }
  }
  return { title, blocks };
}
function plain(line) {
  if (/^\s|^[>+*] |^(?:```|~~~)|^\d+\) |^(?:[-*_=] ?){2,}$|^=+$| {2}$/.test(line)) no("this Markdown is not known here", line);
  return line;
}
// The words of a block as HTML. to: { value(key), link(href) -> { href, keep }, linked }
export function words(text, to) {
  const left = (s) => {
    if (/[*`\\[\]]|~~|<(?=[a-z/!?])|\{\{|\}\}|https?:\/\/|&#?\w+;|(?<![\p{L}\p{N}])_(?=\S)|(?<=\S)_(?![\p{L}\p{N}])/iu.test(s)) no("this Markdown is not known here", s);
    return escape(s);
  };
  const PIECE = /\*\*(?!\s)(.+?)(?<!\s)\*\*|`([^`]+)`|(!?)\[([^[\]]+)\]\(([^()\s]+)\)|\{\{(\w+)\}\}/g;
  let out = "", at = 0;
  for (const m of text.matchAll(PIECE)) {
    const [all, bold, code, picture, label, href, key] = m;
    out += left(text.slice(at, m.index));
    at = m.index + all.length;
    if (bold) out += `<b>${words(bold, to)}</b>`;
    else if (code) out += `<code>${escape(code.replace(/\{\{(\w+)\}\}/g, (_, k) => to.value(k)))}</code>`;
    else if (key) out += key === "contactEmail" && !to.linked ? `<a href="mailto:${escape(to.value(key))}">${escape(to.value(key))}</a>` : escape(to.value(key));
    else {
      if (picture || to.linked) no("no picture, and no link in a link", all);
      const link = to.link(href.replace(/\{\{(\w+)\}\}/g, (_, k) => to.value(k)));
      out += `<a${link.keep ? " data-keep" : ""} href="${escape(link.href)}">${words(label, { ...to, linked: true })}</a>`;
    }
  }
  return out + left(text.slice(at));
}
export function html(blocks, to) {
  const say = (s) => words(s, to);
  const list = ({ ordered, items }) => { const tag = ordered ? "ol" : "ul"; return `<${tag}>\n${items.map((x) => `<li>${say(x.text)}${x.inner ? `\n${list(x.inner)}\n` : ""}</li>`).join("\n")}\n</${tag}>`; };
  // Three columns or more don't fit on a phone: there each row stands on its own (page.css), with the name of the column
  // in data-label. That takes a table's meaning from a screen reader, so the roles say it again.
  const table = ({ head, body }) => {
    const wide = head.length > 2, role = (r) => wide ? ` role="${r}"` : "", bare = head.map((h) => say(h).replace(/<[^>]*>/g, ""));
    const row = (cells, tag, r) => `<tr${role("row")}>${cells.map((c, i) => `<${tag}${tag === "th" ? ' scope="col"' : ""}${role(r)}${wide && tag === "td" && i ? ` data-label="${bare[i]}"` : ""}>${wide && tag === "td" ? `<span>${say(c)}</span>` : say(c)}</${tag}>`).join("")}</tr>`;
    return `<table${wide ? ' class="wide"' : ""}${role("table")}>\n<thead${role("rowgroup")}>${row(head, "th", "columnheader")}</thead>\n<tbody${role("rowgroup")}>\n${body.map((r) => row(r, "td", "cell")).join("\n")}\n</tbody>\n</table>`;
  };
  return blocks.map((b) => b.type === "heading" ? `<h${b.level} id="${b.at}">${say(b.text)}</h${b.level}>` : b.type === "table" ? table(b) : b.type === "list" ? list(b) : `<p>${say(b.text)}</p>`).join("\n");
}
const slug = (s) => s.toLowerCase().replace(/^\d+\.\s*/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
export const onGitHub = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");
export const headings = (doc) => doc.blocks.filter((b) => b.type === "heading");
// Both languages are on one page, so each heading has two ids: name, and name-en for the English one.
export function nameHeadings(zh, en) {
  const [a, b] = [headings(zh), headings(en)], taken = new Set();
  const off = a.findIndex((h, i) => h.level !== b[i]?.level || h.id !== b[i]?.id);
  if (off >= 0 || a.length !== b.length) throw new Error(`the two languages must have the same headings with the same ids; they part at "${(a[off] ?? b[a.length]).text}"`);
  a.forEach((h, i) => {
    const name = h.id ?? slug(b[i].text);
    if (!name || taken.has(name)) no("needs an id of its own: <!-- #name -->", b[i].text);
    taken.add(name);
    h.name = b[i].name = h.at = name;
    b[i].at = `${name}-en`;
  });
}

// ---- the pages ----
// The words between the tags are for whoever runs no script: i18n.js puts those of the language there.
const linksTo = (docs, up, { more = "", here } = {}) => `<nav class="policies" data-i18n-label="policy.label">${PAGES.map(({ name, key }) =>
  `<a${more}${name === here ? ' aria-current="page"' : ""} href="${up}${name}/" data-i18n="${key}">${escape(titleOf(docs[name]))}</a>`).join("")}</nav>`;
const titleOf = (doc) => LANGS.map((l) => doc[l].title).join(" · ");
// What must not be on a page: it was still a draft, or a value is missing.
export const LEFT = /\{\{|\}\}|待填|未定|\bTODO\b|【|律師確認|Lawyer to confirm|\bTBD\b|[（(]\s*(?:草稿|draft\b)|<!--\s*\/?draft/i;

// { "privacy/index.html": …, … } from the texts of docs/policies/ and scripts/policies/
function render(docsDir, templates, values, licenses = false) {
  const value = reader(values), docs = {}, template = fs.readFileSync(path.join(templates, "page.html"), "utf8"), out = {};
  const inFile = (file, f) => { try { return f(); } catch (e) { throw new Error(`docs/policies/${file}: ${e.message}`); } };
  for (const name of NAMES) {
    docs[name] = Object.fromEntries(LANGS.map((l) => [l, inFile(`${name}.${l}.md`, () => read(fs.readFileSync(path.join(docsDir, `${name}.${l}.md`), "utf8")))]));
    inFile(name, () => nameHeadings(docs[name]["zh-Hant"], docs[name].en));
  }
  for (const { name, about } of PAGES) {
    const articles = LANGS.map((lang) => inFile(`${name}.${lang}.md`, () => {
      const part = (doc, l, hash) => { // the heading that # names, in either way or as GitHub has it
        const h = headings(docs[doc][l]).find((x) => [x.name, x.at, onGitHub(x.text)].includes(hash));
        if (!h) throw new Error(`there is no heading #${hash} in ${doc}.${l}.md`);
        return `#${h.at}`;
      };
      const link = (href) => {
        if (/^(?:https:\/\/|mailto:)[^\s]+$/.test(href)) return { href };
        const [, file, hash] = /^([^#]*)(?:#(.+))?$/.exec(href) ?? [], [, doc, l] = /^([\w-]+)\.(zh-Hant|en)\.md$/.exec(file ?? "") ?? [];
        const at = (d, x) => (hash ? part(d, x, decodeURIComponent(hash)) : "");
        if (file === "" && hash) return { href: at(name, lang) };
        if (!NAMES.includes(doc)) throw new Error(`a link to ${href}, which is on no page`);
        return l === lang ? { href: `../${doc}/${at(doc, l)}`, keep: true } : { href: `../${doc}/?lang=${l}${at(doc, l)}` };
      };
      const to = { value: (key) => value(key, lang), link };
      return `<article lang="${lang}">\n<h1>${words(docs[name][lang].title, to)}</h1>\n${html(docs[name][lang].blocks, to)}\n</article>`;
    }));
    const title = titleOf(docs[name]), put = { name, title: escape(/Botdle/.test(title) ? title : `${title} · Botdle`), about: escape(about), articles: articles.join("\n"), links: linksTo(docs, "../", { more: " data-keep", here: name }), licenses: licenses ? lineTo("../", " data-keep") : "" };
    const page = template.replace(/\{\{(\w+)\}\}/g, (all, k) => put[k] ?? all), bad = LEFT.exec(page);
    if (bad) throw new Error(`${name}: the page still has "${page.slice(Math.max(0, bad.index - 30), bad.index + 50).replace(/\s+/g, " ").trim()}"`);
    out[`${name}/index.html`] = page;
  }
  return { docs, pages: out };
}

// Adds the pages and the links to `web`, a copy of web/, where the page of licenses already is if there is one. docs: a folder like docs/policies/, templates: like
// scripts/policies/, values: the text of values.json. -> what is still to be filled in; if there is any, `web` stays as it is.
export function addPolicies(web, docsDir, templates, values = fs.readFileSync(path.join(docsDir, "values.json"), "utf8")) {
  const left = pending(values);
  if (left.length) return left;
  const licenses = `${LICENSES}/index.html`, isThere = fs.existsSync(path.join(web, licenses)), { docs, pages } = render(docsDir, templates, values, isThere);
  for (const [file, text] of Object.entries(pages)) { fs.mkdirSync(path.join(web, path.dirname(file)), { recursive: true }); fs.writeFileSync(path.join(web, file), text); }
  for (const ext of ["css", "js"]) fs.copyFileSync(path.join(templates, `page.${ext}`), path.join(web, `policies.${ext}`));
  // In the settings they open beside the app, which may have something half written in it.
  for (const [file, places] of [["index.html", [linksTo(docs, ""), linksTo(docs, "", { more: ' target="_blank" rel="noopener"' })]], ["about/index.html", [linksTo(docs, "../")]], ...(isThere ? [[licenses, [linksTo(docs, "../", { more: " data-keep" })]]] : [])]) {
    const text = fs.readFileSync(path.join(web, file), "utf8").split(HERE);
    if (text.length !== places.length + 1) throw new Error(`${file}: ${HERE} must be there ${places.length} times, not ${text.length - 1}`);
    fs.writeFileSync(path.join(web, file), text.map((s, i) => s + (places[i] ?? "")).join(""));
  }
  return left;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = path.dirname(fileURLToPath(import.meta.url)), docs = path.join(here, "../docs/policies"), values = fs.readFileSync(path.join(docs, "values.json"), "utf8");
  if (process.argv[2] === "sample") console.log(sample(values));
  else {
    const left = pending(values);
    let wrong = "";
    try { render(docs, path.join(here, "policies"), left.length ? sample(values) : values); } catch (e) { wrong = e.message; }
    if (left.length) console.log(`Still to be filled in or done in docs/policies/values.json (${left.length}):\n${left.map((l) => `  ${l}`).join("\n")}`);
    if (wrong) console.log(`The documents can't be made into pages yet:\n  ${wrong}`);
    if (!left.length && !wrong) console.log("Everything is filled in: the next publish puts the policy pages online.");
    process.exitCode = left.length || wrong ? 1 : 0;
  }
}
