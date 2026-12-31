// Files in Cloudflare R2, encrypted by Botdle, for the api and mcp functions (docs/files-r2.md).
//
// These secrets of the functions say where R2 is:
//   R2_ENDPOINT            https://<account id>.r2.cloudflarestorage.com
//   R2_BUCKET              one private bucket
//   R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY   Object Read & Write, for that bucket only
//
// Whether new files go there is said in the database: from private.file_key_use() on, every
// new file is encrypted (seal.ts) and put in R2, and when the key or a setting is missing it
// is refused, never stored in plain. Without a key in use nothing here does anything.
//
// R2 has only ciphertext, and the keys are in Supabase Vault, so files come and go through
// the hub: links are https://<hub>/functions/v1/api/files/<bucket>/<path>?e=<end>&s=<signature>.
// Whoever makes one has checked that the person or bot may read the file, as before.
//
//   R2_DIRECT              "on": the web page gets files from R2 itself and decrypts them (web/files.js)
//
// Then a link with &direct answers with where the ciphertext is and the key of that one file. It is
// the same permission: whoever has the link gets the file from it either way, and what it gives ends
// when the link does. Everyone else goes on getting files through here.
import { AwsV4Signer } from "npm:aws4fetch@1.0.20";
import { fromHex, HEAD, keyFor, open, type Part, seal, stored } from "./seal.ts";

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<any>;
type Slot = { path: string; mime: string; size: number };
// What the database says about one file: its name in R2, and its workspace's key.
export type Sealed = { object: string; key: string; mime: string; size: number };

const TIMEOUT = 60000;

