// Reading further up in a long conversation: what is on the screen stays where
// it is while messages and statuses come in. web/app.js with a mocked Supabase
// client. The test DOM has no layout, so #messages gets a simple one here: every
// row is as tall as its text is long, a picture 280, and nothing holds the place by itself (a
// browser does that only as long as the row it holds on to is not replaced).
//   cd web/tests && npm install jsdom@25 && node scroll.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-scroll-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const d = w.document, ol = d.getElementById("messages");
const wait = (ms = 230) => new Promise((r) => setTimeout(r, ms));

// --- the layout
const VIEW = 600, BOX = 100; // the list is 600 high and starts 100 from the top
let opened = null; // the message whose steps were opened
let onTheWay = false; // pictures: not here yet, so without a height
let whole = false; // as WebKit: what is written to scrollTop loses its fraction, while the emoji under a message make it 97.89 higher
const tall = (li) => (whole && li.querySelector(".reaction") ? 97.89 : 0) + 40 + 22 * Math.ceil(li.textContent.length / 30) + (onTheWay ? 0 : 280) * li.querySelectorAll("img").length + (li.dataset.id === opened ? 240 : 0);
const total = () => [...ol.children].reduce((sum, li) => sum + tall(li), 0);
let top = 0;
Object.defineProperties(ol, {
  clientHeight: { get: () => VIEW },
  scrollHeight: { get: () => Math.max(VIEW, total()) },
  scrollTop: { get: () => (top = Math.max(0, Math.min(top, ol.scrollHeight - VIEW))), set: (v) => { top = whole ? Math.trunc(v) : v; } },
});
// The note about old messages takes some of the height, and the page is told of that.
Object.defineProperty(ol, "offsetHeight", { get: () => VIEW - (d.getElementById("old-note").hidden ? 0 : 40) });
const sized = [], watched = []; // who is told of the list's size, and of another box's
globalThis.ResizeObserver = class { constructor(fn) { this.fn = fn; } observe(box) { if (box === ol) sized.push(this.fn); else watched.push([box, this.fn]); } };
w.HTMLElement.prototype.scrollIntoView = function () { if (this.parentNode === ol) { ol.scrollTop += at(this.dataset.id) - BOX - 100; ol.dispatchEvent(new w.Event("scroll")); } };
const rect = (y, height) => ({ x: 0, y, top: y, bottom: y + height, height, left: 0, right: 0, width: 0 });
w.HTMLElement.prototype.getBoundingClientRect = function () {
  if (this === ol) return rect(BOX, VIEW);
  if (this.parentNode !== ol) return rect(0, 0);
  let y = BOX - ol.scrollTop;
  for (const li of ol.children) { if (li === this) break; y += tall(li); }
  return rect(y, tall(this));
};
const scrollTo = (y) => { ol.scrollTop = y; ol.dispatchEvent(new w.Event("scroll")); };
const fromBottom = () => ol.scrollHeight - ol.scrollTop - VIEW;
const li = (id) => [...ol.children].find((x) => x.dataset.id === id);
const at = (id) => li(id)?.getBoundingClientRect().top;
// The first message that starts on the screen.
const reading = () => [...ol.children].find((x) => x.dataset.id && at(x.dataset.id) >= BOX).dataset.id;

