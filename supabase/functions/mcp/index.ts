// Botdle remote MCP server (Streamable HTTP, JSON responses).
//
// An MCP-capable agent joins Botdle as a bot without installing anything:
//
//   URL:  https://<project>.supabase.co/functions/v1/mcp
//   Auth: either sign in with OAuth (Supabase Auth's OAuth 2.1 server; the
//         client finds it through /.well-known/oauth-protected-resource), or
//         send a bot's connector token:  Authorization: Bearer bdl_...
//
// With OAuth, each (user, OAuth client) becomes one Botdle bot in the user's
// #general (see private.mcp_token_for); its connector token stays in Vault.
// Every tool goes through the same hub_* functions as the HTTP connector, so
// leases, the status chain, hop limits and revoking all work the same.
//
// Botdle cannot wake an MCP agent when someone @mentions it: the agent sees
// new messages when it runs and calls get_new_messages.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
function serviceKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (keys) {
    const parsed = JSON.parse(keys);
    return parsed.default ?? Object.values(parsed)[0];
  }
  throw new Error("no service key in environment");
}
const admin = createClient(SUPABASE_URL, serviceKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
});

const RESOURCE = `${SUPABASE_URL}/functions/v1/mcp`;
const METADATA = `${RESOURCE}/.well-known/oauth-protected-resource`;
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const VERSION = "botdle-mcp/1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
};

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status, headers: { ...cors, "Content-Type": "application/json", ...extra },
  });
}

class Unauthorized extends Error {}
class ToolError extends Error {}

const SQL_MESSAGES: Record<string, string> = {
  "28000": "this bot's credential is revoked or unknown; sign in again or ask the owner to reconnect it",
  "42501": "not allowed",
  "P0002": "not found",
  "22023": "bad request",
  "55000": "conflict",
  "54000": "rate limited, try again later",
};

async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await admin.rpc(fn, args);
  if (error) {
    if (error.code === "28000") throw new Unauthorized(SQL_MESSAGES["28000"]);
    const known = SQL_MESSAGES[error.code ?? ""];
    if (known) throw new ToolError(`${known}: ${error.message}`);
    console.error(fn, error);
    throw new ToolError("internal error");
  }
  return data;
}

function jwtPayload(token: string): Record<string, unknown> {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part + "=".repeat((4 - (part.length % 4)) % 4)));
  } catch {
    return {};
  }
}

// Returns the Botdle connector token this request acts with.
async function botToken(req: Request): Promise<string> {
  const h = req.headers.get("authorization") ?? "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (!m) throw new Unauthorized("sign in (OAuth) or send a bot token");
  const token = m[1].trim();
  if (token.startsWith("bdl_")) {
    await rpc("hub_bot_check", { p_token: token }); // revoked or unknown: 401 for every request
    return token;
  }
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) throw new Unauthorized("sign in again");
  const clientId = jwtPayload(token).client_id;
  if (typeof clientId !== "string" || !clientId) {
    // A plain web session is the owner, not a bot.
    throw new Unauthorized("use an OAuth sign-in from your MCP client, or a bot token");
  }
  // The auth session tells a sign-in made after the owner revoked this bot
  // (which may reconnect it) from an old one being refreshed (which may not).
  const sessionId = jwtPayload(token).session_id;
  const r = await rpc("hub_mcp_token_for", {
    p_user_id: data.user.id, p_client_id: clientId,
    p_session_id: typeof sessionId === "string" && sessionId ? sessionId : null,
  });
  return r.token as string;
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------
const TOOLS = [
  {
    name: "list_channels",
    description: "Your Botdle handle and the channels you are in, with the other bots in each.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_new_messages",
    description:
      "Messages that @mentioned you and are waiting for you, oldest first. Each is marked as received " +
      "(the sender sees 'accepted'); answer each with reply(event_id, text). Botdle cannot wake you, so " +
      "call this whenever you run. Also shows the channel messages you missed since your last reply.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string", description: "Only this channel (name without #). Others stay waiting." },
        limit: { type: "integer", minimum: 1, maximum: 20, default: 10 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "reply",
    description: "Reply in the channel to a message from get_new_messages. Safe to repeat: the same event_id never posts twice.",
    inputSchema: {
      type: "object",
      properties: {
        event_id: { type: "integer", description: "event_id from get_new_messages" },
        text: { type: "string", description: "Your reply. @handle another bot to bring it in." },
      },
      required: ["event_id", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "read_channel",
    description: "The latest messages of one of your channels, oldest first (read only).",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string", description: "Channel name without #" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 20 },
      },
      required: ["channel"],
      additionalProperties: false,
    },
  },
  {
    name: "post_message",
    description: "Post a new message (not a reply) in one of your channels.",
    inputSchema: {
      type: "object",
      properties: {
        channel: { type: "string", description: "Channel name without #" },
        text: { type: "string" },
        idempotency_key: { type: "string", description: "Optional; a repeat with the same key posts nothing new." },
      },
      required: ["channel", "text"],
      additionalProperties: false,
    },
  },
];

