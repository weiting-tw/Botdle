// 端對端加密可行性原型（瀏覽器與 Node 共用）。不可直接用於正式環境，見 README。
// 與 e2e.py 是同一份協定的兩個實作；改一邊就要改另一邊。
import * as HPKE from 'hpke'

const { subtle } = globalThis.crypto
const suite = new HPKE.CipherSuite(HPKE.KEM_DHKEM_P256_HKDF_SHA256, HPKE.KDF_HKDF_SHA256, HPKE.AEAD_AES_256_GCM)
const ECDH = { name: 'ECDH', namedCurve: 'P-256' }
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' }
const ES256 = { name: 'ECDSA', hash: 'SHA-256' }
const ENC_LEN = 65 // P-256 HPKE 封裝金鑰長度
const WRAP_LEN = ENC_LEN + 32 + 16 // 封裝金鑰 + 32 位元組頻道金鑰 + GCM 標籤

// 每種用途一個標籤，避免某處的簽章或密文被搬到別處使用
export const LABEL = {
  fingerprint: 'botdle-e2e/v1/fingerprint',
  keyId: 'botdle-e2e/v1/key-id',
  grantSig: 'botdle-e2e/v1/grant-sig',
  grantWrap: 'botdle-e2e/v1/grant-wrap',
  historySig: 'botdle-e2e/v1/history-sig',
  historyWrap: 'botdle-e2e/v1/history-wrap',
  messageSig: 'botdle-e2e/v1/message-sig',
  messageAad: 'botdle-e2e/v1/message-aad',
  recovery: 'botdle-e2e/v1/recovery',
  stateSig: 'botdle-e2e/v1/state-sig',
  stateSeal: 'botdle-e2e/v1/state-seal',
}

export class E2EError extends Error {
  constructor(code, options) {
    super(code, options)
    this.code = code
  }
}
const fail = (code, cause) => { throw new E2EError(code, { cause }) }

// ---- 位元組工具 ----

const utf8 = (s) => new TextEncoder().encode(s)
export const random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

export function b64(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

// 只接受唯一的標準寫法，兩種語言的寬鬆解碼規則才不會有差異。有給 length 就連長度一起檢查
export function unb64(text, length) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) fail('malformed')
  const bytes = Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
  if (b64(bytes) !== text) fail('malformed')
  if (length !== undefined && bytes.length !== length) fail('malformed')
  return bytes
}

// 標籤 + 0x00 + 每段前面加 4 位元組長度（big endian）
export function framed(label, ...parts) {
  const chunks = [utf8(label), new Uint8Array(1)]
  for (const p of parts) {
    const len = new Uint8Array(4)
    new DataView(len.buffer).setUint32(0, p.length)
    chunks.push(len, p)
  }
  return concat(...chunks)
}

const sha256 = async (bytes) => new Uint8Array(await subtle.digest('SHA-256', bytes))

async function hkdf(secret, salt, info, length) {
  const key = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8))
}

const aesKey = (raw, usages) => subtle.importKey('raw', raw, 'AES-GCM', false, usages)

async function gcmOpen(key, iv, ct, code, aad = new Uint8Array()) {
  try {
    return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, ct))
  } catch (e) {
    if (e.name !== 'OperationError') throw e
    fail(code, e)
  }
}
const gcmSeal = async (key, iv, pt, aad = new Uint8Array()) =>
  new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, pt))

// ---- 輸入檢查：兩種語言必須對同一份輸入給出同樣的結果 ----

const need = (ok) => { if (!ok) fail('malformed') }
const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x)
const isText = (x) => typeof x === 'string' && !/\p{Surrogate}/u.test(x) // 落單的 surrogate 無法編成 UTF-8
const isCount = (x) => Number.isSafeInteger(x) && x >= 1

// 欄位必須剛好是這些，不多不少
function fields(x, ...names) {
  need(isObject(x) && Object.keys(x).length === names.length && names.every((n) => Object.hasOwn(x, n)))
}

function checkJson(x, depth = 0) {
  need(depth <= 32)
  if (Array.isArray(x)) for (const v of x) checkJson(v, depth + 1)
  else if (isObject(x)) for (const [k, v] of Object.entries(x)) { need(isText(k)); checkJson(v, depth + 1) }
  else need(x === null || typeof x === 'boolean' || Number.isFinite(x) || isText(x))
}

function toJson(x) {
  checkJson(x)
  return utf8(JSON.stringify(x))
}

