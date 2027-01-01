// The 🔒 channels in the page: who is in one, adding someone, the channel's code, and what
// stands over the message box when nothing may be written. These are pages of the same
// window as the keys, so they are methods of Secret (secret.js), which has el, t and the rest.
import { t, parts } from "./i18n.js";
import { MAY_COMPARE } from "./e2e/rooms.js";
import { numberOf, refOf } from "./e2e/vault.js";

// Why something was refused, in words. Anything else: "it didn't fit, nothing was sent".
export const WHY = {
  bad_channel_code: "e2e.why.code", wrong_channel: "e2e.why.otherchannel", anchor_mismatch: "e2e.why.anchor", rollback: "e2e.why.oldcode",
  fingerprint_mismatch: "e2e.why.number", own_key_mismatch: "e2e.why.ownkeys", not_allowed: "e2e.why.notmanager",
  list_changed: "e2e.confirm.anew",
  no_wrap: "e2e.why.notin", not_in_roster: "e2e.why.notin", removed: "e2e.why.notin", too_large: "e2e.why.long",
};
// Why bots can't be added, when it is the same for all of them.
const ALL = { "e2e.add.oldconnector": "e2e.add.oldconnector.all", "e2e.add.mcp": "e2e.add.mcp.all", "e2e.add.noconnection": "e2e.add.noconnection.all" };
const LOOK = 3000; // how often to look for the keys that `botdle join` makes
const HANDLE = /^[a-z0-9][a-z0-9_-]*$/;
// The same sentence where it is only about bots, and, if there is one, about both.
const ofKind = (k, list, both = k) => list.every((m) => m.kind === "bot") ? `${k}.bots` : list.some((m) => m.kind === "bot") ? both : k;
const line = (el, k, values) => el("p", {}, parts(k, values));
// Who was compared before, and who is now: in place of an earlier one with the same ref.
// The reminder to change the key, put away by this person ("Not now"): for each channel its epoch and who had left by then,
// all by a short mark, [channel, epoch, ...who]. Another epoch means another key, so it is over by itself. It goes with the account
// (rekey_later in its user_metadata) and stays on this device only until the account has it.
const LATER = "botdle.rekey-later.", MOST = 2000; // the account's data travels with every request, so it stays short
const mark = (s) => { let h = 0x811c9dc5; for (const c of s) h = Math.imul(h ^ c.codePointAt(0), 0x01000193); return (h >>> 0).toString(36); };
const entries = (x) => Array.isArray(x) ? x.filter((e) => Array.isArray(e) && typeof e[0] === "string" && Number.isInteger(e[1]) && e.slice(2).every((m) => typeof m === "string")) : [];
// Several lists in one, the newest first. Of one channel the newest epoch, with everyone it was put away for.
function together(...lists) {
  const all = new Map();
  for (const e of lists.flat()) { const had = all.get(e[0]); if (!had || e[1] > had[1]) all.set(e[0], e); else if (e[1] === had[1]) all.set(e[0], [e[0], e[1], ...new Set([...had.slice(2), ...e.slice(2)])]); }
  return [...all.values()];
}
const withCur = (put, cur) => cur ? [...put.filter((x) => refOf(x.contact) !== refOf(cur.contact)), cur] : put;

