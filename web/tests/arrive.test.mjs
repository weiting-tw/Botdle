// A message that comes in while someone is here moves into place and makes a
// sound; what was there already does neither. web/app.js with a mocked Supabase
// client, and web/sound.js with a pretend sound card.
//   cd web/tests && npm install jsdom@25 && node arrive.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-arrive-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const d = w.document, ol = d.getElementById("messages");
const wait = (ms = 230) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (n, ok, info = "") => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : `  ${info}`)); };

// --- the clock, so that a time away takes no time here
const realNow = Date.now; let ahead = 0;
Date.now = () => realNow() + ahead;
// --- the layout: every row 60 high, the list 300
const VIEW = 300, ROW = 60;
let top = 0;
Object.defineProperties(ol, {
  clientHeight: { get: () => VIEW }, scrollHeight: { get: () => Math.max(VIEW, ol.children.length * ROW) },
  scrollTop: { get: () => (top = Math.max(0, Math.min(top, ol.scrollHeight - VIEW))), set: (v) => { top = v; } },
});
w.HTMLElement.prototype.getBoundingClientRect = function () {
  const y = this === ol ? 0 : this.parentNode === ol ? [...ol.children].indexOf(this) * ROW - ol.scrollTop : 0, h = this === ol ? VIEW : ROW;
  return { x: 0, y, top: y, bottom: y + h, height: h, left: 0, right: 0, width: 0 };
};
// --- what moves
let moves = [], less = false;
w.Element.prototype.animate = function (frames, options) { const m = { node: this, frames, options, cancelled: false, cancel() { this.cancelled = true; } }; if (!this.closest(".face, #channels") && this.id !== "messages") moves.push(m); return m; }; // what the faces do is in faces.test.mjs
globalThis.matchMedia = w.matchMedia = (q) => ({ matches: q.includes("reduced-motion") ? less : false, addEventListener() {} });
let sounds = 0;
w.addEventListener("botdle:message", () => sounds++);
let hidden = false;
Object.defineProperty(d, "hidden", { get: () => hidden, configurable: true });

// --- the backend
const WS = "ws1", ME = "u1", start = realNow() - 3600e3;
let n = 0;
const msg = (who, body, x = {}) => ({ id: `m${++n}`, channel_id: "ch1", type: "text", body, hop: 0, attachments: [], mentioned_agent_ids: [], created_at: new Date(start + n * 400000).toISOString(),
  ...(who === ME || who === "u2" ? { sender_kind: "human", sender_user_id: who } : who ? { sender_kind: "agent", sender_agent_id: who } : { sender_kind: "system", type: "status", meta: { event: "bot_joined", agent_id: "a1", handle: "coder", display_name: "Coder" } }), ...x });
