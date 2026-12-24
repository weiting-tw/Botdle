// 效能與大小量測（選用）：node docs/e2e-prototype/bench.mjs
import { Channel, createGrant, createIdentity, fingerprint, grantHash } from './e2e.mjs'

const { identity: alice } = await createIdentity('alice', 'person')
const grantFor = async (n) => {
  const roster = [{ ...alice.pub, manage: true }]
  while (roster.length < n) roster.push({ ...(await createIdentity(crypto.randomUUID(), 'person')).identity.pub, manage: false })
  return (await createGrant(alice, { channel: crypto.randomUUID(), epoch: 1, prev: null, roster })).grant
}
const size = (x) => Buffer.byteLength(JSON.stringify(x))

const grant = await grantFor(17)
const { channel } = JSON.parse(Buffer.from(grant.h, 'base64url'))
const room = new Channel(alice, channel, {
  pins: { alice: await fingerprint(alice.pub) },
  anchor: { epoch: 1, hash: await grantHash(grant) },
})
await room.accept(grant)
console.log(`Node ${process.version}`)
console.log(`17 人的金鑰通知：${size(grant)} 位元組（標頭 ${grant.h.length}，包裹共 ${size(grant.wraps)}）`)

const text = 'x'.repeat(500)
const seal = () => room.seal({ id: crypto.randomUUID(), type: 'message', sent_at: new Date().toISOString() }, { text })
const { envelope } = await seal()
console.log(`500 位元組訊息的信封：${size(envelope)} 位元組（增加 ${size(envelope) - 500}）`)

const rows = []
for (let i = 0; i < 20000; i++) rows.push(await seal())
for (const count of [650, 20000]) {
  for (const [name, batch] of [['逐則', 1], ['每批 100 則同時', 100]]) {
    const times = []
    for (let run = 0; run < 3; run++) {
      const start = performance.now()
      for (let i = 0; i < count; i += batch) await Promise.all(rows.slice(i, Math.min(i + batch, count)).map((r) => room.open(r)))
      times.push(Math.round(performance.now() - start))
    }
    console.log(`驗證並解密 ${count} 則（${name}）：三次 ${times.join(' / ')} ms`)
  }
}
