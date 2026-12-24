// The page that browser_proof.py opens. Between the steps the whole browser is closed and started again.
import * as store from '../../web/e2e/store.js'
import {
  Channel, E2EError, createBackup, createIdentity, decodeChannelCode, encodeChannelCode, fingerprint, openState, restoreBackup, sealState,
} from '../../web/e2e/e2e.js'
import { runVectors } from './vectors.mjs'

const get = async (path) => (await fetch(path)).json()
const post = (step, body) => fetch(`/${step}`, { method: 'POST', body: JSON.stringify(body) })
const check = (ok, what) => { if (!ok) throw new Error(what) }

async function refused(promise) {
  try {
    await promise
  } catch (e) {
    if (e instanceof E2EError) return e.code
    throw e
  }
  return 'accepted'
}

/** True when the store refuses because somebody else has changed a channel. */
async function late(change) {
  try {
    await change()
  } catch (e) {
    if (e instanceof store.StaleError) return true
    throw e
  }
  return false
}

const stale = (...args) => late(() => store.saveChannel(...args))

async function load(id) {
  const identity = await store.loadIdentity(id)
  check(identity, 'no identity in IndexedDB')
  for (const key of [identity.encPrivate, identity.sigPrivate]) {
    check(key instanceof CryptoKey && !key.extractable, 'the private key is not a non-extractable CryptoKey')
    for (const format of ['pkcs8', 'jwk']) {
      check(!await crypto.subtle.exportKey(format, key).then(() => true, () => false), 'the private key can be exported')
    }
  }
  return identity
}

async function keysAreGone(id) {
  check(await store.loadIdentity(id) === null && (await store.loadChannels(id)).size === 0, 'keys or channels are still there')
}

async function othersAreThere(id, channelId) {
  const theirs = await Channel.load(await load(id), (await store.loadChannels(id)).get(channelId).saved)
  check(theirs.latest === 0 && !theirs.forked, 'another person lost their channel')
}

const reply = (channel, text, extra) => channel.seal({ type: 'text', ...extra }, { text })

/** Opens a second page of this browser. Gives a function that tells it what to do and waits for the answer. */
async function openTab(url) {
  const frame = document.body.appendChild(document.createElement('iframe'))
  const answer = () => new Promise((done) => {
    window.addEventListener('message', ({ data }) => done(data), { once: true })
  })
  const ready = answer()
  frame.src = url
  check(await ready === 'ready', 'the other tab did not start')
  return (what) => {
    const got = answer()
    frame.contentWindow.postMessage(what, location.origin)
    return got
  }
}

