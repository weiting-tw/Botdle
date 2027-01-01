// Threads in the channels that are not locked: opening one, what the channel shows of it, what is written, sent and read
// in it, and that nothing of it stands among the messages of the channel. web/app.js with a mocked Supabase client, and as
// in scroll.test.mjs a simple layout. What only a browser does (sizes, colours, a real history) is in browser.mjs.
//   cd web/tests && npm install jsdom@25 && node threads.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = process.env.WEB ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/"; // WEB: another copy of web/, to see the checks fail there
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end && !f(); ) await wait(20); return f(); };
const results = [];
const check = (n, ok, info = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${typeof info === "string" ? info : JSON.stringify(info)}`}`); };
process.on("uncaughtException", (e) => { check("nothing goes wrong", false, String(e.stack)); process.exit(1); });
process.on("unhandledRejection", (e) => { check("nothing goes wrong", false, String(e?.stack ?? e)); process.exit(1); });
const consoleError = console.error;

const WS = "ws1", U = "u1", start = Date.now() - 5 * 3600e3;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ONE = id(1), TWO = id(2), LOCKED = id(3);
const VIEW = 600, TOP = 100;

// One page of its own, with a database of its own. before: what is different in it, given the tables and what is asked.
async function page({ before = () => {}, hash = "", wide = true, touch = false, session = {}, local = {} } = {}) {
  let count = 100;
  const say = (channel_id, minute, body, more = {}) => ({ id: id(count++), workspace_id: WS, channel_id, thread_root_id: null, reply_to_id: null, sender_kind: "agent", sender_user_id: null, sender_agent_id: "a1", type: "text", body,
    mentioned_agent_ids: [], mentioned_people: [], attachments: [], meta: {}, hop: 0, created_at: new Date(start + minute * 60000).toISOString(), ...more });
  const mine = { sender_kind: "human", sender_user_id: U, sender_agent_id: null };
  const root = say(ONE, 10, "the first question", mine), other = say(ONE, 11, "the second question", mine);
  const T = {
    channels: [[ONE, "general"], [TWO, "trips"], [LOCKED, "sealed", { e2e: true }]].map(([id, name, x]) => ({ id, name, workspace_id: WS, hop_limit: 10, archived_at: null, paused_at: null, e2e: false, ...x })),
    agents: [["a1", "echo"], ["a2", "nova"]].map(([id, handle]) => ({ id, handle, display_name: handle, workspace_id: WS, created_by: U })), connectors: [],
    channel_members: [ONE, TWO].flatMap((ch) => ["a1", "a2"].map((agent_id) => ({ id: `${ch}-${agent_id}`, kind: "agent", agent_id, channel_id: ch, permission: "post" }))),
    workspace_members: [{ user_id: U, workspace_id: WS, role: "owner", display_name: "Ann" }, { user_id: "u2", workspace_id: WS, role: "member", display_name: "Ben" }],
    messages: [root, other, say(ONE, 12, "in the channel"), say(TWO, 10, "a trip", mine), say(LOCKED, 10, "a secret", mine),
      say(ONE, 20, "answer one", { thread_root_id: root.id }), say(ONE, 21, "answer two", { thread_root_id: root.id, sender_agent_id: "a2" })],
    message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], message_reactions: [],
  };
  const D = { T, root, other, say, mine, asked: [], rpcs: [], inserts: [], hub: [], subs: [], states: [], refuse: null, reads: new Map(), rpc: {}, fail: () => null };
  // As the function of that name in 20261230100000_threads.sql.
  D.rpc.channel_threads = ({ p_channel_id: ch, p_root_ids: roots }) => ({ data: roots.flatMap((root_id) => {
    const all = T.messages.filter((m) => m.channel_id === ch && m.thread_root_id === root_id && m.sender_kind !== "system").sort((a, b) => (a.created_at < b.created_at ? 1 : -1)), seen_at = D.reads.get(root_id) ?? null;
    if (!all.length) return [];
    const people = [...new Map(all.map((m) => [m.sender_agent_id ?? m.sender_user_id, { user_id: m.sender_user_id, agent_id: m.sender_agent_id }])).values()].slice(0, 5);
    return [{ root_id, replies: all.length, last_at: all[0].created_at, people, seen_at, unread: all.filter((m) => m.sender_user_id !== U && !(m.created_at <= seen_at)).length }];
  }), error: null });
  D.rpc.thread_seen = ({ p_message_id }) => {
    const m = T.messages.find((x) => x.id === p_message_id && x.thread_root_id);
    if (!m) return { data: null, error: { code: "42501", message: "not in a thread" } };
    if (!(D.reads.get(m.thread_root_id) >= m.created_at)) D.reads.set(m.thread_root_id, m.created_at);
    return { data: null, error: null };
  };
  before(D);

  const w = new JSDOM(html, { url: `http://localhost:3000/${hash && `#${typeof hash === "function" ? hash(D) : hash}`}`, pretendToBeVisual: true }).window;
  for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event", "getComputedStyle", "getSelection", "AbortController", "AbortSignal"]) globalThis[k] = w[k];
  globalThis.window = w; globalThis.innerWidth = w.innerWidth = wide ? 1280 : 390;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "MacIntel", languages: ["en"], language: "en" } });
  globalThis.matchMedia = w.matchMedia = (q) => ({ matches: q.includes("reduced-motion") ? true : q.includes("min-width") ? wide : q.includes("max-width") ? !wide : q === "(hover: none)" ? touch : false, addEventListener() {}, addListener() {} });
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLDialogElement.prototype.show = w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { if (!this.open) return; this.open = false; this.dispatchEvent(new w.Event("close")); };
  const isList = (n) => n?.id === "messages" || n?.dataset?.part === "messages", tops = new WeakMap(), usual = Object.fromEntries(["clientHeight", "scrollHeight"].map((k) => [k, () => 0]));
  const tall = (li) => 40 + 22 * Math.ceil(li.textContent.length / 30), total = (ol) => [...ol.children].reduce((sum, li) => sum + tall(li), 0);
  Object.defineProperties(w.HTMLElement.prototype, {
    clientHeight: { configurable: true, get() { return isList(this) ? VIEW : usual.clientHeight(); } }, scrollHeight: { configurable: true, get() { return isList(this) ? Math.max(VIEW, total(this)) : usual.scrollHeight(); } },
    scrollTop: { configurable: true, get() { return isList(this) ? Math.max(0, Math.min(tops.get(this) ?? 0, this.scrollHeight - VIEW)) : 0; }, set(y) { tops.set(this, y); } },
  });
  const rect = (y, height) => ({ x: 0, y, top: y, bottom: y + height, height, left: 0, right: 0, width: 0 });
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    if (isList(this)) return rect(TOP, VIEW);
    if (!isList(this.parentNode)) return rect(0, 0);
    let y = TOP - this.parentNode.scrollTop;
    for (const li of this.parentNode.children) { if (li === this) break; y += tall(li); }
    return rect(y, tall(this));
  };

  function from(t) {
    const tests = [], asked = { table: t, by: {} }, order = []; let most = Infinity;
    const has = (k, how, f) => { asked.by[k] = how; tests.push(f); return q; }, of = (r, k) => r[k] ?? null, known = (k, f) => (r) => !(k in r) || f(r[k]);
    const q = {
      select: (what) => { asked.select = what; return q; }, maybeSingle: () => q, limit: (n) => { most = n; return q; },
      eq: (k, v) => has(k, `eq ${v}`, k === "thread_root_id" ? (r) => of(r, k) === v : known(k, (x) => x === v)), neq: (k, v) => has(k, `neq ${v}`, known(k, (x) => x !== v)),
      is: (k, v) => has(k, "is null", (r) => of(r, k) === v), not: (k) => has(k, "not null", (r) => of(r, k) !== null),
      in: (k, vs) => has(k, `in ${vs}`, known(k, (x) => vs.includes(x))),
      gte: (k, v) => has(`${k} >=`, v, known(k, (x) => x >= v)), gt: (k, v) => has(`${k} >`, v, known(k, (x) => x > v)), lte: (k, v) => has(`${k} <=`, v, known(k, (x) => x <= v)),
      order: (k, { ascending = true } = {}) => { order.push([k, ascending ? 1 : -1]); return q; },
      insert: async (row) => {
        D.inserts.push(structuredClone(row));
        const error = await D.refuse?.(row);
        if (error) return { data: null, error };
        if (t === "messages") T.messages.push(say(row.channel_id, (Date.now() - start) / 60000, row.body, { ...mine, ...row }));
        return { data: null, error: null };
      },
      then: (ok, no) => {
        D.asked.push(asked);
        const error = D.fail(asked);
        const rows = structuredClone(T[t] ?? []).filter((r) => tests.every((f) => f(r)));
        rows.sort((a, b) => { for (const [k, way] of order) if (a[k] !== b[k]) return (a[k] < b[k] ? -1 : 1) * way; return 0; });
        return Promise.resolve(error ? { data: null, error } : { data: rows.slice(0, most), error: null }).then(ok, no);
      },
    };
    return q;
  }
  let authCb;
  globalThis.__mock = { createClient: () => ({
    from, rpc: async (fn, args) => { D.rpcs.push([fn, args]); return D.rpc[fn]?.(args) ?? { data: [], error: null }; },
    auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => ({ error: null }), getUser: async () => ({ data: {}, error: null }) }, realtime: { setAuth: async () => {}, connect() {} },
    channel: () => { let live = false; const c = { on: (_e, f, cb) => { if (f.table) D.subs.push([f.table, cb]); live ||= f.table === "messages"; return c; }, subscribe: (cb) => { if (live) D.states.push(cb); setTimeout(() => cb?.("SUBSCRIBED")); return c; } }; return c; }, removeChannel: () => {},
    storage: { from: () => ({ uploadToSignedUrl: async () => ({ error: null }) }) },
  }) };
  globalThis.fetch = async (url, how) => { D.hub.push([String(url), how?.body && JSON.parse(how.body)]); if (String(url).includes("/object/sign/")) return new Response("abc"); return { ok: true, status: 200, json: async () => ({ workspace: { id: WS, name: "W", owner_id: U }, urls: { "x/a.txt": "https://x.supabase.co/storage/v1/object/sign/x/a.txt", "x/a.png": "https://x.supabase.co/storage/v1/object/sign/x/a.png" } }) }; };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-threads-"));
  fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
  for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
  fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
    .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
    .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "/api";')
    .replace("setInterval(tick, 5000)", "0")
    // Its own page to the end: a read that ends late would otherwise be drawn into the page of the next test.
    .replace(/^/, "const { document, window, location, history } = globalThis;\n")
    + "\nexport { S, panes, openChannel, openThread, goTo, goToNews, redraw, tick, readNow, openAgain, DRAFTS, threadNews, goToChannel };");
  for (const [k, v] of Object.entries({ "botdle.lang": "en", [`botdle.guide.${U}`]: "off", ...local })) w.localStorage.setItem(k, v);
  for (const [k, v] of Object.entries(session)) w.sessionStorage.setItem(k, typeof v === "function" ? v(D) : v);
  const app = await import(path.join(tmp, "app.mjs")), { S, panes } = app;
  fs.rmSync(tmp, { recursive: true, force: true });
  authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
  const $ = (x) => w.document.getElementById(x), pane = () => [...panes].find((p) => p.thread), box = (part) => pane()?.$(part);
  const fire = (n, type, more = {}) => { const e = new w.Event(type, { bubbles: true, cancelable: true }); Object.assign(e, more); n.dispatchEvent(e); return e; };
  await until(() => S.shown && !S.filling); await wait(250); // the live connection is there, and what it reads
  return { ...app, D, w, $, pane, box, fire,
    li: (m, list = $("messages")) => list.querySelector(`[data-id="${m.id ?? m}"]`), row: (m) => $("messages").querySelector(`[data-id="${m.id}"] .thread-row`),
    channel: () => $("messages").textContent, thread: () => box("messages")?.textContent ?? "",
    type: (n, text) => { n.focus(); n.value = text; n.setSelectionRange(text.length, text.length); fire(n, "input"); },
    // A row comes in the table and the live connection tells of it.
    arrive: async (m) => { T.messages.push(m); for (const [t, cb] of [...D.subs]) if (t === "messages") cb({ eventType: "INSERT", new: structuredClone(m) }); await wait(400); },
    open: async (m) => { await app.openThread(m.id); await wait(30); return pane(); } };
}
const leaks = (P) => P.D.T.messages.filter((m) => m.thread_root_id && P.channel().includes(m.body)).map((m) => m.body);

