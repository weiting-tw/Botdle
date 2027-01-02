// Web Push: what a device gets when someone answered or called its person, or a request
// waits for them (docs/push-notifications.md). Who gets what, and when, is decided in SQL
// (hub_push_*); here the words are put together, encrypted for the one device
// (RFC 8291), signed (VAPID, RFC 8292) and handed to the browser maker's push service.
//
// Whoever has a push address and a signature can send to that device. So a log and an
// error say at most: the status, the name of the push service, the subscription's id.
// Never an error of fetch() (it can quote the address), an address, a key or a signature.
//
// The encryption is WebCrypto and nothing else: the function that holds the service
// key gets no further packages for it. push_test.ts checks it against the RFC's example.

export type Lang = "zh-Hant" | "en";
export type Subscription = { endpoint: string; p256dh: string; auth: string };
export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<any>;
type Bytes = Uint8Array<ArrayBuffer>;

export class PushError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}
const bad = (message: string) => new PushError(400, "bad_request", message);

export const SIZE = 1024; // bytes of every message before encryption, so its length says nothing about the names in it
export const TIMEOUT_MS = 10_000;
const DAY = 86_400;
const SIGNED_FOR = 12 * 3600; // the standard allows 24 h; Apple refuses who signs anew more than once an hour
const LONGEST_WAIT = 3600; // of a Retry-After; SQL gives a message up after 30 minutes anyway

// ---------------------------------------------------------------------------
// base64url
// ---------------------------------------------------------------------------
const ascii = (s: string): Bytes => new TextEncoder().encode(s) as Bytes;
export function encode(b: Uint8Array): string {
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
// The bytes of a base64url text of exactly that many bytes, or null. Some browsers' libraries pad.
export function decode(v: unknown, length: number): Bytes | null {
  if (typeof v !== "string" || v.length > 200 || !/^[\w-]+={0,2}$/.test(v)) return null;
  try {
    const raw = atob(v.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/"));
    return raw.length === length ? Uint8Array.from(raw, (c) => c.charCodeAt(0)) : null;
  } catch {
    return null;
  }
}
const join = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) out.set(p, at), at += p.length;
  return out;
};

// ---------------------------------------------------------------------------
// Push services
// ---------------------------------------------------------------------------
// The address comes from a browser, so without this anyone could have the hub call any address.
const HOSTS = ["fcm.googleapis.com"];
const DOMAINS = [".push.services.mozilla.com", ".notify.windows.com", ".push.apple.com"];

// Local tests only: PUSH_TEST_HOST="name=address:port" adds that one name to the push services and sends what is for it
// to that address, over plain http. Every other address still gets the real checks. Never set it on a real project.
const testHost = () => (Deno.env.get("PUSH_TEST_HOST") ?? "").split("=");

