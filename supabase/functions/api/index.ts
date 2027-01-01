// Botdle hub API (Supabase Edge Function `api`, deployed with verify_jwt off:
// every route checks its own credential).
//
//   Connector routes (Authorization: Bearer <connector token>)
//     POST /api/v1/pair/start            {name, mode?, capabilities?, version?}   no auth
//     POST /api/v1/pair/token            {device_code}                            no auth
//     POST /api/v1/pair/cancel           {device_code}                            no auth
//     POST /api/v1/invites/look          {code}         who invites                       no auth, the code is what counts
//     POST /api/v1/invites/open          {code, email}  opens an account for the address  the same
//     POST /api/v1/register              {version?, capabilities?, can_wake_session?, supports_thread_sessions?}
//     POST /api/v1/heartbeat             {self_status?, error?}
//     GET  /api/v1/events?cursor=&limit=&wait=   lease events (long-poll up to 25 s)
//     POST /api/v1/events/ack            {event_ids: [..]}
//     POST /api/v1/events/:id/status     {state: accepted|processing|failed|read, reason?, detail?}
//     POST /api/v1/messages              {body, reply_to_event_id? | channel_id?, idempotency_key?, type?, attachments?, due_at?, goal?, done_when?}
//                                        in a 🔒 channel `e2e` in place of `body`
//                                        due_at, goal, done_when: of a task_request; task_listed false in the answer: it was
//                                        sent, but the task list is full
//     POST /api/v1/approvals             {text, channel_id? | reply_to_event_id?, approver_ids?, expires_at?, idempotency_key?}
//                                        ask a person to approve something; the answer comes as an event
//     GET  /api/v1/approvals/:id         how a request of this bot stands
//     POST /api/v1/approvals/:id/cancel  take it back
//     GET  /api/v1/tasks?channel_id=     tasks nobody has yet, and this bot's own, in the channels it can read
//     POST /api/v1/tasks/:id/claim       take one; 409 task_taken with the handle of the bot that has it
//     POST /api/v1/tasks/:id/report      {state: progress|blocked|review, text?, waiting_on?}  how it stands; waiting_on, of
//                                        a blocked one: a bot's handle or a person's user id
//     POST /api/v1/attachments           {name, mime, size, channel_id? | reply_to_event_id?}  upload slot
//     POST /api/v1/events/:id/attachments  {message_ids?}  fresh download URLs for an event's message, and
//                                        for those other messages that came with it
//     POST /api/v1/sessions              {channel_id, session_id, reset?, event_id?}
//     POST /api/v1/e2e/key               {device, enc, sig}  the bot's public keys for 🔒 channels
//     GET  /api/v1/e2e/grants            ?channel_id=&after=  the signed rosters of a 🔒 channel
//     POST /api/v1/disconnect
//   A connector gets its events from the database itself (rpc/connector_sync),
//   not through here: /v1/register tells it how. /v1/events, /v1/events/ack and
//   /v1/heartbeat are for those from before that.
//
//   Owner routes (Authorization: Bearer <Supabase Auth access token>)
//     POST /api/owner/bootstrap          {lang?}
//     POST /api/owner/pair/lookup        {user_code}
//     POST /api/owner/pair/approve       {user_code, workspace_id, handle, display_name?, channel_ids}
//     POST /api/owner/pair/cancel        {user_code}
//     POST /api/owner/connectors/:id/revoke  {reason?}
//     POST /api/owner/agents/:id/delete  delete a bot that is revoked or never connected
//     POST /api/owner/agents/:id/human-only  {human_only}  workspace owner only: wake it only on a person's direct @mention
//     POST /api/owner/agents/:id/name    {name}  bot owner, workspace owner/admin: the name shown; the handle stays
//     POST /api/owner/agents/:id/face    {face}  the same people: the parts of its built-in face; empty gives it its own back
//     POST /api/owner/me/name            {workspace_id, name}  your own name in a workspace; empty takes it away
//     POST /api/owner/agents/:id/duty    {duty}  bot owner only: what the bot is there for, in a few words
//     POST /api/owner/channels/:id/bots/:agent_id/duty  {duty}  workspace owner/admin: the same, for one channel
//     POST /api/owner/channels/:id/brief  {goal, scope, done_when, notes, version?}  workspace owner/admin: what the channel is for
//     POST /api/owner/channels/:id/archive  {archived: true|false}  who manages the channel: only reading is left in it, or back
//     POST /api/owner/channels/:id/delete   {name}  a workspace owner or admin: gone for good; name: the channel's, exactly
//     POST /api/owner/agents/:id/permissions {layer, action, allowed, channel_id?}  what the bot may do in Botdle; create_channels takes mode (off|ask|allow) for allowed
//                                        layer bot_owner (the bot's owner) or workspace (an owner or admin of it)
//     POST /api/owner/tasks/:assignment_id/reassign  {agent_id, due_at?}  give an unfinished task to another bot
//     POST /api/owner/tasks              {message_id, title, goal_id?, agent_id?, due_at?}  make a message a task;
//                                        409 task_limit: the list is full; for the owner with limit and plan
//     POST /api/owner/tasks/:id/edit     {title?, goal_id?}     goal_id null: in no goal
//     POST /api/owner/tasks/:id/give     {agent_id, note?, due_at?}  to a bot, or from one bot to another
//     POST /api/owner/tasks/:id/decide   {decision: done|return, note?}  only a person ends a task
//     POST /api/owner/tasks/:id/delete   {}  off the list for good; its message and the answers stay
//     POST /api/owner/goals              {channel_id, name, goal_id?}  a new goal, or another name for one
//     POST /api/owner/approvals          {channel_id, text, approver_ids?, expires_at?, idempotency_key?}  a person asks
//     POST /api/owner/approvals/:id      how a request stands
//     POST /api/owner/approvals/:id/decide  {decision: approved|rejected, note?}  workspace owner/admin, or someone it names
//     POST /api/owner/approvals/:id/cancel  who asked takes it back
//     POST /api/owner/agents/:id/resume  let a bot go on that was paused for sending too much
//     POST /api/owner/agents/:id/icon    {} what the plan allows; {image: base64 of a 256 x 256 webp or png} a picture
//                                        of their own for the bot; {image: null} back to the built-in face
//     POST /api/owner/push/subscribe     {endpoint, p256dh, auth, vapid_key, origin, lang}  notifications on this device
//     POST /api/owner/push/unsubscribe   {endpoint}
//     POST /api/owner/push/settings      {hide_names}           notifications say only that there is a message
//     POST /api/owner/push/mute          {channel_id, muted}    none from this channel
//     POST /api/owner/push/test          {endpoint}             one notification, now
//     POST /api/owner/plan               plan, bot messages and connection units used ({enforced: false} while limits are off)
//     POST /api/owner/plan/choose        {agent_ids: [bot ids to keep] | null}  null takes the choice back
//     POST /api/owner/plan/trial         {}                     start the trial, once
//     POST /api/owner/plan/leave         {leave}                back to the default plan when the introductory price ends, or stay
//     POST /api/owner/invites/redeem     {code?}  without: the one that opened this account
//     POST /api/owner/invites/create     {kind: free|trial, count?, label?, max_uses?, valid_days?}  only the person in invite_settings.admin_user_id
//     POST /api/owner/invites/list
//     POST /api/owner/invites/mine       how many codes the person can still give away ({enabled: false} while that is off)
//     POST /api/owner/invites/mine/create   makes one of them
//     POST /api/owner/invites/mine/:id/take-back   an unused one
//     POST /api/owner/invites/revoke     {ids | label, reason}
//     POST /api/owner/hosted-echo        {workspace_id, channel_ids}  add the built-in echo bot
//     POST /api/owner/connect            {workspace_id, handle, display_name?, channel_ids, capabilities?}
//                                        create a bot and a one-time connect code (botdle.py connect <code>)
//     POST /api/owner/attachments        {channel_id, name, mime, size}  upload slot for a signed-in person
//     POST /api/owner/icons/urls         {paths}  download URLs for bots' own pictures in R2 the person may see
//     POST /api/owner/attachments/urls   {message_ids}  download URLs for messages the person can read
//     POST /api/owner/summary            {enabled}: is there "看重點" on this hub (it needs a key, see summary.ts)
//     POST /api/owner/messages/:id/summary  {lang: zh-Hant|en}  the main point of a long message the person can read,
//                                        {summary}: made by an AI service the first time, kept after that
//     POST /api/owner/members/:user_id/role    {workspace_id, role}  make a member admin or member
//     POST /api/owner/members/:user_id/remove  {workspace_id}  remove a member, or leave
//     POST /api/owner/members/:user_id/channels  {workspace_id, channel_ids}  workspace owner/admin: the channels a member is in
//     POST /api/owner/agents/:id/audience  {audience: owner|members}  bot owner: whom the bot listens to
//     POST /api/owner/workspaces/own     {lang?}  your own workspace, made if you have none
//     POST /api/owner/workspaces/create  {name, request_id}  one more of your own; the same request_id again: the same one
//     POST /api/owner/workspaces/rename  {workspace_id, name}  workspace owner only
//     POST /api/owner/mcp/workspaces     {client_id | authorization_id}  where an AI assistant may get its bot: your workspaces,
//                                        the one chosen earlier, the bot it uses now, and the one it left in each
//     POST /api/owner/mcp/workspace      {client_id, workspace_id}  choose it, before you allow the assistant; owner/admin there. Its next
//                                        sign-in moves it; the bot it had stays for when you choose that one again
//     POST /api/owner/workspace-invites/create  {workspace_id, role?, channel_ids, max_uses?, valid_days?}  workspace owner/admin
//     POST /api/owner/workspace-invites/list    {workspace_id}
//     POST /api/owner/workspace-invites/:id/revoke
//     POST /api/owner/workspace-invites/look    {token}  what a link invites to
//     POST /api/owner/workspace-invites/accept  {token}  join
//
//   Internal (Authorization: Bearer <key in Vault>, called by the database)
//     POST /api/internal/attachments/sweep   delete files over 24 h old that are on no message
//     POST /api/internal/files/move          {to: r2|supabase}  copy files to the other place, see private.files_move()
//     POST /api/internal/push/send           send the notifications that are due, see push.ts
//     POST /api/internal/push/keys           make the hub's key pair for them, once
//   Links to files Botdle encrypts, made here and by the mcp function (the signature is the permission)
//     GET, PUT /api/files/<bucket>/<path>?e=&s=
//     GET ...&direct     {url, key, mime, size}  for the web page: the ciphertext's address in R2 and this one file's key
//
// Attachments: files go to the private Storage bucket `attachments` through
// signed upload URLs; nothing reaches the bucket directly. SQL checks the
// channel, type and size before a slot is given, and again (trigger on
// messages) when a message names the file. Download URLs are signed here, only
// for attachments read from messages the caller may read. With a file key in use
// (functions/_shared/files.ts) new files are encrypted here and kept in Cloudflare
// R2, and links lead back to this function; the rules are the same.
//
// All logic lives in SQL functions (public.hub_*) that only service_role can
// execute. This function holds the service role key; it never leaves here.

