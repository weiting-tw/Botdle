// A bot that connects for the first time wakes up, once: in the add sheet, or in
// the note at the top when that isn't open. web/app.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node wake.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-wake-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const d = w.document, $ = (id) => d.getElementById(id);
const wait = (ms = 230) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (n, ok, info = "") => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : `  ${info}`)); };

// --- what moves, what is heard, and whether anybody looks
let moves = [], less = false, sounds = 0, hidden = false;
w.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 10, y: 10, left: 10, top: 10, right: 50, bottom: 50, width: 40, height: 40 });
w.HTMLElement.prototype.animate = function (frames, options) { const m = { node: this, frames, options, cancel() {} }; moves.push(m); return m; };
globalThis.getComputedStyle = (n) => ({ getPropertyValue: () => n.classList.contains("asleep") ? " #a5a6ad" : " #0a7a80" });
globalThis.matchMedia = w.matchMedia = (q) => ({ matches: q.includes("reduced-motion") ? less : false, addEventListener() {} });
w.addEventListener("botdle:joined", () => sounds++);
Object.defineProperty(d, "hidden", { get: () => hidden, configurable: true });

// --- the backend
const WS = "ws1", ME = "u1", now = () => new Date().toISOString();
const conn = (id, agent, x = {}) => ({ id, agent_id: agent, workspace_id: WS, status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/0.11.0", paired_at: now(), last_poll_at: now(), last_heartbeat_at: now(), observed_poll_interval_seconds: 10, ...x });
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: [{ id: "a0", handle: "echo", display_name: "Echo", workspace_id: WS }],
  connectors: [conn("k0", "a0", { capabilities: ["echo", "hosted"], version: "hosted-echo/1" })],
  channel_members: [], messages: [], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], workspace_members: [],
};
function from(t) {
  const eq = [], q = { then: (ok, no) => Promise.resolve({ data: structuredClone(T[t] ?? []).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v)), error: null }).then(ok, no) };
  for (const m of ["select", "order", "limit", "gte", "gt", "lte", "in"]) q[m] = () => q;
  q.eq = (k, v) => { eq.push([k, v]); return q; };
  return q;
}
let authCb, sub;
globalThis.__mock = { createClient: () => ({
  from, removeChannel: () => {},
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => (sub = { h: [], on(_, f, fn) { this.h.push([f, fn]); return this; }, subscribe(cb) { this.say = cb; return this; } }),
}) };
globalThis.fetch = async (url, o) => ({ ok: true, json: async () => {
  if (!String(url).endsWith("/owner/connect")) return { workspace: { id: WS, name: "W", owner_id: ME } };
  const b = JSON.parse(o.body);
  let a = T.agents.find((x) => x.handle === b.handle);
  if (!a) T.agents.push(a = { id: `a-${b.handle}`, handle: b.handle, display_name: b.display_name, workspace_id: WS });
  return { agent: a, connect_code: "bdd_TEST", expires_at: new Date(Date.now() + 1800e3).toISOString(), joins_existing: false };
} });
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "((f) => { globalThis.__tick = f; })(");
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "sound.js"]) fs.cpSync(dir + f, path.join(tmp, f));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));

const push = async () => { for (const [f, fn] of sub.h) if (f.table === "connectors") fn({ eventType: "INSERT", new: {}, old: {} }); await wait(); };
const change = async (id, x) => { Object.assign(T.connectors.find((c) => c.id === id), x); await push(); };
const fresh = () => { moves = []; sounds = 0; $("toast").hidden = true; $("toast").replaceChildren(); };
const box = $("connect-status"), f = () => box.querySelector(".face"), toast = $("toast");
const eyes = () => moves.filter((m) => m.node.parentNode?.classList?.contains("face") && m.node.tagName === "I");
const pieces = () => moves.filter((m) => m.node.classList.contains("piece"));
const still = (what) => check(what, !moves.length && !sounds, `${moves.length} moves, ${sounds} sounds`);
async function add(handle) {
  $("add-open").click(); $("pick-code").click();
  $("connect-name").value = handle; $("connect-handle").value = handle;
  for (const i of d.querySelectorAll("#connect-channels input")) i.checked = true;
  $("connect-form").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
  await wait();
}
const shut = async () => { $("connect-done").click(); await wait(20); if ($("add-sheet").open) $("add-sheet").close(); };

authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: "me@example.com" } });
await wait(); sub.say("SUBSCRIBED"); await wait();
still("loading the page: a bot that is there already doesn't wake up");

