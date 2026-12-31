// One person's keys for 🔒 channels on this device, and what the server keeps of them:
// the public keys, and backups that only the recovery code or a passkey opens. Nothing here draws.
// docs/e2e-encryption.md, section 5 says what happens when and why.
import { E2EError, createIdentity, createBackup, restoreBackup, createPasskeyBackup, restorePasskeyBackup, fingerprint, openState, sealState, safetyNumber } from "./e2e.js";
import * as device from "./store.js";
import { Rooms } from "./rooms.js";
export { refOf } from "./e2e.js";

const must = ({ data, error }) => { if (error) throw error; return data; };
const COPIES = 5; // of the keys, for one passkey: the same one can open differently on two devices
const sameKeys = (a, b) => a.enc === b.enc && a.sig === b.sig;

export const numberOf = async (contact) => safetyNumber(await fingerprint(contact));

export class Vault {
  #sb; #user; #identity = null; #current = null; #draft = null;

  // states:
  //   new       this account has no keys yet
  //   locked    it has, this device doesn't: the recovery code opens them, or a passkey
  //   replaced  this device has keys, but the account's were changed elsewhere
  //   ready
  state = "new";
  rooms = null; // the 🔒 channels, while the keys are here and right
  copies = null; // the backups that a passkey opens, the oldest first; null: there is no telling, or no such thing yet