import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { direct, hubFiles, NoFiles, ready } from "../_shared/files.ts";
import { move } from "../_shared/move.ts";
import { BadIcon, ICON_MAX, readIcon } from "./icon.ts";
import { makeKeys, owner as ownerPush, PushError, sendDue } from "./push.ts";
import { isLang, NoSummary, PERSON_LIMIT, settings, summarize, WORKSPACE_LIMIT } from "./summary.ts";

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
function publishableKey(): string {
  const legacy = Deno.env.get("SUPABASE_ANON_KEY");
  if (legacy) return legacy;
  const keys = Deno.env.get("SUPABASE_PUBLISHABLE_KEYS");
  if (keys) {
    const parsed = JSON.parse(keys);
    return parsed.default ?? Object.values(parsed)[0];
  }
  throw new Error("no publishable key in environment");
}
// Where a connector asks for its events, with the key to get past the gateway.
// The key is public (it is in the web page); the bot's own token is checked in SQL.
function sync() {
  try {
    return { path: "/rest/v1/rpc/connector_sync", apikey: publishableKey() };
  } catch (e) {
    console.error(e); // connectors then go on with /v1/events
  }
}
// A client that acts as the signed-in person, so RLS decides what they may do.
function asUser(token: string) {
  return createClient(SUPABASE_URL, publishableKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

const BUCKET = "attachments";
const ICONS = "bot-icons";
const API = `${SUPABASE_URL}/functions/v1/api`;
const URL_TTL = 3600; // seconds a download URL works
const UPLOAD_TTL = 7200; // Storage's fixed lifetime of a signed upload URL

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
};

class HttpError extends Error {
  // more: fields of the answer besides `error` and `message`.
  constructor(public status: number, public code: string, message: string, public more: Record<string, unknown> = {}) {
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
  "23514": [400, "bad_request"], // a text over its limit
  "22003": [400, "bad_request"], // a number too large for its column
  "55000": [409, "conflict"],
  "54000": [429, "rate_limited"],
};

function sqlError(fn: string, error: { code?: string; message: string }): HttpError {
  const mapped = SQLSTATE_TO_HTTP[error.code ?? ""];
  if (mapped) {
    if (/violates check constraint/.test(error.message)) return new HttpError(400, "bad_request", "value too long, or not one that fits");
    // Two bots went for one task: the later one is told who has it.
    const taken = error.message.match(/^task_taken: .*?@([\w-]+)/);
    // The task list is full: how many the plan has room for, which only the workspace's owner is told.
    const full = error.message.match(/^task_limit: at most (\d+) .*?, on the plan (.+)$/);
    return new HttpError(mapped[0], mapped[1], error.message,
      taken ? { handle: taken[1] } : full ? { limit: Number(full[1]), plan: full[2] } : {});
  }
  console.error(fn, error);
  return new HttpError(500, "internal_error", "internal error");
}

async function rpc(fn: string, args: Record<string, unknown>, session?: string | null, client?: string | null) {
  const call = admin.rpc(fn, args);
  // Which version of the connector asks: SQL can refuse old ones (private.connector_too_old).
  if (client && /^botdle-py\/[\d.]{1,30}$/.test(client)) call.setHeader("X-Botdle-Client", client);
  // Which run of a connector asks. SQL reads it from the request's headers.
  if (session) call.setHeader("X-Botdle-Session", session);
  const { data, error } = await call;
  if (error) throw sqlError(fn, error);
  return data;
}
const rpcOf = (client: string | null) =>
  (fn: string, args: Record<string, unknown>, session?: string | null) => rpc(fn, args, session, client);
// The same for push.ts. Of an error without a name only its code is logged: Postgres quotes the row in it, and with it
// a device's push address and keys.
async function pushRpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await admin.rpc(fn, args);
  if (!error) return data;
  if (SQLSTATE_TO_HTTP[error.code ?? ""]) throw sqlError(fn, error);
  console.error(fn, error.code);
  throw new HttpError(500, "internal_error", "internal error");
}
const files = hubFiles(rpc, API, serviceKey());

// A signed upload URL for a slot that SQL has checked.
async function uploadSlot(slot: Record<string, any>) {
  const link = await files.slot(BUCKET, slot as any, UPLOAD_TTL);
  const { data, error } = link ? { data: { signedUrl: link, token: undefined }, error: null } : await admin.storage.from(BUCKET).createSignedUploadUrl(slot.path);
  if (error || !data) {
    console.error("createSignedUploadUrl", error);
    throw new HttpError(500, "internal_error", "could not prepare the upload");
  }
  return {
    path: slot.path,
    upload_url: data.signedUrl,
    token: data.token, // only for Supabase Storage
    method: "PUT",
    headers: { "Content-Type": slot.mime },
    expires_in: UPLOAD_TTL,
    max_size: slot.max_size,
    // Send this in `attachments` of POST /v1/messages once the upload is done.
    attachment: { path: slot.path, name: slot.name, mime: slot.mime, size: slot.size },
  };
}

// A bot's own picture, or null for the built-in face. Small enough to come with
// the request; read here before anything is stored.
async function setIcon(who: { p_user_id: string; p_agent_id: string }, image: unknown) {
  const store = admin.storage.from(ICONS);
  let path: string | null = null;
  if (image !== null) {
    let icon;
    try {
      if (typeof image !== "string" || image.length > Math.ceil(ICON_MAX / 3) * 4) throw new BadIcon("icon_big: the picture is too large");
      let raw: string;
      try {
        raw = atob(image);
      } catch {
        throw new BadIcon("icon_bad: image must be base64");
      }
      icon = readIcon(Uint8Array.from(raw, (c) => c.charCodeAt(0)));
    } catch (e) {
      if (e instanceof BadIcon) throw new HttpError(400, "bad_request", e.message);
      throw e;
    }
    path = await rpc("hub_icon_slot", { ...who, p_mime: icon.mime }) as string;
    // The name is never used again, so browsers may keep the file for a year.
    const { error } = await files.store(ICONS, path, icon.mime, icon.bytes) ? { error: null } : await store.upload(path, icon.bytes, { contentType: icon.mime, cacheControl: "31536000" });
    if (error) {
      console.error("icon upload", error);
      throw new HttpError(500, "internal_error", "could not store the picture");
    }
  }
  // What stays behind when a delete fails is found by the hourly clean-up.
  const drop = async (p: string) => {
    const { error } = await store.remove([p]);
    if (error) console.error("icon delete", error);
    await files.remove(ICONS, [p]).catch((e) => console.error("icon delete, R2", e));
  };
  let res;
  try {
    res = await rpc("hub_set_icon", { ...who, p_path: path });
  } catch (e) {
    if (path) await drop(path);
    throw e;
  }
  if (res.old) await drop(res.old);
  return { agent_id: res.agent_id, icon: res.icon };
}

// The main point of a long message. SQL decides who may have it and counts it.
const NO_SUMMARY: Record<string, [number, string, string]> = {
  used_up: [429, "rate_limited", "the hub's AI service is used up for today"],
  timeout: [504, "upstream_timeout", "the AI service did not answer in time"],
  refused: [502, "upstream_error", "the AI service refused"],
  unusable: [502, "upstream_error", "the AI service gave no usable answer"],
};
async function summaryOf(p_user_id: string, p_message_id: string, lang: unknown) {
  const to = settings((name) => Deno.env.get(name));
  if (!to) throw new HttpError(404, "not_found", "summary_off: not set up on this hub");
  if (!isLang(lang)) throw new HttpError(400, "bad_request", "lang must be zh-Hant or en");
  const which = { p_user_id, p_message_id, p_lang: lang };
  const open = await rpc("hub_summary_open", { ...which, p_person_limit: PERSON_LIMIT, p_workspace_limit: WORKSPACE_LIMIT });
  if (open.summary) return { summary: open.summary };
  let made;
  try {
    made = await summarize(to, open.text, lang);
  } catch (e) {
    if (!(e instanceof NoSummary)) throw e;
    console.error("summary", e.why, e.message); // never the text
    const [status, code, words] = NO_SUMMARY[e.why];
    throw new HttpError(status, code, `summary_${e.why}: ${words}`);
  }
  return await rpc("hub_summary_save", { ...which, p_digest: open.digest, p_summary: made.text });
}

// An ISO 8601 time with a time zone, or null when left out.
function dueAt(v: unknown, key = "due_at"): string | null {
  if (v == null) return null;
  if (typeof v !== "string" || !/^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(v) || Number.isNaN(Date.parse(v))) {
    throw new HttpError(400, "bad_request", `${key} must be an ISO 8601 time with a time zone`);
  }
  return new Date(v).toISOString();
}

function wholeNumber(v: unknown, name: string): number | null {
  if (v == null) return null;
  if (!Number.isInteger(v)) throw new HttpError(400, "bad_request", `${name} must be a whole number`);
  return v as number;
}

// A text, or null when left out.
function text(b: Record<string, unknown>, key: string): string | null {
  const v = b[key];
  if (v != null && typeof v !== "string") throw new HttpError(400, "bad_request", `${key} must be text`);
  return v ?? null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuid(v: unknown, name: string): string {
  if (typeof v !== "string" || !UUID.test(v)) throw new HttpError(400, "bad_request", `${name} must be an id`);
  return v;
}

// An id, or null when left out.
function maybeUuid(v: unknown, name: string): string | null {
  return v == null ? null : uuid(v, name);
}

function uuidList(v: unknown, name: string): string[] {
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && UUID.test(x))) {
    throw new HttpError(400, "bad_request", `${name} must be a list of ids`);
  }
  return v;
}

