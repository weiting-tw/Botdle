// "🔒 頻道" in the account window: making keys, the recovery code, and opening them on another
// device, also with a passkey; secret-rooms.js adds the channels, secret-share.js sharing from them. app.js loads this only for an account the server lets use it.
import { t, parts, say, date } from "./i18n.js";
import { Vault } from "./e2e/vault.js";
import { ask as askPasskey } from "./e2e/prf.js";
import { roomPages, WHY } from "./secret-rooms.js";
import { sharePages } from "./secret-share.js";

const RECOVERY = { bad_recovery_code: "e2e.code.form", recovery_failed: "e2e.code.wrong" };
// Why a passkey was not let open the keys. The server's refusals start with a word: "e2e_limit: ...".
const REFUSED = { e2e_limit: "e2e.passkey.why.moved", e2e_malformed: "e2e.passkey.why.moved", e2e_identity_changed: "e2e.passkey.why.keys",
  e2e_passkey_gone: "e2e.passkey.why.gone", e2e_off: "e2e.passkey.why.off", PGRST202: "e2e.passkey.why.off" };

// From app.js: sb, user (id), el, ask, copyChip, cmdRow, learnMore, openSheet, closeSheet, friendly, toast,
// held (the passkey they signed in with, { passkey, prf }, or null), gone (whether they have left since), passkeysOn (whether
// passkeys are on offer), copied (which passkeys open the keys may have changed), toPasskeys (opens the list of them in the settings), addPasskey (the same, and starts adding one), changed (draw and read again), account (the signed-in user), saving (a promise: signing out waits for it), inside (who is in the channel now, to tell when that changes), who is who: personName, botName, channelName, faceOf, notInLocked, askSealed (which words remind of --sealed for a bot), byMcp, around,
// and for sharing: writer, when, isLocked, within, goTo (a message), goChannel.
export const openSecret = (app) => new Secret(app).start();

// On the login page: keys that are still here, and a way to take them off this device.
export async function leftKeys({ el, ask, toast, friendly }) {
  const owners = await Vault.owners();
  if (!owners.length) return null;
  const box = el("div", { id: "left-keys" }, el("p", { class: "help", "data-i18n": "e2e.left" }, t("e2e.left")),
    el("button", { type: "button", class: "small-btn", "data-i18n": "e2e.left.go", onclick: async () => {
      if (!await ask(t("e2e.left.ask"), t("e2e.out.text"), t("e2e.left.go"))) return;
      try { for (const user of owners) await Vault.leave(user); box.remove(); toast(t("e2e.left.done")); }
      catch (e) { toast(t("e2e.out.failed", { why: friendly(e) }), 8000); }
    } }, t("e2e.left.go")));
  return box;
}

// Before signing out, when Secret isn't there to ask: its loading failed, or the server never answered.
export const leaveKeys = async (user, app, words = "e2e.out.text", known = false) => {
  // known: whether there were some. Storage that can't be read has otherwise given none.
  if (!await Vault.owners().then((all) => all.includes(user), () => known)) return true;
  if (!await app.ask(t("e2e.out.ask"), t(words), t("side.signout"), false)) return false;
  try { await Vault.leave(user); } catch (e) { app.toast(t("e2e.out.failed", { why: app.friendly(e) }), 8000); return false; }
  return true;
};

// The passkeys that opened keys that are over, by person: their ids, until they are deleted. The list in the settings
// marks them, also once they were set up again: until then, they carry the old keys too.
const OLD = "botdle.old-passkeys.", oldHere = new Map(); // oldHere: storage may be blocked: until the page closes
function readOld(user) {
  if (oldHere.has(user)) return oldHere.get(user);
  try { const ids = JSON.parse(localStorage.getItem(OLD + user)); return Array.isArray(ids) ? ids.filter((x) => typeof x === "string") : []; } catch { return []; }
}
function keepOld(user, ids) {
  oldHere.delete(user);
  try { if (ids.length) localStorage.setItem(OLD + user, JSON.stringify(ids)); else localStorage.removeItem(OLD + user); } catch { oldHere.set(user, ids); }
}

const SLOW = 1500; // ms before a button that says yes can be pressed

