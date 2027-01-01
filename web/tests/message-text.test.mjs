// The text of a message by itself (web/message-text.js): a text goes in, and what is drawn or what stays of a long
// one comes out. No page and no server; the same inside the page is in render, tables, itinerary and fold.
//   cd web/tests && npm install jsdom@25 && node message-text.test.mjs
import { checks, openWindow, WEB } from "./page.mjs";
openWindow();
const { check, done } = checks();
const { rich, folded } = await import(`${WEB}message-text.js`);
const { el } = await import(`${WEB}el.js`);
const nobody = { everyone: false, bot: () => null, people: (text) => [text] };
const html = (text, names = {}) => el("div", {}, rich(text, { ...nobody, ...names })).innerHTML;
const same = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), { got, want });

// --- marks and links
same("bold and code", html("a **b** `c`"), "a <b>b</b> <code>c</code>");
same("marks inside code stay text", html("`**x** @scout`"), "<code>**x** @scout</code>");
same("a heading and a list", html("# Plan\n- one\n  2. two"), '<b>Plan</b>\n<div class="item"><span>• </span><div>one</div></div><div class="item" style="margin-left: 1em;"><span>2. </span><div>two</div></div>');
same("HTML in a text is only text", html("<img src=x onerror=alert(1)>"), "&lt;img src=x onerror=alert(1)&gt;");
same("a link, without the full stop after it", html("see https://a.example/b?c=1."), 'see <a href="https://a.example/b?c=1" target="_blank" rel="noopener noreferrer nofollow">https://a.example/b?c=1</a>.');
same("only web addresses are links", html("javascript:alert(1) data:text/html,x"), "javascript:alert(1) data:text/html,x");

// --- who is who comes from outside
const asked = [], bot = (handle, text) => { asked.push([handle, text]); return handle === "scout" ? el("i", {}, text) : null; };
same("@ a bot is drawn as it is told, and another name stays text", html("@scout and @nobody", { bot }), "<i>@scout</i> and @nobody");
same("it asks with the name, and with the text as written", asked, [["scout", "@scout"], ["nobody", "@nobody"]]);
asked.length = 0;
same("an address is no call", html("me@scout", { bot }), "me@scout");
same("and nobody is asked for it", asked, []);
same("@all from a person", html("@all hi", { everyone: true }), '<span class="at-bot">@all</span> hi');
same("@all from a bot is text", html("@all hi"), "@all hi");
const people = (text) => text.split(/(~)/).filter(Boolean).map((x) => x === "~" ? el("u", {}, "Ann") : x);
same("people are drawn in words, bold, code, a table and a block", html("~ **~** `~`\n```js\n~\n```\n| a | b |\n|---|---|\n| ~ | 1 |", { people }).match(/<u>Ann<\/u>/g)?.length, 5);

// --- tables, a day's plan, blocks
const cells = (text) => { const box = el("div", {}, rich(text, nobody)); return [...box.querySelectorAll("tr")].map((r) => [...r.children].map((c) => c.textContent)); };
same("a table of | and its alignment", [cells("| a | b |\n|---|--:|\n| 1 | x \\| y |"), /class="short end"/.test(html("| a | b |\n|---|--:|\n| 1 | 2 |"))], [[["a", "b"], ["1", "x | y"]], true]);
same("a table lined up with spaces", cells("Name    Count\nred     1\nblue    22"), [["Name", "Count"], ["red", "1"], ["blue", "22"]]);
same("lines that only have a wide space are none", cells("one    two\nthree    four"), []);
const plan = "| 時間 | 地點 |\n|---|---|\n| 10:00 | 🦕 科博館 |\n| 14:00 | 國美館 |";
check("a day's plan is a timeline, with its picture apart", /^<div class="table itinerary">/.test(html(plan)) && html(plan).includes('<span class="picture">🦕</span>') && html(plan).includes('<span class="hours">10:00</span>'), html(plan));
check("with a row that has no time it is an ordinary table", /^<div class="table">/.test(html(plan.replace("14:00", "晚上"))), html(plan.replace("14:00", "晚上")));
same("a block keeps its text, tables in code too", html("```js\n| a | b |\n|---|---|\n| 1 | 2 |\n```"), "<pre>| a | b |\n|---|---|\n| 1 | 2 |</pre>");
same("a table in a block that isn't code is a table", cells("```\n| a | b |\n|---|---|\n| 1 | 2 |\n```"), [["a", "b"], ["1", "2"]]);

// --- what stays of a long answer: its parts, null where something is left out
const P = (n) => `Paragraph ${n} says something.`, long = (...more) => [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => more.find(([at]) => at === n)?.[1] ?? P(n)).join("\n\n");
const first = [1, 2, 3, 4, 5].map(P).join("\n\n");
same("a short text is not folded", folded([1, 2, 3, 4, 5, 6, 7].map(P).join("\n\n")), null);
same("a long one shows its start and its last paragraph", folded(long()), [first, null, P(11)]);
for (const [what, text] of [["a question", "Shall I go on?"], ["what it waits for", "請確認這一步。"], ["a failure", "Error: no space left."], ["what is in bold", "The **port** is 80."], ["a call to whoever reads it", "\u{10F000} look here."]])
  same(`${what} stays`, folded(long([7, text])), [first, null, text, null, P(11)]);
same("a call to someone else doesn't", folded(long([7, "\u{100000} look here"])), [first, null, P(11)]);
same("a label stays with what comes under it", folded(long([7, "錯誤："], [8, "disk full"])), [first, null, "錯誤：\n\ndisk full", null, P(11)]);
same("a heading stays with the list under it that has to", folded(long([7, "## Left to do"], [8, "- one\n- 請確認這一項"])), [first, null, "## Left to do\n\n- one\n- 請確認這一項", null, P(11)]);
const table = `| a | b |\n|---|---|\n${Array.from({ length: 9 }, (_, i) => `| ${i} | x |`).join("\n")}`;
same("a table is shown whole or not at all", folded(`${P(1)}\n\n${table}\n\n${P(2)}`), [P(1), null, P(2)]);
check("the same text gives the same answer, not worked out again", folded(long()) === folded(long()));
done();