const T = {
  workspaces: [{ id: WS, name: "W", owner_id: ME }],
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "dev", workspace_id: WS, hop_limit: 10 }],
  agents: ["coder", "scout"].map((h, i) => ({ id: `a${i + 1}`, handle: h, display_name: h, workspace_id: WS })),
  connectors: [1, 2].map((i) => ({ id: `k${i}`, agent_id: `a${i}`, workspace_id: WS, status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/0.6.2", paired_at: new Date(start).toISOString(),
    last_poll_at: new Date().toISOString(), last_heartbeat_at: new Date().toISOString(), observed_poll_interval_seconds: 3600 })),
  channel_members: [1, 2].map((i) => ({ id: `cm${i}`, kind: "agent", agent_id: `a${i}`, channel_id: "ch1" })),
  messages: [], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [],
};
for (let i = 0; i < 12; i++) T.messages.push(msg(i % 2 ? "a1" : ME, `old ${i}`));
T.messages.push(msg("a1", "in dev", { channel_id: "ch2" }));
function from(t) {
  const eq = [];
  const q = { then: (ok, no) => {
    const rows = structuredClone(T[t]).filter((r) => eq.every(([k, v]) => !(k in r) || r[k] === v));
    return Promise.resolve({ data: ["messages", "message_state_log"].includes(t) ? rows.reverse() : rows, error: null }).then(ok, no);
  } };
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
globalThis.fetch = async () => ({ ok: true, json: async () => ({ workspace: { id: WS, name: "W", owner_id: ME } }) });
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "((f) => { globalThis.__tick = f; })(");
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
fs.cpSync(dir + "sound.js", path.join(tmp, "sound.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));

const push = async (table = "messages") => { for (const [f, fn] of sub.h) if (f.table === table) fn({ eventType: "INSERT", new: {}, old: {} }); await wait(); };
const say = async (...m) => { moves = []; sounds = 0; T.messages.push(...m); await push(); };
const li = (id) => [...ol.children].find((x) => x.dataset.id === id);
const inRow = (id) => moves.filter((m) => m.node !== li(id) && li(id)?.contains(m.node));
const above = () => moves.filter((m) => m.node.parentNode === ol && /^translateY/.test(m.frames[0].transform ?? ""));
const still = (what) => check(what, !moves.length && !sounds, `${moves.length} moves, ${sounds} sounds`);
const settled = () => wait(650);

// --- what was there already
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: ME, email: "me@example.com" } });
await wait();
check("the channel is open", ol.children.length > 12, ol.children.length);
still("opening a channel: nothing moves, no sound");
sub.say("SUBSCRIBED"); await wait();
still("the connection is up: nothing either");

// --- a bot answers
let m = msg("a1", "answer"); await say(m);
check("a bot's message: one sound", sounds === 1, sounds);
const text = inRow(m.id).find((x) => x.node.classList.contains("text"));
check("it grows out of its corner, from the left", text?.frames[0].opacity === 0 && text.frames[0].transformOrigin === "0 0" && /scale/.test(text.frames[0].transform));
check("and waits unseen until its turn", text.options.fill === "backwards" && text.options.delay > 0);
check("and is there within a third of a second, without a bounce", inRow(m.id).every((x) => x.options.delay + x.options.duration <= 334 && !/, 1\.\d/.test(x.options.easing)));
check("the face fades in where it is (it hops when its message is there: faces.test.mjs)", inRow(m.id).filter((x) => x.node.classList.contains("avatar")).every((x) => !x.frames[0].transform));
const told = () => d.getElementById("arrived").textContent;
check("a screen reader says who and what, politely", d.getElementById("arrived").getAttribute("role") === "status" && /：answer$/.test(told()), told());
check("the rows above go up smoothly, by the height of the new one", above().length > 0 && above()[0].frames[0].transform === `translateY(${ROW}px)`, above()[0]?.frames[0].transform);
check("only those on the screen", above().length <= VIEW / ROW + 1, above().length);
check("and not the new one", !above().some((x) => x.node === li(m.id)));
check("nothing of it stays in the page", !/new|arriv|style/.test(li(m.id).outerHTML.match(/<li[^>]*>/)[0]));
const was = li(m.id), first = moves.slice();
moves = []; sounds = 0; await push("message_state_log");
check("read again: it stays the same row, and doesn't start over", li(m.id) === was && !moves.length && !sounds);

// --- drawn again while it moves
m = msg(ME, "@coder hi", { mentioned_agent_ids: ["a1"] }); await say(m);
const mine = inRow(m.id).find((x) => x.node.classList.contains("text")), old = li(m.id);
check("my own message moves too, from the right", mine?.frames[0].transformOrigin === "100% 100%");
check("without a sound: I know that I sent it", sounds === 0 && /：answer$/.test(told()));
T.message_state_log.push({ id: 1, message_id: m.id, channel_id: "ch1", connector_id: "k1", state: "dispatched", detail: { agent_id: "a1" }, at: new Date().toISOString() });
moves = []; await push("message_state_log");
const again = inRow(m.id).find((x) => x.node.classList.contains("text"));
check("a status comes while it moves: the new row goes on from there", li(m.id) !== old && again && again.options.delay < 0 && mine.cancelled, again?.options.delay);
await settled();