class Secret {
  constructor(app) {
    Object.assign(this, app);
    this.friendly = (e) => this.why(e) ?? app.friendly(e);
    this.vault = new Vault(app.sb, app.user, (id) => this.lookAgain(id));
    this.sent = new Map(); // by key of a share record: { row, at } of the message it went out as
    this.over = false; // signed out: nothing that was still on its way may draw
    // passkeys that came with what can open the keys: `held` from signing in, `asked` from a button in this
    // window, for as long as it is open. Neither is stored, and both go as soon as they have been of use.
    this.asked = null;
    this.checks = []; // for robots, one for each button of the page that was pressed
  }
  async start() {
    const { el } = this;
    this.row = el("section", { id: "me-e2e", class: "set-row", "aria-labelledby": "me-e2e-title" });
    this.body = el("div", { class: "sheet-body", id: "e2e-body" });
    this.heading = el("h2", { id: "e2e-title", tabindex: "-1" });
    this.sheet = el("dialog", { id: "e2e-sheet", class: "sheet", "aria-labelledby": "e2e-title" },
      el("div", { class: "sheet-head" }, this.heading,
        el("button", { type: "button", class: "icon-btn sheet-close", "data-i18n-label": "close", "aria-label": t("close"), onclick: () => this.shut() }, el("span", { class: "i i-x" }))),
      this.body);
    // Closed half way: the code on it is gone, and so are the keys made for it. Keys that are being
    // saved right now still come, so whoever waits for them is told then.
    // When the finger that is down went down, for buttons that must not be pressed by accident (slow()).
    this.sheet.addEventListener("pointerdown", () => { this.down = performance.now(); }, true);
    this.sheet.addEventListener("click", () => { this.down = null; });
    this.sheet.addEventListener("close", () => { this.vault.drop(); this.asked = null; this.asking?.abort(); this.clear(); this.body.replaceChildren();
      const { page } = this; this.page = this.sharing = null;
      if (page === "renewed") this.goOn(true); else if (!this.busy) this.then = null; // that page was the last thing in the way
    });
    document.getElementById("me-account").after(this.row);
    document.body.append(this.sheet);
    this.keptNow(this.account());
    if (this.hereLater().length) this.keepLater(); // the account didn't get it the last time
    await this.reload();
    return this;
  }
  async reload() {
    this.failed = null;
    try {
      await this.vault.load();
      if (this.held && this.vault.state === "locked" && !this.tried && await this.openHeld()) { await this.vault.load(); if (!this.over && !this.gone?.()) this.toast(t("e2e.opened")); }
    } catch (e) { this.failed = e; this.vault.rooms = null; }
    // With keys here, right or old, it is of no use any more. Without, the recovery code can still let it open them.
    if (!this.failed && ["ready", "replaced"].includes(this.vault.state)) this.held = null;
    if (!this.over) { this.drawRow(); this.changed(); this.copied?.(); }
  }
  // Signed in with a passkey that opens the keys: nothing else is needed. If not, everything goes on with the recovery code.
  async openHeld() {
    this.tried = true;
    try { return await this.vault.openWith(this.held, () => !this.over && !this.gone?.()); }
    catch (e) { console.warn("🔒", e?.code ?? e?.name); return false; }
  }
  // For the list of passkeys: the ids of those that open the keys, or null when there is no telling.
  opens() { return this.failed || !this.vault.copies ? null : new Set(this.vault.copies.map((c) => c.passkey_id)); }
  // And of those that opened the keys before these. oldLeft: which passkeys there still are.
  old() { return new Set(readOld(this.user)); }
  oldLeft(ids) { const all = readOld(this.user), left = all.filter((x) => ids.includes(x)); if (left.length < all.length) keepOld(this.user, left); }
  // One of them was deleted there, and its copy with it.
  async lookCopies() { await this.vault.readCopies(); if (!this.over) { this.redraw(); this.changed(); this.copied?.(); } }
  // What a refusal of the encryption says to a person, or null for any other error.
  why(e) { return e?.name === "E2EError" ? t(WHY[e.code] ?? "e2e.why.other") : e?.name === "StaleError" ? t("e2e.why.tab") : null; }
  stop() { this.over = true; this.held = this.asked = null; this.asking?.abort(); this.clear(); this.vault.forgetHere(); this.row.remove(); this.sheet.remove(); }
  redraw() { this.drawRow(); if (this.sheet.open && !this.busy && !["code", "renewed", "room_compare", "room_rest", "room_share", "room_share_preview", "room_share_done"].includes(this.page)) this.showAgain(); } // a code that is shown stays: nothing else has it
  // The same page once more: what was unfolded on it stays so.
  showAgain() {
    const folds = () => [...this.body.querySelectorAll("details")], open = folds().map((d) => d.open);
    this.show(this.page); folds().forEach((d, i) => { d.open = !!open[i]; });
  }