// ---------------------------------------------------------------------------
// what the channel shows
// ---------------------------------------------------------------------------
{
  const P = await page(), { D, S, $ } = P;
  check("read for the first time: no answer stands in the channel", P.channel().includes("in the channel") && !leaks(P).length, leaks(P));
  const row = P.row(D.root);
  check("the message says how many answers there are, and how many are new", row?.textContent.includes("2 replies") && row.textContent.includes("2 new") && !P.row(D.other), row?.textContent);
  check("in words for a screen reader too, and that it opens something", /^Thread: 2 replies, 2 new, Last /.test(row?.getAttribute("aria-label")) && row.getAttribute("aria-expanded") === "false", row?.outerHTML);
  check("the row stands right under what was said, above the buttons", row?.previousElementSibling?.matches(".bubble, .text, .body, .files") || row?.compareDocumentPosition(P.li(D.root).querySelector(".more-btn")) & 4, P.li(D.root).innerHTML);
  P.li(D.other).querySelector(".more-btn").click();
  const first = $("msg-menu").querySelector("button");
  check("the menu of a message begins with a thread", first?.textContent === "Open a thread", $("msg-menu").textContent);
  first.click(); await wait();
  check("which opens an empty one for it, with the keyboard in its box", P.pane()?.thread === D.other.id && P.thread().includes("the second question") && P.w.document.activeElement === P.box("body") && !$("thread").hidden, P.thread());
  check("the messages in it offer no thread of their own", ![...P.box("messages").querySelectorAll(".more-btn")].some((b) => { b.click(); return $("msg-menu").textContent.includes("Open a thread"); }));

  // Live.
  await P.arrive(D.say(ONE, 30, "answer three", { thread_root_id: D.root.id }));
  check("an answer that comes live counts there and stands nowhere in the channel", P.row(D.root).textContent.includes("3 replies") && !leaks(P).length, [P.row(D.root).textContent, leaks(P)]);
  await P.arrive(D.say(ONE, 31, "into the open one", { thread_root_id: D.other.id }));
  check("one for the open thread stands in it, and not in the channel", P.thread().includes("into the open one") && !leaks(P).length && P.row(D.other)?.textContent.includes("1 reply"), P.thread());
  await P.arrive(D.say(ONE, 32, "said to all"));
  check("a message of the channel does not stand in the thread", P.channel().includes("said to all") && !P.thread().includes("said to all"));
  for (const [t, cb] of [...D.subs]) if (t === "messages") cb({ eventType: "UPDATE", new: structuredClone(D.T.messages.find((m) => m.body === "answer one")) });
  await wait(400);
  check("nor does an answer come in when it is changed", !leaks(P).length, leaks(P));

  // The connection is lost, and comes back.
  D.states.at(-1)("CHANNEL_ERROR");
  D.T.messages.push(D.say(ONE, 40, "while away, in a thread", { thread_root_id: D.root.id }), D.say(ONE, 41, "while away, in the channel"), D.say(ONE, 42, "while away, in the open one", { thread_root_id: D.other.id }));
  D.states.at(-1)("SUBSCRIBED"); await wait(500);
  check("what came while the connection was gone: each in its place", P.channel().includes("while away, in the channel") && !leaks(P).length && P.thread().includes("while away, in the open one") && P.row(D.root).textContent.includes("4 replies"), [leaks(P), P.row(D.root).textContent, P.thread()]);

  // Kept in memory, and shown at once when it is opened again.
  await P.openChannel(TWO); await wait(100);
  check("another channel is opened: the thread is closed", !P.pane() && $("thread").hidden && $("thread").querySelectorAll('[data-part="messages"]').length === 0);
  const opening = P.openChannel(ONE), atOnce = P.channel();
  check("the channel as it was kept has none either", atOnce.includes("in the channel") && !leaks(P).length && P.row(D.root)?.textContent.includes("4 replies"), atOnce);
  await opening; await wait(100);

  // Further up.
  const many = Array.from({ length: 260 }, (_, i) => D.say(ONE, 60 + i / 10, i % 2 ? `long ago ${i}.` : `aside ${i}.`, i % 2 ? {} : { thread_root_id: D.root.id }));
  D.T.messages.push(...many);
  await P.goTo(many[121]); await wait();
  check("older messages: fifty before and fifty after, and none of a thread", S.at && S.messages.length === 100 && S.messages.every((m) => !m.thread_root_id) && !leaks(P).length, [S.at, S.messages.length, leaks(P).slice(0, 3)]);
  check("every reading of the channel leaves them out", D.asked.filter((a) => a.table === "messages" && a.by.channel_id && !a.by.id && !a.by.thread_root_id).length === 0, D.asked.filter((a) => a.table === "messages" && a.by.channel_id && !a.by.id && !a.by.thread_root_id));
}