function parseJson(bytes) {
  let x
  try {
    x = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  } catch (e) { fail('malformed', e) }
  need(isObject(x))
  checkJson(x)
  return x
}

function checkContact(m) {
  need(isObject(m) && isText(m.id) && ['person', 'bot'].includes(m.kind))
  for (const key of [m.enc, m.sig]) need(unb64(key, 65)[0] === 4) // 未壓縮的 P-256 點
}

function checkMember(m) {
  fields(m, 'id', 'kind', 'enc', 'sig', 'manage')
  checkContact(m)
  need(typeof m.manage === 'boolean')
}

// ---- 身分 ----

async function importPublic(raw, algorithm, usages) {
  try {
    return await subtle.importKey('raw', raw, algorithm, true, usages)
  } catch (e) { fail('bad_key', e) }
}

async function importIdentity(pub, pkcs8) {
  return {
    pub,
    enc: {
      privateKey: await subtle.importKey('pkcs8', pkcs8.enc, ECDH, false, ['deriveBits']),
      publicKey: await importPublic(unb64(pub.enc), ECDH, []),
    },
    sig: await subtle.importKey('pkcs8', pkcs8.sig, ECDSA, false, ['sign']),
  }
}

// 私鑰只在這裡可匯出一次（用來做復原備份），之後使用的都是不可匯出的版本。
// 呼叫端做完備份就要丟掉 pkcs8。
export async function createIdentity(id, kind) {
  const enc = await subtle.generateKey(ECDH, true, ['deriveBits'])
  const sig = await subtle.generateKey(ECDSA, true, ['sign', 'verify'])
  const raw = async (k) => new Uint8Array(await subtle.exportKey('raw', k))
  const pub = { id, kind, enc: b64(await raw(enc.publicKey)), sig: b64(await raw(sig.publicKey)) }
  const pkcs8 = {
    enc: new Uint8Array(await subtle.exportKey('pkcs8', enc.privateKey)),
    sig: new Uint8Array(await subtle.exportKey('pkcs8', sig.privateKey)),
  }
  return { identity: await importIdentity(pub, pkcs8), pkcs8 }
}

// 連 id 與 kind 一起算，伺服器才不能把機器人說成人，或把甲的公鑰掛到乙名下
export async function fingerprint(pub) {
  checkContact(pub)
  return b64(await sha256(framed(LABEL.fingerprint, utf8(pub.id), utf8(pub.kind), unb64(pub.enc), unb64(pub.sig))))
}

// expected 必須來自伺服器以外的管道（當面掃碼、電話核對等）
export async function verifyContact(pub, expected) {
  if (await fingerprint(pub) !== expected) fail('fingerprint_mismatch')
}

export const sign = async (identity, label, ...parts) =>
  b64(new Uint8Array(await subtle.sign(ES256, identity.sig, framed(label, ...parts))))

async function verify(publicKey, signature, label, ...parts) {
  if (!await subtle.verify(ES256, publicKey, unb64(signature, 64), framed(label, ...parts))) fail('bad_signature')
}
const sigKey = (entry) => importPublic(unb64(entry.sig), ECDSA, ['verify'])

// ---- 頻道金鑰 ----

const keyId = async (key) => b64(await hkdf(key, new Uint8Array(), framed(LABEL.keyId), 32))

export async function hpkeSeal(enc, info, plaintext) {
  const pk = await importPublic(unb64(enc), ECDH, [])
  const { encapsulatedSecret, ciphertext } = await suite.Seal(pk, plaintext, { info })
  return concat(encapsulatedSecret, ciphertext)
}

async function hpkeOpen(identity, info, raw) {
  try {
    return await suite.Open(identity.enc, raw.subarray(0, ENC_LEN), raw.subarray(ENC_LEN), { info })
  } catch (e) {
    if (![HPKE.OpenError, HPKE.DecapError, HPKE.ValidationError].some((c) => e instanceof c)) throw e
    fail('unwrap_failed', e)
  }
}

const wrapInfo = async (label, headerBytes, id) => framed(label, await sha256(headerBytes), utf8(id))

export const wrapKey = async (label, headerBytes, recipient, key) =>
  b64(await hpkeSeal(recipient.enc, await wrapInfo(label, headerBytes, recipient.id), key))