// What a new approval request says, whoever asks.
function approvalRequest(b: Record<string, unknown>) {
  const ids = b.approver_ids ?? [];
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string" && UUID.test(x))) {
    throw new HttpError(400, "bad_request", "approver_ids must be a list of user ids");
  }
  if (b.channel_id != null && !UUID.test(String(b.channel_id))) {
    throw new HttpError(400, "bad_request", "channel_id must be a channel's id");
  }
  return {
    p_channel_id: b.channel_id ?? null, p_text: text(b, "text"), p_approver_ids: ids,
    p_expires_at: dueAt(b.expires_at, "expires_at"), p_idempotency_key: text(b, "idempotency_key"),
  };
}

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

// Why a code was not taken. SQL answers instead of raising, so that the attempt
// stays on record; the web page finds its own words by "invite_<status>".
const INVITE_REFUSED: Record<string, [number, string, string]> = {
  rate_limited: [429, "rate_limited", "too many tries, wait 10 minutes"],
  invalid: [404, "not_found", "no such invite code"],
  revoked: [409, "conflict", "this invite code was taken back"],
  expired: [409, "conflict", "this invite code has expired"],
  used_up: [409, "conflict", "this invite code was already used"],
  already_redeemed: [409, "conflict", "you already used an invite code"],
  trial_used: [409, "conflict", "this email address already had a trial"],
  no_email: [409, "conflict", "a trial needs a confirmed email address"],
  already_on_plan: [409, "conflict", "your account is already on a plan"],
  off: [403, "forbidden", "this invite code does not open accounts"],
  too_many: [429, "rate_limited", "this invite code was used with 3 email addresses already"],
  full: [429, "rate_limited", "no more accounts are opened today, try again tomorrow"],
};
function invited(res: { status: string }) {
  const no = INVITE_REFUSED[res.status];
  if (no) throw new HttpError(no[0], no[1], `invite_${res.status}: ${no[2]}`);
  return res;
}

