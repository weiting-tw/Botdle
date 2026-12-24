// Pasting and dragging files into the conversation, and the "paste image"
// button on a phone. web/app.js with a mocked Supabase client.
// jsdom has no DataTransfer, clipboard or layout, so they are small fakes that
// behave as browsers do. What this can't prove: that real browsers put those
// types and names on a clipboard or a drag; that reading the clipboard is
// allowed; that Chromium doesn't open a file dropped on a preview frame; how
// the overlay looks (contrast, motion, long names, no flicker on screen);
// whether a phone brings up its keyboard. CSS is only read as text.
//   cd web/tests && npm install jsdom@25 && node paste-drop.test.mjs
// WEB_DIR tests another copy of web/.
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
process.env.TZ = "Asia/Taipei"; // file names use local time, which must not be UTC here
// The page is opened once per kind of device: "" a computer, "touch" a phone
// that lets the page read the clipboard, "noread" one that doesn't.
const DEVICE = process.env.PASTE_DROP_DEVICE ?? "", touchy = DEVICE !== "";
const self = fileURLToPath(import.meta.url);
const dir = (process.env.WEB_DIR || path.join(path.dirname(self), "..")) + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-paste-"));
const read = (f) => fs.readFileSync(dir + f, "utf8");
const html = read("index.html").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true, virtualConsole: new VirtualConsole() }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "Element", "HTMLElement", "HTMLInputElement", "HTMLTextAreaElement", "Event", "KeyboardEvent", "MouseEvent", "DOMParser"]) globalThis[k] = w[k];
globalThis.window = w;
globalThis.addEventListener = w.addEventListener.bind(w);
const clipboard = {};
let reads = 0;
if (DEVICE !== "noread") clipboard.read = () => { reads++; return clipboard.next(); };
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW", clipboard } });
Object.defineProperty(w.navigator, "clipboard", { configurable: true, value: clipboard });
Object.defineProperty(w.HTMLElement.prototype, "isContentEditable", { configurable: true, get() { const n = this.closest("[contenteditable]"); return !!n && n.getAttribute("contenteditable") !== "false"; } });
const $ = (id) => document.getElementById(id);
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail) => { results.push(!!ok); console.log(ok ? "ok  " : "FAIL", touchy ? `[${DEVICE}] ${name}` : name, ok ? "" : detail ?? ""); };

// A window with a size.
let width = 1400;
const height = 800;
const queries = new Map();
w.matchMedia = globalThis.matchMedia = (q) => {
  if (!queries.has(q)) {
    const [, side, px] = q.match(/(min|max)-width: (\d+)px/) ?? [];
    const m = { on: [], get matches() { return q.includes("hover: none") ? touchy : side === "min" ? width >= px : side === "max" ? width <= px : false; }, addEventListener: (_, f) => m.on.push(f) };
    queries.set(q, m);
  }
  return queries.get(q);
};
for (const [k, get] of [["innerWidth", () => width], ["innerHeight", () => height]]) {
  Object.defineProperty(w, k, { configurable: true, get });
  Object.defineProperty(globalThis, k, { configurable: true, get });
}
Object.defineProperty(document.documentElement, "clientWidth", { get: () => width });
Object.defineProperty(document.documentElement, "clientHeight", { get: () => height });
const resize = async (to) => {
  const was = [...queries.values()].map((m) => m.matches);
  width = to;
  [...queries.values()].forEach((m, i) => { if (m.matches !== was[i]) for (const f of m.on) f({ matches: m.matches }); });
  await wait();
};
// Dialogs as browsers do them.
const D = w.HTMLDialogElement.prototype, before = new WeakMap(), modal = new Set();
const open = (d, over) => {
  if (d.open) throw new Error("already open");
  before.set(d, document.activeElement); d.setAttribute("open", ""); if (over) modal.add(d);
  d.querySelector("button, input")?.focus();
};
D.show = function () { open(this, false); };
D.showModal = function () { open(this, true); };
D.close = function () {
  if (!this.open) return;
  const back = before.get(this), inside = this.contains(document.activeElement);
  this.removeAttribute("open");
  if (inside) document.activeElement.blur();
  if ((inside || modal.has(this)) && back?.isConnected) back.focus();
  modal.delete(this);
  setTimeout(() => this.dispatchEvent(new w.Event("close")));
};

const WS = "ws1", U = "u1", SIGN = "https://x.supabase.co/storage/v1/object/sign/attachments/";
const att = (name, mime) => ({ path: `ws1/ch1/${name}`, name, mime, size: 2048 });
const channels = [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "other", workspace_id: WS, hop_limit: 10 }];
const T = {
  channels: [...channels], agents: [{ id: "a1", handle: "scout", display_name: "Scout", workspace_id: WS }],
  connectors: [], channel_members: [],
  messages: [{ id: "first", workspace_id: WS, channel_id: "ch1", sender_kind: "agent", sender_agent_id: "a1", type: "text", body: "first", created_at: iso(90), hop: 1, meta: {}, attachments: [att("plan.txt", "text/plain"), att("doc.pdf", "application/pdf")] }],
  message_state_log: [], delivery_events: [], task_assignments: [], approvals: [], workspace_members: [{ workspace_id: WS, user_id: U, role: "owner" }],
};
const inserted = [], slots = [], uploaded = [];
let upload = null; // set: what the next upload waits for
function from(t) {
  const test = [], q = { then: (ok, no) => Promise.resolve({ data: structuredClone(T[t] ?? []).filter((r) => test.every((f) => f(r))), error: null }).then(ok, no) };
  for (const k of ["select", "gte", "gt", "lte", "order", "limit"]) q[k] = () => q;
  q.insert = (row) => { if (t === "messages") inserted.push(row); return q; };
  q.eq = (k, v) => { test.push((r) => !(k in r) || r[k] === v); return q; };
  q.in = (k, v) => { test.push((r) => !(k in r) || v.includes(r[k])); return q; };
  return q;
}
let authCb;
globalThis.__mock = { createClient: () => ({
  from, removeChannel: () => {}, auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
  storage: { from: () => ({ uploadToSignedUrl: async (p, token, blob) => { if (upload) return upload; uploaded.push({ path: p, type: blob.type, size: blob.size }); return { error: null }; } }) },
}) };
globalThis.fetch = async (url, opts) => {
  if (url.startsWith(SIGN)) return new Response("inside");
  const urls = Object.fromEntries(T.messages.flatMap((m) => m.attachments).map((a) => [a.path, `${SIGN}${a.path}?token=t`]));
  let reply = { workspace: { id: WS, name: "W", owner_id: U } };
  if (url.endsWith("/urls")) reply = { urls, expires_in: 3600 };
  else if (url.endsWith("/owner/attachments")) {
    const b = JSON.parse(opts.body), p = `ws1/ch1/${slots.push(b)}`;
    reply = { path: p, token: "t", attachment: { path: p, name: b.name, mime: b.mime, size: b.size } };
  }
  return { ok: true, json: async () => reply };
};
const src = read("app.js")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "(() => {})(");
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));
const signIn = async () => { authCb("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.com" } }); await wait(300); };
await signIn();
const words = {};
for (const l of ["zh-Hant", "en"]) words[l] = (await import(path.join(tmp, "locales", `${l}.js`))).default.text;
const say = (l, key, values) => words[l][key].replace(/\{(\w+)\}/g, (a, k) => values[k]);

