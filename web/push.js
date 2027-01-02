// Notifications while Botdle is closed: the switch in the settings, muting a channel, and what the server has to
// know so that it doesn't notify someone of what they are looking at. sw.js shows them.
// app.js loads this file only where the server offers notifications, at the one address they are for, and to
// tidy up what someone left on this device.
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "./config.js";
import { t, parts, say, lang, onLang } from "./i18n.js";
import { inApp, ios } from "./phone.js";

const $ = (id) => document.getElementById(id);
const agent = navigator.userAgent;
const DEVICE = ios ? "ios" : /Android/.test(agent) ? "android" : /Macintosh.*Safari\//.test(agent) && !/Chrom|Edg|Firefox/.test(agent) ? "mac" : "desktop";
const can = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

// ---- what this device keeps ----
// Who switched them on here, by id. "-": nobody has them on any more, but something may still be left in the browser.
const WHO = "botdle.push", ASKED = "botdle.push.asked";
let unkept = null; // where storage is blocked: until the page closes
const kept = () => { try { return localStorage.getItem(WHO); } catch { return unkept; } };
function keep(who) {
  unkept = who;
  try { if (who) localStorage.setItem(WHO, who); else localStorage.removeItem(WHO); } catch { /* storage may be blocked */ }
}
// Neither a server nor a browser that doesn't answer may hold up what comes after. `not`: it failed, or took too long.
const within = (work, ms = 2500, not = null) => Promise.race([Promise.resolve().then(work).catch(() => not), new Promise((done) => setTimeout(done, ms, not))]);
const registration = () => navigator.serviceWorker?.getRegistration();
async function closeShown(reg) {
  for (const n of await reg.getNotifications?.() ?? []) if (n.tag.startsWith("botdle:")) n.close();
}
// Takes this device out: at the server, while there is still someone signed in (`hub`), then in the browser, and what has
// popped up already. Each part goes on when another fails. True when they were on.
export async function leavePush(hub = null) {
  const was = kept();
  if (was) keep("-");
  const reg = await within(registration, 1000), sub = reg && await within(() => reg.pushManager?.getSubscription(), 1000, false);
  const [, gone] = await Promise.all([
    sub && hub && within(() => hub("/owner/push/unsubscribe", { endpoint: sub.endpoint })),
    sub && within(() => sub.unsubscribe()),
    reg && within(() => closeShown(reg)),
  ]);
  if (was && (gone || (reg !== null && !sub && sub !== false))) keep(null); // else the next page tries again
  return !!sub || (!!was && was !== "-");
}

const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const text = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sure = (work, ms) => new Promise((ok, no) => { work.then(ok, no); setTimeout(no, ms, new Error("no answer in time")); });

// Why the server said no: its code for that (docs/api.md, "Reasons"), or else the word its message starts with, and what a
// person reads for it.
const code = (e) => typeof e?.reason === "string" && (Object.hasOwn(WHY, e.reason) || ["push_key", "push_gone"].includes(e.reason)) ? e.reason : /^push_\w+/.exec(e?.message ?? "")?.[0] ?? "";
const WHY = { push_session: "push.err.session", push_off: "push.err.off", push_keys: "push.err.off", push_host: "push.err.host", push_site: "push.err.site", push_channel: "push.err.channel", push_rate: "push.test.often", push_refused: "push.test.refused" };
const log = (e) => console.warn("push", code(e) || (e?.name ?? e)); // no addresses in it

// This browser's subscription with the server's key of now, and the server told. Asks for nothing: that comes before.
async function subscribe(state, hub) {
  const reg = await sure(navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }), 15000);
  await sure(navigator.serviceWorker.ready, 15000);
  // Always of the registration: Safari has another pushManager, of the whole address, on window.
  let sub = await reg.pushManager.getSubscription();
  if (sub && sub.options?.applicationServerKey && text(sub.options.applicationServerKey) !== state.public_key.replace(/=+$/, "")) { await sub.unsubscribe(); sub = null; }
  sub ??= await sure(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(state.public_key) }), 20000);
  const { endpoint, keys } = sub.toJSON();
  await hub("/owner/push/subscribe", { endpoint, p256dh: keys.p256dh, auth: keys.auth, vapid_key: state.public_key, origin: location.origin, lang });
  return sub;
}

// Does it, and once more with a new subscription where the server has another key since this page was opened.
const withKey = (work, renew) => work().catch(async (e) => { if (code(e) !== "push_key") throw e; await renew(); return work(); });

