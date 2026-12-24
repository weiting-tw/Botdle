// 瀏覽器實測頁，由 browser_proof.py 開啟。
// create：產生身分、存進 IndexedDB、重新載入 → reload：讀回確認 →（瀏覽器整個關掉再開）→ use：讀回並收發訊息
import { Channel, createIdentity } from './e2e.mjs'

const wait = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

async function openDb() {
  const request = indexedDB.open('e2e-prototype', 1)
  request.onupgradeneeded = () => request.result.createObjectStore('identity')
  return wait(request)
}

async function save(identity) {
  const db = await openDb()
  const tx = db.transaction('identity', 'readwrite')
  tx.objectStore('identity').put(identity, 'me')
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve
    tx.onabort = () => reject(tx.error)
  })
  db.close()
}

async function load() {
  const db = await openDb()
  const identity = await wait(db.transaction('identity').objectStore('identity').get('me'))
  db.close()
  if (!identity) throw new Error('IndexedDB 裡沒有身分')
  for (const key of [identity.enc.privateKey, identity.sig]) {
    if (!(key instanceof CryptoKey) || key.extractable) throw new Error('私鑰不是不可匯出的 CryptoKey')
    const exported = await crypto.subtle.exportKey('pkcs8', key).then(() => true, () => false)
    if (exported) throw new Error('私鑰竟然可以匯出')
  }
  return identity
}

const post = (step, body) => fetch(`/${step}`, { method: 'POST', body: JSON.stringify(body) })

const steps = {
  async create() {
    const { identity } = await createIdentity('web', 'person') // 先做完加密運算，才開 IndexedDB 交易
    await save(identity)
    location.replace('/?step=reload')
  },
  async reload() {
    await post('reload', { pub: (await load()).pub })
  },
  async use() {
    const identity = await load()
    const { channel, pins, anchor, grant, row } = await (await fetch('/inbox')).json()
    const room = new Channel(identity, channel, { pins, anchor })
    await room.accept(grant)
    const { text } = await room.open(row)
    const fields = { id: 'reply', type: 'message', reply_to: row.id, sent_at: new Date().toISOString() }
    await post('use', { pub: identity.pub, row: await room.seal(fields, { text: `收到：${text}` }), agent: navigator.userAgent })
  },
}

try {
  await steps[new URLSearchParams(location.search).get('step')]()
} catch (e) {
  await post('error', { error: `${e?.name}: ${e?.message}\n${e?.stack}` })
}
