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
const example = doc.querySelector(".ab-demo"), demo = [...example.querySelectorAll(".msg")], keys = (n) => [...n.querySelectorAll("[data-i18n]")].filter((x) => !x.closest("[aria-hidden=true], .ab-plan")).map((x) => x.dataset.i18n).join();
check("the example, in the order it is read: asked, found and handed over, answered, and the answer itself last", demo.map(keys).join("|") === "about.demo.ask,chain.replied|about.demo.found,about.demo.pass,chain.replied|about.demo.plan" && doc.querySelectorAll(".ab-demo .at-bot").length === 2 && doc.querySelector('.ab-demo [data-i18n="about.demo"]'), demo.map(keys).join("|"));
const lines = (kind) => [...example.querySelectorAll(`.chain .target.${kind}`)].map((n) => `${demo.indexOf(n.closest(".msg"))} ${n.textContent.replace(/\s+/g, "")} ${n.querySelector("[data-i18n]").dataset.i18n}`).join("|");
check("whom each was handed to has answered, as the channel shows it", lines("ok") === "0 ✓@scout chain.replied|1 ✓@writer chain.replied" && [...example.querySelectorAll(".ok .icon")].every((n) => n.matches("[aria-hidden=true]")), lines("ok"));
check("and was at work before, in words, which a screen reader is not told", lines("seen") === "0 👀@scout seen.work|1 👀@writer seen.work" && [...example.querySelectorAll(".seen")].every((n) => n.matches(".target[aria-hidden=true]")), lines("seen"));
check("the page as written is the whole conversation: at no step, and no button to stop it", !example.closest("[data-step]") && !example.querySelector("[data-step], .msg[hidden], .msg [hidden]") && example.querySelector("button[type=button][hidden]"));
check("a screen reader has all of it once, and is not told again", demo.every((n) => !n.closest("[aria-hidden]")) && !example.querySelector("[aria-live], [role=status], [role=log], [role=alert]") && !example.querySelector(".ab-plan").closest("[aria-hidden]"));
for (const [name, { text }] of [["zh-Hant", zh], ["en", en]]) check(`${name}: the button says what it does`, [...example.querySelectorAll("button [data-i18n]")].map((n) => text[n.dataset.i18n]).join() === (name === "en" ? "Pause,Play" : "暫停,播放"));
check("both bots have a face, a name and an @ alike, each its own", demo.length === 3 && demo[1].className === demo[2].className && demo.slice(1).map((n) => [...n.querySelectorAll(".who, .at")].map((x) => x.textContent).join()).join("|") === "Scout,@scout|Writer,@writer"
  && new Set(demo.slice(1).map((n) => n.querySelector(".avatar .face[data-look][aria-hidden=true]")?.dataset.look)).size === 2);
// ---- the plan in the last message, and how it is drawn: only here ----
{
  const plan = example.querySelectorAll(".msg:last-child .text > .ab-plan"), cells = (row, text) => [...row.children].map((n) => { const c = n.cloneNode(true); c.querySelector(".picture")?.remove(); return (text[(n.dataset.i18n ? n : n.querySelector("[data-i18n]"))?.dataset.i18n] ?? c.textContent).trim(); }).join(" ");
  const rows = [...(plan[0]?.querySelectorAll("tr") ?? [])], roles = (s) => [...new Set([...plan[0].querySelectorAll(s)].map((n) => n.getAttribute("role")))].join();
  // Against the channel itself it is compared in browser.mjs.
  check("the plan is one part of the last message, a table drawn as a timeline", plan.length === 1 && plan[0].children.length === 1 && plan[0].querySelector(":scope > .table.itinerary > table > thead > tr") && plan[0].querySelectorAll("tbody > tr").length === 3 && [...plan[0].querySelectorAll("th")].every((n) => n.scope === "col"));
  check("which still says that it is a table", ["table", "thead, tbody", "tr", "th", "td"].map(roles).join() === "table,rowgroup,row,columnheader,cell", ["table", "thead, tbody", "tr", "th", "td"].map(roles).join());
  check("each time is in its frame, and each place has its picture first", rows.slice(1).map((r) => [r.cells[0].querySelector(":scope > .hours:only-child")?.textContent, r.cells[1].firstChild === r.cells[1].querySelector(":scope > .picture") && r.cells[1].firstChild.textContent].join(" ")).join() === "10:00 🦕,14:00 🖼️,16:00 🎭");
  for (const [name, { text }] of [["zh-Hant", zh], ["en", en]]) check(`${name}: the plan has the three places, each at a time when it is open on a Saturday`,
    rows.map((r) => cells(r, text)).join("|") === (name === "en" ? "Time Place|10:00 science museum|14:00 art museum|16:00 opera house" : "時間 地點|10:00 科博館|14:00 國美館|16:00 歌劇院"), rows.map((r) => cells(r, text)).join("|"));
}
check("what it is good for has icons, no bot's face", doc.querySelectorAll(".ab-use .ab-three > div > .ab-icon[aria-hidden=true]").length === 3 && !doc.querySelector(".ab-use .face"));

// Link previews of the old address run no script, and have one text for everybody. Those of botdle.com are made from locales/: pages.test.mjs.
{
  const meta = (name) => doc.querySelector(`meta[name="${name}"], meta[property="${name}"]`).content, said = (key) => `${zh.text[key]} ${en.text[key]}`, [, after] = /^Botdle: (.+)$/.exec(en.text["about.meta"]) ?? [];
  check("the preview says in both languages what the page says", ["description", "og:description"].every((n) => meta(n) === said("about.hero.lead")) && after && meta("og:title") === `${zh.text["about.meta"]} · ${after[0].toUpperCase()}${after.slice(1)}`, [meta("description"), meta("og:title")].join("\n"));
}

