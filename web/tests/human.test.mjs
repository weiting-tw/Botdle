// The sign-in page's side of the check for robots: web/human.js in the real index.html, with a frame and a clock played
// here. No network, and no real waiting.
//   cd web/tests && npm install jsdom@25 && node human.test.mjs
// The other side, the page in the frame: human-check.test.mjs. Both in a real browser: ONLY=human in browser.mjs.
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-human-"));
const results = [];
const check = (n, ok, info = "") => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : `  ${typeof info === "string" ? info : JSON.stringify(info)}`)); };

const w = new JSDOM(fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, ""), { url: "http://localhost:3000/?lang=zh-Hant", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "localStorage", "Node", "getComputedStyle"]) globalThis[k] = w[k];
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { languages: ["zh-TW"] } });
const ears = new Set(); // who listens for messages
globalThis.addEventListener = (type, f) => { if (type === "message") ears.add(f); w.addEventListener(type, f); };
globalThis.removeEventListener = (type, f) => { if (type === "message") ears.delete(f); w.removeEventListener(type, f); };
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "human.js", "config.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
const { openCheck } = await import(path.join(tmp, "human.js"));
const { HUMAN_CHECK } = await import(path.join(tmp, "config.js"));
const { t, setLang } = await import(path.join(tmp, "i18n.js"));
const HOME = new URL(HUMAN_CHECK).origin;
const settle = async () => { for (let i = 0; i < 50; i++) await null; };
// The clock.
let now = Date.now(), timers = [];
Date.now = () => now;
globalThis.setTimeout = (f, ms = 0) => { const timer = { f, at: now + ms }; timers.push(timer); return timer; };
globalThis.clearTimeout = (timer) => { timers = timers.filter((x) => x !== timer); };
async function pass(ms) {
  await settle();
  for (const end = now + ms; ;) {
    const next = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
    if (!next) { now = end; return; }
    now = Math.max(now, next.at); clearTimeout(next); next.f(); await settle();
  }
}

// ---- the frame: a window that writes down what it is told, and answers as `plays` says ----
let slot = document.getElementById("login-check"), [words, place, retry] = slot.children;
document.getElementById("login").hidden = false;
let posted = [], plays = () => {}, given = 0;
const windows = new WeakMap();
Object.defineProperty(w.HTMLIFrameElement.prototype, "contentWindow", { get() {
  if (!windows.has(this)) windows.set(this, { postMessage: (data, to) => { posted.push({ ...data, to }); plays(data.do); } });
  return windows.get(this);
} });
const frame = () => place.querySelector("iframe");
function hears(data, { origin = HOME, source = frame()?.contentWindow } = {}) {
  w.dispatchEvent(Object.assign(new w.Event("message"), { data, origin, source }));
}
const says = (state, more) => hears({ botdle: "human-check", state, ...more });
const gives = (token = `t${++given}`) => says("token", { token });
const loads = () => frame().dispatchEvent(new w.Event("load"));
const visible = () => !slot.classList.contains("shut") && slot.classList.contains("asks");
const refusal = { error: { code: "captcha_failed", message: "captcha protection: request disallowed" } }, fine = { error: null };
const wants = (token) => token ? fine : refusal; // the server, once the check is switched on

let part = null;
// A new check. sent: the token of each request; serves: what the server says to it.
function fresh(serves = () => fine) {
  part?.stop(); posted = []; plays = () => {};
  const next = slot.cloneNode(true); slot.replaceWith(next); slot = next; [words, place, retry] = slot.children; // one check for each, as on the page
  part = openCheck(slot);
  const p = { sent: [], turns: [], over: null };
  p.press = () => { p.over = null; const run = part.pass(async (token) => { p.sent.push(token); return serves(token, p.sent.length); }, (yes) => p.turns.push(yes)); run.then((got) => { p.over = got; }); return run; };
  return p;
}
const nothing = () => !words.textContent && retry.hidden && !slot.classList.contains("asks");

// ---- only for the sign-in page, and only from there ----
let p = fresh();
check("nothing is loaded and nobody listens before start()", !document.querySelector("iframe") && !ears.size && !posted.length);
part.start(); part.start();
const at = new URL(frame().src);
check("start(): one frame, with the page at its own address, in the colours and language of this one", place.children.length === 1 && at.href.startsWith(`${HUMAN_CHECK}?`) && at.searchParams.get("theme") === "light" && at.searchParams.get("lang") === "zh-Hant" && at.searchParams.get("size") === "normal", at.href);
check("it has a name for screen readers", frame().title === t("human.title"));
check("nothing is said to it before it is there", !posted.length);
loads();
check("then it is asked to start, and only the check's own address can read that", posted.length === 1 && posted[0].do === "start" && posted[0].botdle === "human-check" && posted[0].to === HOME, posted);
check("and nothing is shown", nothing() && slot.classList.contains("shut"));

