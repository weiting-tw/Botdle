// Two lists of messages with their boxes on one page: what is typed, picked, scrolled and sent in one
// leaves the other as it is, and nothing of the second is left once another channel is opened. The page itself
// has only one so far, so the second is put in here, as a copy of #talk whose ids are data-part. web/app.js with a
// mocked Supabase client, and as in scroll.test.mjs a simple layout: a row is as tall as its text is long.
//   cd web/tests && npm install jsdom@25 && node two-lists.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-two-lists-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event", "AbortController", "AbortSignal"]) globalThis[k] = w[k];
globalThis.window = w;
const d = w.document;
const wait = (ms = 230) => new Promise((r) => setTimeout(r, ms));
URL.createObjectURL = (f) => `blob:${f.name}`; URL.revokeObjectURL = () => {};

// --- who listens and who watches
const listening = []; // { node, type, f, capture, signal }, while it does
const { addEventListener: add, removeEventListener: remove } = w.EventTarget.prototype;
const same = (x, node, type, f, how) => x.node === node && x.type === type && x.f === f && x.capture === !!(how?.capture ?? (how === true));
w.EventTarget.prototype.addEventListener = function (type, f, how) {
  listening.push({ node: this, type, f, capture: !!(how?.capture ?? (how === true)), signal: how?.signal });
  return add.call(this, type, f, how);
};
w.EventTarget.prototype.removeEventListener = function (type, f, how) {
  const i = listening.findIndex((x) => same(x, this, type, f, how));
  if (i >= 0) listening.splice(i, 1);
  return remove.call(this, type, f, how);
};
const listens = (node) => listening.filter((x) => x.node === node && !x.signal?.aborted);
const observers = new Set();
globalThis.ResizeObserver = class {
  constructor(fn) { this.fn = fn; this.on = new Set(); observers.add(this); }
  observe(node) { this.on.add(node); }
  unobserve(node) { this.on.delete(node); }
  disconnect() { this.on.clear(); }
};
// The timers that have not gone off yet.
const timers = new Set(), { setTimeout: later, clearTimeout: never } = globalThis;
globalThis.setTimeout = (f, ms, ...with_) => { const id = later(() => { timers.delete(id); f(...with_); }, ms); timers.add(id); return id; };
globalThis.clearTimeout = (id) => { timers.delete(id); never(id); };

// --- the layout: each list is 600 high and starts 100 from the top
const VIEW = 600, TOP = 100, tops = new Map();
const isList = (n) => n?.id === "messages" || n?.dataset?.part === "messages";
const tall = (li) => 40 + 22 * Math.ceil(li.textContent.length / 30);
const total = (ol) => [...ol.children].reduce((sum, li) => sum + tall(li), 0);
const layout = (ol) => Object.defineProperties(ol, {
  clientHeight: { get: () => VIEW }, offsetHeight: { get: () => VIEW },
  scrollHeight: { get: () => Math.max(VIEW, total(ol)) },
  scrollTop: { get: () => { const y = Math.max(0, Math.min(tops.get(ol) ?? 0, ol.scrollHeight - VIEW)); tops.set(ol, y); return y; }, set: (y) => { tops.set(ol, y); } },
});
const rect = (y, height) => ({ x: 0, y, top: y, bottom: y + height, height, left: 0, right: 0, width: 0 });
w.HTMLElement.prototype.getBoundingClientRect = function () {
  if (isList(this)) return rect(TOP, VIEW);
  if (!isList(this.parentNode)) return rect(0, 0);
  let y = TOP - this.parentNode.scrollTop;
  for (const li of this.parentNode.children) { if (li === this) break; y += tall(li); }
  return rect(y, tall(this));
};
w.HTMLElement.prototype.scrollIntoView = () => {};
layout(d.getElementById("messages"));

