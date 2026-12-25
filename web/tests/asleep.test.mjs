// A bot asleep, busy or ready: each has a mark of its own besides the colour, in
// the list, the channel's title and the bot's sheet: web/app.js and style.css.
//   cd web/tests && npm install jsdom@25 && node asleep.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-asleep-"));
const w = new JSDOM(fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, ""), { url: "http://localhost:3000/", pretendToBeVisual: true }).window, d = w.document;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
w.HTMLElement.prototype.scrollIntoView = function () {};
const U = "u1", WS = "ws1", CH = "ch1", now = new Date().toISOString(), old = new Date(Date.now() - 86400000).toISOString();
const bots = ["ready", "busy", "sleepy"];
const T = {
  channels: [{ id: CH, name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: bots.map((handle) => ({ id: handle, handle, display_name: handle, workspace_id: WS, created_by: U })),
  connectors: bots.map((a) => { const at = a === "sleepy" ? old : now; return { id: `c-${a}`, agent_id: a, mode: "polling", status: "connected", version: "botdle-py/0.9.1", self_status: a === "busy" ? "busy" : "idle", last_poll_at: at, last_heartbeat_at: at, capabilities: [] }; }),
  workspace_members: [{ user_id: U, role: "owner" }],
  channel_members: bots.map((a) => ({ id: `m-${a}`, kind: "agent", agent_id: a, channel_id: CH })),
  messages: [{ id: "m1", workspace_id: WS, channel_id: CH, sender_kind: "agent", sender_agent_id: "gone", type: "text", body: "hi", created_at: now, hop: 1, attachments: [], meta: {} }],
};
let authCb;
globalThis.__mock = { createClient: () => ({
  from: (t) => {
    const q = { then: (ok, no) => Promise.resolve({ data: structuredClone(T[t] ?? []), error: null }).then(ok, no) };
    for (const m of ["select", "eq", "neq", "is", "in", "gt", "gte", "lte", "order", "limit"]) q[m] = () => q;
    return q;
  },
  rpc: async () => ({ data: [], error: null }),
  auth: { onAuthStateChange: (cb) => { authCb = cb; } },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; }, removeChannel: () => {},
}) };
globalThis.fetch = async () => Response.json({ workspace: { id: WS, name: "W", owner_id: U } });
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "(() => {})(") + "\nexport { renderAll };";
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
const realError = console.error; console.error = () => {};
const app = await import(path.join(tmp, "app.mjs"));
const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.test" } });
await wait(400);

let n = 0, ok = 0;
const check = (name, yes, info = "") => { n++; if (yes) ok++; console.log((yes ? "PASS " : "FAIL ") + name + (yes ? "" : "  " + info)); };
const $ = (id) => d.getElementById(id);
const row = (h) => [...$("bots").querySelectorAll("li")].find((li) => li.textContent.includes(`@${h}`));
// The marks that are no colour: the z's, the three small dots, a plain dot.
const mark = (f) => !f ? "none" : f.matches(".asleep") && f.querySelectorAll(".zzz span").length === 3 && !f.matches(".busy") ? "zzz"
  : f.matches(".busy") && f.querySelectorAll(".dot span").length === 3 && !f.querySelector(".zzz") ? "dots"
  : !f.matches(".asleep, .busy") && f.querySelector(".dot") && !f.querySelector(".dot span, .zzz") ? "plain" : f.outerHTML.slice(0, 80);
const want = { ready: "plain", busy: "dots", sleepy: "zzz" };

for (const h of bots) check(`list: ${h}`, mark(row(h).querySelector(".face")) === want[h], mark(row(h).querySelector(".face")));
const head = () => [...$("channel-faces").querySelectorAll(".face")];
for (const h of bots) check(`channel title: ${h}`, mark(head().find((f) => f.dataset.bot === h)) === want[h], mark(head().find((f) => f.dataset.bot === h)));
for (const h of bots) {
  row(h).click(); await wait(50);
  const f = $("bot-sheet").querySelector(".face");
  check(`bot's sheet: ${h}`, mark(f) === want[h], mark(f));
  $("bot-sheet").open = false;
}
check("only the sleeping row is marked off", bots.map((h) => row(h).classList.contains("off")).join() === "false,false,true");
check("asleep, in words and without red", row("sleepy").querySelector(".bot-sub").textContent.startsWith("睡著了 · @sleepy") && row("sleepy").querySelector(".bot-sub").classList.contains("off") && !row("sleepy").querySelector(".bot-sub.bad, .dot.bad"), row("sleepy").textContent);
check("the z's add no text to the row", row("sleepy").textContent === "sleepy睡著了 · @sleepy", row("sleepy").textContent);
check("animations go on after a redraw: a negative delay", ["busy", "sleepy"].every((h) => /^-\d+ms$/.test(row(h).querySelector(".face").style.getPropertyValue("--zz"))));
const gone = () => $("messages").querySelector('[data-id="m1"]'), was = gone();
await wait(20); app.renderAll();
check("a message of a bot that left stays the same row", !!was?.querySelector(".asleep .zzz") && gone() === was);
$("bots-fold").click();
check("folded, a sleeping bot is still trouble", $("bots-fold").querySelector(".fold-note .bad")?.textContent.includes("1"), $("bots-fold").textContent);
$("bots-fold").click();
const { setLang } = await import(path.join(tmp, "i18n.js") + /\/i18n\.js(\?v=\d+)/.exec(src)[1]);
setLang("en"); await wait();
check("English: Asleep", row("sleepy").querySelector(".bot-sub").textContent.startsWith("Asleep · @sleepy"), row("sleepy").textContent);

// --- style.css
const css = fs.readFileSync(dir + "style.css", "utf8");
const rules = (sel) => css.split("\n").flatMap((l) => [...l.matchAll(/([^{}]+)\{([^{}]*)\}/g)]).filter((m) => m[1].trim() === sel).map((m) => m[2]).join(" ");
const lum = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4).reduce((s, c, i) => s + c * [.2126, .7152, .0722][i], 0);
const contrast = (a, b) => (Math.max(lum(a), lum(b)) + .05) / (Math.min(lum(a), lum(b)) + .05);
const token = (name) => new RegExp(`${name}: (#[0-9a-f]{6})`).exec(css)[1];
for (const [what, sel] of [["name", "#bots .off .bot-head b"], ["line under it", "#bots .off .bot-sub"]]) {
  const color = /color: (#[0-9a-f]{6})/.exec(rules(sel))?.[1];
  check(`a sleeping row's ${what} can be read, also under the pointer`, color && [token("--ink"), token("--ink-2")].every((bg) => contrast(color, bg) >= 4.5), color);
}
check("no dot asleep", /display: none/.test(rules(".face.asleep .dot")));
check("the capsule shows beside the channel's title", /display: flex/.test(rules("#channel-faces .face.busy .dot")) && /width:/.test(rules(".face.busy .dot")));
check("three z's, the last one large", /content: "z"/.test(rules(".face .zzz span::before")) && /content: "Z"/.test(rules(".face .zzz span:nth-child(3)::before")));
check("without animation all of it is in sight", [".face .zzz", ".face .zzz span", ".face .dot span"].every((s) => rules(s) && !/opacity|visibility|display: none/.test(rules(s)))
  && /@media \(prefers-reduced-motion: reduce\) \{ \*, ::before, ::after \{ animation: none !important/.test(css));

console.error = realError;
console.log(`${ok}/${n} passed`);
process.exit(ok === n ? 0 : 1);