export const unwrapKey = async (identity, label, headerBytes, wrapped, recipientId = identity.pub.id) =>
  hpkeOpen(identity, await wrapInfo(label, headerBytes, recipientId), unb64(wrapped, WRAP_LEN))

// 這裡不檢查發行者有沒有權限：伺服器與惡意成員本來就能產生任何內容，把關的是收件端的 accept()
export async function createGrant(identity, { channel, epoch, prev, roster }) {
  const key = random(32)
  const header = { v: 1, channel, epoch, prev, key_id: await keyId(key), roster, issuer: identity.pub.id }
  const bytes = toJson(header)
  const wraps = {}
  for (const member of roster) wraps[member.id] = await wrapKey(LABEL.grantWrap, bytes, member, key)
  return { grant: { h: b64(bytes), s: await sign(identity, LABEL.grantSig, bytes), wraps }, key }
}

function parseGrant(grant) {
  fields(grant, 'h', 's', 'wraps')
  unb64(grant.s, 64)
  need(isObject(grant.wraps))
  for (const w of Object.values(grant.wraps)) unb64(w, WRAP_LEN)
  const bytes = unb64(grant.h)
  const header = parseJson(bytes)
  fields(header, 'v', 'channel', 'epoch', 'prev', 'key_id', 'roster', 'issuer')
  const { roster } = header
  need(header.v === 1 && isText(header.channel) && isCount(header.epoch) && isText(header.issuer) && Array.isArray(roster))
  unb64(header.key_id, 32)
  if (header.prev !== null) unb64(header.prev, 32)
  need((header.epoch === 1) === (header.prev === null))
  roster.forEach(checkMember)
  need(new Set(roster.map((m) => m.id)).size === roster.length)
  return { bytes, header }
}

export const grantHash = async (grant) => b64(await sha256(unb64(grant.h)))

const find = (roster, id) => roster.find((m) => m.id === id)
const sameEntry = (a, b) => ['id', 'kind', 'enc', 'sig', 'manage'].every((f) => a[f] === b?.[f])

// 只有名單裡能管理的人可以發通知或交出舊金鑰
function issuerIn(roster, id) {
  const issuer = find(roster, id)
  if (!issuer) fail('issuer_not_in_roster')
  if (issuer.kind !== 'person') fail('bot_cannot_issue')
  if (!issuer.manage) fail('not_allowed')
  return issuer
}

// ---- 訊息 ----

const ROW_FIELDS = ['channel', 'id', 'sender', 'type', 'reply_to', 'mentions']

function checkRowFields(x) {
  need(isObject(x) && ['channel', 'id', 'sender', 'type'].every((f) => isText(x[f])))
  need(Object.hasOwn(x, 'reply_to') && (x.reply_to === null || isText(x.reply_to)))
  need(Array.isArray(x.mentions) && x.mentions.every(isText))
}

function parseEnvelope(envelope) {
  fields(envelope, 'h', 'n', 'ct', 's')
  unb64(envelope.n, 12)
  unb64(envelope.s, 64)
  need(unb64(envelope.ct).length >= 16)
  const bytes = unb64(envelope.h)
  const header = parseJson(bytes)
  fields(header, 'v', 'epoch', 'grant', ...ROW_FIELDS, 'sent_at')
  checkRowFields(header)
  need(header.v === 1 && isCount(header.epoch) && isText(header.sent_at))
  unb64(header.grant, 32)
  return { bytes, header }
}

export async function sealEnvelope(identity, key, header, plaintext) {
  const h = toJson(header)
  const n = random(12)
  const ct = await gcmSeal(key, n, toJson(plaintext), concat(utf8(LABEL.messageAad), new Uint8Array(1), h))
  return { h: b64(h), n: b64(n), ct: b64(ct), s: await sign(identity, LABEL.messageSig, h, n, ct) }
}

export async function decryptEnvelope(key, { h, n, ct }) {
  const aad = concat(utf8(LABEL.messageAad), new Uint8Array(1), unb64(h))
  return parseJson(await gcmOpen(key, unb64(n, 12), unb64(ct), 'decrypt_failed', aad))
}

// 一個人在一個頻道裡已接受的狀態。
// anchor = { epoch, hash }：從伺服器以外的管道取得，指定第一次要接受的是哪一份通知。
// pins = { id: 指紋 }：核對過的成員；每份通知都會比對。
// 發現名單分岔（forked）後就停用，要重新核對並用新的 anchor 建一個新的 Channel。
// 原型只放記憶體；正式版必須把 latest、seen、forked 存下來，重開後才有效。
// 重新核對後建新的 Channel 時，要帶入舊的 seen，否則做過的任務可以被重送。
export class Channel {
  #queue = Promise.resolve()

