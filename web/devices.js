// "登入中的裝置" in the account settings: where this person is signed in, and which AI assistants use their account.
// app.js loads it when the account page opens, and draws nothing of it itself. The database answers only for the person
// who asks and takes only their own sign-ins away (supabase/migrations/20261226130000_devices.sql).
import { t, date } from "./i18n.js";

const first = (ua, all) => all.find(([re]) => re.test(ua))?.[1] ?? "";
const SYSTEMS = [[/iPhone|iPod/, "iPhone"], [/iPad|Macintosh.*(CriOS|FxiOS|EdgiOS)/, "iPad"], [/Android/, "Android"], [/CrOS/, "Chromebook"], [/Windows/, "Windows"], [/Macintosh/, "Mac"], [/Linux/, "Linux"]];
// Most say that they are Chrome or Safari too: those come last.
const BROWSERS = [[/Edg(e|A|iOS)?\//, "Edge"], [/OPR\/|OPT\/|OPiOS\//, "Opera"], [/SamsungBrowser\//, "Samsung Internet"], [/\bLine\//, "LINE"], [/Firefox\/|FxiOS\//, "Firefox"], [/Chrome\/|CriOS\//, "Chrome"], [/Version\/\S+ .*Safari\//, "Safari"]];
// "iPhone · Safari" for what the browser said of itself. Only names from the lists above: the rest of it is never shown.
export function deviceName(ua) {
  const system = first(ua ?? "", SYSTEMS), browser = first(ua ?? "", BROWSERS);
  if (!system) return t("devices.unknown");
  return [system === "Mac" && browser === "Safari" ? t("devices.mac") : system, browser].filter(Boolean).join(" · "); // an iPad says that it is a Mac
}

const UNUSED = 14; // days: after that a device is folded away

// what: { sb, el, ask, learnMore, ago, howLong, friendly, toast, revoke, stillIn, lifetime(), passkeys(), renewKeys() }: passkeys(): whether there are any; renewKeys() gives what opens the page for
// making new 🔒 keys, or null for an account without any.
export function openDevices(what) {
  const { sb, el, ask, learnMore, ago, howLong, friendly, toast, revoke, stillIn } = what;
  const box = document.getElementById("devices"), helpers = document.getElementById("assistants");
  let got = null, why = null, run = 0, lost = null;

  async function call(name, args) {
    const { data, error } = await sb.rpc(name, args);
    if (!error) return data;
    if (/^signed_out/.test(error.message)) stillIn(); // this one was signed out from elsewhere: the page goes to the sign-in
    throw error;
  }
  async function load() {
    const mine = ++run;
    if (!got) box.replaceChildren(el("p", { class: "muted" }, t("loading")));
    try {
      const now = await call("my_sign_ins");
      if (mine !== run) return;
      if (!Array.isArray(now?.devices)) throw new Error("no answer");
      got = now; why = null;
    } catch (err) { if (mine !== run) return; got = null; why = err; }
    draw();
  }
  // With the time of day: several devices may say the same of themselves, and be signed in on the same day.
  const since = (at) => date(at, { year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const times = (x) => el("span", {}, t("devices.signed", { day: since(x.signed_in_at) }), " · ", el("span", { class: "whole" }, t("devices.used", { ago: ago(x.last_used_at) })));
  const row = (name, note, button) => el("li", { class: "set-row" }, el("span", {}, name, el("small", {}, note)), button);
  const button = (word, name, go) => el("button", { type: "button", "aria-label": `${word} ${name}`, onclick: (e) => press(e.currentTarget, go) }, word);
  const other = (x) => row(deviceName(x.user_agent), times(x), button(t("side.signout"), t("devices.which", { name: deviceName(x.user_agent), day: since(x.signed_in_at) }), () => signOut(x)));
  // Folded until it is opened; drawn again, it stays as it was.
  const fold = (id, words, ...kids) => el("details", { id, class: "set-fold", open: !!document.getElementById(id)?.open }, el("summary", {}, words), kids);

  const wayOut = () => [t("devices.here"), " ", el("button", { type: "button", class: "link-btn to-account" }, t("me.menu.go"))];

  function draw() {
    if (!got && !why) return;
    helpers.hidden = !got?.assistants?.length;
    if (why) {
      box.replaceChildren(el("p", { class: "error", role: "alert" }, t("devices.failed", { why: friendly(why) })), el("button", { type: "button", onclick: load }, t("retry")), el("p", { class: "help" }, wayOut()));
      return;
    }
    const me = got.devices.find((x) => x.current), others = got.devices.filter((x) => !x.current).toSorted((a, b) => new Date(b.last_used_at) - new Date(a.last_used_at));
    const unused = (x) => Date.now() - new Date(x.last_used_at) > UNUSED * 86400000, now = others.filter((x) => !unused(x)), old = others.filter(unused);
    box.replaceChildren(
      el("ul", { class: "set-list" },
        me && el("li", { class: "set-row", "aria-current": "true" }, el("span", {}, el("span", { class: "device-name" }, deviceName(me.user_agent), el("span", { class: "pill ok" }, t("me.device"))),
          el("small", {}, `${t("devices.signed", { day: since(me.signed_in_at) })} · ${t("devices.now")}`),
          el("small", {}, wayOut()))),
        now.map(other)),
      ...(old.length ? [fold("devices-old", t("devices.old", { n: old.length, days: UNUSED }), el("ul", { class: "set-list" }, old.map(other)))] : []),
      ...(others.length ? [
        el("div", { class: "set-row" }, el("span", {}, t("devices.others"), el("small", {}, t("devices.others.help"))),
          el("button", { type: "button", id: "devices-others", onclick: (e) => press(e.currentTarget, () => signOutOthers(others.length)) }, t("devices.others.go"))),
        el("p", { class: "help" }, t("devices.help", { time: howLong(what.lifetime()) }))]
        : [el("p", { class: "help" }, t("devices.only"))]));
    if (got.assistants?.length) helpers.replaceChildren(fold("assistants-all", t("devices.assistants", { n: got.assistants.length }), el("p", { class: "help" }, t("devices.assistants.help")),
      el("ul", { class: "set-list" }, got.assistants.map((x) => row(x.name || t("devices.assistants.unknown"),
        [x.connector_id ? `@${x.handle} · ${x.workspace}` : t("devices.assistants.unused"), el("br"), times(x)],
        button(t("bot.revoke"), x.name || t("devices.assistants.unknown"), () => endAssistant(x)))))));
    else helpers.replaceChildren();
  }
  // One press at a time. The list is read again whatever came of it.
  async function press(b, go) {
    b.disabled = true;
    const done = await go().catch((err) => { toast(t("signout.failed", { why: friendly(err) }), 8000); return true; });
    b.disabled = false;
    if (done) await load();
    // Closing the question gave the focus back to a button that was off, or the pressed one is gone. Not to "sign out": one more Enter would do it.
    // Right after an answer the browser still names the button in the question that was pressed.
    const at = document.activeElement;
    if ((at === document.body || at.closest("#ask")) && !box.closest("[hidden]")) (b.isConnected ? b : document.getElementById("set-heading")).focus();
    lost?.(); lost = null; // last: closing that window gives the focus back to the button
  }
  // Its keys stay on a device that is signed out, so whoever lost one may want new ones: that answers the question with no.
  function keys() {
    const renew = what.renewKeys();
    return renew ? [el("button", { type: "button", class: "link-btn", onclick: () => { lost = renew; ask.answer(false); } }, t("devices.ask.keys"))] : [];
  }
  // Nor does it take a passkey away: with that one could just sign in again.
  const files = () => learnMore(el("p", {}, t("ask.files")));
  const stays = () => what.passkeys?.() ? [t("devices.ask.passkeys")] : [];
  async function signOut(x) {
    const name = deviceName(x.user_agent);
    if (!await ask(t("devices.ask", { name }), [times(x), t("devices.ask.text"), ...stays(), ...keys(), files()], t("side.signout"))) return false;
    const { signed_out: n } = await call("sign_out_device", { p_session_id: x.id });
    toast(t(n ? "devices.done" : "devices.already", { name }));
    return true;
  }
  async function signOutOthers(n) {
    if (!await ask(t("devices.others.ask"), [t("devices.others.text", { n }), ...stays(), ...keys(), files()], t("devices.others.go"))) return false;
    toast(t("devices.others.done", { n: (await call("sign_out_other_devices")).signed_out }));
    return true;
  }
  // One with a bot goes the way the bot's own window goes (hub_revoke_connector). One that never came has nothing but its sign-in.
  async function endAssistant(x) {
    if (x.connector_id) { await revoke({ id: x.connector_id }, { handle: x.handle }, t("devices.revoke.text")); return true; }
    const name = x.name || t("devices.assistants.unknown");
    if (!await ask(t("devices.unused.ask", { name }), [times(x), t("devices.unused.text")], t("bot.revoke"))) return false;
    const { signed_out: n } = await call("sign_out_device", { p_session_id: x.session_id });
    toast(t(n ? "devices.unused.done" : "devices.already", { name }));
    return true;
  }
  return { load, draw };
}
