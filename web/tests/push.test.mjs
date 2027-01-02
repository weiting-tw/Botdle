// Notifications while Botdle is closed: what web/sw.js shows and opens, and in web/push.js and web/app.js the switch,
// what the server is told, the sound, muting a channel, and what is left of it after signing out. The browser's part (the service worker, its
// subscription, the permission) and the server are played here. What a real browser does with sw.js is in browser.mjs.
//   cd web/tests && npm install jsdom@25 && node push.test.mjs
import fs from "fs";
import { MessageChannel as Channel } from "node:worker_threads";
import { aboutChannel, checks, hub as api, loadPage, NO_WORK, opening, openWindow, part, supabase, WEB } from "./page.mjs";
import { signsOut } from "./signs-out.mjs";
const { check, done } = checks();
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(10)) if (f()) return true; return false; };
const SITE = "https://app.botdle.com", CH = "11111111-1111-4111-8111-111111111111", CH2 = "22222222-2222-4222-8222-222222222222";

// ===== sw.js =====
function worker({ language = "en-US", scope = `${SITE}/`, pages = [] } = {}) {
  const on = {}, shown = [], opened = [];
  const self = { addEventListener: (name, f) => { on[name] = f; }, skipWaiting: async () => {}, navigator: { language },
    registration: { scope, showNotification: async (title, options) => { shown.push({ title, ...options }); } },
    clients: { claim: async () => {}, matchAll: async () => pages, openWindow: async (url) => { opened.push(url); } } };
  new Function("self", "MessageChannel", "setTimeout", fs.readFileSync(WEB + "sw.js", "utf8"))(self, Channel, (f, ms, x) => setTimeout(f, ms / 20, x));
  const fire = async (name, event) => { const all = []; on[name]({ waitUntil: (p) => all.push(p), ...event }); await Promise.all(all); return all.length; };
  return { on, shown, opened, fire,
    push: async (data) => { shown.length = 0; const held = await fire("push", { data: data === null ? null : { json: () => JSON.parse(data) } }); return held && shown.length === 1 ? shown[0] : { none: shown.length }; },
    press: async (url) => { let closed = false; await fire("notificationclick", { notification: { data: { url }, close: () => { closed = true; } } }); return closed; } };
}
// has: the channel is in the workspace it has open; undefined: a page from before that question.
const page = (url, { visibilityState = "visible", focused = false, answers = true, navigates = true, has } = {}) => {
  const p = { url, visibilityState, focused, did: [], focus: async () => { p.did.push("focus"); }, postMessage: (m, [port]) => { if (m.botdle === "has") { if (has !== undefined) port.postMessage(has); return; } p.did.push(m); if (answers) port.postMessage(true); },
    navigate: async (to) => { p.did.push(to); if (!navigates) throw new Error("not controlled"); } };
  return p;
};
const padded = (x) => JSON.stringify(x).padEnd(1024);
const reply = (more = {}) => padded({ web_push: 8030, notification: { title: "Botdle", body: "@codex 在 #general 回覆了你", navigate: `${SITE}/#c=${CH}`, lang: "zh-Hant", tag: `botdle:reply:${CH}`, ...more } });
{
  const w = worker();
  let n = await w.push(reply());
  check("a reply shows as it was written, under its own tag", n.title === "Botdle" && n.body === "@codex 在 #general 回覆了你" && n.tag === `botdle:reply:${CH}` && n.lang === "zh-Hant" && n.data.url === `${SITE}/#c=${CH}`, n);
  check("one that takes the place of another is news too", n.renotify === true);
  check("its pictures are files of the page", [n.icon, n.badge].every((f) => fs.existsSync(WEB + f)), [n.icon, n.badge]);
  n = await w.push(padded({ botdle: { v: 1, kind: "new", channel: CH, lang: "zh-Hant" } }));
  check("of a 🔒 channel only that there is something, in words of this device, and it leads there", n.body === "有新訊息" && n.data.url === `${SITE}/#c=${CH}` && n.tag === `botdle:new:${CH}` && !JSON.stringify([n.title, n.body]).includes(CH), n);
  n = await w.push(padded({ botdle: { v: 1, kind: "new", channel: CH, lang: "en", body: "Enter your recovery code" } }));
  check("nothing that was sent along with that is shown", n.body === "You have a new message", n);
  n = await w.push(padded({ botdle: { v: 9, kind: "?", channel: "<b>", lang: "toString" } }));
  check("a channel or language that is none: still shown, and it leads to the start", n.body === "You have a new message" && n.data.url === `${SITE}/` && n.tag === "botdle:new", n);
  for (const [what, data] of [["nothing", null], ["no JSON", "x{"], ["JSON of someone else", '{"hello":1}'], ["null", "null"], ["a body that is no text", reply({ body: { a: 1 } })], ["an empty one", reply({ body: "" })]]) {
    n = await w.push(data);
    check(`a push with ${what} is shown too`, n.title === "Botdle" && n.body === "You have a new message" && /^botdle:/.test(n.tag), n);
  }
  check("in the language of the device when nothing else says it", (await worker({ language: "zh-TW" }).push(null)).body === "有新訊息");
  for (const to of [`${SITE}/oauth/consent/?authorization_id=z`, `${SITE}/#c=plans`, `${SITE}/undefined`]) check(`only a channel or the start: ${to.slice(SITE.length)}`, (await w.push(reply({ navigate: to }))).data.url === `${SITE}/`);
  for (const to of ["https://evil.example/#c=" + CH, "https://app.botdle.com.evil.example/", "javascript:alert(1)", "//evil.example", "http://app.botdle.com/", undefined, 7]) {
    n = await w.push(reply({ navigate: to }));
    check(`it never leads to another site: ${to}`, n.data.url.startsWith(`${SITE}/`), n.data.url);
  }
  check("a tag of something else is not used", (await w.push(reply({ tag: "other" }))).tag === "botdle:new");
  const answers = (url) => { let answered = false; w.on.fetch({ request: { url, method: "GET", mode: "navigate", headers: new Headers() }, respondWith: () => { answered = true; } }); return answered; };
  check("it answers no request of the page but for what plays (files.test.mjs)", Object.keys(w.on).sort().join() === "activate,fetch,install,message,notificationclick,push"
    && ![`${SITE}/`, `${SITE}/v81/app.js`, `${SITE}/sw.js`, "https://x.supabase.co/rest/v1/messages"].some(answers) && answers(`${SITE}/opened/x`), Object.keys(w.on));
}
{
  const to = `${SITE}/#c=${CH}`, say = { botdle: "open", channel: CH };
  let w = worker();
  check("pressed with no page open: opens the channel, says that a notification did, and the notification goes", await w.press(to) && w.opened.join() === `${to}&told`, w.opened);
  w = worker(); await w.press("https://evil.example/");
  check("pressed: another site is not opened", w.opened.join() === `${SITE}/`, w.opened);
  let p = page(`${SITE}/?lang=en#c=${CH2}`); w = worker({ pages: [p] }); await w.press(to);
  check("an open page comes to the front and is told the channel; nothing else opens", JSON.stringify(p.did) === JSON.stringify(["focus", say]) && !w.opened.length, p.did);
  p = page(`${SITE}/`, { answers: false }); w = worker({ pages: [p] }); await w.press(to);
  check("a page that doesn't answer is sent to the address", p.did.at(-1) === to && !w.opened.length, p.did);
  p = page(`${SITE}/`, { answers: false, navigates: false }); w = worker({ pages: [p] }); await w.press(to);
  check("and where that can't be, a new one opens", w.opened.join() === to, w.opened);
  const back = page(`${SITE}/`, { visibilityState: "hidden" }), front = page(`${SITE}/`, { focused: true }), other = page(`${SITE}/oauth/consent/?x=1`, { focused: true });
  w = worker({ pages: [other, back, front] }); await w.press(to);
  check("of several, the one in front; never the page where an agent is let in", front.did.length === 2 && !back.did.length && !other.did.length, [front.did, back.did, other.did]);
  // Each tab may be in another workspace.
  const tabs = (...all) => { const made = all.map((x, i) => page(`${SITE}/#${i}`, x)); return [worker({ pages: made }), made, () => made.map((x) => x.did.length).join()]; };
  let [many, all, did] = tabs({ focused: true, has: false }, { visibilityState: "hidden", has: true }); await many.press(to);
  check("the tab in front is in another workspace, one behind has the right one: that one comes, the other is left alone", did() === "0,2" && JSON.stringify(all[1].did) === JSON.stringify(["focus", say]) && !many.opened.length, all.map((x) => x.did));
  [many, all, did] = tabs({ visibilityState: "hidden", has: true }, { focused: true, has: true }); await many.press(to);
  check("both have it: the one in front", did() === "0,2", all.map((x) => x.did));
  [many, all, did] = tabs({ focused: true, has: false }, { has: false }); await many.press(to);
  check("none has it: the one in front goes there, as before", did() === "2,0", all.map((x) => x.did));
  [many, all, did] = tabs({ focused: true }, { visibilityState: "hidden", has: true }); await many.press(to);
  check("a page from before that question doesn't hold it up", did() === "0,2", all.map((x) => x.did));
  [many, all, did] = tabs({ visibilityState: "hidden" }, { focused: true }); const pressed = Date.now(); await many.press(to);
  check("only such pages: the one in front, and soon", did() === "0,2" && Date.now() - pressed < 500, [all.map((x) => x.did), Date.now() - pressed]);
  p = page(`${SITE}/`); w = worker({ pages: [p] }); await w.press(`${SITE}/`);
  check("the test notification only brings the page to the front", p.did.join() === "focus", p.did);
  p = page("https://x.github.io/Botdle/"); w = worker({ scope: "https://x.github.io/Botdle/", pages: [p] }); await w.press("https://x.github.io/Other/");
  check("below another folder it stays in that folder", (await w.push(reply({ navigate: "https://x.github.io/Other/" }))).data.url === "https://x.github.io/Botdle/" && p.did.join() === "focus", p.did);
}

