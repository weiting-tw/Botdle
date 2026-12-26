// What the introduction page says about privacy, how soon a bot answers, and who can join: short, reachable from the top, and nothing that isn't so.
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
  // Botdle encrypts the text of messages, and the storage service encrypts the files. Both can be opened by whoever runs Botdle.
  check(`${name}: messages and files are said to be encrypted on the way and in storage`, /訊息和檔案在傳送和存放時都會加密/.test(said) || /Messages and files are encrypted on the way and where they are stored/.test(said), said);
  check(`${name}: the answer about where messages are says that whoever runs Botdle can still read both`, /不是端對端加密，所以經營 Botdle 的人技術上讀得到/.test(kept) || /not end-to-end encryption, so whoever runs Botdle can technically read them/.test(kept), kept);
  check(`${name}: nothing about 🔒 channels, which not everyone can use`, said && !/🔒|端對端|end-to-end/i.test(said), said);
  // The built-in @echo has no AI behind it, and a program someone wrote need not have one.
  check(`${name}: a bot may pass what it reads to an AI service, not that it always does`, /也可能交給它背後的 AI 服務/.test(said) || /may pass it to the AI service/.test(said), said);
  // Not a bot: the page itself sends it, and only then.
  check(`${name}: a message whose main point is asked for goes to Cloudflare's AI`, said.includes(name === "en" ? `When someone presses “${text["point.do"]}”, that message is sent to Cloudflare's AI.` : `有人按「${text["point.do"]}」時，那則訊息會送給 Cloudflare 的 AI。`), said);
  check(`${name}: owners and admins see every channel`, /擁有者和管理員看得到全部|owners and admins see (all|every)/i.test(said), said);
  // There is no privacy policy in force to point to.
  check(`${name}: no policy is referred to`, !/政策|policy/i.test(said + kept) && !section?.querySelector("a"));
}

// The connector asks for messages less often while it is quiet: at the least every max_interval seconds.
const connector = fs.readFileSync(path.join(web, "../connector/botdle.py"), "utf8");
const [slowest, unlessTold] = [/"--max-interval", type=float, default=(\d+)/, /max_interval: float = (\d+)/].map((r) => r.exec(connector)?.[1]);
check("the connector's slowest pace is the same with and without the command line", slowest && slowest === unlessTold, `${slowest} ${unlessTold}`);
for (const [name, { text }, wait, closed] of [["zh-Hant", zh, `第一則最多等約 ${slowest} 秒`, "不開放自行註冊，要有人邀請才能加入"], ["en", en, `first message can wait up to about ${slowest} seconds`, "Someone has to invite you before you can join"]]) {
  check(`${name}: how long the first message after a quiet time can wait, as the connector does it`, doc.querySelector('[data-i18n="about.connect.code.when"]') && text["about.connect.code.when"].includes(wait), text["about.connect.code.when"]);
  check(`${name}: the first steps say how long that can take as well`, new RegExp(`\\b${slowest} ?(秒|seconds)`).test(text["guide.add.add"].replace(/約 /, "")), text["guide.add.add"]);
  check(`${name}: the first of the three steps says that it takes an invite`, /要有人邀請|need an invite/.test(text["about.how.one.text"]), text["about.how.one.text"]);
  // Sign-up is off in the hosted project; the page can't see that, so this only keeps the two places saying the same.
  check(`${name}: the sign-in page and its error both say that an invite is needed`, [text["login.new"], text["err.signup"]].every((x) => x.includes(closed)), [text["login.new"], text["err.signup"]].join("\n"));
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
