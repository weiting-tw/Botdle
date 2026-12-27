// Sharing from a 🔒 channel with a bot that can't be in one, such as one connected with MCP: a person
// picks messages, sees the exact text, and it goes to an ordinary channel, where the server can
// read it. A sealed record of it stays in the 🔒 channel. docs/e2e-encryption.md, section 15.
// Pages of the same window as the keys, so they are methods of Secret (secret.js).
import { t, parts } from "./i18n.js";

export const MOST = 20;
const LONGEST = 32000, LISTED = 50, LOOK_AGAIN = 60000;
// An @ in the text calls nobody: only the bot that was chosen is called.
const quiet = (text) => inSight(text).replaceAll("@", "\uFF20");
// What can't be seen is written out as ⟨U+202E⟩: a bot reads it, and whoever looks at the preview
// would not know that it is there. Emoji keep what holds them together. A space is a space.
const EMOJI = String.raw`\p{Extended_Pictographic}`;
const HOLDS = String.raw`(?<=[${EMOJI}\p{Emoji_Modifier}\uFE0F])\u200D(?=${EMOJI})|(?<=${EMOJI})\uFE0F|(?<=[0-9#*])\uFE0F(?=\u20E3)`;
const UNSEEN = new RegExp(String.raw`(${HOLDS})|[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}\p{Cn}\p{Cs}\u2800]|(?![\t\n\r\v\f\x85])\p{Cc}`, "gu");
export const inSight = (text) => text.replace(UNSEEN, (c, holds) => holds ?? `\u27E8U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}\u27E9`).replace(/(?!\u3000)\p{Zs}/gu, " ");
const lines = (text) => text.split(/\r\n|[\n\r\v\f\x85\u2028\u2029]/);

// What goes to the ordinary channel, to the letter. `who` gives a message's writer a name;
// without it they are A, B…, so that the bot can tell them apart and learns no more.
export function shareText({ handle, question, messages, who = null }) {
  const writers = [...new Set(messages.map((m) => m.sender_user_id ?? m.sender_agent_id))];
  const name = (m) => who ? lines(quiet(who(m))).join(" ") : String.fromCharCode(65 + writers.indexOf(m.sender_user_id ?? m.sender_agent_id));
  return [`@${handle} ${quiet(question.trim())}`.trim(), t("share.text.lead", { n: messages.length }),
    ...messages.map((m) => `${t("share.text.who", { who: name(m) })}${m.marks?.includes("late") ? t("share.text.late") : ""}\n${lines(quiet(m.body)).map((x) => `> ${x}`).join("\n")}`)].join("\n\n");
}
// Not one whose writer has other keys than those that were compared: who wrote it is not sure.
export const mayShare = (m) => !m.marks?.includes("keys") && !!m.body && !m.closed && !m.out && !m.share && m.sender_kind !== "system";

// Who reads what goes to a channel, as the preview says it.
const whoReads = ({ channel, bot }, all) => JSON.stringify([channel.name, channel.visibility, channel.human_wake_policy, bot.handle, all.filter((x) => x.channel.id === channel.id).map((x) => x.bot.id).sort()]);
class Gone extends Error {} // the channel or the bot can't be shared with any more
const LATE = "no answer in time"; // of within() in app.js: it may still arrive

