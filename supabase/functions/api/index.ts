// Botdle hub API (Supabase Edge Function `api`, deployed with verify_jwt off:
// every route checks its own credential).
//
//   Connector routes (Authorization: Bearer <connector token>)
//     POST /api/v1/pair/start            {name, mode?, capabilities?, version?}   no auth
//     POST /api/v1/pair/token            {device_code}                            no auth
//     POST /api/v1/pair/cancel           {device_code}                            no auth
//     POST /api/v1/register              {version?, capabilities?, can_wake_session?, supports_thread_sessions?}
//     POST /api/v1/heartbeat             {self_status?, error?}
//     GET  /api/v1/events?cursor=&limit=&wait=   lease events (long-poll up to 25 s)
//     POST /api/v1/events/ack            {event_ids: [..]}
//     POST /api/v1/events/:id/status     {state: accepted|processing|failed, reason?, detail?}
//     POST /api/v1/messages              {body, reply_to_event_id? | channel_id?, idempotency_key?, type?}
//     POST /api/v1/sessions              {channel_id, session_id, reset?, event_id?}
//     POST /api/v1/disconnect
//
//   Owner routes (Authorization: Bearer <Supabase Auth access token>)
//     POST /api/owner/bootstrap
//     POST /api/owner/pair/lookup        {user_code}
//     POST /api/owner/pair/approve       {user_code, workspace_id, handle, display_name?, channel_ids}
//     POST /api/owner/pair/cancel        {user_code}
//     POST /api/owner/connectors/:id/revoke  {reason?}
//     POST /api/owner/hosted-echo        {workspace_id, channel_ids}  add the built-in echo bot
//     POST /api/owner/connect            {workspace_id, handle, display_name?, channel_ids, capabilities?}
//                                        create a bot and a one-time connect code (botdle.py connect <code>)
//
// All logic lives in SQL functions (public.hub_*) that only service_role can
// execute. This function holds the service role key; it never leaves here.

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

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

const SQLSTATE_TO_HTTP: Record<string, [number, string]> = {
  "28000": [401, "unauthorized"],
  "42501": [403, "forbidden"],
  "P0002": [404, "not_found"],
  "22023": [400, "bad_request"],
  "55000": [409, "conflict"],
  "54000": [429, "rate_limited"],
};

async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await admin.rpc(fn, args);
  if (error) {
    const mapped = SQLSTATE_TO_HTTP[error.code ?? ""];
    if (mapped) throw new HttpError(mapped[0], mapped[1], error.message);
    console.error(fn, error);
    throw new HttpError(500, "internal_error", "internal error");
  }
  return data;
}

function bearer(req: Request): string {
  const h = req.headers.get("authorization") ?? "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  if (!m) throw new HttpError(401, "unauthorized", "missing bearer token");
  return m[1].trim();
}

async function body(req: Request): Promise<Record<string, any>> {
  if (req.method !== "POST") return {};
  const text = await req.text();
  if (!text) return {};
  try {
    const v = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch (_) { /* fall through */ }
  throw new HttpError(400, "bad_request", "body must be a JSON object");
}

function jwtPayload(token: string): Record<string, unknown> {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part + "=".repeat((4 - (part.length % 4)) % 4)));
  } catch {
    return {};
  }
}

