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
const ALL = { "e2e.add.oldconnector": "e2e.add.oldconnector.all", "e2e.add.mcp": "e2e.add.mcp.all", "e2e.add.noconnection": "e2e.add.noconnection.all" };
const LOOK = 3000; // how often to look for the keys that `botdle join` makes
const HANDLE = /^[a-z0-9][a-z0-9_-]*$/;
const line = (el, k, values) => el("p", {}, parts(k, values));

export const roomPages = {
  get rooms() { return this.over ? null : this.vault.rooms; },
  status(id) { return this.rooms?.status(id) ?? { state: "nokeys", hold: null }; },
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
  // Over the message box, while this person can't write there. null: they can.
  banner(id) {
    const { el } = this, { state } = this.status(id), bar = this.barOf(state);
    if (state === "ready") return null;
    return [el("span", {}, t(`e2e.bar.${bar}`)), state === "removed" ? null
      : el("button", { type: "button", class: "link-btn", onclick: () => this.openRoom(id) }, t(`e2e.bar.${bar}.go`))].filter(Boolean);
  },

  // ---- in the channel's settings ----
  panel(id) {
    const { el, rooms } = this;
    const { state } = this.status(id), ready = state === "ready";
    if (!rooms?.epoch(id)) return [el("p", { class: "muted small" }, t(`e2e.bar.${this.barOf(state)}`))];
    const manages = rooms.manages(id), here = rooms.roster(id), outdated = this.outdated?.id === id ? this.outdated.rows : [];
    this.lookOutdated(id, manages);
    return [
      el("p", { class: "help" }, t("e2e.in.help")),
      ...outdated.map(({ ref, reason }) => {
        const m = here.find((x) => refOf(x) === ref);
        return m && el("p", { class: "warn-box" }, parts(`e2e.outdated.${reason === "left" ? "left" : "keys"}`, { who: this.nameOf(m) }));
      }),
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
  // How many of them the panel has a word of warning for.
  outdatedIn(id) { const here = this.outdated?.id === id && this.rooms?.epoch(id) ? this.rooms.roster(id).map(refOf) : []; return here.length && this.outdated.rows.filter((x) => here.includes(x.ref)).length; },
  // Said while nobody else manages it, as long as that can still be changed. Who left the workspace doesn't count, and
  // a bot can't manage. Someone who is in can't be made a manager; it doesn't suggest removing them, as that can't always be undone.
  soleNote(here, outdated) {
    const left = (m) => outdated.some((o) => o.reason === "left" && o.ref === refOf(m));
    const others = here.filter((m) => m.kind === "person" && m.id !== this.user && !left(m));
    if (others.some((m) => m.manage)) return null;
    const how = others.length ? "e2e.sole.others" : here.some((m) => m.kind === "bot") ? "e2e.sole.bots" : "e2e.sole.alone";
    return this.el("div", { id: "e2e-sole", class: "fix quiet" }, this.el("div", {}, parts("e2e.sole")), this.el("div", {}, t(how, { manage: t("e2e.compare.manage") })));
  },
  member(id, m, may) {
    const { el } = this, mine = m.id === this.user, name = this.nameOf(m), called = mine && this.around().people.find((p) => p.user_id === m.id)?.display_name;
    const says = [this.faceOf(m), el("span", { class: "row-text" }, el("span", {}, el("b", {}, called || name), called && [" ", el("span", { class: "muted" }, name)]), m.kind === "bot" && el("span", { class: "row-sub" }, this.stateOf(m))),
      m.manage && el("span", { class: "pill" }, t("e2e.member.manager"))];
    if (!may || mine) return el("div", { class: "member", "data-row": refOf(m) }, says);
    return el("details", { "data-row": refOf(m) }, el("summary", {}, says), el("div", { class: "fold-body" },
      el("button", { type: "button", class: "small-btn remove-bot", "aria-label": t("e2e.remove.label", { who: name }), onclick: () => this.removeMember(id, m) }, t("members.remove"))));
  },
  // The server tells who left or has other keys. It is only said: a person decides.
  async lookOutdated(id, manages) {
    if (!manages || (this.outdated?.id === id && Date.now() - this.outdated.at < 60000)) return;
    this.outdated = { id, at: Date.now(), rows: this.outdated?.id === id ? this.outdated.rows : [] };
    try {
      const rows = await this.rooms.outdated(id);
      if (this.over || !rows.length) return;
      this.outdated.rows = rows; this.changed();
    } catch (e) { console.warn("🔒", e?.code ?? e?.name); }
  },
  async removeMember(id, m) {
    const who = this.nameOf(m);
    if (!await this.ask(t("e2e.remove.ask", { who }), t("e2e.remove.text"), t("members.remove"), false)) return;
    try { await this.rooms.remove(id, [refOf(m)]); this.outdated = null; this.toast(t("e2e.removed", { who })); }
    catch (e) { this.toast(t("members.remove.failed", { why: this.friendly(e) }), 6000); }
    this.changed();
  },

  // ---- adding someone ----
  page_room_add() {
    this.pausedThen = this.around().paused(this.room);
    const { el } = this, id = this.room, list = el("div", { class: "e2e-pick" }, el("p", { class: "muted" }, t("loading")));
    this.candidates(id).then(({ can, cannot }) => {
      if (this.page !== "room_add" || this.room !== id) return;
      const row = (m, more, may = false) => el("div", { class: "member" }, this.faceOf(m), el("div", { class: "bot-text" }, el("b", {}, this.nameOf(m)), more && el("span", {}, more)),
        may ? el("button", { type: "button", class: "small-btn", "aria-label": t("e2e.add.label", { who: this.nameOf(m) }), onclick: () => { this.show("room_compare", m); this.heading.focus(); } }, t("members.add")) : null);
      const bots = cannot.filter(([m]) => m.kind === "bot");
      // While no bot has a connector that could take part, one sentence says so. A list of all of them would look like something to fix.
      // Not with one among them that an update wouldn't help.
      const none = bots.length && bots.every(([, k]) => k !== "e2e.add.mcp" && k !== "e2e.add.noconnection") && !can.some((m) => m.kind === "bot") && !this.around().agents.some((a) => !this.notInLocked(a));
      // Bots that all wait for the same thing: it is said once, above them.
      const why = bots.length > 1 && bots.every((b) => b[1] === bots[0][1]) ? bots[0][1] : null;
      list.replaceChildren(...(can.length ? can.map((m) => row(m, t(m.kind !== "bot" ? "e2e.member.person" : m.enc ? "e2e.member.bot" : "e2e.add.first"), true)) : [el("p", { class: "muted" }, t("e2e.add.nobody"))]),
        ...(cannot.length ? [el("h3", {}, t("e2e.add.cannot")), ...cannot.filter(([m]) => m.kind !== "bot").map(([m, k]) => row(m, t(k, { name: this.around().plan }))),
          ...(none ? [el("p", { class: "muted" }, t("e2e.add.nobots"))] : [why && el("p", { class: "muted small" }, t(ALL[why] ?? why)), ...bots.map(([m, k]) => row(m, why ? null : t(k)))])].filter(Boolean) : []));
    }, (e) => list.replaceChildren(el("p", { class: "error", role: "alert" }, t("e2e.add.failed", { why: this.friendly(e) }))));
    return [line(el, "e2e.add.lead"), list];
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
  page_room_compare(m) {
    if (!m.enc) return this.beforeCompare(m);
    const { el } = this, id = this.room, who = this.nameOf(m), bot = m.kind === "bot";
    const number = el("code", { class: "e2e-number", translate: "no" }), msg = el("p", { class: "error", role: "alert" });
    const manage = bot ? null : el("input", { type: "checkbox" });
    const go = el("button", { type: "button", class: "primary wide", disabled: true }, t("e2e.compare.yes"));
    let digits = null;
    numberOf(m).then((n) => { digits = n; this.drawNumber(number, n); go.disabled = false; }, (e) => { msg.textContent = this.friendly(e); });
    go.addEventListener("click", async () => {
      go.disabled = this.busy = true; msg.textContent = "";
      try {
        const { enc, sig, device, kind } = m;
        await this.rooms.add(id, { id: m.id, kind, device, enc, sig }, !!manage?.checked, digits);
        this.busy = false; this.toast(t("e2e.added", { who })); this.changed();
        if (this.room === id && this.sheet.open) { this.show("room_code_show", m); this.heading.focus(); }
      } catch (e) { msg.textContent = t("members.add.failed", { why: this.friendly(e) }); go.disabled = this.busy = false; }
    });
    return [this.back("room_add"), line(el, bot ? "e2e.compare.bot" : "e2e.compare.person", { who }),
      bot ? this.cmdRow(this.joinCmd(m)) : null, number, bot ? null : this.fold(t("e2e.compare.where.ask"), null, line(el, "e2e.compare.where")), line(el, "e2e.compare.why"),
      manage && el("label", { class: "check" }, manage, ` ${t("e2e.compare.manage")}`),
      bot ? el("p", { class: "warn-box" }, parts("e2e.compare.both")) : null, bot ? el("p", { class: "help" }, t("e2e.compare.model")) : el("p", { class: "help" }, t("e2e.compare.history")),
      msg, go];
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
    const lead = !added ? "e2e.chcode.lead" : added.kind === "bot" ? "e2e.chcode.bot" : "e2e.chcode.person";
    return [line(el, lead, { who: added ? this.nameOf(added) : "" }), this.codeBox(id),
      added?.kind === "bot" ? el("p", { class: "help" }, parts("e2e.chcode.trust", { cmd: this.joinCmd(added) })) : null, el("p", { class: "help" }, t("e2e.chcode.help"))];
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
