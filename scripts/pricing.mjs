// The prices at botdle.com/pricing/ and /zh-Hant/pricing/, and the link to them at the foot of the page about Botdle.
// publish-web.mjs adds them to the copy of web/ for www while "search" is true there (pages.mjs). They are made as the
// guides are (guides.mjs): each page in one language, by its address, with no script but theme.js.
// The numbers are in pricing/plans.json, once for both languages; pricing.test.mjs holds them against private.plans of
// the database. The words are in web/locales/, "pricing.…". Nothing can be bought here, and no program is told of an offer.
// To look at them: node scripts/publish-web.mjs build /tmp/site 1 www && python3 -m http.server -d /tmp/site
import fs from "fs";
import path from "path";
import { frame, nav } from "./guides.mjs";
import { MAIN, OG, escape, forPrograms, inLang, previews, readLocales, urls, wording } from "./pages.mjs";

const FILE = "pricing/index.html", LANGS = Object.keys(OG);
const FAQ = [
  ["pricing.faq.when", "pricing.faq.when.text"],
  ["pricing.faq.over", "pricing.faq.over.text"],
  ["pricing.faq.ai", "pricing.faq.ai.text"],
  ["pricing.faq.end", "pricing.faq.end.text"],
  ["pricing.faq.workspaces", "pricing.faq.workspaces.text"],
];

// The numbers in `from`/scripts/pricing/, or null without that folder. links: as in guides.mjs.
export function readPricing(from) {
  const file = path.join(from, "scripts/pricing/plans.json");
  if (!fs.existsSync(file)) return null;
  const links = (lang, locales) => (lang === MAIN ? LANGS : [lang])
    .map((l) => `<a lang="${l}" href="${l === lang ? "" : `${l}/`}pricing/">${escape(wording(l, locales[l]).t("pricing.title"))}</a>`).join("");
  return { ...JSON.parse(fs.readFileSync(file, "utf8")), mark: "<!-- pricing -->", links, files: [FILE] };
}

function render(lang, { free, pro, botMessagesPerHour, timedForOneLive, e2eBefore }, template, locales, { www, app }) {
  const { t, html } = wording(lang, locales[lang]), at = urls(www, FILE), n = (x) => new Intl.NumberFormat(lang).format(x), price = (x) => t("pricing.price", { n: n(x) });
  const date = new Intl.DateTimeFormat(lang, { dateStyle: "long", timeZone: "UTC" }).format(new Date(e2eBefore));
  const card = (id, p) => {
    const has = (yes, words = "pricing.yes") => [t(yes ? words : "pricing.no"), yes ? "" : ' class="pr-no"'];
    const rows = [
      ["pricing.bots", t("pricing.bots.most", { live: n(p.bots), timed: n(p.bots * timedForOneLive) })], ["pricing.every", t("pricing.every.least", { n: n(p.everyMinutes) })], ["pricing.messages", n(p.messages)],
      ["pricing.tasks", p.tasks === null ? t("pricing.tasks.all") : t("pricing.tasks.most", { n: n(p.tasks) })],
      ["pricing.workspaces", t(p.workspaces === 1 ? "pricing.just" : "pricing.most", { n: n(p.workspaces) })],
      ["pricing.icon", ...has(p.icon)], ["pricing.e2e", ...has(p.e2e, "pricing.e2e.yes")],
    ];
    return `<section class="pr-plan" aria-labelledby="${id}">
<h2 id="${id}">${escape(p.name)}</h2>
<p class="pr-price"><b>${escape(price(p.price))}</b> ${escape(t("pricing.month"))}</p>
${p.introPrice === undefined ? "" : `<p class="pr-intro">${escape(t("pricing.intro", { price: price(p.introPrice), n: n(p.introMonths) }))}</p>\n`}${p.trialDays === undefined ? "" : `<p class="pr-try">${escape(t("pricing.try", { n: n(p.trialDays) }))}</p>\n`}<dl>
${rows.map(([key, value, mark = ""]) => `<div><dt>${escape(t(key))}</dt><dd${mark}>${escape(value)}</dd></div>`).join("\n")}
</dl>
</section>`;
  };
  const how = [["pricing.account", "pricing.account.text"], ["pricing.light", "pricing.light.text", { n: n(timedForOneLive) }], ["pricing.trial", "pricing.trial.text", { n: n(pro.trialDays) }], ["pricing.icon", "pricing.icon.text"], ["pricing.locked", "pricing.locked.text", { date }]].map(([what, says, values]) => `<div><h3>${escape(t(what))}</h3><p>${escape(t(says, values))}</p></div>`);
  const asked = FAQ.map(([q, a]) => [t(q), t(a, { free: n(free.workspaces), pro: n(pro.workspaces), hour: n(botMessagesPerHour), date })]);
  const title = `${t("pricing.title")} · Botdle`, description = t("pricing.description");
  return frame(template, FILE, lang, {
    title, front: "../", css: "pricing.css",
    head: [...previews({ title, description, type: "website", image: `${www}about/shots/link.png` }, lang, at),
      forPrograms({ "@type": "FAQPage", url: at[lang], name: title, description, inLanguage: lang, mainEntity: asked.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) })].join("\n"),
    article: `<article class="pr">
<h1>${escape(t("pricing.title"))}</h1>
<p class="pr-now">${html("pricing.now")}</p>
<div class="pr-plans">
${card("free", free)}
${card("pro", pro)}
</div>
<h2>${escape(t("pricing.how"))}</h2>
<div class="ab-privacy">
${how.join("\n")}
</div>
<div class="ab-faq">
<h2>${escape(t("about.faq.title"))}</h2>
<div>
${asked.map(([q, a]) => `<details><summary>${escape(q)}</summary><p>${escape(a)}</p></details>`).join("\n")}
</div>
</div>
</article>`,
    more: nav(lang, t("guides.about"), [["../", t("guides.about")]]),
  }, locales, app);
}

// Adds the pages to `web`, the copy of web/ for www. from: the folder with scripts/pricing/, scripts/guides/ and scripts/policies/.
export async function addPricing(web, sites, pricing, from) {
  const locales = await readLocales(web), read = (f) => fs.readFileSync(path.join(from, "scripts", f), "utf8"), template = read("guides/page.html");
  for (const lang of LANGS) {
    const file = path.join(web, inLang(FILE, lang));
    let page;
    try { page = render(lang, pricing, template, locales, { www: sites.www.url, app: sites.app.url }); } catch (e) { throw new Error(`the prices in ${lang}: ${e.message}`); }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, page);
  }
  fs.writeFileSync(path.join(web, "pricing.css"), ["policies/page.css", "guides/page.css", "pricing/page.css"].map(read).join("\n"));
}