// ---- for the person who is signed in ----
// state: the answer of push_state(). around(): { channel, token, guide } of now, channel null while none is seen. go(channel): opens it.
// has(channel): it is in the workspace that is open here.
export async function openPush({ state, user, sb, hub, el, toast, friendly, openSheet, openSettings, around, go, has, changed }) {
  let on = kept() === user && can() && Notification.permission === "granted", busy = null, trouble = null, alive = true, asked = Date.now();
  const muted = new Set(state.muted ?? []), ends = new AbortController(), { signal } = ends;
  const listen = (to, names, f, more) => { for (const name of names) to.addEventListener(name, f, { signal, passive: true, ...more }); };

  const unsaved = (e) => toast(WHY[code(e)] ? t(WHY[code(e)]) : t("save.failed", { why: friendly(e) }));

  // ---- this device ----
  const place = () => ios && !inApp ? "home" : !can() ? "none" : Notification.permission === "denied" ? "blocked" : "ok";
  async function turnOn() {
    if (busy) return;
    busy = "asking"; trouble = null; draw();
    let answer = "default";
    try { answer = await Notification.requestPermission(); } catch { /* as if they had not answered */ }
    if (!alive) return;
    await compared; // what someone left here is gone first
    if (answer !== "granted") { busy = null; trouble = answer === "denied" ? null : "push.notyet"; return draw(); }
    busy = "working"; draw();
    try {
      await withKey(() => subscribe(state, hub), refresh);
      if (!alive) { await leavePush(); return; }
      keep(user); answered(); on = true; state.devices = Math.max(1, (state.devices ?? 0) + 1);
      seen();
    } catch (e) {
      log(e);
      trouble = WHY[code(e)] ?? "push.failed";
      await leavePush();
    }
    busy = null; draw();
  }
  async function turnOff(why = null) {
    if (busy) return;
    busy = "working"; draw();
    await leavePush(hub);
    on = false; busy = null; trouble = why; state.devices = Math.max(0, (state.devices ?? 1) - 1);
    draw();
  }
  // What the browser has and what the server knows can part: at every start they are made the same again.
  // Only for whoever switched them on here, and has not signed out since.
  async function compare() {
    if (!can()) return;
    if (kept() !== user) {
      if (kept() || await within(async () => (await registration())?.pushManager.getSubscription())) await leavePush();
      return;
    }
    if (Notification.permission !== "granted") return void await leavePush(hub);
    on = true;
    try {
      await withKey(() => subscribe(state, hub), refresh);
      state.devices = Math.max(1, state.devices ?? 0);
    } catch (e) { // no connection, say: what is in the browser still works
      log(e);
      on = !!await within(async () => (await registration())?.pushManager.getSubscription());
    }
  }
  async function refresh() {
    asked = Date.now();
    const { data } = await sb.rpc("push_state");
    if (!alive || data?.offered !== true) return;
    Object.assign(state, data);
    muted.clear(); for (const id of data.muted ?? []) muted.add(id);
    draw(); changed(); looks();
  }
  const renew = (after) => { if (Date.now() - asked > after) refresh().catch(() => {}); }; // switched on or muted somewhere else

  // ---- the settings ----
  let compared = null;
  const section = $("set-push");
  const words = (key, attrs = {}, tag = "span") => { const n = el(tag, attrs); say(n, () => parts(key)); return n; };
  const list = (...keys) => el("ul", {}, keys.map((k) => words(k, {}, "li")));
  const sw = el("input", { type: "checkbox", role: "switch", class: "toggle", id: "push-on", "aria-describedby": "push-state" });
  const hide = el("input", { type: "checkbox", role: "switch", class: "toggle", id: "push-hide" });
  const first = words("push.each.ask", {}, "small"), each = words("push.each", {}, "small");
  const ownRow = el("label", { class: "set-row" }, el("span", {}, words("push.on"), first, each), sw);
  const box = el("div", { id: "push-state", role: "status" });
  const testing = words("push.test.go", { type: "button", id: "push-test" }, "button"), tested = words("push.test.help", { role: "status" }, "small");
  const testRow = el("div", { class: "set-row" }, el("span", {}, words("push.test"), tested), testing);
  const hideRow = el("label", { class: "set-row" }, el("span", {}, words("push.hide"), words("push.hide.help", {}, "small")), hide);
  const KNOW = { ios: "push.know.ios", android: "push.know.android", mac: "push.know.mac", desktop: "push.know.desktop" };
  const know = el("details", { id: "push-know", class: "learn-more" }, words("more.about", {}, "summary"), list("push.know.what", "push.know.text", ...(ios ? [] : [KNOW[DEVICE], "push.know.private"]), "push.know.sound"), // an iPhone is told by #push-state
    words("push.others", {}, "h3"), list(...Object.keys(KNOW).filter((k) => k !== DEVICE).map((k) => KNOW[k])));
  section.replaceChildren(words("push.lead", {}, "p"), ownRow, box, testRow, hideRow, know);

  function draw() {
    if (!alive) return;
    const at = place();
    ownRow.hidden = at === "home" || at === "none";
    first.hidden = on || at !== "ok" || Notification.permission !== "default"; each.hidden = !first.hidden; // the browser asks only where nothing was answered
    sw.checked = on || busy === "asking" || (busy === "working" && !on);
    testRow.hidden = !on; hideRow.hidden = !on && !state.devices && !state.hide_names;
    hide.checked = !!state.hide_names;
    const what = at === "home" ? ["push.home", "push.home.go", () => openSheet("install-sheet")]
      : at === "none" ? [ios ? "push.none.ios" : "push.none"]
      : busy === "asking" ? ["push.asking"] : busy ? [on ? "push.ending" : "push.starting"]
      : at === "blocked" ? [inApp ? "push.blocked.app" : "push.blocked"]
      : trouble ? [trouble, ...(/^push\.err\./.test(trouble) ? [] : ["retry", turnOn])] : null; // trying again helps only with some
    const key = what?.[0] ?? "";
    if (box.dataset.says === key) return;
    box.dataset.says = key;
    box.className = !what || busy ? "muted" : "status-box";
    box.replaceChildren(...(what ? [words(key, {}, "p"), what[1] && button(what[1], what[2])] : []).filter(Boolean));
  }
  const button = (key, onclick) => { const b = words(key, { type: "button", class: "small-btn" }, "button"); b.addEventListener("click", onclick); return b; };
  sw.addEventListener("change", () => { if (busy) draw(); else if (sw.checked) turnOn(); else turnOff(); });
  testing.addEventListener("click", async () => {
    if (testing.getAttribute("aria-disabled")) return;
    testing.setAttribute("aria-disabled", "true"); say(tested, () => t("push.test.busy"));
    let said = "push.test.done";
    try {
      await withKey(async () => {
        const sub = await within(async () => (await registration())?.pushManager.getSubscription());
        if (!sub) throw new Error("push_gone: not in this browser");
        await hub("/owner/push/test", { endpoint: sub.endpoint });
      }, async () => { await refresh(); await subscribe(state, hub); });
    } catch (e) {
      log(e);
      said = code(e) === "push_gone" ? null : WHY[code(e)] ?? "push.test.failed";
    }
    testing.removeAttribute("aria-disabled");
    say(tested, () => t(said ?? "push.test.help"));
    if (!said) await turnOff("push.gone"); // the browser's service doesn't know this device any more
  });
  hide.addEventListener("change", async () => {
    const want = state.hide_names = hide.checked;
    try { await hub("/owner/push/settings", { hide_names: want }); }
    catch (e) { if (state.hide_names === want) state.hide_names = !want; unsaved(e); }
    draw();
  });

  // ---- one channel, in its settings ----
  async function mute(id, want) {
    const set = (yes) => { if (yes) muted.add(id); else muted.delete(id); changed(); };
    set(want);
    try { await hub("/owner/push/mute", { channel_id: id, muted: want }); }
    catch (e) { set(!want); unsaved(e); }
  }
  function muteRow(ch) {
    const box = el("input", { type: "checkbox", role: "switch", class: "toggle", id: "channel-mute", checked: muted.has(ch.id) });
    box.addEventListener("change", () => mute(ch.id, box.checked));
    return el("label", { class: "limit" }, el("span", {}, el("b", {}, t("push.mute")), el("span", { class: "help" }, t("push.mute.help"))), box);
  }

  // ---- who is looking at what ----
  // Once a minute while someone is here, and at a message for them, the server hears which channel is open. So it
  // knows that they have seen it. Only for people with a device to notify: for others nobody asks.
  const EVERY = 60000, IDLE = 120000;
  let acted = Date.now(), told = null, toldAt = 0, next = 0, soon = 0;
  const looking = () => !document.hidden && document.hasFocus() && Date.now() - acted < IDLE;
  // A thread beside the channel is told after it: the server keeps the last one said. Over the channel, only the thread is seen.
  const where = ({ channel, thread, over } = around()) => channel ? [channel, thread, !!thread && over].join() : null;
  function seen() {
    const { channel, thread, over } = around();
    if (alive && !channel) return away();
    if (!alive || !(state.devices > 0) || !looking()) return;
    told = where(); toldAt = Date.now();
    clearTimeout(next); next = setTimeout(seen, EVERY);
    const say = (more) => sb.rpc("push_seen", { p_channel_id: channel, ...more }).then(() => {}, () => {}); // the next one says it again
    const at = told, inside = () => { if (told === at) say({ p_thread_root_id: thread }); };
    if (!thread) say(); else if (over) inside(); else say().then(inside);
  }
  function away() {
    clearTimeout(next);
    if (!told) return;
    told = null;
    const { token } = around();
    // Goes out also when the page is closing.
    if (token) within(() => fetch(`${SUPABASE_URL}/rest/v1/rpc/push_seen`, { method: "POST", keepalive: true, body: '{"p_channel_id":null}',
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }));
  }
  listen(window, ["pointerdown", "pointermove", "keydown", "wheel", "touchmove", "click", "focus"], (e) => {
    if (e.type === "focus" ? e.target !== window : e.type === "pointermove" && !e.movementX && !e.movementY) return; // the page did that, not a person
    acted = Date.now(); looks();
    if (!(state.devices > 0)) renew(300000); // until there is a device, nobody else asks while the page stays open
  }, { capture: true });
  function looks() {
    const old = () => told !== where() || Date.now() - toldAt >= EVERY;
    if (!soon && old()) soon = setTimeout(() => { soon = 0; if (old()) seen(); }, 300); // several quick ones are one
  }
  listen(document, ["visibilitychange"], async () => {
    if (document.hidden) return away();
    if (on && Notification.permission !== "granted") { on = false; await leavePush(hub); } // taken away in the browser's settings
    draw();
    renew(600000);
  });
  listen(window, ["pagehide"], away);
  listen(window, ["storage"], (e) => { if (e.key === WHO) { on = e.newValue === user; draw(); renew(-1); } }); // switched in another tab

  // A notification was pressed and this page is the one to show it: sw.js wants to hear that it does.
  if (can()) listen(navigator.serviceWorker, ["message"], (e) => {
    if (typeof e.data?.channel !== "string") return;
    if (e.data.botdle === "has") return void e.ports[0]?.postMessage(!!has?.(e.data.channel)); // it asks every tab, to leave the others where they are
    if (e.data.botdle !== "open") return;
    e.ports[0]?.postMessage(true);
    go(e.data.channel);
  });

  // ---- offering it, once ----
  const mayAsk = () => { try { return !localStorage.getItem(ASKED); } catch { return false; } };
  function answered() { $("push-note").hidden = true; try { localStorage.setItem(ASKED, "yes"); } catch { /* storage may be blocked */ } }
  function offer() {
    const at = place();
    if (on || busy || !mayAsk() || !["ok", "home"].includes(at) || around().guide || !$("push-note").hidden) return;
    $("push-note").replaceChildren(el("p", {}, words("push.offer", {}, "b"), " ", words("push.offer.more")),
      button("push.offer.go", () => { answered(); openSettings(); }), button("push.offer.no", () => { answered(); $("body").focus({ preventScroll: true }); }));
    $("push-note").hidden = false;
  }

  let said = lang;
  onLang(() => { if (alive && on && said !== lang) subscribe(state, hub).catch(() => {}); said = lang; }); // what is written on them is made at the server

  compared = compare().then(() => { draw(); seen(); });
  draw();
  return {
    // Messages came in while the page is open; forThem says of each whether the server notifies this person of it.
    // True: a notification says so, and the page needs no sound.
    arrived(forThem, channel, thread = null) {
      if (forThem.some(Boolean)) { seen(); offer(); }
      const now = around(), shows = thread ? now.thread === thread : now.channel && !now.over;
      return on && (document.hidden || !shows) && !muted.has(channel) && forThem.every(Boolean);
    },
    looks, // another channel was opened, or something lies over it
    muteRow, mute, isMuted: (id) => muted.has(id),
    offer, // a direct message came, in one that isn't open
    open() { draw(); },
    // Before signing out. True when they were on: they stay off if that fails.
    async leave() {
      away();
      const was = await leavePush(hub);
      on = false; trouble = null; state.devices = Math.max(0, (state.devices ?? 0) - (was ? 1 : 0)); draw();
      return was;
    },
    stop() { away(); alive = false; ends.abort(); clearTimeout(soon); clearTimeout(next); section.replaceChildren(); $("push-note").hidden = true; },
  };
}