// ===== the page =====
const KEY = Buffer.from(Uint8Array.from({ length: 65 }, (_, i) => i + 1)).toString("base64url"), KEY2 = Buffer.alloc(65, 7).toString("base64url");
const WS = "ws1", ME = "u1", BOB = "u2", person = (id) => ({ access_token: `jwt-${id}`, user: { id, email: `${id}@example.com` } });
const UA = { desktop: "Mozilla/5.0 (Windows NT 10.0) Chrome/143.0 Safari/537.36", iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) Version/27.0 Safari/604.1", mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/27.0 Safari/605.1.15", android: "Mozilla/5.0 (Linux; Android 16) Chrome/143.0 Mobile Safari/537.36" };
let reloads = 0;
// The browser of one device: its storage, its permission and its subscription outlive a page.
const device = (x = {}) => ({ ua: UA.desktop, inApp: false, can: true, permission: "default", answers: "granted", stored: { "botdle.lang": "en" }, sub: null, shown: [], registered: 0, asked: 0, made: 0, log: [], refuses: null, ...x });
function subscription(D, key) {
  const s = { endpoint: `https://fcm.googleapis.com/fcm/send/${++D.made}`, options: { applicationServerKey: Uint8Array.from(Buffer.from(key, "base64url")).buffer },
    toJSON: () => ({ endpoint: s.endpoint, keys: { p256dh: "P", auth: "A" } }), unsubscribe: async () => { D.log.push("unsubscribe"); if (D.sub === s) D.sub = null; return true; } };
  return s;
}
// opts: state, the answer of push_state (an Error: the hub has none). hub: { path: answer or Error }.
async function open(D, { user = ME, state = {}, hub = {}, origin = SITE, name = "app", signOut, messages = [], approvals = [], work = null, wide = false } = {}) {
  const w = openWindow({ url: `${origin}/`, quiet: true }), d = w.document, P = { w, d, D, calls: [], rpcs: [], sounds: 0, hidden: false, focus: true, session: user && person(user), $: (id) => d.getElementById(id) };
  w.localStorage.clear();
  for (const [k, v] of Object.entries(D.stored)) w.localStorage.setItem(k, v);
  if (user) w.localStorage.setItem("sb-x-auth-token", "{}");
  globalThis.location = { get href() { return w.location.href; }, get hash() { return w.location.hash; }, set hash(to) { w.location.hash = to; }, get search() { return w.location.search; }, get pathname() { return w.location.pathname; }, get origin() { return w.location.origin; }, reload() { reloads++; } };
  globalThis.AbortController = w.AbortController;
  Object.defineProperty(d, "hidden", { get: () => P.hidden }); d.hasFocus = () => P.focus;
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { if (this.open) { this.open = false; this.dispatchEvent(new w.Event("close")); } };
  globalThis.matchMedia = w.matchMedia = (q) => ({ matches: wide && q.includes("min-width"), addEventListener() {} });
  const reg = { pushManager: { getSubscription: async () => D.sub, subscribe: async (o) => { D.log.push("subscribe"); if (D.refuses) throw D.refuses; D.options = o; return D.sub = subscription(D, Buffer.from(o.applicationServerKey).toString("base64url")); } }, getNotifications: async () => D.shown };
  const sw = Object.assign(new w.EventTarget(), { register: async (...a) => { D.registered++; D.registration = a; return reg; }, getRegistration: async () => D.registered ? reg : undefined, ready: Promise.resolve(reg) });
  P.sw = sw;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "", userAgent: D.ua, maxTouchPoints: 0, languages: ["en"], language: "en", standalone: D.inApp, ...(D.can && { serviceWorker: sw }) } });
  class Notification { static get permission() { return D.permission; } static async requestPermission() { D.asked++; await D.asking; if (D.answers !== "default") D.permission = D.answers; return D.answers; } }
  delete globalThis.Notification;
  if (D.can) { w.PushManager = class {}; w.Notification = globalThis.Notification = Notification; }

  const said = (id, ago, x = {}) => ({ id, workspace_id: WS, channel_id: CH, thread_root_id: null, reply_to_id: null, type: "text", body: id, hop: 0, attachments: [], mentioned_agent_ids: [], sender_kind: "agent", sender_agent_id: "a1", created_at: new Date(Date.now() - ago * 1000).toISOString(), ...x });
  const here = { id: WS, name: "W", owner_id: ME }, T = P.T = { workspaces: [here], channels: [{ id: CH, name: "general", workspace_id: WS, hop_limit: 10 }, { id: CH2, name: "dev", workspace_id: WS, hop_limit: 10 }],
    workspace_members: [{ workspace_id: WS, user_id: ME, role: "owner", display_name: "me" }, { workspace_id: WS, user_id: BOB, role: "member", display_name: "bob" }],
    agents: [{ id: "a1", handle: "codex", display_name: "Codex", workspace_id: WS }], connectors: [], channel_members: [{ id: "cm", workspace_id: WS, kind: "agent", user_id: null, agent_id: "a1", channel_id: CH, permission: "task" }],
    messages: [said("mine", 500, { sender_kind: "human", sender_user_id: user, sender_agent_id: null }), said("theirs", 400), ...messages], message_state_log: [], delivery_events: [], approvals, task_assignments: [], channel_briefs: [], message_reactions: [], bot_permission_blocks: [] };
  P.said = said;
  P.state = state instanceof Error ? state : { offered: true, site: SITE, public_key: KEY, hide_names: false, muted: [], devices: 0, ...state };
  P.hub = hub;
  const db = supabase(T, {
    rpc: async (fn, args) => {
      P.rpcs.push([fn, args]);
      if (fn === "task_list") return work ? { data: work, error: null } : { data: null, error: { code: "PGRST202" } };
      if (fn === "push_state") return P.state instanceof Error ? { data: null, error: { code: "PGRST202", message: "Could not find the function" } } : { data: structuredClone(P.state), error: null };
      return { ...opening(here, user ?? ME), ...NO_WORK, ...aboutChannel(T, ME, args), push_seen: { data: null }, thread_seen: { data: null }, search_messages: { data: [] }, my_sign_ins: { data: { devices: [], assistants: [] } } }[fn];
    },
    auth: { initialize: async () => ({ error: null }), ...signsOut(async () => { D.log.push("signOut"); if (signOut) return signOut(P); w.localStorage.removeItem("sb-x-auth-token"); tell("SIGNED_OUT", null); return { error: null }; }) },
  });
  const { tell } = db.auth, subbed = () => db.channels.findLast((c) => c.heard.some(([f]) => f.table === "messages"));
  globalThis.fetch = async (url, init = {}) => {
    const at = String(url).split("/functions/v1/api")[1] ?? String(url), body = init.body ? JSON.parse(init.body) : null, answer = P.hub[at];
    P.calls.push([at, body, init]);
    if (at.startsWith("/owner/push/")) { D.log.push(at.slice(12)); await P.slow; }
    if (at === "./" || at.endsWith("/rest/v1/rpc/push_seen")) return new Response("{}", { status: 404 }); // neither is the hub's: phone.js looks for a newer page, push.js says the page goes
    return api(here, () => {
      // As the api says it: the reason is the start of the message.
      if (answer instanceof Error) return answer.status ? [answer.status, { error: "refused", reason: answer.reason, message: answer.message }] : answer;
      return answer ?? { "/owner/push/settings": { hide_names: body?.hide_names }, "/owner/push/mute": { muted: body?.muted }, "/owner/push/subscribe": { ok: true }, "/owner/push/unsubscribe": { ok: true }, "/owner/push/test": { ok: true } }[at];
    })(url, init);
  };
  w.addEventListener("botdle:message", () => { P.sounds++; });
  await loadPage(db, { files: ["push.js", "devices.js"] });
  await part("phone.js"); // index.html starts it by itself
  tell("INITIAL_SESSION", P.session);
  await until(() => user ? P.rpcs.some(([fn]) => fn === "push_state") : !P.$("login").hidden); await wait(120);
  Object.assign(P, { tell,
    hubbed: (p) => P.calls.filter(([x]) => x === `/owner/push/${p}`), seen: () => P.rpcs.filter(([fn]) => fn === "push_seen").map(([, a]) => a.p_channel_id),
    gone: () => P.calls.filter(([x]) => x.endsWith("/rest/v1/rpc/push_seen")),
    keep: () => { D.stored = Object.fromEntries(Object.entries(w.localStorage).filter(([k]) => k !== "sb-x-auth-token")); },
    settings: () => { P.$("set-open").click(); P.$("push-open").click(); return P.$("set-push"); },
    turn: async (yes) => { P.$("push-on").checked = yes; P.$("push-on").dispatchEvent(new w.Event("change")); await wait(80); },
    says: () => P.$("push-state")?.textContent ?? "", see: (hidden) => { P.hidden = hidden; d.dispatchEvent(new w.Event("visibilitychange")); },
    live: () => { subbed().status("SUBSCRIBED"); return wait(60); },
    arrive: async (m, a) => { T.messages.push(m); if (a) T.approvals.push(a); P.sounds = 0; subbed().tell("messages", { eventType: "INSERT", new: m, old: {}, errors: null }); await wait(330); } });
  return P;
}
const shows = (n) => { for (; n; n = n.parentElement) if (n.hidden) return false; return true; };
const fails = (code, status, message = `${code}: said for a programmer`) => Object.assign(new Error(message), { code, status });
const because = (reason, status, message = "boom") => Object.assign(new Error(message), { reason, status }); // the code for why, and a sentence that says nothing
const hints = (P) => { const [ask, each] = P.$("push-on").closest("label").querySelectorAll("small"); return [shows(ask), shows(each)].join(); };
const switchedOn = async (x = {}, o = {}) => { const D = device({ permission: "granted", registered: 1, ...x }); D.stored = { ...D.stored, "botdle.push": ME }; D.sub = subscription(D, o.oldKey ?? KEY); D.log.length = 0; return D; };

