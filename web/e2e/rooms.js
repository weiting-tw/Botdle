// The 🔒 channels of one person on this device: taking in rosters, changing them, sealing
// and opening messages, and when to stop writing. Nothing here draws. The rules are in
// docs/e2e-format.md; section 8 says what is left to the program that uses e2e.js: this one.
import { E2EError, Channel, encodeChannelCode, fingerprint, forMember, openState, refOf, safetyNumber, sealState } from "./e2e.js";
import * as device from "./store.js";

const must = ({ data, error }) => { if (error) throw error; return data; };
const code = (e) => (e instanceof E2EError ? e.code : null);
const headerOf = (h) => JSON.parse(atob(h.replaceAll("-", "+").replaceAll("_", "/"))); // not checked: that is for e2e.js
// Whom a message says it is from, for a person whose account is deleted: its row has nobody any more. Only what Channel.open()
// has checked with it counts, the signature of that very person. Broken: null, and it is refused as before.
const signerOf = (h) => { try { return headerOf(h).sender ?? null; } catch { return null; } };
// The server's own refusals start with a word: "e2e_epoch: ...".
const refusal = (e) => /^(e2e_\w+)/.exec(e?.message ?? "")?.[1] ?? (["42501", "22023", "23505", "23514"].includes(e?.code) ? "refused" : null);

// Signed by someone who manages the channel, and still perhaps right on our side: comparing
// the channel codes outside Botdle settles it. Any other hold needs a new channel code, or
// a roster that this device can take in.
export const MAY_COMPARE = ["other_roster", "grant_mismatch"];
const ofRoster = (h) => h.key.startsWith("roster:"); // over as soon as the server's roster is taken in

// ---- the book: what this browser knows about each 🔒 channel, besides the keys ----
// Which channels are 🔒 has to be known before anything is loaded and without the server,
// which could say that one is not and get plain text. So it is in localStorage, where
// app.js reads it by itself. It has ids, no names, no keys and no text, and it stays when
// someone signs out.
//   ok     this person has said that the channel is right, needed on a new device
//   holds  why nothing may be written there, until a person has compared: [{ code, key, who }]
//   sure   keys of the holds that were compared
//   seen   { from, ids }: the newest messages that were read here
//   owes   people who came in and don't have all of the older keys yet, for whoever let them in
//   given  { markOf(person): the oldest epoch they were given so far }, for those in owes
//   late   { before, from, ids }: at the last change of the key, see #late
const BOOK = "botdle.e2e"; // { channel id: { person's id: what is above } }
// A person with the keys they have now, in short: other keys make another mark. Part of a hash, not a key.
const markOf = async ({ manage, ...contact }) => (await fingerprint(contact)).slice(0, 12);
const readBook = () => { try { return JSON.parse(localStorage.getItem(BOOK)) ?? {}; } catch { return {}; } };

export class Rooms {
  #sb; #user; #me;
  #rooms = new Map(); // channel id -> { channel, revision }
  #anchors = new Map(); // channel id -> { channel, epoch, grant }, newest known, from the sealed states
  #pins = new Map(); // ref -> fingerprint this person compared, from any channel
  #opened = new Map(); // message id -> { of, what }: opened once is enough, as long as the server says that it is from the same one
  #version = 0;

