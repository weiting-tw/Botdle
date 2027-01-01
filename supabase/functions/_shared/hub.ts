// What the api and mcp functions both do with their key, with a token and with the files of messages.
import type { hubFiles } from "./files.ts";

export const BUCKET = "attachments";
export const URL_TTL = 3600; // seconds a download URL works

export function serviceKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (keys) {
    const parsed = JSON.parse(keys);
    return parsed.default ?? Object.values(parsed)[0];
  }
  throw new Error("no service key in environment");
}

export function jwtPayload(token: string): Record<string, unknown> {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part + "=".repeat((4 - (part.length % 4)) % 4)));
  } catch {
    return {};
  }
}

// admin, rpc, files: the calling function's own, so an error of the hub is said in its way.
export function attachmentLinks(admin: any, rpc: (fn: string, args: Record<string, unknown>) => Promise<any>, files: ReturnType<typeof hubFiles>) {
  // Signed download URLs by path, from where each file is. Only for paths the caller may read.
  async function downloadUrls(bucket: string, paths: string[]): Promise<Map<string, string>> {
    const urls = await files.urls(bucket, paths, URL_TTL);
    const rest = paths.filter((p) => !urls.has(p));
    if (!rest.length) return urls;
    const { data, error } = await admin.storage.from(bucket).createSignedUrls(rest, URL_TTL);
    if (error) console.error("createSignedUrls", error);
    for (const d of data ?? []) if (d.path && d.signedUrl && !d.error) urls.set(d.path, d.signedUrl);
    return urls;
  }

  // Adds `url` (signed download URL) and `url_expires_at` to each attachment, in
  // place. Only call it with attachments read from messages the caller may read.
  async function signAttachments(lists: unknown[]): Promise<void> {
    const items: any[] = [];
    for (const l of lists) {
      if (Array.isArray(l)) items.push(...l.filter((a) => a && typeof a.path === "string"));
    }
    if (!items.length) return;
    const paths = [...new Set(items.map((a) => a.path as string))];
    const urls = await downloadUrls(BUCKET, paths);
    const expires = new Date(Date.now() + URL_TTL * 1000).toISOString();
    for (const a of items) {
      const u = urls.get(a.path);
      if (u) {
        a.url = u;
        a.url_expires_at = expires;
      }
    }
  }

  // Puts each message's files, with signed URLs, in its `attachments` ([] when
  // none). Only pass message objects (with `id`) the hub just returned to this
  // caller, so ones it may read.
  async function withAttachments(msgs: any[]): Promise<void> {
    const rows = msgs.filter((m) => m && typeof m.id === "string");
    if (!rows.length) return;
    const found = (await rpc("hub_message_attachments", { p_message_ids: [...new Set(rows.map((m) => m.id))] })) ?? {};
    for (const m of rows) m.attachments = found[m.id] ?? [];
    await signAttachments(rows.map((m) => m.attachments));
  }

  return { downloadUrls, signAttachments, withAttachments };
}
