// The bots on the sign-in page (web/home.js), with a clock that runs fast.
//   cd web/tests && npm install jsdom@25 && node home.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window, d = w.document;
let n = 0, bad = 0;
const check = (name, ok) => { n++; if (!ok) { bad++; console.log("FAIL", name); } };

const real = setTimeout, SPEED = 40;
const sleep = (ms) => new Promise((ok) => real(ok, ms / SPEED));
let less = false;
const mq = (q) => ({ matches: /reduce/.test(q) ? less : false, addEventListener() {}, removeEventListener() {} });
Object.assign(globalThis, { window: w, document: d, innerWidth: 390, matchMedia: mq, setTimeout: (f, ms = 0) => real(f, ms / SPEED), getComputedStyle: () => ({ getPropertyValue: () => "red" }) });
let still = 0; // what is moving right now
w.HTMLElement.prototype.animate = function (_f, o) {
  const a = {}; still++;
  real(() => { still--; a.onfinish?.(); }, ((o.duration ?? 0) + (o.delay ?? 0)) / SPEED);
  return a;
};
const art = d.getElementById("login-art"), card = d.getElementById("login-card"), email = d.getElementById("email");
const row = [...art.querySelectorAll(".bot")];
const size = (el, k, v) => Object.defineProperty(el, k, { value: v, configurable: true });
// A phone: the outer two are hidden.
row.forEach((el, i) => { size(el, "offsetWidth", i % 4 ? 60 : 0); size(el, "offsetLeft", i * 90); size(el, "offsetTop", 260); });
size(art, "clientWidth", 390);
const props = () => art.querySelectorAll(".prop").length;
const x = (el) => parseFloat(el.style.translate) || 0;

// The words come from the real language files, in Chinese whatever this computer speaks.
Object.assign(globalThis, { location: w.location, localStorage: w.localStorage, history: w.history });
localStorage.setItem("botdle.lang", "zh-Hant");
const { setLang } = await import(dir + "i18n.js"); // the same URL as home.js uses, so the same module
const home = await import(dir + "home.js");
check("five bots on the page, hidden from screen readers", row.length === 5 && art.getAttribute("aria-hidden") === "true");
// The menu's list of bots uses .bot as well, and other parts .done: what is meant for this row must say so.
const css = fs.readFileSync(dir + "style.css", "utf8");
const loose = [...css.matchAll(/(?:^|[},])\s*((?:\.live )?\.(?:bot(?=[:.]| \.face)|(?:prop|say|ask|dots|done|note|mail)(?![\w-]))[^{},]*)/gm)].map((m) => m[1].trim());
check(`the style of this row stays in it ${loose.join(" ")}`, css.includes("#login-art .bot:nth-child(1)") && !loose.length);

less = true;
// The module asked for the setting once, when it was loaded; app.js asks before loading it.
const calmHome = await import(dir + "home.js?less");
calmHome.start(art, card); await sleep(3000);
check("less motion: nothing moves", props() === 0 && still === 0 && !art.classList.contains("live"));
less = false;

home.start(art, card);
const seen = new Set(); let moved = false;
const watch = async (ms) => { for (let t = 0; t < ms; t += 200) { await sleep(200); for (const p of art.querySelectorAll(".prop")) seen.add(p.textContent || p.className); moved ||= row.some((el) => x(el)); } };
await watch(17000);
check("somebody asks a bot by name", seen.has("@scout 週末去哪？"));
check("the bot answers", seen.has("科博館，早上人少"));
check("a note is passed on", seen.has("prop note"));
check("the next one shows a result", seen.has("prop say done"));
check("the bots change places", moved);
check("hidden bots stay out of it", x(row[0]) === 0 && x(row[4]) === 0);

email.dispatchEvent(new w.Event("focusin", { bubbles: true }));
await sleep(3500);
check("writing the email: it gets quiet", props() === 0 && still === 0 && !art.classList.contains("live"));
const places = row.slice(1, 4).map((el, i) => (i + 1) * 90 + x(el)).sort((a, b) => a - b);
check("and each one stands on a place of its own", places.every((p, i) => Math.abs(p - (i + 1) * 90) < 1));

email.value = "you@example.com";
home.sent(); await sleep(300);
check("the envelope leaves", art.querySelectorAll(".mail").length === 1);
await sleep(3000);
check("and is gone", props() === 0);

email.dispatchEvent(new w.Event("focusout", { bubbles: true })); await sleep(4000);
check("with an address filled in it stays quiet", props() === 0);
email.value = "";
email.dispatchEvent(new w.Event("focusout", { bubbles: true })); await sleep(4000);
check("left empty, it goes on", art.classList.contains("live") && props() > 0);

home.stop(); setLang("en"); home.start(art, card); seen.clear(); await watch(9000);
check("in English they speak English", [...seen].some((s) => /^@\w+ [A-Z]/.test(s)) && ![...seen].some((s) => /[\u3000-\u9fff\uff00-\uffef]/.test(s)));

home.stop();
check("signed in: all cleared away", props() === 0 && !art.classList.contains("live") && row.every((el) => !x(el)));
home.start(art, card); while (!props()) await sleep(100);
email.dispatchEvent(new w.Event("focusin", { bubbles: true })); home.stop();
check("also what was just fading out", props() === 0);
await sleep(6000);
check("and it stays that way", props() === 0 && still === 0);
console.log(`${n - bad}/${n} passed`);
process.exit(bad ? 1 : 0);