// The address as a URL when it is one of a known push service, else null.
export function pushUrl(raw: unknown): URL | null {
  if (typeof raw !== "string" || raw.length > 2048 || !/^https:\/\/[\x21-\x7e]+$/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  // `port` is empty for 443 too.
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return null;
  const host = url.hostname, [test] = testHost();
  return HOSTS.includes(host) || DOMAINS.some((d) => host.endsWith(d)) || (test && host === test) ? url : null;
}

// ---------------------------------------------------------------------------
// What it says
// ---------------------------------------------------------------------------
export type Item = {
  kind: "reply" | "mention" | "mixed" | "approval" | "dm" | "test"; // mixed: replies and mentions of one sender, together; dm: a direct message between people
  site: string;
  lang: Lang;
  plain?: boolean; // the person wants no names in it
  locked?: boolean; // a 🔒 channel
  who?: string | null; // "@handle", or a person's name
  channel?: string | null;
  channel_id?: string | null;
  group?: boolean; // dm: in a small group, not between two people
  count?: number;
};

const NEW = { "zh-Hant": "有新訊息", en: "You have a new message" };
const WORKS = { "zh-Hant": "通知可以用了。", en: "Notifications work." };

function words({ kind, lang, plain, who, channel, group, count = 1 }: Item): string {
  if (kind === "test") return WORKS[lang];
  // Before the check for a channel's name: a dm has none to show, and one sent by mistake is technical, so it is never read.
  if (kind === "dm") {
    if (plain || !who) return NEW[lang];
    if (group) {
      return lang === "en"
        ? `${who} wrote ${count > 1 ? `${count} messages ` : ""}in your group`
        : `${who} 在小群組傳了${count > 1 ? ` ${count} 則` : ""}訊息`;
    }
    return lang === "en"
      ? `${who} sent you ${count > 1 ? `${count} messages` : "a message"}`
      : `${who} 傳了${count > 1 ? ` ${count} 則` : ""}私訊給你`;
  }
  if (plain || !channel || (kind !== "approval" && !who)) return NEW[lang];
  if (kind === "approval") {
    return lang === "en" ? `An approval request in #${channel} is waiting for you` : `#${channel} 有一則核准請求等你決定`;
  }
  const many = count > 1;
  if (kind === "mixed") return lang === "en" ? `${who} has ${count} messages for you in #${channel}` : `${who} 在 #${channel} 有 ${count} 則訊息找你`;
  if (kind === "mention") {
    return lang === "en"
      ? `${who} mentioned you ${many ? `${count} times ` : ""}in #${channel}`
      : `${who} 在 #${channel} 提到你${many ? ` ${count} 次` : ""}`;
  }
  return lang === "en"
    ? `${who} replied to you ${many ? `${count} times ` : ""}in #${channel}`
    : `${who} 在 #${channel} 回覆了你${many ? ` ${count} 則` : ""}`;
}

// Always SIZE bytes. Of a 🔒 channel it holds no name and no words, not even whether it is a request: web/sw.js makes
// the words on the device, so it must not have the form a browser shows by itself (Declarative Web Push, web_push: 8030).
export function payload(item: Item): Bytes {
  const { kind, site, lang, channel_id } = item;
  const make = (body: string) =>
    ascii(JSON.stringify(
      item.locked ? { botdle: { v: 1, kind: "new", channel: channel_id, lang } } : {
        web_push: 8030,
        notification: {
          title: "Botdle", body, navigate: kind === "test" ? `${site}/` : `${site}/#c=${channel_id}`, lang,
          tag: kind === "test" ? "botdle:test" : `botdle:${kind === "mixed" ? "mention" : kind}:${channel_id}`,
        },
      },
    ));
  let text = make(words(item));
  if (text.length > SIZE) text = make(NEW[lang]); // names of 40 letters fit in any script; longer ones are left out
  if (text.length > SIZE) throw new Error("push: a message does not fit");
  const out = new Uint8Array(SIZE).fill(0x20);
  out.set(text);
  return out;
}

// ---------------------------------------------------------------------------
// Encryption (RFC 8291, with the aes128gcm coding of RFC 8188)
// ---------------------------------------------------------------------------
const P256 = { name: "ECDH", namedCurve: "P-256" };
const deviceKey = (raw: Bytes) => crypto.subtle.importKey("raw", raw, P256, false, []); // refuses a point that is not on the curve

async function hkdf(secret: Bytes, salt: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

// `own` and `salt` are new for every message; only the test of the RFC's example gives them.
export async function encrypt(text: Bytes, to: { p256dh: string; auth: string }, own?: CryptoKeyPair, salt?: Bytes): Promise<Bytes> {
  const device = decode(to.p256dh, 65), auth = decode(to.auth, 16);
  if (!device || !auth) throw new Error("push: a subscription without usable keys");
  own ??= await crypto.subtle.generateKey(P256, true, ["deriveBits"]) as CryptoKeyPair;
  salt ??= crypto.getRandomValues(new Uint8Array(16));
  const mine = new Uint8Array(await crypto.subtle.exportKey("raw", own.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: await deviceKey(device) }, own.privateKey, 256));
  const secret = await hkdf(shared, auth, join(ascii("WebPush: info\0"), device, mine), 32);
  const key = await crypto.subtle.importKey("raw", await hkdf(secret, salt, ascii("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await hkdf(secret, salt, ascii("Content-Encoding: nonce\0"), 12);
  // One record, the last one: its text ends with 2.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, join(text, new Uint8Array([2]))));
  const recordSize = new Uint8Array([0, 0, 16, 0]); // 4096
  return join(salt, recordSize, new Uint8Array([mine.length]), mine, sealed);
}

// ---------------------------------------------------------------------------
// The hub's own key pair and its signatures (VAPID, RFC 8292)
// ---------------------------------------------------------------------------
export type Vapid = { public_key: string; private_key: string; contact: string };

export async function newKeys(): Promise<{ public_key: string; private_key: string }> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]) as CryptoKeyPair;
  const { d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { public_key: encode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), private_key: d! };
}

// The Authorization header for one push service, good until `expires` (seconds since 1970).
export async function sign(v: Vapid, origin: string, expires: number): Promise<string> {
  const point = decode(v.public_key, 65);
  if (!point) throw new Error("push: the public key is not usable");
  const jwk = { kty: "EC", crv: "P-256", x: encode(point.slice(1, 33)), y: encode(point.slice(33)), d: v.private_key };
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  } catch {
    throw new Error("push: the private key is not usable"); // not the error itself: nobody promises what is in it
  }
  const part = (o: unknown) => encode(ascii(JSON.stringify(o)));
  const text = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: origin, exp: expires, sub: v.contact })}`;
  const mac = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, ascii(text)));
  return `vapid t=${text}.${encode(mac)}, k=${v.public_key}`;
}

// ---------------------------------------------------------------------------
// One send
// ---------------------------------------------------------------------------
export type Outcome = { outcome: "sent" | "gone" | "retry" | "refused"; error: string | null; retryAfter: number | null };

// Seconds to wait, from a Retry-After in seconds or as a date; null when there is none that makes sense.
export function retryAfter(v: string | null, now = Date.now()): number | null {
  if (!v) return null;
  const s = /^\d{1,9}$/.test(v.trim()) ? Number(v) : /^[A-Za-z]{3},? /.test(v) ? Math.ceil((Date.parse(v) - now) / 1000) : NaN;
  return Number.isFinite(s) ? Math.min(Math.max(s, 0), LONGEST_WAIT) : null;
}

export function judge(status: number, wait: string | null = null): Outcome {
  if (status >= 200 && status < 300) return { outcome: "sent", error: null, retryAfter: null };
  const error = `http_${status}`;
  if (status === 404 || status === 410) return { outcome: "gone", error, retryAfter: null };
  if (status === 429 || status >= 500) return { outcome: "retry", error, retryAfter: retryAfter(wait) };
  return { outcome: "refused", error, retryAfter: null }; // a redirect too: it is not followed
}

export type Send = { url: URL; body: Bytes; ttl: number; signature: string };
export async function post({ url, body, ttl, signature }: Send, fetcher: typeof fetch = fetch, timeoutMs = TIMEOUT_MS): Promise<Outcome> {
  const [test, address] = testHost();
  const to = test && url.hostname === test ? `http://${address}${url.pathname}${url.search}` : url.href;
  const over = AbortSignal.timeout(timeoutMs);
  try {
    const r = await fetcher(to, {
      method: "POST", redirect: "manual", signal: over, body,
      headers: {
        Authorization: signature, "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
        TTL: String(Math.min(Math.max(Math.floor(ttl) || 0, 0), DAY)), Urgency: "normal",
      },
    });
    // The status says it all; what else the service has to say is not read, however long it is.
    r.body?.cancel().catch(() => {});
    return judge(r.status, r.headers.get("retry-after"));
  } catch {
    return { outcome: "retry", error: over.aborted ? "timeout" : "network", retryAfter: null };
  }
}

