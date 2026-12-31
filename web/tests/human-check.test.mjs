// The human check of the sign-in page, web/human-check/: whom it listens to, and what it says about Cloudflare Turnstile.
// Turnstile is a stand-in here and nothing is loaded. Where the page is, and who may frame it: move.test.mjs. Its CSP: vendor.test.mjs.
//   cd web/tests && npm install --no-save jsdom && node human-check.test.mjs
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { JSDOM } from "jsdom";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../human-check");
const source = fs.readFileSync(path.join(dir, "check.js"), "utf8"), html = fs.readFileSync(path.join(dir, "index.html"), "utf8");
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };

const APP = "https://app.test", NONE = "const PARENTS = [];";
check("in web/ nobody may ask it for anything", source.split(NONE).length === 2);

// The page in a frame. search: what is after its address; parents: as publishing fills them in; alone: opened directly.
function open({ search = "", parents = [APP], alone = false } = {}) {
  const { window } = new JSDOM(html), { document } = window, said = [], timers = new Map(), calls = [];
  const top = { postMessage: (data, to) => said.push({ ...data, to }) };
  let listen, n = 0, options;
  const names = { window, document, parent: alone ? window : top, location: { search }, addEventListener: (type, f) => { if (type === "message") listen = f; },
    setTimeout: (f, ms) => { timers.set(++n, { f, ms }); return n; }, clearTimeout: (id) => timers.delete(id) };
  new Function(...Object.keys(names), source.replace(NONE, `const PARENTS = ${JSON.stringify(parents)};`))(...Object.values(names));
  const page = {
    said, calls, document, top, listens: () => !!listen,
    hear: (data, { origin = APP, source = top } = {}) => listen?.({ data, origin, source }),
    ask: (what) => page.hear({ botdle: "human-check", do: what }),
    states: () => said.splice(0).map((m) => m.state).join(),
    scripts: () => [...document.querySelectorAll("script")].filter((s) => /cloudflare/.test(s.src)),
    // Cloudflare's program arrives. render: another stand-in for what it does.
    arrive: (render = (at, o) => { calls.push("render"); options = o; return "w1"; }, s = page.scripts().at(-1)) => {
      window.turnstile = { render, reset: (id) => calls.push(`reset ${id}`) };
      s.onload();
    },
    options: () => options,
    late: () => { for (const [id, { f, ms }] of [...timers]) { timers.delete(id); f(); page.waited = ms; } },
    did: () => calls.splice(0).join(),
  };
  return page;
}
const started = (o) => { const p = open(o); p.ask("start"); p.arrive(); p.states(); p.did(); return p; };

// --- whom it listens to
let p = open();
const quiet = () => !p.said.length && !p.scripts().length;
check("nothing is loaded or said before it is asked", quiet());
const START = { botdle: "human-check", do: "start" };
for (const [name, data, from] of [["another origin", START, { origin: "https://evil.test" }], ["an origin that only starts like ours", START, { origin: `${APP}.evil.test` }], ["a page without an origin", START, { origin: "null" }],
  ["another window of our origin", START, { source: {} }], ["no window", START, { source: null }],
  ["a word", "start"], ["nothing", null], ["a message without the name", { do: "start" }], ["another name", { ...START, botdle: "x" }], ["something else to do", { ...START, do: "render" }], ["again, before start", { ...START, do: "again" }]]) {
  p = open(); p.hear(data, from);
  check(`it ignores ${name}`, quiet(), JSON.stringify(p.said));
}
p = open({ parents: [] }); p.ask("start");
check("with nobody filled in it ignores everybody", quiet());
p = open({ alone: true });
check("opened directly it does nothing", !p.listens() && quiet());
p = open({ parents: ["https://old.test", APP] }); p.ask("start");
check("asked by a sign-in page it answers at once, and loads Turnstile once", p.states() === "working" && p.scripts().length === 1 && p.scripts()[0].src === "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit");
p.ask("start");
check("start counts once", !p.said.length && p.scripts().length === 1);
p.hear({ ...START, do: "again" }, { origin: "https://evil.test" }); p.hear({ ...START, do: "again" }, { source: {} });
check("again is only for who may start", p.scripts().length === 1 && !p.said.length);

