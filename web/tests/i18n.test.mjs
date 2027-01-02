// The language files and how the page picks one: web/i18n.js and web/locales/.
//   cd web/tests && node i18n.test.mjs        (needs nothing installed)
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(web, f), "utf8");
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };

// A copy that Node reads as modules, whatever folder this is in.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-i18n-"));
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(path.join(web, "i18n.js"), path.join(tmp, "i18n.js"));
fs.cpSync(path.join(web, "locales"), path.join(tmp, "locales"), { recursive: true });

// Just enough of a browser for i18n.js.
let device = ["ja-JP"], href = "https://example.com/", store = {}, blocked = false, run = 0;
globalThis.document = { querySelectorAll: () => [], documentElement: {} };
Object.defineProperty(globalThis, "navigator", { configurable: true, get: () => ({ languages: device, language: device[0] }) });
Object.defineProperty(globalThis, "location", { configurable: true, get: () => ({ href }) });
globalThis.history = { replaceState: (a, b, to) => { href = to; } };
const ok = (f) => { if (blocked) throw new Error("storage is blocked"); return f(); };
globalThis.localStorage = { getItem: (k) => ok(() => store[k] ?? null), setItem: (k, v) => ok(() => { store[k] = v; }), removeItem: (k) => ok(() => { delete store[k]; }) };
// The page opened anew.
const open = (o) => { ({ device = ["ja-JP"], href = "https://example.com/", store = {}, blocked = false } = o); return import(`${path.join(tmp, "i18n.js")}?run=${++run}`); };

// --- every language has every text
const { LOCALES } = await open({});
const names = Object.keys(LOCALES), en = LOCALES.en.text, keys = Object.keys(en);
const listed = names.map((n) => `${n}.js`).sort().join(), there = fs.readdirSync(path.join(web, "locales")).sort().join();
check("every file in locales/ is listed in i18n.js", listed === there, `${there} / ${listed}`);
const forms = (v) => typeof v === "string" ? [v] : Object.values(v);
const holes = (v) => [...new Set(forms(v).flatMap((s) => s.match(/\{\w+\}/g) ?? []))].sort().join();
const marks = (v) => forms(v).map((s) => `${(s.match(/\*\*/g) ?? []).length}/${(s.match(/`/g) ?? []).length}`)[0];
for (const n of names) {
  const text = LOCALES[n].text, mine = Object.keys(text);
  const missing = keys.filter((k) => !(k in text)), extra = mine.filter((k) => !(k in en));
  check(`${n}: no key is missing and none is left over`, !missing.length && !extra.length, `missing: ${missing.join(" ")}  extra: ${extra.join(" ")}`);
  check(`${n}: no key is there twice`, (read(`locales/${n}.js`).match(/^ {4}"[\w.]+":/gm) ?? []).length === mine.length);
  const blank = mine.filter((k) => forms(text[k]).some((s) => typeof s !== "string" || !s.trim()));
  check(`${n}: no text is empty`, !blank.length, blank.join(" "));
  const off = mine.filter((k) => k in en && (holes(text[k]) !== holes(en[k]) || marks(text[k]) !== marks(en[k])));
  check(`${n}: the same {values}, bold and code as in English`, !off.length, off.join(" "));
  const needed = new Intl.PluralRules(n).resolvedOptions().pluralCategories;
  const plural = mine.filter((k) => typeof text[k] !== "string" && (needed.some((c) => !(c in text[k])) || !holes(text[k]).includes("{n}")));
  check(`${n}: a text that depends on {n} has every form the language needs (${needed.join(", ")})`, !plural.length, plural.join(" "));
  check(`${n}: has a name, a test for the device's language and a way to write times`, LOCALES[n].name && LOCALES[n].matches.test(n) && new Date().toLocaleTimeString(LOCALES[n].dates([])));
}
const CJK = /[\u3000-\u9fff\uff00-\uffef]/;
check("the English texts have no Chinese in them", !keys.filter((k) => forms(en[k]).some((s) => CJK.test(s))).length, keys.filter((k) => forms(en[k]).some((s) => CJK.test(s))).join(" "));