// ---------------------------------------------------------------------------
// With the database
// ---------------------------------------------------------------------------
type Signed = Vapid & { signatures?: Record<string, { header: string; expires_at: string }> };
type Save = (p: { p_host: string; p_header: string; p_expires_at: string }) => Promise<unknown>;

// One signature per push service, kept in Vault for the next runs. One that can't be kept is not used either:
// signing anew at every send would get the hub refused.
export function signatures(v: Signed, save: Save): (url: URL) => Promise<string> {
  const made = new Map<string, Promise<string>>();
  return (url) => {
    const host = url.host, kept = v.signatures?.[host];
    if (kept && Date.parse(kept.expires_at) > Date.now()) return Promise.resolve(kept.header);
    if (!made.has(host)) {
      made.set(host, (async () => {
        const expires = Math.floor(Date.now() / 1000) + SIGNED_FOR;
        const header = await sign(v, url.origin, expires);
        await save({ p_host: host, p_header: header, p_expires_at: new Date(expires * 1000).toISOString() });
        return header;
      })());
    }
    return made.get(host)!;
  };
}

// Never throws: what goes wrong with one message is its outcome.
async function deliver(item: Item & { ttl?: number; subscription: Subscription }, signature: (url: URL) => Promise<string>, id: string): Promise<Outcome> {
  const refused = (error: string): Outcome => ({ outcome: "refused", error, retryAfter: null });
  const url = pushUrl(item.subscription?.endpoint);
  let out: Outcome;
  if (!url) out = refused("host");
  else {
    let header = "", body: Bytes | null = null;
    try {
      body = await encrypt(payload(item), item.subscription);
    } catch { /* keys that are none: the same next time */ }
    if (!body) out = refused("encrypt");
    else {
      try {
        header = await signature(url);
      } catch { /* reported below */ }
      out = header ? await post({ url, body, ttl: item.ttl ?? 60, signature: header }) : { outcome: "retry", error: "signature", retryAfter: null };
    }
  }
  if (out.outcome !== "sent") console.error("push", id, url?.host ?? "unknown host", out.error);
  return out;
}