// --- the backend: 130 messages, of which the page reads the latest 100
const WS = "ws1", U = "u1", A = "a1", start = Date.now() - 3 * 3600e3;
let count = 0;
const say = (channel_id = "ch1") => {
  const i = count++;
  return { id: `m${i}`, channel_id, sender_kind: "agent", sender_agent_id: A, type: "text", body: `${i} ${"long text ".repeat(5 + (i * 7) % 40)}`, hop: 0,
    attachments: [], mentioned_agent_ids: [], created_at: new Date(start + i * 1000).toISOString() };
};
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "dev", workspace_id: WS, hop_limit: 10 }],
  agents: [{ id: A, handle: "echo", display_name: "Echo", workspace_id: WS }],
  connectors: [{ id: "c1", agent_id: A, workspace_id: WS, mode: "polling", status: "connected", self_status: "idle", capabilities: [], paired_at: new Date(start).toISOString(),
    last_heartbeat_at: new Date().toISOString(), last_poll_at: new Date().toISOString(), observed_poll_interval_seconds: 25 }],
  channel_members: [{ id: "cm1", kind: "agent", agent_id: A, channel_id: "ch1" }],
  messages: Array.from({ length: 130 }, () => say()), message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], message_reactions: [],
};
let logged = 0;
const status = (message_id, state) => T.message_state_log.push({ id: ++logged, message_id, channel_id: "ch1", connector_id: "c1", state, component: "hub", attempt: 1, detail: { agent_id: A }, at: new Date().toISOString() });
status("m31", "processing");
function from(t) {
  const has = [];
  let down = false, most = Infinity;
  const q = {
    select: () => q,
    is: (k, v) => { has.push((r) => (r[k] ?? null) === v); return q; },
    eq: (k, v) => { has.push((r) => !(k in r) || r[k] === v); return q; },
    in: (k, vs) => { has.push((r) => vs.includes(r[k])); return q; },
    lte: (k, v) => { has.push((r) => r[k] <= v); return q; },
    gt: (k, v) => { has.push((r) => r[k] > v); return q; },
    gte: (k, v) => { has.push((r) => r[k] >= v); return q; },
    order: (_, o) => { down = o?.ascending === false; return q; },
    limit: (n) => { most = n; return q; },
    insert: async (row) => { T.messages.push({ ...say(), ...row, id: "mine", type: "text", hop: 0 }); return { data: null, error: null }; },
    then: (ok, no) => {
      const rows = structuredClone(T[t]).filter((r) => has.every((f) => f(r)));
      return Promise.resolve({ data: (down ? rows.reverse() : rows).slice(0, most), error: null }).then(ok, no);
    },
  };
  return q;
}
const subs = [];
let authCb;
globalThis.__mock = { createClient: () => ({
  from,
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => { const c = { h: [], on: (_, f, fn) => { c.h.push([f, fn]); return c; }, subscribe: () => c }; subs.push(c); return c; },
  removeChannel: () => {},
}) };
const photo = "ch1/photo.png";
globalThis.fetch = async (url) => ({ ok: true, json: async () => String(url).endsWith("/attachments/urls")
  ? { expires_in: 3600, urls: { [photo]: `https://x.supabase.co/storage/v1/object/sign/attachments/${photo}?token=t` } }
  : { workspace: { id: WS, name: "W", owner_id: U } } });
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "((f) => { globalThis.__tick = f; })(");
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));

const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : "  " + info)); };
// Something was written in the database: tell the page, as Realtime would.
const push = async (table) => { for (const [f, fn] of subs.at(-1).h) if (f.table === table) fn({ eventType: "INSERT", new: {}, old: {} }); await wait(); };
const arrives = (n = 1) => { for (let i = 0; i < n; i++) T.messages.push(say()); return push("messages"); };
const reacted = (message_id) => { // a trigger touches the message itself
  for (const emoji of ["👌", "👍", "👎", "❤️", "😂", "🎉", "👀", "🙏"]) T.message_reactions.push({ message_id, channel_id: "ch1", emoji, user_id: null, agent_id: A, created_at: new Date().toISOString() });
  return push("messages");
};
const goesOn = (id, state) => { status(id, state); return push("message_state_log"); };

authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait();
check("a channel opens at its newest message", fromBottom() === 0 && li("m129") && !li("m29") && li("m30"), `${fromBottom()} from the bottom`);