// --- several, and who else
const two = [msg("a1", "one"), msg("a2", "two")]; await say(...two);
const starts = two.map((x) => Math.round(inRow(x.id)[0]?.options.delay));
check("two at once: one after the other, one sound", starts[1] - starts[0] === 60 && sounds === 1, `${starts} ${sounds}`);
await settled();
const many = Array.from({ length: 8 }, (_, i) => msg(i % 2 ? "a1" : "a2", `many ${i}`)); await say(...many);
const waits = many.map((x) => Math.round(inRow(x.id)[0]?.options.delay));
check("many at once: nobody waits long", Math.max(...waits) <= 40 + 3 * 60 && sounds === 1, `${waits} ${sounds}`);
check("a screen reader hears how many, not all of them", told() === "8 則新訊息", told());
await settled();
m = msg("a1", "more", { created_at: new Date(new Date(many.at(-1).created_at).getTime() + 1000).toISOString() }); await say(m);
check("a message that goes on from the one above moves in as well", li(m.id).classList.contains("cont") && inRow(m.id).length);
await settled();
m = msg("u2", "from someone else"); await say(m);
check("another person's message sounds as well", sounds === 1 && inRow(m.id).length > 0);
await settled();
m = msg(null, ""); await say(m);
check("a bot joined: the line fades in, without a sound", sounds === 0 && moves.some((x) => x.node === li(m.id) && x.frames[0].opacity === 0 && !x.frames[0].transform));
await settled();

// --- reading further up
ol.scrollTop = 0; ol.dispatchEvent(new w.Event("scroll"));
m = msg("a1", "below"); await say(m);
check("someone reads further up: the page stays, the button down hops, and it sounds", ol.scrollTop === 0 && moves.length === 1 && moves[0].node.id === "to-latest" && sounds === 1, moves.length);
ol.scrollTop = 1e6; ol.dispatchEvent(new w.Event("scroll"));
moves = []; sounds = 0; await push(); still("going down to it later: nothing more");

// --- a time away
ahead += 3600e3; m = msg("a1", "while you were away"); await say(m);
still("an hour asleep: what came meanwhile is just there");
check("(it is there)", !!li(m.id));
m = msg("a1", "now again"); await say(m);
check("and the next one is new again", sounds === 1 && inRow(m.id).length > 0);
await settled();
hidden = true; ahead += 3600e3; m = msg("a1", "tab in the background"); await say(m);
check("another tab is in front, still connected: it sounds", sounds === 1);
await settled();
const silent = console.warn; console.warn = () => {};
sub.say("CHANNEL_ERROR"); console.warn = silent; ahead += 3600e3; T.messages.push(msg("a1", "missed")); moves = []; sounds = 0;
sub.say("SUBSCRIBED"); await wait();
still("the connection was down for an hour: what it missed makes no sound");
hidden = false; await push(); await settled();
console.warn = () => {}; sub.say("CHANNEL_ERROR"); console.warn = silent; ahead += 8000; moves = []; sounds = 0; T.messages.push(m = msg("a1", "after a hiccup")); sub.say("SUBSCRIBED"); await wait();
check("down for a moment only: it is new", sounds === 1 && inRow(m.id).length > 0);
await settled();

// --- other channels and old messages
moves = []; sounds = 0; T.messages.push(msg("a1", "in dev, unseen", { channel_id: "ch2" }));
[...d.querySelectorAll("#channels button")].find((b) => b.textContent.includes("dev")).click(); await wait();
check("(dev is open)", ol.textContent.includes("in dev, unseen")); still("changing channels: nothing moves, no sound");
sub.say("SUBSCRIBED"); await wait(); m = msg("a1", "live in dev", { channel_id: "ch2" }); await say(m);
check("then what comes in there is new", sounds === 1 && inRow(m.id).length > 0);
[...d.querySelectorAll("#channels button")].find((b) => b.textContent.includes("general")).click(); await wait(); sub.say("SUBSCRIBED"); await wait(); await settled();