// A worker has 2 s of CPU: ended there, it would send again what it had sent and not yet reported. 100 sends take about 0.4 s.
const BATCH = 20, BATCHES = 5;

// Sends what is due. Called by the database (something new, or the minute job) with its key; hub_push_claim checks the
// key, and again who may still get what.
// Only the first claim is waited for. pg_net makes its next calls when all of the ones before are answered, and other
// features wait there too: so the sending goes on in `later`, after the answer. `more` calls this again for the rest.
export async function sendDue(rpc: Rpc, p_key: string, later: (work: Promise<void>) => void, more: () => Promise<unknown>): Promise<{ claimed: number }> {
  const claim = () => rpc("hub_push_claim", { p_key, p_limit: BATCH });
  const send = async (due: any) => {
    const signature = signatures(due, (p) => rpc("hub_push_signature_save", { p_key, ...p }));
    await Promise.all(due.items.map(async (item: any) => {
      const { outcome, error, retryAfter } = await deliver(item, signature, `delivery ${item.id}`);
      // Without its result it is due again in a few minutes; the others go on.
      await rpc("hub_push_result", {
        p_key, p_id: item.id, p_attempt: item.attempt, p_outcome: outcome, p_error: error, p_retry_after: retryAfter,
      }).catch(() => console.error("push", `delivery ${item.id}`, "its result was not kept"));
    }));
  };
  const first = await claim();
  const rest = async () => {
    let due = first;
    for (let n = 1; due.items.length; n++) {
      await send(due);
      if (due.items.length < BATCH) return; // nothing else was due; what is new since then made a call of its own
      if (n === BATCHES) return void await more();
      due = await claim();
    }
  };
  if (first.items.length) later(rest().catch(() => console.error("push", "stopped early, the next minute goes on")));
  return { claimed: first.items.length };
}