  drawRow() {
    const { el } = this, state = this.failed ? "failed" : this.vault.state, had = this.row.contains(document.activeElement);
    this.row.replaceChildren(
      el("span", {}, el("span", { id: "me-e2e-title" }, t("e2e.title")),
        el("small", {}, this.failed ? t("e2e.state.failed", { why: this.friendly(this.failed) }) : t(`e2e.state.${this.byPasskey(state)}`))),
      el("button", { type: "button", class: "small-btn", onclick: () => (this.failed ? this.retry() : this.open()) }, t(this.failed ? "retry" : `e2e.go.${this.byPasskey(state)}`)));
    if (had) this.row.querySelector("button").focus();
  }
  // `then`: where to go once the keys are here, for a window that opened this one over itself.
  open(then = null, page = this.vault.state) {
    if (this.failed) { this.again(then); return; }
    this.then = then; this.openSheet("e2e-sheet"); this.show(page);
  }
  // Read again. What still can't be read is said each time: the page itself looks as it did before.
  async retry() {
    await this.reload();
    if (!this.over && this.failed) this.toast(t("e2e.state.still", { why: this.friendly(this.failed) }));
    return !this.over && !this.failed;
  }
  // The keys couldn't be read: whether there are any isn't known, so nothing is offered before that.
  async again(then = null) {
    if (!await this.retry()) return;
    if (this.vault.state === "ready") { this.then = then; this.goOn(true); }
    else this.open(then);
  }
  // For the question about signing out a device (devices.js): the account has keys, here or elsewhere.
  get hasKeys() { return !this.failed && this.vault.state !== "new"; }
  renew() { this.open(null, "renew"); }

  // The checks for robots of the page that goes: nothing of them is left.
  clear() { for (const check of this.checks.splice(0)) check.stop(); }
  // The browser tells of the closing only later, and a code must not stay on the page until then.
  shut() { this.clear(); this.body.replaceChildren(); this.closeSheet("e2e-sheet"); }

