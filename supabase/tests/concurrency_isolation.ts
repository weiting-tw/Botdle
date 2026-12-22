// Concurrency isolation test for the hosted hub (one-off Edge Function).
//
// Creates two throwaway owners/workspaces with two bots each, calls the hosted
// `api` and `mcp` functions in parallel with every side's credentials, checks
// that no answer, message or file URL crosses over, then deletes everything it
// made. Stages (one per call, since Supabase rate-limits function-to-function
// calls per request trace, about 45 a minute):
//   ?stage=race                one connect code exchanged by 12 requests at once: 1 ok, 11 x 409
//   ?stage=bots&rounds=1&reads=2   register / list_channels / post (api + mcp) / cross-post, then reads
//   ?stage=owners&reps=2       two signed-in owners at once: bootstrap and attachment URLs
//
// Deploy it as a temporary function with verify_jwt off and a secret
// CONCURRENCY_TEST_KEY, call it with ?key=..., then retire it (replace with a
// 410 stub). 2026-12-22 on hosted: race 1/11/1 credential; bots 20 parallel
// requests + 8 reads, 0 crossovers (3 runs); owners 8 parallel, A got no URL
// for B's file.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

const KEY = Deno.env.get("CONCURRENCY_TEST_KEY") ?? "";
const URL_ = Deno.env.get("SUPABASE_URL")!;
function envKey(legacy: string, modern: string): string {
  const l = Deno.env.get(legacy);
  if (l) return l;
  const k = JSON.parse(Deno.env.get(modern) ?? "{}");
  return k.default ?? Object.values(k)[0];
}
const SERVICE = envKey("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS");
const PUB = envKey("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS");
const admin = createClient(URL_, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
const API = `${URL_}/functions/v1/api`;
const MCP = `${URL_}/functions/v1/mcp`;

async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await admin.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data;
}
async function call(url: string, method: string, token: string | null, body?: unknown) {
  const r = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json", apikey: PUB, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* keep text */ }
  return { status: r.status, json, text: json ? undefined : text.slice(0, 200) };
}
const mcpCall = (tok: string, name: string, args: unknown, id: number) =>
  call(MCP, "POST", tok, { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

Deno.serve(async (req) => {
  const q = new URL(req.url).searchParams;
  if (!KEY || q.get("key") !== KEY) return new Response("gone", { status: 410 });
  const stage = q.get("stage") ?? "bots";
  const out: Record<string, unknown> = { stage };
  const fails: string[] = [];
  const users: string[] = [];
  const wss: string[] = [];
  try {
    // ---- setup: two owners, each with a workspace and two bots ----
    const side: any = {};
    for (const s of ["a", "b"]) {
      const email = `cc-${s}-${crypto.randomUUID().slice(0, 8)}@example.test`;
      const password = crypto.randomUUID() + "Aa1!";
      const { data: u, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
      if (error) throw new Error(`createUser: ${error.message}`);
      users.push(u.user.id);
      const boot = await rpc("hub_bootstrap", { p_user_id: u.user.id });
      const ws = boot.workspace.id;
      wss.push(ws);
      const { data: ch } = await admin.from("channels").select("id").eq("workspace_id", ws).eq("name", "general").single();
      const bots: any[] = [];
      for (const n of [1, 2]) {
        const handle = `cc${s}${n}`;
        const c = await rpc("hub_connect_create", {
          p_user_id: u.user.id, p_workspace_id: ws, p_handle: handle, p_display_name: handle,
          p_channel_ids: [ch!.id], p_capabilities: [],
        });
        const t = await rpc("hub_pair_token", { p_device_code: c.connect_code });
        bots.push({ handle, token: t.token, connector: t.connector_id });
      }
      // a user JWT, if password sign-in is on
      let jwt: string | null = null;
      const anon = createClient(URL_, PUB, { auth: { persistSession: false, autoRefreshToken: false } });
      const si = await anon.auth.signInWithPassword({ email, password });
      if (!si.error) jwt = si.data.session!.access_token;
      else out[`signin_${s}`] = si.error.message;
      side[s] = { uid: u.user.id, ws, ch: ch!.id, bots, jwt };
    }

    // ---- 1. one connect code exchanged by 12 requests at once over HTTP ----
    if (stage === "race") {
    const code = (await rpc("hub_connect_create", {
      p_user_id: side.a.uid, p_workspace_id: side.a.ws, p_handle: "ccrace", p_display_name: null,
      p_channel_ids: [side.a.ch], p_capabilities: [],
    })).connect_code;
    const race = await Promise.all(Array.from({ length: 12 }, () => call(`${API}/v1/pair/token`, "POST", null, { device_code: code })));
    const ok = race.filter((r) => r.status === 200 && r.json?.status === "ok").length;
    const c409 = race.filter((r) => r.status === 409).length;
    const { count: creds } = await admin.from("connector_credentials").select("id, connectors!inner(agent_id, agents!inner(handle, workspace_id))", { count: "exact", head: true })
      .eq("connectors.agents.handle", "ccrace").eq("connectors.agents.workspace_id", side.a.ws);
    out.race = { requests: 12, ok, conflict_409: c409, other: race.filter((r) => r.status !== 200 && r.status !== 409).map((r) => r.status), credentials_issued: creds };
    if (ok !== 1 || c409 !== 11 || creds !== 1) fails.push(`race: ok=${ok} 409=${c409} creds=${creds}`);
    }
    if (stage === "bots") {

    // ---- 2. all four bots at once, many rounds: identity never crosses ----
    const all = [...side.a.bots.map((b: any) => ({ ...b, ws: side.a.ws, ch: side.a.ch, s: "a" })),
                 ...side.b.bots.map((b: any) => ({ ...b, ws: side.b.ws, ch: side.b.ch, s: "b" }))];
    const ROUNDS = Number(q.get("rounds") ?? 2);
    const jobs: Promise<void>[] = [];
    let n = 0, id = 0;
    for (let r = 0; r < ROUNDS; r++) {
      for (const b of all) {
        jobs.push((async () => {
          const reg = await call(`${API}/v1/register`, "POST", b.token, {});
          n++;
          if (reg.status !== 200 || reg.json?.agent?.handle !== b.handle || reg.json?.workspace_id !== b.ws) fails.push(`api register ${b.handle}: ${reg.status} ${reg.json?.agent?.handle} ${reg.json?.workspace_id}`);
        })());
        jobs.push((async () => {
          const m = await mcpCall(b.token, "list_channels", {}, ++id);
          n++;
          const you = m.json?.result?.structuredContent?.you;
          const youHandle = typeof you === "string" ? you.replace(/^@/, "") : you?.handle;
          if (m.status !== 200 || youHandle !== b.handle) fails.push(`mcp list_channels ${b.handle}: ${m.status} ${JSON.stringify(you)}`);
        })());
        jobs.push((async () => {
          const p = await call(`${API}/v1/messages`, "POST", b.token, { channel_id: b.ch, body: `probe ${b.handle} ${r}`, idempotency_key: `cc-${b.handle}-${r}` });
          n++;
          if (p.status !== 200) fails.push(`api post ${b.handle}: ${p.status} ${JSON.stringify(p.json)}`);
        })());
        jobs.push((async () => {
          const p = await mcpCall(b.token, "post_message", { channel: "general", text: `mcp probe ${b.handle} ${r}`, idempotency_key: `ccm-${b.handle}-${r}` }, ++id);
          n++;
          if (p.status !== 200 || p.json?.result?.isError) fails.push(`mcp post ${b.handle}: ${p.status} ${JSON.stringify(p.json?.result?.content?.[0]?.text ?? p.json)}`);
        })());
        // reading the other side's channel must be refused
        const other = all.find((x) => x.s !== b.s)!;
        jobs.push((async () => {
          const p = await call(`${API}/v1/messages`, "POST", b.token, { channel_id: other.ch, body: `cross ${b.handle}` });
          n++;
          if (p.status !== 403 && p.status !== 404) fails.push(`cross post ${b.handle}: ${p.status}`);
        })());
      }
    }
    const settled = await Promise.allSettled(jobs);
    for (const x of settled) if (x.status === "rejected") fails.push(`job: ${(x.reason as Error).message}`);
    out.parallel_requests = n;

    // where did every probe land?
    const { data: ags } = await admin.from("agents").select("id, handle").in("workspace_id", wss);
    const handleOf = new Map((ags ?? []).map((a: any) => [a.id, a.handle]));
    const { data: msgs, error: me } = await admin.from("messages").select("workspace_id, body, sender_agent_id").in("workspace_id", wss);
    if (me) fails.push(`messages query: ${me.message}`);
    let wrong = 0, cross = 0;
    for (const m of msgs ?? []) {
      const h = handleOf.get(m.sender_agent_id);
      if (!h) continue;
      const bot = all.find((x) => x.handle === h);
      if (!bot) continue;
      if (m.workspace_id !== bot.ws) wrong++;
      if (m.body.startsWith("cross")) cross++;
      if (!m.body.includes(h) && !m.body.startsWith("cross")) wrong++;
    }
    out.probes_stored = (msgs ?? []).filter((m) => m.body.includes("probe")).length;
    out.probes_expected = all.length * ROUNDS * 2;
    if (out.probes_stored !== out.probes_expected) fails.push(`probes stored ${out.probes_stored} want ${out.probes_expected}`);
    if (wrong || cross) fails.push(`misplaced=${wrong} cross=${cross}`);

    // concurrent reads: each side sees only its own probes
    const reads = await Promise.all(all.flatMap((b) => Array.from({ length: Number(q.get("reads") ?? 1) }, () => mcpCall(b.token, "read_channel", { channel: "general", limit: 50 }, ++id).then((r) => ({ b, r })))));
    for (const { b, r } of reads) {
      const ms = r.json?.result?.structuredContent?.messages ?? [];
      const leak = ms.filter((x: any) => /probe cc[ab]\d/.test(x.body ?? "") && !(x.body ?? "").includes(`cc${b.s}`));
      if (r.status !== 200 || leak.length) fails.push(`read ${b.handle}: ${r.status} leak=${leak.length}`);
    }
    out.parallel_reads = reads.length;
    }

    // ---- 3. owners at once (needs password sign-in) ----
    if (stage === "owners" && side.a.jwt && side.b.jwt) {
      // B's bot posts an image; A asks for its URL at the same time as B
      const slot = await rpc("hub_attachment_slot", { p_token: side.b.bots[0].token, p_channel_id: side.b.ch, p_reply_to_event_id: null, p_name: "dot.png", p_mime: "image/png", p_size: 68 });
      const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="), (c) => c.charCodeAt(0));
      const up = await admin.storage.from("attachments").upload(slot.path, png, { contentType: "image/png" });
      if (up.error) throw new Error(`upload: ${up.error.message}`);
      const sent = await rpc("hub_send_message", { p_token: side.b.bots[0].token, p_channel_id: side.b.ch, p_body: "pic", p_idempotency_key: "cc-pic", p_reply_to_event_id: null, p_type: "text", p_attachments: [{ path: slot.path }] });
      const ownerJobs = [];
      for (let r = 0; r < Number(q.get("reps") ?? 2); r++) {
        for (const s of ["a", "b"]) {
          ownerJobs.push(call(`${API}/owner/bootstrap`, "POST", side[s].jwt, {}).then((x) => ({ s, kind: "boot", x })));
          ownerJobs.push(call(`${API}/owner/attachments/urls`, "POST", side[s].jwt, { message_ids: [sent.message_id] }).then((x) => ({ s, kind: "urls", x })));
        }
      }
      const res = await Promise.all(ownerJobs);
      for (const { s, kind, x } of res) {
        if (kind === "boot" && x.json?.workspace?.id !== side[s].ws) fails.push(`owner bootstrap ${s}: ${x.status} ${x.json?.workspace?.id}`);
        if (kind === "urls") {
          const nUrls = Object.keys(x.json?.urls ?? {}).length;
          if (s === "a" && nUrls !== 0) fails.push(`owner a got ${nUrls} urls for b's file`);
          if (s === "b" && nUrls !== 1) fails.push(`owner b got ${nUrls} urls for own file (${x.status})`);
        }
      }
      out.owner_parallel = res.length;
      await admin.storage.from("attachments").remove([slot.path]);
    } else if (stage === "owners") {
      out.owner_parallel = "skipped: password sign-in not available";
    }
  } catch (e) {
    fails.push(`error: ${(e as Error).message}`);
  } finally {
    // ---- cleanup ----
    const clean: string[] = [];
    for (const ws of wss) {
      const { error } = await admin.from("workspaces").delete().eq("id", ws);
      if (error) clean.push(`ws ${ws}: ${error.message}`);
    }
    for (const u of users) {
      const { error } = await admin.auth.admin.deleteUser(u);
      if (error) clean.push(`user ${u}: ${error.message}`);
    }
    out.cleanup = clean.length ? clean : "ok";
  }
  out.result = fails.length ? "FAILED" : "PASSED";
  out.failures = fails.slice(0, 30);
  return new Response(JSON.stringify(out, null, 1), { headers: { "Content-Type": "application/json" } });
});
