// Making a channel: the two add buttons of the sidebar, the new row sliding in
// and the empty conversation that greets once. web/app.js with a mocked
// Supabase client.
//   cd web/tests && npm install jsdom@25 && node new-channel.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-new-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
w.HTMLElement.prototype.scrollIntoView = function () {};
let later = 0; // the clock, moved forward by hand
const now = Date.now; Date.now = () => now() + later;
const wait = (ms = 100) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", U = "u1";
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "other", workspace_id: WS, hop_limit: 10 }],
  agents: [{ id: "a1", handle: "scout", display_name: "Scout", workspace_id: WS }],
  connectors: [], workspace_members: [{ workspace_id: WS, user_id: U, role: "owner" }], channel_members: [],
  messages: [], message_state_log: [], delivery_events: [], task_assignments: [], approvals: [],
};
function from(t) {
  const test = [];
  let made = null;
  const q = { then: (ok, no) => Promise.resolve({ data: structuredClone(made ?? (T[t] ?? []).filter((r) => test.every((f) => f(r)))), error: null }).then(ok, no) };
  for (const k of ["select", "gte", "is", "gt", "lte", "order", "limit", "neq"]) q[k] = () => q;
  q.eq = (k, v) => { test.push((r) => !(k in r) || r[k] === v); return q; };
  q.in = (k, v) => { test.push((r) => !(k in r) || v.includes(r[k])); return q; };
  q.insert = (rows) => { made = [rows].flat().map((r, i) => ({ id: `${t}-${T[t].length + i}`, hop_limit: 10, ...r })); T[t].push(...made); return q; };
  return q;
}
let authCb;
globalThis.__mock = { createClient: () => ({
  from, rpc: async () => ({ data: [], error: null }), removeChannel: () => {},
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
}) };
globalThis.fetch = async () => ({ ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: U } }) });
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "(() => {})(") + "\nexport { renderAll, setLang };";
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
const app = await import(path.join(tmp, "app.mjs"));
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait(400);

const d = w.document, $ = (id) => d.getElementById(id);
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const row = (name) => [...d.querySelectorAll("#channels li")].find((li) => li.querySelector(".cname").textContent === name);
const empty = () => d.querySelector("#messages .empty");
const arriving = () => [...d.querySelectorAll("#channels li.arriving .cname")].map((n) => n.textContent).join();
const ms = (el, name) => parseFloat(el.style.getPropertyValue(name));

// --- the buttons are a + each, named for what they add
const named = (id, words) => !$(id).textContent.trim() && $(id).getAttribute("aria-label") === words && $(id).title === words && $(id).querySelector(".i-plus").getAttribute("aria-hidden") === "true";
check("both add buttons are an icon with no words in sight, and are named", named("new-open", "新增頻道") && named("add-open", "新增 bot"), `${$("new-open").outerHTML} ${$("add-open").outerHTML}`);
app.setLang("en"); await wait();
check("also in English", named("new-open", "New channel") && named("add-open", "Add a bot"), `${$("new-open").outerHTML} ${$("add-open").outerHTML}`);
app.setLang("zh-Hant"); await wait();
$("new-open").click();
check("the sheet and its button say what the button that opened it says", $("new-title").textContent === "新增頻道" && $("new-channel-submit").textContent === "新增頻道");
$("new-sheet").close?.(); $("new-sheet").open = false;

// --- switching channels has none of it
row("other").click(); await wait();
check("a channel switched to does not arrive", !arriving() && empty() && !empty().classList.contains("fresh"), arriving());
check("its face breathes by the clock", ms(empty(), "--breath") <= 0 && ms(empty(), "--breath") > -4200, empty().style.cssText);

// --- a channel just made
let top = 0; // the list is long: the new row is below what is seen
const box = $("channels-rows"); // the channels scroll on their own
Object.defineProperty(box, "scrollTop", { configurable: true, get: () => top, set: (v) => { top = v; } });
box.getBoundingClientRect = () => ({ top: 0, bottom: 300, height: 300 });
const rect = w.Element.prototype.getBoundingClientRect;
w.Element.prototype.getBoundingClientRect = function () { return this.closest?.("#channels") ? { top: 900, bottom: 944, height: 44 } : rect.call(this); };
const still = Date.now() - later; Date.now = () => still + later; // from here only by hand: a busy machine takes its time
$("new-open").click(); $("new-channel-name").value = "fresh one";
$("new-channel").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(150);
check("its row arrives, and only its row", arriving() === "fresh-one", arriving());
check("and is scrolled to", top === 750, top);
check("its empty conversation greets", empty()?.classList.contains("fresh"), empty()?.outerHTML.slice(0, 200));
top = 10; later += 200; app.renderAll();
check("drawn again, both go on from where they were", arriving() === "fresh-one" && ms(row("fresh-one"), "--in") <= -200 && empty().classList.contains("fresh") && ms(empty(), "--in") <= -200, `${row("fresh-one").style.cssText} | ${empty().style.cssText}`);
check("without scrolling again", top === 10, top);
later += 600; app.renderAll();
check("the greeting is over after 700ms, the row not yet", !empty().classList.contains("fresh") && arriving() === "fresh-one", arriving());
later += 1000; app.renderAll();
check("after the time neither is there", !arriving() && !empty().classList.contains("fresh"), arriving());
row("general").click(); await wait();
check("another channel has none of it", !arriving() && !empty().classList.contains("fresh"));
row("fresh-one").click(); await wait();
check("and coming back does not play it again", !arriving() && !empty().classList.contains("fresh"));

// --- the style
const css = fs.readFileSync(dir + "style.css", "utf8");
check("what moves is a keyframe animation, without one all is in sight", ["row-in", "row-lit", "pop", "come", "breathe"].every((k) => css.includes(`@keyframes ${k} {`)) && /#channels li\.arriving \{[^}]*animation: row-in [^;]*var\(--in\)/.test(css) && !/\.empty\.fresh[^{]*\{[^}]*(opacity|display|visibility|transform):/.test(css));
check("a sleeping face keeps its own movement", css.includes("#messages .empty .face:not(.asleep) { animation: breathe"));
check("reduced motion stops them all", /@media \(prefers-reduced-motion: reduce\) \{ \*, ::before, ::after \{ animation: none !important;/.test(css));
check("the buttons look 26px and take 44px to press", /#side-scroll \.side-add \{ position: relative;[^}]*width: 26px; height: 26px; min-height: 0;/.test(css) && /\.side-add::after \{ content: ""; position: absolute; inset: -9px; \}/.test(css));
check("no ground of their own, and a ring for the keyboard", !/\.side-add[^{]*\{[^}]*background/.test(css) && /#sidebar \.side-add:focus-visible \{ outline: 2px solid var\(--on-sidebar\)/.test(css));
check("channels and bots scroll each on their own", $("channels-rows").contains($("channels")) && !$("sidebar").contains($("archived-open")) && $("bots").parentElement === $("bots-rows") && /\.side-rows \{[^}]*overflow: hidden auto;/.test(css) && /#side-scroll \{[^}]*grid-template-rows: auto minmax\(auto, max-content\) auto minmax\(auto, max-content\);/.test(css));

console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