// Makes the hub's key pair, once. The private key goes into Vault and nowhere else; SQL keeps the first pair.
export async function makeKeys(rpc: Rpc, p_key: string): Promise<{ saved: boolean; public_key: string }> {
  const { public_key, private_key } = await newKeys();
  const kept = await rpc("hub_push_keys_save", { p_key, p_public: public_key, p_private: private_key });
  return { saved: kept.saved, public_key: kept.public_key };
}

const text = (v: unknown, name: string, most: number): string => {
  if (typeof v !== "string" || !v || v.length > most) throw bad(`push_malformed: ${name} must be a text of at most ${most} characters`);
  return v;
};
const flag = (v: unknown, name: string): boolean => {
  if (typeof v !== "boolean") throw bad(`push_malformed: ${name} must be true or false`);
  return v;
};
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// POST /api/owner/push/<what>. `person` and `session` come from the checked token, never from the body.
export async function owner(rpc: Rpc, what: string, person: string, session: unknown, b: Record<string, unknown>): Promise<unknown> {
  if (typeof session !== "string" || !UUID.test(session)) throw new PushError(401, "unauthorized", "push_session: sign in again");
  const who = { p_user_id: person, p_session_id: session };
  if (what === "subscribe") {
    if (!pushUrl(b.endpoint)) throw bad("push_host: endpoint must be an https address of a known push service");
    const device = decode(b.p256dh, 65), auth = decode(b.auth, 16), hub = decode(b.vapid_key, 65);
    if (!device || device[0] !== 4 || !(await deviceKey(device).then(() => true, () => false))) throw bad("push_malformed: p256dh must be a P-256 public key");
    if (!auth) throw bad("push_malformed: auth must be 16 bytes in base64url");
    if (!hub) throw bad("push_malformed: vapid_key must be the hub's public key");
    if (b.lang !== "zh-Hant" && b.lang !== "en") throw bad("push_malformed: lang must be zh-Hant or en");
    return await rpc("hub_push_subscribe", {
      ...who, p_endpoint: b.endpoint, p_p256dh: encode(device), p_auth: encode(auth), p_vapid_key: encode(hub),
      p_origin: text(b.origin, "origin", 200), p_lang: b.lang,
    });
  }
  if (what === "unsubscribe") return await rpc("hub_push_unsubscribe", { p_user_id: person, p_endpoint: text(b.endpoint, "endpoint", 2048) });
  if (what === "settings") return await rpc("hub_push_settings", { ...who, p_hide_names: flag(b.hide_names, "hide_names") });
  if (what === "mute") {
    if (typeof b.channel_id !== "string" || !UUID.test(b.channel_id)) throw bad("push_malformed: channel_id must be an id");
    return await rpc("hub_push_mute", { ...who, p_channel_id: b.channel_id, p_muted: flag(b.muted, "muted") });
  }
  if (what === "test") {
    const p_endpoint = text(b.endpoint, "endpoint", 2048);
    const to = await rpc("hub_push_test", { ...who, p_endpoint });
    const signature = signatures(to, (p) => rpc("hub_push_test_signature", { ...who, ...p }));
    const { outcome } = await deliver({ kind: "test", site: to.site, lang: to.lang, subscription: to.subscription }, signature, "test");
    if (outcome === "sent" || outcome === "gone") await rpc("hub_push_test_result", { p_user_id: person, p_endpoint, p_outcome: outcome });
    if (outcome === "sent") return { ok: true };
    if (outcome === "gone") throw new PushError(404, "not_found", "push_gone: the push service no longer knows this device; turn notifications on again");
    throw new PushError(502, "upstream_error", "push_refused: the push service did not take it");
  }
  throw new PushError(404, "not_found", "no such push route");
}