// Read at each request, so a changed secret counts at once. Null: not all are there.
function settings() {
  const [endpoint, bucket, id, secret] = ["R2_ENDPOINT", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"].map((n) => Deno.env.get(n)?.trim());
  return endpoint && bucket && id && secret ? { root: `${endpoint.replace(/\/+$/, "")}/${bucket}`, id, secret } : null;
}
export const ready = () => settings() !== null;
export const direct = () => ready() && Deno.env.get("R2_DIRECT")?.trim() === "on";
export class NoFiles extends Error {}

async function r2(method: string, object: string, headers: Record<string, string> = {}, body?: Uint8Array): Promise<Response> {
  const s = settings();
  if (!s) throw new NoFiles("files_off: the R2 settings are missing");
  const signed = await new AwsV4Signer({
    method, url: `${s.root}/${object}`, headers, accessKeyId: s.id, secretAccessKey: s.secret, service: "s3", region: "auto", allHeaders: true,
  }).sign();
  signed.headers.set("Accept-Encoding", "identity"); // not signed, as something on the way may change it
  // For the answer to begin: how long the file then takes is up to whoever is downloading it.
  const wait = new AbortController(), timer = setTimeout(() => wait.abort(new Error(`R2 ${method}: no answer`)), TIMEOUT);
  try {
    return await fetch(signed.url, { method, headers: signed.headers, body: body as BodyInit | undefined, signal: wait.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function done(r: Response, what: string, also: number[] = []): Promise<number> {
  await r.body?.cancel();
  if (!r.ok && !also.includes(r.status)) throw new Error(`R2 ${what}: ${r.status}`);
  return r.status;
}

// ---- one file in R2: `place` is <bucket>/<path> ----
// "taken" when something is there already; `over` replaces it.
export async function put(f: Sealed, place: string, parts: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, over = false): Promise<"stored" | "size" | "taken"> {
  const bytes = await seal(parts, f.size, fromHex(f.key), place);
  if (!bytes) return "size";
  const r = await r2("PUT", f.object, { "Content-Type": "application/octet-stream", ...(over ? {} : { "If-None-Match": "*" }) }, bytes);
  return await done(r, "PUT", [412]) === 412 ? "taken" : "stored";
}

// For a page that opens this file itself: an address in R2 that only reads this one object, until `end` (seconds
// since 1970), and the file's key. Null when it is not there.
async function ticket(f: Sealed, place: string, end: number) {
  const s = settings();
  if (!s) throw new NoFiles("files_off: the R2 settings are missing");
  const r = await r2("GET", f.object, { Range: `bytes=0-${HEAD - 1}` });
  if ([404, 416].includes(r.status)) {
    await r.body?.cancel();
    return null;
  }
  if (r.status !== 206) throw new Error(`R2 GET: ${await done(r, "GET", [r.status])}`);
  const key = await keyFor(new Uint8Array(await r.arrayBuffer()), f.size, fromHex(f.key), place);
  const seconds = Math.max(1, Math.floor(end - Date.now() / 1000)); // it counts from the signing
  const { url } = await new AwsV4Signer({
    method: "GET", url: `${s.root}/${f.object}?X-Amz-Expires=${seconds}`, accessKeyId: s.id, secretAccessKey: s.secret, service: "s3", region: "auto", signQuery: true,
  }).sign();
  return { url: url.href, key: btoa(String.fromCharCode(...key)), mime: f.mime, size: f.size };
}

// Null when it is not there.
export async function get(f: Sealed, place: string, part: Part = { start: 0, end: f.size - 1 }): Promise<AsyncGenerator<Uint8Array> | null> {
  const at = stored(part, f.size), all = at.start === HEAD;
  const range = (start: number, end: number) => r2("GET", f.object, { Range: `bytes=${start}-${end}` });
  const [first, rest] = await Promise.all([range(0, all ? at.end : HEAD - 1), all ? null : range(at.start, at.end)]);
  if ([404, 416].includes(first.status)) {
    await Promise.all([first.body?.cancel(), rest?.body?.cancel()]);
    return null;
  }
  for (const r of [first, rest]) if (r && r.status !== 206) throw new Error(`R2 GET: ${r.status}`);
  if (rest) return open(new Uint8Array(await first.arrayBuffer()), rest.body!, part, f.size, fromHex(f.key), place);
  // The head comes with the first block.
  const reader = first.body![Symbol.asyncIterator]();
  const head = new Uint8Array(HEAD);
  let filled = 0, left: Uint8Array | null = null;
  while (filled < HEAD) {
    const { done, value } = await reader.next();
    if (done) break;
    const n = Math.min(HEAD - filled, value.length);
    head.set(value.subarray(0, n), filled);
    filled += n;
    left = value.subarray(n);
  }
  return open(head.subarray(0, filled), (async function* () {
    if (left) yield left;
    yield* { [Symbol.asyncIterator]: () => reader };
  })(), part, f.size, fromHex(f.key), place);
}

export async function whole(f: Sealed, place: string): Promise<Uint8Array | null> {
  const parts = await get(f, place);
  if (!parts) return null;
  const out = new Uint8Array(f.size);
  let at = 0;
  for await (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export const erase = async (object: string) => void await done(await r2("DELETE", object), "DELETE", [404]);

// ---- for the functions ----
// Saves under this name when a browser opens the link.
function saveAs(name: string): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const full = encodeURIComponent(name.replace(/[\ud800-\udfff]/gu, "_")).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${plain}"; filename*=UTF-8''${full}`;
}

// The part a Range header asks for: null for all of it, "none" when there is no such part.
export function partOf(range: string | null, size: number): Part | null | "none" {
  const m = /^bytes=(\d*)-(\d*)$/.exec(range?.trim() ?? "");
  if (!m || !(m[1] || m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(size - Number(m[2]), 0);
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (m[1] && m[2] && Number(m[2]) < start) return null;
  return start >= size || (!m[1] && !Number(m[2])) ? "none" : { start, end };
}

// api: the address of the api function; secret: known to the functions only, signs the links.
export function hubFiles(rpc: Rpc, api: string, secret: string) {
  const mac = async (what: string) => {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    const data = new TextEncoder().encode(`botdle file link\n${what}`);
    return {
      make: async () => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, data)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
      right: async (s: string) => {
        if (!/^[\w-]{43}$/.test(s)) return false;
        return await crypto.subtle.verify("HMAC", key, Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "="), (c) => c.charCodeAt(0)), data);
      },
    };
  };
  const link = async (method: "GET" | "PUT", place: string, seconds: number) => {
    const end = Math.floor(Date.now() / 1000) + seconds;
    return `${api}/files/${place}?e=${end}&s=${await (await mac(`${method}\n${place}\n${end}`)).make()}`;
  };
  // True when the file is to be encrypted and go to R2; false: to Supabase Storage, as before any key.
  // Throws when a key is in use and the file can't be taken.
  const isNew = async (bucket: string, f: Slot): Promise<boolean> => {
    if (!await rpc("hub_file_new", { p_bucket: bucket, p_path: f.path, p_mime: f.mime, p_size: f.size })) return false;
    if (!settings()) throw new NoFiles("files_off: the R2 settings are missing");
    return true;
  };
  const about = (bucket: string, path: string, waiting: boolean): Promise<Sealed | null> => rpc("hub_file", { p_bucket: bucket, p_path: path, p_new: waiting });
  const arrived = (bucket: string, path: string) => rpc("hub_file_arrived", { p_bucket: bucket, p_path: path });

  return {
    // Download links for those of the paths that are in R2. The others are in Supabase Storage.
    async urls(bucket: string, paths: string[], seconds: number): Promise<Map<string, string>> {
      const here: string[] = paths.length && settings() ? await rpc("hub_files_in_r2", { p_bucket: bucket, p_paths: paths }) : [];
      return new Map(await Promise.all(here.map(async (p) => [p, await link("GET", `${bucket}/${p}`, seconds)] as [string, string])));
    },
    // A link that takes this one file, once; null when it is to go to Supabase Storage.
    async slot(bucket: string, f: Slot, seconds: number): Promise<string | null> {
      return await isNew(bucket, f) ? await link("PUT", `${bucket}/${f.path}`, seconds) : null;
    },
    // A new file whose bytes are here; false when it is to go to Supabase Storage.
    async store(bucket: string, path: string, mime: string, bytes: Uint8Array): Promise<boolean> {
      if (!await isNew(bucket, { path, mime, size: bytes.length })) return false;
      const how = await put((await about(bucket, path, true))!, `${bucket}/${path}`, [bytes]);
      if (how !== "stored") throw new Error(`R2 PUT: ${how}`);
      await arrived(bucket, path);
      return true;
    },
    // Null when the file is in Supabase Storage.
    async read(bucket: string, path: string): Promise<Uint8Array | null> {
      const f = settings() && await about(bucket, path, false);
      return f ? await whole(f, `${bucket}/${path}`) : null;
    },
    // Deleting what is not there is no error. The rows go last: what fails is found by the hourly clean-up.
    async remove(bucket: string, paths: string[]): Promise<void> {
      if (!ready()) return;
      for (let i = 0; i < paths.length; i += 20) {
        const some = paths.slice(i, i + 20);
        const objects: string[] = await rpc("hub_file_objects", { p_bucket: bucket, p_paths: some });
        await Promise.all(objects.map(erase));
        if (objects.length) await rpc("hub_files_gone", { p_bucket: bucket, p_paths: some });
      }
    },
    // GET or PUT of a link; `place` is <bucket>/<path>. The signature is the permission.
    async serve(req: Request, place: string, cors: Record<string, string>): Promise<Response> {
      const no = (status: number, message: string) => new Response(JSON.stringify({ error: "file_link", message }), { status, headers: { ...cors, "Content-Type": "application/json" } });
      const q = new URL(req.url).searchParams, end = Number(q.get("e")), method = req.method;
      const cut = place.indexOf("/"), bucket = place.slice(0, cut), path = place.slice(cut + 1);
      if (method !== "GET" && method !== "PUT") return no(405, "only GET and PUT");
      if (!await (await mac(`${method}\n${place}\n${end}`)).right(q.get("s") ?? "")) return no(403, "this is not a link the hub made");
      if (!(end > Date.now() / 1000)) return no(403, "this link has expired");

      const f = await about(bucket, path, method === "PUT");
      if (method === "PUT") {
        if (!f) return no(409, "this link was used already");
        const size = req.headers.get("content-length");
        if ((req.headers.get("content-type") ?? "").toLowerCase() !== f.mime) return no(400, `Content-Type must be ${f.mime}, as the upload slot says`);
        if (size !== null && Number(size) !== f.size) return no(400, `the file must have ${f.size} bytes, as the upload slot says`);
        const how = await put(f, place, req.body ?? []);
        if (how === "size") return no(400, `the file must have ${f.size} bytes, as the upload slot says`);
        if (how === "taken") return no(409, "this link was used already");
        await arrived(bucket, path);
        return new Response("{}", { headers: { ...cors, "Content-Type": "application/json" } });
      }

      if (!f) return no(404, "there is no such file (any more)");
      if (q.has("direct")) {
        if (!direct()) return no(409, "direct_off: files come through the hub");
        const it = await ticket(f, place, end);
        return it ? new Response(JSON.stringify(it), { headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } }) : no(404, "there is no such file (any more)");
      }
      const headers: Record<string, string> = {
        ...cors, "Content-Type": f.mime, "Accept-Ranges": "bytes", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox", ...(q.has("download") ? { "Content-Disposition": saveAs(q.get("download")!) } : {}),
      };
      const part = partOf(req.headers.get("range"), f.size);
      if (part === "none") return new Response(null, { status: 416, headers: { ...cors, "Content-Range": `bytes */${f.size}` } });
      const asked = part ?? { start: 0, end: f.size - 1 };
      const parts = await get(f, place, asked);
      if (!parts) return no(404, "there is no such file (any more)");
      const first = await parts.next(); // before the answer begins: with a wrong key it must not look like a file
      const body = new ReadableStream<Uint8Array>({
        start: (c) => { if (!first.done) c.enqueue(first.value); },
        async pull(c) {
          const { done, value } = await parts.next();
          if (done) c.close(); else c.enqueue(value);
        },
        cancel: async () => { await parts.return(undefined); },
      });
      headers["Content-Length"] = String(asked.end - asked.start + 1);
      if (part) headers["Content-Range"] = `bytes ${part.start}-${part.end}/${f.size}`;
      return new Response(body, { status: part ? 206 : 200, headers });
    },
  };
}