// --- the backend: three channels, with a bot in the first two
const WS = "ws1", U = "u1", start = Date.now() - 3 * 3600e3;
let count = 0;
const says = (channel_id, more) => {
  const i = count++;
  return { id: `m${i}`, channel_id, sender_kind: "agent", sender_agent_id: channel_id === "ch1" ? "a1" : "a2", type: "text", body: `${i} ${"long text ".repeat(5 + (i * 7) % 40)}`, hop: 0,
    attachments: [], mentioned_agent_ids: [], created_at: new Date(start + i * 1000).toISOString(), ...more };
};
const bot = (id, handle) => ({ id, handle, display_name: handle, workspace_id: WS });
const T = {
  channels: ["ch1", "ch2", "ch3"].map((id) => ({ id, name: `name-${id}`, workspace_id: WS, hop_limit: 10 })),
  agents: [bot("a1", "echo"), bot("a2", "nova")], connectors: [],
  channel_members: [{ id: "cm1", kind: "agent", agent_id: "a1", channel_id: "ch1" }, { id: "cm2", kind: "agent", agent_id: "a2", channel_id: "ch2" }],
  messages: ["ch1", "ch2", "ch3"].flatMap((ch) => Array.from({ length: 30 }, () => says(ch))),
  message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], message_reactions: [], tasks: [], goals: [],
};
const inserts = [];
let refuse = false;
let reads = 0;
function from(t) {
  if (t === "messages") reads++;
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
    maybeSingle: () => q,
    insert: async (row) => {
      if (refuse) return { data: null, error: { code: "42501", message: "no" } };
      inserts.push([t, row]);
      return { data: null, error: null };
    },
    then: (ok, no) => {
      const rows = structuredClone(T[t] ?? []).filter((r) => has.every((f) => f(r)));
      return Promise.resolve({ data: (down ? rows.reverse() : rows).slice(0, most), error: null }).then(ok, no);
    },
  };
  return q;
}
let authCb;
globalThis.__mock = { createClient: () => ({
  from,
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
  removeChannel: () => {},
  realtime: { setAuth: async () => {} },
  storage: { from: () => ({ uploadToSignedUrl: async () => ({ error: null }) }) },
}) };
globalThis.fetch = async (url, how) => ({ ok: true, json: async () => String(url).endsWith("/owner/attachments")
  ? { path: "p", token: "t", attachment: { path: `p/${JSON.parse(how.body).name}`, name: JSON.parse(how.body).name, mime: "text/plain", size: 1 } }
  : { workspace: { id: WS, name: "W", owner_id: U } } });
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "((f) => { globalThis.__tick = f; })(")
  + "\nglobalThis.__held = () => [emojiIn, msgMenuIn, removedIn];\nglobalThis.__page = { S, panes, addPane, openChannel, renderMessages, redraw, startWait, goTo, DRAFTS };";
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js"]) fs.cpSync(dir + f, path.join(tmp, f));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "en");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));
const { S, panes, addPane, openChannel, renderMessages, redraw, startWait, goTo, DRAFTS } = globalThis.__page;

const results = [];
const check = (n, ok, info = "") => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : `  ${info}`)); };
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait();
check("the page opens with one list", S.channelId === "ch1" && S.messages.length === 30 && panes.size === 1, `${S.channelId} ${S.messages.length} ${panes.size}`);

// --- the second one, at ch2
const template = d.getElementById("talk").cloneNode(true);
for (const n of [template, ...template.querySelectorAll("[id]")]) { n.dataset.part = n.id; n.removeAttribute("id"); }
template.querySelector('[data-part="messages"]').replaceChildren();
const root = d.createElement("aside");
root.append(...template.childNodes);
d.getElementById("talk").after(root);
const outside = () => [w, d, d.body, d.getElementById("body"), d.getElementById("messages")].map((n) => listens(n).length).join();
const before = outside();
const P = addPane(root);
layout(P.$("messages"));
const rowsOf = (channel) => T.messages.filter((m) => m.channel_id === channel);
// The same message stands in both, as the one a thread is about does.
const both = rowsOf("ch1").at(-1);
Object.assign(P, { channelId: "ch2", shown: "ch2", members: T.channel_members.filter((m) => m.channel_id === "ch2"), messages: [both, ...rowsOf("ch2")], reactions: [], first: true,
  follow: { channel: "ch2", latest: true, at: Date.now(), live: true } });