// ---- who is listened to: the right address and the right window and the right words, all three ----
const good = { botdle: "human-check", state: "token", token: "forged" };
for (const [name, data, who] of [
  ["another address", good, { origin: "https://evil.example" }], ["an address that begins the same", good, { origin: `${HOME}.evil.example` }], ["this page's own address", good, { origin: location.origin }], ["no address", good, { origin: "null" }],
  ["another window at the right address", good, { source: { postMessage() {} } }], ["this window itself", good, { source: w }], ["no window", good, { source: null }],
  ["another program", { ...good, botdle: "other" }], ["nobody in particular", { state: "token", token: "forged" }], ["no message at all", null], ["words only", "token"],
  ["a token that is none", { ...good, token: 7 }], ["an empty token", { ...good, token: "" }], ["a state that is none", { ...good, state: "done" }],
]) {
  p = fresh(wants); part.start(); loads(); says("working");
  p.press(); await settle(); hears(data, who); await settle();
  check(`${name}: ignored`, p.sent.length === 1 && !p.over, p.sent);
  gives("real"); await settle();
  check(`${name}: and what comes from the frame after it counts`, p.sent.length === 2 && p.sent[1] === "real" && p.over?.error === null, p.sent);
}
for (const state of ["ask", "blocked", "failed", "working"]) {
  p = fresh(wants); part.start(); loads(); says("working"); p.press(); await settle();
  hears({ botdle: "human-check", state }, { origin: "https://evil.example" }); hears({ botdle: "human-check", state }, { source: {} }); await settle();
  check(`"${state}" from somebody else: ignored`, p.sent.length === 1 && !p.over && !p.turns.length && nothing());
}

// ---- unseen ----
for (const [name, there] of [["not even there", () => {}], ["there, and silent", () => loads()], ["at work", () => { loads(); says("working"); }], ["wanting a press", () => { loads(); says("ask"); }]]) {
  p = fresh(); part.start(); there(); p.press(); await settle();
  check(`switched off at the server, the check ${name}: the request goes at once, and nobody is told anything`, p.sent.length === 1 && p.sent[0] === undefined && p.over === fine && !p.turns.length && nothing(), p);
}
p = fresh(); p.press(); await settle();
check("switched off, and not started before: nothing of it is loaded", p.over === fine && !document.querySelector("iframe") && !ears.size);
p = fresh(wants); p.press(); await settle();
check("wanted, and not started before: it is loaded then", p.sent.length === 1 && !!frame() && !p.over && nothing(), p.sent);
loads(); says("working"); gives("then"); await settle();
check("and the request goes again with what it gives, unseen", p.sent[1] === "then" && p.over === fine && !p.turns.length && nothing(), p);

p = fresh(wants); part.start(); loads(); says("working"); p.press(); await settle();
check("pressed before it is through: refused, and nothing is shown while it is on its way", p.sent.length === 1 && p.sent[0] === undefined && !p.over && nothing());
gives("one"); await settle();
check("then it goes with the token, and nothing was shown", p.sent.length === 2 && p.sent[1] === "one" && p.over === fine && !p.turns.length && nothing(), p);
check("and another one is asked for, at the check's address", posted.at(-1).do === "again" && posted.at(-1).to === HOME, posted);
p.press(); await settle();
check("the next request doesn't get the same one again", p.sent.length === 3 && p.sent[2] === undefined, p.sent);
gives("two"); await settle();
check("but another", p.sent.length === 4 && p.sent[3] === "two" && p.over === fine, p.sent);
gives("at hand"); p.press(); await settle();
check("one that is there already goes along at once", p.sent.length === 5 && p.sent[4] === "at hand" && p.over === fine, p.sent);
gives("three");
const two = [part.take(), part.take()]; await settle(); gives("four");
check("two that ask at the same time get one each", (await Promise.all(two)).join() === "three,four");

