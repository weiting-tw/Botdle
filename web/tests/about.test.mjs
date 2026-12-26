// What the introduction page says about privacy, how soon a bot answers, and who can join: short, in plain sight, and nothing that isn't so.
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
// Without a menu the page has to be short, and what matters to everybody has to be open.
check("privacy is on the page itself, not put away in something to open", section?.localName === "section" && !section.closest("details, [hidden]") && !section.querySelector("details, [hidden]"));
for (const a of doc.querySelectorAll('a[href^="#"]')) check(`the link to ${a.hash} leads somewhere on the page`, doc.getElementById(a.hash.slice(1)));
const help = doc.querySelector("#connect details");
check("how to connect a bot is one press away, at the foot of the page", help && doc.querySelector('.ab-foot a[href="#connect"]')?.dataset.i18n === help.querySelector("summary [data-i18n]")?.dataset.i18n);
const inHelp = new Set([...(help?.querySelectorAll("[data-i18n]") ?? [])].map((n) => n.dataset.i18n)), openly = [...doc.querySelectorAll("main [data-i18n], .ab-end [data-i18n]")].filter((n) => !n.closest("details")).map((n) => n.dataset.i18n);
check("it has every way to connect, where the keys stay, the limits, and what to do when a bot is silent", ["connect.add.text", ...["code", "mcp", "echo"].flatMap((k) => [`connect.${k}.text`, `connect.${k}.needs`, `connect.${k}.when`]), "connect.key.text", "control.channels.text", "control.human.text", "control.revoke.text", "relay.text", "relay.limit.text", "relay.task.text", "files.text", "files.limit"].every((k) => inHelp.has(`about.${k}`)) && help.querySelector("#stuck"), [...inHelp].join(" "));
check("under each button to start it says who can join", [...doc.querySelectorAll(".ab-cta")].length === 2 && [...doc.querySelectorAll(".ab-cta")].every((a) => a.nextElementSibling?.matches(".ab-note[data-i18n]")));
const demo = [...doc.querySelectorAll(".ab-demo .msg")], keys = (n) => [...n.querySelectorAll("[data-i18n]")].map((x) => x.dataset.i18n).join();
check("the example, in the order it is read: asked, found and handed over, answered, and the answer itself last", demo.map(keys).join("|") === "about.demo.ask|about.demo.found,about.demo.pass,chain.replied|about.demo.plan" && doc.querySelectorAll(".ab-demo .at-bot").length === 2 && doc.querySelector('.ab-demo [data-i18n="about.demo"]'), demo.map(keys).join("|"));
check("nobody in it is still at work", !doc.querySelector(".ab-demo .now"));
check("whom it was handed to has answered, as the channel shows it", doc.querySelector(".ab-demo .chain .target.ok")?.textContent.trim() === "✓@writer" && doc.querySelector(".ab-demo .target.ok .icon[aria-hidden=true]"));
check("both bots have a face, a name and an @ alike, each its own", demo.length === 3 && demo[1].className === demo[2].className && demo.slice(1).map((n) => [...n.querySelectorAll(".who, .at")].map((x) => x.textContent).join()).join("|") === "Scout,@scout|Writer,@writer"
  && new Set(demo.slice(1).map((n) => n.querySelector(".avatar .face[data-look][aria-hidden=true]")?.dataset.look)).size === 2);
for (const [name, { text }] of [["zh-Hant", zh], ["en", en]]) check(`${name}: the plan has the three places, each at a time when it is open on a Saturday`, (name === "en" ? ["10:00 science museum", "14:00 art museum", "16:00 opera house"] : ["10:00 科博館", "14:00 國美館", "16:00 歌劇院"]).every((x) => text["about.demo.plan"]?.includes(x)), text["about.demo.plan"]);
check("what it is good for has icons, no bot's face", doc.querySelectorAll(".ab-use .ab-three > div > .ab-icon[aria-hidden=true]").length === 3 && !doc.querySelector(".ab-use .face"));

const points = [...(section?.querySelectorAll("h3") ?? [])];
check("one title and at most four points, each a short title with one text", section?.querySelectorAll("h2").length === 1 && points.length > 0 && points.length <= 4
  && points.every((h) => h.nextElementSibling?.localName === "p" && h.parentElement.children.length === 2) && section.querySelectorAll("p").length === points.length);