redraw();
const main = { of: S, $: S.$ }, second = { of: P, $: P.$ };
const text = (x) => x.$("messages").textContent;
const row = (x, id) => [...x.$("messages").children].find((li) => li.dataset.id === id);
const fire = (n, type, more = {}) => { const e = new w.Event(type, { bubbles: true, cancelable: true }); Object.assign(e, more); n.dispatchEvent(e); return e; };
const type = (x, words) => { const b = x.$("body"); b.focus(); b.value = words; b.setSelectionRange(words.length, words.length); fire(b, "input"); };
const scrollTo = (x, y) => { x.$("messages").scrollTop = y; fire(x.$("messages"), "scroll"); };
const fromBottom = (x) => { const ol = x.$("messages"); return ol.scrollHeight - ol.scrollTop - VIEW; };
const own = (ch) => rowsOf(ch)[10].body;
check("each shows its own messages", text(main).includes(own("ch1")) && !text(main).includes(own("ch2")) && text(second).includes(own("ch2")) && !text(second).includes(own("ch1")));
check("and both are at the newest one", fromBottom(main) === 0 && fromBottom(second) === 0, `${fromBottom(main)} ${fromBottom(second)}`);

// --- typing
type(main, "for the first");
type(second, "for the second");
check("each box has its own text", S.inBox.text === "for the first" && P.inBox.text === "for the second" && main.$("body").value === "for the first", JSON.stringify([S.inBox, P.inBox]));
type(main, "");
check("only the empty one can't be sent", main.$("send-btn").getAttribute("aria-disabled") === "true" && second.$("send-btn").getAttribute("aria-disabled") === "false");
type(second, "@");
check("@ offers the bots of its own channel, beside its own box", main.$("mention-list").hidden && !second.$("mention-list").hidden && second.$("mention-list").textContent.includes("nova") && !second.$("mention-list").textContent.includes("echo"), second.$("mention-list").textContent);
type(main, "@");
const ids = [...d.querySelectorAll('[id*="mention-row-"]')].map((n) => n.id);
check("and leaving it closes that list only", second.$("mention-list").hidden && !main.$("mention-list").hidden && main.$("mention-list").textContent.includes("echo"));
check("no two rows have the same id", new Set(ids).size === ids.length, ids.join());
fire(main.$("body"), "keydown", { key: "Enter" });
check("Enter takes the bot into the box it is in", main.$("body").value.startsWith("@echo") && second.$("body").value === "@", `${main.$("body").value} | ${second.$("body").value}`);

// --- files: picked, pasted, dropped, taken out and put back
const file = (name) => new w.File(["x"], name, { type: "text/plain" });
const names = (x) => x.of.files.map((f) => f.name).join();
const pick = (x, name) => { Object.defineProperty(x.$("attach-input"), "files", { configurable: true, value: [file(name)] }); fire(x.$("attach-input"), "change"); };
pick(main, "one.txt"); pick(second, "two.txt");
check("a picked file goes to its own box", names(main) === "one.txt" && names(second) === "two.txt" && main.$("attach-list").children.length === 1 && second.$("attach-list").textContent.includes("two.txt"), `${names(main)} | ${names(second)}`);
const carries = (name) => ({ types: ["Files"], items: [], files: [file(name)], getData: () => "" });
fire(second.$("body"), "paste", { clipboardData: carries("pasted.txt") });
fire(second.$("messages"), "dragover", { dataTransfer: carries("dropped.txt") });
check("the note of a drag names the channel under it", d.getElementById("drop-text").textContent.includes("name-ch2"), d.getElementById("drop-text").textContent);
fire(main.$("messages"), "dragover", { dataTransfer: carries("dropped.txt") });
check("and changes with it", d.getElementById("drop-text").textContent.includes("name-ch1"), d.getElementById("drop-text").textContent);
fire(second.$("messages"), "drop", { dataTransfer: carries("dropped.txt") });
check("so do a pasted and a dropped one", names(main) === "one.txt" && names(second) === "two.txt,pasted.txt,dropped.txt", `${names(main)} | ${names(second)}`);
second.$("attach-list").querySelectorAll(".x")[1].click();
main.$("attach-list").querySelector(".x").click();
check("what is taken out goes from its own box", names(main) === "" && names(second) === "two.txt,dropped.txt", `${names(main)} | ${names(second)}`);
d.getElementById("undo-btn").click();
check("and comes back to where it was", names(main) === "one.txt" && names(second) === "two.txt,pasted.txt,dropped.txt", `${names(main)} | ${names(second)}`);

