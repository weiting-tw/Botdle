// Files in Cloudflare R2, for the api and mcp functions (docs/files-r2.md).
//
// Off unless all of these are set as secrets of the functions; without them every
// file is in Supabase Storage and nothing here is used:
//   R2_ENDPOINT            https://<account id>.r2.cloudflarestorage.com
//   R2_BUCKET              one private bucket; the keys start with attachments/ or bot-icons/
//   R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY   Object Read & Write, for that bucket only
//   R2_NEW_FILES           "on": new files go to R2. Anything else: files in R2 are
//                          read and deleted, new ones go to Supabase Storage
//
// R2 can't ask the database, so private.files says what is there. Whoever calls
// urls() has checked that the person or bot may read these files, as before.
import { AwsV4Signer } from "npm:aws4fetch@1.0.20";

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<any>;
type Slot = { path: string; name: string; mime: string; size: number };

export const FILE_MAX = 52428800; // the largest file the hub takes, for any type
const TIMEOUT = 60000;

// Saves under its own name when a browser opens the link; pictures, videos and fetch don't mind.
export function saveAs(name: string): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const full = encodeURIComponent(name.toWellFormed()).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${plain}"; filename*=UTF-8''${full}`;
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}

export class R2 {
  constructor(private root: string, private id: string, private secret: string, readonly newFiles: boolean, private rpc: Rpc) {}

  private async signed(method: string, bucket: string, path: string, headers: Record<string, string>, seconds?: number) {
    const url = new URL(`${this.root}/${bucket}/${path}`);
    if (seconds) url.searchParams.set("X-Amz-Expires", String(seconds));
    return await new AwsV4Signer({
      method, url: url.href, headers, accessKeyId: this.id, secretAccessKey: this.secret,
      service: "s3", region: "auto", signQuery: !!seconds, allHeaders: true,
    }).sign();
  }

  private async send(method: string, bucket: string, path: string, headers: Record<string, string> = {}, body?: Uint8Array): Promise<Response> {
    const s = await this.signed(method, bucket, path, headers);
    s.headers.set("Accept-Encoding", "identity"); // not signed: a proxy on the way may change it. Compressed, a file would have another size
    return await fetch(s.url, { method, headers: s.headers, body: body as BodyInit | undefined, signal: AbortSignal.timeout(TIMEOUT) });
  }

  // ---- links ----
  // Download links for those of the paths that are in R2, by path. The others are in Supabase Storage.
  async urls(bucket: string, paths: string[], seconds: number): Promise<Map<string, string>> {
    const here: string[] = paths.length ? await this.rpc("hub_files_in_r2", { p_bucket: bucket, p_paths: paths }) : [];
    return new Map(await Promise.all(here.map(async (p) => [p, (await this.signed("GET", bucket, p, {}, seconds)).url.href] as [string, string])));
  }

  // A link that takes this one file once: exactly this size and type, and only while nothing is there.
  // api: the link is for a bot, see viaHub().
  async slot(bucket: string, slot: Slot, seconds: number, api?: string) {
    await this.rpc("hub_file_new", { p_bucket: bucket, p_path: slot.path, p_mime: slot.mime, p_size: slot.size });
    const headers: Record<string, string> = { "Content-Type": slot.mime, "Content-Disposition": saveAs(slot.name), "If-None-Match": "*" };
    const s = await this.signed("PUT", bucket, slot.path, { ...headers, "Content-Length": String(slot.size) }, seconds);
    if (!api) return { url: s.url.href, headers };
    // relay() adds the other two headers, so a bot sends only the type, as to Supabase Storage.
    return { url: `${this.viaHub(s.url.href, api)}&as=${encodeURIComponent(headers["Content-Disposition"])}`, headers: { "Content-Type": slot.mime } };
  }

  // The same link at the hub's own address, for bots: connectors take files from no other host, and
  // relay() below passes it on. R2 checks the signature, which is all that gives access.
  viaHub(url: string, api: string): string {
    return url.replace(this.root, `${api}/files`);
  }

  // Uploads that are said to be done: R2 is asked. What is not as allowed is deleted, and so is "not uploaded".
  async arrived(bucket: string, paths: unknown[]): Promise<void> {
    const list = paths.filter((p) => typeof p === "string").slice(0, 10);
    if (!list.length) return;
    const waiting: Slot[] = await this.rpc("hub_files_waiting", { p_bucket: bucket, p_paths: list });
    await Promise.all(waiting.map(async (f) => {
      const r = await this.send("HEAD", bucket, f.path);
      if (r.status === 404) return;
      if (!r.ok) throw new Error(`R2 HEAD: ${r.status}`);
      if (!r.headers.has("content-length")) throw new Error("R2 HEAD: no size");
      if (Number(r.headers.get("content-length")) !== f.size || r.headers.get("content-type") !== f.mime) {
        console.error("an upload is not what was allowed, deleted", bucket);
        await this.drop(bucket, f.path);
        return;
      }
      await this.rpc("hub_file_arrived", { p_bucket: bucket, p_path: f.path });
    }));
  }