// --- less motion
less = true; m = msg("a1", "calm"); await say(m);
check("who asked for less motion sees none, and hears it", !moves.length && sounds === 1);
less = false;

// --- the sound itself
let made = [], started = 0, state = "suspended", resumes = 0;
class Card {
  sampleRate = 48000; destination = {}; get state() { return state; }
  constructor() { made.push(this); }
  resume() { resumes++; return state === "blocked" ? new Promise(() => {}) : Promise.resolve().then(() => { state = "running"; }); }
  createBuffer(c, len, rate) { const x = new Float32Array(len); return { length: len, rate, getChannelData: () => x }; }
  createBufferSource() { return { connect() {}, start() { started++; } }; }
}
globalThis.AudioContext = Card;
const { notes } = await import(path.join(tmp, "sound.js"));
const out = notes(48000), peak = out.reduce((a, x) => Math.max(a, Math.abs(x)), 0);
check("short, under a third of a second", out.length / 48000 <= 0.33, out.length / 48000);
check("quiet: its loudest point is 0.11 of full (-19 dB)", Math.abs(peak - 0.11) < 0.001, peak);
check("no click: it starts and ends at nothing", Math.abs(out[0]) < 1e-4 && Math.abs(out.at(-1)) < 1e-6 && Math.max(...out.slice(1).map((x, i) => Math.abs(x - out[i]))) < 0.05);
const strength = (f, a, b) => { let re = 0, im = 0; for (let i = Math.round(a * 48000); i < b * 48000; i++) { re += out[i] * Math.cos(2 * Math.PI * f * i / 48000); im += out[i] * Math.sin(2 * Math.PI * f * i / 48000); } return Math.hypot(re, im); };
check("it goes up: E5 first, then B5", strength(659.26, 0, 0.08) > 3 * strength(987.77, 0, 0.08) && strength(987.77, 0.1, 0.3) > 1.5 * strength(659.26, 0.1, 0.3));
const ring = () => w.dispatchEvent(new w.Event("botdle:message"));
ring(); await wait(5);
check("nothing was pressed yet: browsers allow no sound, and nothing breaks", !made.length && !started);
w.dispatchEvent(new w.Event("click")); await wait(5);
check("the first press makes it ready, without a sound", made.length === 1 && state === "running" && !started);
ring(); check("a message: it plays", started === 1, started);
ring(); ring(); check("two more within a moment: not again", started === 1, started);
let later = 0; const clock = performance.now.bind(performance); performance.now = () => clock() + later;
later = 4000; ring(); check("bots go on talking: still one sound", started === 1, started);
later = 5500; ring(); check("a later one: again", started === 2, started);
const button = d.getElementById("sound"), shown = () => [...button.querySelectorAll("[data-sound]")].filter((s) => !s.hidden).map((s) => s.textContent).join();
check("the switch says that it is on", shown() === "新訊息音效：開" && button.querySelector(".i-sound"), shown());
check("a small icon, with its name for a screen reader and a mouse", [...button.querySelectorAll("[data-sound]")].every((x) => x.classList.contains("sr")) && button.title === "新訊息音效：開" && button.classList.contains("icon-btn"), button.title);
button.click(); later += 5500; ring();
check("switched off: it says so and stays quiet", shown() === "新訊息音效：關" && !!button.querySelector(".i-mute") && started === 2, shown());
check("and is remembered on this device", localStorage.getItem("botdle.sound") === "off" && button.title === "新訊息音效：關");
button.click();
check("switched on: you hear it at once", started === 3 && localStorage.getItem("botdle.sound") === null, started);
state = "suspended"; later += 5500; ring(); await wait(5);
check("the phone stopped it meanwhile: it starts again", started === 4, started);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