// ---- fakes of what a browser hands to paste and drag events ----
const png = (name = "image.png", size = 8, type = "image/png") => ({ name, size, type });
const doc = (name, size = 8, type = "application/pdf") => ({ name, size, type });
const folder = (name) => ({ name, size: 4096, type: "", folder: true }); // macOS gives a folder a size
const fresh = (s) => new File([new Uint8Array(s.size).fill(7)], s.name, { type: s.type }); // a new File at every call
// spec: what is on it. "protected": during dragenter/over, names and data can't be read.
function transfer({ files = [], text, html: markup, uris, types, noItems } = {}, guarded = false) {
  const data = { "text/plain": text, "text/html": markup, "text/uri-list": uris };
  const strings = Object.entries(data).filter(([, v]) => v !== undefined);
  const state = { dead: false };
  const item = (kind, type, asFile, entry) => ({ kind, type, getAsFile: () => (state.dead || guarded ? null : asFile()), webkitGetAsEntry: () => (state.dead || guarded ? null : entry) });
  const items = [
    ...strings.map(([type]) => item("string", type, () => null, null)),
    ...files.map((s) => item("file", s.type, () => fresh(s), { isDirectory: !!s.folder, isFile: !s.folder, name: s.name })),
  ];
  const dt = {
    dropEffect: "copy", effectAllowed: "all",
    types: types ?? [...strings.map(([k]) => k), ...(files.length ? ["Files"] : [])],
    getData: (k) => (state.dead || guarded ? "" : data[k === "text" ? "text/plain" : k] ?? ""),
    setData() {}, setDragImage() {},
    get files() { return state.dead || guarded ? [] : files.map(fresh); },
    get items() { return noItems ? undefined : state.dead ? [] : items; },
  };
  return { dt, state };
}
// Gone once the handler has returned, as in a browser.
function fire(target, e, key, spec, guarded) {
  const { dt, state } = transfer(spec, guarded);
  Object.defineProperty(e, key, { value: dt });
  target.dispatchEvent(e);
  state.dead = true;
  e.dt = dt;
  return e;
}
const paste = async (spec, at, focus = true) => {
  const target = at ?? $("body");
  if (focus) { if (target === document.body) document.activeElement?.blur(); else target.focus(); }
  const e = fire(target, new w.Event("paste", { bubbles: true, cancelable: true }), "clipboardData", spec);
  await wait();
  return e;
};
const drag = (type, target, spec, { x = 600, y = 400, related = null } = {}) =>
  fire(target, new w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, relatedTarget: related }), "dataTransfer", spec, type !== "drop" && type !== "dragstart");
const over = (target, spec) => { drag("dragenter", target, spec); return drag("dragover", target, spec); };
const drop = async (target, spec) => { over(target, spec); const e = drag("drop", target, spec); await wait(); return e; };
const press = async (n) => { n?.focus(); n?.click(); await wait(); };
const key = async (k, more = {}) => { const e = new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...more }); (document.activeElement ?? document.body).dispatchEvent(e); await wait(); return e; };

// ---- what a person notices ----
const names = () => [...document.querySelectorAll("#attach-list .tile")].map((n) => n.title);
const list = () => names().join("|");
const overlay = () => { const n = $("drop-note"); return !!n && !n.hidden; };
const overlayText = () => $("drop-note")?.textContent.trim() ?? "(no #drop-note)";
const told = () => $("attach-said")?.textContent ?? "(no #attach-said)";
const toasted = () => ($("toast").hidden ? "" : $("toast").textContent);
const focus = () => document.activeElement?.id || document.activeElement?.tagName;
const setLang = async (l) => { const s = document.querySelector("select[data-lang]"); s.value = l; s.dispatchEvent(new w.Event("change", { bubbles: true })); await wait(); };
const pick = async (...specs) => {
  Object.defineProperty($("attach-input"), "files", { configurable: true, value: specs.map(fresh) });
  $("attach-input").dispatchEvent(new w.Event("change", { bubbles: true })); await wait();
};
async function reset() {
  document.dispatchEvent(new w.Event("dragend", { bubbles: true }));
  await key("Escape");
  for (const d of document.querySelectorAll("dialog[open]")) d.close();
  if (document.body.classList.contains("menu-open")) $("scrim").click();
  if (width !== 1400) await resize(1400);
  for (let x; (x = document.querySelector("#attach-list .x"));) x.click();
  $("toast").hidden = true; $("toast").textContent = "";
  if ($("attach-said")) $("attach-said").textContent = "";
  $("body").value = ""; document.activeElement?.blur();
  await wait();
}
const group = async (name, f) => {
  try { await reset(); await f(); } catch (e) { check(`${name}: ran to the end`, false, e.stack?.split("\n").slice(0, 3).join(" ")); }
};
// The same computer clock for a while: 2026-03-04 05:06:07 here.
// The time comes first, as a tile cuts the end off; a clash is numbered after it.
const dated = (ext = "png", n) => `050607-${n ? `${n}-` : ""}image-2026-03-04.${ext}`;
const frozen = async (f) => {
  const Real = Date;
  globalThis.Date = class extends Real {
    constructor(...a) { if (a.length) super(...a); else super(2026, 2, 4, 5, 6, 7); }
    static now() { return new Real(2026, 2, 4, 5, 6, 7).getTime(); }
  };
  try { return await f(); } finally { globalThis.Date = Real; }
};
// Pasted: attached under these names, with the browser's own paste stopped.
const attaches = async (what, spec, want) => {
  await reset(); $("body").value = "typed";
  const e = await frozen(() => paste(spec));
  check(`${what}: attached, and nothing is pasted as text`, list() === want && e.defaultPrevented && $("body").value === "typed", `${list()} prevented=${e.defaultPrevented}`);
};
const leaves = async (what, spec) => {
  await reset();
  const e = await paste(spec);
  check(`${what}: the paste is left alone, nothing attached`, !e.defaultPrevented && !names().length, `${list()} prevented=${e.defaultPrevented}`);
};
const cssRule = (selector) => [...read("style.css").matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => selector.test(m[1])).map((m) => m[2]).join(";");