  #tell;
  constructor(sb, user, tell) { this.#sb = sb; this.#user = user; this.#tell = tell; } // tell: see Rooms

  async load() {
    this.#identity = await device.loadIdentity(this.#user);
    [this.#current = null] = must(await this.#sb.from("e2e_identities").select("id,enc,sig,created_at")
      .eq("user_id", this.#user).is("retired_at", null));
    this.#settle();
    [this.rooms] = await Promise.all([this.state === "ready" ? new Rooms(this.#sb, this.#identity, this.#tell).load() : null, this.readCopies()]);
    return this;
  }
  // Without them everything goes on with the recovery code, so an error here is none.
  async readCopies() {
    const { data, error } = await this.#sb.from("e2e_passkey_backups").select("id,identity_id,passkey_id,backup,created_at").order("created_at").order("id").then((r) => r, (e) => ({ error: e }));
    this.copies = error || !Array.isArray(data) ? null : data.filter((c) => c.identity_id === this.#current?.id);
  }
  copiesOf(held) { return (this.copies ?? []).filter((c) => c.backup?.passkey === held.passkey); }
  // The copy that has to go before this passkey gets another one, or null.
  oldestOf(held) { const all = this.copiesOf(held); return all.length >= COPIES ? all[0] : null; }
  #settle() {
    const mine = this.#identity?.contact, theirs = this.#current;
    // Keys here that the server says it never saw: it lost them, or it lies. Either way they
    // are not thrown away, and making new ones is a choice of the person.
    this.state = !mine ? (theirs ? "locked" : "new") : theirs && sameKeys(mine, theirs) ? "ready" : "replaced";
  }

  // ---- making keys ----
  // The code is shown once. Nothing is stored anywhere before finish().
  async begin() {
    const { identity, secret } = await createIdentity({ id: this.#user, kind: "person" });
    const { code, backup } = await createBackup(this.#user, secret);
    this.#draft = { identity, backup };
    return code;
  }
  // `typed`: the code as the person typed it from where they kept it. It has to open the backup.
  // This and restore() end when the keys are kept here. Then load(): when that fails, they are not lost.
  // held: a passkey that shall open them too, { passkey, prf } from prf.js. When only that fails, they
  // give the error instead of throwing it.
  async finish(typed, held = null) {
    const { identity, backup } = this.#draft;
    const { secret } = await restoreBackup(this.#user, typed, backup);
    const { enc, sig } = identity.contact;
    let id;
    try {
      id = must(await this.#sb.rpc("e2e_set_identity", { p_enc: enc, p_sig: sig, p_backup: backup, p_replaces: this.#current?.id ?? null }));
    } catch (e) {
      // The answer may have been lost on its way: look whether they are there.
      const found = await this.#sb.from("e2e_identities").select("id,enc,sig,created_at").eq("user_id", this.#user).is("retired_at", null);
      if (found.error || !found.data[0] || !sameKeys(found.data[0], identity.contact)) throw e;
      id = found.data[0].id;
    }
    // From here on the code opens them, so a failure below loses nothing.
    await this.#keep(identity);
    this.#draft = null;
    return held && this.#add(id, secret, held, null).then(() => null, (e) => e);
  }
  async #keep(identity) {
    await Vault.leave(this.#user, identity);
    await device.saveIdentity(identity);
    keepStorage();
  }
  drop() { this.#draft = null; }

  // ---- the recovery code ----
  // Opens the newest backup it fits; there can be several for the same keys.
  async #open(code) {
    const kept = must(await this.#sb.from("e2e_backups").select("backup").eq("identity_id", this.#current.id).order("created_at", { ascending: false }));
    for (const { backup } of kept) {
      try {
        const opened = await restoreBackup(this.#user, code, backup);
        // The server could hand out a backup of keys that are over.
        if (sameKeys(opened.identity.contact, this.#current)) return opened;
      } catch (e) {
        if (!(e instanceof E2EError) || e.code === "bad_recovery_code") throw e;
      }
    }
    throw new E2EError("recovery_failed");
  }
  async restore(code, held = null) {
    const { identity, secret } = await this.#open(code);
    await this.#keep(identity);
    return held && this.#add(this.#current.id, secret, held, this.oldestOf(held)).then(() => null, (e) => e);
  }
  // Is what they kept the right one? Changes nothing.
  async tryCode(code) { await this.#open(code); }

  // ---- a passkey ----
  // held: { passkey, prf } from prf.js. What it opens is checked like what the recovery code opens. After new keys
  // were made, the old copies are no longer used.
  async #openHeld(held) {
    const left = this.#identity ? null : (await device.loadRemembered(this.#user))?.state;
    for (const { backup } of this.copiesOf(held).reverse()) {
      try {
        const { identity } = await restorePasskeyBackup(this.#user, held.passkey, held.prf, backup);
        if (!sameKeys(identity.contact, this.#current)) continue;
        if (left) await openState(identity, left);
        return identity;
      } catch (e) { if (!(e instanceof E2EError)) throw e; }
    }
    return null;
  }
  async opens(held) { return !!await this.#openHeld(held); }
  // Like restore(). False when no copy opens: then nothing has changed, and the recovery code is asked for.
  // Keys that are here already are only ever changed for others with the recovery code.
  // `still`: whether the person is still there. Someone who has signed out meanwhile gets no keys here, or not for long.
  async openWith(held, still = () => true) {
    const identity = this.#identity ? null : await this.#openHeld(held);
    if (!identity || !still()) return false;
    await this.#keep(identity);
    if (still()) return true;
    await Vault.leave(this.#user);
    return false;
  }
  // Only with the recovery code: the keys on this device can be used, but not read out to lock them once more.
  async addPasskey(code, held) {
    const { secret } = await this.#open(code);
    try { await this.#add(this.#current.id, secret, held, this.oldestOf(held)); } finally { await this.readCopies(); }
  }
  async #add(id, secret, held, oldest) {
    const backup = await createPasskeyBackup(this.#user, held.passkey, held.prf, secret);
    must(await this.#sb.rpc("e2e_add_passkey_backup", { p_identity_id: id, p_backup: backup, p_replaces: oldest?.id ?? null }));
  }

  // 30 digits that others compare, on the phone or face to face.
  number() { return numberOf(this.#identity.contact); }

  // ---- signing out ----
  // Takes the keys off this device, also before other ones come in, and leaves what the
  // server could lie about, see store.js. Needs no network.
  // next: the keys that come in their place. What stays then belongs to those, and starts anew when they are others.
  static async leave(user, next = null) {
    const identity = await device.loadIdentity(user);
    if (!identity) return;
    const left = await Rooms.leaving(user, identity);
    if (next && !sameKeys(next.contact, identity.contact)) left.state = await sealState(next, { version: 1, pins: {}, channels: [] });
    await device.signOut(user, left);
  }
  static owners() { return device.identityOwners(); }
  forgetHere() { this.#identity = this.#draft = this.rooms = null; }
}

// Browsers may clear a site's data when the device is full. Asking helps, and promises nothing.
function keepStorage() { globalThis.navigator?.storage?.persist?.().catch(() => { /* the code still opens them */ }); }