// --- reading further up, and what comes in
scrollTo(main, 300);
check("only the list that was scrolled offers the way down", !main.$("to-latest").hidden && second.$("to-latest").hidden && !S.atEnd && P.atEnd);
P.messages.push(says("ch2")); renderMessages(P);
check("a new message takes its own list down", fromBottom(second) === 0 && main.$("messages").scrollTop === 300, `${fromBottom(second)} ${main.$("messages").scrollTop}`);
scrollTo(second, 200);
S.messages.push(says("ch1")); renderMessages();
check("and leaves who reads further up in place", second.$("messages").scrollTop === 200 && main.$("messages").scrollTop === 300, `${second.$("messages").scrollTop} ${main.$("messages").scrollTop}`);
main.$("to-latest").click(); await wait(20);
check("the way down is that of its own list", fromBottom(main) === 0 && second.$("messages").scrollTop === 200 && !second.$("to-latest").hidden, `${fromBottom(main)} ${second.$("messages").scrollTop}`);
await goTo({ ...P.messages[5] }, false, P);
check("a message that is gone to is marked in its own list", row(second, P.messages[5].id).matches(".found") && P.held && !S.held && !main.$("messages").querySelector(".found") && S.channelId === "ch1");
S.held = true;
fire(row(second, P.messages[8].id), "pointerdown", { button: 0 });
check("what is done in one ends the hold of that one only", !P.held && S.held);
S.held = false;
for (const o of observers) if (o.on.has(second.$("messages"))) { P.atEnd = P.stick = true; o.fn(); }
check("a list that changes its size keeps its own place", fromBottom(second) === 0 && fromBottom(main) === 0);

// --- the emoji and the menu of a message that is in both
const opens = (x, cls) => row(x, both.id).querySelector(cls).getAttribute("aria-expanded");
row(second, both.id).querySelector(".react-btn").click();
renderMessages(); renderMessages(P);
check("the emoji are open for the row that was pressed", opens(second, ".react-btn") === "true" && opens(main, ".react-btn") === "false");
row(main, both.id).querySelector(".react-btn").click();
check("and for the other one after that", opens(second, ".react-btn") === "false" && opens(main, ".react-btn") === "true" && !d.getElementById("emoji-pick").hidden);
fire(d.getElementById("emoji-pick"), "keydown", { key: "Escape" });
check("the keyboard goes back to that one", d.activeElement === row(main, both.id).querySelector(".react-btn"));
if (row(second, both.id).querySelector(".more-btn")) {
  row(second, both.id).querySelector(".more-btn").click();
  check("so with the menu", opens(second, ".more-btn") === "true" && opens(main, ".more-btn") === "false");
  fire(d.getElementById("msg-menu"), "keydown", { key: "Escape" });
  check("and back from it", d.activeElement === row(second, both.id).querySelector(".more-btn"));
} else check("the messages have a menu", false);