// ======================================================================
if (!touchy) {
  await group("markup", async () => {
    const note = $("drop-note"), saidNode = $("attach-said"), button = $("paste-btn");
    check("#drop-note is in the conversation, hidden at rest and aria-hidden", note && $("channel").contains(note) && note.hidden && note.getAttribute("aria-hidden") === "true", note?.outerHTML);
    check("#drop-note never takes the pointer", /pointer-events:\s*none/.test(cssRule(/#drop-note/)));
    check("#attach-said is a status for screen readers only, in the conversation", saidNode && $("channel").contains(saidNode) && saidNode.getAttribute("role") === "status" && saidNode.classList.contains("sr") && saidNode.tagName === "P", saidNode?.outerHTML);
    check("a computer has no paste button", button && button.hidden, button?.outerHTML ?? "no #paste-btn");
    check("iframes let a file drag through", /pointer-events:\s*none/.test(cssRule(/body\.file-drag\s+iframe/)));
    check("a toast can have several lines", /white-space:\s*pre-line/.test(cssRule(/#toast/)));
    const versions = new Set(["index.html", "app.js", "i18n.js", "home.js", "phone.js", "about/index.html", "oauth/consent/index.html"].flatMap((f) => [...read(f).matchAll(/\.(?:js|css)\?v=(\d+)/g)].map((m) => +m[1])));
    check("every file carries one ?v=, raised from 54", versions.size === 1 && [...versions][0] > 54, [...versions].join());
    const zh = $("attach-btn").title;
    check("the paperclip's title says pasting and dragging work, with the limits (zh)", /貼上/.test(zh) && /拖/.test(zh) && ["10 MB", "50 MB", "25 MB"].every((s) => zh.includes(s)), zh);
    await setLang("en"); const en = $("attach-btn").title;
    check("the paperclip's title says pasting and dragging work, with the limits (en)", /paste/i.test(en) && /drag/i.test(en) && ["10 MB", "50 MB", "25 MB"].every((s) => en.includes(s)), en);
    check("the placeholder of the message box is unchanged", $("body").placeholder === words.en["body.placeholder"], $("body").placeholder);
    await setLang("zh-Hant");
  });

  await group("screenshot", async () => {
    $("body").value = "typed text"; $("body").focus(); $("body").setSelectionRange(3, 3);
    const e = await frozen(() => paste({ files: [png()] }));
    check("a screenshot is attached under a dated name", list() === `${dated()}`, list());
    check("a screenshot: the browser's paste is stopped", e.defaultPrevented);
    check("a screenshot: typed text and caret stay, focus in the message box", $("body").value === "typed text" && focus() === "body" && $("body").selectionStart === 3, `${focus()} ${$("body").selectionStart}`);
    check("a screenshot is said: its name and how many wait (zh)", told().includes("已附加") && told().includes(dated()) && /1\s*個附件/.test(told()), told());
    check("it is not said in #arrived", !$("arrived").textContent.includes("050607"), $("arrived").textContent);
  });
  await attaches("a jpeg screenshot", { files: [png("image.jpeg", 8, "image/jpeg")] }, `${dated("jpg")}`);
  await attaches("a file with no name", { files: [png("", 8, "image/png")] }, `${dated()}`);
  await attaches("a Firefox 163 screenshot", { files: [png("image_0123456789abcdef.png")] }, `${dated()}`);
  await attaches("a web image (only an img in the html)", { files: [png()], html: '<meta charset="utf-8"><img src="https://e.test/cat.png">' }, `${dated()}`);
  await attaches("an image copied on iOS with its address as text", { files: [png()], text: "https://e.test/cat.png", uris: "https://e.test/cat.png" }, `${dated()}`);
  await attaches("an image whose text is the src of the only img", { files: [png()], text: " https://e.test/cat.png\n", html: '<div><img src="https://e.test/cat.png"></div>' }, `${dated()}`);
  await attaches("an image with only spaces and nbsp as text", { files: [png()], text: " \u00a0\n", html: "<p>&nbsp;</p><img src=a>" }, `${dated()}`);
  await attaches("one Finder file whose text is its name", { files: [doc("report.pdf")], text: "  report.pdf \n" }, "report.pdf");
  await attaches("Finder files whose text is the names", { files: [doc("a.pdf"), png("b.png")], text: "a.pdf\nb.png" }, "a.pdf|b.png");
  await attaches("a real file among other text", { files: [doc("a.pdf")], text: "some words" }, "a.pdf");
  await attaches("an image with a real name among other text", { files: [png("image_12.png")], text: "some words" }, "image_12.png");
  await attaches("a file called image.pdf is not browser-made", { files: [doc("image.pdf")], text: "some words" }, "image.pdf");

  await leaves("text only", { text: "hello" });
  await leaves("Excel (text, an html table and image.png)", { files: [png()], text: "a\tb\n1\t2", html: "<table><tr><td>a</td><td>b</td></tr><tr><td>1</td><td>2</td></tr></table>" });
  await leaves("Word (text, html and image.png)", { files: [png()], text: "Quarterly report", html: '<p class="MsoNormal">Quarterly report</p><img src="file:///tmp/clip.png">' });
  await leaves("a Firefox 163 picture with text", { files: [png("image_0123456789abcdef.png")], text: "a\tb" });
  await leaves("web text with a picture alongside", { files: [png()], text: "a cat", html: '<p>a cat</p><img src="https://e.test/cat.png">' });
  await leaves("a table whose only img has the text as src", { files: [png()], text: "https://e.test/c.png", html: '<table><tr><td><img src="https://e.test/c.png"></td></tr></table>' });
  await leaves("two imgs and the address of one as text", { files: [png()], text: "https://e.test/1.png", html: '<img src="https://e.test/1.png"><img src="https://e.test/2.png">' });
  await group("parsed, not inserted", async () => {
    await paste({ files: [png()], html: '<img src="https://evil.test/x.png">' });
    check("the pasted html is never put into the page", names().length === 1 && !document.querySelector('[src*="evil.test"]'), list());
  });

  await group("names in the same second", async () => {
    await frozen(async () => { await paste({ files: [png()] }); await paste({ files: [png()] }); await paste({ files: [png()] }); });
    check("screenshots within one second get -2, -3", list() === `${dated()}|${dated("png", 2)}|${dated("png", 3)}`, list());
    await reset();
    await frozen(() => paste({ files: [png(), png()] }));
    check("two in one paste get -2", list() === `${dated()}|${dated("png", 2)}`, list());
    await reset();
    await pick(doc(dated(), 8, "image/png"));
    await frozen(() => paste({ files: [png()] }));
    check("a waiting file with that name is not doubled", list() === `${dated()}|${dated("png", 2)}`, list());
  });

  await attaches("image.png whose text is its name", { files: [png()], text: "image.png" }, dated());
  await attaches("IMAGE.PNG is browser-made too", { files: [png("IMAGE.PNG")] }, dated());
  await leaves("IMAGE.PNG among other text", { files: [png("IMAGE.PNG")], text: "a\tb" });
  await leaves("one img whose src is the text, with other text in the html", { files: [png()], text: "https://e.test/c.png", html: '<p>look</p><img src="https://e.test/c.png">' });
  await attaches("an svg", { files: [png("image.svg", 8, "image/svg+xml")] }, dated("svg"));
  await attaches("the type image/jpg", { files: [png("image.jpg", 8, "image/jpg")] }, dated("jpg"));
  await attaches("another name for a type the hub knows", { files: [png("image.bmp", 8, "image/x-ms-bmp")] }, dated("bmp"));
  await group("a real file with the dated name in the same paste", async () => {
    await frozen(() => paste({ files: [png(), doc(dated(), 8, "image/png")] }));
    check("the made-up name gives way to a real one that comes after it", list() === `${dated("png", 2)}|${dated()}`, list());
  });

  await group("where the focus is", async () => {
    let e = await paste({ files: [doc("a.pdf")] }, document.body);
    check("focus nowhere: attached, and the message box gets the focus", list() === "a.pdf" && e.defaultPrevented && focus() === "body", `${list()} ${focus()}`);
    await reset();
    e = await paste({ files: [doc("a.pdf")] }, $("attach-input"));
    check("on the paperclip's file input a paste attaches", list() === "a.pdf" && e.defaultPrevented, `${list()} prevented=${e.defaultPrevented}`);
    await reset();
    await key("k", { ctrlKey: true });
    e = await paste({ files: [doc("a.pdf")] }, $("search-text"));
    check("in the search field nothing is attached", $("search-sheet").open && !names().length && !e.defaultPrevented, list());
    await reset();
    await press($("new-open"));
    e = await paste({ files: [doc("a.pdf")] }, $("new-channel-name"));
    const e2 = await paste({ files: [doc("a.pdf")] }, document.body, false);
    check("with a sheet open nothing is attached", !names().length && !e.defaultPrevented && !e2.defaultPrevented, list());
    for (const [tag, attrs] of [["input", {}], ["textarea", {}], ["select", {}], ["div", { contenteditable: "true", tabindex: "0" }]]) {
      await reset();
      const n = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      $("channel").append(n);
      e = await paste({ files: [doc("a.pdf")] }, n);
      check(`in another ${attrs.contenteditable ? "contenteditable" : tag} nothing is attached`, !names().length && !e.defaultPrevented, list());
      n.remove();
    }
    await reset();
    const stop = (x) => x.preventDefault();
    $("body").addEventListener("paste", stop);
    await paste({ files: [doc("a.pdf")] });
    $("body").removeEventListener("paste", stop);
    check("a paste already taken by something else is left", !names().length, list());
    await reset(); await resize(390); await press($("menu"));
    e = await paste({ files: [doc("a.pdf")] }, document.body, false);
    check("with the drawer open nothing is attached", document.body.classList.contains("menu-open") && !names().length && !e.defaultPrevented, list());
    await reset();
    await press(document.querySelector('[data-file$="plan.txt"]'));
    e = await paste({ files: [doc("a.pdf")] });
    check("beside a file the conversation still accepts a paste", $("viewer").classList.contains("beside") && list() === "a.pdf" && e.defaultPrevented, list());
    await reset(); await resize(900);
    await press(document.querySelector('[data-file$="plan.txt"]'));
    e = await paste({ files: [doc("a.pdf")] }, document.body, false);
    check("a file over everything takes no paste", $("viewer").open && !names().length && !e.defaultPrevented, list());
  });

  await group("saying and focus after the paperclip", async () => {
    await pick(doc("a.png", 8, "image/png"));
    check("the paperclip: said with name and count, focus to the message box", /已附加.*a\.png/.test(told()) && /1\s*個附件/.test(told()) && focus() === "body", `${told()} ${focus()}`);
    await paste({ files: [doc("b.pdf"), doc("c.pdf")] });
    check("only the added are named, with the total waiting", told().includes("b.pdf") && told().includes("c.pdf") && !told().includes("a.png") && /3\s*個附件/.test(told()), told());
    await reset(); await setLang("en");
    await pick(doc("d.pdf")); await pick(doc("e.pdf"));
    check("said in English too", told().includes("e.pdf") && /attach/i.test(told()) && told().includes("2") && !/[\u3400-\u9fff]/.test(told()), told());
    await setLang("zh-Hant");
  });

  await group("what is said, later", async () => {
    await pick(doc("a.pdf"), doc("b.pdf"));
    const zh = told();
    await setLang("en"); const en = told();
    await setLang("zh-Hant");
    check("what was said follows the language", zh.includes("已附加") && en.includes("a.pdf") && /attach/i.test(en) && !/[\u3400-\u9fff]/.test(en) && told() === zh, `${zh} / ${en} / ${told()}`);
    document.querySelector("#attach-list .x").click(); await wait();
    check("with one still waiting it is not emptied", names().length === 1 && told() !== "", told());
    const had = told();
    document.querySelector("#attach-list .x").click(); await wait();
    check("all taken out: nothing is said any more", !!had && !names().length && told() === "", told());
    await pick(doc("c.pdf"));
    const before = told();
    $("send-btn").click(); await wait(300);
    check("sent: nothing is said any more", before.includes("c.pdf") && !names().length && told() === "", `${before} / ${told()}`);
  });

  await group("a send that fails", async () => {
    let fail;
    upload = new Promise((r) => (fail = () => r({ error: new Error("offline") })));
    try {
      await pick(doc("a.pdf"), doc("b.pdf"));
      $("body").value = "here"; $("send-btn").click(); await wait();
      const away = list();
      await pick(doc("c.pdf"));
      await paste({ files: [doc("d.pdf")] });
      await drop($("messages"), { files: [doc("e.pdf")] });
      fail(); await wait(300);
      check("files attached during a send that fails are kept, after the failed ones", away === "" && list() === "a.pdf|b.pdf|c.pdf|d.pdf|e.pdf" && $("body").value === "here", `${away} / ${list()}`);
    } finally { upload = null; }
  });

  await group("all refused", async () => {
    const bad = doc("zero.pdf", 0);
    $("search-open").focus(); await pick(bad);
    check("paperclip, all refused: the focus is not taken", toasted().includes("zero.pdf") && focus() === "search-open", focus());
    await reset(); await paste({ files: [bad] }, document.body);
    check("paste, all refused: the focus is not taken", toasted().includes("zero.pdf") && focus() === "BODY", focus());
    await reset(); await drop($("messages"), { files: [bad] });
    check("drop, all refused: the focus is not taken", toasted().includes("zero.pdf") && focus() === "BODY", focus());
  });

  const limits = [
    ["a program", doc("run.exe", 8, ""), () => say("zh-Hant", "file.program", { name: "run.exe" })],
    ["an empty file", doc("zero.pdf", 0), () => say("zh-Hant", "file.empty", { name: "zero.pdf" })],
    ["a picture over 10 MB", png("huge.png", (10 << 20) + 1), () => say("zh-Hant", "file.toobig", { name: "huge.png", n: 10 })],
  ];
  const routes = { paste: (files) => paste({ files }), drop: (files) => drop($("messages"), { files }) };
  for (const [route, add] of Object.entries(routes)) {
    await group(`limits by ${route}`, async () => {
      for (const [what, bad, message] of limits) {
        await reset();
        await add([bad, doc("good.pdf")]);
        check(`${route}: ${what} is refused with today's words, the rest attached`, list() === "good.pdf" && toasted() === message(), `${list()} / ${toasted()}`);
        check(`${route}: ${what} is not said to be attached`, told().includes("good.pdf") && !told().includes(bad.name), told());
      }
      await reset();
      await add(limits.map(([, f]) => f));
      check(`${route}: several refusals are one toast with a line each`, !names().length && toasted() === limits.map(([, , m]) => m()).join("\n"), JSON.stringify(toasted()));
      await reset();
      await add(Array.from({ length: 11 }, (_, i) => doc(`f${i}.pdf`)));
      check(`${route}: no more than 10 files`, names().length === 10 && toasted() === words["zh-Hant"]["file.toomany"] && !told().includes("f10.pdf"), `${names().length} ${toasted()}`);
    });
  }

  await group("drop", async () => {
    await pick(doc("first.pdf"));
    $("body").value = "typed"; $("body").focus(); $("body").setSelectionRange(2, 2); $("body").blur();
    const enter = drag("dragenter", $("messages"), { files: [png("shot.png")] });
    const moved = drag("dragover", $("messages"), { files: [png("shot.png")] });
    check("over the conversation the drag is accepted as a copy", enter.defaultPrevented && moved.defaultPrevented && moved.dt.dropEffect === "copy", `${enter.defaultPrevented} ${moved.defaultPrevented} ${moved.dt.dropEffect}`);
    check("the overlay says where it goes (zh)", overlay() && overlayText() === "放開就附加到 #general", overlayText());
    check("frames are told a file is being dragged", document.body.classList.contains("file-drag"));
    const e = drag("drop", $("messages"), { files: [png("shot.png"), doc("memo.pdf")] }); await wait();
    check("dropped files are attached under their names", e.defaultPrevented && list() === "first.pdf|shot.png|memo.pdf", list());
    check("after a drop the overlay is gone", !!$("drop-note") && !overlay() && !document.body.classList.contains("file-drag"));
    check("after a drop: typed text and caret kept, focus in the message box", $("body").value === "typed" && focus() === "body" && $("body").selectionStart === 2, `${focus()} ${$("body").selectionStart}`);
    check("after a drop: said", told().includes("shot.png") && told().includes("memo.pdf") && /3\s*個附件/.test(told()), told());
    await setLang("en"); over($("messages"), { files: [doc("x.pdf")] });
    check("the overlay in English", overlay() && overlayText() === "Drop to attach to #general", overlayText());
    await reset(); await setLang("zh-Hant");
    await press([...document.querySelectorAll("#channels button")].find((n) => n.textContent.includes("other"))); await wait(300);
    over($("messages"), { files: [doc("x.pdf")] });
    check("the overlay names the open channel", overlay() && overlayText() === "放開就附加到 #other", overlayText());
    await reset();
    document.querySelector("#channels button").click(); await wait(300);
    await drop($("body"), { files: [doc("onbox.pdf")] });
    check("a drop on the message box attaches", list() === "onbox.pdf", list());
    await reset();
    await drop($("messages"), { files: [doc("old.pdf")], noItems: true });
    check("a drop without items still attaches", list() === "old.pdf", list());
  });

  await group("overlay goes away", async () => {
    const files = { files: [doc("x.pdf")] }, a = $("messages"), b = $("composer"), side = $("sidebar");
    let changes = 0;
    const seen = new w.MutationObserver((all) => (changes += all.length));
    if ($("drop-note")) seen.observe($("drop-note"), { attributes: true, attributeFilter: ["hidden"] });
    over($("channel-head"), files);
    for (const n of [a, b, $("body"), a]) { drag("dragenter", n, files); drag("dragleave", $("channel-head"), files, { related: n }); drag("dragover", n, files); }
    await wait();
    check("over the children of the conversation the overlay stays without flicker", overlay() && changes === 1, `shown=${overlay()} changes=${changes}`);
    seen.disconnect();
    drag("dragenter", side, files); drag("dragleave", a, files, { related: side }); drag("dragover", side, files); await wait();
    check("moving out to the sidebar takes it away", !!$("drop-note") && !overlay());
    for (const at of [{ x: 0 }, { x: width }, { y: 0 }, { y: height }]) {
      await reset(); over(a, files);
      const before = overlay();
      drag("dragleave", a, files, at);
      check(`leaving the window at ${JSON.stringify(at)} takes it away at once`, before && !overlay());
      check(`and the frames are no longer told of a drag (${JSON.stringify(at)})`, before && !document.body.classList.contains("file-drag"));
    }
    await reset(); over(a, files);
    drag("dragleave", a, files); await wait(300);
    const at300 = overlay(); await wait(500);
    check("a leave with no relatedTarget inside the window: there at 300 ms, gone by 800 ms", at300 && !overlay(), `${at300} ${overlay()}`);
    await reset(); over(a, files);
    drag("dragleave", a, files); await wait(500);
    const at500 = overlay(); await wait(200);
    check("old Safari: still there at 500 ms, gone after 600", at500 && !overlay(), `${at500} ${overlay()}`);
    await reset(); over(a, files);
    drag("dragleave", a, files); await wait(560); drag("dragover", a, files); await wait(400);
    check("old Safari: a dragover 560 ms later keeps it", overlay());
    await reset(); over(a, files); over(b, files);
    drag("dragleave", a, files); drag("dragover", b, files); await wait(800);
    check("old Safari: going between children keeps it", overlay());
    await reset(); over(a, files);
    let before = overlay(); await key("Escape");
    check("Esc takes it away", before && !overlay());
    await reset(); over(a, files);
    before = overlay(); document.body.dispatchEvent(new w.MouseEvent("pointermove", { bubbles: true, clientX: 500, clientY: 300 }));
    check("a moving pointer takes it away", before && !overlay() && !document.body.classList.contains("file-drag"));
  });

  // Refused: the browser must not open the file, and nothing changes.
  const refused = async (where, target) => {
    const files = { files: [doc("x.pdf")] };
    $("body").value = "typed";
    const waiting = list();
    const enter = drag("dragenter", target, files), moved = drag("dragover", target, files);
    check(`${where}: a file drag is refused`, enter.defaultPrevented && moved.defaultPrevented && moved.dt.dropEffect === "none", `${enter.defaultPrevented} ${moved.defaultPrevented} ${moved.dt.dropEffect}`);
    check(`${where}: no overlay`, !overlay());
    const e = drag("drop", target, files); await wait();
    check(`${where}: a drop opens nothing, attaches nothing, loses nothing`, e.defaultPrevented && list() === waiting && $("body").value === "typed", `${e.defaultPrevented} ${list()}`);
  };
  await group("drop on the sidebar", async () => { await pick(doc("w.pdf")); await refused("sidebar", $("sidebar")); });
  await group("drop on the viewer", async () => {
    await pick(doc("w.pdf"));
    await press(document.querySelector('[data-file$="plan.txt"]'));
    await refused("viewer beside", $("viewer-body"));
    await drop($("messages"), { files: [doc("b.pdf")] });
    check("beside a file the conversation still accepts a drop", $("viewer").classList.contains("beside") && list() === "w.pdf|b.pdf", list());
  });
  await group("drop with a sheet open", async () => {
    await press($("new-open"));
    await refused("on a sheet", $("new-sheet"));
    await refused("on the conversation behind a sheet", $("messages"));
  });
  await group("drop with the drawer open", async () => {
    await resize(390); await press($("menu"));
    await refused("behind the drawer", $("messages"));
  });

  await group("other drags", async () => {
    const quiet = (what, spec) => {
      const a = drag("dragenter", $("messages"), spec), b = drag("dragover", $("messages"), spec), c = drag("drop", $("messages"), spec);
      check(`${what}: untouched`, !a.defaultPrevented && !b.defaultPrevented && !c.defaultPrevented && !overlay() && !names().length, `${a.defaultPrevented} ${b.defaultPrevented} ${c.defaultPrevented}`);
    };
    quiet("a text drag", { text: "words" });
    quiet("a link drag", { text: "https://e.test/", uris: "https://e.test/", html: "<a href='https://e.test/'>e</a>" });
    const img = document.createElement("img"); $("messages").append(img);
    drag("dragstart", img, { uris: "https://e.test/own.png" });
    quiet("the page's own image without files", { text: "https://e.test/own.png", uris: "https://e.test/own.png", html: "<img src='https://e.test/own.png'>" });
    drag("dragend", img, {});
    drag("dragstart", img, {});
    const own = { files: [png("own.png")], uris: "https://e.test/own.png" };
    over($("messages"), own);
    const shown = overlay();
    drag("drop", $("messages"), own); await wait();
    check("the page's own image, with Files: no overlay, not attached", !shown && !names().length, list());
    drag("dragend", img, {});
    over($("messages"), { files: [doc("x.pdf")] });
    check("after it ended, a file drag is accepted again", overlay());
    await reset();
    drag("dragstart", img, {}); drag("drop", $("messages"), { text: "t" });
    over($("messages"), { files: [doc("x.pdf")] });
    check("after a drop of the page's own drag, a file drag is accepted again", overlay());
    for (const [what, end] of [["dragend", () => drag("dragend", img, {})], ["a moving pointer", () => document.body.dispatchEvent(new w.MouseEvent("pointermove", { bubbles: true }))]]) {
      await reset();
      drag("dragstart", img, {});
      over($("messages"), { files: [doc("x.pdf")] });
      const during = overlay();
      end(); // nothing was dropped
      over($("messages"), { files: [doc("x.pdf")] });
      check(`${what} ends the page's own drag: the next file drag shows the overlay`, !during && overlay(), `${during} ${overlay()}`);
    }
    img.remove();
  });

  await group("an image from another tab", async () => {
    const other = { files: [png("cat.png")], uris: "https://e.test/cat.png", text: "https://e.test/cat.png", html: "<img src='https://e.test/cat.png'>" };
    await pick(doc("w.pdf"));
    for (const [where, target] of [["conversation", $("messages")], ["sidebar", $("sidebar")]]) {
      const b = over(target, other);
      const shown = overlay();
      const c = drag("drop", target, other); await wait();
      check(`another tab's image on the ${where}: no overlay, not attached, page doesn't navigate`, !shown && list() === "w.pdf" && b.defaultPrevented && c.defaultPrevented, `${shown} ${list()} ${b.defaultPrevented} ${c.defaultPrevented}`);
    }
    const b = over($("body"), other), c = drag("drop", $("body"), other); await wait();
    check("another tab's image over the message box: left to the browser, not attached", !b.defaultPrevented && !c.defaultPrevented && !overlay() && list() === "w.pdf", `${b.defaultPrevented} ${c.defaultPrevented} ${list()}`);
  });

  await group("folders", async () => {
    const e = await drop($("messages"), { files: [folder("照片")] });
    check("a folder alone: not attached, the toast says it is a folder and to zip it", e.defaultPrevented && !names().length && ["照片", "資料夾", "zip"].every((s) => toasted().includes(s)), `${list()} / ${toasted()}`);
    await reset();
    await drop($("messages"), { files: [folder("照片"), doc("a.pdf")] });
    check("folder and file: the file is attached, the folder named", list() === "a.pdf" && toasted().includes("照片") && toasted().includes("資料夾") && !told().includes("照片"), `${list()} / ${toasted()} / ${told()}`);
    await reset();
    await drop($("messages"), { files: [folder("one"), folder("two")] });
    check("several folders are all named", toasted().includes("one") && toasted().includes("two") && !names().length, toasted());
    await reset();
    await drop($("messages"), { files: [folder("照片"), doc("run.exe", 8, "")] });
    const lines = toasted().split("\n");
    check("folder and refused file: one toast, a line each", lines.length === 2 && lines.some((l) => l.includes("資料夾")) && lines.includes(say("zh-Hant", "file.program", { name: "run.exe" })), JSON.stringify(toasted()));
    await reset(); await setLang("en");
    await drop($("messages"), { files: [folder("photos")] });
    check("the folder toast in English", /photos/.test(toasted()) && /folder/i.test(toasted()) && /zip/i.test(toasted()), toasted());
    await setLang("zh-Hant"); await reset();
    await paste({ files: [folder("照片"), doc("a.pdf")], text: "照片\na.pdf" });
    check("a pasted folder is treated the same", list() === "a.pdf" && toasted().includes("照片") && toasted().includes("資料夾"), `${list()} / ${toasted()}`);
  });

  await group("sent names", async () => {
    await frozen(async () => { await paste({ files: [png()] }); await paste({ files: [png()] }); });
    await drop($("messages"), { files: [doc("plan b.pdf")] });
    $("body").value = "here"; slots.length = 0; inserted.length = 0; uploaded.length = 0;
    $("send-btn").click(); await wait(300);
    const sent = inserted[0]?.attachments?.map((a) => a.name).join("|");
    check("the files are sent under the names shown", sent === `${dated()}|${dated("png", 2)}|plan b.pdf`, sent);
    check("with their type and bytes unchanged", uploaded.map((u) => `${u.type}:${u.size}`).join() === "image/png:8,image/png:8,application/pdf:8", JSON.stringify(uploaded));
  });

  await group("preview frames", async () => {
    await press(document.querySelector('[data-file$="doc.pdf"]')); await wait(100);
    const src = $("viewer-body").querySelector("iframe")?.getAttribute("src");
    check("the PDF frame is asked for as ?v=3", src === "pdf-view.html?v=3", src);
    check("so is the Office frame", /office-view\.html\?v=3/.test(read("app.js")));
    for (const name of ["pdf-view.html", "office-view.html"]) {
      const page = new JSDOM(read(name).replace(/<script>[\s\S]*<\/script>/, ""), { virtualConsole: new VirtualConsole() }).window;
      const frame = { origin: "null", parent: { postMessage() {} }, document: page.document, addEventListener: page.addEventListener.bind(page), devicePixelRatio: 1, innerHeight: 600 };
      new Function("window", "document", "addEventListener", read(name).match(/<script>([\s\S]*)<\/script>/)[1])(frame, page.document, frame.addEventListener);
      for (const type of ["dragover", "drop"]) {
        const { dt } = transfer({ files: [doc("x.pdf")] });
        const e = new page.Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(e, "dataTransfer", { value: dt });
        page.document.body.dispatchEvent(e);
        check(`${name}: a ${type} on the frame doesn't open the file`, e.defaultPrevented && (type === "drop" || dt.dropEffect === "none"), `${e.defaultPrevented} ${dt.dropEffect}`);
      }
    }
  });

  await group("no channel", async () => {
    T.channels = [];
    document.dispatchEvent(new w.Event("visibilitychange")); await wait(400);
    try {
      const e = await paste({ files: [doc("x.pdf")] }, document.body);
      check("with no channel a paste attaches nothing", !names().length && !e.defaultPrevented, list());
      await refused("no channel", $("messages"));
    } finally {
      T.channels = [...channels];
      document.dispatchEvent(new w.Event("visibilitychange")); await wait(400);
    }
  });

  await group("signed out", async () => {
    authCb("SIGNED_OUT", null); await wait(200);
    try {
      const e = await paste({ files: [doc("x.pdf")] }, document.body);
      check("signed out a paste attaches nothing", !names().length && !e.defaultPrevented, list());
      await refused("signed out", $("login"));
    } finally { await signIn(); }
  });
} else {
  const startTitle = $("attach-btn").title; // before anything words the page again
  const button = () => $("paste-btn");
  const item = (specs) => ({ types: Object.keys(specs), getType: async (t) => new Blob([specs[t]], { type: t }) });
  const tap = async (next) => { clipboard.next = next; button()?.focus(); button()?.click(); const now = reads; await wait(); return now; };
  const image = () => Promise.resolve([item({ "text/html": "<img>", "image/jpeg": "jpeg", "image/png": "png!" })]);

  if (DEVICE === "noread") {
    await group("no clipboard reading", async () => check("without clipboard.read there is no paste button", !!button() && button().hidden, button()?.outerHTML ?? "no #paste-btn"));
  } else {
    check("on touch the paperclip's title is the touch one from the start", startTitle === words["zh-Hant"]["attach.title.touch"] && !/拖/.test(startTitle), startTitle);
    await group("the button", async () => {
      const b = button();
      check("a phone has a paste button after the paperclip", b && !b.hidden && b.type === "button" && b.tagName === "BUTTON" && $("attach-btn").nextElementSibling === b && b.parentElement === $("composer-row"), b?.outerHTML ?? "no #paste-btn");
      check("it is named (zh)", b?.getAttribute("aria-label") === "貼上圖片" && b.title === "貼上圖片", b?.outerHTML);
      await setLang("en");
      check("it is named (en)", button()?.getAttribute("aria-label") === "Paste image" && button().title === "Paste image", button()?.outerHTML);
      const en = $("attach-btn").title;
      check("on touch the paperclip's title mentions no dragging (en), limits kept", !/drag|drop/i.test(en) && /paste/i.test(en) && ["10 MB", "50 MB", "25 MB"].every((s) => en.includes(s)), en);
      await setLang("zh-Hant");
      const zh = $("attach-btn").title;
      check("on touch the paperclip's title mentions no dragging (zh)", !/拖/.test(zh) && /貼上/.test(zh), zh);
      check("no drag hint at rest on a phone", !!$("drop-note") && $("drop-note").hidden && !document.body.classList.contains("file-drag"));
    });
    await group("image", async () => {
      reads = 0; $("body").value = "typed";
      const e = await frozen(() => tap(image));
      check("the clipboard is read at the tap itself", e === 1, `reads=${e}`);
      check("one file per clipboard item, png preferred, dated name", list() === `${dated()}`, list());
      check("no toast, text kept, said", !toasted() && $("body").value === "typed" && told().includes(dated()), `${toasted()} ${told()}`);
      check("on touch the message box is not focused (no keyboard)", names().length === 1 && focus() !== "body", focus());
      await reset();
      await frozen(() => tap(async () => [item({ "image/png": "1" }), item({ "text/plain": "t" }), item({ "image/jpeg": "22" })]));
      check("two images in the clipboard are two files", list() === `${dated()}|${dated("jpg")}`, list());
      await reset(); await pick(doc("a.pdf"));
      check("on touch the paperclip leaves the keyboard down", names().length === 1 && !!$("attach-said") && told().includes("a.pdf") && focus() !== "body", `${told()} ${focus()}`);
    });
    await group("limit", async () => {
      await tap(async () => [item({ "image/png": new Uint8Array((10 << 20) + 1) })]);
      check("the size limit holds for the button", !names().length && /10 MB/.test(toasted()), `${list()} ${toasted()}`);
    });
    await group("no image and denied", async () => {
      await tap(async () => [item({ "text/plain": "words" })]);
      const none = toasted();
      check("no image in the clipboard is said (zh)", none === "剪貼簿裡沒有圖片" && !names().length, none);
      await reset();
      await tap(() => Promise.reject(Object.assign(new Error("denied"), { name: "NotAllowedError" })));
      check("a refused read says so and points at the paperclip (zh)", /剪貼簿/.test(toasted()) && /迴紋針|附加/.test(toasted()) && toasted() !== none && !names().length, toasted());
      await setLang("en"); await reset();
      await tap(async () => []);
      check("no image (en)", /clipboard/i.test(toasted()) && /image|picture/i.test(toasted()), toasted());
      await reset();
      await tap(() => Promise.reject(new Error("unsupported")));
      check("an unsupported read (en)", /clipboard/i.test(toasted()) && /paper ?clip|attach/i.test(toasted()), toasted());
      await setLang("zh-Hant");
    });
    const late = async (what, meanwhile, undo) => {
      await group(what, async () => {
        let give; reads = 0;
        await tap(() => new Promise((r) => (give = r)));
        const asked = reads;
        await meanwhile();
        give?.(await image()); await wait(100);
        check(`${what} while the clipboard is read: nothing is attached`, asked === 1 && !names().length, `reads=${asked} ${list()}`);
        await undo?.();
      });
    };
    await late("another channel opened", async () => { await press([...document.querySelectorAll("#channels button")].find((n) => n.textContent.includes("other"))); await wait(300); },
      async () => { document.querySelector("#channels button").click(); await wait(300); });
    await late("a sheet opened", () => press($("new-open")));
    await late("signed out", async () => { authCb("SIGNED_OUT", null); await wait(200); }, signIn);
  }
}

// ---- the other devices, each in its own process ----
let passed = results.filter(Boolean).length, total = results.length;
if (!touchy) {
  for (const device of ["touch", "noread"]) {
    const r = spawnSync(process.execPath, [self], { env: { ...process.env, PASTE_DROP_DEVICE: device }, encoding: "utf8" });
    process.stdout.write(r.stdout);
    const m = r.stdout.match(/(\d+)\/(\d+) passed/);
    if (m) { passed += +m[1]; total += +m[2]; } else { total++; console.log("FAIL", `[${device}] ran to the end`, r.stderr.slice(-500)); }
  }
}
console.log(`${passed}/${total} passed`);
process.exit(passed === total ? 0 : 1);