  // ---- the pages of the window ----
  show(page, ...more) {
    this.asking?.abort(); this.clear();
    if (["ready", "check", "passkey"].includes(page)) this.asked = null; // gone back
    this.page = page;
    this.heading.replaceChildren(...(page.startsWith("room_") ? [this.el("span", { class: "i i-lock" }), ` ${this.channelName(this.room)}`] : [t(page === "renewed" ? "e2e.renewed" : "e2e.title")]));
    this.body.replaceChildren(...this[`page_${page}`](...more).filter(Boolean));
    this.body.scrollTop = 0;
  }
  // A form with one box for the code. `then` gets what was typed, and the box is emptied.
  // The other codes, those of channels, have a note of their own and small letters. more: what else stands over the
  // button, and whether the page has another one that comes first. saves: whether what is typed is for saving something.
  codeForm(label, yes, then, after = null, other = null, { more = [], second = false, saves = false, why: whyOf = this.friendly } = {}) {
    const { el } = this;
    const box = el("input", { type: "text", required: true, autocomplete: "off", autocapitalize: other ? "off" : "characters", autocorrect: "off", spellcheck: "false", "aria-describedby": "e2e-never",
      placeholder: other?.holder ?? "XXXX-XXXX-…", class: `e2e-code-box${other ? "" : " caps"}` });
    const msg = el("p", { class: "error", role: "alert" }), go = el("button", { class: second ? "wide" : "primary wide" }, yes);
    return el("form", { onsubmit: async (e) => {
      e.preventDefault();
      go.disabled = this.busy = true; say(msg, () => "");
      try { await then(box.value); box.value = ""; if (!this.over) after?.(); }
      catch (err) {
        const key = RECOVERY[err.code], why = () => key ? t(key) : saves ? t("save.failed", { why: whyOf(err) }) : whyOf(err);
        if (!this.over) { if (msg.isConnected) say(msg, why); else this.toast(why()); } // gone back meanwhile: said over the page they are on
      }
      go.disabled = this.busy = false;
    } }, el("label", { class: "field" }, label, box), other?.note ?? this.never(), ...more, msg, go);
  }
  // A button that comes up where another one was just pressed: a second press of that one must not reach it.
  slow(label, press, kind = "primary wide") {
    const button = this.el("button", { type: "button", class: kind, disabled: true, onclick: (e) => {
      if (e.detail && this.down !== null && this.down < ready) return; // begun before it could be pressed
      press(button);
    } }, label);
    let ready = Infinity;
    setTimeout(() => { ready = performance.now(); button.disabled = false; }, SLOW);
    return button;
  }
  never() { return this.el("p", { class: "help", id: "e2e-never" }, t("e2e.never")); }
  // model: also what a bot passes on, unless the page says that itself.
  protects(model = true) {
    const { el } = this, list = (keys) => el("ul", { class: "e2e-list" }, keys.map((k) => el("li", {}, parts(k))));
    return [el("h3", {}, t("e2e.does")), list(["e2e.does.server", "e2e.does.bots", "e2e.does.change"]),
      el("h3", {}, t("e2e.doesnt")), list(["e2e.doesnt.page", ...(model ? ["e2e.doesnt.model"] : []), "e2e.doesnt.names", "e2e.doesnt.people"]),
      model ? el("p", { class: "help" }, t("e2e.unreviewed")) : null];
  }
  // Put away until it is pressed.
  fold(name, when, ...inside) {
    const { el } = this;
    return el("details", { class: "e2e-fold" }, el("summary", {}, el("span", {}, el("b", {}, name), when && el("small", {}, when))), el("div", { class: "e2e-folded" }, ...inside));
  }
  start_(yes) { return this.el("button", { type: "button", class: "primary wide", onclick: async (e) => {
    e.target.disabled = true;
    const from = this.page;
    try {
      const code = await this.vault.begin();
      // Gone from here meanwhile: the code must not be drawn. On "code" this one is newer, and its keys are the ones kept.
      if (this.over || !this.sheet.open || ![from, "code"].includes(this.page)) this.vault.drop(); else this.show("code", code);
    } catch (err) { this.toast(t("save.failed", { why: this.friendly(err) })); e.target.disabled = false; }
  } }, yes); }
  done(said, ms) {
    if (this.failed) { this.then = null; this.shut(); this.toast(t("e2e.kept.failed", { why: this.friendly(this.failed) }), 8000); return; } // the row and the channel offer to try again
    if (this.vault.state === "ready") this.goOn(this.sheet.open);
    else { this.show(this.vault.state); this.heading.focus(); }
    this.toast(said, ms);
  }
  // Nothing is left to do with the keys, so what comes next is not behind this window: whoever waits, the
  // settings it was opened from, or the open channel, which a new device may have to check first.
  // `here`: whether the person was still here, or had gone back while the keys were being saved.
  goOn(here) {
    const { then } = this, settings = document.getElementById("settings-sheet").open, { channel } = this.around();
    if (here && !then && !settings && this.status(channel).state === "confirm") {
      this.openRoom(channel);
      this.heading.focus(); // or a screen reader says nothing of the page that took the place of the other
      return;
    }
    this.then = null; this.shut();
    if (then) then(here); else if (settings) this.row.querySelector("button").focus(); // the one that had it is drawn anew
  }

  // Kept first, then read: what goes wrong after that doesn't mean that the code was wrong.
  async keep(save, worked = () => true) { await save(); if (!this.over && worked()) await this.reload(); }