// Opens the account of someone who got a person's invite code. Sign-up is closed in Auth,
// so this is the one way in without somebody adding the account by hand, and SQL says yes
// or no before anything is made. No password, and no session: whoever it is still has to
// get the sign-in mail at that address. The answer is the same when there is an account.
async function openAccount(code: string, email: string) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new HttpError(400, "bad_request", "invite_email: that is no email address");
  }
  const ask = async () => invited(await rpc("hub_invite_open", { p_code: code, p_email: email })) as { status: string; opening?: string };
  const { opening } = await ask();
  if (!opening) return { status: "ok" };
  // Confirmed, or Auth takes the first sign-in mail for a sign-up and refuses it. The account
  // says itself that a code made it: the call after this one may never arrive.
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true, app_metadata: { invite_opening: opening } });
  await rpc("hub_invite_opened", { p_opening: opening, p_user_id: data?.user?.id ?? null });
  if (error) {
    if (error.code === "validation_failed" || error.code === "email_address_invalid") {
      throw new HttpError(400, "bad_request", "invite_email: that is no email address");
    }
    // Another request for the same address may have been first. Then there is an account, which is all that was asked.
    const again = await ask();
    if (again.opening) {
      await rpc("hub_invite_opened", { p_opening: again.opening, p_user_id: null });
      console.error("createUser", error.status, error.code); // its message may quote the address
      throw new HttpError(500, "internal_error", "could not open the account");
    }
  }
  return { status: "ok" };
}