// ---------------------------------------------------------------------------
// a press on a message
// ---------------------------------------------------------------------------
{
  const words = `see [the page](https://example.com/a) @echo @all @Ben\n\n\`\`\`\nnpm start\n\`\`\``;
  const make = async (wide, before = () => {}) => {
    const P = await page({ wide, touch: !wide, before: (D) => { D.rich = D.say(ONE, 13, words, { ...D.mine, mentioned_agent_ids: ["a1"], mentioned_people: [{ id: "u2", at: words.indexOf("@Ben"), len: 4 }], attachments: [{ path: "x/a.txt", name: "a.txt", mime: "text/plain", size: 3 }, { path: "x/a.png", name: "a.png", mime: "image/png", size: 3 }] }); D.T.messages.push(D.rich); before(D); } });
    const { w, fire } = P, text = (m) => P.li(m).querySelector(".text");
    const at = { pointerType: wide ? "mouse" : "touch", button: 0, isPrimary: true, clientX: 100, clientY: 100 };
    const down = (n, more) => { if (!n.isConnected) throw new Error("drawn anew since"); fire(n, "pointerdown", { ...at, ...more }); }, up = (n, more) => fire(n, "click", { ...at, detail: 1, ...more });
    const press = (n, more) => { down(n, more); return up(n, more); };
    const pick = (n) => { const s = w.getSelection(), r = w.document.createRange(); r.selectNodeContents(n); s.removeAllRanges(); s.addRange(r); };
    const later = () => wait(450), none = () => w.getSelection().removeAllRanges();
    // Afterwards a plain press on the same message opens it: what was pressed before was no message that can't be.
    const not = async (what, act, back = () => {}) => {
      await act(); await later(); const open = P.pane()?.thread; await back(); none(); w.document.activeElement?.blur();
      if (open) { P.$("thread-close").click(); w.document.activeElement?.blur(); }
      check(`${what}: no thread opens${wide ? "" : " (phone)"}`, !open, open);
    };
    return Object.assign(P, { at, text, down, up, press, pick, none, later, not });
  };
  for (const wide of [true, false]) {
    const P = await make(wide), { D, $, w, fire, at, text, down, up, press, pick, none, later, not } = P, on = wide ? "" : " (phone)", doc = w.document;
    check(`a message is no button itself${on}`, P.li(D.other).matches(".opens") && !P.li(D.other).matches("[role], [tabindex]") && !text(D.other).matches("[role], [tabindex], [title], [aria-label]"), P.li(D.other).outerHTML);

    await until(() => P.li(D.rich).querySelector(".attachments img"));
    const rich = (what) => text(D.rich).querySelector(what), link = () => rich("a"), bot = () => rich(".at-bot"), person = () => rich(".at-person"), code = () => rich("pre");
    check(`a message with all there is in one${on}`, link() && bot() && person() && code() && P.li(D.rich).querySelectorAll(".attachments > *").length === 2 && P.li(D.rich).querySelector(".attachments img"), P.li(D.rich).outerHTML);
    doc.addEventListener("click", (e) => { if (e.target.closest("a")) e.preventDefault(); }); // the test DOM can't go there
    await not("a link", () => press(link()));
    await not("the name of a bot", () => press(bot()), () => { for (const d of doc.querySelectorAll("dialog[open]")) d.close(); });
    await not("@all", () => { const all = [...text(D.rich).querySelectorAll(".at-bot")].find((n) => n.textContent === "@all"); press(all); });
    await not("the name of a person", () => press(person()));
    const shut = () => { for (const d of doc.querySelectorAll("dialog[open]")) d.close(); };
    for (const what of ["a file", "a picture"]) await not(what, () => { const all = P.li(D.rich).querySelector(".attachments"); press(what === "a file" ? all.firstChild.querySelector("button, a") : all.querySelector("img")); }, shut);
    await not("a button in the text", () => { const btn = doc.createElement("button"); code().append(btn); press(btn); btn.remove(); });
    await not("words selected in code, to copy them", () => { down(code()); pick(code()); up(code()); });
    await not("words selected with a drag", () => { down(text(D.other)); pick(text(D.other)); up(text(D.other), { clientX: 104 }); });
    await not("a press that only puts a selection away", () => { pick(text(D.other)); down(text(D.other)); none(); up(text(D.other)); });
    await not("a drag that selects nothing", () => { down(text(D.other)); up(text(D.other), { clientX: 130 }); });
    await not("pressed on one, let go on another", () => { down(text(D.other)); up(text(D.root)); });
    await not("pressed on a link, let go beside it", () => { down(link()); up(text(D.rich)); });
    for (const [what, act] of [["the wheel", () => fire(text(D.other), "wheel")], ["a key", () => fire(doc.body, "keydown", { key: "a" })], ["words selected without a drag", () => pick(text(D.other))]]) await not(`${what} while it is down`, () => { down(text(D.other)); act(); up(text(D.other)); });
    await not("the second of two that says so", () => press(text(D.other), { detail: 2 }));
    for (const key of ["shiftKey", "ctrlKey", "metaKey", "altKey"]) await not(`with ${key}`, () => press(text(D.other), { [key]: true }));
    await not("a second finger", () => { down(text(D.other), { isPrimary: false }); up(text(D.other)); });
    await not("beside the words, at the name and the time", () => { for (const n of [P.li(D.other), P.li(D.other).querySelector(".msg-head")]) press(n); });
    await not("a scroll, where the browser takes the finger over", () => { down(text(D.other)); fire(text(D.other), "pointercancel"); up(text(D.other)); });
    await not("the menu of a held finger", () => { down(text(D.other)); fire(text(D.other), "contextmenu"); up(text(D.other)); });
    await not("the menu of a message is open", () => { P.li(D.root).querySelector(".more-btn").click(); if ($("msg-menu").hidden) throw new Error("no menu"); press(text(D.other)); });
    await not("the emoji are open", () => { P.li(D.root).querySelector(".react-btn").click(); if ($("emoji-pick").hidden) throw new Error("no emoji"); press(text(D.other)); });
    await not("the names are open", () => { P.type($("body"), "@e"); if ($("mention-list").hidden) throw new Error("no names"); press(text(D.other)); }, () => P.type($("body"), ""));
    await not("another channel is opened right after it", async () => { press(text(D.other)); await P.openChannel(TWO); }, async () => { await P.openChannel(ONE); await wait(100); });
    if (!wide) {
      await not("the keyboard is up", () => { $("body").focus(); down(text(D.other)); $("body").blur(); up(text(D.other)); });
      await not("a finger held down", async () => { down(text(D.other)); await wait(600); up(text(D.other)); });
      for (const [what, dx] of [["a swipe that answers", -80], ["one that makes a task", 80], ["one that stops halfway", 30]]) await not(what, () => {
        const n = text(D.other), touches = (x) => ({ touches: [{ clientX: x, clientY: 100 }] });
        down(n, { clientX: 200 }); fire(n, "touchstart", touches(200)); fire(n, "touchmove", touches(200 + dx / 2)); fire(n, "touchmove", touches(200 + dx)); fire(n, "touchend", { touches: [] }); up(n, { clientX: 200 });
      }, () => { $("reply-to").querySelector("button")?.click(); for (const d of doc.querySelectorAll("dialog[open]")) d.close(); });
    }

    // And what does.
    if (wide) {
      down(text(D.other)); await wait(600); up(text(D.other)); await until(() => P.pane());
      check("a mouse may be held down longer than a finger", P.pane()?.thread === D.other.id);
      $("thread-close").click(); await wait(100);
    }
    if (!wide) await not("a finger held down, on a phone that is busy", async () => { down(text(D.other)); await wait(600); fire(text(D.other), "pointerup", at); up(text(D.other)); });
    down(text(D.other)); fire(text(D.other), "pointerup", at); await wait(600); up(text(D.other));
    check(`a short press opens it, also when a busy phone tells of it late${on}`, P.pane()?.thread === D.other.id, P.pane()?.thread);
    $("thread-close").click(); await wait(100);
    P.type($("body"), "half a thought"); $("body").blur();
    press(text(D.other));
    check(`a press opens it at once, not after a wait${on}`, P.pane()?.thread === D.other.id && !$("thread").hidden && doc.activeElement === (wide ? P.box("body") : $("thread-title")), P.pane()?.thread);
    check(`a press on its words opens the thread of a message${on}`, P.pane()?.thread === D.other.id && !$("thread").hidden && w.location.hash === `#c=${ONE}&t=${D.other.id}`, w.location.hash);
    check(`the keyboard goes ${wide ? "to its box" : "to its title: no keyboard comes up"}`, doc.activeElement === (wide ? P.box("body") : $("thread-title")), doc.activeElement?.outerHTML.slice(0, 80));
    check(`the text for the channel is still there${on}`, $("body").value === "half a thought" && P.box("body").value === "", [$("body").value, P.box("body").value]);
    await until(() => !P.pane().$("messages").querySelector(".wait")); await wait(50); // it is read
    const mine = P.pane(), asked = D.asked.length, inside = mine.$("messages").querySelector(".msg");
    check(`its messages are not to be pressed${on}`, inside && !inside.matches(".opens"), inside?.className);
    press(inside.querySelector(".text")); await later();
    check(`nor does a press there do anything${on}`, P.pane() === mine && D.asked.length === asked);
    if (!wide) continue; // it lies over the channel
    P.type(P.box("body"), "for this one"); P.box("body").blur();
    const read = () => D.asked.slice(asked).filter((a) => a.by.thread_root_id && a.by.thread_root_id !== "is null").length;
    press(text(D.other)); await later();
    check("the same one again: it stays, and is not read again", P.pane() === mine && !read() && P.box("body").value === "for this one", [P.pane()?.thread, read()]);
    press(text(D.root)); await until(() => P.pane()?.thread === D.root.id && P.thread().includes("answer two"));
    check("another one: that is open instead", P.pane().thread === D.root.id && P.thread().includes("answer two") && P.box("body").value === "" && $("body").value === "half a thought", P.thread());
    press(text(D.other)); await until(() => P.pane()?.thread === D.other.id);
    check("and back: what was written for it is there", P.box("body").value === "for this one", P.box("body").value);
    $("body").focus(); down(text(D.root)); $("body").blur(); up(text(D.root)); await until(() => P.pane()?.thread === D.root.id);
    check("with a mouse the box may have the keyboard before", P.pane().thread === D.root.id);
    press(code()); await until(() => P.pane()?.thread === D.rich.id);
    check("code that is only pressed is words like the others", P.pane().thread === D.rich.id);
  }

  { // Those that have none.
    const P = await make(true, (D) => {
      D.notice = D.say(ONE, 14, "echo joined", { sender_kind: "system", sender_agent_id: null, type: "system", meta: { event: "bot_joined", agent_id: "a1", handle: "echo", display_name: "echo" } });
      D.asks = D.say(ONE, 15, "may I", { type: "approval_request" }); D.T.messages.push(D.notice, D.asks);
      D.T.channels.push({ ...D.T.channels[0], id: id(4), name: "old", archived_at: new Date(start).toISOString() }); D.dead = D.say(id(4), 10, "long ago", D.mine); D.T.messages.push(D.dead);
    }), { D, $, press, not, li } = P;
    const plain = async (what, row) => { check(`${what} does not look as if it could be pressed`, row && !row.matches(".opens") && !row.querySelector(".opens"), row?.outerHTML); await not(what, () => { for (const n of [row, ...row.querySelectorAll("*")]) if (!n.closest("button, a")) press(n); }); };
    await plain("a notice", [...$("messages").children].find((x) => x.textContent.includes("joined")));
    await plain("a question for approval", li(D.asks));
    D.refuse = () => ({ code: "42501", message: "no" });
    P.type($("body"), "not sent"); P.fire($("composer"), "submit"); await until(() => $("messages").querySelector(".msg.out.failed"));
    await plain("one that was not sent", $("messages").querySelector(".msg.out.failed"));
    let answer; D.refuse = () => new Promise((go) => { answer = go; });
    P.type($("body"), "on its way"); P.fire($("composer"), "submit"); await until(() => $("messages").querySelector(".msg.out.sending"));
    await plain("one on its way", $("messages").querySelector(".msg.out.sending"));
    // Not left waiting: after 30 seconds this page would say that it failed, and draw that into the page of a later test.
    answer(null); D.refuse = null; await until(() => !P.S.outbox.some((o) => o.state === "sending")); P.S.outbox = []; P.S.sig = ""; P.redraw();
    check("nothing is left on its way", D.inserts.at(-1)?.body === "on its way" && !$("messages").querySelector(".msg.out"), [D.inserts.at(-1)?.body, $("messages").querySelector(".msg.out")?.outerHTML]);
    await P.openChannel(LOCKED); await until(() => P.S.shown === LOCKED); await wait(100);
    P.S.messages[0].body = "a secret that is read"; P.redraw(); // as with its key
    check("a 🔒 message with its words", $("messages").querySelector(".msg.talk > .text")?.textContent.includes("a secret that is read"), $("messages").innerHTML);
    await plain("one in a 🔒 channel", li(D.T.messages.find((m) => m.channel_id === LOCKED)));
    await P.openChannel(id(4)); await until(() => P.S.shown === id(4)); await wait(100);
    await plain("one without answers in an archived channel", li(D.dead));
  }
}
{ // The open one is marked in the channel for a screen reader as well, and only that one.
  const P = await page(), { D, $ } = P, marked = () => [...$("messages").querySelectorAll("[aria-current]")].map((li) => `${li.dataset.id} ${li.getAttribute("aria-current")}`).join();
  const none = marked(); await P.open(D.root); const one = marked(), inside = P.pane().$("messages").querySelector("[aria-current]");
  await P.open(D.other); const next = marked(); $("thread-close").click(); await wait(100);
  check("the message whose thread is open is the current one, until another opens or it closes", none === "" && one === `${D.root.id} true` && !inside && next === `${D.other.id} true` && marked() === "", [none, one, next, marked()]);
}
{ // A browser that can't tell words apart, but knows where the press was.
  const { Segmenter } = Intl; delete Intl.Segmenter;
  try {
    const P = await page(), text = P.li(P.D.other).querySelector(".text"), at = { pointerType: "mouse", button: 0, isPrimary: true, clientX: 100, clientY: 100 };
    globalThis.NodeFilter = P.w.NodeFilter; const words = P.w.document.createTreeWalker(text, 4).nextNode(); P.w.document.caretPositionFromPoint = () => ({ offsetNode: words, offset: 1 });
    const wrong = []; P.w.addEventListener("error", (e) => { e.preventDefault(); wrong.push(e.message); });
    P.fire(text, "pointerdown", at); P.fire(text, "click", { ...at, detail: 1 }); await wait(100);
    check("without Intl.Segmenter a press still opens the thread", P.pane()?.thread === P.D.other.id && !wrong.length, [P.pane()?.thread, wrong]);
  } finally { delete globalThis.NodeFilter; Object.defineProperty(Intl, "Segmenter", { configurable: true, writable: true, value: Segmenter }); }
}
{ // The second press of two finds the thread there: it is for the first, and presses nothing.
  for (const wide of [true, false]) {
    const P = await page({ wide, touch: !wide }), { D, $, fire } = P, on = wide ? "" : " (phone)", at = { pointerType: wide ? "mouse" : "touch", button: 0, isPrimary: true, clientX: 100, clientY: 100 };
    const open = () => { const n = P.li(D.other).querySelector(".text"); fire(n, "pointerdown", at); fire(n, "click", { ...at, detail: 1 }); }, there = () => P.pane()?.thread === D.other.id;
    const again = (more) => { const how = { ...at, detail: wide ? 2 : 1, ...more }; fire($("thread-close"), "pointerdown", how); fire($("thread-close"), "mousedown", how); fire($("thread-close"), "click", how); };
    open(); again();
    check(`the second of two presses does not close it${on}`, there());
    if (wide) { again({ detail: 1 }); await wait(50); check("a press of its own does", !P.pane()); }
    else {
      again({ clientX: 20, clientY: 20 }); await wait(50); check("a press elsewhere right after it does (phone)", !P.pane());
      open(); await wait(450); again(); await wait(50); check("and so does a later one (phone)", !P.pane());
      open(); fire($("thread-close"), "pointerdown", at); await wait(450); fire($("thread-close"), "click", { ...at, detail: 1 });
      check("a second that a busy phone tells of late does not", there()); $("thread-close").click(); await wait(50);
      { const n = P.li(D.other).querySelector(".text"); fire(n, "pointerdown", at); fire(n, "pointerup", at); await wait(450); fire(n, "click", { ...at, detail: 1 }); }
      again(); await wait(50); check("one long after the first does, though a busy phone told of that late", !P.pane());
    }
    open(); fire($("thread-close"), "click", { detail: 0, ...(!wide && { clientX: 0, clientY: 0 }) }); await wait(50);
    check(`a key right after it does too${on}`, !P.pane());
  }
}
{ // What the channel has of it is there from the start: its message, and under that what is still to come.
  const P = await page({ before: (D) => {
    D.T.message_reactions.push({ message_id: D.root.id, channel_id: ONE, emoji: "👍", user_id: "u2", agent_id: null, created_at: D.root.created_at });
    const before = D.say(ONE, 5, "what it answers", D.mine); D.T.messages.unshift(before); Object.assign(D.root, { reply_to_id: before.id, mentioned_agent_ids: ["a1"] });
    D.T.message_state_log.push({ id: 1, message_id: D.root.id, channel_id: ONE, connector_id: "k1", state: "processing", detail: { agent_id: "a1" }, at: D.root.created_at });
  } }), { D } = P, consoleError = console.error;
  const rows = () => [...P.pane().$("messages").children].filter((li) => !li.matches(".day")).map((li) => li.dataset.id ?? li.className);
  await until(() => P.li(D.root).textContent.includes("👍"));
  D.fail = (a) => (String(a.by.thread_root_id).startsWith("eq") ? { message: "no" } : null); console.error = () => {};
  const opening = P.openThread(D.root.id), first = rows(), said = P.thread();
  check("its message is there before the replies are read, and the wait under it", first.length === 2 && first[0] === D.root.id && /^wait\b/.test(first[1]) && said.includes("the first question"), first);
  check("with what people said to it, what it answers, and what a bot does with it", said.includes("👍") && said.includes("what it answers") && said.includes("@echo working on it"), said);
  await opening; await wait(50);
  check("the replies can't be read: it says so under the message", rows().join() === `${D.root.id},empty`, rows());
  D.fail = () => null; console.error = consoleError; await P.readNow(); await wait(100);
  check("and then they are there, the message once", P.pane().$("messages").querySelectorAll(`[data-id="${D.root.id}"]`).length === 1 && P.thread().includes("answer two") && !P.pane().$("messages").querySelector(".wait, .empty"), rows());
  P.$("thread-close").click(); await wait(50); const before = D.T.messages[0], { S } = P;
  S.messages = S.messages.filter((m) => m !== before && m.id !== before.id); S.quoted = new Map([[before.id, before]]); // from before what the channel has read
  const again = P.openThread(D.root.id); check("also what it answers from longer ago", P.thread().includes("what it answers"), P.thread()); await again;
  S.shown = null; S.sig = ""; P.redraw(); check("a channel still to be read has the wait above all of it", /^wait\b/.test(P.$("messages").firstChild.className) && P.$("messages").children.length > 2, P.$("messages").firstChild.outerHTML);
}
{ // It comes in from the side when they open it. Not when it only changes, nor when it comes with the page or a link.
  const moving = async (options, calm = false) => {
    const P = await page(options), played = P.played = [], usual = globalThis.matchMedia;
    globalThis.matchMedia = P.w.matchMedia = (q) => (q.includes("reduced-motion") ? { matches: calm, addEventListener() {}, addListener() {} } : usual(q));
    P.w.HTMLElement.prototype.animate = function (frames, how) { if (this.id === "thread") played.push({ frames, how, focus: P.w.document.activeElement?.id }); return { finished: Promise.resolve(), cancel() {} }; };
    return P;
  };
  let P = await moving({}), { D, $, played } = P;
  const opening = P.openThread(D.other.id);
  check("it comes in at once, for a moment, and only moves and fades", played.length === 1 && played[0].how.duration >= 150 && played[0].how.duration <= 200 && !played[0].how.delay && played[0].frames.every((f) => Object.keys(f).sort().join() === "opacity,transform"), played);
  check("the keyboard does not wait for it", P.w.document.activeElement === P.box("body"), P.w.document.activeElement?.id);
  await opening; await P.openThread(D.root.id); await wait(50);
  check("another thread in its place does not", P.pane()?.thread === D.root.id && played.length === 1, played.length);
  $("thread-close").click(); check("it closes at once", $("thread").hidden && played.length === 1); await wait(50);
  await P.goTo(structuredClone(D.T.messages.find((m) => m.body === "answer one"))); await wait(50);
  check("nor one that a link or a search opens", P.pane()?.thread === D.root.id && played.length === 1, played.length);
  P = await moving({}, true); await P.openThread(P.D.other.id);
  check("nor any where people want less motion", P.pane()?.thread === P.D.other.id && !P.played.length, P.played);
  P = await moving({ hash: `c=${TWO}` }); P.w.location.hash = `#c=${ONE}&t=${P.D.root.id}`; await until(() => P.pane()?.thread === P.D.root.id);
  check("nor one from the address", P.pane()?.thread === P.D.root.id && !P.played.length, P.played);
}

