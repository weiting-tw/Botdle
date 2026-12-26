// The commands a test can give one person or bot, shared by worker.mjs (Node) and browser.mjs (real browsers).
// Same names and arguments as worker.py.
import * as HPKE from '../../web/vendor/hpke-1.1.10/index.js'
import * as e2e from '../../web/e2e/e2e.js'

const hex = (s) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16))
const bytesOf = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
const toHex = (bytes) => Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, '0')).join('')

// Where an error was made. The names differ between browsers.
const PLACE = ['stack', 'line', 'column', 'sourceURL', 'fileName', 'lineNumber', 'columnNumber']

/** Everything a program that records errors can find in one, also in the errors it came from. `trace` is where it was made. */
export function carried(error, path = '', found = { trace: '' }) {
  for (const name of new Set(['name', 'message', 'stack', ...Object.getOwnPropertyNames(error)])) {
    const value = error[name]
    if (PLACE.includes(name)) found.trace += `${value}\n`
    else if (value !== null && typeof value === 'object') carried(value, `${path}${name}.`, found)
    else if (value !== undefined) found[path + name] = String(value)
  }
  return found
}

/** What a passkey gave, as prf.js hands it on: only 32 bytes become a key. The rest goes in as it is, to be refused. */
async function prfKey(text) {
  const bytes = typeof text === 'string' ? bytesOf(text) : text
  return bytes?.length === 32 ? crypto.subtle.importKey('raw', bytes, 'HKDF', false, ['deriveBits']) : bytes
}