// --- the page uses them
const pages = ["index.html", "oauth/consent/index.html", "about/index.html"], code = ["app.js", "message-text.js", "progress.js", "el.js", "dms.js", "boot.js", "secret.js", "secret-rooms.js", "secret-share.js", "home.js", "devices.js", "passkeys.js", "human.js", "phone.js", "push.js", "oauth/consent/consent.js", ...pages, ...["policies", "licenses"].flatMap((f) => [`${f}.mjs`, `${f}/page.html`, `${f}/page.js`]).concat("guides.mjs", "pricing.mjs").map((f) => `../scripts/${f}`)].map(read).join("\n"); // the last ones: the policy pages, the page of licenses, the guides and the prices
const used = new Set([...code.matchAll(/data-i18n(?:-label|-title|-placeholder)?="([\w.]+)"/g), ...code.matchAll(/"([a-z][\w]*(?:\.[\w]+)*)"/g)].map((m) => m[1]));
const inHtml = [...code.matchAll(/data-i18n(?:-label|-title|-placeholder)?="([\w.]+)"/g)].map((m) => m[1]);
const called = [...code.matchAll(/\b(?:t|parts|fail)\("([\w.]+)"/g), ...code.matchAll(/"(home\.\w+\.\w+)"/g)].map((m) => m[1]);
const unknown = [...inHtml, ...called].filter((k) => !(k in en));
check("every text the page asks for exists", inHtml.length > 80 && called.length > 100 && !unknown.length, unknown.join(" "));
// Keys put together in code, by what they start with.
const built = ["work.most.", "work.log.", "hours", "lang.auto", "step.", "now.", "seen.", "box.", "why.", "card.", "task.", "approval.", "notice.", "kind.", "file.cannot.", "viewer.pdf.", "viewer.office.", "pdf.", "office.", "what.", "pair.", "every.", "guard.", "brief.", "face.", "roster.", "guide.", "link.status.", "friends.state.", "audit.role.", "audit.group.", "audit.kind.", "option.", "upd.why.", "upd.request.", "upd.os.", "e2e.state.", "e2e.go.", "e2e.bar.", "e2e.outdated.", "e2e.mark."];
const idle = keys.filter((k) => !used.has(k) && !built.some((b) => k.startsWith(b)));
check("no text is left over that nothing uses", !idle.length, idle.join(" "));
const frames = ["pdf", "office"].flatMap((f) => { const s = read(`${f}-view.html`); return [...s.matchAll(/\b(?:t|missing)\("([\w.]+)"|why: "([\w.]+)"/g)].map((m) => `${f}.${m[1] ?? m[2]}`); });
check("every text the preview frames ask for exists", frames.length > 20 && !frames.filter((k) => !(k in en)).length, frames.filter((k) => !(k in en)).join(" "));
// Text written straight into the page would show in one language only.
// (Link previews read <meta> without running the page, so there it has to be.)
const strip = (s) => s.replace(/<!--[\s\S]*?-->/g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\/\/ .*$/gm, "");
const written = [...pages.map(read), read("oauth/consent/consent.js"), read("app.js"), read("message-text.js"), read("progress.js"), read("el.js"), read("dms.js"), read("secret.js"), read("secret-rooms.js"), read("secret-share.js"), read("home.js"), read("devices.js"), read("passkeys.js"), read("phone.js"), read("push.js"), read("i18n.js")].flatMap((s) => strip(s).split("\n")).filter((l) => CJK.test(l) && !/^<meta (name|property)="[\w:]+" content=/.test(l) && !/^const (MARKS|NOTICE|UNREADABLE|CHANNEL_LINE) = /.test(l) && !/"＋"\), ` \$\{t\("hops\.unit"\)/.test(l));
check("no text is written in the code or the HTML instead of in locales/", !written.length, written.join("\n"));

// --- one word for each thing
// A task is 任務 / task, never 工作. 工作區 (workspace), 工作表 (sheet) and 工作階段 (session) are other things.
const WORK = /工作(?![區表]|階段)/;
const ALLOWED = [ // the key, the words in it that may stay, and why
  ["search.words.work", " 工作 ", "not shown: who types the old word still finds the tasks"],
  ["devices.assistants.help", "在頻道裡工作", "the verb: bots work in channels"],
];
const zhText = LOCALES["zh-Hant"].text;
const stale = Object.keys(zhText).filter((k) => forms(zhText[k]).some((s) => WORK.test(ALLOWED.reduce((left, [key, words]) => key === k ? left.replace(words, "") : left, s))));
check("no text calls a task 工作", !stale.length, stale.join(" "));
check("... and every exception is still needed", ALLOWED.every(([k, words]) => zhText[k]?.includes(words)));
const shown = [...pages, "office-view.html", "pdf-view.html", "human-check/index.html", "llms.txt"].filter((f) => fs.existsSync(path.join(web, f)));
const staleIn = shown.filter((f) => WORK.test(read(f).replace(/<!--[\s\S]*?-->/g, "")));
check("... nor does a page written outside locales/", shown.length >= 5 && !staleIn.length, staleIn.join(" "));
// In English "work" is also a verb, so only where the list and its tasks are named. "didn't work" is the verb there.
const named = keys.filter((k) => forms(en[k]).some((s) => /^Work$|[“"]Work[”"]|\bwork (cards?|lists?|items?)\b/i.test(s) || (/^(work|about\.relay)(\.|$)/.test(k) && /(?<!n't )\bwork\b/i.test(s))));
check("no English text calls the tasks Work", en["work.title"] === "Tasks" && !named.length, named.join(" "));
check("searching for the old word finds the tasks, in both languages", /工作/.test(zhText["search.words.work"]) && /\bwork\b/.test(en["search.words.work"]));
// A phone has nothing at the bottom left: what it speaks of is in the drawer.
const corner = names.flatMap((n) => Object.entries(LOCALES[n].text).filter(([, v]) => forms(v).some((s) => /左下|(bottom|lower)[ -]left/i.test(s))).map(([k]) => `${n}:${k}`));
check("no text sends the reader to the bottom left", !corner.length, corner.join(" "));

// --- which language
const lang = async (o) => (await open(o)).lang;
for (const [d, want] of [[["zh-TW"], "zh-Hant"], [["zh-Hant-HK", "en"], "zh-Hant"], [["zh-CN"], "zh-Hant"], [["en-GB"], "en"], [["ja-JP"], "en"], [["ja-JP", "zh-TW"], "zh-Hant"], [["fr"], "en"], [[], "en"]]) {
  const got = await lang({ device: d });
  check(`a device in ${d.join(", ") || "no language"} gets ${want}`, got === want, got);
}
check("Cantonese and Mandarin under their own codes are Chinese too", await lang({ device: ["yue-Hant-HK", "en-HK"] }) === "zh-Hant" && await lang({ device: ["cmn-Hans-CN"] }) === "zh-Hant");
const start = pages.map((f) => [f, read(f)]);
const picks = (f, s) => f === "index.html" ? /<script src="early\.js"><\/script>[\s\S]*<\/head>/.test(s) // loading.test.mjs: as i18n.js does
  : /<script type="module" blocking="render" src="[./]*i18n\.js"><\/script>[\s\S]*<\/head>/.test(s);
check("no page says a language by itself, and none is drawn before one is picked", start.every(([f, s]) => /<html>/.test(s) && picks(f, s)), start.map(([f]) => f).join(" "));
check("the choice made here comes before the device", await lang({ device: ["zh-TW"], store: { "botdle.lang": "en" } }) === "en");
check("a choice this page no longer has is ignored", await lang({ device: ["zh-TW"], store: { "botdle.lang": "xx" } }) === "zh-Hant" && await lang({ device: ["zh-TW"], store: { "botdle.lang": "toString" } }) === "zh-Hant");
check("?lang= in the address comes first and is not kept", await lang({ device: ["zh-TW"], store: { "botdle.lang": "zh-Hant" }, href: "https://example.com/?lang=en" }) === "en" && store["botdle.lang"] === "zh-Hant");
check("blocked storage doesn't stop the page", await lang({ device: ["zh-TW"], blocked: true }) === "zh-Hant");

// --- switching, plurals, times
let m = await open({ device: ["zh-TW"], href: "https://example.com/?lang=en&x=1" });
let told = 0; m.onLang(() => told++);
m.setLang("zh-Hant");
check("picking a language keeps it, tells the page and takes ?lang= out of the address", m.lang === "zh-Hant" && store["botdle.lang"] === "zh-Hant" && told === 1 && href === "https://example.com/?x=1" && document.documentElement.lang === "zh-Hant", href);
m.setLang("en");
check("one and many", m.t("ago.hours", { n: 1 }) === "1 hour ago" && m.t("ago.hours", { n: 2 }) === "2 hours ago" && m.t("bot.revoke.done", { n: 0 }).includes("0 unfinished messages"));
check("a value with { } or $ in it stays as it is", m.t("save.failed", { why: "{n} $& $1" }) === "Not saved: {n} $& $1");
const noon = new Date(2026, 0, 5, 15, 4, 9);
device = ["en-US"]; const us = m.time(noon); device = ["en-GB"]; const gb = m.time(noon); device = ["ja-JP"]; const jp = m.time(noon);
check("English times follow the device's region", /^3:04\sPM$/.test(us) && gb === "15:04" && jp === us, `${us} ${gb} ${jp}`);
// Midnight and noon, by the clock where the reader is: 12:28 alone, or 24:28, would leave them guessing.
const FULL = { dateStyle: "short", timeStyle: "short" }, zone = process.env.TZ;
for (const tz of ["Asia/Taipei", "UTC", "America/New_York", "Asia/Kolkata"]) {
  process.env.TZ = tz;
  const [midnight, midday] = [new Date(2026, 0, 5, 0, 28, 9), new Date(2026, 0, 5, 12, 5, 9)], plain = (s) => s.replace(/\s/g, " "); // some browsers put a narrow space before AM
  const all = () => [midnight, midday].flatMap((at) => [m.time(at), m.time(at, true), m.date(at, FULL), m.date(at, { ...FULL, dateStyle: "medium" })]).map(plain).join(" | ");
  const says = (name, want) => { const got = all(); check(`${name}, ${tz}: midnight and noon`, got === want, got); };
  m.setLang("zh-Hant");
  says("Chinese has 24 hours", "00:28 | 00:28:09 | 2026/1/5 00:28 | 2026年1月5日 00:28 | 12:05 | 12:05:09 | 2026/1/5 12:05 | 2026年1月5日 12:05");
  m.setLang("en"); device = ["en-US"];
  says("English in the US has AM and PM", "12:28 AM | 12:28:09 AM | 1/5/26, 12:28 AM | Jan 5, 2026, 12:28 AM | 12:05 PM | 12:05:09 PM | 1/5/26, 12:05 PM | Jan 5, 2026, 12:05 PM");
  device = ["en-GB"];
  says("English in the UK has 24 hours", "00:28 | 00:28:09 | 05/01/2026, 00:28 | 5 Jan 2026, 00:28 | 12:05 | 12:05:09 | 05/01/2026, 12:05 | 5 Jan 2026, 12:05");
  device = ["ja-JP"];
}
if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
const own = fs.readdirSync(web).filter((f) => f.endsWith(".js") && f !== "i18n.js").concat("oauth/consent/consent.js").filter((f) => /toLocale(Date|Time)?String|DateTimeFormat/.test(read(f)));
check("every time and date on the page is written by i18n.js", !own.length, own.join(" "));
m.setLang("");
check("following the device again", m.lang === "en" && !("botdle.lang" in store));
// Beside a picker (the sign-in page): the language in use by its name, also when it follows the device.
const shows = {}; document.querySelectorAll = (s) => s === "[data-lang-name]" ? [shows] : [];
for (const [d, code, want] of [["zh-TW", "", "zh-Hant"], ["zh-TW", "en", "en"], ["en-GB", "", "en"], ["en-GB", "zh-Hant", "zh-Hant"]]) {
  delete shows.textContent; m = await open({ device: [d], store: code ? { "botdle.lang": code } : {} });
  check(`a device in ${d}, ${code || "nothing"} picked: the page names ${want} as it opens`, shows.textContent === LOCALES[want].name, shows.textContent);
  for (const [to, then] of [["en", "en"], ["zh-Hant", "zh-Hant"], ["", d === "zh-TW" ? "zh-Hant" : "en"]]) { m.setLang(to); check(`... and ${then} after ${to || "following the device"} is picked`, shows.textContent === LOCALES[then].name, shows.textContent); }
}
document.querySelectorAll = () => [];

// A page that is always in one language (scripts/pages.mjs), and the one that it leads to.
const gone = [], fixed = (o) => { document.documentElement = { lang: "zh-Hant", dataset: { home: "../" } }; gone.length = 0; return open({ href: "https://example.com/zh-Hant/", ...o }); };
Object.defineProperty(globalThis, "location", { configurable: true, get: () => ({ href, assign: (to) => gone.push(to) }) });
for (const o of [{ device: ["en-US"] }, { store: { "botdle.lang": "en" } }, { href: "https://example.com/zh-Hant/?lang=en" }]) {
  m = await fixed(o);
  check(`a page in Chinese stays so, with ${JSON.stringify(o)}, and keeps nothing by itself`, m.lang === "zh-Hant" && document.documentElement.lang === "zh-Hant" && JSON.stringify(store) === JSON.stringify(o.store ?? {}) && !gone.length);
}
m = await fixed({ device: ["en-US"], href: "https://example.com/zh-Hant/#faq" });
m.setLang("zh-Hant");
check("picking Chinese there keeps the choice and stays", store["botdle.lang"] === "zh-Hant" && !gone.length && m.lang === "zh-Hant");
m.setLang("en");
check("picking another keeps it and goes to the page that follows it, at the same place", store["botdle.lang"] === "en" && gone.join() === "https://example.com/#faq" && m.lang === "zh-Hant", gone.join());
m.setLang("");
check("so does following the device", !("botdle.lang" in store) && gone[1] === "https://example.com/#faq");
m = await fixed({ blocked: true }); m.setLang("en");
check("with storage blocked the address says it", gone.join() === "https://example.com/?lang=en", gone.join());
document.documentElement = { lang: "", dataset: { words: "en" } };
m = await open({ device: ["zh-TW"], href: "https://example.com/" });
check("a page with its words in the HTML says when they are in the language picked", m.lang === "zh-Hant" && document.documentElement.dataset.words === "zh-Hant");

// From connector 0.19.0 on a bot can be in a 🔒 channel, so no text may say that none can yet.
const version = /^VERSION = "botdle-py\/(\d+)\.(\d+)\.\d+"$/m.exec(read("../connector/botdle.py")).slice(1).map(Number);
if (version[0] > 0 || version[1] > 18) for (const n of names) {
  const old = Object.entries(LOCALES[n].text).filter(([k, v]) => /^(e2e|new\.kind\.locked)\b/.test(k) && forms(v).some((s) => /還沒有 bot 能加入|連線程式還沒推出|no bot can join|supports them isn't out/i.test(s)));
  check(`${n}: nothing says that no bot can join a 🔒 channel yet`, !old.length, old.map(([k]) => k).join(" "));
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
