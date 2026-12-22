// Protocol version 2026-07-28 next to the older ones. It has no initialize:
// every request names its version in params._meta and repeats some fields in
// HTTP headers, which must match. The Events extension is defined for it.
export const MODERN = "2026-07-28";
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const CLIENT_CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
const NAMED = ["tools/call", "events/subscribe", "events/unsubscribe"];

export function isModern(req: Request, msg: any): boolean {
  const header = req.headers.get("mcp-protocol-version") ?? "";
  return msg?.params?._meta?.[VERSION_KEY] !== undefined || (/^\d{4}-\d\d-\d\d$/.test(header) && header >= MODERN);
}

function decode(value: string | null): string | null {
  const m = value?.match(/^=\?base64\?(.*)\?=$/);
  if (!m) return value;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

// What is wrong with a request of this version, as a JSON-RPC error (HTTP 400).
export function modernError(req: Request, msg: any): { code: number; message: string; data?: unknown } | null {
  const meta = msg.params?._meta;
  const header = req.headers.get("mcp-protocol-version");
  const version = meta?.[VERSION_KEY];
  if (typeof version !== "string" || typeof meta[CLIENT_CAPABILITIES_KEY] !== "object" || !meta[CLIENT_CAPABILITIES_KEY]) {
    return { code: -32602, message: `params._meta needs ${VERSION_KEY} and ${CLIENT_CAPABILITIES_KEY}` };
  }
  if (header !== version) return { code: -32020, message: "Header mismatch: MCP-Protocol-Version" };
  if (version !== MODERN) {
    return { code: -32022, message: "Unsupported protocol version", data: { supported: [MODERN], requested: version } };
  }
  if (req.headers.get("mcp-method") !== msg.method) return { code: -32020, message: "Header mismatch: Mcp-Method" };
  if (NAMED.includes(msg.method) && decode(req.headers.get("mcp-name")) !== msg.params?.name) {
    return { code: -32020, message: "Header mismatch: Mcp-Name" };
  }
  return null;
}

export function modernResult(method: string, result: any, serverInfo: unknown): unknown {
  return {
    resultType: "complete",
    ...result,
    ...(method === "server/discover" || method === "tools/list" ? { ttlMs: 300_000, cacheScope: "private" } : {}),
    _meta: { "io.modelcontextprotocol/serverInfo": serverInfo },
  };
}
