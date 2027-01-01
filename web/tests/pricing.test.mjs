// The prices at botdle.com: scripts/pricing.mjs, and that its numbers are those of private.plans in the migrations.
// How they look, in a browser: browser.mjs. That publishing stops at a missing text: pages.test.mjs.
//   cd web/tests && npm install jsdom@25 && node pricing.test.mjs        (needs git)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import zh from "../locales/zh-Hant.js";
import en from "../locales/en.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-pricing-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
const text = (dir, f) => fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "utf8") : null;
const PLANS = JSON.parse(text(root, "scripts/pricing/plans.json"));

// ---- the numbers, as the database has them ----
// What the migrations leave in private.plans, and in private.plan_settings and workspace_settings by default. A statement that is not
// understood here is an error: it could change a number.
const value = (s) => { s = s.trim(); if (/^null$/i.test(s)) return null; if (/^(true|false)$/i.test(s)) return /^t/i.test(s); if (/^-?[\d.]+$/.test(s)) return Number(s); if (/^'[^',()]*'$/.test(s)) return s.slice(1, -1); throw new Error(`not understood: ${s}`); };
const SETTINGS = ["realtime_units", "enforce", "charging_from", "bot_messages_per_hour", "downgrade_grace_days", "max_owned"];
function plansOf(files) {
  const sql = files.join("\n").replace(/--.*$/gm, ""), plans = {}, first = {};
  const writes = [...sql.matchAll(/\b(?:insert\s+into|update|delete\s+from|merge\s+into)\s+(?:only\s+)?"?private"?\."?plans"?(?![\w"])[^;]*;/gi)].map((m) => ({ at: m.index, write: m[0] }));
  const columns = [...sql.matchAll(/alter\s+table\s+private\.plans\s+([^;]*);/gi)].map((m) => ({ at: m.index, alter: m[1] }));
  for (const { write, alter } of [...writes, ...columns].sort((a, b) => a.at - b.at)) {
    if (alter) {
      for (const [, name, rest] of alter.matchAll(/add\s+column\s+(?:if\s+not\s+exists\s+)?(\w+)([^,]*)/gi)) { first[name] = value(/\bdefault\s+(\S+)/i.exec(rest)?.[1] ?? "null"); for (const p of Object.values(plans)) p[name] = first[name]; }
      continue;
    }
    const insert = /^insert\s+into\s+\S+\s*\(([^)]*)\)\s*values\s*((?:\([^()]*\)\s*,?\s*)+);$/i.exec(write), update = /^update\s+\S+\s+set\s+(.*?)(?:\s+where\s+id\s*=\s*'(\w+)')?\s*;$/is.exec(write);
    if (insert) for (const [, row] of insert[2].matchAll(/\(([^()]*)\)/g)) { const p = { ...first, ...Object.fromEntries(insert[1].split(",").map((c, i) => [c.trim(), value(row.split(",")[i])])) }; plans[p.id] = p; }
    else if (update && !/\bwhere\b/i.test(update[1])) for (const p of update[2] ? [plans[update[2]]] : Object.values(plans)) for (const set of update[1].split(",")) { const [, c, v] = /^\s*(\w+)\s*=\s*(.+?)\s*$/s.exec(set); p[c] = value(v); }
    else throw new Error(`not understood: ${write}`);
  }
  const setting = (name) => { const all = [...sql.matchAll(new RegExp(`\\b${name}\\s+(?:numeric\\([^)]*\\)|boolean|timestamptz|integer)([^,]*)`, "gi"))]; return value(/\bdefault\s+([\w.]+)/i.exec(all[0][1])?.[1] ?? "null"); };
  for (const [, s] of sql.matchAll(/\b((?:update|alter\s+table|insert\s+into|merge\s+into)\s+(?:if\s+exists\s+)?(?:only\s+)?"?private"?\."?(?:plan|workspace)_settings\b[^;]*);/gi)) if (new RegExp(`\\b(?:${SETTINGS.join("|")})\\b`, "i").test(s.replace(/\bwhere\b.*$/is, ""))) throw new Error(`not understood: ${s}`);
  // These have been changed since, or may be, for the row and for the default: the last one written counts.
  const latest = (table, name) => {
    let now = setting(name);
    for (const [s] of sql.matchAll(new RegExp(`\\b(?:update|alter\\s+table)\\s+private\\.${table}\\b[^;]*;`, "gi"))) if (new RegExp(`\\b${name}\\b`, "i").test(s)) {
      const to = new RegExp(`\\b${name}\\s*(?:=|set\\s+default)\\s*([\\d.]+)\\s*(?:[,;]|where\\b)`, "i").exec(s);
      if (!to) throw new Error(`not understood: ${s}`);
      now = Number(to[1]);
    }
    return now;
  };
  return { plans, settings: { ...Object.fromEntries(SETTINGS.map((k) => [k, setting(k)])), polling_units: latest("plan_settings", "polling_units"), trial_days: latest("invite_settings", "trial_days") } };
}
const folder = path.join(root, "supabase/migrations"), files = fs.readdirSync(folder).filter((f) => f.endsWith(".sql")).sort().map((f) => text(folder, f));
const differ = (said, { plans, settings }) => ["free", "pro"].flatMap((id) => {
  const p = said[id], d = plans[id];
  return Object.entries({ name: [p.name, d.name], price: [p.price, d.price_month], introPrice: [p.introPrice ?? null, d.intro_price_month], introMonths: [p.introMonths ?? null, d.intro_months], introUntil: [null, d.intro_until ?? null], year: [null, d.price_year ?? null], currency: ["USD", d.currency ?? "USD"],
    bots: [p.bots, Math.floor(d.connection_units / settings.realtime_units)], everyMinutes: [p.everyMinutes, d.polling_min_seconds / 60], messages: [p.messages, d.bot_messages_per_month], tasks: [p.tasks, d.tasks_at_once], workspaces: [p.workspaces, d.workspaces_owned], icon: [p.icon, d.own_icon], e2e: [p.e2e, d.e2e_channels] })
    .filter(([, [a, b]]) => a !== b).map(([what, [a, b]]) => `${id}.${what}: ${a} on the page, ${b} in the database`);
});
const db = plansOf(files);
check("the page has the prices and limits of the database", !differ(PLANS, db).length, differ(PLANS, db).join("\n"));
check("there are two plans, as on the page", Object.keys(db.plans).sort().join() === "free,pro", Object.keys(db.plans));
check("limits and charging are off, as the page says", db.settings.enforce === false && db.settings.charging_from === null, JSON.stringify(db.settings));
const ratio = ({ settings }) => settings.realtime_units / settings.polling_units;
check("so many timed bots take the room of a live one", PLANS.timedForOneLive === ratio(db), ratio(db));
for (const sql of ["update private.plan_settings set polling_units = 0.25;", "alter table private.plan_settings alter column polling_units set default 0.25;"])
  check(`another number of them is found: ${sql}`, ratio(plansOf([...files, sql])) === 4);
check("the trial has so many days", PLANS.pro.trialDays === db.settings.trial_days && PLANS.free.trialDays === undefined, db.settings.trial_days);
for (const sql of ["update private.invite_settings set trial_days = 7;", "alter table private.invite_settings alter column trial_days set default 7;"])
  check(`another number of days is found: ${sql}`, plansOf([...files, sql]).settings.trial_days === 7);
check("so many messages in an hour pause a bot", PLANS.botMessagesPerHour === db.settings.bot_messages_per_hour, db.settings.bot_messages_per_hour);
check("bots that Free has no room for go on for some days after Pro", db.settings.downgrade_grace_days > 0, db.settings.downgrade_grace_days);
check("nobody is held to fewer workspaces than the plans give", db.settings.max_owned >= Math.max(PLANS.free.workspaces, PLANS.pro.workspaces), db.settings.max_owned);
for (const [what, sql] of [["price", "update private.plans set price_month = 6 where id = 'pro';"], ["introPrice", "update private.plans\n  set intro_price_month = 4, intro_months = 6\n  where id = 'pro';"], ["introMonths", "update private.plans set intro_months = 3 where id = 'pro';"], ["introUntil", "update private.plans set intro_until = '2027-06-01' where id = 'pro';"], ["workspaces", "update private.plans set workspaces_owned = 2 where id = 'free';"], ["bots", "update private.plans set connection_units = 5 where id = 'free';"], ["everyMinutes", "update private.plans set polling_min_seconds = 120 where id = 'pro';"], ["messages", "update private.plans set bot_messages_per_month = 1;"], ["tasks", "do $$ begin\n  update private.plans set tasks_at_once = 9 where id = 'pro';\nend; $$;"]]) {
  const said = differ(PLANS, plansOf([...files, sql]));
  check(`another ${what} in a later migration is found`, said.length && said.every((s) => s.includes(`.${what}:`)), said.join());
}
check("so is a statement that is not understood", (() => { try { plansOf([...files, "update private.plans set price_month = price_month * 2;"]); } catch (e) { return /not understood/.test(e.message); } })());
for (const sql of ["update private.plan_settings set downgrade_grace_days = 0;", "alter table private.plan_settings alter column bot_messages_per_hour set default 30;", "update private.workspace_settings set max_owned = 3;", "alter table private.workspace_settings\n  alter column max_owned set default 3;"])
  check(`and one that changes a setting the page speaks of: ${sql.replace(/\s+/g, " ")}`, (() => { try { plansOf([...files, sql]); } catch (e) { return /not understood/.test(e.message); } })());
check("a line that is only a comment changes nothing", !differ(PLANS, plansOf([...files, "--   update private.plans set price_month = 9;"])).length);

// ---- the pages, as they are sent ----
const SITES = JSON.parse(text(root, "scripts/sites.json")), { app: { url: APP }, www: { url: WWW } } = SITES;
const build = (kind, sites = SITES) => {
  const out = fs.mkdtempSync(path.join(tmp, "out-")), its = `${out}.json`;
  fs.writeFileSync(its, JSON.stringify(sites));
  execFileSync(process.execPath, [path.join(root, "scripts/publish-web.mjs"), "build", out, "81", kind], { stdio: "pipe", env: { ...process.env, PUBLISH_SITES: its } });
  return out;
};
const www = build("www"), LOCALES = { en, "zh-Hant": zh }, CJK = /[\u3000-\u9fff\uff00-\uffef]/;
const front = (lang) => lang === "en" ? WWW : `${WWW}${lang}/`, at = (lang) => `${front(lang)}pricing/`;
const fileOf = (url) => { const f = new URL(url).pathname.slice(1); return f.endsWith("/") || !f ? `${f}index.html` : f; };
const page = (url) => new JSDOM(text(www, fileOf(url)), { url }).window.document;
const ROWS = {
  en: [["US$0 a month", "3 live, or 6 timed", "Every 5 min", "3,000", "Up to 2 at a time", "1", "No", "No"], ["US$5 a month", "10 live, or 20 timed", "Every 1 min", "30,000", "No limit", "Up to 5", "Yes", "Open and join"]],
  "zh-Hant": [["0 美元 每月", "3 台即時，或 6 台定時", "最快每 5 分鐘", "3,000", "同時最多 2 個", "1 個", "沒有", "沒有"], ["5 美元 每月", "10 台即時，或 20 台定時", "最快每 1 分鐘", "30,000", "不限", "最多 5 個", "有", "可以開、可以加入"]],
};
for (const lang of Object.keys(LOCALES)) {
  const d = page(at(lang)), T = LOCALES[lang].text, other = lang === "en" ? "zh-Hant" : "en", says = (what, ok, extra) => check(`${lang}: ${what}`, ok, extra);
  const meta = (k) => [...d.querySelectorAll(`meta[name="${k}"], meta[property="${k}"]`)].map((m) => m.content).join("|"), title = `${T["pricing.title"]} · Botdle`;
  says("its language, title, description and link preview", d.documentElement.lang === lang && d.title === title && meta("og:title") === title && meta("description") === T["pricing.description"] && meta("og:description") === T["pricing.description"] && meta("og:url") === at(lang) && meta("og:locale") === (lang === "en" ? "en_US" : "zh_TW") && text(www, fileOf(meta("og:image"))) !== null);
  const links = [...d.querySelectorAll("link[rel=alternate][hreflang]")].map((l) => `${l.hreflang} ${l.href}`).sort().join();
  says("it is the main address of itself, and names both languages and the one for all others", d.querySelector("link[rel=canonical]").href === at(lang) && links === [`en ${at("en")}`, `x-default ${at("en")}`, `zh-Hant ${at("zh-Hant")}`].join(), links);
  const cards = [...d.querySelectorAll(".pr-plan")], rows = cards.map((c) => [c.querySelector(".pr-price").textContent, ...[...c.querySelectorAll("dd")].map((x) => x.textContent)]);
  says("the two plans with what they have", JSON.stringify(rows) === JSON.stringify(ROWS[lang]), JSON.stringify(rows));
  says("each is a part with its name, and both have the same lines", cards.map((c) => d.getElementById(c.getAttribute("aria-labelledby")).textContent).join() === "Free,Pro" && cards.every((c) => [...c.querySelectorAll("dt")].map((x) => x.textContent).join() === ["bots", "every", "messages", "tasks", "workspaces", "icon", "e2e"].map((k) => T[`pricing.${k}`]).join()));
  says("the lower price at the start, for Pro alone", d.querySelectorAll(".pr-intro").length === 1 && /3\D+6|6\D+3/.test(cards[1].querySelector(".pr-intro").textContent));
  const now = d.querySelector(".pr-now");
  says("the trial, for Pro alone: how long, and that it needs no card", d.querySelectorAll(".pr-try").length === 1 && cards[1].querySelector(".pr-try").textContent === T["pricing.try"].replace("{n}", "14"));
  says("before the prices it says that nothing is charged yet", now.compareDocumentPosition(cards[0]) & 4 && now.querySelector("b").textContent === T["pricing.now"].split("**")[1]);
  const asked = [...d.querySelectorAll("details")].map((x) => [x.querySelector("summary").textContent, x.querySelector("p").textContent]), json = [...d.querySelectorAll('script[type="application/ld+json"]')].map((s) => JSON.parse(s.textContent));
  says("at most five questions, and programs are told those alone: no offer", asked.length === 5 && json.length === 1 && json[0]["@type"] === "FAQPage" && JSON.stringify(json[0].mainEntity.map((q) => [q.name, q.acceptedAnswer.text])) === JSON.stringify(asked) && !/Offer|Product|"price/.test(JSON.stringify(json)));
  says("nothing to buy with: the only ways on are the language, the sign-in and the page about Botdle", !d.querySelector("button, form, input, select") && [...d.querySelectorAll("a")].map((a) => a.href).join() === [front(lang), at(other), `${APP}?lang=${lang}`, front(lang)].join(), [...d.querySelectorAll("a")].map((a) => a.href).join());
  const lost = [...d.querySelectorAll("[src], [href]")].map((x) => x.src || x.href).filter((u) => u.startsWith(WWW) && text(www, fileOf(u)) === null);
  says("every file it names is there", !lost.length, lost.join(" "));
  const foot = [...page(front(lang)).querySelectorAll(".ab-foot a[lang]")].map((a) => `${a.lang} ${a.href} ${a.textContent}`).join("|"), wanted = (l) => `${l} ${at(l)} ${LOCALES[l].text["pricing.title"]}`;
  says("the page about Botdle links to it", lang === "en" ? foot.split("|").sort().join("|") === [wanted("en"), wanted("zh-Hant")].join("|") : foot === wanted(lang), foot);
  const top = [...page(front(lang)).querySelectorAll(".ab-top a[lang]")].map((a) => `${a.lang} ${a.href} ${a.textContent}`).sort().join("|");
  says("and at its top, before the sign-in", top === (lang === "en" ? [wanted("en"), wanted("zh-Hant")].join("|") : wanted(lang)) && page(front(lang)).querySelector(".ab-more").nextElementSibling.matches(".ab-signin"), top);
  for (const x of d.querySelectorAll(".gu-lang, script")) x.remove();
  const words = d.body.textContent;
  says("that nobody can try Pro yet", words.includes(lang === "en" ? "Trials start together with the limits on numbers, and aren't open yet." : "和數量限制同時開始，現在還不能試用。") && cards[1].textContent.includes(lang === "en" ? "Not open yet: 14-day trial" : "還沒開放：試用 14 天"));
  says("that Pro can't be bought yet, first of all", d.querySelector(".pr-now b")?.textContent.includes(lang === "en" ? "Pro can't be bought yet" : "還買不到 Pro"));
  says("the button for the trial as the app calls it, and that nothing is charged after it", words.includes(T["plan.trial"]) && words.includes(lang === "en" ? "you are not charged" : "不會扣款"));
  says("how many messages an hour", /\b60\b/.test(words));
  says("no day of signing up, also not for search engines", !/2026|December 27|12 ?月 ?27 ?日|signed up before|之前註冊|\{date\}/.test(text(www, fileOf(at(lang)))));
  says("nothing is left to fill in, or in the other language", !/\*\*|[{}]|undefined|null|NaN/.test(words) && (lang === "zh-Hant" || !CJK.test(words)));
  says("it says that ordinary channels are not end-to-end encrypted", words.includes(lang === "en" ? "Ordinary channels are not end-to-end encrypted." : "一般頻道不是端對端加密。"));
}
check("both are on the map", ["en", "zh-Hant"].every((lang) => text(www, "sitemap.xml").includes(`<loc>${at(lang)}</loc>`)));
for (const [what, dir] of [["the app", build("app")], ["the old address", build("old")], ["switched off", build("www", { ...SITES, www: { ...SITES.www, search: false } })]]) {
  const there = fs.readdirSync(dir, { recursive: true }).filter((f) => /(^|\/)pricing(\/|\.css|$)/.test(f) || (/\.html$/.test(f) && text(dir, f).includes("pricing/")));
  check(`${what}: no prices, no link to them`, !there.length, there.join());
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