for (const [name, { text }] of [["zh-Hant", zh], ["en", en]]) {
  const said = [...(section?.querySelectorAll("[data-i18n]") ?? [])].map((n) => text[n.dataset.i18n]).join("\n"), kept = text["about.faq.data.text"];
  // Botdle encrypts the text of messages, and files before they go to Cloudflare R2; the originals left in Supabase have only
  // the storage service's own encryption. All of it can be opened by whoever runs Botdle (docs/policies/data-inventory.md).
  check(`${name}: messages and files are said to be encrypted on the way and in storage`, /訊息和檔案在傳送和存放時都會加密/.test(said) || /Messages and files are encrypted on the way and where they are stored/.test(said), said);
  const zhName = name === "zh-Hant", facts = (what, ...words) => check(`${name}: the answer about where things are kept: ${what}`, words.every((w) => kept.includes(w)), kept);
  check(`${name}: its question asks about files too, and who can read them`, (zhName ? ["訊息和檔案", "誰讀得到"] : ["messages and files", "who can read them"]).every((w) => text["about.faq.data"].includes(w)), text["about.faq.data"]);
  facts("messages in Supabase", zhName ? "訊息存在 Supabase。" : "Messages are kept in Supabase.");
  facts("files in Cloudflare R2, encrypted by Botdle first, and Cloudflare has no key", ...(zhName ? ["檔案由 Botdle 加密後存在 Cloudflare R2", "Cloudflare 沒有鑰匙"] : ["Botdle encrypts files and keeps them in Cloudflare R2", "Cloudflare doesn't have the key"]));
  // Until the originals are deleted (docs/files-r2.md, section 9, step 11).
  facts("the originals of older files are still in Supabase", zhName ? "較早的檔案，原檔還暫時留在 Supabase" : "For older files, the originals are still in Supabase for now");
  facts("it is not end-to-end, and whoever runs Botdle can still read messages and files", zhName ? "不是端對端加密，所以經營 Botdle 的人技術上讀得到訊息和檔案" : "not end-to-end encryption, so whoever runs Botdle can technically read both messages and files");
  check(`${name}: nothing about 🔒 channels, which not everyone can use`, said && !/🔒|端對端|end-to-end/i.test(said), said);
  // The built-in @echo has no AI behind it, and a program someone wrote need not have one.
  check(`${name}: a bot may pass what it reads to an AI service, not that it always does`, /也可能交給它背後的 AI 服務/.test(said) || /may pass it to the AI service/.test(said), said);
  // Not a bot: the page itself sends it, and only then.
  check(`${name}: other workspaces see nothing, and the bot's owner chooses the AI`, (name === "en" ? ["other workspaces see none", "which the bot's owner chooses"] : ["別的工作區看不到", "用哪一家由 bot 的擁有者決定"]).every((words) => said.includes(words)), said);
  check(`${name}: a message whose main point is asked for goes to Cloudflare's AI`, said.includes(name === "en" ? `When someone presses “${text["point.do"]}”, that message is sent to Cloudflare's AI.` : `有人按「${text["point.do"]}」時，那則訊息會送給 Cloudflare 的 AI。`), said);
  check(`${name}: owners and admins see every channel`, /擁有者和管理員看得到全部|owners and admins see (all|every)/i.test(said), said);
  const notes = [...doc.querySelectorAll(".ab-cta + .ab-note")].map((n) => text[n.dataset.i18n]);
  check(`${name}: both buttons to start say that it is by invitation`, notes.length === 2 && notes.every((s) => s.replaceAll("**", "").startsWith(name === "en" ? "Invite-only for now." : "目前為邀請制。")), notes.join("\n"));
  check(`${name}: Echo only repeats, and real work takes an AI helper of one's own`, /重複一次[\s\S]*接上自己的 AI 幫手/.test(text["about.faq.new.text"]) || /repeats what you say[\s\S]*connect an AI helper of your own/.test(text["about.faq.new.text"]));
  // There is no privacy policy in force to point to.
  check(`${name}: no policy is referred to`, !/政策|policy/i.test(said + kept) && !section?.querySelector("a"));
}

// The connector asks for messages less often while it is quiet: at the least every max_interval seconds.
const connector = fs.readFileSync(path.join(web, "../connector/botdle.py"), "utf8");
const [slowest, unlessTold] = [/"--max-interval", type=float, default=(\d+)/, /max_interval: float = (\d+)/].map((r) => r.exec(connector)?.[1]);
check("the connector's slowest pace is the same with and without the command line", slowest && slowest === unlessTold, `${slowest} ${unlessTold}`);
for (const [name, { text }, wait, closed] of [["zh-Hant", zh, `第一則最多等約 ${slowest} 秒`, "不開放自行註冊，要有人邀請才能加入"], ["en", en, `first message can wait up to about ${slowest} seconds`, "Someone has to invite you before you can join"]]) {
  check(`${name}: how long the first message after a quiet time can wait, as the connector does it`, doc.querySelector('[data-i18n="about.connect.code.when"]') && text["about.connect.code.when"].includes(wait), text["about.connect.code.when"]);
  check(`${name}: and it says so without anything to open`, openly.some((k) => text[k].includes(wait)));
  check(`${name}: the first steps say how long that can take as well`, new RegExp(`\\b${slowest} ?(秒|seconds)`).test(text["guide.add.add"].replace(/約 /, "")), text["guide.add.add"]);
  check(`${name}: the first of the three steps says that it takes an invite`, /要有人邀請|need an invite/.test(text["about.how.one.text"]), text["about.how.one.text"]);
  // Sign-up is off in the hosted project; the page can't see that, so this only keeps the two places saying the same.
  check(`${name}: the sign-in page and its error both say that an invite is needed`, [text["login.new"], text["err.signup"]].every((x) => x.includes(closed)), [text["login.new"], text["err.signup"]].join("\n"));
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