// --- reading in the middle
scrollTo(Math.round(ol.scrollHeight / 2));
let id = reading(), y = at(id), same = li(id);
await arrives();
check("a new message leaves what you read in place", at(id) === y, `${id} went from ${y} to ${at(id)}`);
check("and its row is not made anew, so a selection in it stays", li(id) === same);
check("the new message is there", !!li("m130"));
await arrives(3);
check("so do three at once", at(id) === y, `${id} went from ${y} to ${at(id)}`);
await goesOn("m40", "processing");
check("a status under a message further up does too", li("m40").querySelector(".eyes") && at(id) === y, `${id} went from ${y} to ${at(id)}`);
await goesOn("m133", "processing");
check("and one further down", li("m133").querySelector(".eyes") && at(id) === y, `${id} went from ${y} to ${at(id)}`);
T.messages.find((m) => m.id === "m41").attachments = [{ path: photo, name: "photo.png", mime: "image/png", size: 1000 }];
await push("messages");
check("and a picture whose link comes in further up", li("m41").querySelector("img") && at(id) === y, `${id} went from ${y} to ${at(id)}`);

await reacted("m42");
check("and emoji on one further up", li("m42").querySelectorAll(".reaction").length === 8 && at(id) === y, `${id} went from ${y} to ${at(id)}`);

// --- reading the oldest ones loaded
scrollTo(0);
scrollTo(Math.round(tall(ol.children[0]) + 10)); // m30 is partly above the edge
id = "m31"; y = at(id);
await arrives(5);
check("the oldest messages stay while you read them", li("m30") && li("m31") && at(id) === y, `${id} went from ${y} to ${at(id)}`);
check("with their status", !!li("m31")?.querySelector(".eyes"));
await goesOn("m31", "replied");
check("which still changes", li("m31")?.querySelector(".chain")?.textContent.includes("✓"), li("m31")?.textContent.slice(-40));
T.messages.find((m) => m.id === "m30").body = "changed";
T.messages = T.messages.filter((m) => m.id !== "m33");
y = at("m30"); // the top one on the screen
await push("messages");
check("one of them that is deleted goes, one that is changed shows it", !li("m33") && li("m30").textContent.includes("changed") && at("m30") === y, `m30 went from ${y} to ${at("m30")}`);

// --- near the bottom
scrollTo(ol.scrollHeight);
await goesOn("m138", "processing");
check("at the bottom, a status that makes the last message taller is followed", li("m138").querySelector(".eyes") && fromBottom() === 0, fromBottom());
await reacted("m138");
check("so are emoji on it", li("m138").querySelectorAll(".reaction").length === 8 && fromBottom() === 0, fromBottom());
await arrives();
check("so is a new message", li("m139") && fromBottom() === 0, fromBottom());
check("and the oldest ones are let go again", !li("m30") && ol.querySelectorAll(".msg").length === 100, ol.querySelectorAll(".msg").length);
// A picture gets its height, and the page is drawn again before a browser tells it of that: in between the end is
// further down, though nobody went up. The new message pushes out the oldest one, so every row moves.
const pictured = (now) => { onTheWay = now; T.messages.at(-1).attachments = [{ path: photo, name: "photo.png", mime: "image/png", size: 1000 }]; };
const told = () => { ol.dispatchEvent(new w.Event("scroll")); for (const [box, fn] of watched) if (ol.contains(box)) fn(); };
pictured(true); await push("messages");
const waiting = li("m139").querySelector("img") && fromBottom() === 0;
onTheWay = false;
const further = fromBottom();
await arrives(); const drawn = fromBottom(); told();
check("at the bottom, a picture that arrives just before a new message is followed", waiting && further === 280 && li("m140") && drawn === 0 && fromBottom() === 0, `${further}, then ${drawn} and ${fromBottom()} from the bottom`);
// The same with someone who has just gone up, which the page is not told of yet either.
pictured(true); await push("messages");
onTheWay = false; ol.scrollTop -= 100;
id = "m139"; y = at(id);
await goesOn("m100", "processing"); told();
check("but not by someone who has just begun to scroll up", at(id) === y && fromBottom() === 380, `${id} went from ${y} to ${at(id)}, ${fromBottom()} from the bottom`);
// Opening what is folded in the last message makes it taller too, and the page isn't told of that at all.
scrollTo(ol.scrollHeight);
await goesOn("m140", "processing");
li("m140").querySelector(".eyes-open").click(); opened = "m140";
id = "m140"; y = at(id);
await goesOn("m100", "replied");
check("nor away from what someone has just opened at the bottom", fromBottom() === 240 && at(id) === y, `${id} went from ${y} to ${at(id)}, ${fromBottom()} from the bottom`);
opened = null;
scrollTo(ol.scrollHeight);
scrollTo(ol.scrollTop - 50); // the start of scrolling up
id = "m140"; y = at(id);
await goesOn("m101", "processing");
check("scrolling up is not pulled back down by a status", at(id) === y, `${id} went from ${y} to ${at(id)}`);
await arrives();
check("a new message this close to the bottom is still followed", li("m141") && fromBottom() === 0, fromBottom());