const steps = {
  // The second page, with modules and a database connection of its own.
  async othertab({ me, channel: id }) {
    let { revision, saved } = (await store.loadChannels(me)).get(id)
    window.addEventListener('message', async ({ data }) => {
      try {
        if (data !== 'save') ({ revision, saved } = (await store.loadChannels(me)).get(id))
        revision = await store.saveChannel(me, id, saved, revision)
        parent.postMessage('saved', location.origin)
      } catch (e) {
        parent.postMessage(e?.name, location.origin)
      }
    })
    parent.postMessage('ready', location.origin)
  },
  async create({ me, other }) {
    for (const id of [me, other]) {
      const { identity, secret } = await createIdentity({ id, kind: 'person', device: null })
      await store.saveIdentity(identity)
      if (id === me) await post('backup', await createBackup(id, secret))
    }
    check(await store.loadIdentity(crypto.randomUUID()) === null, 'an identity for somebody unknown')
    location.replace('/?step=reload')
  },
  async reload({ me, other }) {
    await post('reload', { me: (await load(me)).contact, other: (await load(other)).contact })
  },
  // After a restart: read what Python wrote, answer, act once, and save.
  async use({ me, other, channel: id, code, pins, grant, message }) {
    const channel = await Channel.join(await load(me), { code, pins })
    await channel.accept(grant)
    const { content } = await channel.open(message.row, message.envelope)
    check(await stale(me, id, channel.save(), crypto.randomUUID()), 'a save on top of one that does not exist')
    const revision = await store.saveChannel(me, id, channel.save(), null)
    check(await store.isCurrent(me, id, revision) && !await store.isCurrent(me, id, null)
      && !await store.isCurrent(me, crypto.randomUUID(), undefined), 'isCurrent() is wrong after the first save')
    check(await stale(crypto.randomUUID(), id, channel.save(), null), 'saved for somebody without an identity here')
    const theirs = await Channel.join(await load(other), { code, pins })
    await store.saveChannel(other, id, theirs.save(), null)
    await post('use', { envelope: await reply(channel, `got: ${content.text}`, { reply_to: message.row.id }), agent: navigator.userAgent })
  },
  // After another restart: the channel state is there, and the next epoch follows it. Then this person signs out.
  async again({ me, other, third, pins, channel: id, grant, message, next }) {
    const saved = await store.loadChannels(me)
    check(saved.size === 1 && saved.has(id), 'the saved channel is not there')
    const first = saved.get(id).revision
    check(await store.isCurrent(me, id, first), 'the revision was not kept')
    const channel = await Channel.load(await load(me), saved.get(id).saved)
    check(channel.latest === 1, 'the epoch was forgotten')
    check(await refused(channel.accept(grant)) === 'rollback', 'the old grant was new again')
    await channel.accept(next)
    check((await channel.open(message.row, message.envelope)).stale, 'an old message has to be marked as late')
    // Another tab has the same channel open, and does not know of the new epoch yet.
    const tab = await openTab('/?step=othertab')
    const mine = await store.saveChannel(me, id, channel.save(), first)
    check(!await store.isCurrent(me, id, first) && await store.isCurrent(me, id, mine), 'a tab that is behind could still send')
    check(await tab('save') === 'StaleError', 'the other tab could save its old channel over the new one')
    const kept = (await store.loadChannels(me)).get(id)
    check(kept.revision === mine && (await Channel.load(await load(me), kept.saved)).latest === 2, 'the second save is lost')
    check(await tab('load again and save') === 'saved', 'the other tab could not save after loading again')
    check(await stale(me, id, channel.save(), mine), 'this tab did not see the save of the other')
    // Both at the same moment: only one of them.
    const theirs = (await store.loadChannels(me)).get(id).revision
    const race = await Promise.all([1, 2, 3].map(() => stale(me, id, channel.save(), theirs)))
    check(race.filter((lost) => !lost).length === 1, 'several saves on top of the same revision')
    const envelope = await reply(channel, 'after the restart')
    check(await store.loadRemembered(me) === null, 'something is remembered before signing out')
    const state = await sealState(await load(me), { version: 1, pins, channels: [await decodeChannelCode(await channel.code())] })
    await store.saveIdentity((await createIdentity({ id: third, kind: 'person' })).identity)
    await store.signOut(third, { channels: [], state: null })
    // A tab that is behind, or doesn't know of every channel, would leave an old record.
    const newest = (await store.loadChannels(me)).get(id).revision
    for (const channels of [[], [{ channel: id, revision: mine, stopped: false }], [{ channel: other, revision: newest, stopped: false }],
      [{ channel: id, revision: newest, stopped: false }, { channel: other, revision: null, stopped: false }]]) {
      check(await late(() => store.signOut(me, { channels, state })), 'signed out with an old record')
    }
    check(await store.loadIdentity(me) !== null && await store.loadRemembered(me) === null, 'a refused signOut() did something')
    await store.signOut(me, { channels: [{ channel: id, revision: newest, stopped: false, extra: channel.save() }], state })
    await store.signOut(me, { channels: [], state: null }) // once more: the record from before stays
    await keysAreGone(me)
    // What was still open must not bring the channel back.
    check(await tab('save') === 'StaleError', 'the other tab saved after signing out')
    for (const revision of [null, first, mine, newest]) check(await stale(me, id, channel.save(), revision), 'saved after signing out')
    await keysAreGone(me)
    await othersAreThere(other, id)
    await post('again', { envelope, old: [first, mine, newest] })
  },
  // Signed out and restarted. The record that stayed protects against an old roster once the keys are restored.
  async signin({ me, other, third, channel: id, grant, next, message, code, backup, old }) {
    await keysAreGone(me)
    await othersAreThere(other, id)
    const kept = await store.loadRemembered(me)
    check(JSON.stringify(Object.keys(kept).sort()) === '["channels","state"]', 'something else is remembered')
    check(JSON.stringify(kept.channels) === JSON.stringify([{ channel: id, stopped: false }]), 'the remembered channels are wrong')
    const { identity, secret } = await restoreBackup(me, code, backup)
    const state = await openState(identity, kept.state)
    check(state.channels.length === 1 && state.channels[0].epoch === 2, 'the kept state has another epoch')
    const channel = await Channel.join(identity, { code: await encodeChannelCode(state.channels[0]), pins: state.pins })
    check(await refused(channel.accept(grant)) === 'anchor_mismatch', 'the server could go back to an old roster')
    await channel.accept(next)
    await channel.acceptHistory(grant)
    check((await channel.open(message.row, message.envelope)).stale, 'an old message has to be marked as late')
    const envelope = await reply(channel, 'signed in again')
    // Signing out again before the channel is back here must not lose what is remembered of it.
    await store.saveIdentity(identity)
    await store.signOut(me, { channels: [], state: kept.state })
    check(JSON.stringify(await store.loadRemembered(me)) === JSON.stringify(kept), 'a channel that was not joined again is forgotten')
    await store.saveIdentity(identity)
    const again = await store.saveChannel(me, id, channel.save(), null)
    for (const revision of old) check(revision !== again && await stale(me, id, channel.save(), revision), 'a tab from before signing out could save')
    await load(me)
    await store.signOut(me, { channels: [{ channel: id, revision: again, stopped: true }], state: kept.state })
    check(JSON.stringify((await store.loadRemembered(me)).channels) === JSON.stringify([{ channel: id, stopped: true }]), 'the record is not the newest')
    await store.forget(me)
    await keysAreGone(me)
    check(await store.loadRemembered(me) === null, 'forget() left the record')
    check(await store.loadRemembered(third) !== null, 'forget() took the record of another person')
    await othersAreThere(other, id)
    await post('signin', { envelope, contact: identity.contact, fingerprint: await fingerprint(identity.contact), kept, secret })
  },
  async gone({ me, other, third, channel: id }) {
    await keysAreGone(me)
    check(await store.loadRemembered(me) === null, 'the record came back after a restart')
    check(await store.loadRemembered(third) !== null, 'the record of another person is lost')
    await othersAreThere(other, id)
    await post('gone', {})
  },
  async vectors() {
    await post('vectors', await runVectors(await get('/tests/e2e/vectors.json'), await get('/tests/e2e/rfc9180-vectors.json')))
  },
}

function evalIsBlocked() {
  try {
    return !new Function('return true')()
  } catch {
    return true
  }
}

try {
  check(evalIsBlocked(), 'the page runs without the CSP of index.html')
  await steps[new URLSearchParams(location.search).get('step')](await get('/inbox'))
} catch (e) {
  await post('error', { error: `${e?.name}: ${e?.message}\n${e?.stack}` })
}
