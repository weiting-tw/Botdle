// Passkeys: signing in with one at the sign-in page, and the list of them in the account settings.
// app.js loads this only where the browser knows passkeys, and draws nothing of it itself. Supabase Auth keeps them;
// who may add one is for the database to say (supabase/migrations/20261226200000_confirm_first_passkey.sql).
import { createClient } from "./supabase.js";
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "./config.js";
import { t, date, say, parts, lang } from "./i18n.js";
import { deviceName } from "./devices.js";
import { ask as askDevice, make } from "./e2e/prf.js";

const $ = (id) => document.getElementById(id);

// Whether the owner has switched passkeys on. Throws when it can't be asked, as without a network.
export async function offered() {
  const r = await fetch(`${SUPABASE_URL}/auth/v1/settings`, { headers: { apikey: SUPABASE_PUBLISHABLE_KEY } });
  if (!r.ok) throw new Error(`settings: ${r.status}`);
  return (await r.json()).passkeys_enabled === true;
}

// Why it did not work: the key of a text, "" when there is nothing to say, null when it is no matter of passkeys.
// at: "login" or "add". A browser doesn't tell "cancelled" from "took too long" or "none here", on purpose.
function whyKey(error, at) {
  const { code = "", cause } = error;
  if (code === "ERROR_CEREMONY_ABORTED") return "";
  if (cause?.name === "NotAllowedError") return at === "login" ? "passkeys.login.stopped" : "passkeys.add.stopped";
  if (code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED" || code === "webauthn_credential_exists") return "passkeys.add.already";
  if (code === "too_many_passkeys") return "passkeys.add.many";
  if (/^webauthn_challenge_/.test(code)) return "passkeys.slow";
  if (code === "webauthn_verification_failed" || code === "webauthn_credential_not_found") return at === "login" ? "passkeys.login.gone" : "passkeys.add.unread";
  if (/^ERROR_AUTHENTICATOR_/.test(code)) return at === "login" ? "passkeys.login.stopped" : "passkeys.add.lock";
  if (code === "passkey_disabled" || /^ERROR_/.test(code)) return "passkeys.off";
  return null;
}
const why = (error, at, friendly) => { const key = whyKey(error, at); return key === null ? friendly(error) : key && t(key); };

// What the passkey of the last sign-in gave for opening 🔒 channels, for whoever asks first: { passkey, prf } or null.
let held = null;
export function takeHeld() { const was = held; held = null; return was; }
// supabase-js tells the page that somebody is signed in before it returns: it has to be there by then.
async function signIn(sb, how) {
  let mine = null;
  try {
    const got = await askDevice(sb, how);
    held = mine = got.held;
    const { error } = await sb.auth.passkey.verifyAuthentication({ challengeId: got.challengeId, credential: got.payload });
    if (error) throw error;
    return {};
  } catch (error) {
    if (held === mine) held = null;
    return { error };
  }
}

// ---- the sign-in page ----
// Signed in, onAuthStateChange does the rest, as after the mail. what: { sb, friendly, tell(words, isError) }
// asPerson, unseen: what app.js has of the check for robots (human.js).
export function openLogin({ sb, friendly, tell, asPerson = (run) => run(), unseen }) {
  const btn = $("login-passkey"), field = $("email");
  const STALE = 240000; // what the server gave for it works for 5 minutes
  let offer = null, asked = 0, used = null, lost = false; // used: the offer whose passkey went to the server
  const here = () => !$("login").hidden && !document.hidden;
  const failed = (error) => { const text = why(error, "login", friendly); if (text) tell(() => why(error, "login", friendly), true); };

  // The passkeys among what the browser suggests for the address. It waits, unseen, until one is picked.
  async function suggest() {
    if (offer && offer === used) return; // one is on its way: its answer is still to come
    offer?.abort();
    const mine = offer = new AbortController();
    asked = Date.now(); lost = false;
    if (!await globalThis.PublicKeyCredential?.isConditionalMediationAvailable?.().catch(() => false) || mine.signal.aborted) return;
    const go = (captchaToken) => signIn(sb, { mediation: "conditional", signal: mine.signal, captchaToken });
    let { error } = await go();
    if (error?.code === "captcha_failed" && !mine.signal.aborted) { // only then it waits for the check; nobody is asked to do anything for this
      const captchaToken = await unseen?.(mine.signal);
      if (captchaToken) ({ error } = await go(captchaToken));
    }
    if (mine !== offer) return;
    offer = null;
    if (!error || $("login").hidden) return;
    // Picked, and it did not work: say why. Not when it could not even wait there: nobody asked for anything.
    if (used === mine) { failed(error); suggest(); } else lost = !error.code || error.code === "captcha_failed"; // no answer at all, as without a network; or the check for robots wasn't through
  }
  // Only for someone who comes back to the page, not once every few minutes on one that is left open.
  const renew = () => { if (here() && (lost || offer && Date.now() - asked > STALE)) suggest(); };
  globalThis.addEventListener?.("online", renew);
  document.addEventListener("visibilitychange", renew);
  field.addEventListener("focus", renew);

  btn.addEventListener("click", async () => {
    offer?.abort(); offer = null; // a browser takes one at a time
    tell(() => ""); btn.disabled = true;
    const { error, stopped } = await asPerson((captchaToken) => signIn(sb, { captchaToken }), btn);
    if (stopped) return;
    btn.disabled = false;
    if (!error || !here()) return;
    failed(error); btn.focus();
    suggest();
  });
  return {
    show() { btn.hidden = false; suggest(); },
    stop() { offer?.abort(); offer = null; lost = false; },
    picked() { used = offer; }, // app.js: a passkey is on its way to the server
  };
}

// ---- confirming that it is them ----
// A sign-in by mail of its own, beside the one of this page, which stays as it is: notifications and the list of
// devices go by that one. The new one is kept nowhere and ended as soon as it has been of use. False when closed.
let proof = null;
async function endProof() {
  const was = proof; proof = null;
  if (!was) return;
  clearTimeout(was.timer);
  await end(was.token);
}
async function end(token) {
  await fetch(`${SUPABASE_URL}/auth/v1/logout?scope=local`, { method: "POST", keepalive: true, headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${token}` } }).catch(() => { /* it ends by itself */ });
}
globalThis.addEventListener?.("pagehide", () => { endProof(); });

const AGAIN = 60; // seconds, Supabase: Minimum interval per user
// The last mail with a code, also when the window was closed meanwhile: opened again, it goes on with that code.
let mailed = null, mailing = null, human = null;
// pass: human.js. This is a sign-in too, and the server may want to know that a person is here.
const mail = (sb, email, pass) => mailing ??= (async () => {
  // The mail reads its language at the end of the address.
  const { error, stopped } = await pass((captchaToken) => sb.auth.signInWithOtp({ email, options: { captchaToken, shouldCreateUser: false, emailRedirectTo: `${location.origin}${location.pathname}?mail=${lang}` } }).catch((e) => ({ error: e })));
  if (stopped) return stopped;
  if (!error) mailed = { email, at: Date.now() };
  return error;
})().finally(() => { mailing = null; });
function confirmMe({ sb, friendly, linkToken, openSheet, closeSheet, email, me }) {
  const form = $("confirm-form"), digits = $("confirm-digits"), go = $("confirm-go"), again = $("confirm-again"), msg = $("confirm-msg");
  const over = new AbortController(), { signal } = over; // closed: what still comes is not drawn, another one may be open
  let sent = mailed?.email === email && Date.now() - mailed.at < 600000 ? mailed.at : 0, waiting = 0, busy = false;
  const beside = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "botdle-confirm" } });
  function draw() {
    clearTimeout(waiting);
    $("confirm-field").hidden = again.hidden = !sent;
    say($("confirm-text"), () => sent ? parts("confirm.sent", { email }) : parts("confirm.text", { email }));
    say(go, () => t(busy ? (sent ? "confirm.checking" : "login.sending") : sent ? "confirm.go" : "confirm.send"));
    const n = Math.ceil((sent + AGAIN * 1000 - Date.now()) / 1000);
    go.disabled = busy; again.disabled = busy || n > 0;
    say(again, () => n > 0 ? t("login.wait", { n }) : t("login.again"));
    if (sent && n > 0) waiting = setTimeout(draw, 1000);
  }
  async function send(pressed = true) {
    human?.cancel(); // pressed again while the check for robots waits for them
    say(msg, () => ""); busy = true; draw();
    human ??= await import("./human.js").then((m) => m.openCheck($("confirm-check"))).catch(() => null); // Cloudflare's part of it only when the server wants it
    const pass = human ? (run) => human.pass(run, (yes) => { if (!signal.aborted) { busy = !yes; draw(); } }) : (run) => run();
    let error = await mail(sb, email, pass);
    if (error === true && pressed && !signal.aborted) error = await mail(sb, email, pass); // that was the one that was cancelled
    if (signal.aborted) return;
    if (error === true) { busy = false; draw(); return; }
    human?.stop(); busy = false;
    if (error) say(msg, () => t("login.failed", { why: friendly(error) })); else { sent = Date.now(); digits.value = ""; }
    draw();
    if (sent) digits.focus(); else go.focus();
  }
  async function check() {
    const typed = digits.value, token = typed.normalize("NFKC").replace(/[\s-]/g, ""), token_hash = linkToken(typed);
    digits.value = ""; // as good as a password: kept nowhere
    if (!token_hash && !/^\d{6}$/.test(token)) { say(msg, () => t("login.code.short")); digits.focus(); return false; }
    say(msg, () => ""); busy = true; draw();
    const { data, error } = await beside.auth.verifyOtp({ ...(token_hash ? { token_hash } : { email, token }), type: "email" }).catch((e) => ({ error: e }));
    const got = data?.session, other = got && got.user.id !== me();
    if (got && !other) mailed = null; // the code is used up
    if (got && (other || signal.aborted)) end(got.access_token);
    if (signal.aborted) return false;
    busy = false; draw();
    if (other) { say(msg, () => t("confirm.other", { email })); digits.focus(); return false; }
    // The button in the mail was pressed instead, and used the code up: that counts just as well.
    const still = error && await needed(sb);
    if (signal.aborted) return false;
    if (error && still !== false) {
      const said = `${error.code} ${error.message}`;
      say(msg, () => /over_request|rate limit/i.test(said) ? t("login.many") : /expired/i.test(said) ? t("login.code.wrong") : t("confirm.failed", { why: friendly(error) }));
      digits.focus();
      return false;
    }
    mailed = null;
    if (got) proof = { token: got.access_token, timer: setTimeout(endProof, 600000) };
    return true;
  }
  return new Promise((done) => {
    const sheet = $("confirm-sheet");
    let ok = false;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (busy) return;
      if (!sent) await send(); else if (await check()) { ok = true; closeSheet("confirm-sheet"); }
    }, { signal });
    again.addEventListener("click", () => send(), { signal });
    $("confirm-no").addEventListener("click", () => closeSheet("confirm-sheet"), { signal });
    sheet.addEventListener("close", () => { over.abort(); human?.stop(); clearTimeout(waiting); digits.value = ""; done(ok); }, { signal });
    say(msg, () => ""); draw(); openSheet("confirm-sheet"); (sent ? digits : go).focus();
    if (mailing) send(false); // closed while it was being sent: waits for that one
  });
}
// Whether the database wants a sign-in by mail first. Null when it could not be asked: then it is tried, and the
// database refuses if it has to.
async function needed(sb) {
  const { data, error } = await sb.rpc("must_confirm", { p_action: "passkey" }).then((r) => r, (e) => ({ error: e }));
  return error ? null : data === true;
}

// ---- the list in the account settings ----
// what: { sb, el, ask, ago, friendly, toast, openSheet, closeSheet, linkToken, email(), me(), stillIn, added(), opens(), changed(), hasKeys(), old(), left(ids) }
// opens: the ids of those that open 🔒 channels too, null for an account that has none. changed: one of these was deleted.
// hasKeys: whether the account has keys for 🔒 channels. old: the ids of those that still carry keys that are over; left: all the ids there are now.
export function openPasskeys(what) {
  const { sb, el, ask, ago, friendly, toast, stillIn } = what, box = $("passkeys");
  let got = null, bad = null, run = 0, renaming = null, busy = false, loading = null;
  let last = null; // the one that was added last on this page, until it opens 🔒 channels: { id, opens: whether it can, null when that isn't known }
  const by = (a, b) => new Date(b.created_at) - new Date(a.created_at);
  const opens = (x) => !!what.opens?.()?.has(x.id);
  const nameOf = (x) => x.friendly_name || "Passkey";

  const isOld = (x) => !!what.old?.()?.has(x.id);
  // What to say of the one that was just added. Only to who has keys, and until it does open them.
  const note = () => !last || !what.hasKeys?.() ? null : { true: "passkeys.added.yes", false: "passkeys.added.no", null: "passkeys.added.unsure" }[last.opens];

  const load = () => (loading = read());
  async function read() {
    const mine = ++run;
    box.hidden = false;
    if (!got) box.replaceChildren(el("h3", {}, t("passkeys.title")), el("p", { class: "muted" }, t("loading")));
    const { data, error } = await sb.auth.passkey.list().catch((e) => ({ error: e }));
    if (mine !== run) return;
    if (error?.code === "session_not_found") stillIn();
    if (error || !Array.isArray(data)) { got = null; bad = error ?? new Error("no answer"); } else { got = [...data].sort(by); bad = null; what.left?.(got.map((x) => x.id)); }
    draw();
  }
  // With the time of day while it is new: enough to know whether it was them.
  const NEW = 7 * 86400000, fresh = (x) => Date.now() - new Date(x.created_at) < NEW;
  const added = (x) => date(x.created_at, { year: new Date(x.created_at).getFullYear() === new Date().getFullYear() ? undefined : "numeric", month: "short", day: "numeric", ...(fresh(x) && { hour: "2-digit", minute: "2-digit" }) });
  const button = (word, name, go, attrs = {}) => el("button", { type: "button", "aria-label": `${word} ${name}`, onclick: go, ...attrs }, word);

  function row(x) {
    const name = nameOf(x);
    if (renaming?.id === x.id) {
      const input = el("input", { maxlength: "60", autocomplete: "off", "aria-label": t("passkeys.name"), required: true, enterkeyhint: "done" });
      input.value = renaming.value;
      input.addEventListener("input", () => { renaming.value = input.value; });
      input.addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.isComposing) { e.preventDefault(); e.stopPropagation(); stopRenaming(x.id); } });
      return el("li", { "data-id": x.id }, el("form", { class: "set-row passkey-name", novalidate: true, onsubmit: (e) => { e.preventDefault(); rename(x, input); } },
        input, el("span", { class: "passkey-do" }, el("button", { type: "button", onclick: () => stopRenaming(x.id) }, t("cancel")), el("button", { class: "primary" }, t("brief.save")))));
    }
    return el("li", { class: "set-row", "data-id": x.id },
      el("span", {}, el("span", { class: "passkey-title" }, name, fresh(x) && el("span", { class: "pill ok" }, t("passkeys.new"))),
        el("small", {}, t("passkeys.times", { day: added(x), used: x.last_used_at ? t("passkeys.used", { ago: ago(x.last_used_at) }) : t("passkeys.unused") })), opens(x) && el("small", { class: "opens" }, t("passkeys.opens")),
        isOld(x) && el("small", { class: "old" }, t("passkeys.old"))),
      el("span", { class: "passkey-do" }, button(t("passkeys.rename"), name, () => { renaming = { id: x.id, value: name }; draw(); const i = box.querySelector("form input"); i.focus(); i.select(); }, { class: "rename" }),
        button(t("passkeys.delete"), name, (e) => remove(x, e.currentTarget), { class: "danger" })));
  }
  function draw() {
    if (!got && !bad) return;
    const head = el("h3", {}, t("passkeys.title"));
    if (bad) {
      box.replaceChildren(head, el("p", { class: "error", role: "alert" }, t("passkeys.failed", { why: friendly(bad) })), el("button", { type: "button", onclick: load }, t("retry")));
      return;
    }
    const about = note() && got.some((x) => x.id === last.id && !opens(x)) && el("p", { id: "passkeys-note" }, t(note()));
    const typing = box.contains(document.activeElement) && document.activeElement.tagName === "INPUT";
    box.replaceChildren(head,
      ...(got.length ? [el("ul", { class: "set-list" }, got.map(row)), el("p", { class: "help" }, t("passkeys.help"))] : [el("p", { class: "help" }, t("passkeys.none"))]), ...(about ? [about] : []),
      el("button", { type: "button", id: "passkeys-add", onclick: () => add(), disabled: busy }, t(busy ? "passkeys.adding" : "passkeys.add")),
      el("p", { id: "passkeys-msg", class: "error", role: "alert" }));
    if (typing) box.querySelector("form input")?.focus();
  }
  const focusRow = (id, on = "button") => (box.querySelector(`[data-id="${id}"] ${on}`) ?? $("passkeys-add") ?? $("set-heading")).focus();
  const visible = () => !box.closest("[hidden]") && $("settings-sheet").open;
  function stopRenaming(id) { renaming = null; draw(); focusRow(id, ".rename"); }

  // Confirm first when it is asked for, then the browser's own window, without starting over.
  // at: where it says why it did not work.
  async function add(at = "passkeys-msg") {
    if (busy) return;
    busy = true; last = null; draw();
    let error = null, made = null, closed = false, can = null;
    try {
      const first = async () => { closed = !await confirmMe({ ...what, email: what.email() }); return !closed; };
      // What it gives for 🔒 is not kept: some programs only set that up when it is asked for here.
      const register = async () => {
        try {
          const { challengeId, payload, opens: says } = await make(sb);
          can = says;
          ({ data: made, error } = await sb.auth.passkey.verifyRegistration({ challengeId, credential: payload }));
        } catch (e) { made = null; error = e; }
      };
      if (!proof && await needed(sb)) await first();
      if (!closed) {
        await register();
        // Too long ago by the time the browser was done. Auth answers that with a 500 like any other: ask the database.
        if (error?.status >= 500 && await needed(sb) && await first()) await register();
      }
    } catch (e) { error = e; }
    busy = false;
    if (closed) error = null;
    if (made && !error) {
      await endProof();
      // Auth names it after the app that keeps it, when it knows that one.
      const own = deviceName(navigator.userAgent);
      if (nameOf(made) === "Passkey" && own !== t("devices.unknown")) await sb.auth.passkey.update({ passkeyId: made.id, friendlyName: own }).catch(() => { /* it is called Passkey then */ });
      last = { id: made.id, opens: can };
      what.added();
      toast(t("passkeys.added")); // whether it opens 🔒 channels stands under the list
      await load();
    } else {
      draw();
      if (error) {
        if (error.code === "session_not_found") stillIn();
        if (at === "passkeys-msg") await loading; // the list may still be on its way, and is drawn over it
        const place = $(at), words = () => why(error, "add", friendly) || "";
        if (place) say(place, words); else if (words()) toast(words(), 8000); // no list: it couldn't be read
      }
    }
    if (visible()) $("passkeys-add")?.focus();
  }
  async function rename(x, input) {
    const name = input.value.trim();
    if (!name || name === nameOf(x)) { stopRenaming(x.id); return; }
    const { error } = await sb.auth.passkey.update({ passkeyId: x.id, friendlyName: name }).catch((e) => ({ error: e }));
    if (error && !gone(error)) { toast(t("passkeys.rename.failed", { why: friendly(error) }), 8000); input.focus(); return; }
    renaming = null;
    if (error) toast(t("passkeys.gone"));
    await load();
    if (visible()) focusRow(x.id, ".rename");
  }
  const gone = (error) => error.code === "webauthn_credential_not_found" || error.status === 404;
  async function remove(x, btn) {
    const name = nameOf(x), too = opens(x);
    if (!await ask(t("passkeys.delete.ask", { name }), [t("passkeys.delete.text"), ...(too ? [t("passkeys.delete.opens")] : []), t("passkeys.delete.more")], t("passkeys.delete"))) { btn.focus(); return; }
    btn.disabled = true;
    const { error } = await sb.auth.passkey.delete({ passkeyId: x.id }).catch((e) => ({ error: e }));
    btn.disabled = false;
    if (error && !gone(error)) { toast(t("passkeys.delete.failed", { why: friendly(error) }), 8000); btn.focus(); return; }
    toast(t(error ? "passkeys.gone" : "passkeys.deleted", { name }));
    if (too) what.changed?.();
    await load();
    if (visible()) ($("passkeys-add") ?? $("set-heading")).focus();
  }
  // ---- the line above the messages, for an account that has none yet ----
  const go = $("passkey-tip-go"), no = $("passkey-tip-no");
  go.addEventListener("click", async () => {
    go.disabled = no.disabled = true; say(go, () => t("passkeys.adding")); say($("passkey-tip-msg"), () => "");
    await add("passkey-tip-msg");
    go.disabled = no.disabled = false; say(go, () => t("passkeys.add"));
    if (!$("passkey-tip").hidden) go.focus();
  });
  // Only where one press adds it: not when a code would be asked for first, nor when any of it can't be told.
  async function offer(may) {
    await load();
    if (got?.length !== 0 || await needed(sb) !== false || !may()) return;
    say($("passkey-tip-msg"), () => ""); $("passkey-tip").hidden = false;
  }
  return { load, draw, offer, add: () => add(), any: () => !!got?.length };
}
