// Sends signed POSTs to callback URLs that outsiders chose (Standard Webhooks
// signatures, MCP Events SEP-3415).
//
// fetch() would resolve the name itself, so a name could point at a public
// address when checked and at an internal one when used (DNS rebinding). This
// resolves once, refuses unless every address is public, and connects to that
// address; TLS still checks the certificate against the URL's host name. It
// never follows redirects, and it stops at a deadline and a response size.

export type Reason = "connection_refused" | "timeout" | "tls_error" | "http_4xx" | "http_5xx" | "challenge_failed";

export class BadUrl extends Error {}
export class SendFailed extends Error {
  constructor(public reason: Reason) {
    super(reason);
  }
}

export type Resolver = (host: string) => Promise<string[]>;
export interface Options {
  resolve?: Resolver;
  timeoutMs?: number;
}

const TIMEOUT_MS = 10_000;
const MAX_RESPONSE = 32 * 1024;

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------
// Not globally reachable per the IANA special-purpose registries, plus multicast.
const BLOCKED_V4: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];
// Only 2000::/3 is global unicast (so ::1, ::ffff:a.b.c.d, 64:ff9b::, fc00::,
// fe80:: and ff00:: are out); these are the exceptions inside it.
const BLOCKED_V6: [string, number][] = [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]];

function v4(ip: string): bigint | null {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m || m.slice(1).some((p) => Number(p) > 255)) return null;
  return m.slice(1).reduce((n, p) => (n << 8n) | BigInt(p), 0n);
}
function v6(ip: string): bigint | null {
  let s: string;
  try {
    s = new URL(`http://[${ip}]/`).hostname.slice(1, -1); // canonical: hex groups, at most one ::
  } catch {
    return null;
  }
  const [head, tail] = s.split("::");
  const a = head ? head.split(":") : [];
  const b = tail ? tail.split(":") : [];
  const groups = s.includes("::") ? [...a, ...Array(8 - a.length - b.length).fill("0"), ...b] : a;
  return groups.reduce((n, g) => (n << 16n) | BigInt("0x" + g), 0n);
}
const within = (ip: bigint, net: bigint, prefix: number, bits: number) =>
  ip >> BigInt(bits - prefix) === net >> BigInt(bits - prefix);

export function isPublicAddress(ip: string): boolean {
  const four = v4(ip);
  if (four !== null) return !BLOCKED_V4.some(([net, p]) => within(four, v4(net)!, p, 32));
  const six = v6(ip);
  if (six === null) return false;
  return within(six, v6("2000::")!, 3, 128) && !BLOCKED_V6.some(([net, p]) => within(six, v6(net)!, p, 128));
}

// Local tests only: MCP_WEBHOOK_TEST_HOST="name=ip" lets exactly that name go
// to exactly that address, and MCP_WEBHOOK_TEST_CA is the certificate to trust.
// Every other URL still gets the real checks. Never set these on a real project.
const [TEST_HOST, TEST_IP] = (Deno.env.get("MCP_WEBHOOK_TEST_HOST") ?? "").split("=");
const TEST_CA = Deno.env.get("MCP_WEBHOOK_TEST_CA");

async function dns(host: string): Promise<string[]> {
  const found = await Promise.allSettled([Deno.resolveDns(host, "A"), Deno.resolveDns(host, "AAAA")]);
  return found.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
}

// Checks what the URL itself says. The address it resolves to is checked at
// every send, in addresses().
export function checkUrl(raw: unknown): URL {
  if (typeof raw !== "string" || raw.length > 2048) throw new BadUrl("delivery.url must be an https URL of at most 2048 characters");
  let url: URL;
  try {
    url = new URL(raw); // also turns forms like 0x7f.1 or 2130706433 into 127.0.0.1
  } catch {
    throw new BadUrl("delivery.url is not a valid URL");
  }
  if (url.protocol !== "https:") throw new BadUrl("delivery.url must use https");
  if (url.username || url.password || url.hash) throw new BadUrl("delivery.url must not carry credentials or a fragment");
  const ip = literal(url);
  if (ip && !isPublicAddress(ip)) throw new BadUrl("delivery.url must point to a public address");
  return url;
}

function literal(url: URL): string | null {
  if (url.hostname.startsWith("[")) return url.hostname.slice(1, -1);
  return v4(url.hostname) !== null ? url.hostname : null;
}

async function addresses(url: URL, resolve: Resolver): Promise<string[]> {
  if (TEST_HOST && url.hostname === TEST_HOST) return [TEST_IP];
  const ip = literal(url);
  const ips = ip ? [ip] : await resolve(url.hostname);
  if (!ips.length) throw new SendFailed("connection_refused");
  if (!ips.every(isPublicAddress)) throw new BadUrl("delivery.url must point to a public address");
  // IPv4 first: not every host this runs on has IPv6.
  return ips.sort((a, b) => Number(a.includes(":")) - Number(b.includes(":"))).slice(0, 2);
}

// ---------------------------------------------------------------------------
// Signature
// ---------------------------------------------------------------------------
// The key bytes of a `whsec_` secret, or null when it is not a valid one.
export function secretBytes(secret: unknown): Uint8Array<ArrayBuffer> | null {
  const m = typeof secret === "string" ? secret.match(/^whsec_([A-Za-z0-9+/]+={0,2})$/) : null;
  if (!m) return null;
  try {
    const key = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
    return key.length >= 24 && key.length <= 64 ? key : null;
  } catch {
    return null;
  }
}

