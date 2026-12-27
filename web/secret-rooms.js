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
  no_wrap: "e2e.why.notin", not_in_roster: "e2e.why.notin", removed: "e2e.why.notin", too_large: "e2e.why.long",
};
// Why bots can't be added, when it is the same for all of them.
const ALL = { "e2e.add.oldconnector": "e2e.add.oldconnector.all", "e2e.add.botnokeys": "e2e.add.botnokeys.all", "e2e.add.mcp": "e2e.add.mcp.all" };
const line = (el, k, values) => el("p", {}, parts(k, values));

export const roomPages = {
  get rooms() { return this.over ? null : this.vault.rooms; },
  status(id) { return this.rooms?.status(id) ?? { state: "nokeys", hold: null }; },
  // Several in one sentence. Who left the workspace has no name here any more: they are counted.
  whoAll(list) {
    const known = list.filter((m) => this.hasName(m)), n = list.length - known.length;
    return [...known.map((m) => this.nameOf(m)), ...(n ? [t("e2e.who.left", { n })] : [])].join(t("list.comma"));
  },
  // Who left is gone from the workspace's people, perhaps not yet on this page: there the name still helps, if they had one.
  hasName(m) {
    return m.kind === "bot" || (this.around().people.some((p) => p.user_id === m.id)
      && (this.nameOf(m) !== t("member") || !this.outdated?.rows.some((o) => o.reason === "left" && o.ref === refOf(m))));
  },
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
      return manages && this.left(id).length ? [el("span", {}, t("e2e.bar.rekey")), this.rekeyBtn(id, "link-btn")] : null;
    }
    return [el("span", {}, t(`e2e.bar.${bar}`)), state === "removed" ? null
      : el("button", { type: "button", class: "link-btn", onclick: () => this.openRoom(id) }, t(`e2e.bar.${bar}.go`))].filter(Boolean);
  },

  // ---- in the channel's settings ----
  panel(id) {
    const { el, rooms } = this;
    const { state } = this.status(id), ready = state === "ready";
    if (!rooms?.epoch(id)) return [el("h3", {}, t("e2e.in")), el("p", { class: "muted small" }, t(`e2e.bar.${this.barOf(state)}`))];
    const manages = rooms.manages(id), here = rooms.roster(id), outdated = this.outdated?.id === id ? this.outdated.rows : [];
    const gone = manages ? this.left(id) : [], nameless = gone.filter((m) => !this.hasName(m)), warn = (k, values) => el("p", { class: "warn-box" }, parts(k, values));
    this.lookOutdated(id, manages);
    return [
      el("h3", {}, t("e2e.in")), el("p", { class: "help" }, t("e2e.in.help")),
      ...outdated.filter((o) => o.reason !== "left").map(({ ref }) => { const m = here.find((x) => refOf(x) === ref); return m && warn("e2e.outdated.keys", { who: this.nameOf(m) }); }),
      ...gone.filter((m) => this.hasName(m)).map((m) => warn("e2e.outdated.left", { who: this.nameOf(m) })), nameless.length > 0 && warn("e2e.outdated.left.n", { n: nameless.length }),
      gone.length > 0 && ready && el("div", { class: "e2e-more" }, this.rekeyBtn(id, "small-btn")),
      el("div", { class: "rows", "data-row": "rows" }, here.map((m) => this.member(id, m, manages && ready))),
      manages ? ready && this.soleNote(here, outdated) : el("p", { class: "help" }, t("e2e.in.managers")),
      el("div", { class: "e2e-more" }, manages && ready ? el("button", { type: "button", class: "small-btn", id: "e2e-add", onclick: () => this.openRoom(id, "add") }, t("e2e.add")) : null,
        el("button", { type: "button", class: "small-btn", onclick: () => this.openRoom(id, "code_show") }, t("e2e.chcode.show"))),
    ].filter(Boolean);
  },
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
    const { el } = this, mine = m.id === this.user, name = this.nameOf(m);
    const left = this.left(id).some((x) => refOf(x) === refOf(m));
    const what = left ? t("e2e.member.left") : m.kind === "bot" ? t("e2e.member.bot") : t(m.manage ? "e2e.member.manager" : "e2e.member.person");
    const says = [this.faceOf(m), el("span", { class: "row-text" }, el("b", {}, name), el("span", { class: "row-sub" }, what))];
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
      const rows = await this.rooms.outdated(id), same = JSON.stringify(rows) === JSON.stringify(now.rows);
      if (this.over || this.outdated !== now || same) return;
      now.rows = rows; this.changed();
    } catch (e) { now.failed = true; console.warn("🔒", e?.code ?? e?.name); }
  },
  // Of those in the list, who left.
  left(id) {
    const rows = this.outdated?.id === id ? this.outdated.rows : [];
    return this.rooms.roster(id).filter((m) => m.id !== this.user && rows.some((o) => o.reason === "left" && o.ref === refOf(m)));
  },
  rekeyBtn(id, look) { return this.el("button", { type: "button", class: look, onclick: () => this.takeOut(id) }, t("e2e.bar.rekey.go")); },
  // What goes together with a change of the list, or the server takes none of it: who left goes out (job.out), and who has
  // new keys is compared again (job.next). but: the refs it is about. If that can't be read, only the change itself:
  // the server says no then if there was more. own: the keys that the one it is about has now, if they are others. failed: why it couldn't be read.
  async along(id, but) {
    const other = (m) => !but.includes(refOf(m));
    try { const { left, anew } = await this.rooms.stale(id); return { out: left.filter(other), put: [], next: anew.filter((x) => other(x.contact)), own: anew.find((x) => !other(x.contact))?.contact }; }
    catch (e) { console.warn("🔒", e?.code ?? e?.name); return { out: [], put: [], next: [], failed: e }; }
  },
  // Takes m out, and whoever left. Without m: only those, so that the key changes.
  async takeOut(id, m = null) {
    if (this.asks) return; // pressed again meanwhile
    this.asks = true;
    const job = await this.along(id, m ? [refOf(m)] : []).finally(() => { this.asks = false; });
    if (this.over) return;
    if (m) job.out.unshift(m);
    else if (job.failed) { this.toast(t("e2e.rekey.failed", { why: this.friendly(job.failed) }), 6000); return; }
    else if (!job.out.length) { this.outdated = null; this.toast(t("e2e.rekey.already")); this.changed(); return; } // another manager was faster
    const [next, ...rest] = job.next, who = this.whoAll(job.out);
    if (!await this.ask(t(m ? "e2e.remove.ask" : "e2e.rekey.ask", { who }), [t(!m || job.out.length > 1 ? "e2e.rekey.text" : "e2e.remove.text"), ...(next ? [t("e2e.remove.next", { who: this.whoAll(job.next.map((x) => x.contact)) })] : [])],
      t(next ? "e2e.remove.go" : m ? "members.remove" : "e2e.bar.rekey.go"), false)) return;
    if (next) { this.room = id; this.openSheet("e2e-sheet"); this.show("room_compare", next.contact, { ...job, next: rest, manage: next.manage, again: true }); return; }
    try { await this.finish(id, m || next ? job : { ...job, only: true }); } catch (e) { this.outdated = null; this.toast(t(m ? "members.remove.failed" : "e2e.rekey.failed", { why: this.friendly(e) }), 6000); this.changed(); }
  },
  // Everything in it as one change, and then it is said what was done.
  async finish(id, { out, put, only = false }) {
    await this.rooms.alter(id, { out: out.map(refOf), put });
    const came = put.filter((x) => !x.up).map((x) => x.contact), up = put.filter((x) => x.up).map((x) => x.contact);
    this.toast(only ? t("e2e.rekey.done") : [up.length ? t("e2e.managed", { who: this.whoAll(up) }) : null, came.length ? t("e2e.added", { who: this.whoAll(came) }) : null, out.length ? t("e2e.removed", { who: this.whoAll(out) }) : null].filter(Boolean).join(t("e2e.and")));
    this.outdated = null; this.changed();
    if (this.room !== id || !this.sheet.open) return;
    if (came.length) this.show("room_code_show", came); else this.closeSheet("e2e-sheet");
  },

  // ---- adding someone ----
  page_room_add() {
    this.pausedThen = this.around().paused(this.room);
    const { el } = this, id = this.room, list = el("div", { class: "e2e-pick" }, el("p", { class: "muted" }, t("loading")));
    this.candidates(id).then(({ can, cannot }) => {
      if (this.page !== "room_add" || this.room !== id) return;
      const row = (m, more) => el("div", { class: "member" }, this.faceOf(m), el("div", { class: "bot-text" }, el("b", {}, this.nameOf(m)), more && el("span", {}, more)),
        m.enc ? el("button", { type: "button", class: "small-btn", "aria-label": t("e2e.add.label", { who: this.nameOf(m) }), onclick: () => this.show("room_compare", m) }, t("members.add")) : null);
      // Bots that all wait for the same thing: it is said once, above them.
      const bots = cannot.filter(([m]) => m.kind === "bot"), why = bots.length > 1 && bots.every((b) => b[1] === bots[0][1]) ? bots[0][1] : null;
      list.replaceChildren(...(can.length ? can.map((m) => row(m, t(m.kind === "bot" ? "e2e.member.bot" : "e2e.member.person"))) : [el("p", { class: "muted" }, t("e2e.add.nobody"))]),
        ...(cannot.length ? [el("h3", {}, t("e2e.add.cannot")), ...cannot.filter(([m]) => m.kind !== "bot").map(([m, k]) => row(m, t(k, { name: this.around().plan }))),
          why && el("p", { class: "muted small" }, t(ALL[why] ?? why)), ...bots.map(([m, k]) => row(m, why ? null : t(k)))].filter(Boolean) : []));
    }, (e) => list.replaceChildren(el("p", { class: "error", role: "alert" }, t("e2e.add.failed", { why: this.friendly(e) }))));
    return [line(el, "e2e.add.lead"), list];
  },
  // Paused or resumed while the list is open.
  pauseSeen() { if (this.page === "room_add" && this.sheet.open && this.pausedThen !== this.around().paused(this.room)) this.show("room_add"); },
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
    const waits = stop ? can.filter((m) => m.kind === "bot" && !here.some((x) => x.id === m.id)) : []; // no new bot in a paused channel; another computer of one that is in may come
    const known = (who) => can.some((m) => m.id === who) || here.some((m) => m.id === who);
    const cannot = [...people.filter((p) => !known(p.user_id)).map((p) => [{ id: p.user_id, kind: "person" }, may(p.user_id) ? "e2e.add.nokeys" : plan ? "e2e.add.plan" : "e2e.add.noplan"]),
      ...agents.filter((a) => !known(a.id)).map((a) => [{ id: a.id, kind: "bot" }, !this.byConnector(a) ? "e2e.add.mcp" : this.noLockYet(a) ? "e2e.add.oldconnector" : "e2e.add.botnokeys"])];
    return { can: can.filter((m) => !waits.includes(m)), cannot: [...waits.map((m) => [{ id: m.id, kind: "bot" }, "err.channel.paused"]), ...cannot] };
  },
  // The 30 digits, compared outside Botdle: the server could have handed out another key.
  // job: what else belongs to the same change, see along(); none yet when someone was picked from the list.
  // again: they are in already, with other keys. up: they are in already, and will manage it.
  page_room_compare(m, job = null, up = false) {
    const { el } = this, id = this.room, who = this.nameOf(m), bot = m.kind === "bot", here = this.rooms.roster(id).find((x) => refOf(x) === refOf(m));
    const number = el("code", { class: "e2e-number", translate: "no" }), msg = el("p", { class: "error", role: "alert" });
    const manage = bot || up ? null : el("input", { type: "checkbox", checked: job?.manage ?? !!here?.manage }), more = el("div", { class: "e2e-along" });
    const go = el("button", { type: "button", class: "primary wide", disabled: true }, t(up ? "e2e.manage.yes" : "e2e.compare.yes"));
    let digits = null;
    const picked = !job, lookAlong = async () => {
      if (picked) job = await this.along(id, [refOf(m)]);
      more.replaceChildren(...[job.out.length ? el("p", { class: "warn-box" }, parts("e2e.compare.out", { who: this.whoAll(job.out) })) : null,
        job.next.length ? el("p", { class: "warn-box" }, parts("e2e.compare.next", { who: this.whoAll(job.next.map((x) => x.contact)) })) : null].filter(Boolean));
      go.textContent = t(job.next.length ? "e2e.compare.yes.next" : up ? "e2e.manage.yes" : here ? "e2e.compare.yes.again" : "e2e.compare.yes");
    };
    // The number first: comparing takes a while. The button waits until it is known who goes with it.
    // Someone picked from who is in may have other keys by now, so that has to be known before.
    const prepare = async () => {
      if (up) { await lookAlong(); const { kind, device, enc, sig } = { ...m, ...job.own }; m = { id: m.id, kind, device, enc, sig }; } // of the list's entry only what is compared
      digits = await numberOf(m); this.drawNumber(number, digits);
      if (!up) await lookAlong();
      go.disabled = false;
    };
    prepare().catch((e) => { msg.textContent = this.friendly(e); });
    // On to the next one, or everything at once.
    const goOn = async (done) => {
      const [next, ...rest] = done.next;
      if (next) this.show("room_compare", next.contact, { ...done, next: rest, manage: next.manage, again: true });
      else { this.busy = true; try { await this.finish(id, done); } finally { this.busy = false; } }
    };
    const skip = job?.again && el("button", { type: "button", class: "wide", onclick: async () => {
      const { plan } = this.around();
      if (!await this.ask(t("e2e.remove.ask", { who }), t(bot || !plan ? "e2e.skip.text" : "e2e.skip.text.plan", { name: plan }), t("members.remove"), false)) return;
      skip.disabled = go.disabled = true; msg.textContent = "";
      try { await goOn({ ...job, out: [...job.out, m] }); } catch (e) { msg.textContent = t("members.remove.failed", { why: this.friendly(e) }); skip.disabled = go.disabled = false; }
    } }, t("e2e.skip"));
    go.addEventListener("click", async () => {
      go.disabled = true; msg.textContent = "";
      const { enc, sig, device, kind } = m;
      try { await goOn({ ...job, put: [...job.put, { contact: { id: m.id, kind, device, enc, sig }, manage: up || !!manage?.checked, digits, up: up && !job.own }] }); }
      catch (e) { msg.textContent = t(up ? "e2e.manage.failed" : "members.add.failed", { why: this.friendly(e) }); await prepare(); }
    });
    return [picked && !up && this.back("room_add"), job?.again ? el("p", { class: "warn-box" }, parts("e2e.compare.again", { who })) : null, line(el, bot ? "e2e.compare.bot" : "e2e.compare.person", { who }),
      bot ? this.cmdRow("~/.local/bin/botdle key") : null, number, bot ? null : this.fold(t("e2e.compare.where.ask"), null, line(el, "e2e.compare.where")), line(el, up ? "e2e.manage.why" : "e2e.compare.why"),
      manage && el("label", { class: "check" }, manage, ` ${t("e2e.compare.manage")}`),
      el("p", { class: "help" }, t(bot ? "e2e.compare.model" : up ? "e2e.manage.help" : "e2e.compare.history")),
      more, msg, go, skip || null];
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
    return [line(el, lead, { who: added ? this.whoAll(added) : "" }), this.codeBox(id),
      added?.some((m) => m.kind === "bot") ? el("p", { class: "help" }, parts("e2e.chcode.trust")) : null, el("p", { class: "help" }, t("e2e.chcode.help"))];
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