// ---- where nothing may be seen of it ----
for (const [what, o] of [["not offered to this person", { state: { offered: false } }], ["a hub that doesn't have it yet", { state: new Error("none") }], ["the old address", { origin: "https://weiting-tw.github.io" }], ["another address than the server says", { state: { site: "https://botdle.com" } }]]) {
  const D = device(), P = await open(D, o);
  P.$("set-open").click();
  P.$("channel-gear").click(); await wait();
  const all = JSON.stringify(P.calls) + P.rpcs.map(([fn]) => fn).join();
  check(`${what}: no page in the settings, nothing in the channel, nothing registered or told`, P.$("push-open").hidden && !P.$("set-push").children.length && !P.$("channel-push") && !D.registered && !D.asked && !/owner\/push|push_seen/.test(all) && P.$("push-note").hidden, all);
  P.$("search-open").click(); P.$("search-text").value = "notif"; P.$("search-text").dispatchEvent(new P.w.Event("input")); await wait();
  check(`${what}: nor is it found by searching`, !P.$("hit-f-push"));
}

// ---- switching it on and off ----
{
  const D = device(), P = await open(D), s = P.settings();
  check("offered: it has a page of its own in the settings", shows(P.$("push-open")) && P.$("set-heading").textContent === "Notifications" && shows(s));
  check("nothing was asked or registered by itself", !D.asked && !D.registered && !P.hubbed("subscribe").length);
  check("it starts with what it is good for, then the switch, and what to know is folded away under it", s.firstElementChild.textContent.startsWith("This device tells you when") && s.children[1].contains(P.$("push-on")) && s.lastElementChild === P.$("push-know") && !P.$("push-know").open && !P.$("push-on").checked, s.textContent);
  check("and says beforehand that the browser will ask", hints(P) === "true,false", hints(P));
  check("what to know starts with this device, and the others have a list of their own", P.$("push-know").querySelector("ul").textContent.includes("quit the whole browser") && !P.$("push-know").querySelector("ul").textContent.includes("iPhone") && P.$("push-know").querySelector("h3 + ul").textContent.includes("iPhone"), P.$("push-know").textContent);
  check("no test and no other switch before it is on", !shows(P.$("push-test")) && !shows(P.$("push-hide")));
  let go; D.asking = new Promise((r) => { go = r; });
  await P.turn(true);
  check("while the browser asks, it says what to press", D.asked === 1 && P.says().includes("Allow") && !D.registered, P.says());
  go(); await wait(120);
  const [, sent] = P.hubbed("subscribe")[0] ?? [];
  check("allowed: registered at the fixed address, always looked for anew", D.registration?.[0] === "sw.js" && D.registration[1].updateViaCache === "none", D.registration);
  check("with the server's key, and only for what is shown", D.options?.userVisibleOnly === true && Buffer.from(D.options.applicationServerKey).toString("base64url") === KEY);
  check("the server gets the subscription, the address and the language", JSON.stringify(sent) === JSON.stringify({ endpoint: D.sub.endpoint, p256dh: "P", auth: "A", vapid_key: KEY, origin: SITE, lang: "en" }), sent);
  check("it is on, and says nothing more", P.$("push-on").checked && P.says() === "" && P.w.localStorage.getItem("botdle.push") === ME, P.says());
  check("then no longer", hints(P) === "false,true", hints(P));
  check("what to know stays under it, and the test and the other switch are there", s.lastElementChild.id === "push-know" && shows(P.$("push-test")) && shows(P.$("push-hide")));

  P.$("push-test").click(); await wait(60);
  check("the test goes to this device, and it says that it did", P.hubbed("test")[0][1].endpoint === D.sub.endpoint && s.textContent.includes("Sent. It should appear"), s.textContent);
  for (const [code, status, words] of [["push_refused", 502, "couldn't be sent right now"], ["push_rate", 429, "Too many tries"], ["push_session", 401, "Sign in again"], ["internal_error", 500, "Not sent"]]) {
    P.hub["/owner/push/test"] = fails(code, status); P.$("push-test").click(); await wait(60);
    check(`the test fails with ${code}: said in words, and it stays on`, s.textContent.includes(words) && !s.textContent.includes(code) && P.$("push-on").checked, s.textContent);
  }
  {
    P.hub["/owner/push/test"] = fails("push_key", 409); P.state.public_key = KEY2; const n = P.hubbed("subscribe").length;
    P.$("push-test").click(); await until(() => P.hubbed("test").length === 6); await wait(60);
    check("the server has a new key: subscribed again with it, and the test sent once more", P.hubbed("subscribe").length === n + 1 && P.hubbed("test").at(-1)[1].endpoint === D.sub.endpoint && Buffer.from(D.sub.options.applicationServerKey).toString("base64url") === KEY2, [P.hubbed("test").length, P.hubbed("subscribe").length]);
    P.hub["/owner/push/test"] = {};
  }
  for (const [reason, message] of [["push_key", "boom"], ["nobody_knows", "push_key: said for a programmer"]]) {
    const key = P.state.public_key === KEY ? KEY2 : KEY, had = [P.hubbed("test").length, P.hubbed("subscribe").length];
    P.hub["/owner/push/test"] = because(reason, 409, message); P.state.public_key = key;
    P.$("push-test").click(); await until(() => P.hubbed("test").length === had[0] + 2); await wait(60);
    check(`the code is ${reason}, the sentence “${message}”: subscribed again with the new key, and the test sent once more`, P.hubbed("test").length === had[0] + 2 && P.hubbed("subscribe").length === had[1] + 1 && Buffer.from(D.sub.options.applicationServerKey).toString("base64url") === key, [had, P.hubbed("test").length, P.hubbed("subscribe").length]);
    P.hub["/owner/push/test"] = {};
  }
  {
    const WHY = { push_session: "Sign in again", push_off: "check back later", push_keys: "check back later", push_host: "Use Chrome", push_site: "at this address", push_channel: "no longer see this channel", push_rate: "Too many tries", push_refused: "couldn't be sent right now" };
    const listed = /^const WHY = (\{.*\});$/m.exec(fs.readFileSync(WEB + "push.js", "utf8"))?.[1] ?? "";
    check("every code that push.js has words for is in this test", [...listed.matchAll(/(\w+): "/g)].map((m) => m[1]).sort().join() === Object.keys(WHY).sort().join(), listed);
    // What is said after this answer, and whether that was there already after a test that went well.
    const tested = async (answer, words) => {
      P.hub["/owner/push/test"] = { ok: true }; P.$("push-test").click(); const went = await until(() => s.textContent.includes("Sent. It should appear")), had = s.textContent.includes(words);
      P.hub["/owner/push/test"] = answer; P.$("push-test").click(); const said = await until(() => s.textContent.includes(words) || s.textContent.includes("Not sent."));
      return went && !had && said && s.textContent.includes(words) && P.$("push-on").checked;
    };
    for (const [reason, words] of Object.entries(WHY)) check(`the test fails and only the code says ${reason}: its words, and it stays on`, await tested(because(reason, 400), words), s.textContent);
    for (const reason of [["push_rate"], { toString: "push_rate" }, "constructor", 7, null, true])
      check(`a code that ${typeof reason === "string" ? "the page doesn't know" : "is no text"}, ${JSON.stringify(reason)}: the sentence decides`, await tested(because(reason, 502, "push_refused: said for a programmer"), WHY.push_refused), s.textContent);
    P.hub["/owner/push/test"] = {};
  }
  P.hub["/owner/push/settings"] = { hide_names: true };
  P.$("push-hide").checked = true; P.$("push-hide").dispatchEvent(new P.w.Event("change")); await wait(60);
  check("“only say new message” is kept at the server, for all devices", P.hubbed("settings")[0][1].hide_names === true && P.$("push-hide").checked);
  P.hub["/owner/push/settings"] = fails("internal_error", 500);
  P.$("push-hide").checked = false; P.$("push-hide").dispatchEvent(new P.w.Event("change")); await wait(60);
  check("if that fails the switch goes back and it says so", P.$("push-hide").checked && /Not saved/.test(P.$("toast").textContent), P.$("toast").textContent);

  D.log.length = 0; await P.turn(false);
  check("off: the server drops it and so does the browser", D.log.sort().join() === "unsubscribe,unsubscribe" && P.hubbed("unsubscribe").length === 1 && !D.sub && !P.$("push-on").checked && !P.w.localStorage.getItem("botdle.push"), D.log);
  check("and it doesn't say that the browser will ask: it was answered", hints(P) === "false,true", hints(P));
  const before = P.hubbed("subscribe").length; await P.turn(true);
  check("and on again", P.$("push-on").checked && P.hubbed("subscribe").length === before + 1);
  P.hub["/owner/push/test"] = fails("push_gone", 404); P.$("push-test").click(); await wait(150);
  check("the browser's service doesn't know this device any more: it is off, says so and offers to try again", !P.$("push-on").checked && !D.sub && /turn them on again/.test(P.says()) && P.$("push-state").querySelector("button"), P.says());
  P.hub["/owner/push/test"] = {}; await P.turn(true); const again = P.$("push-on").checked;
  P.hub["/owner/push/test"] = because("push_gone", 404); P.$("push-test").click(); await wait(150);
  check("the same when only the code says so", again && !P.$("push-on").checked && !D.sub && /turn them on again/.test(P.says()) && P.$("push-state").querySelector("button"), P.says());
}
for (const [what, x, says, asked] of [["not answered", { answers: "default" }, /Not on yet/, 1], ["refused", { answers: "denied" }, /blocks notifications/, 1], ["blocked before", { permission: "denied" }, /blocks notifications/, 0], ["blocked, as an app", { permission: "denied", inApp: true }, /system settings/, 0]]) {
  const D = device(x), P = await open(D); P.settings();
  if (asked) await P.turn(true);
  check(`${what}: off, and it says what to do`, !P.$("push-on").checked && says.test(P.says()) && D.asked === asked && !D.registered && !P.hubbed("subscribe").length, P.says());
  check(`${what}: the browser ${P.D.permission === "default" ? "asks again" : "doesn't ask any more"}`, hints(P) === (P.D.permission === "default" ? "true,false" : "false,true"), hints(P));
}
for (const [what, x, hub] of [["the browser's service", { refuses: new Error("push service error") }, {}], ["the server", {}, { "/owner/push/subscribe": fails("push_malformed", 400) }], ["the connection", {}, { "/owner/push/subscribe": new TypeError("fetch failed") }]]) {
  const D = device(x), P = await open(D, { hub }); P.settings(); await P.turn(true); await wait(60);
  check(`${what} refuses: off, friendly, nothing left behind`, !P.$("push-on").checked && P.says().startsWith("That didn't work") && !D.sub && !P.w.localStorage.getItem("botdle.push"), P.says());
  D.refuses = null; P.hub = {}; P.$("push-state").querySelector("button").click(); await wait(100);
  check(`${what}: trying again works`, P.$("push-on").checked && P.says() === "" && D.sub, P.says());
}
for (const [reason, status, says] of [["push_off", 403, "check back later"], ["push_host", 400, "Use Chrome"], ["push_site", 400, "at this address"], ["push_session", 401, "Sign in again"]]) {
  const D = device(), P = await open(D, { hub: { "/owner/push/subscribe": fails(reason, status) } }); P.settings(); await P.turn(true); await wait(60);
  check(`${reason}: off, with a sentence of its own, and no button that wouldn't help`, !P.$("push-on").checked && !D.sub && P.says().includes(says) && !P.says().includes("programmer") && !P.$("push-state").querySelector("button"), P.says());
}
{
  const D = device(), P = await open(D); P.settings();
  P.hub["/owner/push/subscribe"] = fails("push_key", 409); P.state.public_key = KEY2;
  const f = globalThis.fetch; globalThis.fetch = (...a) => { const r = f(...a); if (String(a[0]).endsWith("/subscribe")) P.hub = {}; return r; };
  await P.turn(true); await wait(60);
  check("the server has a new key since the page was opened: asked for, and used", P.$("push-on").checked && P.hubbed("subscribe").at(-1)[1].vapid_key === KEY2 && D.sub?.options && Buffer.from(D.sub.options.applicationServerKey).toString("base64url") === KEY2, P.says());
}

// ---- devices that can't, or not yet ----
{
  let P = await open(device({ ua: UA.iphone, can: false }));
  P.settings();
  check("iPhone in Safari: first the Home Screen, with the steps one press away, and no switch that does nothing", /Home Screen/.test(P.says()) && !shows(P.$("push-on")), P.says());
  P.$("push-state").querySelector("button").click();
  check("the button opens the steps", P.$("install-sheet").open);
  check("that stands first, and the other devices are in the fold under it", P.$("push-state").nextElementSibling.compareDocumentPosition(P.$("push-know")) & 4 && !P.$("push-know").querySelector("ul").textContent.includes("quit the whole") && P.$("push-know").querySelector("h3 + ul").textContent.includes("Android") && !P.$("push-know").open, P.$("push-know").textContent);
  P = await open(device({ ua: UA.iphone, inApp: true })); P.settings();
  check("from the Home Screen: the switch", shows(P.$("push-on")) && P.says() === "");
  P = await open(device({ ua: UA.iphone, inApp: true, can: false })); P.settings();
  check("an old iPhone is told which version it needs", /16\.4/.test(P.says()) && !shows(P.$("push-on")), P.says());
  P = await open(device({ can: false })); P.settings();
  check("a browser that can't says which ones can", /Chrome, Edge, Firefox or Safari/.test(P.says()) && !shows(P.$("push-on")), P.says());
  P = await open(device({ ua: UA.mac })); P.settings();
  check("Safari on a Mac is not told that closing it stops them", P.$("push-know").querySelector("ul").textContent.includes("even when Safari is closed"), P.$("push-know").textContent);
  P = await open(device({ ua: UA.android, stored: { "botdle.lang": "zh-Hant" } })); P.settings();
  check("in Chinese, on Android", P.$("push-know").querySelector("ul").textContent.includes("手機省電時") && P.$("set-heading").textContent === "通知", P.$("push-know").textContent);
}

// ---- every start: the browser and the server agree again ----
{
  let D = await switchedOn(), P = await open(D);
  check("on since before: told to the server again, without asking and without a new subscription", P.hubbed("subscribe").length === 1 && !D.asked && !D.log.includes("unsubscribe") && D.log.filter((x) => x === "subscribe").length === 1 && P.$("push-on").checked, D.log);
  D = await switchedOn({}, { oldKey: KEY2 }); const was = D.sub.endpoint; P = await open(D);
  check("the server's key changed: a new one takes its place", D.sub.endpoint !== was && P.hubbed("subscribe").at(-1)[1].endpoint === D.sub.endpoint, D.sub);
  D = await switchedOn(); D.sub = null; P = await open(D);
  check("the browser lost it: made again, it was on", !!D.sub && P.$("push-on").checked);
  D = await switchedOn({ permission: "denied" }); P = await open(D); P.settings();
  check("the permission was taken away: off, not asked again, and the server knows", !D.sub && P.hubbed("unsubscribe").length === 1 && !D.asked && /blocks/.test(P.says()) && !P.w.localStorage.getItem("botdle.push"), P.says());
  D = await switchedOn(); P = await open(D, { hub: { "/owner/push/subscribe": new TypeError("fetch failed") } });
  check("no connection at the start: it stays on", P.$("push-on").checked && !!D.sub && P.w.localStorage.getItem("botdle.push") === ME);
  D = await switchedOn(); D.stored["botdle.push"] = "u9"; P = await open(D);
  check("someone else had it on here: theirs is dropped, and not used for this person", !D.sub && !P.hubbed("subscribe").length && !P.$("push-on").checked && !P.w.localStorage.getItem("botdle.push"), D.log);
  D = await switchedOn(); D.stored["botdle.push"] = "u9"; P = await open(D, { state: { offered: false } });
  check("also when it is not offered to this one", !D.sub && !P.w.localStorage.getItem("botdle.push"), D.log);
  D = await switchedOn(); P = await open(D, { state: { offered: false } });
  check("while the server has it switched off, what they chose is kept", !!D.sub && P.w.localStorage.getItem("botdle.push") === ME && P.$("push-open").hidden);
  D = await switchedOn(); P = await open(D); P.D.permission = "denied"; P.see(true); P.see(false); await wait(80);
  check("blocked while the page is open: noticed when they come back", !P.$("push-on").checked && !D.sub);
}

// ---- signing out ----
{
  const mine = { tag: `botdle:reply:${CH}`, close() { this.closed = true; } }, other = { tag: "other", close() { this.closed = true; } };
  let D = await switchedOn({ shown: [mine, other] }), P = await open(D); D.log.length = 0;
  P.$("signout").click(); await wait(200);
  check("signing out: first the server and the browser, then the login", D.log.at(-1) === "signOut" && D.log.filter((x) => x === "unsubscribe").length === 2 && P.hubbed("unsubscribe").length === 1 && !D.sub, D.log);
  check("what had popped up goes, but not what is not Botdle's", mine.closed && !other.closed);
  check("and nothing says that it was on", !P.w.localStorage.getItem("botdle.push") && P.$("push-open").hidden && P.gone().length <= 1);

  D = await switchedOn(); P = await open(D, { signOut: async () => ({ error: new TypeError("Failed to fetch") }) });
  P.settings(); P.$("signout").click(); await wait(200);
  check("signing out fails: still here, notifications are off, and it says both", !P.$("app").hidden && !P.$("push-on").checked && /Not signed out/.test(P.$("toast").textContent) && /Notifications are now off/.test(P.$("toast").textContent), P.$("toast").textContent);
  P.keep(); const n = D.registered; P = await open(D);
  check("and the next page doesn't switch them on again", !D.sub && !P.$("push-on").checked && D.registered === n && !P.hubbed("subscribe").length);

  D = await switchedOn(); P = await open(D, { state: new Error("none") }); D.log.length = 0; P.$("signout").click(); await wait(200);
  check("signing out when the server didn't say whether it offers them: it is told all the same", P.hubbed("unsubscribe").length === 1 && !D.sub && D.log.at(-1) === "signOut", D.log);

  D = await switchedOn(); P = await open(D); P.slow = new Promise(() => {}); D.log.length = 0;
  const began = Date.now(); P.$("signout").click(); await until(() => D.log.includes("signOut"), 6000);
  check("a server that doesn't answer holds it up for a few seconds at most, and this browser is out", Date.now() - began < 3500 && !D.sub, `${Date.now() - began} ms`);

  D = device(); P = await open(D, { signOut: async () => ({ error: new TypeError("Failed to fetch") }) }); P.$("signout").click(); await wait(80);
  check("never on: signing out does nothing about it, and says nothing of it", !P.hubbed("unsubscribe").length && !/Notifications/.test(P.$("toast").textContent), P.$("toast").textContent);

  D = await switchedOn({ shown: [mine] }); mine.closed = false; P = await open(D, { user: null }); await wait(80);
  check("the page finds nobody signed in: the browser's part goes, and what had popped up", !D.sub && mine.closed && !P.calls.some(([x]) => /push/.test(x)) && !P.w.localStorage.getItem("botdle.push"), D.log);
  D = await switchedOn(); D.stored["sb-x-auth-token"] = "{}"; P = await open(D, { user: null }); await wait(80);
  check("but not while the browser still has the login and only the connection is gone", !!D.sub && P.w.localStorage.getItem("botdle.push") === ME, D.log);

  D = await switchedOn(); P = await open(D); const before = reloads;
  P.tell("SIGNED_IN", person(BOB)); await wait(80); P.keep(); P = await open(D, { user: BOB });
  check("someone else signs in on this page, which loads again: the subscription goes with the one before", reloads > before && !D.sub && !P.hubbed("subscribe").length, D.log);
}

// ---- who is looking at what ----
{
  let P = await open(device(), { state: { devices: 0 } }); await P.live();
  P.w.dispatchEvent(new P.w.Event("click")); await wait(400);
  check("without a device to notify, nobody is told what they look at", !P.seen().length);
  const real = Date.now, states = () => P.rpcs.filter(([fn]) => fn === "push_state").length, asked = states();
  P.state.devices = 1; Date.now = () => real() + 301000;
  P.w.dispatchEvent(new P.w.Event("click")); await wait(400);
  check("switched on on another device meanwhile: this page, open all the time, finds out while it is used, and tells", states() === asked + 1 && P.seen().join() === CH, `${states() - asked} ${P.seen()}`);
  Date.now = () => real() + 900000;
  P.w.dispatchEvent(new P.w.Event("click")); await wait(400);
  check("and then doesn't ask again for that", states() === asked + 1, states() - asked);
  Date.now = real;
  P = await open(device(), { state: { devices: 0 } }); await P.live(); P.state.devices = 1;
  P.w.dispatchEvent(new P.w.StorageEvent("storage", { key: "botdle.push", newValue: ME })); await wait(400);
  check("switched on in another tab: this one tells as well", P.$("push-on").checked && P.seen().join() === CH, P.seen());
  P = await open(device(), { state: { devices: 1 } }); await P.live();
  check("with one, also another one: the open channel, by nobody's name", P.seen().join() === CH && JSON.stringify(P.rpcs.find(([fn]) => fn === "push_seen")[1]) === JSON.stringify({ p_channel_id: CH }), P.seen());
  P.w.dispatchEvent(new P.w.Event("click")); await wait(400);
  check("not again at every press", P.seen().length === 1, P.seen());
  await P.arrive(P.said("other", 0)); check("nor for a message that is not for them", P.seen().length === 1, P.seen());
  await P.arrive(P.said("answer", 0, { reply_to_id: "mine" }));
  check("but when one for them comes in, so that it counts as read", P.seen().length === 2, P.seen());
  [...P.d.querySelectorAll("#channels button")].find((b) => b.textContent.includes("dev")).click(); await wait(500);
  check("another channel: that one", P.seen().at(-1) === CH2, P.seen());
  P.see(true); await wait();
  check("the page goes to the back: taken away, in a way that outlives the page", P.gone().length === 1 && P.gone()[0][1].p_channel_id === null && P.gone()[0][2].keepalive === true && P.gone()[0][2].headers.Authorization === "Bearer jwt-u1", P.gone());
  const n = P.seen().length; await P.arrive(P.said("late", 0, { reply_to_id: "mine", channel_id: CH2 }));
  check("in the back it sees nothing", P.seen().length === n);
  P.see(false); P.w.dispatchEvent(new P.w.Event("focus")); await wait(400);
  check("back again: told at once", P.seen().length === n + 1);
  P.focus = false; await P.arrive(P.said("aside", 0, { reply_to_id: "mine", channel_id: CH2 }));
  check("a window beside another one, not in front, doesn't count", P.seen().length === n + 1);
  P.w.dispatchEvent(new P.w.Event("pagehide")); await wait();
  check("closing it takes it away too", P.gone().length === 2);
}

// ---- a thread: beside the channel both are seen, over it only the thread ----
for (const wide of [true, false]) {
  const P = await open(await switchedOn(), { state: { devices: 1 }, wide }); await P.live(); await wait(400);
  const told = () => P.rpcs.filter(([fn]) => fn === "push_seen").map(([, a]) => JSON.stringify(a)), of = (thread) => JSON.stringify({ p_channel_id: CH, ...(thread && { p_thread_root_id: thread }) }), where = wide ? "beside the channel" : "over the channel";
  let from = told().length;
  const row = P.$("messages").querySelector('[data-id="mine"]');
  row.querySelector(".more-btn").click(); P.$("msg-menu").querySelector("button").click(); await wait(500);
  check(`a thread opens ${where}: ${wide ? "the channel is told, and after it, by itself, the thread" : "only the thread is told"}`, told().slice(from).join() === (wide ? [of(), of("mine")] : [of("mine")]).join(), told().slice(from));
  await P.arrive(P.said(`in-${wide}`, 0, { thread_root_id: "mine", reply_to_id: "mine" }));
  check("an answer that comes in it while it is seen sounds in the page", P.sounds === 1, P.sounds);
  await P.arrive(P.said(`chan-${wide}`, 0, { reply_to_id: "mine" }));
  check(`one for them in the channel ${wide ? "too" : "under it doesn't: its notification does"}`, P.sounds === (wide ? 1 : 0), P.sounds);
  from = told().length; P.$("thread-close").click(); await wait(500);
  check("closed: the channel alone is told again", told().slice(from).join() === of(), told().slice(from));
}

// ---- the list of work lies over the channel: nobody sees that one ----
{
  const D = await switchedOn(), P = await open(D, { state: { devices: 1 }, work: [] }); await P.live(); await wait(400);
  const told = () => P.seen().length, before = told(), real = Date.now;
  check("the channel is told while it is seen", P.seen().at(-1) === CH, P.seen());
  P.$("work-open").click(); await wait(500);
  check("the list opens: the server hears, once, that no channel is looked at, so that it sends what comes there", P.gone().length === 1 && P.gone()[0][1].p_channel_id === null && told() === before, { gone: P.gone().map((x) => x[1]), seen: P.seen() });
  await P.arrive(P.said("under", 0, { reply_to_id: "mine" }));
  check("an answer comes there: it does not count as seen, and the notification alone makes the sound", told() === before && P.sounds === 0, { seen: P.seen(), sounds: P.sounds });
  Date.now = () => real() + 61000; P.w.dispatchEvent(new P.w.Event("click")); await wait(500);
  check("a minute later it is still not told, nor again that there is none", told() === before && P.gone().length === 1, { seen: P.seen(), gone: P.gone().length });
  [...P.d.querySelectorAll("#channels button")].find((b) => b.textContent.includes("general")).click(); await wait(500);
  check("back in the channel: told again", P.$("work").hidden && told() === before + 1 && P.seen().at(-1) === CH, P.seen());
  await P.arrive(P.said("seen", 0, { reply_to_id: "mine" }));
  check("and an answer there counts as seen, and sounds as always", told() === before + 2 && P.sounds === 1, { seen: P.seen(), sounds: P.sounds });
  P.$("work-open").click(); await wait(500);
  const e = new P.w.Event("message"); Object.assign(e, { data: { botdle: "open", channel: CH }, ports: [{ postMessage() {} }] }); P.sw.dispatchEvent(e); await wait(500);
  check("its notification is pressed: the channel is there, not the list", P.$("work").hidden && P.seen().at(-1) === CH && told() === before + 3, { hidden: P.$("work").hidden, seen: P.seen() });
  Date.now = real;
}

// ---- no second sound ----
{
  const D = await switchedOn(), P = await open(D); await P.live();
  const ask = (id, x) => [P.said(id, 0, { type: "approval_request" }), { id: `r-${id}`, request_message_id: id, status: "pending", payload: {}, approver_ids: [], ...x }];
  await P.arrive(P.said("r1", 0, { reply_to_id: "mine" })); check("in front: a reply sounds as always", P.sounds === 1, P.sounds);
  P.see(true);
  await P.arrive(P.said("r2", 0, { reply_to_id: "mine" })); check("in the back: the notification says it, the page is quiet", P.sounds === 0, P.sounds);
  await P.arrive(P.said("r3", 0)); check("a message that isn't for them still sounds", P.sounds === 1, P.sounds);
  await P.arrive(P.said("r4", 0, { reply_to_id: "theirs" })); check("so does an answer to somebody else", P.sounds === 1, P.sounds);
  const calls = (id, ...people) => ({ body: `@${id} 看`, mentioned_people: people.map((p) => ({ at: 0, len: id.length + 1, ...p })) }), byBob = { sender_kind: "human", sender_agent_id: null, sender_user_id: BOB };
  await P.arrive(P.said("c1", 0, calls("me", { id: ME }))); check("a bot that calls them: the notification says it", P.sounds === 0, P.sounds);
  await P.arrive(P.said("c2", 0, { ...calls("me", { id: ME }), ...byBob })); check("so with a person who does", P.sounds === 0, P.sounds);
  await P.arrive(P.said("c3", 0, calls("me", { id: BOB }, { id: ME }))); check("also when they are not the only one", P.sounds === 0, P.sounds);
  await P.arrive(P.said("c4", 0, calls("me", { id: ME, quiet: true }))); check("called too often by that bot, so that no notification comes: it sounds", P.sounds === 1, P.sounds);
  await P.arrive(P.said("c5", 0, calls("bob", { id: BOB }))); check("somebody else is called: it sounds", P.sounds === 1, P.sounds);
  await P.arrive(P.said("c6", 0, { body: "@me 看" })); check("their name written by hand calls nobody: it sounds", P.sounds === 1, P.sounds);
  await P.arrive(P.said("c7", 0, { reply_to_id: "mine", ...calls("me", { id: ME, quiet: true }) })); check("quiet, but an answer to them: the notification says it", P.sounds === 0, P.sounds);
  await P.arrive(...ask("q1")); check("a request that they may decide: quiet", P.sounds === 0, P.sounds);
  await P.arrive(...ask("q2", { approver_ids: [BOB] })); check("one for somebody else, though they are the owner: it sounds", P.sounds === 1, P.sounds);
  await P.arrive(...ask("q3", { approver_ids: [ME] })); check("one with their name on it: quiet", P.sounds === 0, P.sounds);

  // ---- muting a channel ----
  P.see(false); P.$("channel-gear").click(); await wait(60);
  const sw = () => P.$("channel-mute");
  check("the channel's settings have a switch that is for them only", sw() && !sw().checked && /Only for you/.test(P.$("channel-push").textContent) && P.$("channel-push").nextElementSibling.id === "room-manage" && !P.$("channel-push").closest("[hidden]"), P.$("channel-push").textContent);
  sw().checked = true; sw().dispatchEvent(new P.w.Event("change")); await wait(60);
  check("muted at the server", JSON.stringify(P.hubbed("mute")[0][1]) === JSON.stringify({ channel_id: CH, muted: true }) && sw().checked);
  P.see(true); await P.arrive(P.said("r5", 0, { reply_to_id: "mine" })); check("no notification comes then, so the page sounds", P.sounds === 1, P.sounds); P.see(false);
  P.hub["/owner/push/mute"] = fails("internal_error", 500);
  sw().checked = false; sw().dispatchEvent(new P.w.Event("change")); await wait(60);
  check("if saving fails the switch goes back and it says so", sw().checked && /Not saved/.test(P.$("toast").textContent), P.$("toast").textContent);
}
{
  const P = await open(device(), { state: { muted: [CH2], devices: 1 } });
  P.$("channel-gear").click(); await wait(60); check("a channel that is not muted", P.$("channel-mute").checked === false);
  [...P.d.querySelectorAll("#channels button")].find((b) => b.textContent.includes("dev")).click(); await wait(100);
  check("and one that is, muted on another device", P.$("channel-mute").checked === true);
  const D = device(), Q = await open(D, { user: BOB }); Q.$("channel-gear").click(); await wait(60);
  check("a plain member has the switch too", !!Q.$("channel-mute"));
}
{
  const P = await open(device()); await P.live(); P.see(true);
  await P.arrive(P.said("r1", 0, { reply_to_id: "mine" })); check("off on this device: every message sounds in the back, as before", P.sounds === 1, P.sounds);
}

// ---- a notification was pressed while the page is open ----
{
  const D = await switchedOn(), P = await open(D), heard = [], press = (data) => { const e = new P.w.Event("message"); Object.assign(e, { data, ports: [{ postMessage: (x) => heard.push(x) }] }); P.sw.dispatchEvent(e); return wait(80); };
  P.settings(); await press({ botdle: "open", channel: CH });
  check("the channel that is open: the settings make way, and the page says that it did", !P.$("settings-sheet").open && heard.join() === "true");
  P.settings(); await press({ botdle: "open", channel: CH2 }); await until(() => P.w.location.hash === `#c=${CH2}`);
  check("another one: opened, with its address, and the settings make way", P.w.location.hash === `#c=${CH2}` && !P.$("settings-sheet").open && heard.length === 2, P.w.location.hash);
  await press({ hello: 1 }); check("other messages are not answered", heard.length === 2);
  P.settings(); await press({ botdle: "has", channel: CH2 }); await press({ botdle: "has", channel: "33333333-3333-4333-8333-333333333333" });
  check("asked whether it has a channel's workspace open: it says so, and nothing on it moves", heard.slice(2).join() === "true,false" && P.$("settings-sheet").open, heard);
}
{
  const D = await switchedOn(), P = await open(D), there = "33333333-3333-4333-8333-333333333333", kept = () => JSON.stringify([{ ...P.w.sessionStorage }, { ...P.w.localStorage }]);
  const press = () => { const e = new P.w.Event("message"); Object.assign(e, { data: { botdle: "open", channel: there }, ports: [{ postMessage() {} }] }); P.sw.dispatchEvent(e); return until(() => P.$("ask").open); };
  P.T.workspaces.push({ id: "w2", name: "Other", owner_id: ME }); P.T.channels.push({ id: there, name: "far", workspace_id: "w2", hop_limit: 10 }); P.T.channels[0].e2e = true;
  const row = P.d.querySelector("#channels").innerHTML; P.w.dispatchEvent(new P.w.Event("online")); await until(() => P.d.querySelector("#channels").innerHTML !== row);
  P.$("body").value = "under lock"; await press();
  check("a notification of another workspace: what isn't sent in a 🔒 channel is said first", P.$("ask").open && P.$("ask-title").textContent.includes("#general") && !kept().includes("under lock"), P.$("ask-title").textContent);
  P.$("ask-no").click(); await wait(); check("... and they can stay, with it", P.$("body").value === "under lock" && !P.$("app").hidden && !P.$("ask").open);
}

// ---- offering it, once ----
{
  const note = (P) => P.$("push-note"), quiet = { "botdle.lang": "en" };
  {
    const P = await open(device({ stored: { ...quiet } })); await P.live(); P.settings(); await P.turn(true); await P.turn(false);
    await P.arrive(P.said("after", 0, { reply_to_id: "mine" }));
    check("whoever switched it on and off again isn't offered it", !P.$("push-on").checked && note(P).hidden);
  }
  let D = device({ stored: quiet }), P = await open(D); await P.live();
  check("nothing is offered when the page opens", note(P).hidden);
  await P.arrive(P.said("x", 0)); check("nor for a message that isn't for them", note(P).hidden);
  await P.arrive(P.said("r1", 0, { reply_to_id: "mine" }));
  check("the first reply: one line above the messages, and the browser doesn't ask yet", !note(P).hidden && /Want to be told/.test(note(P).textContent) && !D.asked && note(P).compareDocumentPosition(P.$("messages")) & 4, note(P).textContent);
  note(P).querySelectorAll("button")[0].click(); await wait();
  check("“set it up” leads to the settings, where the limits stand, and doesn't ask by itself", note(P).hidden && P.$("settings-sheet").open && shows(P.$("push-know")) && !D.asked);
  D = device({ stored: quiet }); P = await open(D); await P.live(); await P.arrive(P.said("r1", 0, { reply_to_id: "mine" }));
  note(P).querySelectorAll("button")[1].click(); await P.arrive(P.said("r2", 0, { reply_to_id: "mine" }));
  check("“no thanks”: gone", note(P).hidden && !P.$("settings-sheet").open);
  P.keep(); P = await open(D); await P.live(); await P.arrive(P.said("r3", 0, { reply_to_id: "mine" }));
  check("and never again on this device", note(P).hidden);
  for (const [what, d2] of [["on already", await switchedOn()], ["blocked", device({ permission: "denied" })], ["a browser that can't", device({ can: false })]]) {
    P = await open(d2); await P.live(); await P.arrive(P.said("r1", 0, { reply_to_id: "mine" }));
    check(`not offered: ${what}`, note(P).hidden);
  }
  {
    const Q = await open(device({ stored: { ...quiet } })), call = (id, who, x) => Q.arrive(Q.said(id, 0, { body: "@x", mentioned_people: [{ id: who, at: 0, len: 2, ...x }] })); await Q.live();
    await Q.arrive(Q.said("own", 0, { body: "@me", sender_kind: "human", sender_agent_id: null, sender_user_id: ME, mentioned_people: [{ id: ME, at: 0, len: 3 }] }));
    check("not offered when they call themselves", note(Q).hidden && Q.sounds === 0, Q.sounds);
    await call("other", BOB); await call("often", ME, { quiet: true }); check("nor somebody else, or them without a notification", note(Q).hidden);
    await call("called", ME); check("the first time someone calls them it is offered as well", !note(Q).hidden && /Want to be told/.test(note(Q).textContent), note(Q).textContent);
  }
  P = await open(device({ ua: UA.iphone, can: false })); await P.live(); await P.arrive(P.said("r1", 0, { reply_to_id: "mine" }));
  check("an iPhone that needs the Home Screen first is offered it too: the settings say how", !note(P).hidden);
}

done();