  // ---- files the functions handle themselves ----
  async put(bucket: string, path: string, bytes: Uint8Array, mime: string, name?: string, over = false): Promise<void> {
    const r = await this.send("PUT", bucket, path, {
      "Content-Type": mime, "Content-Length": String(bytes.length), "X-Amz-Content-Sha256": await sha256(bytes),
      ...(name ? { "Content-Disposition": saveAs(name) } : {}), ...(over ? {} : { "If-None-Match": "*" }),
    }, bytes);
    await r.body?.cancel();
    if (!r.ok) throw new Error(`R2 PUT: ${r.status}`);
  }

  // A new file whose bytes are here.
  async store(bucket: string, file: Slot, bytes: Uint8Array): Promise<void> {
    await this.rpc("hub_file_new", { p_bucket: bucket, p_path: file.path, p_mime: file.mime, p_size: bytes.length });
    await this.put(bucket, file.path, bytes, file.mime, file.name);
    await this.rpc("hub_file_arrived", { p_bucket: bucket, p_path: file.path });
  }

  // Null when the file is not in R2.
  async read(bucket: string, path: string): Promise<{ bytes: Uint8Array; mime: string | null } | null> {
    const r = await this.send("GET", bucket, path);
    if (!r.ok) {
      await r.body?.cancel();
      if (r.status === 404) return null;
      throw new Error(`R2 GET: ${r.status}`);
    }
    return { bytes: new Uint8Array(await r.arrayBuffer()), mime: r.headers.get("content-type") };
  }

  // The same as read(), for a file that may be in either place: null means Supabase Storage.
  async readIfHere(bucket: string, path: string): Promise<Uint8Array | null> {
    const here: string[] = await this.rpc("hub_files_in_r2", { p_bucket: bucket, p_paths: [path] });
    return here.length ? (await this.read(bucket, path))?.bytes ?? null : null;
  }

  private async drop(bucket: string, path: string): Promise<void> {
    const r = await this.send("DELETE", bucket, path);
    await r.body?.cancel();
    if (!r.ok && r.status !== 404) throw new Error(`R2 DELETE: ${r.status}`);
  }

  // Deleting what is not there is no error. The row goes last: what fails is found by the hourly clean-up.
  async remove(bucket: string, paths: string[]): Promise<void> {
    for (let i = 0; i < paths.length; i += 20) {
      const some = paths.slice(i, i + 20);
      await Promise.all(some.map((p) => this.drop(bucket, p)));
      await this.rpc("hub_files_gone", { p_bucket: bucket, p_paths: some });
    }
  }

  // Passes a link of viaHub() on: only to this bucket, and only with a signature, which R2 checks.
  async relay(req: Request, rest: string): Promise<Response | null> {
    const { searchParams } = new URL(req.url), as = searchParams.get("as");
    if (!["GET", "PUT"].includes(req.method) || !searchParams.has("X-Amz-Signature")
      || !/^\/(attachments|bot-icons)\/[0-9a-z._/-]+$/.test(rest) || rest.includes("..")) return null;
    searchParams.delete("as");
    const headers = new Headers({ "Accept-Encoding": "identity" }), url = `${this.root}${rest}?${searchParams}`;
    if (req.method === "GET") {
      const range = req.headers.get("range");
      if (range) headers.set("range", range);
      const r = await fetch(url, { headers });
      const out = new Headers({ "Cache-Control": "private, max-age=3600" });
      for (const h of ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"]) {
        if (r.ok && r.headers.has(h)) out.set(h, r.headers.get(h)!);
      }
      if (r.ok) return new Response(r.body, { status: r.status, headers: out });
      await r.body?.cancel();
      return new Response("this link does not work (any more)", { status: r.status });
    }
    if (!(Number(req.headers.get("content-length") ?? 0) <= FILE_MAX)) return new Response("the file is too large", { status: 413 });
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of req.body ?? []) {
      parts.push(part);
      if ((size += part.length) > FILE_MAX) return new Response("the file is too large", { status: 413 });
    }
    headers.set("Content-Type", req.headers.get("content-type") ?? "");
    headers.set("Content-Disposition", as ?? "");
    headers.set("If-None-Match", "*");
    const r = await fetch(url, { method: "PUT", headers, body: new Blob(parts as BlobPart[]) });
    await r.body?.cancel();
    return new Response(r.ok ? null : r.status === 412 ? "this link was used already"
      : "refused: the link has expired, or the size or Content-Type is not the one of the upload slot", { status: r.status });
  }
}

// Read at each request, so a changed secret counts at once.
export function r2(rpc: Rpc): R2 | null {
  const [endpoint, bucket, id, secret] = ["R2_ENDPOINT", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"].map((n) => Deno.env.get(n)?.trim());
  if (!endpoint || !bucket || !id || !secret) return null;
  return new R2(`${endpoint.replace(/\/+$/, "")}/${bucket}`, id, secret, Deno.env.get("R2_NEW_FILES")?.trim() === "on", rpc);
}
