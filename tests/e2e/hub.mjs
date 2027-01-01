// The connector's API (supabase/functions/api/index.ts, as it is) on a scratch database, without
// the rest of Supabase: each SQL function it calls goes through psql. For connector.py.
//
//     PSQL="psql <a scratch database>" node --experimental-transform-types tests/e2e/hub.mjs
//
// Prints its address. No Storage and no sign-in, so nothing with files or for people.
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { registerHooks } from 'node:module'

const [psql, ...where] = (process.env.PSQL ?? 'psql postgresql://postgres:postgres@127.0.0.1:54322/postgres').split(' ')
const quote = (v) => v === null ? 'null' : `'${(typeof v === 'object' ? JSON.stringify(v) : String(v)).replaceAll("'", "''")}'`
// PostgREST knows the types; here a list of numbers can only be an array of them.
const arg = (v) => Array.isArray(v) && v.length && v.every(Number.isInteger) ? `'{${v}}'` : quote(v)

// The headers of the request, which SQL reads as PostgREST gives them: lower case, in request.headers.
const run = (role, fn, args, headers) => new Promise((done) => {
  const call = `select to_jsonb(public.${fn}(${Object.entries(args).map(([k, v]) => `${k} => ${arg(v)}`)}))`
  const p = execFile(psql, [...where, '-qtAX', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose'], { maxBuffer: 1 << 26 }, (e, out, err) => {
    const [, code, message] = /ERROR:\s+(\w{5}): (.*)/.exec(err) ?? []
    done(e ? { data: null, error: { code, message: message ?? err } } : { data: JSON.parse(out), error: null })
  })
  p.stdin.end(`set request.headers = ${quote(headers)}; set role ${role}; ${call};`)
})
// Like the call of supabase-js: it is sent when it is awaited, and takes headers until then.
globalThis.rpc = (role) => (fn, args, headers = {}) => ({
  setHeader(name, value) { headers = { ...headers, [name.toLowerCase()]: value }; return this },
  then(done, failed) { return run(role, fn, args, headers).then(done, failed) },
})

const client = `export const createClient = () => ({ rpc: rpc('service_role'), storage: { from: () => ({}) }, auth: {} })`
const signer = 'export class AwsV4Signer {}'      // of _shared/files.ts, for files only
registerHooks({
  resolve: (name, context, next) => name.startsWith('npm:')
    ? { url: `data:text/javascript,${encodeURIComponent(name.startsWith('npm:@supabase/supabase-js') ? client : signer)}`, shortCircuit: true }
    : next(name, context),
})
const env = { SUPABASE_URL: 'http://hub.invalid', SUPABASE_SERVICE_ROLE_KEY: 'x', SUPABASE_ANON_KEY: 'public' }
let api
globalThis.Deno = { env: { get: (k) => env[k] }, serve: (f) => { api = f } }
await import('../../supabase/functions/api/index.ts')

async function answer(req) {
  if (new URL(req.url).pathname !== '/rest/v1/rpc/connector_sync') return api(req)
  const { data, error } = await rpc('anon')('connector_sync', await req.json(), Object.fromEntries(req.headers))
  return error ? Response.json(error, { status: /^PT\d/.test(error.code) ? +error.code.slice(2) : 400 }) : Response.json(data)
}
const server = createServer(async (q, s) => {
  const parts = []
  for await (const x of q) parts.push(x)
  const r = await answer(new Request(`http://${q.headers.host}${q.url}`, {
    method: q.method, headers: q.headers, body: q.method === 'GET' ? undefined : Buffer.concat(parts) }))
  s.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()))
}).listen(0, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}`))
