// "🔒 頻道" in the account window: making keys, the recovery code, and opening them on another
// device; secret-rooms.js adds the channels, secret-share.js sharing from them. app.js loads this only for an account the server lets use it.
import { t, parts, say } from "./i18n.js";
import { Vault } from "./e2e/vault.js";
import { roomPages, WHY } from "./secret-rooms.js";
import { sharePages } from "./secret-share.js";

const RECOVERY = { bad_recovery_code: "e2e.code.form", recovery_failed: "e2e.code.wrong" };

// From app.js: sb, user (id), el, ask, copyChip, cmdRow, openSheet, closeSheet, friendly, toast,
// changed (draw and read again), who is who: personName, botName, channelName, faceOf, byConnector, byMcp, around,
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

const SLOW = 1500; // ms before a button that says yes can be pressed

class Secret {
  constructor(app) {
    Object.assign(this, app);
    this.friendly = (e) => this.why(e) ?? app.friendly(e);
    this.vault = new Vault(app.sb, app.user, (id) => this.lookAgain(id));
    this.sent = new Map(); // by key of a share record: { row, at } of the message it went out as
    this.over = false; // signed out: nothing that was still on its way may draw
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
    this.sheet.addEventListener("close", () => { this.vault.drop(); this.body.replaceChildren(); this.page = this.sharing = null; if (!this.busy) this.then = null; });
    document.getElementById("me-account").after(this.row);
    document.body.append(this.sheet);
    await this.reload();
    return this;
  }
  async reload() {
    this.failed = null;
    try { await this.vault.load(); } catch (e) { this.failed = e; this.vault.rooms = null; }
    if (!this.over) { this.drawRow(); this.changed(); }
  }
  // What a refusal of the encryption says to a person, or null for any other error.
  why(e) { return e?.name === "E2EError" ? t(WHY[e.code] ?? "e2e.why.other") : e?.name === "StaleError" ? t("e2e.why.tab") : null; }
  stop() { this.over = true; this.vault.forgetHere(); this.row.remove(); this.sheet.remove(); }
  redraw() { this.drawRow(); if (this.sheet.open && !this.busy && !["code", "room_compare", "room_share", "room_share_preview", "room_share_done"].includes(this.page)) this.show(this.page); } // a code that is shown stays: nothing else has it

  drawRow() {
    const { el } = this, state = this.failed ? "failed" : this.vault.state, had = this.row.contains(document.activeElement);
    this.row.replaceChildren(
      el("span", {}, el("span", { id: "me-e2e-title" }, t("e2e.title"), " ", el("span", { class: "pill" }, t("e2e.trial"))),
        el("small", {}, this.failed ? t("e2e.state.failed", { why: this.friendly(this.failed) }) : t(`e2e.state.${state}`))),
      el("button", { type: "button", class: "small-btn", onclick: () => (this.failed ? this.reload() : this.open()) }, t(this.failed ? "retry" : `e2e.go.${state}`)));
    if (had) this.row.querySelector("button").focus();
  }
  // `then`: where to go once the keys are here, for a window that opened this one over itself.
  open(then = null, page = this.vault.state) {
    if (this.failed) { this.again(then); return; }
    this.then = then; this.openSheet("e2e-sheet"); this.show(page);
  }
  // The keys couldn't be read: whether there are any isn't known, so nothing is offered before that.
  async again(then = null) {
    await this.reload();
    if (this.over) return;
    if (this.failed) this.toast(t("e2e.state.failed", { why: this.friendly(this.failed) }));
    else if (this.vault.state === "ready") { this.then = then; this.goOn(true); }
    else this.open(then);
  }
  // For the question about signing out a device (devices.js): the account has keys, here or elsewhere.
  get hasKeys() { return !this.failed && this.vault.state !== "new"; }
  renew() { this.open(null, "renew"); }

  // The browser tells of the closing only later, and a code must not stay on the page until then.
  shut() { this.body.replaceChildren(); this.closeSheet("e2e-sheet"); }