export const sharePages = {
  startShare(m) {
    const { channel, messages } = this.around();
    this.room = channel;
    const all = messages.filter(mayShare), at = all.findIndex((x) => x.id === m.id);
    // The ones around it: as it is on the screen, also when it is an old one.
    const from = Math.max(0, Math.min(at - LISTED / 2, all.length - LISTED));
    this.sharing = { list: all.slice(from, from + LISTED), picked: new Set([m.id]), question: "", to: null, named: false, kept: false, tried: false }; // kept: the record is stored. tried: the text was sent, and whether it arrived isn't known
    this.busy = false; // one that was closed is over
    this.openSheet("e2e-sheet"); this.show("room_share");
    this.body.querySelector("input:checked")?.closest("label").scrollIntoView({ block: "center" });
  },
  canShare: mayShare,
  // The next page of this window, said by a screen reader too: its title, and what stands first on it.
  step(page, ...more) {
    this.show(page, ...more);
    this.heading.setAttribute("aria-describedby", "share-note share-first"); this.heading.focus();
  },
  // Every bot in every ordinary channel where this person may write, as { channel, bot }. Read from the
  // server each time: what the page has may be older. Who may write: as private.can_post_channel.
  async targets() {
    const { workspace, agents } = this.around(), of = (table, what) => this.sb.from(table).select(what).eq("workspace_id", workspace);
    const [channels, bots, mine, me] = (await this.within(15000, Promise.all([of("channels", "*").order("name"), of("channel_members", "channel_id,agent_id").eq("kind", "agent"),
      of("channel_members", "channel_id,permission").eq("kind", "human").eq("user_id", this.user), of("workspace_members", "role").eq("user_id", this.user)]))).map(({ data, error }) => { if (error) throw error; return data; });
    const all = me.some((m) => ["owner", "admin"].includes(m.role)), may = (c) => all || mine.some((m) => m.channel_id === c.id && ["post", "task", "admin"].includes(m.permission));
    return channels.filter((c) => !c.archived_at && !c.paused_at && !c.e2e && !this.isLocked(c.id) && may(c)).flatMap((channel) =>
      agents.filter((bot) => bots.some((x) => x.channel_id === channel.id && x.agent_id === bot.id)).map((bot) => ({ channel, bot })));
  },
  page_room_share() {
    const { el } = this, s = this.sharing;
    const count = el("p", { class: "help", role: "status" }), go = el("button", { type: "button", class: "primary wide", onclick: () => this.step("room_share_preview") }, t("share.preview"));
    const fresh = () => {
      count.textContent = t("share.count", { n: s.picked.size, max: MOST });
      go.disabled = !s.picked.size || s.picked.size > MOST || !s.to || !s.question.trim();
    };
    const list = el("div", { class: "share-list", role: "group", "aria-label": t("share.pick") }, s.list.map((m) => el("label", { class: "share-pick" },
      el("input", { type: "checkbox", checked: s.picked.has(m.id), onchange: (e) => { s.picked[e.target.checked ? "add" : "delete"](m.id); fresh(); } }),
      el("span", {}, el("b", {}, this.writer(m)), " ", el("span", { class: "muted" }, this.when(m)), el("span", { class: "share-gist" }, m.body)))));
    const where = el("select", { disabled: true, onchange: () => { s.to = s.targets[where.value] ?? null; fresh(); } }, el("option", { value: "" }, t("loading")));
    const none = el("p", { class: "help" });
    this.targets().then((all) => {
      if (this.sharing !== s || this.page !== "room_share") return;
      const was = all.find((x) => s.to && x.bot.id === s.to.bot.id && x.channel.id === s.to.channel.id);
      Object.assign(s, { targets: all, to: was ?? (all.length === 1 ? all[0] : null) });
      where.replaceChildren(...(s.to ? [] : [el("option", { value: "" }, t("share.to.choose"))]), ...all.map((x, i) => el("option", { value: String(i) }, t("share.to.option", { bot: x.bot.handle, channel: x.channel.name }))));
      if (s.to) where.value = String(all.indexOf(s.to));
      where.disabled = !all.length;
      if (!all.length) none.textContent = t("share.to.none");
      fresh();
    }, (e) => { none.textContent = t("load.failed", { why: this.friendly(e) }); });
    const question = el("textarea", { rows: 3, maxlength: 4000, placeholder: t("share.ask.hint"), oninput: () => { s.question = question.value; fresh(); } });
    question.value = s.question;
    fresh();
    return [el("p", { id: "share-first" }, parts("share.lead")), el("h3", {}, t("share.pick")), list, count,
      el("label", { class: "field" }, t("share.to"), where), none, el("label", { class: "field" }, t("share.ask"), question),
      el("label", { class: "check" }, el("input", { type: "checkbox", checked: s.named, onchange: (e) => { s.named = e.target.checked; } }), ` ${t("share.names")}`),
      el("p", { class: "help" }, t("share.names.help")), go];
  },
  // The very text that is sent, and who will be able to read it. note: why it is shown again.
  page_room_share_preview(note = "") {
    const { el } = this, s = this.sharing, { bot, channel } = s.to;
    const messages = s.list.filter((m) => s.picked.has(m.id));
    // A new record for each preview: one that was stored has the text of its own.
    if (!s.kept) Object.assign(s, { text: shareText({ handle: bot.handle, question: s.question, messages, who: s.named ? (m) => this.writer(m, true) : null }), record: crypto.randomUUID(), key: crypto.randomUUID() });
    s.seen = whoReads(s.to, s.targets);
    const { text } = s, long = [...text].length > LONGEST, msg = el("p", { class: "error", role: "alert" }, long ? t("share.long") : "");
    const bots = s.targets.filter((x) => x.channel.id === channel.id).map((x) => `@${x.bot.handle}`).join(t("list.comma"));
    const go = el("button", { type: "button", class: "primary", disabled: long, onclick: async () => {
      go.disabled = this.busy = true; msg.textContent = ""; back?.remove();
      const here = () => !this.over && !this.gone?.() && this.sharing === s && this.sheet.open;
      let page = "room_share_done", more = [], why = null;
      try { if (!await this.sendShare(s, messages.map((m) => m.id), here)) { page = "room_share_preview"; more = [t("share.changed")]; } } catch (e) { why = e; }
      if (!this.sharing || this.sharing === s) this.busy = false; // not of another one that they began meanwhile
      if (this.over) return;
      if (why && here()) {
        msg.textContent = t(s.tried ? "share.unsure" : s.kept ? "share.failed.kept" : "share.failed", { why: why instanceof Gone ? t("share.gone", { bot: bot.handle, channel: channel.name }) : this.friendly(why) });
        go.disabled = false; go.textContent = t("share.again"); if (back && !s.kept) go.before(back); if (document.activeElement === document.body) go.focus();
      } else if (!why && here()) this.step(page, ...more);
      if (s.kept) this.changed();
    } }, t("share.go", { channel: channel.name }));
    const back = s.kept ? null : this.backBtn(() => this.step("room_share"));
    // The line that is there for the bot is paler. The text stays the one that is sent.
    const lead = t("share.text.lead", { n: messages.length }), at = text.indexOf(`\n\n${lead}\n\n`) + 2;
    const exact = at > 1 ? [text.slice(0, at), el("span", { class: "muted" }, lead), text.slice(at + lead.length)] : text;
    return [note && el("p", { class: "error", role: "alert", id: "share-note" }, note), el("p", { class: "warn-box", id: "share-first" }, parts("share.warn")),
      el("p", {}, parts(channel.visibility === "private" ? "share.who.private" : "share.who.public", { channel: channel.name, bots })),
      channel.human_wake_policy === "all_agents" ? el("p", {}, parts("share.wakes.all")) : null,
      /\u27E8U\+[0-9A-F]+\u27E9/.test(text) ? el("p", {}, parts("share.unseen")) : null,
      el("h3", {}, t("share.exact")), el("pre", { class: "share-text", tabindex: "0" }, exact), msg, el("div", { class: "row share-go" }, back, go)];
  },
  page_room_share_done() {
    const { el } = this, { bot, channel } = this.sharing.to;
    return [el("p", { id: "share-first" }, t(this.byMcp(bot) ? "share.done.mcp" : "share.done", { bot: bot.handle, channel: channel.name })),
      el("button", { type: "button", class: "primary wide", onclick: () => { this.closeSheet("e2e-sheet"); this.goChannel(channel.id); } }, t("share.done.go", { channel: channel.name }))];
  },
  // The record first: without it nothing is sent. Both keep their id when they are sent again. True: it is there.
  // False: who will read it is not what the preview said, so the preview has to be looked at again.
  // here: whether they are still at it. Closing the window or signing out before the text leaves stops it.
  async sendShare(s, ids, here) {
    const { workspace } = this.around(), id = this.room, { channel } = s.to;
    const on = () => { if (!here()) throw new Error("e2e_stopped"); };
    const put = async (row) => {
      on();
      const { error } = await this.within(30000, this.sb.from("messages").insert({ workspace_id: workspace, sender_kind: "human", sender_user_id: this.user, ...row }));
      if (error && error.code !== "23505") throw error; // 23505: it had arrived the time before
    };
    const arrived = async () => {
      const { data, error } = await this.within(10000, this.sb.from("messages").select("id").eq("sender_user_id", this.user).eq("idempotency_key", s.key).eq("channel_id", channel.id).limit(1));
      if (error) throw error;
      return data.length > 0;
    };
    const same = async () => {
      const all = await this.targets(), now = all.find((x) => x.bot.id === s.to.bot.id && x.channel.id === channel.id);
      if (!now) throw new Gone();
      if (whoReads(now, all) === s.seen) return true;
      Object.assign(s, { targets: all, to: now });
      return false;
    };
    if (s.tried && await arrived()) { s.tried = false; this.sent.delete(s.key); return true; }
    s.tried = false;
    if (!await same()) return false;
    if (!s.kept) {
      const share = { channel: channel.id, name: channel.name.slice(0, 100), messages: ids, key: s.key };
      const seal = async () => { on(); return { channel_id: id, id: s.record, idempotency_key: s.record, body: "", e2e: await this.rooms.seal(id, { key: s.record, text: s.text, mentions: [], replyTo: null, share }) }; };
      try { await put(await seal()); } catch (e) {
        if (!/^e2e_stale_epoch/.test(e?.message)) throw e;
        await put(await seal());
      }
      s.kept = true;
      if (!await same()) return false; // storing it took a while
    }
    on(); s.tried = true;
    try { await put({ channel_id: channel.id, body: s.text, idempotency_key: s.key }); } catch (e) {
      const there = await arrived().catch(() => null); // null: could not find out
      if (!there) { if (there === false && e.message !== LATE) s.tried = false; throw e; }
    }
    s.tried = false; this.sent.delete(s.key);
    return true;
  },

  // ---- the record, in the 🔒 channel ----
  shareView(m) {
    const { el } = this, { share } = m, there = this.around().channels.find((c) => c.id === share.channel), found = this.sent.get(share.key);
    if (there && !found?.row) this.lookSent(m);
    const state = !there ? t("share.record.away") : found?.row ? null : found?.at && Date.now() - new Date(m.created_at) > LOOK_AGAIN ? t("share.record.missing") : t("loading");
    return el("div", { class: "share-record" },
      el("div", {}, el("span", { class: "i i-share", "aria-hidden": "true" }), " ", parts("share.record", { n: share.messages.length, channel: there?.name ?? share.name })),
      el("details", { class: "more" }, el("summary", {}, t("share.record.text")), el("pre", { class: "share-text" }, m.body)),
      state ? el("p", { class: "muted small" }, state) : el("button", { type: "button", class: "small-btn", onclick: () => this.goTo(found.row) }, t("share.record.go")));
  },
  // Whether the message is in the ordinary channel. The server says it, so it can only be a hint.
  async lookSent(m) {
    const { share } = m, was = this.sent.get(share.key);
    if (was?.asking || (was?.at && Date.now() - was.at < LOOK_AGAIN)) return;
    this.sent.set(share.key, { asking: true });
    let row = null;
    try {
      const { data, error } = await this.sb.from("messages").select("id,channel_id,created_at").eq("sender_user_id", m.sender_user_id).eq("idempotency_key", share.key).eq("channel_id", share.channel).limit(1);
      if (error) throw error;
      row = data[0] ?? null;
    } catch (e) { console.warn("🔒", e?.code ?? e?.name); this.sent.delete(share.key); return; }
    this.sent.set(share.key, { row, at: Date.now() });
    if (!this.over) this.changed();
  },
};