  // ---- opening them with a passkey ----
  // Set up elsewhere, and there is a passkey that may open them, other than the one they came with: said in the texts.
  byPasskey(state) { return state === "locked" && this.passkeyWay() ? "locked.passkey" : state; }
  // Also beside one that was tried: the copies of another one can still open them. Keys that are here change only with the code.
  passkeyWay() { const { key } = this; return this.vault.state === "locked" && !!globalThis.PublicKeyCredential && !!this.vault.copies?.some((c) => !key || c.backup?.passkey !== key.passkey); }
  get key() { return this.vault.copies ? this.asked ?? this.held : null; } // no copies to be had: as if there were no passkeys
  // Under the box for the code: from now on this passkey opens them too. Without one at hand, as after signing in by
  // mail, a button that asks for it (offer) and then gives way to that. fresh: for keys that are only being made.
  alsoPasskey(save, said, saidBoth, { fresh = false, offer = true } = {}) {
    const { el } = this, box = el("input", { type: "checkbox" }), place = el("div", { class: "e2e-also", hidden: true });
    let failed = null, wants = false, key = null;
    box.checked = true; box.setAttribute("aria-describedby", "e2e-reads e2e-full"); // who can read then, and which one goes
    const has = (one) => {
      const old = fresh ? null : this.vault.oldestOf(one);
      key = one; place.hidden = false;
      place.replaceChildren(...[el("label", { class: "check" }, box, el("span", {}, t("e2e.passkey.also"))), this.reads(), old && this.fullNote(old)].filter(Boolean));
    };
    if (this.key) has(this.key);
    else if (offer) this.anyPasskey().then((any) => {
      if (any && !key) { place.append(...this.passkeyBtn(t("e2e.passkey.too"), (held) => { this.asked = held; has(held); box.focus(); }, "small-btn", fresh)); place.hidden = false; }
    });
    return {
      more: [place],
      then: (typed) => this.keep(async () => {
        this.asking?.abort(); // the code came first
        wants = !!key && box.checked;
        failed = await save(typed, wants ? key : null);
        this.held = this.asked = null; // used, or not wanted
      }),
      after: () => failed ? this.done(t("e2e.passkey.notadded", { why: this.whyNot(failed) }), 10000) : this.done(t(wants ? saidBoth : said)),
    };
  }
  // Whether this account has a passkey that could be asked for. null when that can't be told, or they are off.
  async anyPasskey() {
    if (!this.vault.copies || !globalThis.PublicKeyCredential) return null;
    try { return await this.passkeysOn?.() ? (await this.sb.auth.passkey.list()).data.length > 0 : null; } catch { return null; }
  }
  reads() { return this.el("p", { class: "help", id: "e2e-reads" }, t("e2e.passkey.reads")); }
  fullNote(old) { return this.el("p", { class: "help", id: "e2e-full" }, t("e2e.passkey.full", { day: date(old.created_at, { year: "numeric", month: "short", day: "numeric" }) })); }
  // Why a passkey didn't come to use. Never what the error holds, only words for its kind. "" when they closed the window.
  whyNot(e) {
    const code = e?.code ?? "", key = REFUSED[/^e2e_\w+/.exec(e?.message ?? "")?.[0]] ?? REFUSED[code];
    if (key) return t(key);
    if (code === "ERROR_CEREMONY_ABORTED") return "";
    if (e?.cause?.name === "NotAllowedError" || /^ERROR_AUTHENTICATOR_/.test(code)) return t("e2e.passkey.stopped");
    if (/^webauthn_challenge_/.test(code)) return t("passkeys.slow");
    if (code === "passkey_disabled" || /^ERROR_/.test(code)) return t("e2e.passkey.off");
    return this.friendly(e);
  }
  // It signs in, but gives nothing to open the keys with. No fault of theirs, so it doesn't look like one. One that has a
  // copy opens them elsewhere, and only of such a one is it known which it is in the list, so its name can be said: the
  // list has no credential ids. stay: a code stands on the page that leaving would lose.
  noneNote(box, credential, stay) {
    const { el } = this, which = el("p", {}), next = el("p", {}), copy = this.vault.copies?.find((c) => c.backup?.passkey === credential);
    say(which, () => t("e2e.passkey.none")); say(next, () => t(copy ? "e2e.passkey.none.elsewhere" : stay ? "e2e.passkey.none.later" : "e2e.passkey.none.add"));
    box.replaceChildren(...[which, next, !copy && !stay && el("button", { type: "button", class: "small-btn", onclick: () => { this.shut(); this.addPasskey(); } }, t("passkeys.add"))].filter(Boolean));
    if (copy) this.namesOf([copy.passkey_id], null).then(([name]) => { if (name && which.isConnected) say(which, () => t("e2e.passkey.none.named", { name })); }); // comes when it is known
  }
  // Asks for a passkey. `then` gets it, and gives what there is to say when that was not enough. stay: see noneNote().
  passkeyBtn(label, then, look = "primary wide", stay = false) {
    const { el } = this, msg = el("p", { class: "error", role: "alert" }), none = el("div", { class: "e2e-none", role: "status" });
    // To Auth this is a sign-in too, and it may want to know that a person is here (human.js).
    const slot = el("div", { class: "human-check shut" }, el("p", { role: "status" }), el("div"), el("button", { type: "button", hidden: true, "data-i18n": "human.retry" }, t("human.retry")));
    // Loaded with the button and not at the press: Safari wants the passkey right after that. Nothing of Cloudflare's comes with it.
    let human = null, openCheck = null;
    const load = () => import("./human.js").then((m) => { openCheck = m.openCheck; }).catch(() => {});
    load();
    const go = el("button", { type: "button", class: look, onclick: async () => {
      if (this.busy) return;
      this.asking?.abort(); // it waited for the person
      const mine = this.asking = new AbortController(), here = () => !this.over && !mine.signal.aborted && this.sheet.open;
      mine.signal.addEventListener("abort", () => human?.cancel(), { once: true });
      go.disabled = true; say(msg, () => ""); none.replaceChildren();
      try {
        if (!openCheck) await load(); // not there yet, or it could not be loaded then
        if (!human && openCheck && here() && slot.isConnected) this.checks.push(human = openCheck(slot));
        const run = (captchaToken) => askPasskey(this.sb, { signal: mine.signal, captchaToken }).then((got) => ({ got }), (error) => ({ error }));
        const { got, error, stopped } = human ? await human.pass(run, (yes) => { go.disabled = !yes; }) : await run();
        if (stopped) return;
        human?.stop(); // nothing of it stays
        if (error) throw error;
        const { held, payload } = got;
        const words = here() && held ? await then(held, here) : null;
        if (words && here()) say(msg, words); else if (!held && here()) this.noneNote(none, payload.id, stay);
      } catch (e) { if (here()) say(msg, () => this.whyNot(e)); }
      if (this.asking === mine) this.asking = null;
      go.disabled = false;
      if (here() && go.isConnected) go.focus(); // disabled, it had lost it
    } }, label);
    return [go, msg, none, slot];
  }
  // The same as with the code from here on: kept, read again, and on to what is left to check.
  async openAsked(held, here) {
    this.busy = true;
    try {
      let opened = false;
      await this.keep(async () => { opened = await this.vault.openWith(held, here); }, () => opened);
      if (this.over) return null;
      if (opened) { this.held = this.asked = null; this.busy = false; this.done(t("e2e.opened")); return null; }
    } finally { this.busy = false; }
    if (this.vault.state !== "locked") return () => t("e2e.locked.unopened");
    if (here()) { this.asked = held; this.show("locked"); this.heading.focus(); } // which says why, and offers to let it
    return null;
  }

