// One person's keys for 🔒 channels on this device, and what the server keeps of them:
// the public keys, and backups that only the recovery code opens. Nothing here draws.
// docs/e2e-encryption.md, section 5 says what happens when and why.
import { E2EError, createIdentity, createBackup, restoreBackup, fingerprint, safetyNumber } from "./e2e.js";
import * as device from "./store.js";
import { Rooms } from "./rooms.js";
export { refOf } from "./e2e.js";

const must = ({ data, error }) => { if (error) throw error; return data; };
const sameKeys = (a, b) => a.enc === b.enc && a.sig === b.sig;

export const numberOf = async (contact) => safetyNumber(await fingerprint(contact));

export class Vault {
  #sb; #user; #identity = null; #current = null; #draft = null;

  // states:
  //   new       this account has no keys yet
  //   locked    it has, this device doesn't: the recovery code opens them
  //   replaced  this device has keys, but the account's were changed elsewhere
  //   ready
  state = "new";
  rooms = null; // the 🔒 channels, while the keys are here and right

  #tell;
  constructor(sb, user, tell) { this.#sb = sb; this.#user = user; this.#tell = tell; } // tell: see Rooms

  async load() {
    this.#identity = await device.loadIdentity(this.#user);
    [this.#current = null] = must(await this.#sb.from("e2e_identities").select("id,enc,sig,created_at")
      .eq("user_id", this.#user).is("retired_at", null));
    this.#settle();
    this.rooms = this.state === "ready" ? await new Rooms(this.#sb, this.#identity, this.#tell).load() : null;
    return this;
  }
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
  async finish(typed) {
    const { identity, backup } = this.#draft;
    await restoreBackup(this.#user, typed, backup);
    const { enc, sig } = identity.contact;
    try {
      must(await this.#sb.rpc("e2e_set_identity", { p_enc: enc, p_sig: sig, p_backup: backup, p_replaces: this.#current?.id ?? null }));
    } catch (e) {
      // The answer may have been lost on its way: look whether they are there.
      const found = await this.#sb.from("e2e_identities").select("id,enc,sig,created_at").eq("user_id", this.#user).is("retired_at", null);
      if (found.error || !found.data[0] || !sameKeys(found.data[0], identity.contact)) throw e;
    }
    // From here on the code opens them, so a failure below loses nothing.
    await Vault.leave(this.#user);
    await device.saveIdentity(identity);
    this.#draft = null;
    keepStorage();
  }
  drop() { this.#draft = null; }

  // ---- the recovery code ----
  // Opens the newest backup it fits; there can be several for the same keys.
  async #open(code) {
    const kept = must(await this.#sb.from("e2e_backups").select("backup").eq("identity_id", this.#current.id).order("created_at", { ascending: false }));
    for (const { backup } of kept) {
      try {
        const { identity } = await restoreBackup(this.#user, code, backup);
        // The server could hand out a backup of keys that are over.
        if (sameKeys(identity.contact, this.#current)) return identity;
      } catch (e) {
        if (!(e instanceof E2EError) || e.code === "bad_recovery_code") throw e;
      }
    }
    throw new E2EError("recovery_failed");
  }
  async restore(code) {
    const identity = await this.#open(code);
    await Vault.leave(this.#user);
    await device.saveIdentity(identity);
    keepStorage();
  }
  // Is what they kept the right one? Changes nothing.
  async tryCode(code) { await this.#open(code); }

  // 30 digits that others compare, on the phone or face to face.
  number() { return numberOf(this.#identity.contact); }

  // ---- signing out ----
  // Takes the keys off this device, also before other ones come in, and leaves what the
  // server could lie about, see store.js. Needs no network.
  static async leave(user) {
    const identity = await device.loadIdentity(user);
    if (identity) await device.signOut(user, await Rooms.leaving(user, identity));
  }
  static owners() { return device.identityOwners(); }
  forgetHere() { this.#identity = this.#draft = this.rooms = null; }
}

// Browsers may clear a site's data when the device is full. Asking helps, and promises nothing.
function keepStorage() { globalThis.navigator?.storage?.persist?.().catch(() => { /* the code still opens them */ }); }