// ---------------------------------------------------------------------------
// where there are none
// ---------------------------------------------------------------------------
{
  const P = await page(), { D, S, $ } = P; // after one that has them, so that the page knows of threads
  const has = S.threadsOn; await P.openChannel(LOCKED); await until(() => S.shown === LOCKED); await wait(100);
  const from = D.rpcs.length, asked = D.asked.length;
  await P.openThread(D.T.messages.find((m) => m.channel_id === LOCKED).id); await P.goToNews(LOCKED); await P.readNow();
  const inMenu = [...$("messages").querySelectorAll(".more-btn")].some((b) => { b.click(); return $("msg-menu").textContent.includes("thread"); });
  check("a 🔒 channel: no way into one", has && P.li(D.T.messages.find((m) => m.channel_id === LOCKED)) && $("messages").querySelector(".more-btn") && S.channelId === LOCKED && !P.pane() && !inMenu && !$("messages").querySelector(".thread-row") && $("thread").hidden);
  const about = D.rpcs.filter(([fn, x]) => ["channel_threads", "thread_seen"].includes(fn) && (x.p_channel_id === LOCKED || !x.p_channel_id));
  check("and nothing is asked about any", !about.length && !D.asked.slice(asked).some((a) => a.by.thread_root_id && a.by.thread_root_id !== "is null"), [about, D.rpcs.slice(from)]);
}
{
  const P = await page({ before: (D) => { D.rpc.channel_threads = () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }); }, hash: (D) => `c=${ONE}&t=${D.root.id}` }), { D, $ } = P;
  await P.readNow();
  P.li(D.root).querySelector(".more-btn")?.click();
  check("a database from before threads: the channel as ever, and no way into one", P.channel().includes("in the channel") && !P.pane() && !$("messages").querySelector(".thread-row") && !$("msg-menu").textContent.includes("thread"));
  check("it is asked once", D.rpcs.filter(([fn]) => fn === "channel_threads").length === 1, D.rpcs.map(([fn]) => fn).join());
  P.type($("body"), "still works"); P.fire($("composer"), "submit"); await wait(200);
  check("and a message is sent as before, with no word of threads", D.inserts.length === 1 && D.inserts[0].body === "still works" && !("thread_root_id" in D.inserts[0]), D.inserts);
}

// ---------------------------------------------------------------------------
// what is told of an answer that comes in a closed thread
// ---------------------------------------------------------------------------
{ // It is read, or looked up whom it calls, and that fails for a moment.
  const real = [globalThis.setTimeout, globalThis.clearTimeout], down = { code: "57014", message: "canceling statement due to statement timeout" };
  let held = []; // what waits 15 seconds: here until later()
  globalThis.setTimeout = (f, ms, ...x) => { if (ms !== 15000) return real[0](f, ms, ...x); const one = { f }; held.push(one); return one; };
  globalThis.clearTimeout = (one) => { if (held.includes(one)) held = held.filter((x) => x !== one); else real[1](one); };
  const later = async () => { const now = held; held = []; for (const { f } of now) f(); await wait(400); };
  const start = async () => {
    held = [];
    const P = await page(), { D, w } = P, threads = D.rpc.channel_threads, call = (n, root = D.root, body = `come here ${n}`) => D.say(ONE, 80 + n, body, { thread_root_id: root.id, mentioned_people: [{ id: U }] });
    let told = 0; w.addEventListener("botdle:message", () => { told++; });
    return Object.assign(P, { call, told: () => told, said: () => P.$("arrived").textContent, up: () => { D.rpc.channel_threads = threads; D.fail = () => null; },
      rows: () => { D.rpc.channel_threads = () => ({ data: null, error: down }); }, whom: () => { D.fail = (a) => a.table === "messages" && a.select === "thread_root_id" ? down : null; } });
  };
  console.error = () => {};
  for (const [what, how] of [["its thread can't be read", "rows"], ["whom it calls can't be looked up", "whom"]]) {
    const P = await start(); P[how](); await P.arrive(P.call(1));
    const reads = P.D.rpcs.length; await wait(600);
    check(`${what}: nothing is told, and it is not asked over and over`, !P.told() && !P.said() && P.D.rpcs.length === reads && held.length === 1, [P.told(), P.said(), P.D.rpcs.length - reads, held.length]);
    await later(); await P.arrive(P.call(2));
    check(`${what}, again and again: one try waits, not one for each`, !P.told() && held.length === 1, [P.told(), held.length]);
    P.up(); await later();
    check(`${what}, until it can: told once`, P.told() === 1 && P.said() === "New reply in a thread" && P.row(P.D.root).textContent.includes("4 replies"), [P.told(), P.said(), P.row(P.D.root)?.textContent]);
    await later(); await P.readNow(); await wait(300);
    check(`${what}: and never again`, P.told() === 1 && !held.length, [P.told(), held.length]);
  }
  { // The next answer comes before the 15 seconds are over.
    const P = await start(); P.whom(); await P.arrive(P.call(1)); P.up(); await P.arrive(P.D.say(ONE, 82, "to nobody", { thread_root_id: P.D.other.id, sender_kind: "human", sender_user_id: U, sender_agent_id: null }));
    const at = P.told(), asked = P.D.rpcs.length; await later();
    check("what comes next brings the one that waited, and then nothing is left to try", at === 1 && P.told() === 1 && P.D.rpcs.length === asked, [at, P.told(), P.D.rpcs.length - asked]);
  }
  const quiet = async (what, meanwhile, ok = () => true) => {
    const P = await start(); P.whom(); await P.arrive(P.call(1)); P.up(); const waits = held.length;
    await meanwhile(P); const asked = P.D.rpcs.length; await later();
    check(`${what}: nothing is told of it later`, waits === 1 && !P.told() && ok(P, asked), [waits, P.told(), P.D.rpcs.slice(asked)]);
  };
  await quiet("another channel was opened", (P) => P.openChannel(TWO));
  await quiet("another channel, and back", async (P) => { await P.openChannel(TWO); await wait(50); await P.openChannel(ONE); await wait(100); });
  await quiet("its thread is open", async (P) => { await P.open(P.D.root); await wait(100); });
  await quiet("its thread was read and closed, and the database could not be told", async (P) => { P.D.rpc.thread_seen = () => ({ data: null, error: down }); await P.open(P.D.root); await wait(100); P.$("thread-close").click(); await wait(100); });
  await quiet("read on another device", (P) => { P.D.reads.set(P.D.root.id, P.D.T.messages.at(-1).created_at); });
  await quiet("the thread was deleted", (P) => { P.D.T.messages = P.D.T.messages.filter((m) => m.id !== P.D.root.id && m.thread_root_id !== P.D.root.id); });
  await quiet("signed out", (P) => { P.S.session = null; }, (P, asked) => P.D.rpcs.length === asked);
  { // The open one can't be read, and with it comes one for a closed thread.
    const P = await start(), { D } = P; await P.open(D.other); await wait(100);
    let fails = 1; D.fail = (a) => a.table === "messages" && a.by.thread_root_id === `eq ${D.other.id}` && fails-- > 0 ? down : null;
    const both = [P.call(1, D.other, "for the open one"), P.call(2)]; D.T.messages.push(both[0]);
    for (const [t, cb] of [...D.subs]) if (t === "messages") cb({ eventType: "INSERT", new: structuredClone(both[0]) });
    await P.arrive(both[1]); await wait(300);
    const first = P.told(), there = P.thread(); P.$("thread-close").click(); await wait(100); await later();
    check("the open one can't be read: read again at once and told, and the closed one after it, each once", fails < 0 && there.includes("for the open one") && first === 1 && P.told() === 2, [fails, first, P.told(), there]);
  }
  { // The open one is read and told of while nobody looks; only the row of the closed one, for an answer of their own, fails.
    const P = await start(), { D, w } = P; await P.open(D.other); await wait(100);
    Object.defineProperty(w.document, "hidden", { configurable: true, value: true }); P.rows();
    const both = [P.call(1, D.other), P.call(2, D.root)].map((m, i) => i ? { ...m, ...D.mine } : m); D.T.messages.push(both[0]);
    for (const [t, cb] of [...D.subs]) if (t === "messages") cb({ eventType: "INSERT", new: structuredClone(both[0]) });
    await P.arrive(both[1]); P.up(); const first = P.told(), waits = held.length;
    P.$("thread-close").click(); await wait(100); await later();
    check("what the open one told of itself is not told again when it is closed", first === 1 && waits === 1 && P.told() === 1, [first, waits, P.told()]);
  }
  { // It fails when they have just signed out.
    const P = await start(); let fail; P.D.rpc.channel_threads = () => new Promise((go) => { fail = () => go({ data: null, error: down }); });
    await P.arrive(P.call(1)); P.S.session = null; const from = P.D.rpcs.length; fail?.(); await wait(400);
    check("signed out while it was read: nothing is tried again", fail && !held.length && P.D.rpcs.length === from, [held.length, P.D.rpcs.length - from]);
  }
  console.error = consoleError; [globalThis.setTimeout, globalThis.clearTimeout] = real;
}
{ // How far an answer is with a bot comes after it, and may take minutes.
  const P = await page(), { D, threadNews } = P, tell = async (table, row) => { for (const [t, cb] of [...D.subs]) if (t === table) cb({ eventType: "INSERT", new: { channel_id: ONE, ...row } }); await wait(400); };
  const reads = () => D.asked.filter((a) => a.table === "channel_members").length, answers = Array.from({ length: 260 }, (_, i) => D.say(ONE, 80 + i / 10, `ask ${i}`, { thread_root_id: D.root.id }));
  D.T.messages.push(...answers); for (const m of answers) for (const [t, cb] of [...D.subs]) if (t === "messages") cb({ eventType: "INSERT", new: structuredClone(m) });
  await wait(400);
  check("which thread an answer is in: known of the last 200, however many come", threadNews.in.size === 200 && threadNews.in.has(answers[60].id) && !threadNews.in.has(answers[59].id), threadNews.in.size);
  let from = reads();
  for (const m of [answers[60], answers[259]]) { await tell("delivery_events", { id: `d-${m.id}`, message_id: m.id, connector_id: "c1", state: "dispatched", attempt: 1 }); await tell("message_state_log", { id: 1, message_id: m.id, state: "delivered", at: new Date().toISOString() }); }
  check("what a bot does with one of these reads nothing again", reads() === from, reads() - from);
  await tell("delivery_events", { id: "d-old", message_id: answers[59].id, connector_id: "c1", state: "dispatched", attempt: 1 });
  check("with one from before: everything is read once, and nothing of it stands in the channel", reads() === from + 1 && !leaks(P).length, [reads() - from, leaks(P).slice(0, 3)]);
}

// ---------------------------------------------------------------------------
// writing in one
// ---------------------------------------------------------------------------
let left;
{
  const P = await page(), { D, S, $ } = P;
  P.type($("body"), "for all");
  await P.open(D.root);
  check("the box of the channel keeps its words", $("body").value === "for all" && P.box("body").value === "" && P.box("body").placeholder === "@ a bot to ask", P.box("body").placeholder);
  P.type(P.box("body"), "for the thread"); P.fire(P.box("composer"), "submit"); await wait(100);
  check("an answer is sent to the thread, and calls no bot by itself", D.inserts.length === 1 && D.inserts[0].thread_root_id === D.root.id && D.inserts[0].channel_id === ONE && !D.inserts[0].reply_to_id && !(D.inserts[0].mentioned_agent_ids ?? []).length, D.inserts);
  await until(() => P.thread().includes("for the thread") && !P.box("messages").querySelector(".out"));
  check("it stands in the thread only", P.thread().includes("for the thread") && !leaks(P).length && $("body").value === "for all");
  P.type($("body"), "to the channel"); P.fire($("composer"), "submit"); await wait(100);
  check("what is written under the channel goes to the channel", D.inserts.length === 2 && !("thread_root_id" in D.inserts[1]) && !P.thread().includes("to the channel"), D.inserts[1]);

  // It can't be sent, and then it can.
  D.refuse = () => ({ message: "Failed to fetch" });
  P.type(P.box("body"), "no network"); P.fire(P.box("composer"), "submit");
  const failed = await until(() => P.box("messages").querySelector(".out.failed"), 8000);
  check("an answer that didn't get through says so in the thread, not in the channel", failed?.textContent.includes("no network") && !$("messages").querySelector(".out"), P.thread().slice(-200));
  D.refuse = null; const tries = D.inserts.length;
  failed?.querySelector("button").click(); await until(() => D.inserts.length > tries);
  check("and is sent again to the same thread, with the same key", D.inserts.at(-1).body === "no network" && D.inserts.at(-1).thread_root_id === D.root.id && D.inserts.at(-1).idempotency_key === D.inserts[tries - 1].idempotency_key, D.inserts.at(-1));
  await until(() => !S.outbox.length);

  // Drafts: one for each place.
  P.type($("body"), "draft of general"); P.type(P.box("body"), "draft of the first");
  await P.open(D.other);
  check("another thread begins with an empty box", P.box("body").value === "" && $("body").value === "draft of general");
  P.type(P.box("body"), "draft of the second");
  await P.openChannel(TWO); await wait(50); P.type($("body"), "draft of trips");
  await P.openChannel(ONE); await wait(50);
  const now = [$("body").value]; await P.open(D.root); now.push(P.box("body").value); await P.open(D.other); now.push(P.box("body").value);
  check("each place brings its own draft back", now.join("|") === "draft of general|draft of the first|draft of the second", now);
  P.fire(P.w, "pagehide"); left = P.w.sessionStorage.getItem(P.DRAFTS);
}
{
  const P = await page({ session: { "botdle.drafts": left } }), { D, $ } = P, now = [$("body").value];
  await P.open(D.root); now.push(P.box("body").value); await P.open(D.other); now.push(P.box("body").value); await P.openChannel(TWO); await wait(50); now.push($("body").value);
  check("and so does the page when it is loaded again", now.join("|") === "draft of general|draft of the first|draft of the second|draft of trips", now);
}
{ // As the version before this one left them: by channel alone.
  const key = "7d1f0c2a-0000-4000-8000-000000000001";
  const old = JSON.stringify({ user: U, page: "p", at: Date.now(), texts: [[ONE, "typed before the update", []], [TWO, "there too", []]],
    out: [{ key, channel_id: ONE, workspace_id: WS, me: U, body: "sent as it was updated", people: [], state: "sending", at: new Date().toISOString(), uploaded: [], files: [], again: true, doing: null, replyTo: null, why: null }] });
  const P = await page({ session: { "botdle.drafts": old } }), { D, $ } = P;
  await until(() => D.inserts.length);
  check("a draft of the version before is where it was typed", $("body").value === "typed before the update", $("body").value);
  check("and what it was still sending goes to its channel", D.inserts.length === 1 && D.inserts[0].idempotency_key === key && D.inserts[0].channel_id === ONE && !D.inserts[0].thread_root_id, D.inserts);
  await P.open(D.root); const inside = P.box("body").value; await P.openChannel(TWO); await wait(50);
  check("of the other channel too, and none of it in a thread", inside === "" && $("body").value === "there too", [inside, $("body").value]);
}