export async function sign(secrets: string[], id: string, timestamp: number, body: string): Promise<string> {
  const text = new TextEncoder().encode(`${id}.${timestamp}.${body}`);
  const out: string[] = [];
  for (const s of secrets) {
    const key = await crypto.subtle.importKey("raw", secretBytes(s)!, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, text));
    out.push("v1," + btoa(String.fromCharCode(...mac)));
  }
  return out.join(" ");
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
// Reads one response. With `wantBody` false it stops after the headers.
export async function readResponse(read: () => Promise<Uint8Array | null>, wantBody: boolean): Promise<{ status: number; body: string }> {
  let buf = new Uint8Array(0);
  const more = async () => {
    const chunk = await read();
    if (!chunk) return false;
    const next = new Uint8Array(buf.length + chunk.length);
    next.set(buf);
    next.set(chunk, buf.length);
    buf = next;
    if (buf.length > MAX_RESPONSE) throw new SendFailed("connection_refused");
    return true;
  };
  const latin1 = () => Array.from(buf, (b) => String.fromCharCode(b)).join("");
  for (;;) {
    let text = latin1();
    let end: number;
    while ((end = text.indexOf("\r\n\r\n")) < 0) {
      if (!(await more())) throw new SendFailed("connection_refused");
      text = latin1();
    }
    const [first, ...lines] = text.slice(0, end).split("\r\n");
    const status = Number(first.match(/^HTTP\/1\.[01] (\d{3})(?: |$)/)?.[1]);
    if (!status) throw new SendFailed("connection_refused");
    buf = buf.slice(end + 4);
    if (status < 200) continue; // interim response, the real one follows
    if (!wantBody) return { status, body: "" };
    const header = (name: string) => lines.find((l) => l.toLowerCase().startsWith(name + ":"))?.slice(name.length + 1).trim();
    if (header("transfer-encoding")?.toLowerCase().includes("chunked")) {
      const done = /(?:^|\r\n)0+(?:;[^\r\n]*)?\r\n(?:[^\r\n]+\r\n)*\r\n$/;
      while (!done.test(latin1()) && (await more()));
      return { status, body: unchunk(buf) };
    }
    const length = header("content-length");
    while ((length === undefined || buf.length < Number(length)) && (await more()));
    return { status, body: new TextDecoder().decode(length === undefined ? buf : buf.subarray(0, Number(length))) };
  }
}

function unchunk(buf: Uint8Array): string {
  const parts: number[] = [];
  let at = 0;
  for (;;) {
    const eol = buf.indexOf(13, at);
    if (eol < 0) break;
    const size = parseInt(new TextDecoder().decode(buf.subarray(at, eol)), 16);
    if (!size) break;
    parts.push(...buf.subarray(eol + 2, eol + 2 + size));
    at = eol + 2 + size + 2;
  }
  return new TextDecoder().decode(new Uint8Array(parts));
}

async function post(url: URL, headers: Record<string, string>, body: string, wantBody: boolean, opts: Options) {
  let open: Deno.Conn | null = null;
  let over = false;
  const close = () => {
    try {
      open?.close();
    } catch { /* already closed */ }
    open = null;
  };
  const run = async () => {
    const ips = await addresses(url, opts.resolve ?? dns);
    for (const ip of ips) {
      try {
        open = await Deno.connect({ hostname: ip, port: Number(url.port || 443) });
        break;
      } catch { /* try the next address */ }
    }
    if (!open) throw new SendFailed("connection_refused");
    if (over) return close();
    let tls: Deno.TlsConn;
    try {
      tls = await Deno.startTls(open as Deno.TcpConn, {
        hostname: url.hostname.replace(/^\[|\]$/g, ""), caCerts: TEST_CA ? [TEST_CA] : [],
      });
      open = tls;
      await tls.handshake();
    } catch {
      throw new SendFailed("tls_error");
    }
    if (over) return close();
    const payload = new TextEncoder().encode(body);
    const head = [`POST ${url.pathname}${url.search} HTTP/1.1`, `Host: ${url.host}`, "User-Agent: botdle-mcp",
      "Connection: close", `Content-Length: ${payload.length}`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`)];
    try {
      for (let out = new Uint8Array([...new TextEncoder().encode(head.join("\r\n") + "\r\n\r\n"), ...payload]); out.length;) {
        out = out.subarray(await tls.write(out));
      }
      return await readResponse(async () => {
        const chunk = new Uint8Array(8192);
        const n = await tls.read(chunk);
        return n === null ? null : chunk.subarray(0, n);
      }, wantBody);
    } catch (e) {
      throw e instanceof SendFailed ? e : new SendFailed("connection_refused");
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      over = true;
      reject(new SendFailed("timeout"));
      close();
    }, opts.timeoutMs ?? TIMEOUT_MS);
  });
  const work = run();
  work.catch(() => {}); // after a timeout nobody waits for it
  try {
    return (await Promise.race([work, deadline]))!;
  } finally {
    clearTimeout(timer);
    close();
  }
}

export interface Message {
  url: string;
  subscriptionId: string;
  secrets: string[];
  webhookId: string;
  body: string;
}

// Signs with the current time and sends once. Returns the HTTP status and, when
// asked for, the body; throws SendFailed or BadUrl when there was no response.
export async function send(m: Message, wantBody = false, opts: Options = {}): Promise<{ status: number; body: string }> {
  const url = checkUrl(m.url);
  const timestamp = Math.floor(Date.now() / 1000);
  return await post(url, {
    "Content-Type": "application/json",
    "webhook-id": m.webhookId,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": await sign(m.secrets, m.webhookId, timestamp, m.body),
    "X-MCP-Subscription-Id": m.subscriptionId,
  }, m.body, wantBody, opts);
}

export function failure(status: number): Reason | null {
  if (status >= 200 && status < 300) return null;
  return status >= 500 ? "http_5xx" : "http_4xx"; // a redirect counts as a refusal
}