// The same for a link into someone's workspace: "join_<status>", not "invite_",
// which the web page reads as an invite code. already_member is an answer.
const JOIN_REFUSED: Record<string, [number, string, string]> = {
  rate_limited: [429, "rate_limited", "too many tries, wait 10 minutes"],
  invalid: [404, "not_found", "no such invite link"],
  revoked: [409, "conflict", "this invite link was taken back"],
  expired: [409, "conflict", "this invite link has expired"],
  used_up: [409, "conflict", "this invite link was already used"],
  left: [409, "conflict", "you left this workspace after the link was made; ask for a new one"],
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function route(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^.*?\/api(?=\/|$)/, "") || "/";
  const m = req.method;

  if (m === "GET" && (path === "/" || path === "/v1/health")) {
    return json({ ok: true, service: "botdle-hub", version: "mvp-4" });
  }

  // ---- files Botdle encrypts: the signature in the link is the permission ----
  if (path.startsWith("/files/")) return await files.serve(req, path.slice(7), cors);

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

  // ---- an invite code, before there is an account (no credential yet) ----
  if (m === "POST" && (path === "/v1/invites/look" || path === "/v1/invites/open")) {
    const b = await body(req);
    const code = String(b.code ?? "").slice(0, 200);
    if (path.endsWith("/look")) return json(invited(await rpc("hub_invite_look", { p_code: code })));
    return json(await openAccount(code, String(b.email ?? "").trim().toLowerCase()));
  }

  // ---- connector routes ----
  if (path.startsWith("/v1/")) {
    const token = bearer(req);
    const rpc = rpcOf(req.headers.get("user-agent")); // for every route below
    if (m === "POST" && path === "/v1/register") {
      const b = await body(req);
      const res = await rpc("hub_register", {
        p_token: token,
        p_version: b.version ?? null,
        p_capabilities: Array.isArray(b.capabilities) ? b.capabilities : null,
        p_can_wake_session: typeof b.can_wake_session === "boolean" ? b.can_wake_session : null,
        p_supports_thread_sessions: typeof b.supports_thread_sessions === "boolean" ? b.supports_thread_sessions : null,
      });
      return json({ ...res, sync: sync() });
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
        const res = await rpc("hub_poll", { p_token: token, p_cursor: cursor, p_limit: limit, p_touch: touch },
          req.headers.get("x-botdle-session"));
        touch = false;
        if ((res?.events?.length ?? 0) > 0 || Date.now() + 2000 > deadline) {
          await withAttachments((res?.events ?? []).flatMap((ev: any) => [ev?.message, ev?.message?.reply_to, ...(ev?.recent ?? [])]));
          return json(res);
        }
        await sleep(2000);
      }
    }
    if (m === "POST" && path === "/v1/events/ack") {
      const b = await body(req);
      const ids = (Array.isArray(b.event_ids) ? b.event_ids : [b.event_id])
        .map((x: unknown) => Number(x)).filter((x: number) => Number.isInteger(x) && x > 0);
      return json(await rpc("hub_ack", { p_token: token, p_event_ids: ids }));
    }
    const ea = path.match(/^\/v1\/events\/(\d+)\/attachments$/);
    if (m === "POST" && ea) {
      const { message_ids: ids } = await body(req);
      const res = await rpc("hub_event_attachments", { p_token: token, p_event_id: Number(ea[1]) });
      if (Array.isArray(ids)) {
        res.files = await rpc("hub_event_files", {
          p_token: token, p_event_id: Number(ea[1]),
          p_message_ids: ids.map(String).filter((x) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x)),
        });
      }
      await signAttachments([res.attachments, ...Object.values(res.files ?? {})]);
      return json(res);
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
      if (b.attachments != null && !Array.isArray(b.attachments)) {
        throw new HttpError(400, "bad_request", "attachments must be a list of {path, name, mime, size}");
      }
      const due = dueAt(b.due_at);
      const goal = text(b, "goal"), doneWhen = text(b, "done_when");
      const isTask = due !== null || goal !== null || doneWhen !== null;
      if (isTask && b.type !== "task_request") {
        throw new HttpError(400, "bad_request", "due_at, goal and done_when are only for type task_request");
      }
      if (isTask) {
        return json(await rpc("hub_send_task", {
          p_token: token,
          p_channel_id: b.channel_id ?? null,
          p_body: String(b.body ?? ""),
          p_idempotency_key: b.idempotency_key ?? null,
          p_reply_to_event_id: b.reply_to_event_id ?? null,
          p_attachments: b.attachments ?? [],
          p_due_at: due,
          p_goal: goal,
          p_done_when: doneWhen,
        }));
      }
      return json(await rpc("hub_send_message", {
        p_token: token,
        p_channel_id: b.channel_id ?? null,
        p_body: String(b.body ?? ""),
        p_idempotency_key: b.idempotency_key ?? null,
        p_reply_to_event_id: b.reply_to_event_id ?? null,
        p_type: b.type ?? "text",
        p_attachments: b.attachments ?? [],
        // Only with one, so that a database from before 🔒 channels still takes the call.
        ...(b.e2e == null ? {} : { p_e2e: b.e2e }),
      }));
    }
    // 🔒 channels: the hub checks and keeps what it is given here, and can read none of it.
    if (m === "POST" && path === "/v1/e2e/key") {
      const b = await body(req);
      if (!UUID.test(String(b.device))) throw new HttpError(400, "bad_request", "device must be a uuid");
      return json(await rpc("hub_e2e_key", {
        p_token: token, p_device: b.device, p_enc: text(b, "enc"), p_sig: text(b, "sig"),
      }));
    }
    if (m === "GET" && path === "/v1/e2e/grants") {
      const channel = url.searchParams.get("channel_id") ?? "", after = Number(url.searchParams.get("after") ?? 0);
      if (!UUID.test(channel) || !Number.isInteger(after) || after < 0 || after > 2 ** 31 - 1) {
        throw new HttpError(400, "bad_request", "channel_id must be a uuid and after an epoch");
      }
      return json(await rpc("hub_e2e_grants", { p_token: token, p_channel_id: channel, p_after_epoch: after }));
    }
    if (m === "POST" && path === "/v1/approvals") {
      const b = await body(req);
      const event = b.reply_to_event_id ?? null;
      if (event !== null && !Number.isSafeInteger(event)) {
        throw new HttpError(400, "bad_request", "reply_to_event_id must be a number");
      }
      return json(await rpc("hub_request_approval", {
        ...approvalRequest(b), p_token: token, p_user_id: null, p_reply_to_event_id: event,
      }));
    }
    const ap = path.match(/^\/v1\/approvals\/([0-9a-f-]{36})(\/cancel)?$/);
    if (ap && UUID.test(ap[1]) && m === (ap[2] ? "POST" : "GET")) {
      return json(await rpc(ap[2] ? "hub_cancel_approval" : "hub_approval", {
        p_token: token, p_user_id: null, p_approval_id: ap[1],
      }));
    }
    if (m === "GET" && path === "/v1/tasks") {
      return json(await rpc("hub_task_list", {
        p_token: token, p_channel_id: maybeUuid(url.searchParams.get("channel_id"), "channel_id"),
      }));
    }
    const tk = path.match(/^\/v1\/tasks\/([^/]+)\/(claim|report)$/);
    if (m === "POST" && tk) {
      const b = await body(req);
      const task = { p_token: token, p_task_id: uuid(tk[1], "task id") };
      if (tk[2] === "claim") return json(await rpc("hub_task_claim", task));
      return json(await rpc("hub_task_report", {
        ...task, p_state: text(b, "state"), p_text: text(b, "text"), p_waiting_on: text(b, "waiting_on"),
      }));
    }
    if (m === "POST" && path === "/v1/attachments") {
      const b = await body(req);
      return json(await uploadSlot(await rpc("hub_attachment_slot", {
        p_token: token,
        p_channel_id: b.channel_id ?? null,
        p_reply_to_event_id: b.reply_to_event_id ?? null,
        p_name: String(b.name ?? ""),
        p_mime: String(b.mime ?? ""),
        p_size: Number(b.size) || null,
      })));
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

  // ---- internal ----
  if (m === "POST" && path === "/internal/attachments/sweep") {
    let deleted = 0;
    for (const [bucket, orphans] of [[BUCKET, "hub_attachment_orphans"], [ICONS, "hub_icon_orphans"]]) {
      const paths: string[] = await rpc(orphans, { p_key: bearer(req) });
      if (!paths.length) continue;
      const { data, error } = await admin.storage.from(bucket).remove(paths);
      if (error) {
        console.error("attachment sweep", error);
        throw new HttpError(500, "internal_error", "could not delete the files");
      }
      deleted += data.length;
    }
    if (ready()) {
      const orphans: { bucket: string; path: string }[] = await rpc("hub_file_orphans", { p_key: bearer(req) });
      for (const bucket of [BUCKET, ICONS]) await files.remove(bucket, orphans.filter((o) => o.bucket === bucket).map((o) => o.path));
      deleted += orphans.length;
    }
    return json({ deleted });
  }
  if (m === "POST" && path === "/internal/files/move") {
    return json(await move(admin, rpc, bearer(req), (await body(req)).to));
  }
  if (m === "POST" && path === "/internal/push/send") {
    const key = bearer(req);
    const again = async () => {
      const r = await fetch(`${SUPABASE_URL}/functions/v1/api/internal/push/send`, { method: "POST", headers: { Authorization: `Bearer ${key}` } });
      await r.body?.cancel();
      if (!r.ok) throw new Error(`push: http_${r.status}`);
    };
    // @ts-ignore EdgeRuntime is there where this runs; Deno's own types don't know it.
    return json(await sendDue(pushRpc, key, (work) => EdgeRuntime.waitUntil(work), again));
  }
  if (m === "POST" && path === "/internal/push/keys") return json(await makeKeys(pushRpc, bearer(req)));

  // ---- owner routes ----
  if (m === "POST" && path.startsWith("/owner/")) {
    const uid = await ownerId(req);
    const b = await body(req);
    // The page's language, for the name of a workspace made here. Never an error.
    const lang = typeof b.lang === "string" && /^[a-z]{2}(-[A-Za-z]{2,4})?$/.test(b.lang) ? b.lang : null;
    if (path === "/owner/bootstrap") {
      return json(await rpc("hub_bootstrap", { p_user_id: uid, p_lang: lang }));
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
    if (path === "/owner/attachments") {
      const { data, error } = await asUser(bearer(req)).rpc("attachment_slot_for_me", {
        p_channel_id: b.channel_id ?? null,
        p_name: String(b.name ?? ""),
        p_mime: String(b.mime ?? ""),
        p_size: Number(b.size) || null,
      });
      if (error) throw sqlError("attachment_slot_for_me", error);
      return json(await uploadSlot(data));
    }
    if (path === "/owner/icons/urls") {
      const paths = (Array.isArray(b.paths) ? b.paths : []).map(String).slice(0, 100);
      const { data, error } = await asUser(bearer(req)).rpc("icon_files_for_me", { p_paths: paths });
      if (error) throw sqlError("icon_files_for_me", error);
      return json({ urls: Object.fromEntries(await downloadUrls(ICONS, data ?? [])), expires_in: URL_TTL });
    }
    if (path === "/owner/attachments/urls") {
      const ids = (Array.isArray(b.message_ids) ? b.message_ids : [])
        .map(String).filter((x: string) => /^[0-9a-f-]{36}$/.test(x)).slice(0, 200);
      const urls: Record<string, string> = {};
      if (ids.length) {
        // Read as the person: RLS returns only messages they can see.
        const { data, error } = await asUser(bearer(req)).from("messages")
          .select("id, workspace_id, channel_id, attachments").in("id", ids);
        if (error) throw sqlError("messages", error);
        const lists = (data ?? []).map((row: any) => {
          const prefix = `${row.workspace_id}/${row.channel_id}/`;
          return (Array.isArray(row.attachments) ? row.attachments : [])
            .filter((a: any) => typeof a?.path === "string" && a.path.startsWith(prefix));
        });
        await signAttachments(lists);
        for (const l of lists) for (const a of l) if (a.url) urls[a.path] = a.url;
      }
      return json({ urls, expires_in: URL_TTL, direct: direct() });
    }
    if (path === "/owner/hosted-echo") {
      return json(await rpc("hub_enable_hosted_echo", {
        p_user_id: uid,
        p_workspace_id: b.workspace_id ?? null,
        p_channel_ids: Array.isArray(b.channel_ids) ? b.channel_ids : [],
      }));
    }
    const del = path.match(/^\/owner\/agents\/([0-9a-f-]{36})\/delete$/);
    if (del) {
      return json(await rpc("hub_delete_agent", { p_user_id: uid, p_agent_id: del[1] }));
    }
    const ho = path.match(/^\/owner\/agents\/([0-9a-f-]{36})\/human-only$/);
    if (ho) {
      return json(await rpc("hub_set_human_only", {
        p_user_id: uid, p_agent_id: ho[1],
        p_human_only: typeof b.human_only === "boolean" ? b.human_only : null,
      }));
    }
    const rs = path.match(/^\/owner\/agents\/([0-9a-f-]{36})\/resume$/);
    if (rs) {
      return json(await rpc("hub_resume_agent", { p_user_id: uid, p_agent_id: rs[1] }));
    }
    const pu = path.match(/^\/owner\/push\/([a-z]+)$/);
    if (pu) return json(await ownerPush(pushRpc, pu[1], uid, jwtPayload(bearer(req)).session_id, b));
    if (path === "/owner/plan") {
      return json(await rpc("hub_plan_status", { p_user_id: uid }));
    }
    if (path === "/owner/plan/choose") {
      const ids = b.agent_ids;
      if (ids !== null && !(Array.isArray(ids) && ids.every((x) => /^[0-9a-f-]{36}$/.test(String(x))))) {
        throw new HttpError(400, "bad_request", "agent_ids must be a list of bot ids, or null");
      }
      return json(await rpc("hub_plan_choose", { p_user_id: uid, p_agent_ids: ids }));
    }
    if (path === "/owner/plan/trial") {
      return json(await rpc("hub_plan_trial", { p_user_id: uid }));
    }
    if (path === "/owner/plan/leave") {
      if (typeof b.leave !== "boolean") throw new HttpError(400, "bad_request", "leave must be true or false");
      return json(await rpc("hub_plan_leave", { p_user_id: uid, p_leave: b.leave }));
    }
    if (path === "/owner/invites/mine" || path === "/owner/invites/mine/create") {
      return json(await rpc("hub_invite_mine", { p_user_id: uid, p_create: path.endsWith("/create") }));
    }
    const tb = path.match(/^\/owner\/invites\/mine\/([0-9a-f-]{36})\/take-back$/);
    if (tb) {
      return json(await rpc("hub_invite_take_back", { p_user_id: uid, p_id: uuid(tb[1], "id") }));
    }
    if (path === "/owner/invites/redeem") {
      // Without a code: the one that opened this account, if one did ("none" if not).
      const p_code = b.code === undefined ? null : String(b.code ?? "").slice(0, 200);
      return json(invited(await rpc("hub_invite_redeem", { p_user_id: uid, p_code })));
    }
    if (path === "/owner/invites/create") {
      return json(await rpc("hub_invite_create", {
        p_user_id: uid, p_kind: String(b.kind ?? ""), p_count: wholeNumber(b.count, "count"), p_label: b.label ?? null,
        p_max_uses: wholeNumber(b.max_uses, "max_uses"), p_valid_days: wholeNumber(b.valid_days, "valid_days"),
      }));
    }
    if (path === "/owner/invites/list") {
      return json(await rpc("hub_invite_list", { p_user_id: uid }));
    }
    if (path === "/owner/invites/revoke") {
      const ids = Array.isArray(b.ids) ? b.ids.map(String) : [];
      if (!ids.every((x: string) => /^[0-9a-f-]{36}$/.test(x))) {
        throw new HttpError(400, "bad_request", "ids must be a list of invite code ids");
      }
      return json(await rpc("hub_invite_revoke", {
        p_user_id: uid, p_ids: ids, p_label: b.label ?? null, p_reason: b.reason ?? null,
      }));
    }
    const ic = path.match(/^\/owner\/agents\/([0-9a-f-]{36})\/icon$/);
    if (ic) {
      const who = { p_user_id: uid, p_agent_id: ic[1] };
      return json(b.image === undefined ? await rpc("hub_icon_state", who) : await setIcon(who, b.image));
    }
    const nm = path.match(/^\/owner\/agents\/([0-9a-f-]{36})\/name$/);
    if (nm) {
      return json(await rpc("hub_rename_agent", { p_user_id: uid, p_agent_id: nm[1], p_name: text(b, "name") }));
    }
    const fc = path.match(/^\/owner\/agents\/([0-9a-f-]{36})\/face$/);
    if (fc) {
      return json(await rpc("hub_set_agent_face", { p_user_id: uid, p_agent_id: fc[1], p_face: text(b, "face") }));
    }
    if (path === "/owner/me/name") {
      return json(await rpc("hub_set_member_name", {
        p_user_id: uid, p_workspace_id: b.workspace_id ?? null, p_name: text(b, "name"),
      }));
    }
    const du = path.match(/^\/owner\/(?:channels\/([0-9a-f-]{36})\/bots|agents)\/([0-9a-f-]{36})\/duty$/);
    if (du) {
      return json(await rpc("hub_set_bot_duty", {
        p_user_id: uid, p_agent_id: du[2], p_channel_id: du[1] ?? null, p_duty: text(b, "duty"),
      }));
    }
    const br = path.match(/^\/owner\/channels\/([0-9a-f-]{36})\/brief$/);
    if (br) {
      const { version, ...brief } = b;
      if (version != null && !Number.isInteger(version)) {
        throw new HttpError(400, "bad_request", "version must be the number of the brief you changed");
      }
      return json(await rpc("hub_set_channel_brief", {
        p_user_id: uid, p_channel_id: br[1], p_brief: brief, p_version: version ?? null,
      }));
    }
    const cd = path.match(/^\/owner\/channels\/([0-9a-f-]{36})\/(archive|delete)$/);
    if (cd && UUID.test(cd[1])) {
      if (cd[2] === "delete") {
        return json(await rpc("hub_delete_channel", { p_user_id: uid, p_channel_id: cd[1], p_name: text(b, "name") }));
      }
      if (typeof b.archived !== "boolean") throw new HttpError(400, "bad_request", "archived must be true or false");
      return json(await rpc("hub_archive_channel", { p_user_id: uid, p_channel_id: cd[1], p_archived: b.archived }));
    }
    const pm = path.match(/^\/owner\/agents\/([0-9a-f-]{36})\/permissions$/);
    if (pm) {
      if (b.channel_id != null && !/^[0-9a-f-]{36}$/.test(String(b.channel_id))) {
        throw new HttpError(400, "bad_request", "channel_id must be a channel's id");
      }
      return json(await rpc("hub_set_bot_permission", {
        p_user_id: uid, p_agent_id: pm[1], p_layer: String(b.layer ?? ""), p_channel_id: b.channel_id ?? null,
        p_action: String(b.action ?? ""), p_allowed: typeof b.allowed === "boolean" ? b.allowed : null,
        ...(typeof b.mode === "string" ? { p_mode: b.mode } : {}), // of create_channels
      }));
    }
    const ta = path.match(/^\/owner\/tasks\/(\d{1,18})\/reassign$/);
    if (ta) {
      if (!/^[0-9a-f-]{36}$/.test(String(b.agent_id ?? ""))) {
        throw new HttpError(400, "bad_request", "agent_id must be a bot's id");
      }
      return json(await rpc("hub_reassign_task", {
        p_user_id: uid, p_assignment_id: Number(ta[1]), p_agent_id: b.agent_id, p_due_at: dueAt(b.due_at),
      }));
    }
    if (path === "/owner/tasks") {
      return json(await rpc("hub_task_add", {
        p_user_id: uid, p_message_id: uuid(b.message_id, "message_id"), p_title: text(b, "title"),
        p_goal_id: maybeUuid(b.goal_id, "goal_id"), p_agent_id: maybeUuid(b.agent_id, "agent_id"), p_due_at: dueAt(b.due_at),
      }));
    }
    const tk = path.match(/^\/owner\/tasks\/([^/]+)\/(edit|give|decide|delete)$/);
    if (tk) {
      const task = { p_user_id: uid, p_task_id: uuid(tk[1], "task id") };
      if (tk[2] === "edit") {
        return json(await rpc("hub_task_edit", {
          ...task, p_title: text(b, "title"), p_goal_id: maybeUuid(b.goal_id, "goal_id"), p_clear_goal: b.goal_id === null,
        }));
      }
      if (tk[2] === "give") {
        return json(await rpc("hub_task_give", {
          ...task, p_agent_id: uuid(b.agent_id, "agent_id"), p_note: text(b, "note"), p_due_at: dueAt(b.due_at),
        }));
      }
      if (tk[2] === "delete") return json(await rpc("hub_task_delete", task));
      return json(await rpc("hub_task_decide", { ...task, p_decision: text(b, "decision"), p_note: text(b, "note") }));
    }
    if (path === "/owner/goals") {
      return json(await rpc("hub_goal_save", {
        p_user_id: uid, p_channel_id: uuid(b.channel_id, "channel_id"), p_goal_id: maybeUuid(b.goal_id, "goal_id"), p_name: text(b, "name"),
      }));
    }
    if (path === "/owner/approvals") {
      return json(await rpc("hub_request_approval", {
        ...approvalRequest(b), p_token: null, p_user_id: uid, p_reply_to_event_id: null,
      }));
    }
    const ap = path.match(/^\/owner\/approvals\/([0-9a-f-]{36})(?:\/(decide|cancel))?$/);
    if (ap && UUID.test(ap[1])) {
      if (ap[2] === "decide") {
        return json(await rpc("hub_decide_approval", {
          p_user_id: uid, p_approval_id: ap[1], p_decision: text(b, "decision"), p_note: text(b, "note"),
        }));
      }
      return json(await rpc(ap[2] ? "hub_cancel_approval" : "hub_approval", {
        p_token: null, p_user_id: uid, p_approval_id: ap[1],
      }));
    }
    const rv = path.match(/^\/owner\/connectors\/([0-9a-f-]{36})\/revoke$/);
    if (rv) {
      return json(await rpc("hub_revoke_connector", {
        p_user_id: uid, p_connector_id: rv[1], p_reason: b.reason ?? null,
      }));
    }
    const mr = path.match(/^\/owner\/members\/([0-9a-f-]{36})\/role$/);
    if (mr) {
      return json(await rpc("hub_set_member_role", {
        p_user_id: uid, p_workspace_id: b.workspace_id ?? null, p_member_id: mr[1], p_role: b.role ?? null,
      }));
    }
    const mx = path.match(/^\/owner\/members\/([0-9a-f-]{36})\/remove$/);
    if (mx) {
      return json(await rpc("hub_remove_member", {
        p_user_id: uid, p_workspace_id: b.workspace_id ?? null, p_member_id: mx[1],
      }));
    }
    // A missing workspace_id goes on as null: SQL answers 403, as on the routes above.
    const workspaceId = () => b.workspace_id == null ? null : uuid(b.workspace_id, "workspace_id");
    const mc = path.match(/^\/owner\/members\/([^/]+)\/channels$/);
    if (mc) {
      return json(await rpc("hub_set_member_channels", {
        p_user_id: uid, p_workspace_id: workspaceId(), p_member_id: uuid(mc[1], "user_id"),
        p_channel_ids: uuidList(b.channel_ids, "channel_ids"),
      }));
    }
    const au = path.match(/^\/owner\/agents\/([^/]+)\/audience$/);
    if (au) {
      return json(await rpc("hub_set_bot_audience", {
        p_user_id: uid, p_agent_id: uuid(au[1], "agent id"), p_audience: text(b, "audience"),
      }));
    }
    if (path === "/owner/summary") return json({ enabled: !!settings((name) => Deno.env.get(name)) });
    const sm = path.match(/^\/owner\/messages\/([^/]+)\/summary$/);
    if (sm) return json(await summaryOf(uid, uuid(sm[1], "message id"), b.lang));
    if (path === "/owner/workspaces/own") {
      return json(await rpc("hub_own_workspace", { p_user_id: uid, p_lang: lang }));
    }
    if (path === "/owner/workspaces/create") {
      return json(await rpc("hub_create_workspace", {
        p_user_id: uid, p_name: text(b, "name"), p_request_id: uuid(b.request_id, "request_id"),
      }));
    }
    if (path === "/owner/workspaces/rename") {
      return json(await rpc("hub_rename_workspace", {
        p_user_id: uid, p_workspace_id: workspaceId(), p_name: text(b, "name"),
      }));
    }
    if (path === "/owner/mcp/workspaces") {
      return json(await rpc("hub_mcp_workspaces", b.client_id != null
        ? { p_user_id: uid, p_client_id: uuid(b.client_id, "client_id") }
        : { p_user_id: uid, p_client_id: null, p_authorization_id: text(b, "authorization_id") }));
    }
    if (path === "/owner/mcp/workspace") {
      return json(await rpc("hub_mcp_choose_workspace", {
        p_user_id: uid, p_client_id: uuid(b.client_id, "client_id"), p_workspace_id: workspaceId(),
      }));
    }
    if (path === "/owner/workspace-invites/create") {
      return json(await rpc("hub_workspace_invite_create", {
        p_user_id: uid, p_workspace_id: workspaceId(), p_role: text(b, "role"),
        p_channel_ids: uuidList(b.channel_ids, "channel_ids"),
        p_max_uses: wholeNumber(b.max_uses, "max_uses"), p_valid_days: wholeNumber(b.valid_days, "valid_days"),
      }));
    }
    if (path === "/owner/workspace-invites/list") {
      return json(await rpc("hub_workspace_invite_list", { p_user_id: uid, p_workspace_id: workspaceId() }));
    }
    const wr = path.match(/^\/owner\/workspace-invites\/([^/]+)\/revoke$/);
    if (wr) {
      return json(await rpc("hub_workspace_invite_revoke", { p_user_id: uid, p_invite_id: uuid(wr[1], "invite id") }));
    }
    if (path === "/owner/workspace-invites/look" || path === "/owner/workspace-invites/accept") {
      // Anything that can't be a token is looked up as "", so it is refused and counted like any wrong one.
      const token = text(b, "token") ?? "";
      const res = await rpc(path.endsWith("/look") ? "hub_workspace_invite_look" : "hub_workspace_invite_accept", {
        p_user_id: uid, p_token: /^[\w-]{1,200}$/.test(token) ? token : "",
      });
      const no = JOIN_REFUSED[res.status];
      if (no) throw new HttpError(no[0], no[1], `join_${res.status}: ${no[2]}`);
      return json(res);
    }
  }

  throw new HttpError(404, "not_found", `no route ${m} ${path}`);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    return await route(req);
  } catch (e) {
    if (e instanceof HttpError) return json({ ...e.more, error: e.code, message: e.message }, e.status);
    if (e instanceof PushError) return json({ error: e.code, message: e.message }, e.status);
    console.error(e);
    if (e instanceof NoFiles) return json({ error: "files_off", message: e.message }, 503);
    return json({ error: "internal_error", message: "internal error" }, 500);
  }
});