  page_new() {
    return [this.leaveBack(), this.el("p", {}, t("e2e.new.lead")), this.el("p", {}, t("e2e.doesnt.model")), this.learnMore(this.el("div", { class: "e2e-facts" }, this.protects(false))), this.el("p", { class: "help" }, t("e2e.unreviewed")), this.start_(t("e2e.new.go"))];
  }
  page_code(code) {
    const { el } = this, old = [...this.opens() ?? []]; // passkeys that open the keys these ones take the place of
    const also = old.length ? this.instead(old) : this.alsoPasskey((typed, held) => this.vault.finish(typed, held), "e2e.made", "e2e.made.also", { fresh: true });
    return [this.leaveBack(), el("p", {}, parts("e2e.code.lead")),
      el("div", { class: "e2e-code", translate: "no" }, el("code", {}, code.split("-").map((four, i, all) => el("span", {}, i < all.length - 1 ? `${four}-` : four))), this.copyChip(code, "code")),
      el("p", { class: "help" }, parts("e2e.code.lost")),
      this.codeForm(t("e2e.code.again"), t("e2e.code.done"), also.then, also.after, null, { ...also, saves: true })];
  }
  // New keys where passkeys opened the old ones: those are to be replaced, so none is offered here, and a last page says how.
  instead(old) {
    const names = this.namesOf(old); // asked for now, so that the page has them when it comes
    return {
      then: (typed) => this.keep(async () => { await this.vault.finish(typed); keepOld(this.user, [...new Set([...readOld(this.user), ...old])]); this.held = this.asked = null; }),
      after: () => {
        if (this.failed || this.vault.state !== "ready") { this.done(t("e2e.made")); return; }
        if (!this.sheet.open) { this.goOn(false); this.toast(t("e2e.renewed.toast"), 10000); return; } // gone back while they were saved
        this.show("renewed", names); this.heading.focus();
      },
    };
  }
  // [] when that can't be told.
  async namesOf(ids, unnamed = "Passkey") {
    try { return (await this.sb.auth.passkey.list()).data.filter((x) => ids.includes(x.id)).map((x) => x.friendly_name || unnamed); } catch { return []; }
  }
  page_renewed(names) {
    const { el } = this, which = el("div", { class: "e2e-old", hidden: true });
    names.then((all) => {
      which.hidden = !all.length;
      which.replaceChildren(el("p", {}, t("e2e.renewed.which")), el("ul", { class: "e2e-list" }, all.map((name) => el("li", {}, name))));
    });
    return [el("p", {}, parts("e2e.renewed.lead")), which,
      el("ol", { class: "e2e-list" }, ["e2e.renewed.delete", "e2e.renewed.add", "e2e.renewed.let"].map((k) => el("li", {}, parts(k)))),
      this.slow(t("e2e.renewed.go"), () => {
        const { then } = this;
        this.page = null; this.shut(); // not on to what came next: that waits under the settings
        then?.(true); this.toPasskeys();
      }),
      this.slow(t("e2e.renewed.later"), () => this.shut(), "wide")]; // this page comes only once
  }
  page_locked() {
    const { el, key } = this, way = this.passkeyWay(), also = this.alsoPasskey((typed, held) => this.vault.restore(typed, held), "e2e.opened", "e2e.opened.also", { offer: !way });
    // It has a copy and it is still locked here: that copy didn't open. Without one, it was never let open them.
    const tried = !!key && this.vault.copiesOf(key).length > 0;
    const lead = way ? (!key ? "e2e.locked.passkey.lead" : tried ? "e2e.locked.other.lead" : "e2e.locked.other.new") : !key ? "e2e.locked.lead" : tried ? "e2e.locked.unopened" : "e2e.locked.held";
    return [this.leaveBack(), el("p", {}, t(lead)),
      way && el("div", { class: "e2e-way" }, this.passkeyBtn(t(key ? "e2e.passkey.other" : "e2e.passkey.open"), (held, here) => this.openAsked(held, here)), el("p", { class: "e2e-or" }, t("e2e.or"))),
      this.codeForm(t("e2e.code.enter"), t(way ? "e2e.locked.go.code" : "e2e.locked.go"), also.then, also.after, null, { more: also.more, second: way }),
      el("button", { type: "button", class: "link-btn", onclick: () => this.show("renew") }, t("e2e.lost.go"))];
  }
  page_replaced() {
    return [this.leaveBack(), this.el("p", { class: "warn-box" }, parts("e2e.replaced.lead")), ...this.page_locked().slice(2)];
  }
  page_ready() {
    const { el } = this, number = el("code", { class: "e2e-number", translate: "no" });
    this.vault.number().then((n) => this.drawNumber(number, n), () => { number.textContent = "—"; });
    // Where the server has no place for the copies yet, or passkeys are off, there is nothing to offer.
    const passkey = el("button", { type: "button", class: "small-btn", hidden: true, onclick: () => this.show("passkey") }, t("e2e.passkey.go"));
    // Without a passkey there is nothing to pick: it says to add one first.
    const first = el("p", { class: "help", hidden: true }, t("e2e.passkey.first"));
    this.anyPasskey().then((any) => { passkey.hidden = !any; first.hidden = any !== false; });
    return [el("p", {}, t("e2e.ready.lead")),
      this.fold(t("e2e.number"), t("e2e.number.when"), number, el("p", { class: "help" }, t("e2e.number.help"))),
      this.fold(t("e2e.facts"), null, this.protects()),
      el("div", { class: "e2e-more" }, el("button", { type: "button", class: "small-btn", onclick: () => this.show("check") }, t("e2e.check.go")), passkey), first,
      el("div", { class: "e2e-last" }, el("button", { type: "button", class: "link-btn", onclick: () => this.show("renew") }, t("e2e.renew.go")), el("p", { class: "help" }, t("e2e.renew.when")))];
  }
  drawNumber(box, n) { box.replaceChildren(...n.split(" ").flatMap((five, i) => [i ? " " : "", this.el("span", {}, five)])); }
  page_check() {
    return [this.back(), this.el("p", {}, t("e2e.check.lead")),
      this.codeForm(t("e2e.code.enter"), t("e2e.check.yes"), (typed) => this.vault.tryCode(typed), () => { this.toast(t("e2e.check.ok")); this.show("ready"); })];
  }
  // Letting a passkey open them: first the passkey, then the recovery code, since the keys can't be read out here.
  page_passkey() {
    return [this.back(), this.el("p", {}, t("e2e.passkey.lead")), this.reads(), this.el("p", { class: "help" }, t("e2e.passkey.code.first")),
      ...this.passkeyBtn(t("e2e.passkey.pick"), async (held, here) => {
        if (await this.vault.opens(held)) return () => t("e2e.passkey.already");
        if (here()) { this.asked = held; this.show("passkey_code"); this.body.querySelector("form input").focus(); }
        return null;
      })];
  }
  page_passkey_code() {
    const { asked } = this, old = this.vault.oldestOf(asked);
    return [this.back("ready"), this.el("p", {}, t("e2e.passkey.code")),
      this.codeForm(t("e2e.code.enter"), t(old ? "e2e.passkey.replace" : "e2e.passkey.add"), async (typed) => {
        try { await this.vault.addPasskey(typed, asked); }
        catch (e) { if (this.asked === asked && this.vault.oldestOf(asked)?.id !== old?.id) this.show("passkey_code"); throw e; } // which one goes is another one now: it says so first
        finally { if (!this.over) this.copied?.(); }
      }, () => { this.asked = null; this.toast(t("e2e.passkey.added")); if (this.sheet.open && this.page === "passkey_code") this.show("ready"); }, null, { more: old ? [this.fullNote(old)] : [], saves: true, why: (e) => this.whyNot(e) })];
  }
  // New keys, because the code or a device is lost.
  page_renew() {
    const { el } = this;
    return [this.back(), this.vault.state === "locked" && this.passkeyWay() && el("p", {}, parts("e2e.renew.try")),
      el("div", { class: "warn-box" }, el("p", {}, parts("e2e.renew.lead")), el("p", {}, parts("e2e.renew.alone"))),
      this.learnMore(el("p", {}, t("e2e.renew.old")), this.vault.copies?.length ? el("p", {}, t("e2e.renew.passkeys")) : null),
      this.start_(t("e2e.renew.yes"))];
  }
  back(to = this.vault.state) { return this.backBtn(() => this.show(to)); }
  leaveBack() { return this.then && this.backBtn(() => this.shut()); } // to the window underneath, if one waits
  backBtn(onclick) { return this.el("button", { type: "button", class: "link-btn", onclick }, t("e2e.back")); }

  // ---- signing out ----
  // False when the person stays. The keys go first: that needs no network, see docs/e2e-encryption.md.
  // By what is on the device, not by the state: that can't be told when the server didn't answer.
  leave() { return leaveKeys(this.user, this, this.vault.copies?.length ? "e2e.out.text.passkey" : "e2e.out.text", ["ready", "replaced"].includes(this.vault.state)); }
}
for (const pages of [roomPages, sharePages]) Object.defineProperties(Secret.prototype, Object.getOwnPropertyDescriptors(pages));
