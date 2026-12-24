// 測試用：一個程序代表一個人。每行一個 JSON 指令，回一行 JSON。機密只走管線，不寫檔也不印出。
import { createInterface } from 'node:readline'
import * as HPKE from 'hpke'
import * as e2e from './e2e.mjs'

let me, pkcs8, channel
const secrets = [] // 給「伺服器資料不含機密」測試比對用

const ops = {
  async init({ id, kind }) {
    ({ identity: me, pkcs8 } = await e2e.createIdentity(id, kind))
    secrets.push(e2e.b64(pkcs8.enc), e2e.b64(pkcs8.sig))
    return me.pub
  },
  private_extractable: () => me.enc.privateKey.extractable || me.sig.extractable,
  secrets: () => secrets,
  fingerprint: ({ pub }) => e2e.fingerprint(pub),
  verify_contact: ({ pub, expected }) => e2e.verifyContact(pub, expected),
  join({ channel: id, pins, anchor, seen }) { channel = new e2e.Channel(me, id, { pins, anchor, seen }) },
  seen: () => [...channel.seen].map((x) => JSON.parse(x)),
  pin: ({ id, value }) => channel.pin(id, value),
  async create_grant(args) {
    const { grant, key } = await e2e.createGrant(me, args)
    secrets.push(e2e.b64(key))
    return grant
  },
  accept: ({ grant }) => channel.accept(grant),
  async accept_concurrently({ grants }) {
    const results = await Promise.allSettled(grants.map((g) => channel.accept(g)))
    return results.map((r) => (r.status === 'fulfilled' ? 'ok' : r.reason.code ?? String(r.reason)))
  },
  latest: () => ({ epoch: channel.latest, hash: channel.epochs.get(channel.latest).hash }),
  make_history: ({ grant, recipient }) => channel.makeHistory(grant, recipient),
  accept_history: ({ grant, blob }) => channel.acceptHistory(grant, blob),
  seal: ({ fields, plaintext }) => channel.seal(fields, plaintext),
  open: ({ row, once }) => channel.open(row, { once }),
  snapshot: () => channel.snapshot(),
  seal_state: (state) => e2e.sealState(me, state),
  open_state: ({ blob, known_version }) => e2e.openState(me, blob, known_version),
  // 以下是攻擊者會做的事
  async forge_state({ victim, version }) {
    const [id, body] = [victim.id, JSON.stringify({ v: 1, user: victim.id, version, channels: [] })].map((x) => new TextEncoder().encode(x))
    const sealed = await e2e.hpkeSeal(victim.enc, e2e.framed(e2e.LABEL.stateSeal, id), body)
    return { sealed: e2e.b64(sealed), s: await e2e.sign(me, e2e.LABEL.stateSig, id, sealed) }
  },
  forge: ({ header, plaintext }) => e2e.sealEnvelope(me, channel.epochs.get(header.epoch).key, header, plaintext),
  async resign({ h, n, ct }) {
    return { h, n, ct, s: await e2e.sign(me, e2e.LABEL.messageSig, ...[h, n, ct].map((x) => e2e.unb64(x))) }
  },
  random_wrap: ({ h, recipient }) => e2e.wrapKey(e2e.LABEL.grantWrap, e2e.unb64(h), recipient, e2e.random(32)),
  async try_unwrap({ grant, recipient_id }) {
    await e2e.unwrapKey(me, e2e.LABEL.grantWrap, e2e.unb64(grant.h), grant.wraps[recipient_id], recipient_id)
  },
  try_epoch_key: ({ epoch, envelope }) => e2e.decryptEnvelope(channel.epochs.get(epoch).key, envelope),
  // 附件、復原碼、官方測試向量
  async seal_attachment({ data, name, mime }) {
    const { blob, meta } = await e2e.sealAttachment(e2e.unb64(data), { name, mime })
    return { blob: e2e.b64(blob), meta }
  },
  open_attachment: async ({ blob, meta }) => e2e.b64(await e2e.openAttachment(e2e.unb64(blob), meta)),
  backup: () => e2e.createBackup(me.pub, pkcs8),
  async restore({ id, code, backup }) {
    me = await e2e.restoreIdentity(id, code, backup)
    return me.pub
  },
  async vector(v) {
    const hex = (s) => new Uint8Array(Buffer.from(s, 'hex'))
    const aead = { 1: HPKE.AEAD_AES_128_GCM, 2: HPKE.AEAD_AES_256_GCM }[v.aead_id]
    const suite = new HPKE.CipherSuite(HPKE.KEM_DHKEM_P256_HKDF_SHA256, HPKE.KDF_HKDF_SHA256, aead)
    const pair = {
      privateKey: await suite.DeserializePrivateKey(hex(v.skRm)),
      publicKey: await suite.DeserializePublicKey(hex(v.pkRm)),
    }
    return Buffer.from(await suite.Open(pair, hex(v.enc), hex(v.ct), { info: hex(v.info), aad: hex(v.aad) })).toString('hex')
  },
}

for await (const line of createInterface({ input: process.stdin })) {
  const { op, args } = JSON.parse(line)
  let reply
  try {
    reply = { ok: (await ops[op](args)) ?? null }
  } catch (e) {
    reply = e instanceof e2e.E2EError ? { error: e.code } : { crash: `${op}: ${e?.stack ?? e}` }
  }
  process.stdout.write(JSON.stringify(reply) + '\n')
}