// Somebody at a button goes ahead of who asked behind their back (the passkey), however long that has been waiting.
for (const [name, between] of [["", () => {}], [", with the check saying it is at work in between", () => says("working")]]) {
  p = fresh(wants); part.start(); loads(); says("working");
  let behind; part.take().then((token) => { behind = token; }); await settle();
  p.press(); await settle(); between(); await settle(); gives("for the button"); await settle();
  check(`a press gets the next one${name}`, p.sent[1] === "for the button" && p.over === fine && behind === undefined, [p.sent, behind]);
  gives("for behind"); await settle();
  check(`and who asked before it the one after${name}`, behind === "for behind" && p.sent.length === 2, [p.sent, behind]);
}

p = fresh(wants); part.start(); loads(); gives("old"); await pass(279000);
p.press(); await settle();
check("a token of 279 seconds still goes", p.sent.join() === "old", p.sent);
gives("old too"); await pass(281000);
const before = posted.length; p.press(); await settle();
check("one of 281 seconds doesn't: another is asked for", p.sent.length === 2 && p.sent[1] === undefined && posted.length === before + 1 && posted.at(-1).do === "again", [p.sent, posted.length]);
gives("new"); await settle();
check("and that one goes, unseen", p.sent.length === 3 && p.sent[2] === "new" && p.over === fine && nothing(), p.sent);

// ---- refused with a token ----
p = fresh((token) => token === "stale" ? refusal : fine); part.start(); loads(); gives("stale"); p.press(); await settle();
check("refused with a token: nothing is shown while another one is on its way", p.sent.join() === "stale" && nothing() && !p.over, p.sent);
gives("good"); await settle();
check("it goes again with that one, by itself", p.sent.join() === "stale,good" && p.over === fine && !p.turns.length, p);
// The server that never takes one. The frame has the next at once, before the server's answer, after it, or much later.
for (const ms of [0, 100, 300, 5000]) {
  let served = 0;
  p = fresh(async () => { served++; await new Promise((ok) => setTimeout(ok, 200)); return refusal; });
  part.start(); plays = (what) => { const at = frame(), answer = () => { if (frame() === at) gives(); }; ms ? setTimeout(answer, ms) : queueMicrotask(answer); };
  loads(); says("working"); p.press(); await pass(60000);
  check(`refused each time, a new token after ${ms} ms: one more try, then the words and the button, and no more by itself`, served === 2 && words.textContent === t("human.blocked") && !retry.hidden && p.turns.join() === "true" && !p.over, [served, words.textContent, p.turns]);
  retry.click(); await settle(); loads(); says("working"); await pass(60000);
  check(`and one for each press of the button (${ms} ms)`, served === 3 && words.textContent === t("human.blocked") && !retry.hidden, [served, words.textContent]);
}
p = fresh(); part.start(); loads(); says("failed"); let broken = frame(); p.press(); await settle();
check("it had failed before anybody pressed: the request goes at once, without a token, and the check is tried anew beside it", p.sent.length === 1 && p.sent[0] === undefined && p.over === fine && frame() !== broken && nothing(), p.sent);
p = fresh((token) => token ? fine : refusal); part.start(); loads(); says("failed"); p.press(); await settle(); loads(); gives("anew"); await settle();
check("and where the server wants one, it goes again by itself with what comes then", p.sent.length === 2 && p.sent[1] === "anew" && p.over === fine, p.sent);
p = fresh(() => ({ error: { code: "over_email_send_rate_limit" } })); part.start(); loads(); gives(); p.press(); await settle();
check("refused for another reason: that is for who asked, without another try", p.sent.length === 1 && p.over.error.code === "over_email_send_rate_limit" && nothing(), p);

// ---- the person has to press ----
p = fresh(wants); part.start(); loads(); says("working"); says("ask");
check("it wants a press, and nobody has sent anything: nothing is shown", nothing() && slot.classList.contains("shut"));
p.press(); await settle();
check("the server refuses without one: now it is there, and says what to do", p.sent.length === 1 && p.sent[0] === undefined && visible() && words.textContent === t("human.ask") && retry.hidden, [p.sent, words.textContent]);
check("it is up to the person, who is led to it", p.turns.join() === "true" && document.activeElement === frame(), p.turns);
gives("pressed"); await settle();
check("pressed: the request goes by itself, and it is put away", p.sent[1] === "pressed" && p.over === fine && p.turns.join() === "true,false" && nothing(), p);