  #busy = new Map(); // channel id -> settled once the roster that is being sent is taken in here, or wasn't
  #waiting = new Set(); // channels whose older keys were not given to this person yet
  #tell; // what is known about a channel may have changed: whoever shows it looks again
  constructor(sb, identity, tell = () => {}) { this.#sb = sb; this.#me = identity; this.#user = identity.contact.id; this.#tell = tell; }

  #loose = new Map(); // pages the browser refused to store: they count until the page is closed
  #page(id) { return this.#loose.get(id) ?? readBook()[id]?.[this.#user] ?? {}; }
  #write(id, change) {
    const all = readBook(), mine = { ...this.#page(id), ...change };
    all[id] = { ...all[id], [this.#user]: mine };
    try { localStorage.setItem(BOOK, JSON.stringify(all)); this.#loose.delete(id); } catch { this.#loose.set(id, mine); }
    this.#tell(id);
  }

  // ---- what is on this device ----
  async load() {
    for (const [id, { saved, revision }] of await device.loadChannels(this.#user)) await this.#take(id, saved, revision);
    const left = await device.loadRemembered(this.#user);
    for (const { channel, stopped } of left?.channels ?? []) {
      this.#write(channel, {});
      if (stopped && !this.#rooms.has(channel)) this.#hold(channel, { code: "stopped", key: "stopped", who: null });
    }
    if (left?.state) await this.#learn(left.state);
    const [newest] = must(await this.#sb.from("e2e_states").select("state").order("version", { ascending: false }).limit(1));
    if (newest) await this.#learn(newest.state);
    // Known from before, not on this device: back in with what the state says.
    for (const [id, anchor] of this.#anchors) {
      if (this.#rooms.has(id) || this.#page(id).holds?.length) continue;
      try { await this.#enter(id, await encodeChannelCode(anchor)); } catch (e) { console.warn("🔒", code(e) ?? e?.name); }
    }
    return this;
  }
  async #take(id, saved, revision) {
    this.#write(id, {});
    try {
      const channel = await Channel.load(this.#me, saved);
      this.#rooms.set(id, { channel, revision });
      for (const [ref, print] of Object.entries(channel.pins)) this.#pins.set(ref, print);
      this.#tell(id);
    } catch (e) { // broken: only the channel code starts it again
      this.#rooms.delete(id);
      this.#hold(id, { code: code(e) ?? "broken", key: "broken", who: null });
    }
  }
  // Signed by this person. The two may differ: another device stored one of them.
  async #learn(blob) {
    let state;
    try { state = await openState(this.#me, blob); } catch (e) { console.warn("🔒 state", code(e)); return; } // of keys that are over, or not ours
    this.#version = Math.max(this.#version, state.version);
    for (const anchor of state.channels) {
      const had = this.#anchors.get(anchor.channel);
      this.#write(anchor.channel, {});
      if (had?.epoch === anchor.epoch && had.grant !== anchor.grant) this.#hold(anchor.channel, { code: "fork", key: anchor.grant, who: null });
      if (!had || anchor.epoch > had.epoch) this.#anchors.set(anchor.channel, anchor);
    }
    for (const [ref, print] of Object.entries(state.pins)) {
      if (this.#pins.has(ref) && this.#pins.get(ref) !== print) this.#pins.delete(ref); // compare again
      else this.#pins.set(ref, print);
    }
  }
  // One change to a channel here, written down before anything else goes on. Another tab may
  // have changed it: then it is read again and the change is made anew. A refusal is written down
  // when it stopped the channel. Any other changed nothing, and saving would only make other tabs read it again.
  async #change(id, change) {
    for (let again = false; ; again = true) {
      const room = this.#rooms.get(id), over = ({ forked, removed }) => forked || removed, was = over(room.channel);
      let failed = null, result;
      try { result = await change(room.channel); } catch (e) { if (!(e instanceof E2EError)) throw e; failed = e; }
      if (failed && over(room.channel) === was) {
        if (await device.isCurrent(this.#user, id, room.revision)) throw failed;
        if (again) throw new device.StaleError();
        await this.#reread(id);
        continue;
      }
      try { room.revision = await device.saveChannel(this.#user, id, room.channel.save(), room.revision); } catch (e) {
        if (!(e instanceof device.StaleError) || again) throw e;
        await this.#reread(id);
        continue;
      }
      this.#tell(id);
      if (failed) throw failed;
      return result;
    }
  }
  async #reread(id) {
    const now = (await device.loadChannels(this.#user)).get(id);
    if (!now) { this.#rooms.delete(id); throw new device.StaleError(); } // signed out in another tab
    await this.#take(id, now.saved, now.revision);
  }

  // ---- may this person write here? ----
  has(id) { return this.#rooms.has(id) || this.#loose.has(id); }
  // { state: "ready" | "code" | "confirm" | "removed" | "stopped", hold }
  status(id) {
    const channel = this.#rooms.get(id)?.channel, [hold = null] = this.#page(id).holds ?? [];
    if (channel?.removed) return { state: "removed", hold: null };
    if (channel?.forked) return { state: "stopped", hold: { code: "other_roster", key: "fork", who: channel.fork.issuer } };
    if (hold) return { state: "stopped", hold };
    if (!channel?.latest) return { state: "code", hold: null };
    return { state: this.#page(id).ok ? "ready" : "confirm", hold: null };
  }
  #hold(id, hold) {
    const { holds = [], sure = [] } = this.#page(id);
    if (sure.includes(hold.key) || holds.some((h) => h.key === hold.key)) return;
    this.#write(id, { holds: [...holds, hold] });
  }
  #release(id, which) { this.#write(id, { holds: (this.#page(id).holds ?? []).filter((h) => !which(h)) }); }
  // Which list this is: what a person says yes to is the one they were shown, and no other.
  // null: none, or none that counts.
  listed(id) {
    const { channel } = this.#rooms.get(id) ?? {};
    return channel?.latest ? `${channel.latest}:${channel.hash(channel.latest)}` : null;
  }
  // Still that one, here and in every other tab?
  async #isListed(id, seen) {
    const room = this.#rooms.get(id);
    if (!room || !await device.isCurrent(this.#user, id, room.revision)) await this.#reread(id);
    return !!seen && this.listed(id) === seen;
  }
  // A person has compared outside Botdle, and what this device has is right.
  // A channel that has split starts again with our own code; that fails as long as the
  // server has the other half.
  // Both say whether it counted: false when `seen`, from listed(), is not the list any more.
  async sure(id, seen) {
    if (!await this.#isListed(id, seen)) return false;
    if (this.#rooms.get(id)?.channel.forked) await this.#enter(id, await this.code(id));
    const { holds = [], sure = [] } = this.#page(id);
    const compared = holds.filter((h) => MAY_COMPARE.includes(h.code));
    this.#write(id, { ok: true, holds: holds.filter((h) => !compared.includes(h)), sure: [...sure, ...compared.map((h) => h.key)].slice(-50) });
    return true;
  }
  async confirm(id, seen) {
    if (!await this.#isListed(id, seen) || this.status(id).state !== "confirm") return false;
    this.#write(id, { ok: true });
    return true;
  }

  // ---- rosters from the server ----
  // An older key that can't be taken in doesn't keep the ones that are here from those who wait for them.
  // The first of two errors is the one that is thrown.
  async look(id) {
    await this.sync(id);
    let failed = null;
    try { await this.backfill(id); } catch (e) { failed = e; }
    try { await this.#payHistory(id); } catch (e) {
      if (!failed) throw e;
      console.warn("🔒 history", code(e) ?? e?.code ?? e?.name);
    }
    if (failed) throw failed;
  }
  async sync(id) {
    if (!this.#rooms.has(id)) return;
    const refused = await this.#sendPending(id);
    const { channel } = this.#rooms.get(id);
    if (channel.forked || channel.removed) return;
    const [now] = must(await this.#sb.from("e2e_channels").select("epoch,grant_hash").eq("channel_id", id));
    if (!now) { if (channel.latest) this.#hold(id, { code: "no_roster", key: "roster:none", who: null }); return; }
    if (now.epoch === channel.latest && now.grant_hash === channel.hash(channel.latest)) {
      // Ours was refused, and nobody else was first: the same one would be refused every time, and no other could be made.
      if (refused) await this.#giveUp(id, refused);
      this.#release(id, ofRoster);
      return;
    }
    // Older than ours, or another one for the same epoch: accept() says what that means.
    const had = channel.latest, from = had ? Math.min(had + 1, now.epoch) : now.epoch;
    let done = false;
    for (const grant of await this.#grants(id, from)) {
      const known = channel.latest;
      try {
        // Meanwhile this page may have sent that very one itself and taken it in.
        await this.#change(id, (c) => grant.epoch > had && grant.epoch <= c.latest && c.hash(grant.epoch) === grant.hash ? null : c.accept(grant.delivery));
        done = grant.epoch === now.epoch;
        if (known) this.#keyChanged(id, known);
      } catch (e) {
        if (!code(e)) throw e;
        // Whatever the reason: the server says there is a new roster and we can't take it.
        this.#hold(id, { code: code(e), key: `${MAY_COMPARE.includes(code(e)) ? "" : "roster:"}${grant.hash}`, who: grant.issuer });
        return;
      }
    }
    if (done) this.#release(id, ofRoster); else this.#hold(id, { code: "epoch_gap", key: "roster:gap", who: null });
    await this.#saveState();
  }
  async #grants(id, from, to = null) {
    const some = (table, what) => { const q = this.#sb.from(table).select(what).eq("channel_id", id).gte("epoch", from); return to ? q.lte("epoch", to) : q; };
    const [grants, own] = await Promise.all([some("e2e_grants", "epoch,h,s,hash,issuer").order("epoch").then(must), some("e2e_roster", "epoch,ref,w").then(must)]);
    return grants.map(({ epoch, h, s, hash, issuer }) => ({ epoch, hash, issuer, delivery: { h, s, w: own.find((o) => o.epoch === epoch && o.ref === this.#me.ref)?.w ?? null } }));
  }
  // Was the lock in this list made for the keys this person has now? Someone who has changed
  // theirs is in the older lists with the ones before.
  #fits({ h, w }) {
    const { id, enc } = this.#me.contact;
    try { return !!w && headerOf(h).roster.some((m) => m.id === id && m.enc === enc); } catch { return false; }
  }
  // Older keys, one epoch at a time, as far as they were given to this person: with the lock
  // in the list if it fits, or else the one that a manager gave them later.
  async backfill(id) {
    const { channel } = this.#rooms.get(id) ?? {};
    if (!channel?.latest || channel.oldest === 1 || channel.forked || channel.removed) return;
    const [grants, given] = await Promise.all([this.#grants(id, 1, channel.oldest - 1),
      this.#sb.from("e2e_history").select("epoch,history").eq("channel_id", id).then(must)]);
    for (const { epoch, delivery } of grants.reverse()) {
      const history = given.find((g) => g.epoch === epoch)?.history ?? null;
      if (!delivery.w && !history) { this.#waiting.add(id); return; } // not given yet: the manager's page does it while it is open
      const fits = this.#fits(delivery);
      try { await this.#change(id, (c) => c.acceptHistory(delivery, fits ? null : history)); } catch (e) {
        if (!fits && code(e) === "unwrap_failed") { this.#waiting.add(id); return; } // made for the keys from before: the same as not given yet
        if (code(e)) this.#waiting.delete(id); // refused: nobody's page brings it
        throw e;
      }
    }
    this.#waiting.delete(id);
  }
  // Is the key of this epoch one that somebody else who manages the channel has yet to pass on?
  #comes(id, epoch) {
    const { channel } = this.#rooms.get(id) ?? {};
    return this.#waiting.has(id) && !channel.forked && !channel.removed && epoch < channel.oldest && channel.roster.some((m) => m.manage && refOf(m) !== this.#me.ref);
  }

  // ---- getting in ----
  async #enter(id, text) {
    const known = this.#rooms.get(id), pins = Object.fromEntries(this.#pins);
    const atLeast = Math.max(known?.channel.latest ?? 0, this.#anchors.get(id)?.epoch ?? 0);
    const channel = await Channel.join(this.#me, { code: text, pins, seen: known?.channel.seen ?? [], atLeast });
    if (channel.save().anchor.channel !== id) throw new E2EError("wrong_channel");
    // Written down only once the server's roster fits the code: until then there is nothing to keep.
    const [now] = must(await this.#sb.from("e2e_channels").select("epoch").eq("channel_id", id));
    const { epoch } = channel.save().anchor;
    const [first] = now ? await this.#grants(id, epoch, epoch) : [];
    if (!first) throw new E2EError("anchor_mismatch");
    await channel.accept(first.delivery);
    const revision = await device.saveChannel(this.#user, id, channel.save(), known?.revision ?? null);
    this.#rooms.set(id, { channel, revision });
    await this.sync(id);
    await this.backfill(id).catch((e) => console.warn("🔒 history", code(e) ?? e?.name)); // new messages work without
  }
  // With the code that someone who manages the channel gave this person outside Botdle.
  async join(id, text) {
    await this.#enter(id, text.trim());
    this.#write(id, { ok: true, holds: (this.#page(id).holds ?? []).filter(ofRoster) });
    await this.#saveState();
  }

  // ---- making and changing ----
  #making = null;
  async create(workspace, name) {
    if (!this.#making) {
      const id = globalThis.crypto.randomUUID();
      const channel = await Channel.create(this.#me, { channel: id, roster: [{ ...this.#me.contact, manage: true }] });
      const revision = await device.saveChannel(this.#user, id, channel.save(), null);
      this.#making = { id, room: { channel, revision } };
    }
    // Asked again with another name after a refusal, it is the same one: it was signed once.
    const { id, room } = this.#making, upload = room.channel.pending;
    must(await this.#sb.rpc("e2e_create_channel", { p_workspace_id: workspace, p_channel_id: id, p_name: name, p_upload: upload }));
    this.#write(id, { ok: true });
    this.#rooms.set(id, room); this.#making = null;
    await this.#change(id, (c) => c.accept(forMember(upload, this.#me.ref)));
    await this.#saveState();
    return id;
  }
  roster(id) { return this.#rooms.get(id)?.channel.roster ?? []; }
  manages(id) { return this.roster(id).some((m) => refOf(m) === this.#me.ref && m.manage); }
  epoch(id) { return this.#rooms.get(id)?.channel.latest ?? 0; }
  code(id) { const { channel } = this.#rooms.get(id); return channel.forked ? channel.restartCode() : channel.code(); }
  // null: never compared by this person; false: compared, and it was another one.
  async compared(contact) { const had = this.#pins.get(refOf(contact)); return had === undefined ? null : had === await fingerprint(contact); }

  add(id, contact, manage, digits) { return this.alter(id, { put: [{ contact, manage, digits }] }); }
  remove(id, refs) { return this.alter(id, { out: refs }); }
  // One change of the list. out: refs. put: [{ contact, manage, digits }], new or in place of the one with the same
  // ref; this person has compared each contact, and the 30 digits they saw were these. seen: the list it was decided by, from listed().
  async alter(id, { out = [], put = [], seen = null }) {
    const prints = new Map();
    for (const { contact, digits } of put) {
      const print = await fingerprint(contact);
      if (safetyNumber(print) !== digits) throw new E2EError("fingerprint_mismatch"); // changed since it was shown
      prints.set(refOf(contact), print);
    }
    for (const [ref, print] of prints) {
      this.#pins.set(ref, print);
      for (const { channel } of this.#rooms.values()) if (channel.pins[ref] !== undefined) channel.pin(ref, print);
    }
    if (prints.size) await this.#change(id, async (c) => { for (const [ref, print] of prints) c.pin(ref, print); });
    const from = seen ?? this.listed(id), stay = this.roster(id).filter((m) => !out.includes(refOf(m)) && !prints.has(refOf(m)));
    await this.#next(id, [...stay, ...put.map(({ contact, manage }) => ({ ...contact, manage }))], from);
  }
  // Who can't be in the next list as they are in this one: the server takes none of it then. left: they went, or have
  // no keys any more. anew: [{ contact, manage }], the keys they have now, to be compared again.
  async stale(id) {
    const rows = await this.outdated(id), old = this.roster(id).filter((m) => refOf(m) !== this.#me.ref && rows.some((r) => r.ref === refOf(m)));
    const other = old.filter((m) => rows.some((r) => r.ref === refOf(m) && r.reason !== "left")), ids = (kind) => other.filter((m) => m.kind === kind).map((m) => m.id);
    const keys = (table, what, by, who) => who.length ? this.#sb.from(table).select(`${by},enc,sig${what}`).is("retired_at", null).in(by, who).then(must) : [];
    const [people, bots] = await Promise.all([keys("e2e_identities", "", "user_id", ids("person")), keys("e2e_bot_keys", ",device", "agent_id", ids("bot"))]);
    const now = other.map(({ id: who, kind, device, manage, enc, sig }) => {
      const has = kind === "bot" ? bots.find((k) => k.agent_id === who && k.device === device) : people.find((k) => k.user_id === who);
      if (kind === "bot" && has?.enc === enc && has.sig === sig) return null; // the same keys, and still refused: that computer is cut off
      return has && { contact: { id: who, kind, device, enc: has.enc, sig: has.sig }, manage };
    }).filter(Boolean);
    return { left: old.filter((m) => !now.some((x) => refOf(x.contact) === refOf(m))), anew: now };
  }

  // from: the list that this one was made from. Another tab may have taken in a newer one, and what that changed must not be undone.
  async #next(id, roster, from) {
    const free = this.#claim(id);
    let upload = null;
    try {
      upload = await this.#change(id, (c) => {
        if (`${c.latest}:${c.hash(c.latest)}` !== from) throw new E2EError("list_changed");
        return c.prepareGrant(roster);
      });
      must(await this.#sb.rpc("e2e_grant", { p_channel_id: id, p_upload: upload }));
    } catch (e) {
      free();
      if (!upload || !refusal(e)) throw e; // no answer: it is sent again by sync(), the very same one
      // Someone else was first, or it doesn't fit any more. Take theirs, and drop ours if it is still there.
      await this.sync(id);
      await this.#giveUp(id, upload);
      throw e;
    }
    await this.#taken(id, upload, free);
  }
  // While one is on its way, a look at the channel waits for it: it would send the same one again, and only one of the
  // two could take it in. The other would say that nothing was changed. Call what this gives back when that is over.
  #claim(id) {
    let over;
    const mine = new Promise((ok) => { over = ok; });
    this.#busy.set(id, mine);
    return () => { if (this.#busy.get(id) === mine) this.#busy.delete(id); over(); };
  }
  async #taken(id, upload, free) {
    const known = this.epoch(id), before = this.roster(id);
    try { await this.#change(id, (c) => c.accept(forMember(upload, this.#me.ref))); } finally { free(); }
    this.#keyChanged(id, known);
    // People who come later may read what was said before; bots may not. Written down
    // first, so that a lost connection only puts it off.
    // The older keys that a manager gave others count only while that manager is in the list with the same keys. After
    // that everyone gets them again: which ones came from whom isn't known here.
    const all = this.roster(id), gave = before.some((b) => b.manage && !all.some((m) => m.manage && refOf(m) === refOf(b) && m.sig === b.sig));
    const came = all.filter((m) => m.kind === "person" && (gave || !before.some((b) => refOf(b) === refOf(m) && b.enc === m.enc)));
    if (came.length) {
      const marks = await Promise.all(came.map(markOf)), { owes = [], given = {} } = this.#page(id);
      this.#write(id, { owes: [...new Set([...owes, ...came.map(refOf)])], given: Object.fromEntries(Object.entries(given).filter(([mark]) => !marks.includes(mark))) });
    }
    this.#release(id, ofRoster);
    await this.#saveState();
    await this.#payHistory(id).catch((e) => console.warn("🔒 history", code(e) ?? e?.code ?? e?.name)); // look() tries again
  }
  // The server won't take this one. Another tab may have made the next one meanwhile: that one stays.
  async #giveUp(id, { h }) {
    const is = (c) => c?.pending?.h === h;
    if (is(this.#rooms.get(id)?.channel)) await this.#change(id, (c) => is(c) ? c.dropPending() : null);
  }
  // One whose answer never came. Given back when the server has said no to it now.
  async #sendPending(id) {
    while (this.#busy.has(id)) await this.#busy.get(id);
    const { channel } = this.#rooms.get(id), upload = channel.pending;
    if (!upload || !channel.latest) return;
    const free = this.#claim(id);
    try { must(await this.#sb.rpc("e2e_grant", { p_channel_id: id, p_upload: upload })); } catch (e) {
      free();
      if (!refusal(e)) throw e;
      return upload; // sync() goes on to see which one the server has
    }
    await this.#taken(id, upload, free);
  }
  // As far as this device has the older keys itself. While it still waits for some, they stay owed, and what
  // the server has taken is not sent again.
  async #payHistory(id) {
    const { owes } = this.#page(id), { channel } = this.#rooms.get(id) ?? {};
    if (!owes?.length || !channel?.latest || channel.forked || channel.removed) return;
    const left = channel.roster.filter((m) => owes.includes(refOf(m))), all = channel.oldest === 1; // before giving: more may come meanwhile
    for (const m of left) await this.#giveHistory(id, channel, m);
    // The roster may have changed on the way: who left is owed nothing, and new keys still are.
    const roster = this.roster(id), now = this.#page(id);
    const still = now.owes.filter((ref) => { const m = roster.find((x) => refOf(x) === ref); return m && !(all && left.some((x) => x.enc === m.enc)); });
    if (still.length < now.owes.length) this.#write(id, { owes: still, given: still.length ? now.given : {} });
  }
  async #giveHistory(id, channel, m) {
    const mark = await markOf(m), from = this.#page(id).given?.[mark] ?? channel.latest;
    let to = from;
    try {
      for (let epoch = from - 1; epoch >= channel.oldest; epoch--) {
        must(await this.#sb.rpc("e2e_add_history", { p_channel_id: id, p_epoch: epoch, p_history: await channel.makeHistory(epoch, refOf(m)) }));
        to = epoch;
      }
    } finally { if (to < from) this.#write(id, { given: { ...this.#page(id).given, [mark]: to } }); }
  }
  // Who holds the key and shouldn't any more, as the server tells it. A person decides.
  async outdated(id) { return must(await this.#sb.rpc("e2e_outdated", { p_channel_id: id })); }

  // ---- messages ----
  // The id is the same however often it is sent, so it arrives once.
  async seal(id, { key, text, mentions, replyTo, share = null }) {
    for (let again = false; ; again = true) {
      await this.sync(id);
      if (this.status(id).state !== "ready") throw new Error("e2e_stopped");
      const { channel, revision } = this.#rooms.get(id);
      const envelope = await channel.seal({ id: key, type: "text", mentions, reply_to: replyTo }, share ? { text, share } : { text });
      if (await device.isCurrent(this.#user, id, revision)) return envelope;
      if (again) throw new device.StaleError();
      await this.#reread(id);
    }
  }
  // Fills in m.body, or m.closed with why it can't be read, and m.marks: "late", "keys".
  async open(id, messages) {
    let synced = false;
    for (const m of messages) {
      if (m.sender_kind === "system" || m.out) continue;
      if (!m.e2e) { Object.assign(m, { body: "", closed: "plain" }); continue; } // nobody in the channel wrote this
      const had = this.#opened.get(m.id), of = [m.e2e.s, m.sender_kind, m.sender_user_id, m.sender_agent_id].join();
      if (had?.of === of) { Object.assign(m, had.what); continue; }
      let what;
      try { what = await this.#open(id, m); } catch (e) {
        if (code(e) === "unknown_epoch" && !synced) { // the roster came with it
          synced = true;
          await this.sync(id); await this.backfill(id).catch(() => {});
          try { what = await this.#open(id, m); } catch (e2) { e = e2; }
        }
        if (!what) {
          if (!code(e)) throw e;
          Object.assign(m, { body: "", closed: code(e) === "unknown_epoch" && this.#comes(id, headerOf(m.e2e.h).epoch) ? "waiting" : code(e) });
          continue; // not kept: it may open once the keys are here
        }
      }
      this.#opened.set(m.id, { of, what });
      Object.assign(m, what);
    }
    this.#remember(id, messages);
  }
  async #open(id, m) {
    const { channel } = this.#rooms.get(id) ?? {};
    if (!channel) throw new E2EError("unknown_epoch");
    const bot = m.sender_kind === "agent", nobody = !bot && !m.sender_user_id && !m.sender_agent_id;
    const row = { channel: m.channel_id, id: m.id, sender: nobody ? signerOf(m.e2e.h) : m.sender_user_id ?? m.sender_agent_id, sender_kind: bot ? "bot" : "person",
      type: m.type, reply_to: m.reply_to_id, mentions: m.mentioned_agent_ids ?? [], due_at: null, reassigns: null };
    try {
      const { header, content, stale, verified } = await channel.open(row, m.e2e);
      const marks = [stale && this.#late(id, header.epoch, m) && "late", verified === false && "keys"].filter(Boolean);
      // Who signed it goes with it. If they are still here after all, the page names them: the server can't hide who wrote something.
      return { body: content.text, share: content.share ?? null, closed: null, marks, ...(nobody && { sender_user_id: header.sender }) };
    } catch (e) {
      // A member goes by another roster for the newest epoch: someone may have been given another half.
      if (code(e) === "grant_mismatch" && headerOf(m.e2e.h).epoch === channel.latest) {
        this.#hold(id, { code: "grant_mismatch", key: m.id, who: row.sender });
      }
      throw e;
    }
  }
  // Someone who was removed can still write with the old key and an old time, if the server
  // helps. What was read here before the key changed is known; anything else from then is marked.
  #late(id, epoch, m) {
    const { late } = this.#page(id);
    return !!late && epoch <= late.before && m.created_at >= late.from && !late.ids.includes(m.id);
  }
  #remember(id, messages) {
    const read = messages.filter((m) => m.e2e && !m.closed), { seen } = this.#page(id);
    const ids = [...new Set([...(seen?.ids ?? []), ...read.map((m) => m.id)])];
    if (!read.length || ids.length === seen?.ids.length) return;
    const from = [seen?.from, ...read.map((m) => m.created_at)].filter(Boolean).sort()[0];
    this.#write(id, { seen: { from, ids: ids.slice(-300) } });
  }
  #keyChanged(id, before) {
    const { seen } = this.#page(id);
    if (seen) this.#write(id, { late: { before, from: seen.from, ids: seen.ids } });
  }

  // ---- the state that goes to the server, sealed and signed ----
  #state() {
    const channels = new Map(this.#anchors);
    for (const [id, { channel }] of this.#rooms) if (channel.latest) channels.set(id, { channel: id, epoch: channel.latest, grant: channel.hash(channel.latest) });
    return { pins: Object.fromEntries(this.#pins), channels: [...channels.values()] };
  }
  async #saveState() {
    try {
      for (let i = 0; i < 4; i++) {
        const version = this.#version + 1;
        const { error } = await this.#sb.rpc("e2e_save_state", { p_version: version, p_state: await sealState(this.#me, { version, ...this.#state() }) });
        if (!error) { this.#version = version; return; }
        if (error.code !== "23505") throw error;
        // Another device was faster: take in what it knows.
        const [newest] = must(await this.#sb.from("e2e_states").select("version,state").order("version", { ascending: false }).limit(1));
        await this.#learn(newest.state);
        this.#version = Math.max(this.#version, newest.version);
      }
    } catch (e) { console.warn("🔒 state", code(e) ?? e?.code ?? e?.name); } // the channel works; the next change tries again
  }

  // ---- signing out ----
  // What store.js keeps for the next sign-in. A channel that can't be read counts as stopped.
  static async leaving(user, identity) {
    const channels = [], anchors = [], pins = {};
    for (const [id, { saved, revision }] of await device.loadChannels(user)) {
      let channel = null;
      try { channel = await Channel.load(identity, saved); } catch { /* stopped */ }
      channels.push({ channel: id, revision, stopped: !channel || channel.forked || channel.removed });
      if (channel?.latest) anchors.push({ channel: id, epoch: channel.latest, grant: channel.hash(channel.latest) });
      Object.assign(pins, channel?.pins);
    }
    // What the record from the last time knows, and this device didn't get back into.
    const before = await device.loadRemembered(user);
    if (before?.state) {
      try {
        const old = await openState(identity, before.state);
        for (const a of old.channels) if (!anchors.some((x) => x.channel === a.channel)) anchors.push(a);
      } catch { /* sealed with keys that are over */ }
    }
    return { channels, state: await sealState(identity, { version: 1, pins, channels: anchors }) };
  }
}