{ // In a thread only an @ wakes a bot: the box says so, where there is a bot that could be woken.
  const P = await page(), { D, S, $ } = P, [ch] = D.T.channels, joined = D.T.channel_members.filter((m) => m.channel_id === ONE);
  await P.open(D.root);
  const says = () => P.box("body").placeholder, label = () => P.box("body").getAttribute("aria-label");
  const becomes = async (want) => { S.refreshedAt = 0; await P.tick(); return until(() => says() === want); };
  check("the box of a thread says that a bot wants an @", says() === "@ a bot to ask", says());
  check("its name for a screen reader stays, and so does the box of the channel", label() === "Reply in thread" && $("body").placeholder === "Message, or @ anyone", [label(), $("body").placeholder]);
  D.T.channel_members = D.T.channel_members.filter((m) => !joined.includes(m));
  check("the last bot leaves: nothing about @", await becomes("Reply in thread"), says());
  D.T.channel_members.push(joined[0]);
  check("a bot comes in: it says it again", await becomes("@ a bot to ask"), says());
  ch.paused_at = new Date().toISOString();
  check("the bots of the channel are paused, so an @ gets no answer: it is not said", await becomes("Reply in thread"), says());
  ch.paused_at = null;
  check("and it is when they go on", await becomes("@ a bot to ask"), says());
  const pick = $("thread").ownerDocument.querySelector("select[data-lang]");
  pick.value = "zh-Hant"; P.fire(pick, "change");
  check("in the other language when that is chosen", says() === "@ bot 才會回答" && label() === "回覆討論串", [says(), label()]);
}

// ---------------------------------------------------------------------------
// what is read
// ---------------------------------------------------------------------------
{
  const P = await page(), { D, $ } = P, told = () => D.rpcs.filter(([fn]) => fn === "thread_seen").map(([, x]) => D.T.messages.find((m) => m.id === x.p_message_id)?.body);
  check("a thread that is not open is not read", !told().length && P.row(D.root).textContent.includes("2 new"));
  await P.open(D.root); await until(() => told().length);
  check("the database is told how far it was read, once", told().join() === "answer two", told());
  P.tick(); await wait(300); P.tick(); await wait(300);
  check("and not again when nothing came", told().length === 1, told());
  check("the row in the channel has nothing new then", !P.row(D.root).textContent.includes("new"), P.row(D.root).textContent);
  await P.arrive(D.say(ONE, 50, "one more", { thread_root_id: D.root.id })); await until(() => told().length > 1);
  check("what comes while it is open is read as well", told().at(-1) === "one more" && !P.row(D.root).textContent.includes("new"), told());
  // Another device: it reads the second thread, and this page asks again.
  D.T.messages.push(D.say(ONE, 51, "for later", { thread_root_id: D.other.id })); await P.readNow();
  const before = P.row(D.other)?.textContent; D.reads.set(D.other.id, D.T.messages.at(-1).created_at);
  P.fire(P.w.document, "visibilitychange"); await wait(500);
  check("read on another device: nothing new here once the page is looked at again", before?.includes("1 new") && !P.row(D.other).textContent.includes("new"), [before, P.row(D.other)?.textContent]);
}
{ // 7: its message is deleted at that very moment, and the whole thread with it.
  const P = await page(), { D, $ } = P;
  D.rpc.thread_seen = () => { D.T.messages = D.T.messages.filter((m) => m.id !== D.root.id && m.thread_root_id !== D.root.id); return { data: null, error: { code: "23503", message: "violates foreign key constraint" } }; };
  await P.open(D.root); await until(() => P.pane().rootGone); await wait(200);
  check("a thread whose message was just deleted says so and takes no answer", /original message was deleted/.test(P.thread()) && P.box("composer").hidden && !P.thread().includes("answer one"), P.thread());
  await P.readNow();
  check("and it is gone from the channel", !P.li(D.root) && !$("messages").querySelector(".thread-row"));
}
for (const [lang, words] of [["en", "The message this thread is about was just deleted"], ["zh-Hant", "這個討論串的原訊息剛被刪除"]]) {
  const P = await page({ local: { "botdle.lang": lang } }), { D } = P;
  await P.open(D.root);
  D.refuse = () => ({ code: "23514", message: "thread_root: not a message of this channel, or one that is in a thread itself" });
  P.type(P.box("body"), "too late"); P.fire(P.box("composer"), "submit");
  const failed = await until(() => P.box("messages").querySelector(".out.failed"));
  check(`an answer to one that was just deleted says why (${lang})`, failed?.textContent.includes(words) && failed.textContent.includes("too late"), failed?.textContent);
}

{ // It failed, and then the message it was about went away: the box is hidden, until its text is taken back.
  const P = await page(), { D } = P;
  await P.open(D.root); D.refuse = () => ({ code: "23514", message: "thread_root: not a message of this channel, or one that is in a thread itself" });
  P.type(P.box("body"), "keep this"); P.fire(P.box("composer"), "submit");
  const failed = await until(() => P.box("messages").querySelector(".out.failed"));
  D.T.messages = D.T.messages.filter((m) => m.id !== D.root.id && m.thread_root_id !== D.root.id); await P.readNow(); await until(() => P.pane()?.rootGone);
  const hidden = P.box("composer").hidden;
  [...P.box("messages").querySelectorAll(".out.failed button")].at(-1).click(); await wait(100);
  check("the text of a failed answer can be taken back when its thread is gone", failed && hidden && !P.box("composer").hidden && P.box("body").value === "keep this" && P.w.document.activeElement === P.box("body"), [hidden, P.box("composer").hidden, P.box("body").value]);
}

// ---------------------------------------------------------------------------
// what each list does by itself
// ---------------------------------------------------------------------------
{ // 1
  let ask;
  const P = await page({ before: (D) => { ask = D.say(ONE, 25, "May I book it?", { type: "approval_request", thread_root_id: D.root.id }); D.T.messages.push(ask); D.T.approvals.push({ id: "ap1", request_message_id: ask.id, channel_id: ONE, workspace_id: WS, status: "pending", summary: "May I book it?", note: null, created_at: ask.created_at, expires_at: null, requested_by_agent_id: "a1" }); } }), { D } = P;
  D.rpc.my_role = () => ({ data: "owner", error: null });
  await P.open(D.root); await wait(200);
  const both = [...P.li(ask, P.box("messages"))?.querySelectorAll(".card-decide button") ?? []];
  check("a request in a thread has the buttons to approve and refuse it", both.map((b) => b.textContent).join() === "Approve,Reject", P.li(ask, P.box("messages"))?.outerHTML);
  both[0]?.click(); await until(() => D.hub.some(([url]) => url.includes("/decide")));
  check("which decide it", D.hub.some(([url, x]) => url.endsWith("/owner/approvals/ap1/decide") && x.decision === "approved") && P.pane()?.thread === D.root.id, D.hub.map(([u]) => u));
}
{ // 2
  const P = await page(), { D, S, $ } = P;
  P.type($("body"), "still typing");
  D.fail = (a) => a.table === "messages" && a.by.thread_root_id?.startsWith("eq ") ? { message: "Failed to fetch" } : null;
  console.error = () => {}; await P.open(D.root); await wait(100); console.error = consoleError;
  const again = P.box("messages").querySelector(".empty button"), said = P.thread();
  D.fail = () => null; const from = D.asked.length;
  again?.click(); await until(() => P.thread().includes("answer one"));
  check("a thread that can't be read offers to try again, and the channel stays", said.includes("Couldn't read this thread") && P.thread().includes("answer one") && P.pane()?.thread === D.root.id && S.channelId === ONE && $("body").value === "still typing", [said, P.thread()]);
  check("it reads that thread only", !D.asked.slice(from).some((a) => a.table === "channel_members"), D.asked.slice(from));
}
{ // 3
  const P = await page({ before: (D) => { D.T.messages.push(...Array.from({ length: 300 }, (_, i) => D.say(ONE, 30 + i / 10, `point ${i}.`, { thread_root_id: D.root.id }))); } }), { D, S } = P;
  const old = D.T.messages.find((m) => m.body === "point 60.");
  await P.goTo(old); await wait(100);
  check("a result far up in a thread is opened there", P.pane()?.thread === D.root.id && P.pane().at && P.thread().includes("point 60.") && !P.thread().includes("point 299.") && P.li(old, P.box("messages"))?.matches(".found") && !S.at, [P.pane()?.at, P.thread().slice(0, 100)]);
  check("it says that not all are here", /^302 replies, \d+ of them are here$/.test(P.box("messages").querySelector(".thread-count")?.textContent), P.box("messages").querySelector(".thread-count")?.textContent);
  P.box("to-latest").click(); await until(() => P.thread().includes("point 299."));
  check("back to the latest reads the latest of the thread", !P.pane().at && P.thread().includes("point 299.") && !S.at && P.box("messages").scrollTop + VIEW === P.box("messages").scrollHeight, P.thread().slice(-100));
}
{ // 6
  const P = await page({ touch: true }), { D, S, $ } = P;
  await P.open(D.root);
  const finger = (on, type, x) => { const at = x === undefined ? [] : [{ identifier: 0, clientX: x, clientY: 300, target: on }]; P.fire(on, type, { touches: at, changedTouches: at }); };
  const text = P.li(D.T.messages.find((m) => m.body === "in the channel")).querySelector(".text");
  finger(text, "touchstart", 300); for (const x of [270, 230, 180]) finger(text, "touchmove", x); finger(text, "touchend");
  let heard = 0; const press = (n) => { const count = () => heard++; heard = 0; n.addEventListener("click", count, { once: true }); n.dispatchEvent(new P.w.MouseEvent("click", { bubbles: true, cancelable: true })); n.removeEventListener("click", count); return heard; };
  const swiped = S.swiped > 0, inIt = press(text), inOther = press(P.li(D.T.messages.find((m) => m.body === "answer one"), P.box("messages")).querySelector(".text"));
  check("after a swipe in one list a press in the other counts at once", swiped && inIt === 0 && inOther === 1, [swiped, inIt, inOther]);
}