// A bot has it: the row gets a part with an id, in each list.
for (const [x, agent_id] of [[S, "a1"], [P, "a2"]]) x.log = [{ id: 1, message_id: both.id, channel_id: "ch1", state: "processing", component: "hub", attempt: 1, detail: { agent_id }, at: new Date().toISOString() }];
renderMessages(); renderMessages(P);
const part = (x) => row(x, both.id).querySelector(".eyes-open")?.getAttribute("aria-controls"), all = [...d.querySelectorAll("[id]")].map((n) => n.id);
check("a part of a row that is in both has an id of its own in each", part(main) && part(second) && part(main) !== part(second) && new Set(all).size === all.length, `${part(main)} ${part(second)}`);
scrollTo(second, 200); scrollTo(main, 200);
second.$("to-latest").click(); await wait(20);
check("the way down in the second leaves the first in place", fromBottom(second) === 0 && main.$("messages").scrollTop === 200, `${fromBottom(second)} ${main.$("messages").scrollTop}`);

reads = 0; await goTo(both, false, P);
check("a message that is in both is gone to in the list that asked", P.found === both.id && !S.found && !reads && S.channelId === "ch1" && main.$("messages").scrollTop === 200, `${P.found} ${S.found} ${reads} ${main.$("messages").scrollTop}`);
row(second, both.id).querySelector(".more-btn").click();
scrollTo(main, 220);
check("scrolling the other list leaves the menu open", opens(second, ".more-btn") === "true");
scrollTo(second, 220);
check("scrolling its own closes it", opens(second, ".more-btn") === "false");

// A long message and a picture that are in both.
const words = both.body, copies = [S, P].map((x) => x.messages.find((m) => m.id === both.id)), sayNow = (more) => { for (const m of copies) Object.assign(m, more); renderMessages(); renderMessages(P); }, link = (n) => ({ url: `https://x.supabase.co/storage/v1/object/sign/${n}`, exp: Date.now() + 3600e3 });
S.urls.set("both.png", link("old")); P.unfolded.clear();
sayNow({ body: Array.from({ length: 60 }, (_, i) => `Line ${i} of a long answer.`).join("\n\n"), attachments: [{ path: "both.png", name: "both.png", mime: "image/png", size: 9 }] });
const more = (x) => row(x, both.id).querySelector(".fold-btn")?.getAttribute("aria-expanded"), picture = (x) => row(x, both.id).querySelector("img");
row(second, both.id).querySelector(".fold-btn").click();
check("a long message is opened in one only", more(second) === "true" && more(main) === "false", `${more(second)} ${more(main)}`);
const olds = [picture(second), picture(main)];
olds[0]?.dispatchEvent(new w.Event("error")); olds[1]?.dispatchEvent(new w.Event("error")); await wait(20);
S.urls.set("both.png", link("new")); renderMessages(); renderMessages(P);
check("a link that ran out in both is asked for once, and both have the new one", olds.every(Boolean) && [main, second].every((x) => picture(x)?.src.endsWith("/new")), `${picture(main)?.src} ${picture(second)?.src}`);
sayNow({ body: words, attachments: [] });

// --- answering and sending
row(second, P.messages[3].id).querySelector(".reply-btn").click();
check("an answer is written in the box of its own list", P.replyTo?.m.id === P.messages[3].id && !S.replyTo && !second.$("reply-to").hidden && main.$("reply-to").hidden);
type(main, "one sent"); type(second, "two sent");
fire(second.$("composer"), "submit"); await wait(60);
check("what is sent goes to its own channel, with its files and what it answers", inserts.length === 1 && inserts[0][1].channel_id === "ch2" && inserts[0][1].body.includes("two sent") && inserts[0][1].attachments.length === 3 && inserts[0][1].reply_to_id === P.messages[3].id, JSON.stringify(inserts));
check("and empties that box only", second.$("body").value === "" && !P.files.length && !P.replyTo && main.$("body").value === "one sent" && names(main) === "one.txt", `${second.$("body").value} | ${main.$("body").value} | ${names(main)}`);
check("it stands in that list only", text(second).includes("two sent") && !text(main).includes("two sent"));
refuse = true;
type(second, "refused"); fire(second.$("composer"), "submit"); await wait(60);
const failed = second.$("messages").querySelector(".out.failed");
check("one that failed says so in its own list", failed?.textContent.includes("refused") && !main.$("messages").querySelector(".out"));
refuse = false;
failed?.querySelector("button").click(); await wait(60);
check("and is sent again from there", inserts.length === 2 && inserts[1][1].channel_id === "ch2" && inserts[1][1].body === "refused" && !second.$("messages").querySelector(".failed"), JSON.stringify(inserts[1]));
fire(main.$("composer"), "submit"); await wait(60);
check("the first one sends its own", inserts.length === 3 && inserts[2][1].channel_id === "ch1" && inserts[2][1].body === "one sent" && !text(second).includes("one sent"), JSON.stringify(inserts[2]));