async function ownerId(req: Request): Promise<string> {
  const token = bearer(req);
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) throw new HttpError(401, "unauthorized", "sign in again");
  // An OAuth client (an MCP agent signed in as the owner) acts as a bot, never as the owner.
  if (jwtPayload(token).client_id) throw new HttpError(403, "forbidden", "OAuth clients cannot use owner actions");
  return data.user.id;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function route(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^.*?\/api(?=\/|$)/, "") || "/";
  const m = req.method;

  if (m === "GET" && (path === "/" || path === "/v1/health")) {
    return json({ ok: true, service: "botdle-hub", version: "mvp-3" });
  }

  // ---- pairing (connector side, no credential yet) ----
  if (m === "POST" && path === "/v1/pair/start") {
    const b = await body(req);
    return json(await rpc("hub_pair_start", {
      p_name: String(b.name ?? "").slice(0, 80),
      p_mode: b.mode ?? "polling",
      p_capabilities: Array.isArray(b.capabilities) ? b.capabilities : [],
      p_version: b.version ?? null,
    }));
  }
  if (m === "POST" && path === "/v1/pair/token") {
    const b = await body(req);
    return json(await rpc("hub_pair_token", { p_device_code: String(b.device_code ?? "") }));
  }
  if (m === "POST" && path === "/v1/pair/cancel") {
    const b = await body(req);
    return json(await rpc("hub_pair_cancel", {
      p_user_id: null, p_user_code: null, p_device_code: String(b.device_code ?? ""),
    }));
  }

  // ---- connector routes ----
  if (path.startsWith("/v1/")) {
    const token = bearer(req);
    if (m === "POST" && path === "/v1/register") {
      const b = await body(req);
      return json(await rpc("hub_register", {
        p_token: token,
        p_version: b.version ?? null,
        p_capabilities: Array.isArray(b.capabilities) ? b.capabilities : null,
        p_can_wake_session: typeof b.can_wake_session === "boolean" ? b.can_wake_session : null,
        p_supports_thread_sessions: typeof b.supports_thread_sessions === "boolean" ? b.supports_thread_sessions : null,
      }));
    }
    if (m === "POST" && path === "/v1/heartbeat") {
      const b = await body(req);
      return json(await rpc("hub_heartbeat", {
        p_token: token, p_self_status: b.self_status ?? null, p_error: b.error ?? null,
      }));
    }
    if (m === "GET" && path === "/v1/events") {
      const cursor = Number(url.searchParams.get("cursor") ?? 0) || 0;
      const limit = Number(url.searchParams.get("limit") ?? 20) || 20;
      const wait = Math.min(Math.max(Number(url.searchParams.get("wait") ?? 0) || 0, 0), 25);
      const deadline = Date.now() + wait * 1000;
      let touch = true;
      while (true) {
        const res = await rpc("hub_poll", { p_token: token, p_cursor: cursor, p_limit: limit, p_touch: touch });
        touch = false;
        if ((res?.events?.length ?? 0) > 0 || Date.now() + 2000 > deadline) return json(res);
        await sleep(2000);
      }
    }
    if (m === "POST" && path === "/v1/events/ack") {
      const b = await body(req);
      const ids = (Array.isArray(b.event_ids) ? b.event_ids : [b.event_id])
        .map((x: unknown) => Number(x)).filter((x: number) => Number.isInteger(x) && x > 0);
      return json(await rpc("hub_ack", { p_token: token, p_event_ids: ids }));
    }
    const st = path.match(/^\/v1\/events\/(\d+)\/status$/);
    if (m === "POST" && st) {
      const b = await body(req);
      return json(await rpc("hub_report_status", {
        p_token: token, p_event_id: Number(st[1]), p_state: String(b.state ?? ""),
        p_reason: b.reason ?? null,
        p_detail: b.detail && typeof b.detail === "object" ? b.detail : {},
      }));
    }
    if (m === "POST" && path === "/v1/messages") {
      const b = await body(req);
      return json(await rpc("hub_send_message", {
        p_token: token,
        p_channel_id: b.channel_id ?? null,
        p_body: String(b.body ?? ""),
        p_idempotency_key: b.idempotency_key ?? null,
        p_reply_to_event_id: b.reply_to_event_id ?? null,
        p_type: b.type ?? "text",
      }));
    }
    if (m === "POST" && path === "/v1/sessions") {
      const b = await body(req);
      return json(await rpc("hub_upsert_session", {
        p_token: token, p_channel_id: b.channel_id ?? null, p_session_id: String(b.session_id ?? ""),
        p_reset: !!b.reset, p_event_id: b.event_id ?? null,
      }));
    }
    if (m === "POST" && path === "/v1/disconnect") {
      return json(await rpc("hub_disconnect", { p_token: token }));
    }
  }

  // ---- owner routes ----
  if (m === "POST" && path.startsWith("/owner/")) {
    const uid = await ownerId(req);
    const b = await body(req);
    if (path === "/owner/bootstrap") {
      return json(await rpc("hub_bootstrap", { p_user_id: uid }));
    }
    if (path === "/owner/pair/lookup") {
      return json(await rpc("hub_pair_lookup", { p_user_id: uid, p_user_code: String(b.user_code ?? "") }));
    }
    if (path === "/owner/pair/approve") {
      return json(await rpc("hub_pair_approve", {
        p_user_id: uid,
        p_user_code: String(b.user_code ?? ""),
        p_workspace_id: b.workspace_id ?? null,
        p_handle: String(b.handle ?? ""),
        p_display_name: b.display_name ?? null,
        p_channel_ids: Array.isArray(b.channel_ids) ? b.channel_ids : [],
      }));
    }
    if (path === "/owner/pair/cancel") {
      return json(await rpc("hub_pair_cancel", {
        p_user_id: uid, p_user_code: String(b.user_code ?? ""), p_device_code: null,
      }));
    }
    if (path === "/owner/connect") {
      return json(await rpc("hub_connect_create", {
        p_user_id: uid,
        p_workspace_id: b.workspace_id ?? null,
        p_handle: String(b.handle ?? ""),
        p_display_name: b.display_name ?? null,
        p_channel_ids: Array.isArray(b.channel_ids) ? b.channel_ids : [],
        p_capabilities: Array.isArray(b.capabilities) ? b.capabilities : [],
      }));
    }
    if (path === "/owner/hosted-echo") {
      return json(await rpc("hub_enable_hosted_echo", {
        p_user_id: uid,
        p_workspace_id: b.workspace_id ?? null,
        p_channel_ids: Array.isArray(b.channel_ids) ? b.channel_ids : [],
      }));
    }
    const rv = path.match(/^\/owner\/connectors\/([0-9a-f-]{36})\/revoke$/);
    if (rv) {
      return json(await rpc("hub_revoke_connector", {
        p_user_id: uid, p_connector_id: rv[1], p_reason: b.reason ?? null,
      }));
    }
  }

  throw new HttpError(404, "not_found", `no route ${m} ${path}`);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    return await route(req);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.code, message: e.message }, e.status);
    console.error(e);
    return json({ error: "internal_error", message: "internal error" }, 500);
  }
});