export function createOps(identity = null) {
  let me = identity
  let channel = null
  const info = () => ({
    latest: channel.latest, oldest: channel.oldest ?? null, forked: channel.forked, fork: channel.fork, removed: channel.removed,
    seen: channel.seen, roster: channel.latest ? channel.roster : null,
    hash: channel.latest ? channel.hash(channel.latest) : null,
  })
  // JSON has no words for these, so a test sends their names.
  const number = (x) => ({ NaN, Infinity, '-Infinity': -Infinity })[x] ?? x
  const options = ({ now, human_only }) => ({ ...(now != null && { now: number(now) }), ...(human_only != null && { humanOnly: human_only }) })
  const plain = ({ header, content, senderKind, stale, verified }) =>
    ({ header, content, sender_kind: senderKind, stale, verified })

  const ops = {
    reset() { me = channel = null },
    async init(who) {
      const made = await e2e.createIdentity(who)
      me = made.identity
      return { contact: me.contact, secret: made.secret }
    },
    async import_identity({ secret, ...who }) {
      me = await e2e.importIdentity(who, secret)
      return me.contact
    },
    private_extractable: () => me.encPrivate.extractable || me.sigPrivate.extractable,
    use_clone() { me = structuredClone(me) },
    contact: () => me.contact,
    my_ref: () => me.ref ?? e2e.refOf(me.contact),
    ref_of: ({ contact }) => e2e.refOf(contact),
    create_backup: ({ id, secret }) => e2e.createBackup(id, secret),
    async restore({ id, code, backup }) {
      const made = await e2e.restoreBackup(id, code, backup)
      me = made.identity
      return { contact: me.contact, secret: made.secret }
    },
    create_passkey_backup: async ({ id, passkey, prf, secret }) => e2e.createPasskeyBackup(id, passkey, await prfKey(prf), secret),
    async restore_passkey({ id, passkey, prf, backup }) {
      const made = await e2e.restorePasskeyBackup(id, passkey, await prfKey(prf), backup)
      me = made.identity
      return { contact: me.contact, secret: made.secret }
    },
    fingerprint: ({ contact }) => e2e.fingerprint(contact),
    safety_number: ({ fp }) => e2e.safetyNumber(fp),
    verify_contact: ({ contact, fp }) => e2e.verifyContact(contact, fp),
    seal_state: ({ state }) => e2e.sealState(me, state),
    open_state: ({ blob, known_version = 0 }) => e2e.openState(me, blob, number(known_version)),
    encode_code: ({ data }) => e2e.encodeChannelCode(data),
    decode_code: ({ text }) => e2e.decodeChannelCode(text),
    for_member: ({ upload, ref }) => e2e.forMember(upload, ref),
    async create({ channel: id, roster, pins }) {
      channel = await e2e.Channel.create(me, { channel: id, roster, pins })
      return channel.pending
    },
    async join({ code, pins, seen, at_least }) {
      channel = await e2e.Channel.join(me, { code, pins, ...(seen && { seen }), ...(at_least != null && { atLeast: number(at_least) }) })
    },
    pending: () => channel.pending,
    prepare: ({ roster }) => channel.prepareGrant(roster),
    accept: async ({ delivery }) => { await channel.accept(delivery) },
    make_history: ({ epoch, to }) => channel.makeHistory(epoch, to),
    accept_history: async ({ delivery, history = null }) => { await channel.acceptHistory(delivery, history) },
    drop_pending: async () => { await channel.dropPending() },
    code: () => channel.code(),
    restart_code: () => channel.restartCode(),
    info,
    hash: ({ epoch }) => channel.hash(epoch),
    pin: ({ ref, fp }) => { channel.pin(ref, fp) },
    seal: ({ fields, content }) => channel.seal(fields, content),
    open: async ({ row, envelope }) => plain(await channel.open(row, envelope)),
    handle: async ({ row, envelope, ...rest }) => plain(await channel.handle(row, envelope, options(rest))),
    save: () => channel.save(),
    async load({ saved }) { channel = await e2e.Channel.load(me, saved) },
    // Starts every call before waiting for any of them.
    async together({ calls }) {
      const results = await Promise.allSettled(calls.map(async ([op, args]) => ops[op](args)))
      return results.map((r) => (r.status === 'fulfilled' ? 'ok' : r.reason?.code ?? String(r.reason)))
    },
    // Holds `first` where it uses a crypto function (`at`) and starts `second` meanwhile, which gets time to finish.
    // Then lets `first` go on. Gives both answers, and which of them came first. Python has a lock instead.
    async meanwhile({ first, at, second }) {
      const { subtle } = globalThis.crypto
      const original = subtle[at]
      const order = []
      let reached, release
      const waiting = new Promise((done) => { reached = done })
      const gate = new Promise((done) => { release = done })
      const start = async (name, [op, args]) => {
        const answer = await ops[op](args)
        order.push(name)
        return answer ?? null
      }
      subtle[at] = async (...a) => { reached(); await gate; return original.apply(subtle, a) }
      const one = start('first', first)
      await waiting
      delete subtle[at]
      const two = start('second', second)
      await Promise.race([two, new Promise((done) => setTimeout(done, 200))])
      release()
      return { answers: await Promise.all([one, two]), order }
    },
    async hpke_vector(v) {
      const aead = { 1: HPKE.AEAD_AES_128_GCM, 2: HPKE.AEAD_AES_256_GCM }[v.aead_id]
      const suite = new HPKE.CipherSuite(HPKE.KEM_DHKEM_P256_HKDF_SHA256, HPKE.KDF_HKDF_SHA256, aead)
      const pair = {
        privateKey: await suite.DeserializePrivateKey(hex(v.skRm)),
        publicKey: await suite.DeserializePublicKey(hex(v.pkRm)),
      }
      return toHex(await suite.Open(pair, hex(v.enc), hex(v.ct), { info: hex(v.info), aad: hex(v.aad) }))
    },
  }

  /** Runs one command; a refusal becomes {error: code}, anything else that is thrown is a crash. */
  return async function run(op, args = {}) {
    try {
      return { ok: (await ops[op](args)) ?? null }
    } catch (e) {
      return e instanceof e2e.E2EError
        ? { error: e.code, carries: carried(e) }
        : { crash: `${op}: ${e?.name}: ${e?.message}\n${e?.stack}` }
    }
  }
}