  // ---- the pages of the window ----
  show(page, ...more) {
    this.page = page;
    this.heading.replaceChildren(...(page.startsWith("room_") ? [this.el("span", { class: "i i-lock" }), ` ${this.channelName(this.room)}`] : [t("e2e.title")]));
    this.body.replaceChildren(...this[`page_${page}`](...more).filter(Boolean));
    this.body.scrollTop = 0;
  }
  // A form with one box for the code. `then` gets what was typed, and the box is emptied.
  // The other codes, those of channels, have a note of their own and small letters.
  codeForm(label, yes, then, after = null, other = null) {
    const { el } = this;
    const box = el("input", { type: "text", required: true, autocomplete: "off", autocapitalize: other ? "off" : "characters", autocorrect: "off", spellcheck: "false", "aria-describedby": "e2e-never",
      placeholder: other?.holder ?? "XXXX-XXXX-…", class: `e2e-code-box${other ? "" : " caps"}` });
    const msg = el("p", { class: "error", role: "alert" }), go = el("button", { class: "primary wide" }, yes);
    return el("form", { onsubmit: async (e) => {
      e.preventDefault();
      go.disabled = this.busy = true; say(msg, () => "");
      try { await then(box.value); box.value = ""; if (!this.over) after?.(); }
      catch (err) {
        const key = RECOVERY[err.code], why = () => key ? t(key) : t("save.failed", { why: this.friendly(err) });
        if (!this.over) { if (msg.isConnected) say(msg, why); else this.toast(why()); } // gone back meanwhile: said over the page they are on
      }
      go.disabled = this.busy = false;
    } }, el("label", { class: "field" }, label, box), other?.note ?? this.never(), msg, go);
  }
  // A button that comes up where another one was just pressed: a second press of that one must not reach it.
  slow(label, press) {
    const button = this.el("button", { type: "button", class: "primary wide", disabled: true, onclick: (e) => {
      if (e.detail && this.down !== null && this.down < ready) return; // begun before it could be pressed
      press(button);
    } }, label);
    let ready = Infinity;
    setTimeout(() => { ready = performance.now(); button.disabled = false; }, SLOW);
    return button;
  }
  never() { return this.el("p", { class: "help", id: "e2e-never" }, t("e2e.never")); }
  protects() {
    const { el } = this, list = (keys) => el("ul", { class: "e2e-list" }, keys.map((k) => el("li", {}, parts(k))));
    return [el("h3", {}, t("e2e.does")), list(["e2e.does.server", "e2e.does.bots", "e2e.does.change"]),
      el("h3", {}, t("e2e.doesnt")), list(["e2e.doesnt.page", "e2e.doesnt.model", "e2e.doesnt.names", "e2e.doesnt.people"])];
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
  done(said) {
    if (this.failed) { this.then = null; this.shut(); this.toast(t("e2e.kept.failed", { why: this.friendly(this.failed) }), 8000); return; } // the row and the channel offer to try again
    if (this.vault.state === "ready") this.goOn(this.sheet.open);
    else { this.show(this.vault.state); this.heading.focus(); }
    this.toast(said);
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
  async keep(save) { await save(); if (!this.over) await this.reload(); }

  page_new() {
    return [this.leaveBack(), this.el("p", {}, t("e2e.new.lead")), this.el("div", { class: "e2e-facts" }, this.protects()), this.el("p", { class: "help" }, parts("e2e.trial.note")), this.start_(t("e2e.new.go"))];
  }
  page_code(code) {
    const { el } = this;
    return [this.leaveBack(), el("p", {}, parts("e2e.code.lead")),
      el("div", { class: "e2e-code", translate: "no" }, el("code", {}, code.split("-").map((four, i, all) => el("span", {}, i < all.length - 1 ? `${four}-` : four))), this.copyChip(code, "code")),
      el("p", { class: "help" }, parts("e2e.code.lost")),
      this.codeForm(t("e2e.code.again"), t("e2e.code.done"), (typed) => this.keep(() => this.vault.finish(typed)), () => this.done(t("e2e.made")))];
  }
  page_locked() {
    const { el } = this;
    return [this.leaveBack(), el("p", {}, t("e2e.locked.lead")),
      this.codeForm(t("e2e.code.enter"), t("e2e.locked.go"), (typed) => this.keep(() => this.vault.restore(typed)), () => this.done(t("e2e.opened"))),
      el("button", { type: "button", class: "link-btn", onclick: () => this.show("renew") }, t("e2e.lost.go"))];
  }
  page_replaced() {
    return [this.leaveBack(), this.el("p", { class: "warn-box" }, parts("e2e.replaced.lead")), ...this.page_locked().slice(2)];
  }
  page_ready() {
    const { el } = this, number = el("code", { class: "e2e-number", translate: "no" });
    this.vault.number().then((n) => this.drawNumber(number, n), () => { number.textContent = "—"; });
    return [el("p", {}, t("e2e.ready.lead")),
      this.fold(t("e2e.number"), t("e2e.number.when"), number, el("p", { class: "help" }, t("e2e.number.help"))),
      this.fold(t("e2e.facts"), null, this.protects()),
      el("div", { class: "e2e-more" }, el("button", { type: "button", class: "small-btn", onclick: () => this.show("check") }, t("e2e.check.go"))),
      el("div", { class: "e2e-last" }, el("button", { type: "button", class: "link-btn", onclick: () => this.show("renew") }, t("e2e.renew.go")), el("p", { class: "help" }, t("e2e.renew.when")))];
  }
  drawNumber(box, n) { box.replaceChildren(...n.split(" ").flatMap((five, i) => [i ? " " : "", this.el("span", {}, five)])); }
  page_check() {
    return [this.back(), this.el("p", {}, t("e2e.check.lead")),
      this.codeForm(t("e2e.code.enter"), t("e2e.check.yes"), (typed) => this.vault.tryCode(typed), () => { this.toast(t("e2e.check.ok")); this.show("ready"); })];
  }
  // New keys, because the code or a device is lost.
  page_renew() {
    return [this.back(), this.el("p", { class: "warn-box" }, parts("e2e.renew.lead")),
      this.el("ul", { class: "e2e-list" }, ["e2e.renew.check", "e2e.renew.alone", "e2e.renew.old"].map((k) => this.el("li", {}, parts(k)))),
      this.start_(t("e2e.renew.yes"))];
  }
  back(to = this.vault.state) { return this.backBtn(() => this.show(to)); }
  leaveBack() { return this.then && this.backBtn(() => this.shut()); } // to the window underneath, if one waits
  backBtn(onclick) { return this.el("button", { type: "button", class: "link-btn", onclick }, t("e2e.back")); }

  // ---- signing out ----
  // False when the person stays. The keys go first: that needs no network, see docs/e2e-encryption.md.
  async leave() {
    if (!["ready", "replaced"].includes(this.vault.state)) return true;
    if (!await this.ask(t("e2e.out.ask"), t("e2e.out.text"), t("side.signout"), false)) return false;
    try { await Vault.leave(this.user); } catch (e) { this.toast(t("e2e.out.failed", { why: this.friendly(e) }), 8000); return false; }
    return true;
  }
}
for (const pages of [roomPages, sharePages]) Object.defineProperties(Secret.prototype, Object.getOwnPropertyDescriptors(pages));