// --- tokens
p.arrive();
check("Turnstile shows itself only when it needs a click, and leaves trying again to us", p.did() === "render" && Object.entries({ sitekey: "0x4AAAAAAHC88Q5CsVAEN2kd", appearance: "interaction-only", retry: "never", "refresh-expired": "never", "refresh-timeout": "never", "response-field": false }).every(([k, v]) => p.options()[k] === v), JSON.stringify(p.options()));
p.late();
check("a program that is there is not late", !p.said.length);
p.options().callback("T1");
check("a token goes to the page that asked, as a plain message", JSON.stringify(p.said) === JSON.stringify([{ botdle: "human-check", state: "token", token: "T1", to: APP }]), JSON.stringify(p.said));
p.states(); p.ask("again");
check("again makes another one with the same program", p.did() === "reset w1" && p.scripts().length === 1);
p.options()["before-interactive-callback"]();
check("it says when the person has to click", p.states() === "ask");
p.options()["timeout-callback"]();
check("nobody clicked in time: it asks once more by itself", p.did() === "reset w1" && !p.said.length);
p.options()["error-callback"]("110620"); p.options()["error-callback"]("110620");
check("also when that comes as an error, as often as it comes", p.did() === "reset w1,reset w1" && !p.said.length);

// --- refused, and out of order
for (const [code, state] of [["300030", "blocked"], ["600010", "blocked"], [600010, "blocked"], ["110600", "failed"]]) {
  p = started();
  const handled = p.options()["error-callback"](code);
  check(`${code}: one more try before anything is said`, handled === true && p.did() === "reset w1" && !p.said.length);
  p.options()["error-callback"](code);
  check(`${code}: then it is ${state}`, !p.did() && p.states() === state);
  p.ask("again"); p.did(); p.options()["error-callback"](code);
  check(`${code}: and again has its own one more try`, p.did() === "reset w1" && !p.said.length);
}
p = started();
for (const code of ["110200", "200500", "400020", "130000", undefined]) p.options()["error-callback"](code);
check("any other code is failed, at once", !p.did() && p.states() === "failed,failed,failed,failed,failed");
p.options()["unsupported-callback"]();
check("a browser that Cloudflare does not support is blocked", p.states() === "blocked");

p = open(); p.ask("start"); p.states(); p.scripts()[0].onerror();
check("a program that can't be loaded is failed", p.states() === "failed");
p.late();
check("and is said once", !p.said.length);
p.ask("again");
check("again loads it anew, and only one", p.scripts().length === 1 && !p.said.length);
p.arrive(); p.options().callback("T2");
check("and then it works", p.states() === "token");

p = open(); p.ask("start"); p.states(); p.late();
check("a program that does not come in 10 seconds is failed", p.states() === "failed" && p.waited === 10000);
const first = p.scripts()[0];
p.ask("again"); first.onerror(); p.arrive(undefined, first);
check("what was given up says and does nothing more", !p.said.length && !p.did() && p.scripts().length === 1 && p.scripts()[0] !== first);
p = open(); p.ask("start"); p.late(); p.states(); p.arrive(); p.options().callback("T3");
check("one that comes late after all still gives a token", p.states() === "token");

for (const [name, render] of [["without anything in it", undefined], ["that throws", () => { throw new Error("no"); }], ["that shows nothing", () => null]]) {
  p = open(); p.ask("start"); p.states();
  if (render) p.arrive(render); else p.scripts()[0].onload();
  check(`a program ${name} is failed`, p.states() === "failed");
}
check("nothing is ever said to everybody", !/postMessage\([^;]*["'`]\*["'`]/.test(source) && (source.match(/postMessage/g) ?? []).length === 1);

// --- how it looks
const looks = (search) => { const s = started({ search }), o = s.options(), root = s.document.documentElement; return [o.theme, o.size, o.language, root.dataset.mode, root.lang].join(" "); };
for (const [search, want] of [["?theme=dark&lang=en&size=compact", "dark compact en dark en"], ["?theme=light&lang=zh-Hant&size=normal", "light normal zh-tw light zh-Hant"],
  ["", "light normal zh-tw light zh-Hant"], ["?theme=auto&lang=constructor&size=%22%3E%3Cscript%3E", "light normal zh-tw light zh-Hant"]]) check(`${search || "no wishes"}: ${want}`, looks(search) === want, looks(search));
const { document } = new JSDOM(html).window;
check("the page has no words but its title, and search engines leave it out", document.title && !document.body.textContent.trim() && document.querySelector('meta[name="robots"]').content === "noindex");
check("it loads its own two files and nothing more", [...document.querySelectorAll("[src], link")].map((n) => n.getAttribute("src") ?? n.getAttribute("href")).join() === "check.js,check.css");

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