// ---------------------------------------------------------------------------
// the address, Back, and what a notification and a result open
// ---------------------------------------------------------------------------
{
  const P = await page(), { D, S, $, w } = P, deep = w.history.length;
  P.row(D.root).click(); await wait(100);
  check("the address has the thread, and its row says that it is open", w.location.hash === `#c=${ONE}&t=${D.root.id}` && P.row(D.root).getAttribute("aria-expanded") === "true", w.location.hash);
  P.row(D.root); await P.open(D.other);
  check("another one takes its step", w.history.length === deep + 1 && w.location.hash === `#c=${ONE}&t=${D.other.id}`, [w.history.length - deep, w.location.hash]);
  w.history.back(); await until(() => !P.pane()); await wait(50);
  check("Back closes it and stays in the channel", !P.pane() && S.channelId === ONE && w.location.hash === `#c=${ONE}` && P.w.document.activeElement?.closest("li")?.dataset.id === D.other.id, [w.location.hash, w.document.activeElement?.outerHTML.slice(0, 100)]);
  await P.open(D.root); $("thread-close").click(); await wait(100);
  check("so does its button, and the keyboard goes back to the row", !P.pane() && w.location.hash === `#c=${ONE}` && w.document.activeElement === P.row(D.root), w.document.activeElement?.className);
  await P.open(D.root); P.fire(P.box("body"), "keydown", { key: "Escape" }); await wait(100);
  check("and Escape", !P.pane() && w.location.hash === `#c=${ONE}`, w.location.hash);
  await P.openChannel(TWO); await wait(50);
  await P.goTo(structuredClone(D.T.messages.find((m) => m.body === "answer one"))); await wait(100);
  check("a result in a thread of another channel opens both", S.channelId === ONE && P.pane()?.thread === D.root.id && P.thread().includes("answer one") && w.location.hash === `#c=${ONE}&t=${D.root.id}`, w.location.hash);
  await P.openChannel(TWO); await wait(50); await P.openChannel(ONE); await wait(50);
  await P.goToNews(ONE); await wait(100);
  check("a notification: nothing new there, so only the channel", !P.pane());
  await P.arrive(D.say(ONE, 70, "just so", { thread_root_id: D.other.id, sender_kind: "human", sender_user_id: "u2", sender_agent_id: null }));
  await P.goToNews(ONE); await wait(100);
  check("a notification of an answer in my thread opens that thread", P.pane()?.thread === D.other.id && P.thread().includes("just so"), P.pane()?.thread);
}
{
  const P = await page({ hash: (D) => `c=${TWO}`, before: (D) => { D.T.messages.push(D.say(TWO, 20, "in trips", { thread_root_id: D.T.messages.find((m) => m.body === "a trip").id })); } }), { D, S, w } = P;
  const trip = D.T.messages.find((m) => m.body === "a trip");
  check("an address with only the channel opens no thread", S.channelId === TWO && !P.pane());
  w.location.hash = `#c=${ONE}&t=${D.root.id}`; await until(() => P.pane() && P.thread().includes("answer two"));
  check("a link to a thread opens it in its channel", S.channelId === ONE && P.pane()?.thread === D.root.id && P.thread().includes("answer two"), w.location.hash);
  w.location.hash = `#c=${TWO}&t=${trip.id}`; await until(() => P.pane()?.thread === trip.id); await wait(100);
  check("and one to a thread elsewhere leaves this one", S.channelId === TWO && P.thread().includes("in trips") && !P.thread().includes("answer two"), [S.channelId, w.location.hash, P.pane()?.thread, P.thread()]);
}
{
  const P = await page({ hash: (D) => `c=${ONE}&t=${D.root.id}` }), { D, $, w } = P;
  await until(() => P.thread().includes("answer two"));
  check("loaded again, the page opens the thread it had", P.pane()?.thread === D.root.id && P.thread().includes("answer two") && w.location.hash === `#c=${ONE}&t=${D.root.id}`, w.location.hash);
  check("beside the channel, which can still be used", !$("channel").inert && !$("thread").hidden);
}
{ // The message a thread is about is marked: in the channel while its thread is open, and in the thread.
  const P = await page(), { D, $ } = P, of = (list, mark) => [...list.querySelectorAll(`.msg.${mark}`)].map((li) => li.dataset.id).join();
  const now = () => [of($("messages"), "open"), of($("messages"), "root"), P.pane() ? of(P.box("messages"), "root") : "", P.pane() ? of(P.box("messages"), "open") : ""], is = (id) => now().join("|") === `${id}||${id}|`;
  check("no thread is open: nothing is marked", is(""), now());
  await P.open(D.root); check("a thread is open: its message is marked, in the channel and in the thread", is(D.root.id), now());
  await P.arrive(D.say(ONE, 60, "meanwhile")); check("and stays so when the channel is drawn again", is(D.root.id), now());
  await P.open(D.other); check("another one is opened, that nobody has answered: the mark goes there", !P.row(D.other) && is(D.other.id), now());
  check("and no number of replies is written under it", !P.box("messages").querySelector(".thread-count"));
  $("thread-close").click(); await wait(100); check("closed: nothing is marked", is(""), now());
}
for (const which of ["root", "other"]) {
  const P = await page({ hash: (D) => `c=${ONE}&t=${D[which].id}` }), { D, $ } = P;
  await until(() => P.thread().includes(D[which].body));
  check(`loaded again with ${which === "root" ? "a thread" : "one nobody has answered"} open: its message is marked`, [...$("messages").querySelectorAll(".open")].map((li) => li.dataset.id).join() === D[which].id && P.li(D[which], P.box("messages")).matches(".root"));
}
{
  const P = await page({ wide: false }), { D, S, $, w } = P;
  await P.open(D.root);
  check("on a phone it lies over the channel, which can't be reached meanwhile", $("channel").inert && $("sidebar").inert && !$("thread").hidden && w.document.activeElement !== $("body"));
  await P.arrive(D.say(ONE, 80, "under it"));
  check("what comes in the channel is there, under it", S.messages.at(-1).body === "under it" && P.thread().includes("answer two"));
  P.fire(w.document, "visibilitychange"); await wait(100);
  $("thread-close").click(); await wait(100);
  check("closed, the channel is there again", !$("channel").inert && !$("sidebar").inert && $("thread").hidden && P.channel().includes("under it"));
}
{ // A line above what is new is only there when the channel did not count as read under the thread.
  const P = await page({ wide: false }), { D, S, w } = P;
  const line = async (over) => {
    await P.openChannel(ONE); await wait(100);
    if (over) await P.open(D.root);
    const m = D.say(ONE, over ? 91 : 90, `new ${over}`);
    await P.arrive(m); P.fire(w.document, "visibilitychange"); await wait(50);
    await P.openChannel(TWO); await wait(100); await P.openChannel(ONE); await wait(300);
    return [...P.$("messages").children].some((li) => li.matches(".unread") && [...P.$("messages").children].indexOf(li) < [...P.$("messages").children].indexOf(P.li(m)));
  };
  check("seen in the channel, a message is read", !await line(false) && S.channelId === ONE);
  check("come under a thread that lay over it, it is not", await line(true));
}
{ // On a phone a notification names the channel that is open already, with a thread over it.
  const P = await page({ wide: false }), { D, S, $ } = P, forMe = { mentioned_people: [{ id: U }] };
  await P.open(D.root);
  await P.arrive(D.say(ONE, 80, "come here", { thread_root_id: D.root.id, ...forMe }));
  await P.goToNews(ONE); await wait(100);
  check("the news was in the open thread, and read by now: it stays", P.pane()?.thread === D.root.id && !$("thread").hidden);
  await P.arrive(D.say(ONE, 81, "not for anyone"));
  await P.goToNews(ONE); await wait(100);
  check("something in the channel that calls nobody: it stays too", P.pane()?.thread === D.root.id);
  await P.arrive(D.say(ONE, 82, "first there", forMe)); await P.arrive(D.say(ONE, 83, "then here", { thread_root_id: D.root.id, ...forMe }));
  await P.goToNews(ONE); await wait(100);
  check("one in the channel and then one in the open thread: the latest counts, so it stays", P.pane()?.thread === D.root.id && P.thread().includes("then here"));
  await P.arrive(D.say(ONE, 84, "and there", forMe));
  await P.goToNews(ONE); await wait(100);
  check("the news is in the channel under it: the thread closes, and it can be seen", !P.pane() && $("thread").hidden && !$("channel").inert && P.channel().includes("and there"), P.pane()?.thread);
  await P.open(D.root); await P.goToNews(ONE); await wait(100);
  check("seen there: the next time it does not close a thread again", P.pane()?.thread === D.root.id);
}
{
  const P = await page(), { D, S } = P;
  await P.open(D.root); await P.arrive(D.say(ONE, 80, "wide", { mentioned_people: [{ id: U }] }));
  await P.goToNews(ONE); await wait(100);
  check("beside the channel it hides nothing, and stays", P.pane()?.thread === D.root.id);
}
// What they do while it is still being looked up counts more than the notification. slow: the answers wait until go().
const slow = (D) => { const real = D.rpc.channel_threads; let go, held = 0; const until = new Promise((r) => { go = r; }); D.rpc.channel_threads = async (x) => { held++; await until; return real(x); }; return { go, held: () => held }; };
for (const wide of [true, false]) {
  const on = wide ? "" : " (phone)", news = async (P) => { await P.arrive(P.D.say(ONE, 80, "come here", { thread_root_id: P.D.root.id, mentioned_people: [{ id: U }] })); const gate = slow(P.D), done = P.goToNews(ONE); await until(gate.held); return async () => { gate.go(); await done; await wait(100); }; };
  const opens = async (what, before, meanwhile, ok) => {
    const P = await page({ wide, touch: !wide }); await before(P);
    const answer = await news(P); await meanwhile(P); await answer();
    check(what + on, ok(P), [P.pane()?.thread, P.w.document.activeElement?.id, P.$("body").value, P.D.inserts]);
  };
  const box = (P) => P.$("body"), none = () => {}, stays = (P) => !P.pane() && P.w.document.activeElement === box(P);
  await opens("a slow answer, and nothing done meanwhile: the thread opens", none, none, (P) => P.pane()?.thread === P.D.root.id);
  await opens("a draft that was there and is not touched does not hold it up", (P) => P.type(box(P), "from before"), none, (P) => P.pane()?.thread === P.D.root.id && box(P).value === "from before");
  await opens("they write in the channel meanwhile: no thread opens, and the keyboard stays", none, (P) => P.type(box(P), "hello wo"), (P) => stays(P) && box(P).value === "hello wo");
  await opens("they go on with a draft: the same", (P) => P.type(box(P), "from"), (P) => P.type(box(P), "from before"), stays);
  await opens("written and sent already: the same", (P) => box(P).focus(), async (P) => { P.type(box(P), "hello"); P.fire(P.$("composer"), "submit"); await wait(50); }, (P) => stays(P) && box(P).value === "" && P.D.inserts[0]?.body === "hello" && !P.D.inserts[0].thread_root_id);
  await opens("they only went into the box: the same", none, (P) => box(P).focus(), stays);
  await opens("they opened another thread meanwhile: that one stays", none, (P) => { P.openThread(P.D.other.id); }, (P) => P.pane()?.thread === P.D.other.id);
  await opens("they opened one and closed it again: none opens", none, (P) => { P.openThread(P.D.other.id); P.$("thread-close").click(); }, (P) => !P.pane());
}
{ // The box can be used while the channel itself is still being read.
  const P = await page({ hash: `c=${TWO}` }), { D, S, $, w } = P;
  D.T.messages.push(D.say(ONE, 80, "come here", { thread_root_id: D.root.id, mentioned_people: [{ id: U }] }));
  for (const link of ["told", `t=${D.root.id}`]) {
    await P.openChannel(TWO); await wait(50);
    const real = D.rpc.channel_threads, gate = slow(D);
    w.location.hash = `#c=${ONE}&${link}`; await until(() => S.channelId === ONE && gate.held());
    P.type($("body"), "hello wo"); gate.go(); await wait(300); D.rpc.channel_threads = real;
    check(`${link === "told" ? "a notification of" : "a link to a thread in"} another channel, and they write before it is read: no thread opens`, !P.pane() && $("body").value === "hello wo" && w.document.activeElement === $("body") && w.location.hash === `#c=${ONE}`, [P.pane()?.thread, w.location.hash]);
    P.type($("body"), ""); $("body").blur();
  }
}
for (const link of ["told", "t="]) { // The same when the page has only just been loaded with that address.
  let gate, wrote = false;
  const P = await page({ hash: (D) => `c=${ONE}&${link === "told" ? link : link + D.root.id}`, before: (D) => {
    D.T.messages.push(D.say(ONE, 80, "come here", { thread_root_id: D.root.id, mentioned_people: [{ id: U }] }));
    gate = slow(D);
    until(gate.held).then(() => { const box = document.getElementById("body"); box.focus(); box.value = "hello wo"; box.dispatchEvent(new window.Event("input", { bubbles: true })); wrote = !document.getElementById("app").hidden; gate.go(); });
  } }), { $, w } = P;
  await wait(300);
  check(`${link === "told" ? "a notification" : "a link to a thread"} that loads the page, and they write before it is read: no thread opens`, wrote && !P.pane() && $("body").value === "hello wo" && w.document.activeElement === $("body") && w.location.hash === `#c=${ONE}`, [wrote, P.pane()?.thread, w.location.hash]);
}
{ // The first answer is an error, so whether there are threads is not known yet.
  const down = () => ({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } });
  const load = async (more = {}) => { let real; const P = await page({ hash: (D) => `c=${ONE}&t=${D.root.id}`, ...more, before: (D) => { real = D.rpc.channel_threads; D.rpc.channel_threads = down; } }); await P.readNow(); return Object.assign(P, { up: async (f = real) => { P.D.rpc.channel_threads = f; await P.readNow(); await wait(100); } }); };
  console.error = () => {};
  let P = await load(), link = `#c=${ONE}&t=${P.D.root.id}`;
  check("a link to a thread, and the first read of threads fails: the address keeps it", !P.pane() && P.S.threadsOn === undefined && P.channel().includes("in the channel") && P.w.location.hash === link, P.w.location.hash);
  await P.up();
  check("the next read that works opens it", P.pane()?.thread === P.D.root.id && P.thread().includes("answer two") && P.w.location.hash === link, [P.pane()?.thread, P.w.location.hash]);
  P.$("thread-close").click(); await wait(100); await P.readNow(); await wait(50);
  check("once: closed, it stays closed", !P.pane() && P.w.location.hash === `#c=${ONE}`, P.w.location.hash);
  P = await load(); await P.up(() => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }));
  check("the next one says that there are none: only then the thread goes from the address", !P.pane() && P.S.threadsOn === false && P.w.location.hash === `#c=${ONE}`, P.w.location.hash);
  P = await load(); P.type(P.$("body"), "hello wo"); await P.up();
  check("they write meanwhile: it does not open any more", !P.pane() && P.w.document.activeElement === P.$("body") && P.w.location.hash === `#c=${ONE}`, [P.pane()?.thread, P.w.location.hash]);
  P = await load(); await P.openChannel(TWO); await wait(50); const away = P.w.location.hash; await P.up();
  check("nor when they went to another channel", away === `#c=${TWO}` && P.S.channelId === TWO && !P.pane() && P.w.location.hash === away, [away, P.w.location.hash]);
  P = await load({ wide: false, touch: true }); P.$("menu").click(); await P.up();
  check("they opened the side bar of a phone meanwhile: it stays, and no thread comes over it", !P.pane() && P.w.document.body.matches(".menu-open") && P.w.location.hash === `#c=${ONE}`, [P.pane()?.thread, P.w.document.body.className]);
  P = await load(); P.$("channel-gear").click(); await wait(50); const sheet = P.$("channel-sheet").open; await P.up();
  check("or the settings of the channel: no thread opens under them", sheet && P.$("channel-sheet").open && !P.pane() && P.w.location.hash === `#c=${ONE}`, [sheet, P.pane()?.thread, P.w.location.hash]);
  for (const wide of [true, false]) {
    P = await load({ wide }); if (!wide) { P.D.T.channel_members = P.D.T.channel_members.filter((m) => m.agent_id !== "a2"); await P.readNow(); } // so that there is a bot to add, on a page of its own
    P.$("channel-gear").click(); await wait(50); if (!wide) { P.$("channel-bots").querySelector('button[data-row="add"]').click(); await wait(50); }
    const steps = P.w.history.state?.room; await P.up();
    const at = []; for (let i = 0; i < steps; i++) { P.w.history.back(); await wait(150); at.push(P.pane()?.thread ?? P.w.location.hash); }
    check(`and none when Back closes them${wide ? "" : " page by page (phone)"}`, steps === (wide ? 1 : 2) && !P.$("channel-sheet").open && at.every((x) => x === `#c=${ONE}`), [steps, P.$("channel-sheet").open, at]);
  }
  P = await load(); await P.up(); P.$("thread-close").click(); await wait(100); P.$("channel-gear").click(); await wait(50); P.w.location.hash = `#c=${ONE}&t=${P.D.other.id}`; await until(() => P.pane()); await wait(100);
  check("a link that is followed with the settings open still opens its thread", !P.$("channel-sheet").open && P.pane()?.thread === P.D.other.id, [P.$("channel-sheet").open, P.pane()?.thread, P.w.location.hash]);
  P = await load(); P.$("channels").querySelector(`[data-id="${ONE}"]`).click(); await wait(50); const chosen = P.w.location.hash; await P.up();
  check("or chose the same channel in the list: they want the channel", chosen === `#c=${ONE}` && !P.pane() && P.w.location.hash === chosen, [chosen, P.pane()?.thread]);
  P = await load({ hash: `c=${TWO}` }); const trip = () => P.li(P.D.T.messages.find((m) => m.body === "a trip")), dull = !trip().matches(".opens"); await P.up();
  check("a channel without threads: its messages can be pressed as soon as that is known", dull && P.S.threadsOn && trip().matches(".opens"), [dull, trip().className]);
  P = await load(); P.S.refreshedAt = 0; P.tick(); await wait(500); // everything is read once more, and threads fail again
  const twice = P.D.rpcs.filter(([fn]) => fn === "channel_threads").length, now = Date.now;
  Date.now = () => now() + 16000; P.tick(); await wait(500);
  const asked = P.D.rpcs.filter(([fn]) => fn === "channel_threads").length; Date.now = now;
  check("it fails twice: asked again after 15 seconds all the same, not after a minute", !P.S.downSince && P.S.threadsOn === undefined && asked > twice, [P.S.downSince, twice, asked]);
  P = await load({ hash: `c=${ONE}` }); P.S.refreshedAt = now(); P.w.location.hash = link; await wait(100);
  const before = P.D.rpcs.filter(([fn]) => fn === "channel_threads").length;
  Date.now = () => now() + 16000; P.tick(); await wait(500);
  const after = P.D.rpcs.filter(([fn]) => fn === "channel_threads").length; Date.now = now;
  check("a link followed on a page that does not know yet: asked after 15 seconds too", P.w.location.hash === link && !P.S.downSince && after > before, [P.w.location.hash, before, after]);
  P = await load(); await P.openChannel(TWO); await wait(50); await P.openChannel(ONE); await wait(50); const back = P.w.location.hash; await P.up();
  check("nor when they went there and came back", back === `#c=${ONE}` && P.S.channelId === ONE && !P.pane() && P.w.location.hash === back, [back, P.pane()?.thread]);
  P = await page({ before: (D) => { D.rpc.channel_threads = down; }, hash: (D) => `c=${LOCKED}&t=${D.root.id}` }); const at = P.S.refreshedAt;
  check("a link to a thread in a 🔒 channel: nothing is waited for", P.S.channelId === LOCKED && P.S.threadsOn === undefined && !P.pane() && P.w.location.hash === `#c=${LOCKED}` && Date.now() - at < 40000, [P.w.location.hash, Date.now() - at]);
  console.error = consoleError;
}
// A file has its own step in the history. Under it the address may name a thread that is not waited for any more.
for (const wide of [true, false]) {
  const on = wide ? "" : " (phone)"; let real;
  const load = async () => {
    const P = await page({ wide, hash: (D) => `c=${ONE}&t=${D.root.id}`, before: (D) => { real = D.rpc.channel_threads; D.rpc.channel_threads = () => ({ data: null, error: { code: "57014", message: "timeout" } }); D.T.messages.push(D.say(ONE, 13, "a picture", { attachments: [{ path: "x/a.png", name: "a.png", mime: "image/png", size: 3 }] })); } });
    const picture = () => P.$("messages").querySelector(".attachments img"), viewer = P.$("viewer");
    await P.readNow(); await until(picture); picture().click(); await wait(50);
    return Object.assign(P, { viewer, picture, back: async () => { P.w.history.back(); await wait(150); }, up: async () => { P.D.rpc.channel_threads = real; await P.readNow(); await wait(100); } });
  };
  const at = (P) => [P.viewer.open, P.pane()?.thread, P.S.channelId, P.w.location.hash];
  console.error = () => {};
  let P = await load(); const shown = P.viewer.open, link = P.w.location.hash; await P.up(); const over = at(P); await P.back();
  check(`they opened a file while a thread was waited for: Back closes the file, and no thread opens${on}`, shown && link.includes("&t=") && over[0] && !over[1] && !P.viewer.open && !P.pane() && P.w.location.hash === `#c=${ONE}`, [over, at(P)]);
  P = await load(); await P.back(); const kept = P.w.location.hash;
  check(`Back while it is still waited for: the address keeps the thread${on}`, !P.viewer.open && kept === link, at(P));
  P = await load(); await P.up(); P.w.location.hash = `#c=${ONE}&t=${P.D.other.id}`; await until(() => P.pane()); await wait(100);
  check(`a link that is followed with a file open still opens its thread${on}`, !P.viewer.open && P.pane()?.thread === P.D.other.id, at(P));
  P = await load(); await P.up(); await P.back(); P.w.location.hash = `#c=${TWO}`; await until(() => P.S.channelId === TWO); await wait(100); await P.back();
  check(`with no file open, Back from a link goes to the channel before it${on}`, P.S.channelId === ONE && P.w.location.hash === `#c=${ONE}`, at(P));
  if (wide) {
    P = await load(); P.$("channel-gear").click(); await wait(50); await P.up(); await P.back(); const file = [P.$("channel-sheet").open, ...at(P)]; await P.back();
    check("the settings over a file beside the channel: Back closes one, then the other, and no thread opens", !file[0] && file[1] && !file[2] && file[4] === `#c=${ONE}` && !P.viewer.open && !P.pane() && P.w.location.hash === `#c=${ONE}`, [file, at(P)]);
  }
  P = await load(); await P.up(); await P.back(); await P.open(P.D.root); P.picture().click(); await wait(50); await P.back();
  check(`a file over an open thread: Back closes only the file${on}`, !P.viewer.open && P.pane()?.thread === P.D.root.id && P.w.location.hash === link, at(P));
  console.error = consoleError;
}
// Another workspace loads the page again. What is open here has steps in the history, and under them is a channel of this one.
{
  const load = async (wide = true) => {
    const loads = []; console.error = (e) => { if (/Not implemented: navigation/.test(e)) loads.push([location.hash, history.state]); };
    const P = await page({ wide, before: (D) => {
      D.rpc.my_workspaces = () => ({ data: { workspaces: [{ id: WS, name: "W", mine: true }, { id: "ws2", name: "Other", mine: false }] }, error: null });
      D.T.messages.push(D.say(ONE, 13, "a picture", { attachments: [{ path: "x/a.png", name: "a.png", mime: "image/png", size: 3 }] }));
    } });
    const other = () => P.$("ws-menu").querySelector('[data-key="ws2"]'), picture = () => P.$("messages").querySelector(".attachments img");
    await until(picture);
    return Object.assign(P, { loads, view: () => picture().click(), go: async () => { P.$("ws-name").click(); await until(other); other().click(); await until(() => loads.length); await wait(150); }, back: async () => { P.w.history.back(); await wait(150); } });
  };
  for (const wide of [true, false]) for (const [what, open, state] of [
    ["nothing open", () => {}, null],
    ["a thread open", (P) => P.open(P.D.root), { thread: 1 }],
    ["a file open", (P) => P.view(), { viewer: 1 }],
    ["the settings open", (P) => P.$("channel-gear").click(), { under: 1, room: 1 }],
    ["a file over a thread", async (P) => { await P.open(P.D.root); P.view(); }, { thread: 1, viewer: 1 }],
    ["the settings over a thread", async (P) => { if (!wide) { P.D.T.channel_members = P.D.T.channel_members.filter((m) => m.agent_id !== "a2"); await P.readNow(); } await P.open(P.D.root); P.$("channel-gear").click(); if (!wide) { await wait(50); P.$("channel-bots").querySelector('button[data-row="add"]').click(); } }, { thread: 1, under: 1, room: 1 }],
  ]) {
    const P = await load(wide); await open(P); await wait(50);
    const was = P.w.history.state && Object.keys(P.w.history.state).sort().join(), first = P.w.history.length === 1;
    await P.go(); const { loads } = P, at = P.w.location.hash; await P.back();
    check(`another workspace, with ${what}: loaded once, and Back finds no channel of this one${wide ? "" : " (phone)"}`, was === (state && Object.keys(state).sort().join()) && loads.length === 1 && loads[0][0] === "" && loads[0][1] === null && at === "" && P.w.location.hash === "" && first === !state, [was, loads, at, P.w.location.hash]);
  }
  let P = await load(); const link = `#c=${ONE}&t=${P.D.root.id}`; await P.open(P.D.root);
  P.D.T.channels.push({ ...P.D.T.channels[0], id: id(9), workspace_id: "ws2" }); P.w.location.hash = `#c=${id(9)}`; await until(() => P.loads.length); await wait(150);
  const there = P.w.location.hash; await P.back();
  check("a link to another workspace, with a thread open: Back goes to where it was followed", P.loads.length === 1 && P.loads[0][0] === `#c=${id(9)}` && there === `#c=${id(9)}` && P.w.location.hash === link, [P.loads, there, P.w.location.hash]);
  P = await load(); await P.open(P.D.root); P.D.T.channels.push({ ...P.D.T.channels[0], id: id(9), workspace_id: "ws2" });
  P.openAgain("ws2", undefined, id(9)); await until(() => P.loads.length); await wait(400);
  check("a notification from another workspace, with a thread open: loaded once, at its channel, and that is not looked for here", P.loads.length === 1 && P.loads[0][0] === `#c=${id(9)}` && P.w.location.hash === `#c=${id(9)}`, [P.loads, P.w.location.hash]);
  for (const [what, open, shut] of [["thread", (P) => P.open(P.D.root), "thread-close"], ["file", (P) => P.view(), "viewer-close"], ["window with the settings", (P) => P.$("channel-gear").click(), "channel-sheet"]]) {
    P = await load(); await open(P); await wait(50);
    let backs = 0; const { history } = P.w, back = history.back.bind(history), go = history.go.bind(history);
    history.back = () => { backs++; back(); }; history.go = (n) => { backs++; go(n); };
    if (shut === "channel-sheet") P.$(shut).close(); else P.$(shut).click();
    P.openAgain("ws2"); await until(() => P.loads.length); await wait(150);
    check(`a ${what} that is just closing: its step is not taken out twice`, backs === 1 && P.loads.length === 1, [backs, P.loads]);
  }
}
{ // The channel itself can't be read when a link to a thread in it, or a notification of it, is followed: later, when it can.
  const lost = { message: "Failed to fetch" }, box = (P) => P.$("body");
  const noChannel = (D) => { D.fail = (a) => (a.table === "messages" && a.by.channel_id === `eq ${ONE}` ? lost : null); };
  const up = async (P) => { P.D.fail = () => null; await P.readNow(); await wait(150); };
  const called = (D) => { D.T.messages.push(D.say(ONE, 80, "come here", { thread_root_id: D.root.id, mentioned_people: [{ id: U }] })); };
  console.error = () => {};
  for (const told of [false, true]) {
    const what = told ? "a notification" : "a link to a thread", named = (D) => `c=${ONE}&${told ? "told" : `t=${D.root.id}`}`;
    const follow = async (more = {}, meanwhile = () => {}) => {
      const P = await page({ hash: `c=${TWO}`, before: called, ...more }); noChannel(P.D);
      const { fail } = P.D; let first = true; P.D.fail = (a) => { const e = fail(a); if (e && first) { first = false; meanwhile(P); } return e; }; // while it is being read
      P.w.location.hash = named(P.D); await until(() => P.S.stale); await wait(50);
      return P;
    };
    const waits = (P) => !P.pane() && P.S.stale && P.w.location.hash === `#${named(P.D)}`, opened = (P) => P.pane()?.thread === P.D.root.id && P.w.location.hash === `#c=${ONE}&t=${P.D.root.id}`;
    const none = (P) => !P.pane() && P.w.location.hash === `#c=${ONE}`, at = (P) => [P.pane()?.thread, P.S.stale, P.w.location.hash];
    let P = await page({ hash: named, before: (D) => { called(D); noChannel(D); } }); await until(() => P.S.stale);
    check(`${what} loads the page, and the channel can't be read: the address keeps it`, waits(P), at(P));
    await up(P); check("and the thread opens when it can", opened(P), at(P));
    P = await follow();
    check(`${what} of another channel, which can't be read: the address keeps it`, waits(P), at(P));
    await P.readNow(); check("still so when it fails again", waits(P), at(P));
    await up(P); check("then the thread opens", opened(P), at(P));
    P.$("thread-close").click(); await wait(100); await P.readNow(); await wait(100);
    check("once: closed, it stays closed", none(P), at(P));
    P = await follow(); P.D.fail = () => null; P.$("messages").querySelector("button.primary").click(); await until(() => P.pane()); await wait(100);
    check("also when they press Try again", opened(P), at(P));
    P = await follow(); P.type(box(P), "hello wo"); await up(P);
    check("they write meanwhile: no thread, and it goes from the address", none(P) && P.w.document.activeElement === box(P), at(P));
    P = await follow({}, (P) => P.type(box(P), "hello wo"));
    check("they wrote before the read failed: nothing is waited for", P.S.stale && none(P), at(P));
    P = await follow(); P.$("channels").querySelector(`[data-id="${ONE}"]`).click(); await wait(50); const chosen = none(P); await up(P);
    check("they choose the channel in the list: no thread", chosen && none(P), at(P));
    P = await follow({}, (P) => P.$("channels").querySelector(`[data-id="${ONE}"]`).click()); const early = none(P); await up(P);
    check("or did before the read failed", early && none(P), at(P));
    P = await follow(); await P.openChannel(TWO); await wait(50); const away = P.w.location.hash; await up(P); await P.openChannel(ONE); await wait(150);
    check("they went to another channel: none, there or back here", away === `#c=${TWO}` && none(P), [away, ...at(P)]);
    P = await follow(); P.D.T.channels = P.D.T.channels.filter((c) => c.id === TWO); P.D.fail = () => null; P.S.refreshedAt = 0; P.tick(); await until(() => P.S.shown === TWO); await wait(100);
    check("the channel is gone meanwhile: nothing opens in the one that shows instead", P.S.channelId === TWO && !P.pane() && P.w.location.hash === `#c=${TWO}`, at(P));
    // It was open before: what is known of it shows, and may be old.
    P = await page({ before: called }); await P.openChannel(TWO); await wait(50); noChannel(P.D); P.w.location.hash = named(P.D); await until(() => P.S.channelId === ONE && P.S.stale); await wait(50);
    const old = waits(P) && P.channel().includes("in the channel"); await up(P);
    check(`${what} of a channel that was open before: the same`, old && opened(P), at(P));
    P = await page({ hash: `c=${TWO}` }); P.D.fail = (a) => (a.table === "messages" && a.by.channel_id === `eq ${LOCKED}` ? lost : null); const from = P.D.rpcs.length;
    P.w.location.hash = named(P.D).replace(ONE, LOCKED); await until(() => P.S.channelId === LOCKED && P.S.stale); await wait(50); const sealed = P.w.location.hash; await up(P);
    check(`${what} of a 🔒 channel: nothing is waited for or asked`, sealed === `#c=${LOCKED}` && P.w.location.hash === sealed && !P.pane() && !P.D.rpcs.slice(from).some(([fn]) => fn === "channel_threads"), [sealed, P.w.location.hash]);
    P = await follow({ before: (D) => { D.rpc.channel_threads = () => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }); } });
    check(`${what}, and the database has no threads: nothing is waited for`, P.S.threadsOn === false && P.S.stale && none(P), at(P));
  }
  { // Two links quickly after each other: the later one counts, also when the read of the first fails after that.
    const P = await page({ hash: `c=${TWO}`, before: (D) => { D.rpc.channel_threads = () => ({ data: null, error: lost }); } }), { D } = P, real = D.fail; noChannel(D);
    const follow = (m) => { P.w.history.replaceState(null, "", `#c=${ONE}&t=${m.id}`); P.w.dispatchEvent(new P.w.Event("hashchange")); };
    follow(D.root); const reads = P.S.channelId === ONE && !P.S.stale; follow(D.other); await until(() => P.S.stale); await wait(50); D.fail = real;
    check("two links: the later one is waited for", reads && P.w.location.hash === `#c=${ONE}&t=${D.other.id}`, P.w.location.hash);
  }
  { // The channel is new here and is looked up. They get into it themselves before that fails.
    const P = await page({ before: (D) => { D.all = D.T.channels; D.T.channels = D.all.filter((c) => c.id !== ONE); } }), { D } = P; let own;
    D.fail = (a) => { if (a.table !== "channels" || a.by.id !== `eq ${ONE}`) return null; D.T.channels = D.all; P.S.channels.push(D.all.find((c) => c.id === ONE)); own = P.openChannel(ONE); return lost; };
    P.w.location.hash = `c=${ONE}&t=${D.root.id}`; await until(() => own); await own; await wait(100);
    check("they opened the channel before it was found: the link that failed opens nothing in it", P.S.channelId === ONE && !P.pane() && P.w.location.hash === `#c=${ONE}`, [P.S.channelId, P.pane()?.thread, P.w.location.hash]);
  }
  // A thread they open from its row on what is still shown does not wait.
  { const P = await page(); await P.openChannel(TWO); await wait(50); noChannel(P.D); await P.openChannel(ONE).catch(() => {}); P.row(P.D.root).click(); await wait(50);
    check("a thread that is pressed in a channel that can't be read opens at once", P.S.stale && P.pane()?.thread === P.D.root.id, P.pane()?.thread); }
  console.error = consoleError;
}
{ // A notification, and only what is asked for its thread fails.
  const lost = { message: "Failed to fetch" }, told = `#c=${ONE}&told`, plain = `#c=${ONE}`;
  const called = (D) => { D.T.messages.push(D.say(ONE, 80, "come here", { thread_root_id: D.root.id, mentioned_people: [{ id: U }] })); };
  const looks = (P) => P.D.asked.filter((a) => a.by.thread_root_id === "not null").length, noLook = (D) => { D.fail = (a) => (a.by.thread_root_id === "not null" ? lost : null); };
  const at = (P) => [P.pane()?.thread, P.w.location.hash, looks(P)];
  const load = async (more = {}) => { let real; const P = await page({ hash: told.slice(1), before: (D) => { called(D); real = D.rpc.channel_threads; D.rpc.channel_threads = () => ({ data: null, error: lost }); }, ...more }); return Object.assign(P, { up: async (f = real) => { P.D.rpc.channel_threads = f; await P.readNow(); await wait(150); } }); };
  console.error = () => {};
  let P = await load();
  check("a notification, and whether there are threads is not known: the address keeps it, nothing is looked for", !P.pane() && P.S.threadsOn === undefined && P.w.location.hash === told && !looks(P), at(P));
  await P.up(); const once = looks(P); await P.readNow(); await wait(150);
  check("the next read that works looks once, and opens its thread", P.pane()?.thread === P.D.root.id && once === 1 && looks(P) === 1, at(P));
  P = await load(); await P.up(() => ({ data: null, error: { code: "PGRST202", message: "Could not find the function" } }));
  check("there are none: nothing is looked for, and it goes from the address", !P.pane() && !looks(P) && P.w.location.hash === plain, at(P));
  P = await load(); P.type(P.$("body"), "hello wo"); await P.up();
  check("they write meanwhile: the same", !P.pane() && !looks(P) && P.w.location.hash === plain, at(P));
  P = await load({ before: (D) => { called(D); noLook(D); } });
  check("the look for its thread fails: the address keeps it", !P.pane() && P.S.threadsOn && looks(P) > 0 && P.w.location.hash === told && Date.now() - P.S.refreshedAt >= 45000, at(P));
  P.D.fail = () => null; await P.readNow(); await wait(150);
  check("and it is looked for again with the next read", P.pane()?.thread === P.D.root.id, at(P));
  P = await load({ before: (D) => { called(D); noLook(D); } }); await P.goTo(structuredClone(P.D.T.messages.find((m) => m.body === "answer one"))); await wait(50); P.w.history.back(); await wait(200);
  check("they open a thread meanwhile: Back closes it, as ever", !P.pane() && P.w.location.hash === plain, at(P));
  P = await page({ hash: `c=${TWO}`, before: called }); { let fails; P.D.fail = (a) => (a.by.thread_root_id === "not null" ? (fails = true, lost) : null); const looking = P.goToNews(TWO); await P.openChannel(ONE); await looking; await wait(50);
    check("the look fails when they are in another channel by now: nothing is waited for there", fails && P.w.location.hash === plain, at(P)); }
  P = await page({ before: called }); P.D.fail = (a) => { if (a.by.thread_root_id !== "not null") return null; P.S.session = null; return lost; }; await P.goToNews(ONE);
  check("or they signed out: the address is left alone", P.w.location.hash === plain, at(P));
  P = await page({ before: called }); await P.open(P.D.other); noLook(P.D); await P.goToNews(ONE); const beside = P.w.location.hash; P.D.fail = () => null; await P.readNow(); await wait(150);
  check("the look fails beside an open thread: the address has that one, until the other opens", beside === `${plain}&t=${P.D.other.id}` && P.pane()?.thread === P.D.root.id, [beside, ...at(P)]);
  P = await page({ hash: `c=${TWO}`, before: called }); await P.goToNews(ONE);
  check("they are in another channel already: nothing is looked for", !looks(P) && P.w.location.hash === `#c=${TWO}`, at(P));
  // The page is open at that channel, further up in it.
  P = await page({ before: called }); P.S.at = P.D.root.created_at; P.D.fail = (a) => (a.table === "messages" ? lost : null); const go = P.w.location.hash; P.goToChannel(ONE); await wait(100);
  const held = P.w.location.hash; P.D.fail = () => null; await P.readNow(); await wait(150);
  check("a notification of the open channel, and its latest messages can't be read: its thread opens later", go === plain && held === told && P.pane()?.thread === P.D.root.id, [held, ...at(P)]);
  console.error = consoleError;
}
{ // Which day it is of is named in a thread as in the channel, also today.
  const P = await page(); await P.openThread(P.D.root.id); await wait(100);
  const list = P.pane().$("messages"), last = P.D.T.messages.filter((m) => m.thread_root_id === P.D.root.id).at(-1), day = (m) => new Date(m.created_at).toDateString(), names = [...list.querySelectorAll(".day")].map((n) => n.textContent);
  check("a thread begins with its day, once for each day in it", list.firstElementChild.matches(".day") && names.length === new Set([P.D.root, last].map(day)).size && names.at(-1) === (day(last) === new Date().toDateString() ? "Today" : "Yesterday"), names);
}
{ // Two at once: the last one that was pressed counts.
  const P = await page(), { D, S } = P, at = (body) => structuredClone(D.T.messages.find((m) => m.body === body));
  await P.openChannel(TWO); await wait(50);
  await Promise.all([P.goTo(at("answer one")), P.goTo(at("in the channel"))]); await wait(100);
  check("a message in a thread, then one of the channel: only the channel is opened", S.channelId === ONE && !P.pane(), P.pane()?.thread);
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