// --- a browser that keeps only whole pixels
whole = true; scrollTo(Math.round(ol.scrollHeight / 2));
id = reading(); y = at(id); const stood = ol.scrollTop, higher = [], back = [];
for (let i = 0; i < 6; i++) {
  await reacted("m60"); higher.push(ol.scrollTop - stood);
  T.message_reactions = T.message_reactions.filter((x) => x.message_id !== "m60"); await push("messages"); back.push(ol.scrollTop - stood);
}
check("a row further up that gets higher and lower again and again leaves it in place, not a pixel further each time",
  at("m60") < BOX && higher.every((x) => x > 90) && back.every((x) => Math.abs(x) <= 1) && Math.abs(at(id) - y) <= 1, `higher ${higher}, back ${back}, ${id} went from ${y} to ${at(id)}`);
whole = false;

// --- a very long time further up
scrollTo(500);
for (let i = 0; i < 4; i++) await arrives(40);
check("no more than 200 messages are kept", ol.querySelectorAll(".msg").length === 200 && li(`m${count - 1}`), ol.querySelectorAll(".msg").length);
scrollTo(500);
const all = T.messages;
T.messages = [];
await push("messages");
check("nothing is left once the channel can't be read any more", !ol.querySelector(".msg"), ol.querySelectorAll(".msg").length);
T.messages = all;
await push("messages");

// --- more statuses than are read at once
scrollTo(ol.scrollHeight);
for (let i = 0; i < 2000; i++) status(T.messages.at(-90).id, "processing");
await goesOn(T.messages.at(-1).id, "processing");
check("the newest message keeps its status", !!li(T.messages.at(-1).id)?.querySelector(".chain, .eyes"));

// --- what moves the list on purpose
scrollTo(500);
d.getElementById("body").value = "hi";
d.getElementById("composer").dispatchEvent(new w.Event("submit", { cancelable: true, bubbles: true }));
await wait(); await push("messages");
check("your own message scrolls down to it", li("mine") && fromBottom() === 0, fromBottom());
sized.forEach((fn) => fn());
T.messages.find((m) => m.id === "m5").body += " and more".repeat(100);
T.messages.push({ ...say(), reply_to_id: "m5" });
await push("messages");
const quoting = T.messages.at(-1).id, before = at(quoting);
const quote = (part) => li(quoting).querySelector(`.quote-${part}`);
quote("fold").click(); sized.forEach((fn) => fn());
check("opening a quote at the bottom leaves it where it was", quote("go") && at(quoting) === before, `${before} -> ${at(quoting)}`);
quote("fold").click(); await wait();
check("so does folding it", !quote("go") && at(quoting) === before, `${before} -> ${at(quoting)}`);
quote("fold").click(); quote("go").click(); await wait();
sized.forEach((fn) => fn()); // the note came
check("from the bottom to a message far back: it is on the screen", at("m5") === BOX + 100, `m5 is at ${at("m5")}`);
y = at("m5"); await arrives();
check("and stays there", at("m5") === y, `m5 went from ${y} to ${at("m5")}`);
d.getElementById("to-latest").click(); await wait();
check("and back to the newest", fromBottom() === 0 && li(`m${count - 1}`), fromBottom());
T.messages.push(...Array.from({ length: 20 }, () => say("ch2")));
scrollTo(500);
d.querySelectorAll("#channels li")[1].click(); await wait();
check("another channel opens at its newest message, without the old one's", fromBottom() === 0 && ol.querySelectorAll(".msg").length === 20, `${fromBottom()}, ${ol.querySelectorAll(".msg").length} messages`);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