// ---- it doesn't work, and the server wants it ----
for (const [state, how] of [["blocked", () => says("blocked")], ["failed", () => says("failed")]]) {
  p = fresh(wants); part.start(); loads(); says("working"); how(); p.press();
  await settle(); loads(); says("working"); how(); await settle(); // pressed: it is tried anew first
  check(`${state}: said in words, with a button`, p.sent.length === 1 && words.textContent === t(`human.${state}`) && !retry.hidden && p.turns.join() === "true" && document.activeElement === retry, [p.sent, words.textContent]);
  const was = frame(); retry.click(); await settle();
  check(`${state}: the button starts it again, and says so`, frame() && frame() !== was && place.children.length === 1 && words.textContent === t("human.working") && retry.hidden, words.textContent);
  hears(good, { source: was.contentWindow }); await settle();
  check(`${state}: the frame before it is not listened to any more`, p.sent.length === 1, p.sent);
  loads(); says("working"); gives("then"); await settle();
  check(`${state}: and then it goes on by itself`, p.sent[1] === "then" && p.over === fine && nothing(), p);
}
// ---- it doesn't load, and nothing says so ----
for (const [name, there, longest] of [["never there", () => {}, 8000], ["there but silent, as when it is blocked", () => loads(), 2000], ["begins and never ends", () => { loads(); says("working"); }, 20000]]) {
  p = fresh(wants); part.start(); there(); p.press(); await pass(longest - 200);
  check(`${name}, and the server asks: waits for it at first`, p.sent.length === 1 && nothing());
  await pass(300);
  check(`${name}, and the server asks: says so, with a button`, words.textContent === t("human.failed") && !retry.hidden && !p.over, words.textContent);
}

// ---- they go on to something else ----
p = fresh(wants); part.start(); loads(); says("working"); p.press(); await settle(); part.cancel(); await settle(); gives(); await settle();
check("cancelled while it is on its way: nothing goes again, and who asked knows", p.sent.length === 1 && p.over?.stopped === true && p.turns.join() === "true", p);
p = fresh(wants); part.start(); loads(); says("ask"); p.press(); await settle(); part.cancel(); await settle();
check("cancelled while it waits for a press: put away", p.over?.stopped === true && nothing(), p);
check("the room it took stays until the next step, so that no button moves", !slot.classList.contains("shut"));
part.tidy(); check("and goes with that", slot.classList.contains("shut") && !slot.style.minHeight);
gives("late"); await settle();
check("a press after all: nothing is sent", p.sent.length === 1, p.sent);
p = fresh(wants); part.start(); loads(); says("ask"); const first = p.press(); await settle(); p.turns.length = 0;
const second = p.press(); await settle();
check("the same button again while it waits: the first is over, without a word to the button, the second waits", (await first).stopped === true && p.sent.length === 2 && p.turns.join() === "true" && visible(), p);
gives("for the second"); await settle();
check("and goes once", (await second) === fine && p.sent.filter(Boolean).join() === "for the second", p.sent);

p = fresh(wants); part.start(); loads(); says("working"); const mailing = p.press(); await settle();
const other = part.pass(async () => fine); await settle();
check("another button while the first waits unseen: the first is let go, so that it can be pressed again", (await mailing).stopped === true && p.turns.join() === "true" && p.sent.length === 1, p);
check("and the other goes on", await other === fine);

// ---- another language, and the end ----
p = fresh(wants); part.start(); loads(); says("ask"); p.press(); await settle();
await setLang("en"); await settle();
check("another language: the frame and the words are in it, and it goes on waiting", new URL(frame().src).searchParams.get("lang") === "en" && place.children.length === 1 && frame().title === "Check that you are human" && words.textContent === "Checking that you are human…" && !p.over, [frame().src, words.textContent]);
loads(); says("ask"); check("and asks in it", words.textContent === "Tick the box to show you are human.", words.textContent);
gives("in English"); await settle(); check("with what comes from there it goes on", p.over === fine && p.sent[1] === "in English", p);
document.documentElement.dataset.mode = "dark"; part.stop(); part.start();
check("a dark page has a dark one", new URL(frame().src).searchParams.get("theme") === "dark");
p = fresh(wants); part.start(); loads(); says("ask"); p.press(); await settle(); const gone = frame().contentWindow; part.stop(); await settle();
check("stop(): the frame is gone, nobody listens, what waited is over, no room is left", !document.querySelector("iframe") && !ears.size && p.over?.stopped === true && slot.classList.contains("shut") && nothing(), [ears.size, p]);
hears(good, { source: gone }); await pass(30000); await setLang("zh-Hant"); await settle();
check("and nothing brings it back: no message, no timer, no other language", !document.querySelector("iframe") && p.sent.length === 1 && nothing());

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