  constructor(identity, channel, { pins = {}, anchor = null, seen = [] } = {}) {
    Object.assign(this, { me: identity, channel, anchor, pins: new Map(Object.entries(pins)) })
    Object.assign(this, { latest: 0, epochs: new Map(), seen: new Set(seen.map((x) => JSON.stringify(x))), forked: false })
  }

  pin(id, value) { this.pins.set(id, value) }

  // 存成 { id, anchor, pins }，放進個人狀態備份
  snapshot() {
    this.#assertUsable()
    const { hash } = this.epochs.get(this.latest)
    return { id: this.channel, anchor: { epoch: this.latest, hash }, pins: Object.fromEntries(this.pins) }
  }

  #assertUsable() {
    if (this.forked) fail('forked')
    if (!this.latest) fail('unknown_epoch')
  }

  // 改變狀態的動作一次只做一個：中途有 await，同時進行會各自以為自己是下一代
  #serial(action) {
    const result = this.#queue.then(action)
    this.#queue = result.catch(() => {})
    return result
  }

  async #store(bytes, header, wrapped, label) {
    if (wrapped === undefined) fail('no_wrap')
    const raw = await unwrapKey(this.me, label, bytes, wrapped)
    if (await keyId(raw) !== header.key_id) fail('key_id_mismatch')
    const sigKeys = new Map()
    for (const m of header.roster) sigKeys.set(m.id, await sigKey(m))
    return { hash: b64(await sha256(bytes)), header, sigKeys, key: await aesKey(raw, ['encrypt', 'decrypt']) }
  }

  #ownWrap(grant) {
    return Object.hasOwn(grant.wraps, this.me.pub.id) ? grant.wraps[this.me.pub.id] : undefined
  }

  accept(grant) { return this.#serial(() => this.#accept(grant)) }

  async #accept(grant) {
    if (this.forked) fail('forked')
    const { bytes, header } = parseGrant(grant)
    const hash = b64(await sha256(bytes))
    if (header.channel !== this.channel) fail('wrong_channel')
    const current = this.epochs.get(this.latest)
    const known = this.epochs.get(header.epoch)
    let trusted // 發行者的金鑰與權限只從這份名單取
    if (!current) {
      if (!this.anchor) fail('no_anchor')
      if (header.epoch !== this.anchor.epoch || hash !== this.anchor.hash) fail('anchor_mismatch')
      trusted = header.roster
    } else if (known) {
      if (hash === known.hash) fail('rollback')
      trusted = (this.epochs.get(header.epoch - 1) ?? known).header.roster
    } else {
      if (header.epoch < this.latest) fail('rollback')
      if (header.epoch !== this.latest + 1) fail('epoch_gap')
      trusted = current.header.roster
    }
    await verify(await sigKey(issuerIn(trusted, header.issuer)), grant.s, LABEL.grantSig, bytes)
    // 走到這裡表示確實是管理者簽的；與手上的紀錄對不起來就是分岔。外人簽的不會讓頻道停用
    if (known) { this.forked = true; fail('fork') }
    if (current && header.prev !== current.hash) { this.forked = true; fail('prev_mismatch') }
    for (const m of header.roster) if (this.pins.has(m.id)) await verifyContact(m, this.pins.get(m.id))
    if (!find(header.roster, this.me.pub.id)) fail('not_in_roster')
    this.epochs.set(header.epoch, await this.#store(bytes, header, this.#ownWrap(grant), LABEL.grantWrap))
    this.latest = header.epoch
  }

  // 把某一代的金鑰另外交給新成員（預設不給）。recipient 必須與目前名單裡的那一筆完全相同
  async makeHistory(grant, recipient) {
    this.#assertUsable()
    const { roster } = this.epochs.get(this.latest).header
    issuerIn(roster, this.me.pub.id)
    checkMember(recipient)
    if (!sameEntry(recipient, find(roster, recipient.id))) fail('not_in_roster')
    const { bytes, header } = parseGrant(grant)
    const hash = await sha256(bytes)
    if (this.epochs.get(header.epoch)?.hash !== b64(hash)) fail('unknown_epoch')
    const wrapped = this.#ownWrap(grant)
    if (wrapped === undefined) fail('no_wrap')
    const w = await wrapKey(LABEL.historyWrap, bytes, recipient, await unwrapKey(this.me, LABEL.grantWrap, bytes, wrapped))
    return { issuer: this.me.pub.id, w, s: await sign(this.me, LABEL.historySig, hash, utf8(recipient.id), unb64(w)) }
  }

  acceptHistory(grant, blob = null) { return this.#serial(() => this.#acceptHistory(grant, blob)) }

  // 只能從手上最舊的一代往前接一代：舊通知的真偽由下一代標頭裡的 prev 雜湊保證。
  // 不給 blob 時用舊通知裡原本就給自己的那份（例如換新裝置後從最新一代往回讀）
  async #acceptHistory(grant, blob) {
    this.#assertUsable()
    const { bytes, header } = parseGrant(grant)
    if (blob !== null) {
      fields(blob, 'issuer', 'w', 's')
      need(isText(blob.issuer))
      unb64(blob.w, WRAP_LEN)
      unb64(blob.s, 64)
    }
    const hash = await sha256(bytes)
    const oldest = Math.min(...this.epochs.keys())
    // prev 只證明「簽下一代的人指向這一份」。惡意管理者可以指向任何自己做的通知，頻道與代數也要接得上。
    if (header.channel !== this.channel) fail('wrong_channel')
    if (header.epoch !== oldest - 1) fail('epoch_gap')
    if (this.epochs.get(oldest).header.prev !== b64(hash)) fail('prev_mismatch')
    if (blob === null) {
      this.epochs.set(header.epoch, await this.#store(bytes, header, this.#ownWrap(grant), LABEL.grantWrap))
      return
    }
    const current = this.epochs.get(this.latest)
    issuerIn(current.header.roster, blob.issuer)
    await verify(current.sigKeys.get(blob.issuer), blob.s, LABEL.historySig, hash, utf8(this.me.pub.id), unb64(blob.w))
    this.epochs.set(header.epoch, await this.#store(bytes, header, blob.w, LABEL.historyWrap))
  }

  // 回傳要交給伺服器的一列：明文欄位供伺服器路由，envelope 是加密內容
  async seal({ id, type, reply_to = null, mentions = [], sent_at }, plaintext) {
    this.#assertUsable()
    const state = this.epochs.get(this.latest)
    const row = { channel: this.channel, id, sender: this.me.pub.id, type, reply_to, mentions }
    const header = { v: 1, epoch: this.latest, grant: state.hash, ...row, sent_at }
    return { ...row, envelope: await sealEnvelope(this.me, state.key, header, plaintext) }
  }

  // once：機器人處理訊息時用。必須在簽過的 mentions 裡，同一個 id 只會成功一次，分岔後一律不處理
  async open(row, { once = false } = {}) {
    checkRowFields(row)
    const { bytes, header } = parseEnvelope(row.envelope)
    const { n, ct, s } = row.envelope
    const signed = [bytes, unb64(n), unb64(ct)]
    if (once && this.forked) fail('forked')
    if (header.channel !== this.channel) fail('wrong_channel')
    const state = this.epochs.get(header.epoch)
    if (!state) fail('unknown_epoch')
    if (header.grant !== state.hash) {
      // 只有目前成員真的簽過才停用頻道；外人與已移除的人做不到
      const key = this.epochs.get(this.latest).sigKeys.get(header.sender)
      if (key && await subtle.verify(ES256, key, unb64(s), framed(LABEL.messageSig, ...signed))) this.forked = true
      fail('grant_mismatch')
    }
    if (!state.sigKeys.has(header.sender)) fail('sender_not_in_roster')
    await verify(state.sigKeys.get(header.sender), s, LABEL.messageSig, ...signed)
    if (ROW_FIELDS.some((f) => JSON.stringify(header[f]) !== JSON.stringify(row[f]))) fail('row_mismatch')
    const plaintext = await decryptEnvelope(state.key, row.envelope)
    if (once) {
      if (!header.mentions.includes(this.me.pub.id)) fail('not_addressed')
      const handled = JSON.stringify([header.sender, header.id]) // 只看 id 的話，別人可以先用掉同一個 id
      if (this.seen.has(handled)) fail('replay')
      this.seen.add(handled)
    }
    return plaintext
  }
}

// ---- 附件 ----

// blob 給伺服器；meta 放進訊息明文
export async function sealAttachment(bytes, { name, mime }) {
  const key = random(32)
  const nonce = random(12)
  const blob = await gcmSeal(await aesKey(key, ['encrypt']), nonce, bytes)
  return { blob, meta: { key: b64(key), nonce: b64(nonce), name, mime } }
}

export async function openAttachment(blob, meta) {
  fields(meta, 'key', 'nonce', 'name', 'mime')
  need(isText(meta.name) && isText(meta.mime))
  const nonce = unb64(meta.nonce, 12)
  return gcmOpen(await aesKey(unb64(meta.key, 32), ['decrypt']), nonce, blob, 'attachment_failed')
}

// ---- 復原碼 ----

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function encodeCode(bytes) { // 20 位元組剛好是 32 個字，不需補位
  const bits = Array.from(bytes, (b) => b.toString(2).padStart(8, '0')).join('')
  return bits.match(/.{5}/g).map((g) => BASE32[parseInt(g, 2)]).join('').match(/.{4}/g).join('-')
}

function decodeCode(code) {
  const text = code.toUpperCase().replace(/[\s-]/g, '')
  if (!/^[A-Z2-7]{32}$/.test(text)) fail('recovery_failed')
  const bits = Array.from(text, (c) => BASE32.indexOf(c).toString(2).padStart(5, '0')).join('')
  return Uint8Array.from(bits.match(/.{8}/g), (b) => parseInt(b, 2))
}

const recoveryKey = async (secret, salt, id, usages) =>
  aesKey(await hkdf(secret, salt, framed(LABEL.recovery, utf8(id)), 32), usages)

export async function createBackup(pub, pkcs8) {
  const secret = random(20)
  const salt = random(16)
  const n = random(12)
  const body = toJson({ pub, enc: b64(pkcs8.enc), sig: b64(pkcs8.sig) })
  const ct = await gcmSeal(await recoveryKey(secret, salt, pub.id, ['encrypt']), n, body)
  return { code: encodeCode(secret), backup: { v: 1, salt: b64(salt), n: b64(n), ct: b64(ct) } }
}

export async function restoreIdentity(id, code, backup) {
  fields(backup, 'v', 'salt', 'n', 'ct')
  need(backup.v === 1)
  const [salt, n, ct] = [unb64(backup.salt, 16), unb64(backup.n, 12), unb64(backup.ct)]
  const body = await gcmOpen(await recoveryKey(decodeCode(code), salt, id, ['decrypt']), n, ct, 'recovery_failed')
  const { pub, enc, sig } = parseJson(body)
  return importIdentity(pub, { enc: unb64(enc), sig: unb64(sig) })
}

// ---- 個人狀態備份 ----
// 內容用 HPKE 封給自己的公鑰，再用自己的簽章金鑰簽整份密文。
// 伺服器也能封給這把公鑰，所以真偽只看簽章。

const stateInfo = (id) => framed(LABEL.stateSeal, utf8(id))

// channels：各頻道 snapshot() 的陣列；version 每次存檔加一
export async function sealState(identity, { version, channels }) {
  const { id, enc } = identity.pub
  const sealed = await hpkeSeal(enc, stateInfo(id), toJson({ v: 1, user: id, version, channels }))
  return { sealed: b64(sealed), s: await sign(identity, LABEL.stateSig, utf8(id), sealed) }
}

// knownVersion：這台裝置看過的最新版本；全新裝置沒有這個資訊，無法發現伺服器給了舊的一份
export async function openState(identity, blob, knownVersion = 0) {
  fields(blob, 'sealed', 's')
  const { id, sig } = identity.pub
  const sealed = unb64(blob.sealed)
  await verify(await sigKey({ sig }), blob.s, LABEL.stateSig, utf8(id), sealed)
  const state = parseJson(await hpkeOpen(identity, stateInfo(id), sealed))
  fields(state, 'v', 'user', 'version', 'channels')
  need(state.v === 1 && state.user === id && isCount(state.version) && Array.isArray(state.channels))
  for (const c of state.channels) {
    fields(c, 'id', 'anchor', 'pins')
    fields(c.anchor, 'epoch', 'hash')
    need(isText(c.id) && isCount(c.anchor.epoch) && isObject(c.pins))
    for (const hash of [c.anchor.hash, ...Object.values(c.pins)]) unb64(hash, 32)
  }
  if (state.version < knownVersion) fail('rollback')
  return state
}