const points = [...(section?.querySelectorAll("h3") ?? [])];
check("one title and at most four points, each a short title with one text", section?.querySelectorAll("h2").length === 1 && points.length > 0 && points.length <= 4
  && points.every((h) => h.nextElementSibling?.localName === "p" && h.parentElement.children.length === 2) && section.querySelectorAll("p").length === points.length);

for (const [name, { text }] of [["zh-Hant", zh], ["en", en]]) {
  const said = [...(section?.querySelectorAll("[data-i18n]") ?? [])].map((n) => text[n.dataset.i18n]).join("\n"), kept = text["about.faq.data.text"];
  // Botdle encrypts the text of messages, and files before they go to Cloudflare R2; the originals left in Supabase have only
  // the storage service's own encryption. All of it can be opened by whoever runs Botdle (docs/policies/data-inventory.md).
  check(`${name}: messages and files are said to be encrypted on the way and in storage`, /訊息和檔案在傳送和存放時都會加密/.test(said) || /Messages and files are encrypted on the way and where they are stored/.test(said), said);
  const zhName = name === "zh-Hant", answer = (what, ok) => check(`${name}: the answer about whether it is safe: ${what}`, ok, kept);
  answer("it is about messages and files, encrypted on the way and in storage, and not for people who aren't invited",
    (zhName ? /訊息和檔案安全嗎/ : /messages and files safe/).test(text["about.faq.data"]) && (zhName ? ["訊息和檔案在傳送和存放時都會加密", "沒有受邀的人看不到"] : ["Messages and files are encrypted on the way and in storage", "people who aren't invited can't see them"]).every((w) => kept.includes(w)));
  // A promise. The draft of the privacy policy makes it too, with the same cases.
  const when = (zhName ? /我們只有在(.+?)時，才會查看一般頻道的內容。/ : /We look at what is in normal channels only (.+?)\./).exec(kept)?.[1].split(zhName ? /、|或(?=法律)/ : /, (?:or )?/);
  answer("the five cases in which whoever runs Botdle looks at normal channels", when?.join("|") === (zhName ? "你要求協助|處理檢舉|查明安全問題|排除故障|法律要求" : "when you ask for help|when we handle a report|when we investigate a security problem|when we fix a fault|when the law requires it"));
  const policy = fs.readFileSync(path.join(web, `../docs/policies/privacy.${name}.md`), "utf8");
  const drafted = (zhName ? /我們只在這些情況查看內容：(.+?)。/ : /We look at content only (.+?)\./).exec(policy)?.[1].split(zhName ? "、" : /, (?:or )?/);
  check(`${name}: they are the cases in the draft of the privacy policy`, when?.length === 5 && drafted?.join("|") === when.join("|"), `${drafted}\n${when}`);
  check(`${name}: and the draft says plainly that ordinary channels are not end-to-end encrypted and can be read`, (zhName ? /一般頻道\*\*沒有端對端加密\*\*。.*\*\*我們技術上讀得到\*\*/ : /Ordinary channels have \*\*no end-to-end encryption\*\*\..*\*\*we can technically read\*\*/).test(policy));
  // Which channels even we can't read comes last, with the plan that has them, and that files can't go there. No trial, and no date.
  answer("and last, that 🔒 channels, which are end-to-end encrypted, are a feature of Pro", kept?.endsWith(zhName ? "想要連我們也讀不到內容，Pro 方案可以用端對端加密的 🔒 頻道，目前只能傳文字。" : "If you want content that even we can't read, the Pro plan has end-to-end encrypted 🔒 channels, for text only for now.") && !/試用|\btrial\b|\d/i.test(kept));
  // Where things are kept is in the draft of the privacy policy.
  const page = [...doc.querySelectorAll("[data-i18n]")].map((n) => text[n.dataset.i18n]).join("\n");
  check(`${name}: the page does not name the services that keep things`, !/Supabase|\bR2\b/.test(page), page.match(/.*(Supabase|\bR2\b).*/)?.[0]);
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
for (const [name, { text }, wait, closed] of [["zh-Hant", zh, `第一則最多等約 ${slowest} 秒`, "要有人邀請才能加入"], ["en", en, `first message can wait up to about ${slowest} seconds`, "omeone has to invite you"]]) {
  check(`${name}: how long the first message after a quiet time can wait, as the connector does it`, doc.querySelector('[data-i18n="about.connect.code.when"]') && text["about.connect.code.when"].includes(wait), text["about.connect.code.when"]);
  check(`${name}: and it says so without anything to open`, openly.some((k) => text[k].includes(wait)));
  check(`${name}: the first steps say how long that can take as well`, new RegExp(`\\b${slowest} ?(秒|seconds)`).test(text["guide.ask.sent"].replace(/約 /, "")), text["guide.ask.sent"]);
  check(`${name}: the first of the three steps says that it takes an invite`, /要有人邀請|need an invite/.test(text["about.how.one.text"]), text["about.how.one.text"]);
  // Sign-up is off in the hosted project; the page can't see that, so this only keeps the two places saying the same.
  check(`${name}: the sign-in page and its error both say that an invite is needed`, [text["login.new"], text["err.signup"]].every((x) => x.includes(closed)), [text["login.new"], text["err.signup"]].join("\n"));
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
