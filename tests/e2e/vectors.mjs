// Runs vectors.json in this JavaScript engine. browser.mjs uses it, so that every browser has to give the same answers.
import { createOps } from './ops.mjs'

const same = (a, b) => {
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b
  const [x, y] = [Object.keys(a), Object.keys(b)]
  return Array.isArray(a) === Array.isArray(b) && x.length === y.length && x.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
}

const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')

// Test keys are not in the file: the scalar is SHA-256 of a labelled text.
async function secretOf(name, contact) {
  const half = async (use) => ({
    d: b64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`botdle-e2e test only/${name}/${use}`)))),
    pub: contact[use],
  })
  return { enc: await half('enc'), sig: await half('sig') }
}

export async function runVectors(file, official) {
  const fill = (x) => {
    if (x === null || typeof x !== 'object') return x
    if (Array.isArray(x)) return x.map(fill)
    if (Object.keys(x).length === 1 && '$' in x) return fill(file.shared[x.$])
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, fill(v)]))
  }
  const wrong = []
  let steps = 0
  for (const { name, steps: list } of file.cases) {
    const run = createOps()
    for (const [i, step] of list.entries()) {
      const args = fill(step.args ?? {})
      if (step.person) {
        const { id, kind, device, ...keys } = file.known.people[step.person].contact
        Object.assign(args, { id, kind, device, secret: await secretOf(step.person, keys) })
      }
      if (step.keys) { // the keys of a person, with another public half
        const { person, ...changed } = step.keys
        args.secret = await secretOf(person, { ...file.known.people[person].contact, ...changed })
      }
      const got = await run(step.op, args)
      const bare = Object.entries(got.carries ?? {}).every(([k, v]) => k === 'trace' || v === got.error || v === 'E2EError')
      const fine = 'error' in step ? got.error === step.error && bare : 'ok' in got && (!('ok' in step) || same(got.ok, step.ok))
      if (!fine) wrong.push(`${name}, step ${i} ${step.name ?? step.op}: ${got.error ?? got.crash ?? 'another answer'}`)
      steps++
    }
  }
  for (const { pt, ...vector } of official) {
    if ((await createOps()('hpke_vector', vector)).ok !== pt) wrong.push(`RFC 9180, AEAD ${vector.aead_id}`)
    steps++
  }
  return { steps, wrong }
}
