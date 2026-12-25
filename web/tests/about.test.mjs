// What the introduction page says about privacy: short, reachable from the top, and nothing that isn't so.
//   cd web/tests && node about.test.mjs       (needs jsdom)
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { JSDOM } from "jsdom";
import en from "../locales/en.js";
import zh from "../locales/zh-Hant.js";
const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const doc = new JSDOM(fs.readFileSync(path.join(web, "about/index.html"), "utf8")).window.document;
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };

const section = doc.getElementById("privacy");
check("the menu leads to the part about privacy", section?.localName === "section" && doc.querySelector('.ab-top nav a[href="#privacy"]')?.dataset.i18n === "about.nav.privacy");
for (const a of doc.querySelectorAll(".ab-top nav a")) check(`the menu's ${a.hash} is on the page`, doc.getElementById(a.hash.slice(1)));

const points = [...(section?.querySelectorAll("h3") ?? [])];
check("one title and at most four points, each a short title with one text", section?.querySelectorAll("h2").length === 1 && points.length > 0 && points.length <= 4
  && points.every((h) => h.nextElementSibling?.localName === "p" && h.parentElement.children.length === 2) && section.querySelectorAll("p").length === points.length);

for (const [name, { text }] of [["zh-Hant", zh], ["en", en]]) {
  const said = [...(section?.querySelectorAll("[data-i18n]") ?? [])].map((n) => text[n.dataset.i18n]).join("\n"), kept = text["about.faq.data.text"];
  // Botdle encrypts the text of messages, not the files, and holds the key itself. 🔒 channels are on trial.
  check(`${name}: only the text of messages is said to be encrypted, the files are said not to be`, /訊息文字加密存放，檔案沒有另外加密/.test(said) || /Message text is stored encrypted, files are not/.test(said), said);
  check(`${name}: whoever runs Botdle can still read both`, /經營者技術上都讀得到|whoever runs Botdle can technically read both/.test(said), said);
  check(`${name}: nothing about 🔒 channels, which not everyone can use`, said && !/🔒|端對端|end-to-end/i.test(said), said);
  // The built-in @echo has no AI behind it, and a program someone wrote need not have one.
  check(`${name}: a bot may pass what it reads to an AI service, not that it always does`, /也可能交給它背後的 AI 服務/.test(said) || /may pass it to the AI service/.test(said), said);
  check(`${name}: owners and admins see every channel`, /擁有者和管理員看得到全部|owners and admins see (all|every)/i.test(said), said);
  check(`${name}: the answer about where messages are says the same`, /沒有端對端加密|without end-to-end encryption/.test(kept) && kept.includes(text["about.nav.privacy"]), kept);
  // There is no privacy policy in force to point to.
  check(`${name}: no policy is referred to`, !/政策|policy/i.test(said + kept) && !section?.querySelector("a"));
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