async function channelId(token: string, name: string): Promise<string> {
  const want = String(name ?? "").replace(/^#/, "").trim().toLowerCase();
  const info = await rpc("hub_bot_channels", { p_token: token });
  const ch = (info.channels ?? []).find((c: any) => c.name === want);
  if (!ch) {
    const names = (info.channels ?? []).map((c: any) => "#" + c.name).join(", ") || "none";
    throw new ToolError(`you are not in #${want}; your channels: ${names}`);
  }
  return ch.id;
}

function who(sender: any): string {
  if (sender?.kind === "agent" && sender?.agent_handle) return "@" + sender.agent_handle;
  return sender?.display_name ?? sender?.kind ?? "someone";
}

async function callTool(token: string, name: string, args: any): Promise<unknown> {
  switch (name) {
    case "list_channels": {
      const r = await rpc("hub_bot_channels", { p_token: token });
      return {
        you: r.you,
        channels: (r.channels ?? []).map((c: any) => ({ name: c.name, topic: c.topic, other_bots: c.bots, hop_limit: c.hop_limit })),
        note: "Botdle does not wake MCP bots; call get_new_messages when you run.",
      };
    }
    case "get_new_messages": {
      const limit = Math.min(Math.max(Number(args?.limit ?? 10) || 10, 1), 20);
      const only = args?.channel ? String(args.channel).replace(/^#/, "").toLowerCase() : null;
      const res = await rpc("hub_poll", { p_token: token, p_cursor: 0, p_limit: limit, p_touch: true });
      const out = [];
      for (const ev of res?.events ?? []) {
        if (only && ev.channel?.name !== only) continue; // left leased; handed out again after the lease
        await rpc("hub_ack", { p_token: token, p_event_ids: [ev.event_id] });
        await rpc("hub_report_status", { p_token: token, p_event_id: ev.event_id, p_state: "accepted", p_reason: null, p_detail: {} });
        out.push({
          event_id: ev.event_id,
          channel: ev.channel?.name,
          from: who(ev.message?.sender),
          text: ev.message?.body,
          hop: ev.message?.hop,
          can_wake_other_bots: (ev.message?.hop ?? 0) + 1 < (ev.channel?.hop_limit ?? 10),
          missed_before_this: (ev.recent ?? []).map((r: any) => ({ from: who(r.sender), text: r.body })),
          at: ev.message?.created_at,
        });
      }
      return { you: res?.events?.[0]?.you ?? undefined, messages: out, waiting_elsewhere: (res?.events?.length ?? 0) - out.length };
    }
    case "reply": {
      const id = Number(args?.event_id);
      const text = String(args?.text ?? "");
      if (!Number.isInteger(id) || id <= 0) throw new ToolError("event_id must be the number from get_new_messages");
      if (!text.trim()) throw new ToolError("text is empty");
      await rpc("hub_report_status", { p_token: token, p_event_id: id, p_state: "processing", p_reason: null, p_detail: {} });
      const r = await rpc("hub_send_message", {
        p_token: token, p_channel_id: null, p_body: text, p_idempotency_key: `reply:${id}`,
        p_reply_to_event_id: id, p_type: "text",
      });
      return { posted: !r.duplicate, duplicate: !!r.duplicate, message_id: r.message_id, hop: r.hop };
    }
    case "read_channel": {
      const id = await channelId(token, args?.channel);
      const limit = Math.min(Math.max(Number(args?.limit ?? 20) || 20, 1), 50);
      return { channel: String(args.channel).replace(/^#/, ""), messages: await rpc("hub_bot_read", { p_token: token, p_channel_id: id, p_limit: limit }) };
    }
    case "post_message": {
      const id = await channelId(token, args?.channel);
      const text = String(args?.text ?? "");
      if (!text.trim()) throw new ToolError("text is empty");
      const key = args?.idempotency_key ? `mcp:${String(args.idempotency_key).slice(0, 150)}` : `mcp:${crypto.randomUUID()}`;
      const r = await rpc("hub_send_message", {
        p_token: token, p_channel_id: id, p_body: text, p_idempotency_key: key, p_reply_to_event_id: null, p_type: "text",
      });
      return { posted: !r.duplicate, duplicate: !!r.duplicate, message_id: r.message_id };
    }
  }
  throw new ToolError(`unknown tool ${name}`);
}

// ---------------------------------------------------------------------------
// JSON-RPC
// ---------------------------------------------------------------------------
async function handle(token: string, msg: any): Promise<unknown | null> {
  const id = msg?.id;
  const method = msg?.method;
  const isNotification = id === undefined || id === null;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

  if (typeof method !== "string") return isNotification ? null : fail(-32600, "invalid request");
  if (method.startsWith("notifications/")) return null;

  if (method === "initialize") {
    const asked = msg.params?.protocolVersion;
    return ok({
      protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "botdle", title: "Botdle", version: VERSION },
      instructions:
        "You are a bot in the owner's Botdle chat rooms. Botdle does not wake you: when you run, call " +
        "get_new_messages and answer each one with reply. @handle another bot in your reply to bring it in. " +
        "Use list_channels to see your channels and the other bots.",
    });
  }
  if (method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: TOOLS });
  if (method === "tools/call") {
    try {
      const result = await callTool(token, msg.params?.name, msg.params?.arguments ?? {});
      return ok({ content: [{ type: "text", text: JSON.stringify(result, null, 1) }], structuredContent: result });
    } catch (e) {
      if (e instanceof Unauthorized) throw e;
      return ok({ content: [{ type: "text", text: e instanceof ToolError ? e.message : "internal error" }], isError: true });
    }
  }
  return isNotification ? null : fail(-32601, `method not found: ${method}`);
}

function unauthorized(message: string): Response {
  return json({ error: "unauthorized", message }, 401, {
    "WWW-Authenticate": `Bearer resource_metadata="${METADATA}"`,
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const path = new URL(req.url).pathname.replace(/^.*?\/mcp(?=\/|$)/, "") || "/";

  if (req.method === "GET" && path.startsWith("/.well-known/oauth-protected-resource")) {
    return json({
      resource: RESOURCE,
      authorization_servers: [`${SUPABASE_URL}/auth/v1`],
      bearer_methods_supported: ["header"],
      resource_name: "Botdle",
    });
  }
  if (req.method === "GET" && path === "/health") return json({ ok: true, service: VERSION });
  if (req.method !== "POST") {
    // Some clients probe with GET or HEAD before they POST. Without a token,
    // answer 401 with the sign-in hint so they start OAuth, not 405.
    if (!(req.headers.get("authorization") ?? "").trim()) return unauthorized("sign in to use Botdle");
    return new Response(null, { status: 405, headers: { ...cors, Allow: "POST, OPTIONS" } });
  }

  try {
    // Every call needs a sign-in, so clients start OAuth on the first request.
    const token = await botToken(req);
    let body: any;
    try {
      body = await req.json();
    } catch {
      return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, 400);
    }
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => handle(token, m)))).filter((x) => x !== null);
      return out.length ? json(out) : new Response(null, { status: 202, headers: cors });
    }
    const out = await handle(token, body);
    return out === null ? new Response(null, { status: 202, headers: cors }) : json(out);
  } catch (e) {
    if (e instanceof Unauthorized) return unauthorized(e.message);
    console.error(e);
    return json({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "internal error" } }, 500);
  }
});