// --- the page is left: what is typed in both is kept, but nothing of a 🔒 channel
type(main, "left in one"); type(second, "left in two");
const kept = () => { sessionStorage.removeItem(DRAFTS); fire(w, "pagehide"); const got = sessionStorage.getItem(DRAFTS) ?? ""; return [got.includes("left in one"), got.includes("left in two")].join(); };
check("both texts are kept for the next page", kept() === "true,true", kept());
const second_ = S.channels.find((c) => c.id === "ch2"), first_ = S.channels.find((c) => c.id === "ch1");
second_.e2e = true;
check("not that of a 🔒 channel in the second", kept() === "true,false", kept());
second_.e2e = false; first_.e2e = true;
check("nor in the first", kept() === "false,true", kept());
first_.e2e = false; sessionStorage.removeItem(DRAFTS);

// --- another channel is opened
pick(second, "kept.txt");
row(second, both.id).querySelector(".more-btn").click();
startWait(60000, P); // as while its messages are on their way
const waits = P.waitTimer, parts = [root, ...root.querySelectorAll("[data-part]")], had = parts.reduce((n, x) => n + listens(x).length, 0);
check("the second list listens, watches and waits", had > 15 && timers.has(waits) && [...observers].some((o) => o.on.has(second.$("messages"))), `${had}`);
await openChannel("ch3"); await wait();
check("the second list is gone from the page", panes.size === 1 && panes.has(S) && !root.isConnected && S.channelId === "ch3" && text(main).includes(own("ch3")));
check("no part of it listens any more", parts.every((n) => !listens(n).length), parts.filter((n) => listens(n).length).map((n) => n.dataset.part).join());
check("nor does the page for it", outside() === before, `${before} -> ${outside()}`);
check("nothing watches it", ![...observers].some((o) => [...o.on].some((n) => root.contains(n))));
check("no timer waits for it", !timers.has(waits));
check("and nothing that was open for it keeps hold of it", globalThis.__held().every((x) => x === S));
check("the box is empty for the next channel", main.$("body").value === "" && !S.files.length && !S.replyTo && main.$("attach-list").hidden && main.$("mention-list").hidden && main.$("to-latest").hidden && !S.unread.on);
const draft = (ch) => { const x = S.drafts.get(ch); return x && `${x.body}|${x.files.map((f) => f.name).join()}`; };
check("each text is a draft of its own channel", draft("ch1") === "left in one|", `${draft("ch1")}`);
check("also that of the second", draft("ch2") === "left in two|kept.txt", `${draft("ch2")}`);
const now = main.$("messages").innerHTML;
type(second, "too late"); scrollTo(second, 0); fire(second.$("composer"), "submit"); fire(w, "resize"); await wait(300);
check("what still happens to the old one does nothing", inserts.length === 3 && main.$("messages").innerHTML === now && main.$("body").value === "", `${inserts.length}`);
await openChannel("ch2"); await wait();
check("and its channel brings its draft back", main.$("body").value === "left in two" && names(main) === "kept.txt", `${main.$("body").value} | ${names(main)}`);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