// --- the first bot of your own, in the add sheet
await add("orca");
check("while waiting its face sleeps", box.classList.contains("wait") && f()?.classList.contains("asleep"), box.outerHTML.slice(0, 200));
still("and nothing moves yet");
const asleep = f(); await push();
check("read again while waiting: the same face stays", f() === asleep);
T.connectors.push(conn("k1", "a-orca", { last_poll_at: null, last_heartbeat_at: null })); await push();
check("it has its credential but doesn't run", box.classList.contains("warn"));
still("so it doesn't wake up yet");
await change("k1", { last_poll_at: now(), last_heartbeat_at: now() });
check("it runs: the sheet says so", box.classList.contains("ok") && f() && !f().classList.contains("asleep"));
check("it jumps, opens both eyes and gets its colour", moves.some((m) => m.node === f() && m.frames.some((x) => x.translate)) && eyes().length === 2 && moves.some((m) => m.node === f() && m.frames[0]["--c"] === "#a5a6ad" && m.frames.at(-1)["--c"] === "#0a7a80"));
check("all from the same moment, and over within 1.3 seconds", moves.every((m) => !m.options.delay && m.options.duration <= 1300 && m.frames[0].offset === 0 && m.frames.at(-1).offset === 1), Math.max(...moves.map((m) => m.options.duration)));
check("the first one of your own: coloured pieces", pieces().length > 0, pieces().length);
check("without them it takes a second at most", moves.every((m) => m.node.classList.contains("piece") || m.options.duration <= 1000));
const go = moves.find((m) => m.node.tagName === "BUTTON");
check("the button is in place after half a second", go && go.options.duration <= 550, go?.options.duration);
check("one sound", sounds === 1, sounds);
check("the note at the top doesn't say it a second time", toast.hidden);
const was = f(); fresh();
await change("k1", { last_poll_at: now(), self_status: "busy" });
check("it checks in and starts to work: the same face goes on, only its dot changes", f() === was && was.querySelector(".dot").classList.contains("warn") && !moves.length && !sounds, was.querySelector(".dot").className);
for (const m of [...new Set([...box.querySelectorAll(".ring, .piece")])]) m.remove();
await change("k1", { status: "offline" }); await change("k1", { status: "connected", self_status: "idle", last_poll_at: now(), last_heartbeat_at: now() });
still("gone and back: not again");
await shut();

// --- while you are in the conversation
fresh(); T.agents.push({ id: "a-two", handle: "two", display_name: "Two", workspace_id: WS }); T.connectors.push(conn("k2", "a-two")); await push();
check("not in the sheet: the note at the top, with its face", !toast.hidden && toast.textContent.includes("@two") && toast.querySelectorAll(".face").length === 1, toast.outerHTML);
check("which wakes up there, with the sound", eyes().length === 2 && sounds === 1, `${eyes().length} ${sounds}`);
check("the second bot: no pieces", !pieces().length);
fresh(); T.connectors.push(conn("k2b", "a-two")); await push();
check("a new connection of a bot that was here before: only said", !toast.hidden && toast.textContent.includes("@two") && !toast.querySelector(".face"));
still("it doesn't wake up again");

// --- nobody looks: the phone shows the app where the text is pasted
fresh(); await add("three"); fresh(); hidden = true; d.dispatchEvent(new w.Event("visibilitychange"));
T.connectors.push(conn("k3", "a-three")); await push();
check("connected while the page is hidden", box.classList.contains("ok"));
still("it waits");
hidden = false; d.dispatchEvent(new w.Event("visibilitychange"));
check("back on the page: now it wakes up", eyes().length === 2 && sounds === 1, `${eyes().length} ${sounds}`);
fresh(); await wait(300); hidden = true; d.dispatchEvent(new w.Event("visibilitychange")); hidden = false; d.dispatchEvent(new w.Event("visibilitychange")); await wait();
still("away and back once more: not again");
await shut();

// --- less motion
less = true; fresh(); await add("four"); fresh(); T.connectors.push(conn("k4", "a-four")); await push();
check("less motion asked for: it is simply awake", box.classList.contains("ok") && !f().classList.contains("asleep") && !moves.length && !box.querySelector(".ring, .piece"), moves.length);
check("the sound is not motion: it stays", sounds === 1, sounds);

// --- several at once
less = false; await shut(); T.connectors = T.connectors.slice(0, 1); await push(); fresh();
for (const h of ["five", "six"]) { T.agents.push({ id: `a-${h}`, handle: h, display_name: h, workspace_id: WS }); T.connectors.push(conn(`k-${h}`, `a-${h}`)); }
await push();
const throwing = new Set(pieces().map((m) => m.node.parentNode));
check("two first bots at the same time: both wake up, one of them with pieces", toast.querySelectorAll(".face").length === 2 && eyes().length === 4 && throwing.size === 1 && sounds === 1, `${eyes().length} ${throwing.size} ${sounds}`);

// --- the sound
const { notes, JOINED } = await import(path.join(tmp, "sound.js"));
const out = notes(48000, JOINED), peak = out.reduce((a, x) => Math.max(a, Math.abs(x)), 0);
check("as quiet as a message, and under half a second", Math.abs(peak - 0.11) < 0.001 && out.length / 48000 <= 0.45, `${peak} ${out.length / 48000}`);
check("no click at either end", Math.abs(out[0]) < 1e-4 && Math.abs(out.at(-1)) < 1e-6);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