export const roomPages = {
  get rooms() { return this.over ? null : this.vault.rooms; },
  status(id) { return this.rooms?.status(id) ?? { state: "nokeys", hold: null }; },
  // Several in one sentence. Who left the workspace has no name here any more: they are counted, and so are the managers among them.
  whoAll(list) {
    const known = list.filter((m) => this.hasName(m)), n = list.length - known.length, managers = list.filter((m) => m.manage && !known.includes(m)).length;
    const all = [...known.map((m) => this.nameOf(m)), ...(n ? [t(managers ? "e2e.who.left.manage" : "e2e.who.left", { n, managers })] : [])], last = all.pop();
    return all.length ? all.join(t("list.comma")) + t("list.last") + last : last ?? "";
  },
  // Who left is gone from the workspace's people, perhaps not yet on this page: there the name still helps, if they had one.
  hasName(m) {
    return m.kind === "bot" || (this.around().people.some((p) => p.user_id === m.id)
      && (this.nameOf(m) !== t("member") || !this.outdated?.rows.some((o) => o.reason === "left" && o.ref === refOf(m))));
  },
  // With its name: a computer can have several bots. Only a plain handle goes into a command, as in app.js.
  joinCmd(m) { const a = this.around().agents.find((x) => x.id === m.id); return `~/.local/bin/botdle join${HANDLE.test(a?.handle ?? "") ? ` --bot ${a.handle}` : ""}`; },
  nameOf(m) { return m.kind === "bot" ? this.botName(m.id) : this.personName(m.id); },
  openRoom(id, page = this.status(id).state) {
    if (page === "nokeys") { this.open(); return; }
    this.room = id;
    this.openSheet("e2e-sheet"); this.show(`room_${page}`);
  },

  // What stands for the state in the texts: keys that wait elsewhere, or that couldn't be read, are not the same as none.
  barOf(state) { return state !== "nokeys" ? state : this.failed ? "failed" : ["locked", "replaced"].includes(this.vault.state) ? this.byPasskey(this.vault.state) : state; },
  // Over the message box: why this person can't write there, or that someone who left still has the key. null: nothing to say.
  banner(id) {
    const { el } = this, { state } = this.status(id), bar = this.barOf(state);
    if (state === "ready") {
      const manages = this.rooms.manages(id);
      this.lookOutdated(id, manages, false);
      return manages && this.left(id).length && !this.isPutOff(id) ? [el("span", {}, t(ofKind("e2e.bar.rekey", this.left(id)))),
        el("span", { class: "both" }, this.rekeyBtn(id, "link-btn"), el("button", { type: "button", class: "link-btn", onclick: () => this.putOff(id) }, t("e2e.bar.rekey.no")))] : null;
    }
    return [el("span", {}, t(`e2e.bar.${bar}`)), state === "removed" ? null
      : el("button", { type: "button", class: "link-btn", onclick: () => this.openRoom(id) }, t(`e2e.bar.${bar}.go`))].filter(Boolean);
  },

  // ---- in the channel's settings ----
  panel(id) {
    const { el, rooms } = this;
    const { state } = this.status(id), ready = state === "ready";
    if (!rooms?.epoch(id)) return [el("p", { class: "muted small" }, t(`e2e.bar.${this.barOf(state)}`))];
    const manages = rooms.manages(id), here = rooms.roster(id), outdated = this.outdated?.id === id ? this.outdated.rows : [], gone = manages ? this.left(id).length : 0, warn = (k, values) => el("p", { class: "warn-box" }, parts(k, values));
    this.lookOutdated(id, manages);
    return [
      el("p", { class: "help" }, t("e2e.in.help")),
      ...outdated.filter((o) => o.reason !== "left").map(({ ref }) => { const m = here.find((x) => refOf(x) === ref); return m && warn(m.kind === "bot" ? "e2e.outdated.keys.bot" : "e2e.outdated.keys", { who: this.nameOf(m) }); }),
      // Here it stays until the key is changed, also when the line over the message box was put away.
      gone > 0 && el("p", { class: "warn-box" }, this.leftSays(id)), gone > 0 && ready && el("div", { class: "e2e-more" }, this.rekeyBtn(id, "small-btn")),
      ...[["person", "members.people"], ["bot", "members.bots"]].flatMap(([kind, title]) => { const some = here.filter((m) => m.kind === kind);
        return [el("h3", { "data-row": `${kind}-title` }, t(title)), kind === "bot" && some.length > 0 && el("p", { class: "help" }, t("e2e.member.bot")),
          some.length ? el("div", { class: "rows", "data-row": kind }, this.shortList(kind, some, (m) => this.member(id, m, manages && ready), (m) => outdated.some((o) => o.ref === refOf(m)) || (kind === "bot" && this.needsLook(id, m)))) : el("p", { class: "muted small" }, t("members.none"))]; }),
      manages ? ready && this.soleNote(here, outdated) : el("p", { class: "help" }, t("e2e.in.managers")),
      el("div", { class: "e2e-more" }, manages && ready ? el("button", { type: "button", class: "small-btn", id: "e2e-add", onclick: () => this.openRoom(id, "add") }, t("e2e.add")) : null,
        el("button", { type: "button", class: "small-btn", onclick: () => this.openRoom(id, "code_show") }, t("e2e.chcode.show"))),
    ].filter(Boolean);
  },
  // Who the panel lists: those with the key, which not everyone in the channel has. null: not known here.
  countIn(id) { if (!this.rooms?.epoch(id)) return null; const here = this.rooms.roster(id), people = here.filter((m) => m.kind === "person").length; return { people, bots: here.length - people }; },
  // The first page of the settings says it too. null: nobody left with the key.
  leftSays(id) { const gone = this.rooms?.manages(id) ? this.left(id) : []; return gone.length ? t(ofKind("e2e.outdated.left", gone, "e2e.outdated.left.both"), { n: gone.length }) : null; },
  // How many others the panel has a word of warning for.
  outdatedIn(id) { const here = this.outdated?.id === id && this.rooms?.epoch(id) ? this.rooms.roster(id).map(refOf) : []; return here.length && this.outdated.rows.filter((x) => x.reason !== "left" && here.includes(x.ref)).length; },
  // Said while nobody else manages it, as long as that can still be changed. Who left the workspace doesn't count, and
  // a bot can't manage. Someone who is in is made one as they are; it doesn't suggest removing them, as that can't always be undone.
  soleNote(here, outdated) {
    const left = (m) => outdated.some((o) => o.reason === "left" && o.ref === refOf(m));
    const others = here.filter((m) => m.kind === "person" && m.id !== this.user && !left(m));
    if (others.some((m) => m.manage)) return null;
    const how = others.length ? "e2e.sole.others" : here.some((m) => m.kind === "bot") ? "e2e.sole.bots" : "e2e.sole.alone";
    return this.el("div", { id: "e2e-sole", class: "fix quiet" }, this.el("div", {}, parts("e2e.sole")), this.el("div", {}, t(how, { manage: t("e2e.compare.manage") })));
  },
  member(id, m, may) {
    const { el } = this, mine = m.id === this.user, name = this.nameOf(m), called = mine && this.around().people.find((p) => p.user_id === m.id)?.display_name, left = this.left(id).some((x) => refOf(x) === refOf(m));
    const says = [this.faceOf(m), el("span", { class: "row-text" }, el("span", {}, el("b", {}, called || name), called && [" ", el("span", { class: "muted" }, name)]), (left || m.kind === "bot") && el("span", { class: "row-sub" }, left ? t(m.kind === "bot" ? "e2e.member.left.bot" : "e2e.member.left") : this.stateOf(m))),
      m.manage && el("span", { class: "pill" }, t("e2e.member.manager"))];
    if (!may || mine) return el("div", { class: "member", "data-row": refOf(m) }, says);
    return el("details", { "data-row": refOf(m) }, el("summary", {}, says), el("div", { class: "fold-body" },
      m.kind === "person" && !m.manage && !left && el("button", { type: "button", class: "small-btn make-manager", "aria-label": t("e2e.manage.label", { who: name }), onclick: () => { this.room = id; this.openSheet("e2e-sheet"); this.show("room_compare", m, null, true); } }, t("e2e.manage.make")),
      el("button", { type: "button", class: "small-btn remove-bot", "aria-label": t("e2e.remove.label", { who: name }), onclick: () => this.takeOut(id, m) }, t("members.remove"))));
  },
  // The server tells who left or has other keys. It is only said: a person decides. Asked again when who is in the
  // channel changed, and besides that after a while: sooner in the settings (often) than for the line over the message box.
  async lookOutdated(id, manages, often = true) {
    const had = this.outdated?.id === id ? this.outdated : null, of = `${this.rooms.epoch(id)} ${this.inside()}`;
    if (!manages || (had?.of === of && Date.now() - had.at < (often || had.failed ? 60000 : 600000))) return;
    const now = this.outdated = { id, of, at: Date.now(), rows: had?.rows ?? [], failed: false };
    try {
      const rows = await this.rooms.outdated(id);
      if (this.over) return;
      const left = this.left(id, rows).length, was = this.isPutOff(id);
      // What this page knows of the account can be from before it was put away on another device. Asked first, so that it doesn't show and go.
      if (left && !this.isPutOff(id, rows)) await this.readKept();
      if (this.over || this.outdated !== now) return;
      const same = JSON.stringify(rows) === JSON.stringify(now.rows);
      now.rows = rows;
      if (!left && this.later().some((e) => e[0] === mark(id))) this.keepLater(mark(id)); // nothing to remind of any more
      if (!same || this.isPutOff(id) !== was) this.changed();
    } catch (e) { now.failed = true; console.warn("🔒", e?.code ?? e?.name); }
  },
  // Of those in the list, who left.
  left(id, rows = this.outdated?.id === id ? this.outdated.rows : []) {
    return this.rooms.roster(id).filter((m) => m.id !== this.user && rows.some((o) => o.reason === "left" && o.ref === refOf(m)));
  },
  rekeyBtn(id, look) { return this.el("button", { type: "button", class: look, onclick: () => this.takeOut(id) }, t("e2e.bar.rekey.go")); },

  // ---- "Not now" ----
  // kept: what the account has. Here: what it doesn't have yet, read each time, as another tab may have written it.
  kept: [],
  hereLater(list) {
    const at = LATER + this.user;
    try {
      if (list) { this.blocked = null; if (list.length) localStorage.setItem(at, JSON.stringify(list)); else localStorage.removeItem(at); }
      return this.blocked ?? entries(JSON.parse(localStorage.getItem(at)));
    } catch { if (list) this.blocked = list; return this.blocked ?? []; } // storage may be blocked: until the page closes
  },
  later() { return together(this.hereLater(), this.kept); },
  // Everyone who left was there when it was put away. rows: as in left().
  isPutOff(id, rows) {
    const it = this.later().find((e) => e[0] === mark(id) && e[1] === this.rooms.epoch(id));
    return !!it && this.left(id, rows).every((m) => it.includes(mark(refOf(m)), 2));
  },
  putOff(id) {
    this.hereLater(together([[mark(id), this.rooms.epoch(id), ...this.left(id).map((m) => mark(refOf(m)))]], this.hereLater()));
    this.changed(); this.keepLater();
  },
  keptNow(user) { if (user?.id === this.user) this.kept = entries(user.user_metadata?.rekey_later); },
  async readKept() { try { this.keptNow((await this.sb.auth.getUser()).data.user); } catch { /* what is known stays */ } },
  // To the account, one after the other. drop: the mark of a channel that is over. When it fails it is still put away here,
  // and is sent when the page is loaded again.
  keepLater(drop = null) {
    this.keeping = (this.keeping ?? Promise.resolve()).then(async () => {
      try {
        const { data: { user } } = await this.sb.auth.getUser();
        if (this.over || user?.id !== this.user) return; // someone else's by now
        this.keptNow(user);
        const here = this.hereLater(), all = together(here, this.kept).filter((e) => e[0] !== drop);
        while (JSON.stringify(all).length > MOST) all.pop();
        if (JSON.stringify(all) !== JSON.stringify(this.kept)) {
          const { error } = await this.sb.auth.updateUser({ data: { rekey_later: all.length ? all : null } }); // null takes it away
          if (error) return;
          this.kept = all;
        }
        const left = this.hereLater(); // another one may have come meanwhile
        this.hereLater(left.filter((e) => !here.some((x) => JSON.stringify(x) === JSON.stringify(e))));
      } catch { /* as above */ }
    });
    this.saving(this.keeping);
  },

  // What goes together with a change of the list, or the server takes none of it: who left goes out (job.out), and who has
  // new keys is compared again (job.next). gone: who a person takes out. put: who was compared, [{ contact, manage, digits, was, up }],
  // was: in the list when they were picked. up: they are to manage it, and have to be in it as they were compared. cur: the same for who is compared now. Of all these only what still holds by the list
  // of now is kept: whoever was in it and isn't any more doesn't come back by themselves (job.absent).
  // listed and marks: what it goes by, see unchanged(). If who left can't be read, only the change itself: the server says no
  // then if there was more. must: it has to be read.
  async along(id, { gone = [], put = [] }, cur = null, must = false) {
    const { rooms } = this, listed = rooms.listed(id);
    let left = [], anew = [], read = true;
    try { ({ left, anew } = await rooms.stale(id)); } catch (e) { if (must) throw e; read = false; console.warn("🔒", e?.code ?? e?.name); }
    const here = rooms.roster(id), same = (a) => (b) => refOf(a) === refOf(b), keys = (a) => (b) => same(a)(b) && a.enc === b.enc && a.sig === b.sig;
    const holds = ({ contact, was, up }) => up ? here.some((m) => keys(contact)(m) && !m.manage) && ![...left, ...anew.map((x) => x.contact)].some(same(contact)) : here.some(same(contact)) ? !here.some(keys(contact)) && (!read || anew.some((x) => keys(contact)(x.contact))) : !was;
    const compared = put.filter(holds), now = cur && holds(cur) ? cur : null, out = gone.filter((m) => here.some(same(m)));
    const rest = (m) => ![...out, ...compared.map((x) => x.contact), ...(now ? [now.contact] : [])].some(same(m));
    return { gone: out, put: compared, cur: now, out: [...out, ...left.filter(rest)], next: anew.filter((x) => rest(x.contact)), listed, read,
      marks: read && JSON.stringify([left.map(refOf), anew.map(({ contact }) => [refOf(contact), contact.enc, contact.sig])]),
      absent: [...put, ...(cur ? [cur] : [])].filter((x) => x.was && !here.some(same(x.contact))).map((x) => ({ ...x.contact, manage: x.manage })) };
  },
  // Before anything is sent: is the list still the one the page was about, and are the same people out of date? If not, nothing
  // is sent, and the page is drawn by what is true now, for a person to look at again. button: once it is gone, so is the page.
  async unchanged(id, job, cur, button) {
    await this.rooms.sync(id);
    const now = await this.along(id, job, cur, job.read);
    if (!button.isConnected) return false;
    if (this.status(id).state === "ready" && now.listed === job.listed && now.marks === job.marks) return true;
    this.drawNow(id, now, cur, job.again);
    return false;
  },
  // The page by what is true now. cur: who was compared on it; with other keys than those by now, they are compared again first.
  drawNow(id, now, cur, again) {
    const { put, out, absent } = now, own = cur && now.next.find((x) => refOf(x.contact) === refOf(cur.contact)), next = own ?? now.next[0], has = cur && this.rooms.roster(id).find((m) => refOf(m) === refOf(cur.contact));
    document.getElementById("toast").hidden = true; // about the step before, and over this page
    if (this.status(id).state !== "ready") this.drawAnew();
    else if (now.cur) this.show("room_compare", cur.contact, { ...now, manage: cur.manage, again, anew: true }, !!cur.up);
    else if (next) this.show("room_compare", next.contact, { ...now, next: now.next.filter((x) => x !== next), manage: (own ? cur : next).manage, again: true, anew: true });
    else if (out.length || put.length) this.show("room_rest", now);
    else if (absent.length) this.show("room_add", now);
    else if (cur?.up && has?.manage) { this.closeSheet("e2e-sheet"); this.toast(t("e2e.managed", { who: this.whoAll([cur.contact]) })); } // somebody did it already
    else if (has?.enc === cur?.contact.enc && has) this.show("room_code_show", [cur.contact]); // it was done after all
    else { this.closeSheet("e2e-sheet"); this.toast(t("e2e.confirm.anew"), 6000); }
    this.heading.focus(); this.changed();
  },
  // Over a page that was drawn anew.
  anewBox({ absent }) {
    return this.el("p", { class: "warn-box", role: "alert" }, t("e2e.confirm.anew"), ...(absent.length ? [" ", ...parts("e2e.compare.absent", { who: this.whoAll(absent) })] : []));
  },
  // Takes m out, and whoever left. Without m: only those, so that the key changes.
  async takeOut(id, m = null) {
    if (this.asks) return; // pressed again meanwhile
    // It ends here, and the server is asked again who left. What it said until now stays meanwhile.
    const over = (words) => { if (this.outdated) this.outdated.of = null; this.toast(words, 6000); this.changed(); }, failed = (e) => over(t(m ? "members.remove.failed" : "e2e.rekey.failed", { why: this.friendly(e) }));
    let job = null;
    // After the yes the list is looked at once more. Is it another one than the question was about, it is asked again.
    for (let asked = null; ; asked = job) {
      this.asks = true;
      try { if (asked) await this.rooms.sync(id); job = await this.along(id, { gone: m ? [m] : [] }, null, !m || asked?.read); } catch (e) { failed(e); return; } finally { this.asks = false; }
      if (this.over) return;
      if ((m && !job.gone.length) || (asked && this.status(id).state !== "ready")) { over(t("e2e.confirm.anew")); return; } // someone else was first
      if (!job.out.length) { over(t("e2e.rekey.already")); return; } // another manager was faster
      if (asked && job.listed === asked.listed && job.marks === asked.marks) break;
      if (asked) this.changed();
      const next = job.next.length;
      if (!await this.ask(t(m ? "e2e.remove.ask" : "e2e.rekey.ask", { who: this.whoAll(job.out) }), [...(asked ? [t("e2e.confirm.anew")] : []), t(m ? "e2e.remove.text" : ofKind("e2e.rekey.why", job.out)), ...(next ? [t("e2e.remove.next", { who: this.whoAll(job.next.map((x) => x.contact)) })] : [])],
        t(next ? "e2e.remove.go" : m ? "members.remove" : "e2e.bar.rekey.go"), false)) return;
    }
    const [next, ...rest] = job.next;
    if (next) { this.room = id; this.openSheet("e2e-sheet"); this.show("room_compare", next.contact, { ...job, next: rest, manage: next.manage, again: true }); return; }
    try { await this.finish(id, { ...job, only: !m }); } catch (e) { failed(e); }
  },
  // Everything in it as one change, and then it is said what was done.
  async finish(id, { out, put, listed, only = false }) {
    await this.rooms.alter(id, { out: out.map(refOf), put, seen: listed });
    this.outdated = null;
    const came = put.filter((x) => !x.up).map((x) => x.contact), up = put.filter((x) => x.up).map((x) => x.contact);
    this.toast(only ? t("e2e.rekey.done") : [up.length ? t("e2e.managed", { who: this.whoAll(up) }) : null, came.length ? t("e2e.added", { who: this.whoAll(came) }) : null, out.length ? t("e2e.removed", { who: this.whoAll(out) }) : null].filter(Boolean).join(t("e2e.and")));
    this.changed();
    if (this.room !== id || !this.sheet.open) return;
    if (came.length) { this.show("room_code_show", came); this.heading.focus(); } else this.closeSheet("e2e-sheet");
  },

  // ---- adding someone ----
  // job: the list changed while someone was compared, and they aren't in it any more.
  page_room_add(job = null) {
    this.pausedThen = this.around().paused(this.room);
    const { el } = this, id = this.room, list = el("div", { class: "e2e-pick" }, el("p", { class: "muted" }, t("loading")));
    this.candidates(id).then(({ can, cannot }) => {
      if (this.page !== "room_add" || this.room !== id) return;
      const row = (m, more, may = false) => el("div", { class: "member" }, this.faceOf(m), el("div", { class: "bot-text" }, el("b", {}, this.nameOf(m)), more && el("span", {}, more)),
        may ? el("button", { type: "button", class: "small-btn", "aria-label": t("e2e.add.label", { who: this.nameOf(m) }), onclick: () => { this.show("room_compare", m); this.heading.focus(); } }, t("members.add")) : null);
      // One that never can stands under a heading of its own: "not yet" would have people wait for it.
      const all = cannot.filter(([m]) => m.kind === "bot"), never = all.filter(([, k]) => k === "e2e.add.mcp"), bots = all.filter((b) => !never.includes(b));
      // While no bot has a connector that could take part, one sentence says so. A list of all of them would look like something to fix.
      // Not with one among them that an update wouldn't help.
      const none = bots.length && !never.length && bots.every(([, k]) => k !== "e2e.add.noconnection") && !can.some((m) => m.kind === "bot") && !this.around().agents.some((a) => !this.notInLocked(a));
      // Bots that all wait for the same thing: it is said once, above them.
      const rows = (some) => {
        const why = some.length > 1 && some.every((b) => b[1] === some[0][1]) ? some[0][1] : null;
        return [why && el("p", { class: "muted small" }, t(ALL[why] ?? why)), ...some.map(([m, k]) => row(m, why ? null : t(k)))].filter(Boolean);
      };
      list.replaceChildren(...(can.length ? can.map((m) => row(m, t(m.kind !== "bot" ? "e2e.member.person" : m.enc ? "e2e.member.bot" : "e2e.add.first"), true)) : [el("p", { class: "muted" }, t("e2e.add.nobody"))]),
        ...(cannot.length > never.length ? [el("h3", {}, t("e2e.add.cannot")), ...cannot.filter(([m]) => m.kind !== "bot").map(([m, k]) => row(m, t(k, { name: this.around().plan }))),
          ...(none ? [el("p", { class: "muted" }, t("e2e.add.nobots"))] : rows(bots))] : []),
        ...(never.length ? [el("h3", {}, t("e2e.add.never")), ...rows(never)] : []));
    }, (e) => list.replaceChildren(el("p", { class: "error", role: "alert" }, t("e2e.add.failed", { why: this.friendly(e) }))));
    return [job && this.anewBox(job), line(el, "e2e.add.lead"), list];
  },
  // Paused or resumed while the list is open.
  pauseSeen() { if (this.page === "room_add" && this.sheet.open && this.pausedThen !== this.around().paused(this.room)) this.show("room_add"); },
  // A bot whose connector can do it but has no keys yet comes without `enc`: they are made in the next step.
  // Whoever the server would refuse for their plan has no button, so nobody compares numbers for nothing.
  async candidates(id) {
    const { sb } = this, { workspace, agents, people, paused, plan } = this.around(), stop = paused(id);
    const [persons, bots, joinable] = await Promise.all([
      sb.from("e2e_identities").select("user_id,enc,sig").is("retired_at", null),
      sb.from("e2e_bot_keys").select("agent_id,device,enc,sig").eq("workspace_id", workspace).is("retired_at", null),
      sb.rpc("e2e_joinable", { p_channel_id: id })]);
    const error = persons.error ?? bots.error ?? joinable.error;
    if (error) throw error;
    const may = (who) => joinable.data.includes(who);
    const here = this.rooms.roster(id), inside = (m) => here.some((x) => refOf(x) === refOf(m) && x.enc === m.enc && x.sig === m.sig);
    const can = [
      ...persons.data.filter((p) => people.some((x) => x.user_id === p.user_id) && may(p.user_id)).map((p) => ({ id: p.user_id, kind: "person", device: null, enc: p.enc, sig: p.sig })),
      ...bots.data.filter((b) => agents.some((a) => a.id === b.agent_id)).map((b) => ({ id: b.agent_id, kind: "bot", device: b.device, enc: b.enc, sig: b.sig }))].filter((m) => !inside(m));
    const known = (who) => can.some((m) => m.id === who) || here.some((m) => m.id === who);
    can.push(...agents.filter((a) => !known(a.id) && !this.notInLocked(a)).map((a) => ({ id: a.id, kind: "bot" })));
    const waits = stop ? can.filter((m) => m.kind === "bot" && !here.some((x) => x.id === m.id)) : []; // no new bot in a paused channel; another computer of one that is in may come
    const cannot = [...people.filter((p) => !known(p.user_id)).map((p) => [{ id: p.user_id, kind: "person" }, may(p.user_id) ? "e2e.add.nokeys" : plan ? "e2e.add.plan" : "e2e.add.noplan"]),
      ...agents.filter((a) => !known(a.id)).map((a) => [{ id: a.id, kind: "bot" }, this.notInLocked(a)])];
    return { can: can.filter((m) => !waits.includes(m)), cannot: [...waits.map((m) => [{ id: m.id, kind: "bot" }, "err.channel.paused"]), ...cannot] };
  },
  // The 30 digits, compared outside Botdle: the server could have handed out another key.
  // job: what else belongs to the same change, see along(); none yet when someone was picked from the list.
  // again: they are in already, with other keys. anew: the list changed while it was on the page.
  // up: they are in already, and will manage it.
  page_room_compare(m, job = null, up = false) {
    if (!m.enc) return this.beforeCompare(m);
    const { el } = this, id = this.room, who = this.nameOf(m), bot = m.kind === "bot", here = this.rooms.roster(id).find((x) => refOf(x) === refOf(m)), listed = this.rooms.listed(id);
    const number = el("code", { class: "e2e-number", translate: "no" }), msg = el("p", { class: "error", role: "alert" });
    const manage = bot || up ? null : el("input", { type: "checkbox", checked: job?.manage ?? !!here?.manage }), more = el("div", { class: "e2e-along" });
    const go = el("button", { type: "button", class: "primary wide", disabled: true }, t(up ? "e2e.manage.yes" : "e2e.compare.yes"));
    let digits = null;
    const { enc, sig, device, kind } = m, current = () => ({ contact: { id: m.id, kind, device, enc, sig }, manage: up || !!manage?.checked, digits, was: up || !!(here || job?.again), up });
    const lookAlong = async () => {
      if (!job) {
        const now = await this.along(id, {}, current());
        if (!go.isConnected) return;
        if (!now.cur) { this.drawNow(id, now, current()); return; } // other keys again, or gone, since they were picked
        job = { ...now, listed }; // by the list that is on the page
      }
      more.replaceChildren(...[job.out.length ? el("p", { class: "warn-box" }, parts("e2e.compare.out", { who: this.whoAll(job.out) })) : null,
        job.next.length ? el("p", { class: "warn-box" }, parts("e2e.compare.next", { who: this.whoAll(job.next.map((x) => x.contact)) })) : null].filter(Boolean));
      go.textContent = t(job.next.length ? "e2e.compare.yes.next" : up ? "e2e.manage.yes" : here ? "e2e.compare.yes.again" : "e2e.compare.yes");
      go.disabled = false;
    };
    // The number first: comparing takes a while. The button waits until it is known who goes with it.
    numberOf(current().contact).then((n) => { digits = n; this.drawNumber(number, n); return lookAlong(); }).catch((e) => { msg.textContent = this.friendly(e); });
    // On to the next one, or everything at once. cur: who is on the page, unless they are to go.
    const goOn = async (done, cur, button) => {
      const [next, ...rest] = done.next;
      if (next) { this.show("room_compare", next.contact, { ...done, put: withCur(done.put, cur), next: rest, manage: next.manage, again: true, anew: false }); this.heading.focus(); }
      else await this.send(id, done, cur, button);
    };
    const skip = job?.again && el("button", { type: "button", class: "wide", onclick: async () => {
      const { plan } = this.around();
      if (!await this.ask(t("e2e.remove.ask", { who }), t(bot || !plan ? "e2e.skip.text" : "e2e.skip.text.plan", { name: plan }), t("members.remove"), false)) return;
      skip.disabled = go.disabled = true; msg.textContent = "";
      try { await goOn({ ...job, gone: [...job.gone, here ?? m], out: [...job.out, here ?? m] }, null, skip); } catch (e) { msg.textContent = t("members.remove.failed", { why: this.friendly(e) }); skip.disabled = go.disabled = false; }
    } }, t("e2e.skip"));
    go.addEventListener("click", async () => {
      go.disabled = true; msg.textContent = "";
      try { await goOn(job, current(), go); } catch (e) { msg.textContent = t(up ? "e2e.manage.failed" : "members.add.failed", { why: this.friendly(e) }); go.disabled = false; }
    });
    return [!job?.again && !up && this.back("room_add"), job?.anew && this.anewBox(job), job?.again ? el("p", { class: "warn-box" }, parts(bot ? "e2e.compare.again.bot" : "e2e.compare.again", { who })) : null, line(el, bot ? "e2e.compare.bot" : "e2e.compare.person", { who }),
      bot ? this.cmdRow(this.joinCmd(m)) : null, number, bot ? null : this.fold(t("e2e.compare.where.ask"), null, line(el, "e2e.compare.where")), line(el, up ? "e2e.manage.why" : job?.again ? "e2e.compare.why.again" : bot ? "e2e.compare.why.bot" : "e2e.compare.why", { who }),
      manage && el("label", { class: "check" }, manage, ` ${t("e2e.compare.manage")}`),
      bot ? el("p", { class: "warn-box" }, parts("e2e.compare.both")) : null, el("p", { class: "help" }, t(bot ? "e2e.compare.model" : up ? "e2e.manage.help" : "e2e.compare.history")),
      more, msg, go, skip || null];
  },
  // All of it as one change, if the list is still the one that was shown. When it was refused, someone may have been faster; without an answer it is sent again.
  async send(id, job, cur, button) {
    this.busy = true;
    try {
      if (!await this.unchanged(id, job, cur, button)) return;
      try { await this.finish(id, { ...job, put: withCur(job.put, cur) }); }
      catch (e) { if (!e?.code || await this.unchanged(id, job, cur, button).catch(() => true)) throw e; }
    } finally { this.busy = false; }
  },
  // The list changed, and there is nobody left to compare: what is still to be done with it.
  page_room_rest(job) {
    const { el } = this, id = this.room, msg = el("p", { class: "error", role: "alert" });
    const go = el("button", { type: "button", class: "primary wide", onclick: async () => {
      go.disabled = true; msg.textContent = "";
      try { await this.send(id, job, null, go); } catch (e) { msg.textContent = t("e2e.rest.failed", { why: this.friendly(e) }); go.disabled = false; }
    } }, t("e2e.rest.go"));
    return [this.anewBox(job), job.out.length ? line(el, job.put.length ? "e2e.compare.out" : "e2e.rest.out", { who: this.whoAll(job.out) }) : null,
      ...[["e2e.rest.put", job.put.filter((x) => !x.up)], ["e2e.rest.up", job.put.filter((x) => x.up)]].map(([k, some]) => some.length ? line(el, k, { who: this.whoAll(some.map((x) => x.contact)) }) : null), msg, go];
  },

  // The bot has no keys yet: the command makes them, and the page goes on by itself when they are here.
  beforeCompare(m) {
    const { el, sb } = this, id = this.room, who = this.nameOf(m), msg = el("p", { class: "error", role: "alert" });
    const waits = () => !this.over && this.sheet.open && this.page === "room_compare" && this.room === id && msg.isConnected;
    const look = async () => {
      if (!waits()) return;
      const { data, error } = await sb.from("e2e_bot_keys").select("agent_id,device,enc,sig").eq("workspace_id", this.around().workspace).eq("agent_id", m.id).is("retired_at", null);
      if (!waits()) return;
      if (data?.length) { const [b] = data; this.show("room_compare", { ...m, device: b.device, enc: b.enc, sig: b.sig }); this.heading.focus(); return; }
      msg.textContent = error ? this.friendly(error) : "";
      setTimeout(look, LOOK);
    };
    setTimeout(look, LOOK);
    return [this.back("room_add"), line(el, "e2e.compare.run", { who }), this.cmdRow(this.joinCmd(m)), el("p", { class: "muted", role: "status" }, t("e2e.compare.wait")), msg];
  },

  // ---- the channel's code ----
  // It says which roster is the right one, so it goes to others outside Botdle.
  codeBox(id) {
    const { el } = this, box = el("div", { class: "e2e-code long", translate: "no" });
    this.rooms.code(id).then((c) => box.replaceChildren(el("code", {}, c), this.copyChip(c, "code")), (e) => { box.textContent = this.friendly(e); });
    return box;
  },
  page_room_code_show(added = null) {
    const { el } = this, id = this.room;
    const bot = !!added && added.every((m) => m.kind === "bot"), lead = !added ? "e2e.chcode.lead" : bot ? "e2e.chcode.bot" : "e2e.chcode.person";
    const bots = (added ?? []).filter((m) => m.kind === "bot"), sealed = (m) => this.askSealed(this.around().agents.find((a) => a.id === m.id));
    return [line(el, lead, { who: added ? this.whoAll(added) : "" }), this.codeBox(id),
      ...bots.map((m) => el("p", { class: "help" }, parts("e2e.chcode.trust", { cmd: this.joinCmd(m) }))),
      ...bots.filter(sealed).map((m) => el("p", { class: "warn-box to-do" }, parts(sealed(m), { who: this.nameOf(m) }))), el("p", { class: "help" }, t("e2e.chcode.help"))];
  },
  // Typing in the code that someone in the channel gave this person.
  codeEntry(id, lead) {
    const { el } = this;
    return this.codeForm(t("e2e.chcode.enter"), t("e2e.chcode.go"), (typed) => this.rooms.join(id, typed), () => { this.toast(t("e2e.chcode.ok")); this.closeSheet("e2e-sheet"); this.changed(); },
      { holder: "bdc1_…", note: el("p", { class: "help", id: "e2e-never" }, t(lead)) });
  },
  page_room_code() { return [line(this.el, "e2e.join.lead"), this.codeEntry(this.room, "e2e.join.why")]; },
  // `anew`: the list changed while it was on the page.
  page_room_confirm(anew = false) {
    const { el, rooms } = this, id = this.room, here = rooms.roster(id), alone = here.length === 1 && here[0].id === this.user;
    const seen = this.seen = rooms.listed(id); // yes is said to this list
    const list = el("ul", { class: "e2e-list" }, here.map((m) => el("li", {}, this.nameOf(m)))), news = anew && el("p", { class: "warn-box", role: "alert" }, t("e2e.confirm.anew"));
    const go = this.slow(t(alone ? "e2e.confirm.alone.yes" : "e2e.confirm.yes"), async (button) => {
      button.disabled = true;
      let ok;
      try { ok = await rooms.confirm(id, seen); } catch (e) { this.toast(this.friendly(e), 6000); button.disabled = false; return; }
      if (this.over || this.page !== "room_confirm" || this.room !== id) return;
      if (ok) { this.closeSheet("e2e-sheet"); this.changed(); } else if (button.isConnected) this.drawAnew();
    });
    // Nobody to compare with: the list itself is what to check, and the code only with a device of their own.
    if (alone) return [news, line(el, "e2e.confirm.alone"), line(el, "e2e.confirm.alone.no"), go,
      this.fold(t("e2e.confirm.sure"), null, line(el, "e2e.confirm.sure.how"), this.codeBox(id))];
    return [news, line(el, "e2e.confirm.lead"), this.codeBox(id), line(el, "e2e.confirm.members"), list, line(el, "e2e.confirm.no"), go];
  },
  // Something about this channel changed. The page that asks for a yes must show what is true now.
  lookAgain(id) {
    if (this.over || !this.sheet?.open || this.page !== "room_confirm" || this.room !== id || !this.rooms) return;
    const { state } = this.status(id);
    if (state !== "ready" && (state !== "confirm" || this.rooms.listed(id) !== this.seen)) this.drawAnew();
  },
  drawAnew() {
    const { state } = this.status(this.room);
    if (state === "ready") { this.closeSheet("e2e-sheet"); this.changed(); return; }
    this.show(`room_${state}`, state === "confirm");
    this.heading.focus();
  },
  // Writing has stopped: what happened, and the two ways on.
  page_room_stopped() {
    const { el, rooms } = this, id = this.room, { hold } = this.status(id), seen = rooms.listed(id);
    if (!hold) return [line(el, "e2e.stop.over")];
    const compare = MAY_COMPARE.includes(hold.code) && rooms.epoch(id) > 0, known = this.around().people.some((p) => p.user_id === hold.who) || this.around().agents.some((a) => a.id === hold.who);
    return [el("p", { class: "warn-box" }, parts(compare ? "e2e.stop.two" : hold.code === "no_roster" ? "e2e.stop.gone" : "e2e.stop.bad")),
      hold.who && known ? line(el, "e2e.stop.who", { who: this.around().agents.some((a) => a.id === hold.who) ? this.botName(hold.who) : this.personName(hold.who) }) : null,
      line(el, "e2e.stop.what"),
      ...(compare ? [this.codeBox(id), el("button", { type: "button", class: "wide", onclick: async () => {
        if (!await this.ask(t("e2e.stop.same.ask"), t("e2e.stop.same.text"), t("e2e.stop.same"), false)) return;
        try { if (await rooms.sure(id, seen)) this.closeSheet("e2e-sheet"); else { this.drawAnew(); this.toast(t("e2e.confirm.anew"), 6000); } } catch (e) { this.toast(this.friendly(e), 6000); }
        this.changed();
      } }, t("e2e.stop.same"))] : []),
      this.codeEntry(id, "e2e.stop.other")];
  },
  page_room_removed() { return [line(this.el, "e2e.bar.removed")]; },
};
