// The pages in a real browser, with the real supabase-js, PDF.js and Content-Security-Policy.
// What the CSP refuses shows only in a browser's console, so this walks through everything and watches it.
//   cd web/tests && npm install playwright && npx playwright install && node browser.mjs [chromium|firefox|webkit]
// Nothing leaves this computer: the project of config.js is answered from the sample data here, any other
// address is refused and fails the test, and what gets past that ends at a proxy that lets nothing through.
// Set SHOTS to a directory to keep pictures of the page.
// The site served is a copy as published (scripts/publish-web.mjs): the pages at the top, everything else under v81/.
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as playwright from "playwright";
import { CHECK_HOSTS, standIn } from "./turnstile.mjs";
import { site, server, origin, home, png, check, results, until } from "./site.mjs";
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "../config.js";
import zhHant from "../locales/zh-Hant.js";
import en from "../locales/en.js";
import * as e2e from "../e2e/e2e.js";

const engine = process.argv[2] ?? "chromium";
const ONLY = process.env.ONLY; // part of a name: only the parts that have it
// 1/3: the first of every three parts, 2/3: the second. With ONLY, of those that it leaves. The run on GitHub needs three computers: a slow one takes a third longer.
const PART = process.env.PART || "1/1", [mine, of] = /^[1-9]\d*\/[1-9]\d*$/.test(PART) ? PART.split("/").map(Number) : [];
if (!(mine <= of)) { console.error(`PART is not one share of all, such as 1/2: ${PART}`); process.exit(1); }
const built = mkdtempSync(join(tmpdir(), "botdle-web-"));
execFileSync(process.execPath, [fileURLToPath(new URL("../../scripts/publish-web.mjs", import.meta.url)), "build", built, "81"], { stdio: "inherit" });
site.root = built;
const asked = []; // every request of the run: parts empty site.seen
site.answer = (path, req, res) => {
  // The publisher looking at the site: under /pushed/ what gh-pages holds now, elsewhere nothing has arrived yet.
  if (/^\/(pushed|nowhere)\//.test(path)) {
    let body; try { if (path.startsWith("/pushed/")) body = readFileSync(join(site.pushed(), path.slice(8))); } catch { /* not there */ }
    res.writeHead(body ? 200 : 404).end(body);
    return true;
  }
  if ([built, site.policies, site.www].includes(site.root)) asked.push(req.url);
  return false;
};
const tried = []; // the hosts a browser asked the proxy for
const proxy = createServer((req, res) => { tried.push(new URL(req.url).host); res.writeHead(502).end(); });
proxy.on("connect", (req, socket) => { tried.push(req.url); socket.on("error", () => {}); socket.end("HTTP/1.1 502 no\r\n\r\n"); });
await new Promise((ok) => proxy.listen(0, "127.0.0.1", ok));

// ---- sample files ----
function wav() { // half a second of a tone
  const b = Buffer.alloc(4044, 128); b.write("RIFF"); b.writeUInt32LE(4036, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write("data", 36); b.writeUInt32LE(4000, 40);
  for (let i = 44; i < b.length; i++) b[i] = 128 + 60 * Math.sin(i / 3);
  return b;
}
// Chinese in a font that is not in the file (needs a character map), Helvetica and Symbol (PDF.js brings its own), and a red JPEG 2000 picture (WebAssembly).
function pdf() {
  const text = "BT /F1 24 Tf 20 110 Td <4E2D6587> Tj ET BT /F2 24 Tf 20 70 Td (Hello) Tj ET BT /F3 24 Tf 20 30 Td (abc) Tj ET q 60 0 0 60 130 20 cm /I Do Q";
  const jp2 = Buffer.from("AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAAEAAAABAAAwcHAAAAAAAPY29scgEAAAAAABAAAACnanAyY/9P/1EALwAAAAAAEAAAABAAAAAAAAAAAAAAABAAAAAQAAAAAAAAAAAAAwcBAQcBAQcBAf9SAAwAAAABAQEEBAAB/1wAB0BASEhQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAALAAB/5PPpDARUFSjblKA33hwFABcr4b2+AAAAADCQj+AgID/2Q==", "base64").toString("latin1");
  const parts = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 150]/Contents 4 0 R/Resources<</Font<</F1 5 0 R/F2 7 0 R/F3 8 0 R>>/XObject<</I 9 0 R>>>>>>", `<</Length ${text.length}>>stream\n${text}\nendstream`,
    "<</Type/Font/Subtype/Type0/BaseFont/MSung-Light/Encoding/UniCNS-UCS2-H/DescendantFonts[6 0 R]>>",
    "<</Type/Font/Subtype/CIDFontType0/BaseFont/MSung-Light/CIDSystemInfo<</Registry(Adobe)/Ordering(CNS1)/Supplement 0>>/DW 1000/FontDescriptor 10 0 R>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>", "<</Type/Font/Subtype/Type1/BaseFont/Symbol>>",
    `<</Type/XObject/Subtype/Image/Width 16/Height 16/Filter/JPXDecode/Length ${jp2.length}>>stream\n${jp2}\nendstream`,
    "<</Type/FontDescriptor/FontName/MSung-Light/Flags 4/FontBBox[0 -200 1000 900]/ItalicAngle 0/Ascent 800/Descent -200/CapHeight 700/StemV 80>>"];
  return Buffer.from(`%PDF-1.4\n${parts.map((p, i) => `${i + 1} 0 obj${p}\nendobj\n`).join("")}trailer<</Root 1 0 R>>`, "latin1");
}
const office = (ext) => readFileSync(new URL(`fixtures/sample.${ext}`, import.meta.url));
const OFFICE = "application/octet-stream";
const FILES = Object.fromEntries([
  ["photo.png", "image/png", png(640, 400)], ["second.png", "image/png", png(300, 500)], ["tone.wav", "audio/wav", wav()],
  ["film.webm", "video/webm", Buffer.from("GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAASsEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggEiTbuMU6uEHFO7a1OsggSW7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECPQAAAAAAAFlSua9euAQAAAAAAAE7XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhDuaygDgkLCBILqBIJqBAlWwhFW5gQFV7oEA7AEAAAAAAAACAAASVMNn0HNzzWPAi2PFiAAAAAAAAAABZ8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMS4wMDAwMDAwMDAAH0O2dUMZ54EAo0MTgQAAgFAWAJ0BKiAAIAAABwiFhYiZhIgCAgJ1uiTBvi/4A/rNzDOzfYH9K8oJ4T/gP4KboD/R/wB4AP8B/jH9s/wHv/9ID+kXqefwHrAf0B9ID9q/gB/Tz+7e4f/Hf49dq3yD8Ev2x6af0X/WbLkPIPxi/bH/HbwD6gf4b+I/5R5gH+N/iX+M3oA8SN+QHqQcJT/Aedh+V/k1/QOsE/Q/+qfk1/VfkB6i/9HPbHPYi95Z248pPjA2Pn8597FBoMDA/v//E40npEqerrJGjbErECf6NPDHCFcW5VFf//5zEB/oj7hV7AF7h9qW3EU0kLG9wG4JrU6ohn4uv1IqvfoQ8prpMgAfhoz7v3if6hA1bTW7I6x//8u6/S9gt6SgtaUY7rgzGfyD9kcMEccFYUa/G5v9kH/6FFfZNa1VCVMvZaHC8cit9+F9rQ2jZIX8weijKCNVl2tHEd4fuj//tMPNDDOv613RkCvVX+UQNCb5GX30tIwm5AlNMM+IdAAYpCOHLHHwJf6NzlwHGtg+ZGRzP8s6a/TNaFewSCpgcJ3mfbTmpIK3Cuvennmu7pn+sF27e6cpRkV95koHBWy9KdiZ/sBcFWyIQLN9s0d8ZF1OG7qT090r4q9D3J8SPvB4UY3MGZzEJqOkezjI9yjHFxv7FLOLTb1NbwNV19Dkd1zEStOzndj5DOjDw3dOYJoYqXLzrKUVuRpHKgefHRL8DEz+FVIh1SY6289XLj3bb3o/9h3TcP/8sKnlqiS+x2DcXJVf9lllpMfyJdKQk4cd/RYra7EXQK1fnPLobxIpi1oBJsq4IlbilSuGvJ8nWO78PLp3+lwWJKFdP/1UrVlcd9e/u5UYmTIWCS+YpOgya54g79bIghH4FLKjlMgaSlFnpZc+zikrTzS5MqzhYbgA4zO2zGlfvTHc+0f+lpSf0TTS6pVH4RL/7KJ45n/59UFdFYPJbLeL7CcwvvqlIxLGsX0YATxUd/BMMWSo85X1H3LHW1I1lwq9ct1INdJ5bivSrT+wG8arcBB0h9jNtsF2QzFP8lSOABxTu2uRu4+zgQC3iveBAfGCAXfwgQM=", "base64")],
  ["paper.pdf", "application/pdf", pdf()], ["plan.csv", "text/plain", Buffer.from("時間,地點\n09:30,科博館\n")], ["notes.txt", "text/plain", Buffer.from("第一行\n<b>not bold</b>\n")],
  ["a.docx", OFFICE, office("docx")], ["b.xlsx", OFFICE, office("xlsx")], ["c.pptx", OFFICE, office("pptx")], ["bot.png", "image/png", png(256, 256)], ["dot.png", "image/png", png(12, 12)],
].map(([name, mime, body]) => [name, { name, mime, body }]));
const pick = (...names) => names.map((name) => ({ name, mimeType: FILES[name].mime, buffer: FILES[name].body }));

// ---- the project of config.js, played here ----
const U = "11111111-1111-4111-8111-111111111111", WS = "ws1", CH = "c-general", iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const user = { id: U, aud: "authenticated", role: "authenticated", email: "demo@example.com", app_metadata: {}, user_metadata: {}, identities: [], created_at: iso(90000) };
const b64 = (x) => Buffer.from(JSON.stringify(x)).toString("base64url"), expires_at = Math.floor(Date.now() / 1000) + 3600;
const token = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: U, role: "authenticated", exp: expires_at })}.c2FtcGxl`;
const session = { access_token: token, token_type: "bearer", expires_in: 3600, expires_at, refresh_token: "sample", user };
// Where this person is signed in (devices.js): here, two more, and an assistant.
const SIGN_INS = () => ({ devices: [["s1", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", 0], ["s2", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", 7200], ["s3", null, 700000]]
  .map(([id, user_agent, ago], i) => ({ id, user_agent, signed_in_at: iso(ago + 90000), last_used_at: iso(ago), current: !i })),
  assistants: [{ session_id: "s4", name: "Claude", signed_in_at: iso(400000), last_used_at: iso(3600), connector_id: "k9", workspace_id: WS, workspace: "Home", handle: "claude" }] });
const TEXT = "排好了，**三個**都在室內，用 `make plan` 重排：\n- 上午\n  - 科博館\n    - 恐龍廳\n\n| 時間 | 地點 |\n| --- | --- |\n| 09:30 | 科博館 |";
function project() {
  const said = (id, ago, body, files = []) => ({ id, workspace_id: WS, channel_id: CH, type: "text", hop: 1, sender_kind: "agent", sender_agent_id: "a1", body, created_at: iso(ago),
    attachments: files.map((name) => ({ path: `ws1/c/${name}`, name, mime: FILES[name].mime, size: FILES[name].body.length })) });
  const bot = (id, handle, display_name, icon = null) => ({ id, handle, display_name, icon, workspace_id: WS, human_only: false, created_at: iso(40000), created_by: U });
  const conn = (id, agent_id) => ({ id, agent_id, workspace_id: WS, mode: "polling", status: "connected", self_status: "idle", capabilities: [], version: "botdle-py/0.12.0", paired_at: iso(40000), last_heartbeat_at: iso(3), last_poll_at: iso(3), observed_poll_interval_seconds: 10 });
  return { calls: [], sockets: [], hub: {}, rpc: { my_sign_ins: SIGN_INS() }, tables: { // hub, rpc: what a part answers itself, before HUB
    message_reactions: [], approvals: [],
    channels: [{ id: CH, name: "general", workspace_id: WS, hop_limit: 10, paused_at: null, daily_message_budget: null }],
    agents: [bot("a1", "scout", "Scout", "ws1/a1/bot.png"), bot("a2", "coder", "Coder")], connectors: [conn("k1", "a1"), conn("k2", "a2")],
    channel_members: ["a1", "a2"].map((agent_id) => ({ id: `g-${agent_id}`, kind: "agent", agent_id, channel_id: CH, workspace_id: WS, permission: "post" })),
    workspace_members: [{ user_id: U, workspace_id: WS, role: "owner", display_name: "小安" }],
    messages: [said("m1", 300, TEXT), said("m2", 200, "檔案", ["paper.pdf", "a.docx", "b.xlsx", "c.pptx", "plan.csv"]), said("m3", 100, "影音", ["film.webm", "tone.wav"]), said("m4", 90, "照片", ["photo.png", "second.png"])],
  } };
}
const PLAN = { enforced: true, plan: "pro", source: "manual", expires_at: null, choice: { plan: "pro", units: 10, bots: [] }, bot_messages: { used: 0, limit: 1 }, light_per_bot: 2,
  plans: [{ id: "free", name: "Free", currency: "USD", price_month: 0, bots: 3, poll_seconds: 300, bot_messages_per_month: 3000, workspaces: 1, own_icon: false }, { id: "pro", name: "Pro", currency: "USD", price_month: 5, bots: 10, poll_seconds: 60, bot_messages_per_month: 30000, workspaces: 5, own_icon: true }] };
// What the consent page asks about the agent "Sample Agent": whose bot it may be, and where. more: what is different.
const places = (names, more) => () => ({ client: { id: "client1", name: "Sample Agent" }, workspaces: names.map((name, i) => ({ id: `w${i + 1}`, name, mine: i < 2 })), chosen: null, connected: null, problem: null, ...more });
const HUB = {
  "/owner/mcp/workspaces": places(["小安的工作區"]), "/owner/mcp/workspace": (b) => ({ workspace_id: b.workspace_id }),
  "/owner/workspace-invites/list": () => ({ invites: [] }),
  "/owner/bootstrap": () => ({ workspace: { id: WS, name: "我的工作區", owner_id: U } }), "/owner/plan": () => PLAN,
  "/owner/attachments/urls": (b, p) => ({ expires_in: 3600, urls: Object.fromEntries(p.tables.messages.filter((m) => b.message_ids.includes(m.id)).flatMap((m) => m.attachments).map((a) => [a.path, `${SUPABASE_URL}/storage/v1/object/sign/attachments/${a.path}?token=sample`])) }),
  "/owner/attachments": (b) => ({ path: `ws1/c/${b.name}`, token: "uptoken", attachment: { path: `ws1/c/${b.name}`, name: b.name, mime: FILES[b.name].mime, size: b.size } }),
  "/owner/agents/a2/icon": (b, p) => b.image ? { icon: p.tables.agents[1].icon = "ws1/a2/new.png" } : { allowed: true, yours: true, stored: false },
  "/owner/agents/a2/face": (b, p) => { p.tables.agents[1].face = b.face; return { face: b.face }; },
};
function answer(p, req) { // -> [status, body, headers]
  const url = new URL(req.url()), path = url.pathname, method = req.method();
  const file = (name, headers) => { // a video or a recording is read in pieces
    const { mime, body } = FILES[name], [, from, to] = /bytes=(\d+)-(\d*)/.exec(req.headers().range ?? "") ?? [];
    const end = Math.min(Number(to || body.length), body.length - 1), all = { "Content-Type": mime, "Accept-Ranges": "bytes", ...headers };
    return from ? [206, body.subarray(Number(from), end + 1), { ...all, "Content-Range": `bytes ${from}-${end}/${body.length}` }] : [200, body, all];
  };
  if (path.startsWith("/functions/v1/api/")) { const got = { ...HUB, ...p.hub }[path.slice(17)]?.(req.postDataJSON() ?? {}, p) ?? {}; return Array.isArray(got) ? got : [200, got]; }
  if (path === "/auth/v1/otp") return [200, {}];
  if (path === "/auth/v1/settings") return [200, { passkeys_enabled: !!p.passkeys }]; // p.passkeys: the list of them, where they are on
  if (path === "/auth/v1/passkeys" && p.passkeys) return [200, p.passkeys];
  if (path === "/auth/v1/passkeys/registration/options" && p.passkeys) return [200, { challenge_id: "ch2", options: { challenge: "Y2hhbGxlbmdl", rp: { id: "127.0.0.1", name: "Botdle" }, user: { id: "dTE", name: "me", displayName: "me" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }] }, expires_at }];
  if (path === "/auth/v1/passkeys/registration/verify" && p.passkeys) { const made = { id: `made${p.passkeys.length}`, friendly_name: "Bitwarden", created_at: new Date().toISOString() }; p.passkeys = [...p.passkeys, made]; return [200, made]; }
  if (path === "/auth/v1/passkeys/authentication/options" && p.passkeys) return [200, { challenge_id: "ch1", options: { challenge: "Y2hhbGxlbmdl", rpId: "127.0.0.1", timeout: 300000, userVerification: "preferred" }, expires_at: expires_at }];
  if (path === "/auth/v1/passkeys/authentication/verify" && p.passkeys) return [200, session];
  if (path === "/auth/v1/user") return [200, user];
  if (path === "/auth/v1/verify" || path === "/auth/v1/token") return [200, session];
  if (path.startsWith("/auth/v1/oauth/authorizations/") && method === "GET") return [200, { authorization_id: "auth1", client: { id: "client1", name: "Sample Agent" }, redirect_uri: "https://agent.example/cb" }];
  if (path.startsWith("/storage/v1/object/upload/sign/")) return [200, { Key: "attachments/x" }];
  if (path.startsWith("/storage/v1/object/sign/attachments/")) return file(path.split("/").pop(), url.searchParams.has("download") && { "Content-Disposition": `attachment; filename="${url.searchParams.get("download")}"` });
  if (path === "/storage/v1/object/bot-icons/ws1/a1/bot.png") return file("bot.png");
  if (path.startsWith("/rest/v1/rpc/")) { const got = p.rpc[path.slice(13)] ?? []; return typeof got === "function" ? got(req.postDataJSON() ?? {}) : [200, got]; }
  const table = /^\/rest\/v1\/(\w+)$/.exec(path)?.[1];
  if (!table) return [404, { message: `nothing here for ${method} ${path}` }];
  const kept = (r) => [...url.searchParams].every(([k, v]) => v === "is.null" ? (r[k] ?? null) === null : v === "not.is.null" ? (r[k] ?? null) !== null : k === "thread_root_id" ? v === `eq.${r[k]}` : k === "epoch" && /^[gl]te\./.test(v) ? (v[0] === "g" ? r[k] >= v.slice(4) : r[k] <= v.slice(4)) : !(k in r) || !/^(eq|in)\./.test(v) || (v.startsWith("eq.") ? v === `eq.${r[k]}` : v.slice(4, -1).split(",").includes(String(r[k]))));
  if (table === "message_reactions" && method !== "GET") { // a trigger touches the message, and that is what the live connection tells
    const row = method === "POST" ? { agent_id: null, channel_id: CH, created_at: iso(), ...req.postDataJSON() } : p.tables[table].find(kept);
    p.tables[table] = method === "POST" ? [...p.tables[table], row] : p.tables[table].filter((r) => !kept(r));
    if (row) tell(p, "UPDATE", row.message_id);
    return [method === "POST" ? 201 : 204, ""];
  }
  if (method === "POST") { arrive(p, { type: "text", hop: 0, attachments: [], reply_to_id: null, created_at: iso(), id: `sent${p.calls.length}`, ...req.postDataJSON() }); return [201, ""]; }
  let rows = (p.tables[table] ?? []).filter(kept);
  const keys = (url.searchParams.get("order") ?? "").split(",").filter(Boolean).map((k) => k.split("."));
  if (keys.length) rows = rows.toSorted((a, b) => { for (const [by, way] of keys) if (a[by] !== b[by]) return (a[by] < b[by] ? -1 : 1) * (way === "desc" ? -1 : 1); return 0; });
  return [200, rows];
}
// The server's side of 🔒 channels, for an account that may use them: it stores the keys and the lists of members it is sent.
function lockable(p) {
  const T = Object.assign(p.tables, { e2e_identities: [], e2e_backups: [], e2e_passkey_backups: [], e2e_bot_keys: [], e2e_states: [], e2e_channels: [], e2e_grants: [], e2e_roster: [], e2e_history: [] });
  for (const c of T.channels) c.e2e = false;
  Object.assign(p.rpc, {
    e2e_access: { open: true, keys: true, plan: "Pro" },
    e2e_set_identity: ({ p_enc: enc, p_sig: sig, p_backup: backup, p_replaces }) => {
      const now = T.e2e_identities.find((i) => !i.retired_at), id = `i${T.e2e_identities.length + 1}`;
      if ((now?.id ?? null) !== p_replaces) return [400, { code: "55000", message: "e2e_identity_changed: other keys" }];
      if (now) now.retired_at = iso();
      T.e2e_identities.push({ id, user_id: U, enc, sig, created_at: iso(), retired_at: null });
      T.e2e_backups.push({ identity_id: id, backup, created_at: iso() });
      return [200, JSON.stringify(id)];
    },
    // The passkeys of this account are k1, k2, ... in the list, and "credential-k1" and so on for the browser.
    e2e_add_passkey_backup: ({ p_identity_id: identity_id, p_backup: backup, p_replaces }) => {
      const passkey_id = Buffer.from(backup.passkey, "base64url").toString().slice(11), all = T.e2e_passkey_backups.filter((c) => c.passkey_id === passkey_id);
      if (!p.passkeys.some((x) => x.id === passkey_id)) return [400, { code: "55000", message: "e2e_passkey_gone: not one of yours" }];
      if ((all.length < 5 ? null : all[0].id) !== p_replaces) return [400, { code: "54000", message: "e2e_limit: 5 already" }];
      T.e2e_passkey_backups = [...T.e2e_passkey_backups.filter((c) => c.id !== p_replaces), { id: `b${p.calls.length}`, identity_id, passkey_id, backup, created_at: iso() }];
      return [200, JSON.stringify("b")];
    },
    e2e_create_channel: ({ p_workspace_id: workspace_id, p_channel_id: channel_id, p_name: name, p_upload: { h, s, wraps } }) => {
      const { epoch, issuer, roster } = JSON.parse(Buffer.from(h, "base64url")), hash = createHash("sha256").update(Buffer.from(h, "base64url")).digest("base64url");
      T.channels.push({ ...T.channels[0], id: channel_id, workspace_id, name, e2e: true });
      T.e2e_channels.push({ channel_id, epoch, grant_hash: hash });
      T.e2e_grants.push({ channel_id, epoch, h, s, hash, issuer });
      for (const m of roster) {
        T.e2e_roster.push({ channel_id, epoch, ref: m.id, w: wraps[m.id] }); // only the person who makes it is in the first list
        T.channel_members.push({ id: `g-${channel_id}-${m.id}`, kind: "human", user_id: m.id, agent_id: null, channel_id, workspace_id, permission: "admin" });
      }
      return [200, { epoch, grant: hash, duplicate: false }];
    },
    // The next list: nobody in it may have left or have other keys by now, as in private.e2e_store_grant. In the lists here are only people.
    e2e_grant: ({ p_channel_id: channel_id, p_upload: { h, s, wraps } }) => {
      const { epoch, prev, issuer, roster } = JSON.parse(Buffer.from(h, "base64url")), hash = createHash("sha256").update(Buffer.from(h, "base64url")).digest("base64url"), cur = T.e2e_channels.find((c) => c.channel_id === channel_id);
      if (epoch !== cur.epoch + 1 || prev !== cur.grant_hash) return [400, { code: "55000", message: "e2e_epoch: someone else changed the roster first" }];
      const gone = roster.find((m) => outOfDate(p, m)); if (gone) return [400, { code: "55000", message: `e2e_member: ${gone.id} is not in the workspace with these keys` }];
      Object.assign(cur, { epoch, grant_hash: hash });
      T.e2e_grants.push({ channel_id, epoch, h, s, hash, issuer }); T.channel_members = T.channel_members.filter((m) => m.channel_id !== channel_id);
      for (const m of roster) {
        T.e2e_roster.push({ channel_id, epoch, ref: m.id, w: wraps[m.id] });
        T.channel_members.push({ id: `g-${channel_id}-${m.id}`, kind: "human", user_id: m.id, agent_id: null, channel_id, workspace_id: WS, permission: m.manage ? "admin" : "write" });
      }
      return [200, { epoch, grant: hash, duplicate: false }];
    },
    e2e_outdated: ({ p_channel_id: id }) => [200, JSON.parse(Buffer.from(T.e2e_grants.findLast((g) => g.channel_id === id).h, "base64url")).roster.map((m) => ({ ref: m.id, reason: outOfDate(p, m) })).filter((x) => x.reason)],
    e2e_add_history: ({ p_channel_id: channel_id, p_epoch: epoch, p_history: history }) => {
      const here = JSON.parse(Buffer.from(T.e2e_grants.findLast((g) => g.channel_id === channel_id).h, "base64url")).roster;
      if (history.issuer !== U || !here.some((m) => m.id === U && m.manage)) return [400, { code: "42501", message: "only who manages this channel gives out its older keys" }];
      if (!here.some((m) => m.id === history.to) || !T.e2e_grants.some((g) => g.channel_id === channel_id && g.epoch === epoch && g.hash === history.grant)) return [400, { code: "22023", message: "e2e_malformed: history" }];
      T.e2e_history.push({ channel_id, epoch, to: history.to, history }); return [200, null];
    },
    e2e_joinable: () => [200, p.joinable ?? T.workspace_members.map((m) => m.user_id)], // who may be in one, by their plan
    e2e_save_state: ({ p_version: version, p_state: state }) => { T.e2e_states.push({ version, state }); return [200, null]; },
  });
}
const outOfDate = (p, m) => {
  const now = p.tables.e2e_identities.find((i) => i.user_id === m.id && !i.retired_at);
  return !p.tables.workspace_members.some((x) => x.user_id === m.id) ? "left" : now?.enc !== m.enc || now.sig !== m.sig ? "keys_changed" : null;
};
// Someone else in the workspace with keys of their own, or with other ones than before.
async function hasKeys(p, id) {
  const T = p.tables, { identity } = await e2e.createIdentity({ id, kind: "person" }), { enc, sig } = identity.contact;
  for (const i of T.e2e_identities) if (i.user_id === id) i.retired_at = iso();
  T.e2e_identities.push({ id: `i${T.e2e_identities.length + 1}`, user_id: id, enc, sig, created_at: iso(), retired_at: null });
  return identity;
}
const leavesWorkspace = (p, id) => { for (const t of ["workspace_members", "channel_members"]) p.tables[t] = p.tables[t].filter((m) => m.user_id !== id); };
const listOf = (p) => JSON.parse(Buffer.from(p.tables.e2e_grants.at(-1).h, "base64url")).roster;
// A new or changed row in messages: the live connection says so, as Supabase does.
function arrive(p, row) { p.tables.messages.push(row); tell(p, "INSERT", row.id); }
function tell(p, type, id) {
  for (const s of p.sockets) for (const { topic, ids } of s.joined) if (ids.messages) s.send({ topic, ref: null, event: "postgres_changes", payload: { ids: [ids.messages], data: { type, schema: "public", table: "messages", commit_timestamp: iso(), columns: [{ name: "id", type: "text" }], record: { id }, ...(type === "UPDATE" && { old_record: { id } }), errors: null } } });
}
// The live connection, in version 2.0.0 of its protocol: [join_ref, ref, topic, event, payload].
function socket(p, ws) {
  const s = { joined: [], send: ({ join = null, ref, topic, event, payload }) => ws.send(JSON.stringify([join, ref, topic, event, payload])) };
  p.sockets.push(s);
  ws.onMessage((text) => {
    const [join, ref, topic, event, payload] = JSON.parse(text), reply = (response) => s.send({ join, ref, topic, event: "phx_reply", payload: { status: "ok", response } });
    if (event !== "phx_join") return reply({});
    const changes = payload.config.postgres_changes.map((c, i) => ({ ...c, id: i + 1 }));
    s.joined.push({ topic, ids: Object.fromEntries(changes.map((c) => [c.table, c.id])) });
    reply({ postgres_changes: changes });
  });
}

// ---- the browser ----
const browser = await playwright[engine].launch({ proxy: { server: `http://127.0.0.1:${proxy.address().port}`, bypass: "127.0.0.1" } });
// Not from the page: supabase-js tries for a lock and handles that it is taken, Firefox reports it all the same.
const NOISE = { firefox: /^pageerror: .*Navigator LockManager lock .* immediately failed/, webkit: /^error: Viewport argument key "interactive-widget" not recognized and ignored\.$/ }[engine] ?? /^$/;
const REFUSED = "securitypolicyviolation";
const fakeWorker = [];
// The two files a page asks for the connector's version (readVersion() in app.js). The CSP lets it ask for nothing else there.
const VERSIONS = {
  "https://raw.githubusercontent.com/weiting-tw/Botdle/main/connector/botdle.py": 'VERSION = "botdle-py/0.12.0"\n',
  "https://raw.githubusercontent.com/weiting-tw/Botdle/connector-release/botdle.py.signed": 'VERSION = "botdle-py/0.13.0"\n',
};
// A person's browser of its own. log: every error and refusal in its pages, frames and workers, but what `fine` matches.
async function open({ signedIn = true, app = false, realSocket = false, fine = /^$/, answers = answer, guide = "off", picked, profile, ...options } = {}) {
  const p = project(), log = [], strays = [];
  const localStorage = [
    ...(guide ? [{ name: `botdle.guide.${U}`, value: guide }] : []), ...(picked ? [{ name: "botdle.mode", value: picked }] : []), ...(signedIn ? [{ name: `sb-${new URL(SUPABASE_URL).host.split(".")[0]}-auth-token`, value: JSON.stringify(session) }] : [])];
  const usual = { locale: "zh-TW", serviceWorkers: "allow", viewport: { width: 1440, height: 900 }, ...options };
  // profile: a folder of its own, as an ordinary window has. Chromium shows no notifications in a private one, which newContext() is.
  // That browser also calls Google for itself, so its proxy is a port where nobody answers. What the page asks for is still seen by context.route.
  const context = profile ? await playwright.chromium.launchPersistentContext(profile, { ...usual, channel: "chromium", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } })
    : await browser.newContext({ ...usual, storageState: { cookies: [], origins: [{ origin, localStorage }] } });
  if (profile) await context.addInitScript((kept) => { if (location.protocol === "http:") for (const { name, value } of kept) localStorage.setItem(name, value); }, localStorage);
  context.setDefaultTimeout(15000);
  const note = (text) => { if (!fine.test(text) && !NOISE.test(text)) log.push(text); };
  context.on("console", (m) => { if (/fake worker/.test(m.text())) fakeWorker.push(m.text()); if (m.type() === "error" || /content.security.policy|refused to/i.test(m.text())) note(`${m.type()}: ${m.text()}`); });
  context.on("weberror", (e) => note(`pageerror: ${String(e.error()?.stack ?? e.error()).split("\n").slice(0, 4).join("\n")}`));
  await context.addInitScript(([name, standalone]) => {
    addEventListener(name, (e) => console.error(`${name}: ${e.effectiveDirective} ${e.blockedURI} at ${e.sourceFile}:${e.lineNumber}`), true);
    if (!standalone) return;
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q) => q === "(display-mode: standalone)" ? { matches: true } : real(q);
  }, [REFUSED, app]);
  // What a page asks for after its beforeunload, while the next page is on its way, can get past context.route, to the
  // proxy. A page is let go in many ways here, also by itself, so each one stops asking for the version when it is.
  // Only these two addresses: anything else still goes out, and the proxy has it at the end.
  await context.addInitScript((versions) => {
    const real = window.fetch.bind(window);
    let leaving = false;
    addEventListener("beforeunload", () => { leaving = true; });
    // What the page still waits for when it is let go fails in Firefox and WebKit, and the page says so. Only that is left out.
    const error = console.error.bind(console), cut = /Load failed|NetworkError|Failed to fetch/;
    console.error = (...said) => { if (!leaving || !said.some((x) => cut.test(x?.message ?? x))) error(...said.map((x) => !(x instanceof Error) && x?.message || x)); }; // Firefox has no words for an object
    addEventListener("error", (e) => { if (/ResizeObserver/.test(e.message)) error(e.message); }); // only WebKit tells Playwright
    window.fetch = (to, ...more) => leaving && versions.includes(String(to)) ? new Promise(() => {}) : real(to, ...more);
  }, Object.keys(VERSIONS));
  await context.route((url) => url.origin !== origin && /^https?:$/.test(url.protocol), async (route) => {
    const req = route.request(), url = req.url(), cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*, authorization, apikey, content-type, x-client-info, x-upsert", "Access-Control-Allow-Methods": "*", "Access-Control-Expose-Headers": "*" };
    if (Object.hasOwn(VERSIONS, url)) return route.fulfill({ headers: cors, body: VERSIONS[url] });
    if (url.startsWith("https://agent.example/cb") && req.isNavigationRequest()) return route.fulfill({ contentType: "text/html", body: "<title>agent</title>" });
    if (!url.startsWith(`${SUPABASE_URL}/`)) { strays.push(url); return route.abort(); }
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    p.calls.push(req);
    const got = answers(p, req);
    if (!got) return route.abort();
    const [status, body, headers] = got, raw = typeof body === "string" || Buffer.isBuffer(body);
    return route.fulfill({ status, headers: { ...cors, "Content-Type": "application/json", ...headers }, body: raw ? body : JSON.stringify(body) });
  });
  const human = await standIn(context, [origin]);
  if (!realSocket) await context.routeWebSocket(/.*/, (ws) => { if (ws.url().startsWith(`${SUPABASE_URL.replace("https", "wss")}/realtime/v1/websocket`)) socket(p, ws); else { strays.push(ws.url()); ws.close(); } });
  const page = await context.newPage();
  return { p, page, context, human, log, strays, $: (...s) => page.locator(...s), call: (method, path) => p.calls.filter((r) => r.method() === method && new URL(r.url()).pathname === path),
    async close(name) { // the end of every part: nothing refused, no error, no other host
      await page.waitForTimeout(100);
      check(`${name}: nothing refused, no error in the console, no other host`, !log.length && !strays.length, [...log, ...strays].join("\n  "));
      await page.goto("about:blank"); // context.close() lets go of its routes before its page, in Firefox and WebKit
      await context.close();
    } };
}
// Asked once for each part, in the order they are written, before anything is waited for: each part is in exactly one share.
// So a part must not count on another one having been walked.
let named = 0, walked = 0;
const walks = (name) => {
  if (ONLY && !name.includes(ONLY)) return false;
  if (named++ % of !== mine - 1) return false;
  walked++;
  return true;
};
const part = async (name, options, walk) => {
  if (!walks(name)) return;
  const b = await open(options);
  try { await walk(b); } catch (e) { check(`${name}: walked to the end`, false, `${e.message}\n  ${[...b.log, ...b.strays].join("\n  ")}`); }
  await b.close(name);
};
const shot = async ({ page, log }, name) => {
  if (!process.env.SHOTS) return;
  await page.waitForTimeout(100);
  const before = log.length;
  await page.screenshot({ path: join(process.env.SHOTS, `${engine}-${name}.png`) });
  await page.waitForTimeout(100);
  if (engine === "webkit") log.splice(before, 2); // Playwright's own style, refused
};
const loaded = (img) => img.evaluate((n) => n.decode().then(() => n.naturalWidth, () => 0));
const plays = (media) => media.evaluate(async (n) => { n.muted = true; await n.play().catch(() => {}); for (let i = 0; i < 100 && !n.currentTime; i++) await new Promise((r) => setTimeout(r, 50)); return n.duration > 0 && n.currentTime > 0; });
// A page of the open channel's settings: on a phone they stand below each other, as one, and that is the first.
const toRoom = async ({ $ }, id) => { await $("#channel-main").waitFor(); if (await $("#channel-side").isVisible()) return $(`#room-${id}`).click(); while (await $("#channel-back").isVisible()) await $("#channel-back").click(); };
const enter = async ({ page, $ }) => { await page.goto(home); await $("#messages .msg").first().waitFor(); await page.waitForLoadState("networkidle"); }; // idle: what is drawn stays while it is pressed
// ---- 🔒 channels, with the real encryption ----
const drawn = ({ $ }) => $("#me-e2e").waitFor({ state: "attached" }); // the keys are read, after the messages are there
const typeCode = async ({ $ }, code) => { await $("#e2e-body form input[type=text]").fill(code); await $("#e2e-body form > button").click(); };
// From the page that says what 🔒 protects to the end: the code is shown, and typed again from where it was kept.
const makeKeys = async (b) => {
  await b.$("#e2e-body .primary").click();
  const code = await b.$("#e2e-body .e2e-code code").textContent();
  await typeCode(b, code);
  return code;
};
async function openSettings({ page, $ }) { // the row of the keys, in "me"
  if (await $("body.side-drawer:not(.menu-open)").count()) await $("#menu").click();
  await $("#set-open").click(); await $("#me-open").click(); await $("#me-e2e").waitFor();
}
async function openNew({ $ }) { if (await $("body.side-drawer:not(.menu-open)").count()) await $("#menu").click(); await $("#new-open").click(); await $("#new-sheet").waitFor(); }

// ---- walk ----
const started = Date.now();

await part("sign-in", { signedIn: false }, async (b) => {
  const { page, $, call, p } = b;
  await page.goto(home);
  await $("#login").waitFor();
  const pose = () => $("#login-art").evaluate((n) => [...n.querySelectorAll(".bot, .face")].map((x) => x.style.cssText + x.getAnimations().length).join());
  const before = await pose();
  check("sign-in: the bots move", await until(async () => await $("#login-art.live").count() && await pose() !== before, 12000));
  check("sign-in: their faces are drawn", await $("#login-art .face svg").count() === 5);
  await $("#email").fill("demo@example.com");
  await $("#login-send").click();
  await $("#login-msg.ok-text").waitFor();
  const [otp] = call("POST", "/auth/v1/otp");
  check("sign-in: the email link is asked for", otp?.postDataJSON().email === "demo@example.com" && otp.headers().apikey === SUPABASE_PUBLISHABLE_KEY && otp.url().includes(encodeURIComponent(home)), otp?.url());
  await shot(b, "signin");
  await $("#login-about").click();
  await page.waitForURL("**/about/");
  check("sign-in: the about page opens with its example, the face of both bots drawn", await until(async () => await $(".ab-demo .face.drawn").count() === 2) && await $(".ab-demo .msg").last().isVisible());
  await page.goto("about:blank");
  await page.goto(`${home}#access_token=${token}&refresh_token=sample&expires_in=3600&expires_at=${expires_at}&token_type=bearer&type=magiclink`);
  await $("#messages .msg").first().waitFor();
  check("sign-in: the link signs in and is gone from the address", page.url() === home && call("GET", "/auth/v1/user").length, page.url());
  check("sign-in: the live connection is up", await until(() => p.sockets.some((s) => s.joined.length)));
});

// The card about a new version, as it is drawn. Colours go through a canvas: each over what lies under it.
const updateCard = (page) => page.evaluate(() => {
  const $ = (s) => document.querySelector(s), box = (s) => $(s).getBoundingClientRect(), note = $("#update-note"), pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const paint = (colors) => { for (const c of ["#fff", ...colors]) { pen.fillStyle = c; pen.fillRect(0, 0, 1, 1); } return [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const under = (n) => n ? [...under(n.parentElement), getComputedStyle(n).backgroundColor] : [];
  const light = (rgb) => rgb.map((v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const parts = [note, ...note.querySelectorAll("*")].filter((n) => n.checkVisibility()), words = parts.filter((n) => [...n.childNodes].some((c) => c.nodeType === 3 && c.data.trim()));
  const n = note.getBoundingClientRect(), text = (s) => $(s)?.checkVisibility() ? $(s).textContent.trim() : null;
  return {
    version: text("#update-version"), news: text("#update-news"), buttons: note.querySelectorAll("button").length,
    background: String(paint(under(note))), page: String(paint(under($("#messages")))),
    faint: words.map((e) => ({ says: e.textContent.trim().slice(0, 20), contrast: +contrast(paint([...under(e), getComputedStyle(e).color]), paint(under(e))).toFixed(2) })).filter((x) => x.contrast < 4.5),
    ring: document.activeElement.closest("#update-note") ? +contrast(paint([...under(note), getComputedStyle(document.activeElement).outlineColor]), paint(under(note))).toFixed(2) : 0,
    onTop: words.every((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }),
    high: n.top < box("#messages").top + box("#messages").height / 2, clear: n.bottom <= box("#composer").top && box("#composer").bottom <= innerHeight + 1,
    within: document.documentElement.scrollWidth <= innerWidth && ($("#update-news")?.scrollHeight ?? 0) <= ($("#update-news")?.clientHeight ?? 0) + 1 && parts.every((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && e.scrollWidth <= e.clientWidth + 1 || getComputedStyle(e).display === "inline"; }),
  };
});

await part("app window", { signedIn: false, app: true, viewport: { width: 390, height: 844 }, fine: /TypeError: (Load failed|Failed to fetch|NetworkError)|Context is stopped/ /* what the reload cuts off */ }, async (b) => {
  const { page, $, call, p } = b;
  p.tables.channels.push({ ...p.tables.channels[0], id: "c-other", name: "other" });
  await page.goto(home);
  await $("#email").fill("demo@example.com"); await $("#login-send").click();
  await $("#login-digits").fill(`${SUPABASE_URL}/auth/v1/verify?token=abc123&type=magiclink&redirect_to=x`);
  await $("#login-code-go").click();
  await $("#messages .msg").first().waitFor();
  check("app window: a pasted link signs in", call("POST", "/auth/v1/verify")[0]?.postDataJSON().token_hash === "abc123");
  const back = () => page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); return new Promise((r) => setTimeout(r, 300)); });
  await back();
  check("app window: no note while nothing is new", await $("#update-note").isHidden());
  // Published again and again: the page says it is a newer one each time.
  let newest = 9001, stale = 0, news = ""; // stale: so many more pages come from an old copy
  site.change = (path, body) => path === "index.html" ? String(body).replace(/(app\.js\?v=)\d+/, `$1${stale-- > 0 ? newest - 1 : newest}`)
    .replace("</head>", () => news ? `<meta name="botdle-news" content="${encodeURIComponent(news)}"></head>` : "</head>") : body;
  const asked = (v) => site.seen.filter((x) => x === `/Botdle/v81/app.js?v=${v}`).length;
  const title = () => $("#channel-title").innerText();
  try {
    await $("#channels button", { hasText: "other" }).evaluate((n) => n.click());
    await until(async () => (await title()).includes("other"));
    await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
    check("app window: back in it, it moves to the new version by itself", await until(() => asked(9001)), site.seen);
    check("app window: still signed in after that, in the same channel, without a note", await until(async () => (await title()).includes("other")) && await $("#update-note").isHidden(), await title());
    await back(); await back();
    check("app window: and it stays there", asked(9001) === 1, site.seen);

    newest = 9002;
    await $("#body").fill("打到一半");
    await back();
    await $("#update-note").waitFor();
    check("app window: half-typed text keeps it from moving, and the note says so", await $("#body").inputValue() === "打到一半" && !asked(9002));
    check("app window: the note leaves the focus in the text box", await page.evaluate(() => document.activeElement.id) === "body");
    let card = await updateCard(page);
    check("app window: the card shows the version, and without a sentence only that", card.version === "v9002" && card.news === null, card);
    newest = 9003; news = '封存的頻道可以從側邊欄找回來，邀請連結也能直接在網頁上建立。"100%"的<b>字</b>照原樣顯示喔'.padEnd(60, "。");
    await back(); await until(async () => await $("#update-version").textContent() === "v9003"); // 300 ms may not be enough on a slow computer
    card = await updateCard(page);
    check("app window: with a sentence, it shows that as written", card.version === "v9003" && card.news === news, card);
    check("app window: the card stands out from the page", card.background !== card.page, card);
    check("app window: its text and buttons can be read", card.buttons === 2 && card.faint.length === 0, card);
    check("app window: it lies above the messages and leaves the composer free", card.onTop && card.high && card.clear, card);
    await page.setViewportSize({ width: 360, height: 740 });
    card = await updateCard(page);
    check("app window: 360 wide with 60 characters, nothing sticks out or is cut off", news.length === 60 && card.news === news && card.within && card.clear, card);
    await shot(b, "update-note");
    await page.setViewportSize({ width: 375, height: 330 });
    card = await updateCard(page);
    check("app window: with the keyboard up on a small phone the text box still fits below it", card.version === "v9003" && card.clear, card);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const id of ["update-now", "update-later"]) {
      if (await $(`#${id}`).count()) await $(`#${id}`).hover();
      await page.waitForTimeout(300); // a colour may fade in
      card = await updateCard(page);
      check(`app window: and with the pointer on #${id}`, card.buttons === 2 && card.faint.length === 0, card);
    }
    await page.mouse.move(0, 0);
    await $("#channel-gear").focus();
    const rings = {};
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press("Tab");
      const [id, ring] = await page.evaluate(() => { const n = document.activeElement, s = getComputedStyle(n); return [n.id, s.outlineStyle === "none" ? 0 : parseFloat(s.outlineWidth)]; });
      if (id.startsWith("update-")) rings[id] = { ring, seen: (await updateCard(page)).ring };
    }
    if (engine !== "webkit") // there Tab passes over buttons, a setting of the Mac
      check("app window: Tab reaches both buttons, each with an outline of 2px or more that shows on the card", ["update-now", "update-later"].every((id) => rings[id]?.ring >= 2 && rings[id].seen >= 3), rings);
    await $("#body").focus();
    await page.clock.install(); // timers asked for from here on can be run ahead
    const later = await $("#update-later").count();
    if (later) await $("#update-later").click();
    check("app window: \"later\" puts the note away, the text stays", later && await $("#update-note").isHidden() && await $("#body").inputValue() === "打到一半");
    await back();
    check("app window: coming back doesn't bring it up again", later && await $("#update-note").isHidden() && !asked(9003));
    await page.clock.fastForward("09:00"); await back();
    check("app window: nor nine minutes on", later && await $("#update-note").isHidden());
    await page.clock.fastForward("01:01");
    check("app window: after ten minutes it is back", later && await until(() => $("#update-note").isVisible()));
    await $("#attach-input").setInputFiles(pick("photo.png"));
    await $("#update-now").click();
    check("app window: a file can't come along, so the press says why instead", (await $("#toast").innerText()).includes("沒送出") && !asked(9003), await $("#toast").innerText());
    await $("#attach-list .x").click();
    await $("#update-now").click();
    check("app window: without one it loads the new version", await until(() => asked(9003)), site.seen);
    check("app window: with the text and the channel", await until(async () => await $("#body").inputValue() === "打到一半" && (await title()).includes("other")), await title());

    newest = 9004; stale = 1;
    await page.goto("about:blank"); await page.goto(home);
    check("app window: opened from an old copy, it moves at once", await until(() => asked(9004)), site.seen);
    await $("#messages .msg").first().waitFor();
    check("app window: once", asked(9004) === 1 && await $("#update-note").isHidden(), site.seen);
  } finally { site.change = (path, body) => body; }
  // Not favicon.ico: Playwright refuses that name itself.
  const { icons, link } = await page.evaluate(async () => {
    const link = document.querySelector("link[rel=manifest]").href, m = await (await fetch(link)).json(), size = (src) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i.naturalWidth); i.onerror = () => ok(0); i.src = src; });
    return { link, icons: await Promise.all([...m.icons.map((i) => new URL(i.src, link).href), ...[...document.querySelectorAll("link[rel*=icon]:not([href$=ico])")].map((l) => l.href)].map(size)) };
  });
  check("app window: the manifest and the icons load", link.endsWith("site.webmanifest") && icons.length === 6 && icons.every(Boolean), icons);
  if (engine === "chromium") { const cdp = await page.context().newCDPSession(page), m = await cdp.send("Page.getAppManifest"); check("app window: the browser reads the manifest itself", !m.errors.length && m.url === link && m.data, m); }
  check("app window: no service worker", await page.evaluate(async () => !(await navigator.serviceWorker?.getRegistrations())?.length));
});

// Chrome on Android, on a phone: after a reload 100vh and 100dvh may still count a toolbar that an app's window doesn't
// have, 56 px, while 100svh is right. No browser here does that by itself, so the styles of the new version say it.
await part("app window, after an update", { app: true, viewport: { width: 390, height: 844 }, fine: /TypeError: (Load failed|Failed to fetch|NetworkError)|Context is stopped/ /* what the reload cuts off */ }, async (b) => {
  const { page, $ } = b;
  let tall = 0;
  await page.route("**/v81/new.css", (route) => route.fulfill({ contentType: "text/css", body: readFileSync(join(site.root, "v81/style.css"), "utf8").replace(/\b100d?vh\b/g, (v) => { tall++; return `calc(${v} + 56px)`; }) }));
  await enter(b);
  const edges = () => page.evaluate(() => {
    const at = (n) => { const r = n.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; }, got = { page: at(document.body), composer: [0, at(document.getElementById("composer"))[1]] };
    for (const id of ["viewer", "search-sheet", "settings-sheet", "channel-sheet"]) { const d = document.getElementById(id); d.showModal(); for (const a of d.getAnimations()) a.finish(); got[id] = at(d); d.close(); }
    return got;
  });
  const before = await edges();
  site.change = (path, body) => path === "index.html" ? String(body).replace(/(app\.js\?v=)\d+/, "$19001").replaceAll("/style.css", "/new.css") : body; // each version has its own address for it
  try {
    await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
    check("after an update: left open while a new version comes out, it moves to that", await until(() => tall > 0 && page.evaluate(() => !!document.querySelector('link[rel=stylesheet][href$="new.css"]')).catch(() => false) /* between two pages */), site.seen);
    await $("#messages .msg").first().waitFor();
    const after = await edges();
    check("after an update: the page, the text box and every full window still fill the screen and no more", Object.values(before).every(([top, bottom]) => top === 0 && bottom === 844) && JSON.stringify(after) === JSON.stringify(before), { before, after });
    await shot(b, "after-update");
    await page.setViewportSize({ width: 844, height: 390 });
    const under = await page.evaluate(() => { const d = document.getElementById("search-sheet"); d.style.height = "999px"; d.showModal(); for (const a of d.getAnimations()) a.finish(); const y = d.getBoundingClientRect().bottom; d.close(); return y; });
    check("after an update: on its side, a long list of what was found ends 32px above the edge", Math.abs(under - 358) < 1, under);
  } finally { site.change = (path, body) => body; }
});

// The pictures of Botdle: each PNG and what is in favicon.ico is its SVG drawn at that size. favicon.ico has
// one bot at every size: a browser that knows only that file may take the largest for its tab. Those for home screens are icon.svg at .74 of the width, its bots in the middle, on #f4f6ff.
await part("icons", { signedIn: false }, async ({ page }) => {
  await page.goto(home);
  const got = await page.evaluate(async (favicon) => { // read here, as Playwright refuses its name in the page
    const bytes = async (name) => (await fetch(name)).arrayBuffer();
    const decode = async (blob) => { const i = new Image(); i.src = URL.createObjectURL(blob); await i.decode(); return i; };
    const pixels = (size, draw) => { const c = document.createElement("canvas"); c.width = c.height = size; const x = c.getContext("2d"); draw(x); return x.getImageData(0, 0, size, size).data; };
    const png = async (data) => { const i = await decode(new Blob([data], { type: "image/png" })); return [i.naturalWidth, pixels(i.naturalWidth, (x) => x.drawImage(i, 0, 0))]; };
    const svg = async (name, size, home) => { // drawn at its real size: Firefox draws none that says no size
      const wide = home ? size * .74 : size, text = new TextDecoder().decode(await bytes(name)).replace("<svg ", `<svg width="${wide}" height="${wide}" `);
      const i = await decode(new Blob([text], { type: "image/svg+xml" })), left = (size - wide) / 2;
      return pixels(size, (x) => { if (home) { x.fillStyle = "#f4f6ff"; x.fillRect(0, 0, size, size); } x.drawImage(i, left, left + (home ? wide / 64 : 0), wide, wide); });
    };
    const off = (a, b) => { let sum = 0; for (let i = 0; i < a.length; i++) sum += i % 4 === 3 ? Math.abs(a[i] - b[i]) : Math.abs(a[i] * a[i | 3] - b[i] * b[i | 3]) / 255; return sum / a.length; };
    const at = (data, size, x, y) => [...data.slice(4 * (Math.floor(y * size / 32) * size + Math.floor(x * size / 32)))].slice(0, 4);
    const ico = Uint8Array.from(favicon).buffer, head = new DataView(ico), small = [], large = [];
    for (let n = 0; n < head.getUint16(4, true); n++) {
      const from = head.getUint32(6 + 16 * n + 12, true), [size, data] = await png(ico.slice(from, from + head.getUint32(6 + 16 * n + 8, true)));
      small.push([size, head.getUint8(6 + 16 * n), off(data, await svg("icons/tab.svg", size)), off(data, await svg("icons/icon.svg", size))]);
    }
    for (const [name, home] of [["icon-192"], ["icon-512"], ["maskable-192", true], ["maskable-512", true], ["apple-touch-icon", true]]) {
      const [size, data] = await png(await bytes(`icons/${name}.png`)), ends = [0, size - 1].flatMap((y) => [0, size - 1].map((x) => [...data.slice(4 * (y * size + x), 4 * (y * size + x) + 4)].join()));
      let far = 0, clear = 0;
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const i = 4 * (y * size + x);
        if (data[i + 3] < 255) clear++;
        if (Math.max(Math.abs(data[i] - 0xf4), Math.abs(data[i + 1] - 0xf6), Math.abs(data[i + 2] - 0xff)) > 8) far = Math.max(far, Math.hypot(x + .5 - size / 2, y + .5 - size / 2) / size);
      }
      large.push({ name, size, off: off(data, await svg("icons/icon.svg", size, home)), ends: [...new Set(ends)].join(" "), far, clear });
    }
    const icon = await svg("icons/icon.svg", 512), tab = await svg("icons/tab.svg", 512);
    return { small, large, bots: [[2, 10], [30, 10], [16, 25]].map(([x, y]) => at(icon, 512, x, y).join()), gaps: [[6.6, 16.4], [25.4, 16.4], [16, 7.6]].map(([x, y]) => at(icon, 512, x, y)[3]), tab: [[4, 18], [28, 18], [16, 25]].map(([x, y]) => at(tab, 512, x, y).join()) };
  }, [...readFileSync(join(built, "favicon.ico"))]);
  check("icons: favicon.ico has one bot at every size, 16, 32 and 48 px", got.small.map(([size, says]) => `${size} ${says}`).join() === "16 16,32 32,48 48" && got.small.every(([, , one, three]) => one < 5 && three > 20), got.small);
  check("icons: every PNG is icon.svg", got.large.every((i) => i.off < 2), got.large);
  check("icons: icon.svg is orange, green and blue, and what is between the bots is see-through", got.bots.join(" ") === "232,139,46,255 24,169,142,255 74,92,240,255" && got.gaps.every((a) => a === 0), got);
  check("icons: tab.svg is the blue one alone", got.tab.every((c) => c === "74,92,240,255"), got.tab);
  const homes = got.large.filter((i) => !i.name.startsWith("icon-"));
  check("icons: on a home screen they fill the square with #f4f6ff, and no bot leaves the middle circle of 80% that Android keeps", homes.length === 3 && homes.every((i) => i.ends === "244,246,255,255" && !i.clear && i.far > .3 && i.far <= .4), homes);
});

// A person who needs an invite code (private.invite_settings) comes with a link from the email.
await part("invite code", { signedIn: false, fine: /^error: Failed to load resource: .* status of (403|409)/ }, async (b) => {
  const { page, $, call, p } = b;
  let invited = false;
  p.hub = {
    "/owner/bootstrap": () => invited ? HUB["/owner/bootstrap"]() : [403, { message: "invite_required: enter an invite code to start using Botdle" }],
    "/owner/invites/redeem": ({ code }) => code === undefined ? { status: "none" } : (invited = code === "BBBB-CCCC") ? { status: "ok" } : [409, { message: "invite_invalid: no such code" }],
  };
  await page.goto(`${home}#access_token=${token}&refresh_token=sample&expires_in=3600&expires_at=${expires_at}&token_type=bearer&type=magiclink`);
  await $("#invite-form").waitFor();
  check("invite code: it is asked for, and nothing is read before", (await $("#invite-form label").innerText()).includes("邀請碼") && await $("#app").isHidden() && !call("GET", "/rest/v1/channels").length);
  await shot(b, "invite");
  const send = async (code) => { await $("#invite-code").fill(code); await $("#invite-form button").click(); };
  await send("AAAA");
  check("invite code: a wrong one says so and can be tried again", await until(async () => (await $("#invite-form [role=status]").innerText()).includes("找不到這組邀請碼")) && await $("#invite-form button").isEnabled());
  await send("BBBB-CCCC");
  await $("#messages .msg").first().waitFor();
  check("invite code: a good one lets the person in", call("POST", "/functions/v1/api/owner/invites/redeem").map((r) => r.postDataJSON().code).join() === ",AAAA,BBBB-CCCC" && await $("#app").isVisible() && await $("#invite-form").count() === 0);
});

// Someone comes with an invite link, on a phone; and the members and links in a wide window.
await part("invite link", { signedIn: false, viewport: { width: 390, height: 780 } }, async (b) => {
  const { page, $, call, p } = b;
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  p.tables.workspaces = [{ id: WS, name: "我的工作區", owner_id: "u2" }];
  p.hub = { "/owner/workspace-invites/look": () => ({ status: "ok", role: "member", workspace: { id: WS, name: "我的工作區" }, invited_by: "小安", channels: ["general", "a-channel-with-quite-a-long-name-that-has-to-break-somewhere-on-a-phone"] }),
    "/owner/workspace-invites/accept": () => ({ status: "ok", workspace_id: WS, role: "member" }) };
  await page.goto(`${home}#invite=tok`);
  await $("#login-invited").waitFor();
  check("invite link: the sign-in page says so, and the token is out of the address", !page.url().includes("tok") && await fits());
  await shot(b, "invite-link-login");
  await page.goto(`${home}#access_token=${token}&refresh_token=sample&expires_in=3600&expires_at=${expires_at}&token_type=bearer&type=magiclink`);
  await page.reload(); // as in the new tab that the e-mail opens
  await $("#join form").waitFor();
  check("invite link: who, where and which channels, before anything is joined", (await $("#join").innerText()).includes("小安") && await $("#join li").count() === 2 && !call("POST", "/functions/v1/api/owner/workspace-invites/accept").length && await fits());
  await shot(b, "invite-link-join");
  await $("#join form button.primary").click();
  await $("#messages .msg").first().waitFor();
  check("invite link: in after a yes, without a workspace of one's own", !call("POST", "/functions/v1/api/owner/bootstrap").length && await $("#app").isVisible());
});
for (const [size, viewport] of [["wide", { width: 1440, height: 900 }], ["phone", { width: 390, height: 780 }]]) await part(`members, ${size}`, { viewport }, async (b) => {
  const { page, $, p } = b;
  p.tables.workspaces = [{ id: WS, name: "我的工作區", owner_id: U }, { id: "ws2", name: "另一個名字很長很長很長很長很長很長的工作區", owner_id: "u2" }];
  p.tables.workspace_members.push({ user_id: "u2", workspace_id: WS, role: "member", display_name: "阿德" });
  p.hub = { "/owner/workspace-invites/list": () => ({ invites: [{ id: "i1", role: "member", max_uses: 1, uses: 0, created_by: U, expires_at: iso(-600000), status: "open", channels: [{ id: CH, name: "general" }] }] }),
    "/owner/workspace-invites/create": () => ({ id: "i2", token: "x".repeat(43) }) };
  await enter(b);
  if (size === "phone") await $("#menu").click();
  await $("#set-open").click(); await $("#people-open").click();
  await $("#ws-people details summary").click();
  await shot(b, `members-${size}`);
  const fits = () => $("#set-body").evaluate((n) => n.scrollWidth <= n.clientWidth);
  check(`members, ${size}: everything fits`, await fits() && await $("#ws-people .member-acts button").count() === 2);
  await $("#link-form button.primary").click();
  await $("#link-url").waitFor();
  check(`members, ${size}: the new link fits, and the button to copy it has the focus`, await fits() && await page.evaluate(() => document.activeElement.id) === "link-copy" && (await $("#link-url").innerText()).includes("#invite=xxx"));
  await $("#link-made").scrollIntoViewIfNeeded();
  await shot(b, `link-${size}`);
});

const consent = `${home}oauth/consent/?authorization_id=auth1`;
await part("consent, signed out", { signedIn: false }, async ({ page, $ }) => {
  await page.goto(consent);
  await $("#msg a").waitFor();
  check("consent: says to sign in, with a way there", await $("#msg a").evaluate((a) => a.href) === home && await $("#details").isHidden());
});

// ---- the example on the about page, which plays by itself ----
// Its clock is run by hand, and stands still in between. What is seen of it, step by step: the messages, the plan, and the line below each.
const EXAMPLE = [[0, "1"], [400, "1 👀@scout"], [1600, "1✓@scout 2"], [2600, "1✓@scout 2 👀@writer"], [4000, "1✓@scout 2✓@writer 3"], [4200, "1✓@scout 2✓@writer 3 plan"]], ROUND = 9800, WHOLE = EXAMPLE.at(-1)[1];
const seenOf = () => {
  const there = (n) => { let o = 1; for (let x = n; x && !x.matches(".ab-demo"); x = x.parentElement) o *= getComputedStyle(x).opacity; return o === 1 ? true : o === 0 ? false : null; }; // null: on its way
  const all = [...document.querySelectorAll(".ab-demo .msg")].map((m, i) => {
    const plan = m.querySelector(".ab-plan");
    return [[m, i + 1], ...[...m.querySelectorAll(".target")].map((n) => [n, `${n.matches(".ok") ? "✓" : " 👀"}${n.querySelector("b").textContent}`]), ...(plan ? [[plan, " plan"]] : [])].map(([n, says]) => [there(n), says]);
  });
  return all.flat(2).includes(null) ? "between" : all.map((m) => m.filter(([on]) => on).map(([, says]) => says).join("")).filter(Boolean).join(" ");
};
const example = async (b, { lang = "zh-Hant", still = false } = {}) => {
  const { page, $ } = b, demo = $(".ab-demo"), button = $(".ab-play");
  if (!still) { await page.clock.install({ time: 0 }); await page.clock.pauseAt(1000); }
  await page.goto(`${home}about/?lang=${lang}`); await $("#stuck code").waitFor({ state: "attached" });
  const is = async (want) => { let got; return { ok: await until(async () => (got = await page.evaluate(seenOf)) === want, 3000), get got() { return got; } }; };
  const later = async (ms) => { await page.clock.runFor(ms); return page.evaluate(seenOf); };
  // Where it lies, and what is below it; whether it runs shows in whether the clock moves it.
  const lies = () => page.evaluate(() => JSON.stringify([document.querySelector(".ab-demo").offsetHeight, ...[...document.querySelectorAll(".ab-demo li, .ab-demo .ab-plan, .ab-use, .ab-foot")].map((n) => { let y = 0; for (let x = n; x; x = x.offsetParent) y += x.offsetTop; return [y, n.offsetHeight]; })]));
  return { demo, button, is, later, lies };
};
// The browser tells of what is in sight a moment after it is so, and by no clock of the page.
const told = (page) => page.evaluate(() => new Promise((ok) => { const see = new IntersectionObserver(() => { see.disconnect(); ok(); }); see.observe(document.querySelector(".ab-demo")); }));
// The phone is low, so that its first screen does not have enough of the card yet.
for (const [size, options] of [["wide", {}], ["phone", { hasTouch: true, ...(engine !== "firefox" && { isMobile: true }), viewport: { width: 390, height: 560 } }]]) await part(`example, ${size}`, { ...options, signedIn: false }, async (b) => {
  const { page, $ } = b, say = (what, ok, more) => check(`example, ${size}: ${what}`, ok, more);
  const { demo, button, is, later, lies } = await example(b);
  if (size === "phone") {
    // Three tenths of it are not enough.
    await page.evaluate((by) => scrollBy({ top: by, behavior: "instant" }), await demo.evaluate((n) => n.getBoundingClientRect().top - innerHeight + n.offsetHeight * .3)); await told(page);
    await later(3 * ROUND + 1300); // had it begun, it would be further on
    const now = await is("1"); say("before enough of it is in sight it waits at the first message", now.ok, now.got);
    await page.evaluate((by) => scrollBy({ top: by, behavior: "instant" }), await demo.evaluate((n) => n.offsetHeight * .15)); await told(page);
  } else await told(page);
  const first = await lies(), moved = [], wrong = [];
  for (let round = 0; round < 2; round++) for (const [i, [, want]] of EXAMPLE.entries()) {
    const now = await is(want); if (!now.ok) wrong.push([round, i, want, now.got]);
    if (await lies() !== first) moved.push([round, i]);
    const long = (EXAMPLE[i + 1]?.[0] ?? ROUND) - EXAMPLE[i][0];
    await later(long - 1); // not a moment sooner
    const early = await is(want); if (!early.ok) wrong.push([round, i, "too soon", early.got]);
    await later(1);
  }
  say("each step in its order and at its time, and once more from the start", !wrong.length, wrong);
  say("nothing in it or below it moves", !moved.length, moved);
  await later(400); say("at work, the second time", (await is(EXAMPLE[1][1])).ok);

  await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })); await told(page);
  await later(3 * ROUND + 1300); say("out of sight it stands still", (await is(EXAMPLE[1][1])).ok);
  await demo.evaluate((n) => n.scrollIntoView({ block: "center", behavior: "instant" })); await told(page);
  await later(1200); say("in sight again it goes on", (await is(EXAMPLE[2][1])).ok);
  const hide = (hidden) => page.evaluate((v) => { Object.defineProperty(document, "hidden", { configurable: true, get: () => v }); document.dispatchEvent(new Event("visibilitychange")); }, hidden);
  await hide(true); await later(3 * ROUND + 1300); say("so it does behind another tab", (await is(EXAMPLE[2][1])).ok);
  await hide(false); await later(1000); say("and goes on after that", (await is(EXAMPLE[3][1])).ok);

  // With the keyboard: Enter stops it, Space lets it go on.
  say("the button says that it can be stopped", await button.innerText() === "暫停" && await button.evaluate((n) => n.offsetHeight >= 44 && n.offsetWidth >= 44));
  await $("[data-signin]").last().evaluate((n) => n.blur()); await $(".ab-hero .ab-cta").focus(); await page.keyboard.press("Tab");
  say("Tab leads to it, and that shows", await button.evaluate((n) => { const s = getComputedStyle(n); return document.activeElement === n && s.outlineStyle === "solid" && parseFloat(s.outlineWidth) >= 2 && s.outlineColor !== getComputedStyle(document.querySelector(".ab-demo")).backgroundColor; }));
  await later(500); await page.keyboard.press("Enter");
  say("stopped, it says that it can be played", await button.innerText() === "播放");
  await later(3 * ROUND + 1000); say("stopped, it stands still", (await is(EXAMPLE[3][1])).ok);
  const paper = async (when) => { await page.emulateMedia({ media: "print" }); const now = await is(WHOLE); say(`on paper it is whole, ${when}`, now.ok && await demo.evaluate((n) => +n.dataset.step < 5), now.got); await page.emulateMedia({ media: "screen" }); };
  await paper("printed half way");
  await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })); await told(page);
  await demo.evaluate((n) => n.scrollIntoView({ block: "center", behavior: "instant" })); await told(page);
  await hide(true); await hide(false); await later(ROUND + 1000);
  say("also after it was out of sight and behind another tab", (await is(EXAMPLE[3][1])).ok);
  await button.focus(); await page.keyboard.press("Space"); await later(900);
  say("played again, it goes on from there", (await is(EXAMPLE[4][1])).ok && await button.innerText() === "暫停");
  // Stopped half way through a movement, it stops there.
  await later(200); await is(WHOLE); await later(5600);
  const held = await page.evaluate(() => {
    const demo = document.querySelector(".ab-demo"), plan = demo.querySelector(".ab-plan"), going = demo.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition);
    demo.querySelector(".ab-play").click();
    return { going: going.length, plays: demo.getAnimations({ subtree: true }).filter((a) => a.playState !== "paused").length, plan: getComputedStyle(plan).opacity };
  });
  say("stopped half way through a movement, that stops too", held.going > 0 && held.plays === 0, held);

  await paper("also in the middle of a movement");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const now = await is(WHOLE); say("no movement wanted, asked for while it is open: whole, with no button", now.ok && await until(() => button.isHidden()), now.got);
  say("and all of it is where it was", await lies() === first);
  await later(ROUND + 500); say("and stays so", (await is(WHOLE)).ok);
});
await part("example, a window lower than the card", { signedIn: false, viewport: { width: 390, height: 300 } }, async (b) => {
  const { demo, is, later } = await example(b);
  const share = await demo.evaluate((n) => { const top = n.getBoundingClientRect().top - 60; scrollBy({ top, behavior: "instant" }); return (innerHeight - 60) / n.offsetHeight; }); await told(b.page);
  await later(400); const now = await is(EXAMPLE[1][1]);
  check("example, a window lower than the card: it plays though the window never has four tenths of it", now.ok && share < .55, [share, now.got]);
});
await part("example, no movement wanted", { signedIn: false, reducedMotion: "reduce" }, async (b) => {
  const { button, is, demo } = await example(b, { still: true }), now = await is(WHOLE);
  check("example, no movement wanted: whole from the start, at no step, with no button", now.ok && await demo.getAttribute("data-step") === null && await button.isHidden(), now.got);
});
await part("example, without scripts", { signedIn: false, javaScriptEnabled: false }, async (b) => {
  const { page, $ } = b;
  await page.goto(`${home}about/`); await $(".ab-demo").waitFor();
  const now = await page.evaluate(seenOf);
  check("example, without scripts: the three messages and the plan have their places, without words, which come from i18n.js, and no button", now === WHOLE && await $(".ab-plan").isVisible() && await $(".ab-play").isHidden(), now);
});
for (const lang of ["zh-Hant", "en"]) for (const width of [360, 390]) await part(`example, ${lang}, ${width} wide`, { hasTouch: true, ...(engine !== "firefox" && { isMobile: true }), signedIn: false, viewport: { width, height: 740 } }, async (b) => {
  const { page, $ } = b, say = (what, ok, more) => check(`example, ${lang}, ${width} wide: ${what}`, ok, more);
  const { demo, is } = await example(b, { lang });
  await demo.evaluate((n) => n.scrollIntoView({ block: "center", behavior: "instant" })); await told(page);
  const at = await page.evaluate(() => {
    const box = (s) => document.querySelector(`.ab-demo ${s}`).getBoundingClientRect(), card = document.querySelector(".ab-demo").getBoundingClientRect(), second = ".msg:nth-child(2)", first = ".msg:nth-child(1)";
    return { page: document.documentElement.scrollWidth - innerWidth, over: [...document.querySelectorAll(".ab-demo *")].filter((n) => n.checkVisibility() && !n.closest("thead")).filter((n) => { const r = n.getBoundingClientRect(); return r.right > card.right + .5 || r.left < card.left - .5 || n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== "visible"; }).map((n) => n.className || n.localName),
      left: ["ok", "seen"].map((s) => box(`${second} .${s} .icon`).left - box(`${second} .text`).left), right: ["ok", "seen"].map((s) => box(`${first} .${s} > :last-child`).right - box(`${first} .text`).right), face: box(`${second} .face`).width, handle: document.querySelector(".ab-demo .at").checkVisibility() };
  });
  say("nothing goes sideways, not the page and nothing in the card", at.page <= 0 && !at.over.length, at);
  say("the line below a message is in line with it", [...at.left, ...at.right].every((x) => Math.abs(x) <= 1), at);
  say("a small face, and no handle beside the name", at.face === 28 && !at.handle, at);
  await $(".ab-play").click(); // in the other language as well, and stopped all the while
  const words = lang === "en" ? ["Play", "播放"] : ["播放", "Play"];
  say("the button is in the language", await $(".ab-play").innerText() === words[0]);
  await $("[data-lang]").selectOption(lang === "en" ? "zh-Hant" : "en");
  say("and in the other one, once that is picked", await until(async () => await $(".ab-play").innerText() === words[1]) && (await is("1")).ok && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

// The plan in it is what a channel makes of the same table: a change of one has to be made to the other.
const planned = (within) => {
  const card = document.querySelector(`${within} .itinerary`), table = document.querySelector(`${within} table`);
  if (!table) return null;
  // Tags, attributes and words. What only puts the words of a language in place is left out.
  const tree = (n) => n.nodeType === 3 ? n.data : n.nodeType !== 1 ? "" : n.matches("span[data-i18n]") ? n.textContent
    : `<${[n.localName, ...[...n.attributes].filter((a) => a.value && a.name !== "data-i18n").map((a) => `${a.name}=${a.value}`).sort()].join(" ")}>${[...n.childNodes].map(tree).join("")}</>`;
  const looks = ["display", "position", "float", "color", "backgroundColor", "fontSize", "fontWeight", "lineHeight", "fontVariantNumeric", "textAlign", "whiteSpace", "overflowWrap", "minWidth", "maxWidth", "columnGap", "padding", "margin", "border", "borderRadius", "clipPath", "boxShadow"];
  // The card itself has no words of its own, and the size of those around it is not its own either.
  const at = (n) => `${n.localName}.${n.className} ${n.closest("tr")?.rowIndex ?? ""}`, styles = {}, all = [table.parentElement, ...table.parentElement.querySelectorAll(":not([data-i18n]), th")];
  for (const [i, n] of all.entries()) {
    const own = getComputedStyle(n), line = getComputedStyle(n, "::after");
    styles[`${i} ${at(n).replace(/ ?short/, "")}`] = [...looks.filter((k) => i || !/^(fontSize|lineHeight)$/.test(k)).map((k) => `${k} ${own[k]}`), ...(line.content === "none" ? [] : ["position", "backgroundColor", "top", "bottom", "left", "width"].map((k) => `line ${k} ${line[k]}`))];
  }
  const text = table.closest(".text"), s = getComputedStyle(text), room = text.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
  return { tree: tree(table.parentElement).replace(/>\s+</g, "><"), styles, times: [...table.querySelectorAll(".hours")].map((n) => n.getBoundingClientRect().width).join(), wide: !!card && Math.abs(card.getBoundingClientRect().width - Math.min(416, room)) <= 1 };
};
for (const width of [360, 1280]) await part(`example, as in a channel, ${width} wide`, { viewport: { width, height: 800 }, reducedMotion: "reduce" }, async ({ p, page, $ }) => {
  for (const [lang, { text }] of [["zh-Hant", zhHant], ["en", en]]) {
    const say = (what, ok, more) => check(`example, as in a channel, ${width} wide, ${lang}: ${what}`, ok, more), word = (k) => text[`about.demo.${k}`];
    p.tables.messages = [{ ...p.tables.messages[0], id: "trip", attachments: [], body: `${word("plan")}\n\n| ${word("time")} | ${word("place")} |\n|---|---|\n| 10:00 | 🦕 ${word("science")} |\n| 14:00 | 🖼️ ${word("art")} |\n| 16:00 | 🎭 ${word("opera")} |` }];
    const got = {};
    for (const [where, address, within] of [["channel", home, '.msg[data-id="trip"]'], ["about", `${home}about/`, ".ab-demo"]]) {
      await page.goto(`${address}?lang=${lang}`); await $(`${within} table`).waitFor(); await page.waitForLoadState("networkidle");
      for (const colorScheme of ["light", "dark"]) { await page.emulateMedia({ colorScheme }); await until(async () => await page.evaluate(() => document.documentElement.dataset.mode) === colorScheme); got[`${where} ${colorScheme}`] = await page.evaluate(planned, within); }
    }
    // "short" goes by how long the words are, and the page is written once for both languages. That it makes no difference here is seen in the styles.
    const same = (x) => lang === "en" ? x.replace(/(<td )class=short /g, "$1") : x;
    say("the same tags, classes, roles and words", same(got["channel light"].tree) === same(got["about light"].tree), [got["channel light"].tree, got["about light"].tree].join("\n  "));
    for (const colorScheme of ["light", "dark"]) {
      const there = got[`channel ${colorScheme}`], here = got[`about ${colorScheme}`];
      const other = [...new Set([...Object.keys(there.styles), ...Object.keys(here.styles)])].flatMap((k) => { const [x, y] = [there.styles[k] ?? [], here.styles[k] ?? []]; return x.join() === y.join() ? [] : [`${k}: ${x.filter((v) => !y.includes(v)).join("; ")} | ${y.filter((v) => !x.includes(v)).join("; ")}`]; });
      say(`${colorScheme}, the same look`, !other.length && there.times === here.times && there.times && there.wide && here.wide, [there.times, here.times, there.wide, here.wide, ...other].join("\n  "));
    }
    say("light and dark are two", JSON.stringify(got["about light"].styles) !== JSON.stringify(got["about dark"].styles));
  }
});

// ---- signing in with a password: only for an address that asks for it, docs/reviewer-account.md ----
const BY_PASSWORD = "signin=password", SECRET = "sample-pass-1", RIGHT = "demo@example.com";
// As Auth answers: the same for a wrong password and for an address without an account.
const passwords = (p, req) => {
  const url = new URL(req.url());
  if (url.pathname !== "/auth/v1/token" || url.searchParams.get("grant_type") !== "password") return answer(p, req);
  const { email, password } = req.postDataJSON();
  return email === RIGHT && password === SECRET ? [200, session] : [400, { code: "invalid_credentials", msg: "Invalid login credentials" }];
};
const byPassword = async ({ $ }, email, password) => { await $("#password-email").fill(email); await $("#password").fill(password); await $("#password-go").click(); };
await part("password, not asked for", { signedIn: false }, async ({ page, $ }) => {
  for (const [what, address] of [["the usual address", home], ["another word", `${home}?signin=mail`], ["the word in other letters", `${home}?signin=Password`]]) {
    await page.goto(address); await $("#login-form").waitFor();
    check(`password, ${what}: no field for one`, await $("#login-password").isHidden() && await $("input[type=password]:visible").count() === 0);
  }
  await page.goto(consent); await $("#msg a").waitFor();
  check("password, the consent page: nothing about it", !/密碼/.test(await $("body").innerText()));
});
await part("password, signing in", { signedIn: false, answers: passwords, fine: /status of (400|429|503)/ }, async (b) => {
  const { page, $, call } = b;
  await page.goto(`${home}?${BY_PASSWORD}`); await $("#login-password").waitFor();
  await shot(b, "password");
  check("password: the fields, and not the form for the mail", await $("#login-form").isHidden() && await $("#login-code").isHidden() && await $("#password").getAttribute("autocomplete") === "current-password");
  const said = [];
  for (const [email, password] of [[RIGHT, "not-it"], ["nobody@example.com", SECRET]]) {
    await byPassword(b, email, password);
    await until(async () => await $("#password-msg").isVisible() && await $("#password-msg").innerText());
    said.push(await $("#password-msg").innerText());
    check(`password, ${email}: refused, the box is empty and has the focus`, await $("#password").inputValue() === "" && await page.evaluate(() => document.activeElement.id) === "password");
  }
  check("password: a wrong one and an unknown address get the same words", said[0] === "Email 或密碼不對。" && said[1] === said[0], said);
  await shot(b, "password-wrong");
  await byPassword(b, ` ${RIGHT} `, SECRET);
  await $("#messages .msg").first().waitFor();
  check("password: the right one signs in, and the address no longer asks for it", page.url() === home, page.url());
  check("password: no mail was sent and no account made", !call("POST", "/auth/v1/otp").length && !call("POST", "/auth/v1/signup").length);
  const kept = await page.evaluate(() => [location.href, JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), JSON.stringify(history.state), document.getElementById("password").value].join("\n"));
  check("password: it is kept nowhere", !kept.includes(SECRET));
});
for (const [what, got, words] of [["too many tries", [429, { code: "over_request_rate_limit", msg: "Request rate limit reached" }], "試太多次了"], ["the server is down", [503, { msg: "down" }], "沒有登入成功"], ["no network", null, "沒有登入成功"]]) {
  await part(`password, ${what}`, { signedIn: false, fine: /status of (429|503)|ERR_FAILED|Failed to (load|fetch)|Load failed|NetworkError|access control checks|status of 0|CORS request did not succeed/, answers: (p, req) => new URL(req.url()).pathname === "/auth/v1/token" ? got : answer(p, req) }, async (b) => {
    await b.page.goto(`${home}?${BY_PASSWORD}`); await b.$("#login-password").waitFor();
    await byPassword(b, RIGHT, SECRET);
    check(`password, ${what}: says that, and not that the password is wrong`, await until(async () => (await b.$("#password-msg").innerText()).includes(words)), await b.$("#password-msg").innerText());
  });
}
// The three ways from the consent page; docs/reviewer-account.md names the first two.
for (const [what, walk] of [
  ["its address with the word added", async ({ page, $ }) => { await page.goto(consent); await $("#msg a").waitFor(); await page.goto(`${consent}&${BY_PASSWORD}`); await $("#msg a").click(); }],
  ["the sign-in address in the same browser", async ({ page, $ }) => { await page.goto(consent); await $("#msg a").waitFor(); await page.goto(`${home}?${BY_PASSWORD}`); }],
  ["Auth's redirect to the main page", async ({ page, $ }) => { await page.goto(`${home}?authorization_id=auth1&${BY_PASSWORD}`); await $("#msg a").click(); }],
]) await part(`password, from the consent page: ${what}`, { signedIn: false, answers: passwords }, async (b) => {
  await walk(b);
  await b.$("#login-password").waitFor();
  await byPassword(b, RIGHT, SECRET);
  await b.$("#approve").waitFor();
  check(`password, ${what}: back on the consent page, for the same request`, b.page.url() === consent, b.page.url());
});
await part("password, consent never leads elsewhere", { signedIn: false }, async ({ page, $ }) => {
  for (const word of ["https://evil.example/", "//evil.example", "password&next=https://evil.example/"]) {
    await page.goto(`${consent}&signin=${word}`); await $("#msg a").waitFor();
    const href = await $("#msg a").evaluate((a) => a.href);
    check(`password, consent with signin=${word}: the link stays here`, href === home || href === `${home}?${BY_PASSWORD}`, href);
  }
});
for (const [button, action] of [["#approve", "approve"], ["#deny", "deny"]]) {
  let down = [[500, { msg: "down" }], null]; // first an error, then no network, then it works
  await part(`consent, ${action}`, { fine: /Failed to load resource|consent.*(access control|due to)|NetworkError|Cross-Origin Request/i, answers: (p, req) => req.url().endsWith("/consent") ? (down.length ? down.shift() : [200, { redirect_url: `https://agent.example/cb?did=${action}` }]) : answer(p, req) }, async (b) => {
    const { page, $, call } = b;
    await page.goto(consent);
    await $("#details").waitFor();
    check(`consent, ${action}: shows who asks`, (await $("#info").innerText()).includes("Sample Agent") && (await $("#info").innerText()).includes("demo@example.com"));
    if (action === "approve") { await shot(b, "consent"); check("consent: its styles apply", await $("#details .row button").first().evaluate((b) => getComputedStyle(b.parentElement).display) === "flex"); }
    for (const why of ["an error", "no network"]) {
      const said = await $("#msg").innerText();
      await $(button).click();
      check(`consent, ${action}: after ${why} it says so and the buttons work again`, await until(async () => await $("#msg").innerText() !== said && await $("#approve").isEnabled() && await $("#deny").isEnabled()));
    }
    await $(button).click();
    await page.waitForURL(`https://agent.example/cb?did=${action}`);
    const sent = call("POST", "/auth/v1/oauth/authorizations/auth1/consent"), h = sent.at(-1)?.headers() ?? {};
    check(`consent, ${action}: the right request`, sent.length === 3 && sent.every((r) => r.postData() === JSON.stringify({ action })) && h.apikey === SUPABASE_PUBLISHABLE_KEY && h.authorization === `Bearer ${token}`, h);
  });
}
// Where the agent's bot goes. `answers`: "auto" as Auth answers when the agent was allowed before.
const LONG_PLACE = "一個名字特別長的工作區，專門用來確認超過一行的時候畫面不會被撐開也不會被切掉，後面還有字 workspace-with-a-very-long-name";
const BACK = "https://agent.example/cb?code=c1&state=s1", auto = (p, req) => /authorizations\/auth1$/.test(req.url()) ? [200, { redirect_url: BACK }] : answer(p, req);
const YES = "/auth/v1/oauth/authorizations/auth1/consent", CHOOSE = "/functions/v1/api/owner/mcp/workspace", ASK = `${CHOOSE}s`;
const allowed = (p, req) => req.url().endsWith("/consent") ? [200, { redirect_url: "https://agent.example/cb?did=approve" }] : answer(p, req);
const at = (b, hub) => { Object.assign(b.p.hub, hub); return b.page.goto(consent); };
await part("consent, one workspace", { answers: allowed }, async (b) => {
  const { page, $, p, call } = b;
  await at(b, { "/owner/mcp/workspaces": places(["<b>小安</b>"]) }); await $("#details").waitFor();
  check("consent, one: its name is there, as text", (await $("#info dd").last().innerText()) === "<b>小安</b>" && await $("#info b").count() === 0 && await $("#place").isHidden(), await $("#info").innerHTML());
  check("consent, one: asked for this agent, by the id Auth gave", call("POST", ASK)[0].postData() === JSON.stringify({ client_id: "client1" }), call("POST", ASK)[0].postData());
  await $("#approve").click(); await page.waitForURL("https://agent.example/cb?did=approve");
  const order = p.calls.map((r) => new URL(r.url()).pathname).filter((x) => [CHOOSE, YES].includes(x));
  check("consent, one: written down first, then allowed", order.join() === [CHOOSE, YES].join() && call("POST", CHOOSE)[0].postData() === JSON.stringify({ client_id: "client1", workspace_id: "w1" }), order);
});
await part("consent, several workspaces", { answers: allowed, fine: /Failed to load resource/ }, async (b) => {
  const { page, $, p, call } = b;
  await at(b, { "/owner/mcp/workspaces": places(["Home", LONG_PLACE, "Studio"]) }); await $("#details").waitFor();
  check("consent, several: all are there and none is picked", (await $("#places b").allInnerTexts()).join() === ["Home", LONG_PLACE, "Studio"].join() && await $("#places input:checked").count() === 0);
  check("consent, several: the group has a name, and says which one is someone else's", await page.getByRole("group", { name: "要加到哪個工作區？" }).count() === 1 && (await $("#places .help").allInnerTexts()).join() === "別人邀請你加入的" && await $("#places .kind").nth(2).locator(".help").count() === 1);
  await $("#approve").click();
  check("consent, several: Allow without one says what is missing, and allows nothing", (await $("#place-msg").innerText()).includes("先選一個工作區") && !call("POST", YES).length && !call("POST", CHOOSE).length && await $("#places input").first().evaluate((n) => n === document.activeElement));
  await $("#places .kind").nth(1).click();
  check("consent, several: the reason goes when one is picked", await $("#place-msg").innerText() === "");
  p.hub["/owner/mcp/workspace"] = () => [500, { error: "internal_error", message: "internal error" }];
  await $("#approve").click(); await $("#msg:not(:empty)").waitFor();
  check("consent, several: when it can't be written down nothing is allowed", !call("POST", YES).length && await $("#approve").isEnabled() && page.url() === consent, call("POST", YES).length);
  p.hub["/owner/mcp/workspace"] = () => [403, { error: "forbidden", message: "workspace owner or admin required" }];
  p.hub["/owner/mcp/workspaces"] = places(["Home", "Other"]);
  await $("#approve").click(); await until(async () => await $("#places b").count() === 2);
  check("consent, several: no admin there any more: shown anew, with nothing picked", (await $("#places b").allInnerTexts()).join() === "Home,Other" && await $("#places input:checked").count() === 0 && (await $("#msg").innerText()).includes("變了") && !call("POST", YES).length);
  p.hub["/owner/mcp/workspace"] = (x) => ({ workspace_id: x.workspace_id });
  await $("#places input").nth(1).check(); await $("#approve").click(); await page.waitForURL("https://agent.example/cb?did=approve");
  check("consent, several: the one that was picked", call("POST", CHOOSE).at(-1).postData() === JSON.stringify({ client_id: "client1", workspace_id: "w2" }) && call("POST", YES).length === 1);
});
await part("consent, chosen before", { answers: allowed }, async (b) => {
  await at(b, { "/owner/mcp/workspaces": places(["Home", "Studio"], { chosen: "w2" }) }); await b.$("#details").waitFor();
  check("consent, chosen before: that one is picked", await b.$("#places input:checked").inputValue() === "w2");
});
// Where a bot of this agent is now: in that workspace, as @sample unless said.
const inPlace = (i, name, handle = "sample") => ({ workspace_id: `w${i}`, workspace_name: name, handle, display_name: "Sample Agent" });
const own = (...names) => names.map(([name, handle = null], i) => ({ id: `w${i + 1}`, name, mine: true, handle }));
const written = (to) => JSON.stringify({ client_id: "client1", workspace_id: to });
await part("consent, connected", { answers: allowed }, async (b) => {
  const { page, $, call } = b, connected = inPlace(2, "Studio");
  const workspaces = own(["Home", "sample2"], ["Studio", "sample"], [LONG_PLACE]);
  await at(b, { "/owner/mcp/workspaces": places([], { workspaces, chosen: "w1", connected }) }); await $("#details").waitFor();
  check("consent, connected: where it is now is picked and says so, whatever was picked before", await $("#places input:checked").inputValue() === "w2" && (await $("#places .kind").nth(1).locator(".help").allInnerTexts()).join() === "目前在這裡" && await $("#places .help").count() === 1);
  check("consent, connected: asked as a second sign-in, not as joining", await page.getByRole("group", { name: "要在哪個工作區用它？" }).count() === 1 && !(await $("#info").innerText()).includes("工作區"), await $("#details").innerText());
  check("consent, connected: picking where it is changes nothing, and says so", await $("#moves").innerText() === "什麼都不會變。" && await $("#starts").isHidden() && await $("#moves[aria-live=polite]").count() === 1);
  await $("#places input").first().check();
  const said = await $("#moves").innerText();
  check("consent, connected: another says before Allow that it takes up its bot there", said.includes("改用「Home」原本的 @sample2") && /「Studio」的 @sample 停止收訊息.*名字和頻道都留著/.test(said) && said.includes("逾時") && said.includes("重新登入") && !said.includes("管理員") && await $("#starts").isHidden(), said);
  check("consent, connected: how to have both is folded away", await $("#moves .learn-more p").isHidden());
  await $("#moves .learn-more summary").click();
  check("consent, connected: and opens", (await $("#moves .learn-more p").innerText()).includes("另一個連線"));
  await $("#places input").nth(2).check();
  check("consent, connected: where it has no bot, a new one is said, with the channels it starts in", (await $("#moves").innerText()).includes(`會在「${LONG_PLACE}」新增一個 bot`) && await $("#starts").isVisible(), await $("#moves").innerText());
  await $("#places input").nth(1).check(); await $("#approve").click(); await page.waitForURL("https://agent.example/cb?did=approve");
  check("consent, connected: where it is, is written down too", call("POST", CHOOSE).at(-1).postData() === written("w2"));
  await at(b, { "/owner/mcp/workspaces": places([], { workspaces, connected }) }); await $("#details").waitFor();
  await $("#places input").first().check(); await $("#approve").click(); await page.waitForURL("https://agent.example/cb?did=approve");
  check("consent, connected: and so is another", call("POST", CHOOSE).at(-1).postData() === written("w1"));
});
await part("consent, connected where only a member", { answers: allowed }, async (b) => {
  const { page, $, call } = b;
  await at(b, { "/owner/mcp/workspaces": places(["Home", "Other"], { connected: inPlace(9, "Team") }) }); await $("#details").waitFor();
  check("consent, not an admin there: it is still there to pick, on top", (await $("#places b").allInnerTexts()).join() === "Team,Home,Other" && await $("#places input:checked").inputValue() === "w9" && (await $("#places .kind").first().locator(".help").allInnerTexts()).join() === "目前在這裡,別人邀請你加入的");
  await $("#places input").nth(1).check();
  check("consent, not an admin there: leaving says that coming back needs help", (await $("#moves").innerText()).includes("你不是「Team」的管理員"), await $("#moves").innerText());
  await $("#places input").first().check(); await $("#approve").click(); await page.waitForURL("https://agent.example/cb?did=approve");
  check("consent, not an admin there: staying is written down", call("POST", CHOOSE).at(-1).postData() === written("w9"));
});
await part("consent, connected, one workspace", { answers: allowed }, async (b) => {
  const { page, $, call } = b;
  await at(b, { "/owner/mcp/workspaces": places(["Home"], { connected: inPlace(1, "Home") }) }); await $("#details").waitFor();
  check("consent, connected, one: nothing about another workspace", (await $("#info dd").last().innerText()) === "Home" && await $("#place").isHidden() && await $("#place-note").isHidden() && await $("#starts").isHidden(), await $("#details").innerText());
  await $("#approve").click(); await page.waitForURL("https://agent.example/cb?did=approve");
  check("consent, connected, one: written down, then allowed", call("POST", CHOOSE).at(-1).postData() === written("w1") && call("POST", YES).length === 1);
});
await part("consent, nowhere to go", { answers: allowed }, async (b) => {
  const { $ } = b;
  await at(b, { "/owner/mcp/workspaces": places([], { problem: "workspace_needed" }) }); await $("#details").waitFor();
  check("consent, only a member: says so before anything is allowed", (await $("#place-note").innerText()).includes("只是一般成員") && await $("#approve").isDisabled() && await $("#deny").isEnabled());
  await at(b, { "/owner/mcp/workspaces": places([], { problem: "invite_required" }) }); await $("#details").waitFor();
  check("consent, no invite code yet: says that", (await $("#place-note").innerText()).includes("邀請碼") && await $("#approve").isDisabled());
  await at(b, { "/owner/mcp/workspaces": places([]) }); await $("#details").waitFor();
  check("consent, no workspace yet: says that one will be made", (await $("#info dd").last().innerText()).includes("會幫你建一個") && await $("#approve").isEnabled());
});
// The language menu under the card, on a phone.
for (const width of [320, 360, 390]) for (const locale of ["zh-TW", "en-US"]) {
  const name = `consent, language menu, ${width} ${locale}`;
  await part(name, { viewport: { width, height: 740 }, hasTouch: true, locale, ...(engine !== "firefox" && { isMobile: true }) }, async (b) => {
    const { page, $ } = b, select = $(".lang select"), arrow = $(".lang .i-fold");
    await at(b, { "/owner/mcp/workspaces": places(["Home"]) }); await $("#details").waitFor();
    const measure = () => page.evaluate(() => {
      const box = (q) => document.querySelector(q)?.getBoundingClientRect().toJSON();
      return { height: box(".lang select").height, scroll: document.documentElement.scrollWidth, width: innerWidth, card: box("main"), select: box(".lang select"), arrow: box(".lang .i-fold") };
    });
    const inside = ({ card }, r) => r && r.width > 0 && r.left >= card.left && r.right <= card.right && r.top >= card.top && r.bottom <= card.bottom;
    const seen = await measure();
    check(`${name}: high enough for a finger`, seen.height >= 44, seen.height);
    // Chromium and Firefox take min-height on a select as the system draws it, WebKit does not: this is red in them too.
    check(`${name}: not drawn by the system, which in WebKit ignores the height, so it has an arrow of its own`, await select.evaluate((n) => getComputedStyle(n).appearance) === "none" && await arrow.isVisible());
    check(`${name}: the menu and its arrow are in the card, and the page does not scroll sideways`, inside(seen, seen.select) && inside(seen, seen.arrow) && seen.scroll <= seen.width, seen);
    // elementFromPoint sees only what is on the screen: scrolled to first.
    check(`${name}: a press on the arrow reaches the menu`, !!seen.arrow && await arrow.evaluate((n) => { n.scrollIntoView({ block: "center" }); const r = n.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.matches(".lang select"); }));
    const [other, words] = locale === "zh-TW" ? ["en", en] : ["zh-Hant", zhHant];
    await select.selectOption(other);
    check(`${name}: another language is taken up`, await until(async () => await $("#approve").innerText() === words.text["oauth.allow"]), await $("#approve").innerText());
    const after = await measure();
    check(`${name}: and still fits`, after.height >= 44 && inside(after, after.select) && inside(after, after.arrow) && after.scroll <= after.width, after);
    await shot(b, `consent-language-${width}-${locale}`);
  });
}
await part("consent, allowed before", { answers: auto }, async (b) => {
  const { page, $, p, call } = b;
  await at(b, { "/owner/mcp/workspaces": places(["Home"], { chosen: "w1", connected: inPlace(1, "Home") }) }); await page.waitForURL(BACK);
  check("consent, allowed before: a connected bot with one workspace goes on at once", call("POST", ASK).at(-1).postData() === JSON.stringify({ authorization_id: "auth1" }) && !call("POST", CHOOSE).length);
  await at(b, { "/owner/mcp/workspaces": places(["Home"], { connected: inPlace(1, "Home") }) }); await page.waitForURL(BACK);
  check("consent, allowed before: a move never finished, to a place that is gone, is taken back before going on", call("POST", CHOOSE).map((r) => r.postData()).join() === written("w1"));
  await at(b, { "/owner/mcp/workspaces": places(["Home"], { connected: inPlace(9, "Team") }) }); await $("#details").waitFor();
  check("consent, allowed before, only a member where it is and one place of their own: that is a choice too", page.url() === consent && (await $("#places b").allInnerTexts()).join() === "Team,Home");
  await at(b, { "/owner/mcp/workspaces": places(["Home", "Studio"], { chosen: "w1", connected: inPlace(2, "Studio") }) }); await $("#details").waitFor();
  check("consent, allowed before, connected with two: it stops to ask, where it is picked", page.url() === consent && await $("#places input:checked").inputValue() === "w2" && call("POST", CHOOSE).length === 1, page.url());
  await $("#places input").first().check(); await $("#approve").click(); await page.waitForURL(BACK);
  check("consent, allowed before, connected: the other is written down, then on with Auth's answer", call("POST", CHOOSE).at(-1).postData() === written("w1") && !call("POST", YES).length);
  await at(b, { "/owner/mcp/workspaces": places(["Home"], { chosen: "w1" }) }); await page.waitForURL(BACK);
  check("consent, allowed before: so does one whose only place is the one they chose", true);
  await at(b, { "/owner/mcp/workspaces": places(["Home"]) }); await $("#details").waitFor();
  check("consent, allowed before, the chosen one is gone and one is left: says which, and does not go on by itself", (await $("#info dd").last().innerText()) === "Home" && page.url() === consent, page.url());
  await $("#approve").click(); await page.waitForURL(BACK);
  check("consent, allowed before, one is left: written down when they allow it", call("POST", CHOOSE).at(-1).postData() === JSON.stringify({ client_id: "client1", workspace_id: "w1" }));
  await at(b, { "/owner/mcp/workspaces": places(["Home", "Studio"], { chosen: "w1" }) }); await $("#details").waitFor();
  check("consent, allowed before, with several: it asks, for the agent and address it knows", (await $("#title").innerText()).includes("Sample Agent") && (await $("#info").innerText()).includes("https://agent.example/cb") && !(await $("#info").innerText()).includes("code="), await $("#info").innerText());
  await $("#places input").nth(1).check(); await $("#approve").click(); await page.waitForURL(BACK);
  check("consent, allowed before: written down, then on with Auth's answer", call("POST", CHOOSE).at(-1).postData() === JSON.stringify({ client_id: "client1", workspace_id: "w2" }) && !call("POST", YES).length);
  await page.goto(consent); await $("#details").waitFor(); await $("#deny").click(); await page.waitForURL(/error=/);
  check("consent, allowed before: a no takes the code away", page.url() === "https://agent.example/cb?state=s1&error=access_denied", page.url());
});

await part("messages", {}, async (b) => {
  const { page, $, p } = b;
  await enter(b);
  const m1 = $("#messages .msg").first();
  check("messages: bold, code and a table", await m1.locator("b", { hasText: "三個" }).count() && await m1.locator("code", { hasText: "make plan" }).count() && await m1.locator("td", { hasText: "科博館" }).count());
  const margins = await m1.locator(".item").evaluateAll((all) => all.map((n) => parseFloat(getComputedStyle(n).marginLeft)));
  check("messages: a list inside a list is indented", margins.length === 3 && margins[0] === 0 && margins[1] > 5 && margins[2] > margins[1], margins);
  await until(() => p.sockets.some((s) => s.joined.length));
  arrive(p, { ...p.tables.messages[0], id: "live1", body: "剛到的訊息", created_at: iso() });
  check("messages: one that arrives shows without a reload", await until(() => $("#messages .msg", ).filter({ hasText: "剛到的訊息" }).count()));
  await $("#body").fill("@scout 你好");
  await $("#send-btn").click();
  check("messages: one that is sent shows", await until(() => $("#messages .msg").filter({ hasText: "你好" }).count()) && await until(() => b.call("POST", "/rest/v1/messages")[0]?.postDataJSON().body === "@scout 你好")); // it shows before it is sent
  // The copy button, with the Clipboard API and without it (a hidden text field with styles of its own).
  await $("#add-open").click(); await $("#pick-mcp").click();
  for (const way of ["the clipboard", "the old way"]) {
    if (way === "the old way") await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true }); document.addEventListener("copy", () => { const n = document.activeElement, s = getComputedStyle(n); window.copied = [n.value, s.position, s.opacity]; }); });
    await $("#mcp-copy").click();
    if (way === "the clipboard") check("messages: the copy button copies", await until(() => $("#mcp-copy.done").count()));
  }
  const [text, ...style] = await page.evaluate(() => window.copied ?? []);
  check("messages: the old way's text field has the text and its styles", text === await $("#mcp-url").innerText() && style.join() === "fixed,0", [text, ...style]);
});

// A day's plan, written as a table, is drawn as a timeline (tableView in message-text.js).
const UNBROKEN = "Donaudampfschifffahrtselektrizitaetenhauptbetriebswerkbauunterbeamtengesellschaft";
const DAY = `| 時間 | 地點 | 說明 | 交通 |\n|---|---|---|---|\n| 10:00 | 🦕 科博館 | 看恐龍，[訂票](https://example.com/a) | @scout 開車 |\n| 10:00 AM – 12:30 PM | 🖼️ ${"國立臺灣美術館與旁邊的綠園道還有".repeat(4)} | ${"慢慢看。".repeat(20)} | |\n| 14:00–16:00 | ${UNBROKEN} | | ${UNBROKEN} |\n| 9:30 | 🎭 歌劇院 | | |`;
const plans = (p, ...bodies) => { p.tables.messages = bodies.flatMap((body, i) => { const m = { ...p.tables.messages[0], id: `i${i}`, body, created_at: iso(300 - i) }; return [m, { ...m, id: `own${i}`, sender_kind: "human", sender_agent_id: null, sender_user_id: U }]; }); };
for (const [size, widths, options] of [["a phone", [320, 390], { hasTouch: true, ...(engine !== "firefox" && { isMobile: true }) }], ["wide", [1280], {}]]) await part(`itinerary, ${size}`, { ...options, viewport: { width: widths[0], height: 800 }, reducedMotion: "reduce" }, async (b) => {
  const { p, page, $ } = b;
  plans(p, DAY);
  await enter(b);
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    await until(() => page.evaluate((w) => document.documentElement.clientWidth === w, width));
    const { count, bad } = await page.evaluate((width) => {
      const bad = [], cards = [...document.querySelectorAll("#messages .itinerary")], say = (ok, ...what) => { if (!ok) bad.push(what.join(" ")); };
      const near = (a, b) => Math.abs(a - b) <= 1, box = (n) => n.getBoundingClientRect();
      const words = (n) => { // where its text is, without the picture
        const all = document.createTreeWalker(n, NodeFilter.SHOW_TEXT), range = document.createRange(), rects = [];
        for (let text; (text = all.nextNode());) if (!text.parentElement.closest(".picture")) { range.selectNodeContents(text); rects.push(...range.getClientRects()); }
        return rects.filter((r) => r.width > 1);
      };
      for (const n of [document.documentElement, document.querySelector("#messages"), ...cards, ...cards.map((c) => c.parentElement)]) say(n.scrollWidth <= Math.min(n.clientWidth, width), n.id || n.className || n.localName, "scrolls sideways", n.scrollWidth, n.clientWidth);
      for (const card of cards) {
        const own = card.closest(".me") ? "own" : "a bot's", c = box(card), pills = [...card.querySelectorAll(".hours")].map(box);
        say(c.left >= 0 && c.right <= width, own, "card is cut off", c.left, c.right);
        [...card.querySelectorAll("tbody tr")].forEach((tr, i, rows) => {
          const which = `${own} row ${i + 1}:`, [time, place, ...notes] = tr.cells, pill = pills[i], hours = words(time), name = words(place), picture = place.querySelector(".picture");
          say(new Set(hours.map((r) => Math.round(r.top))).size === 1 && near(pill.height, 24), which, "the time is on more than one line", pill.height);
          say(hours.every((r) => r.left >= pill.left && r.right <= pill.right) && pill.left > c.left && pill.right < c.right, which, "the time is cut off");
          say(near(pill.left, pills[0].left) && near(pill.width, pills[0].width), which, "the times differ in width", pill.width, pills[0].width);
          say(name.length && name.every((r) => r.left >= pill.right && r.right <= c.right) && near(box(place).top, pill.top), which, "the place is not right of the time");
          if (picture) say(name.every((r) => r.right <= box(picture).left || (r.top + r.bottom) / 2 > box(picture).bottom) && box(picture).right < c.right && near(box(picture).top, pill.top), which, "the picture is on the place, or outside");
          let under = box(place).bottom;
          for (const note of notes) { const r = box(note); say(r.top >= under - 1 && words(note).every((w) => w.left >= pill.right && w.right <= c.right), which, "a note is not below the place"); under = r.bottom; }
          say(under <= box(tr).bottom && box(tr).bottom <= (rows[i + 1] ? box(rows[i + 1]).top : c.bottom) + 1, which, "lies over what is below");
          const line = getComputedStyle(time, "::after"), t = box(time), top = t.top + parseFloat(line.top), left = t.left + parseFloat(line.left) + parseFloat(line.width) / 2;
          if (rows[i + 1]) say(near(top, pill.bottom) && near(top + parseFloat(line.height), pills[i + 1].top) && near(left, pill.left + pill.width / 2), which, "the line does not go from this time to the next", top, line.height, left);
          else say(line.content === "none", which, "a line after the last time");
        });
      }
      return { count: cards.length, bad };
    }, width);
    check(`itinerary, ${width} wide: nothing cut off, on top of another or scrolling sideways`, count === 2 && !bad.length, [count, ...bad].join("\n  "));
    await shot(b, `itinerary-${width}`);
  }
  if (size !== "wide") return;
  for (const device of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: device });
    const on = await until(() => page.evaluate((x) => document.documentElement.dataset.mode === x, device));
    const { count, bad } = await page.evaluate(() => {
      const pen = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
      const light = (...colours) => { // as they are seen, one over the other
        for (const x of ["#fff", ...colours]) { pen.fillStyle = x; pen.fillRect(0, 0, 1, 1); }
        const [r, g, b] = [...pen.getImageData(0, 0, 1, 1).data].map((v) => v / 255).map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
        return .2126 * r + .7152 * g + .0722 * b;
      };
      const bad = []; let count = 0;
      for (const theme of ["green", "pink", "purple", "amber", "blue"]) {
        document.documentElement.dataset.theme = theme;
        for (const [what, pseudo] of [[".hours"], ["td:nth-child(2)"], ["td:nth-child(3)"], ["td[data-label]", "::before"], ["td a"], ["td .at-bot"]]) {
          const all = document.querySelectorAll(`.itinerary :is(${what})`);
          if (!all.length) bad.push(`${what}: not there`);
          for (const n of all) {
            const ground = [getComputedStyle(n.closest(".itinerary")).backgroundColor, getComputedStyle(n).backgroundColor], colour = getComputedStyle(n, pseudo).color;
            const [x, y] = [light(...ground), light(...ground, colour)].sort((a, b) => b - a), got = (x + .05) / (y + .05);
            count++; if (got < 4.5) bad.push(`${theme}: ${what} ${colour} on ${ground.join(", ")}: ${got.toFixed(2)}`);
          }
        }
      }
      return { count, bad: [...new Set(bad)] };
    });
    check(`itinerary, ${device}, every set of colours: 4.5 for all there is to read`, on && count && !bad.length, [count, ...bad].join("\n  "));
    await shot(b, `itinerary-${device}`);
  }
});
await part("itinerary, read out, copied and changed", {}, async (b) => {
  const { p, page, $ } = b, row = (id) => $(`.msg[data-id="${id}"]`), table = (...rows) => ["| 時間 | 地點 | 說明 |", "|---|---|---|", ...rows].join("\n");
  const STOPS = ["| 10:00 | 🦕 科博館 | 看恐龍 |", "| 14:00–16:00 | **國美館** | |", "| 18:30 | 🎭 歌劇院 | 晚餐 |"];
  plans(p, `明天這樣走：\n\n${table(...STOPS)}\n\n要改再說。`, table(STOPS[0], "| 15:00 之後 | 國美館 | |"), table("| 10:00:01 | 啟動 | |", "| 10:00:02 | 完成 | |"), table(STOPS[0]));
  await enter(b);
  const kinds = (id) => row(id).locator(".table").evaluateAll((all) => all.map((n) => n.className).join());
  check("itinerary: what only looks like one stays a table", await kinds("i0") === "table itinerary" && await kinds("i1") === "table" && await kinds("i2") === "table", [await kinds("i0"), await kinds("i1"), await kinds("i2")]);

  const heard = await row("i0").locator("table").ariaSnapshot(), lines = heard.split("\n").map((s) => s.trim().replace(/^- /, ""));
  const cells = lines.filter((s) => /^(columnheader|cell)\b/.test(s)).map((s) => s.replace(/^(columnheader|cell)( "(.*?)")?.*$/, "$1 $3").trim());
  check("itinerary: read out as a table, in order", lines[0].startsWith("table") && lines.filter((s) => /^row\b/.test(s)).length === 4 && cells.join(" / ").replace(/ +/g, " ") === "columnheader 時間 / columnheader 地點 / columnheader 說明 / cell 10:00 / cell 🦕 科博館 / cell 說明 看恐龍 / cell 14:00–16:00 / cell 國美館 / cell / cell 18:30 / cell 🎭 歌劇院 / cell 說明 晚餐", heard);

  for (const part of [false, true]) {
    const got = await page.evaluate((part) => {
      const text = document.querySelector('.msg[data-id="i0"] .text'), card = text.querySelector(".itinerary"), chosen = getSelection(), cells = card.querySelectorAll("td"), at = () => [chosen.anchorNode, chosen.anchorOffset, chosen.focusNode, chosen.focusOffset];
      if (part) chosen.setBaseAndExtent(cells[1].lastChild, 1, cells[7].lastChild, 2); else chosen.selectAllChildren(text);
      card.classList.remove("itinerary"); const plain = String(chosen); card.classList.add("itinerary");
      const before = at(); let copied = {};
      addEventListener("copy", (e) => { copied = { text: e.clipboardData.getData("text/plain"), html: e.clipboardData.getData("text/html") }; }, { once: true }); // after the page's own
      document.execCommand("copy");
      return { plain, ...copied, back: card.className, same: at().every((x, i) => x === before[i]) };
    }, part);
    const says = part ? /館\s+看恐龍\s+14:00–16:00\s+國美館\s+18:30\s+🎭 歌$/ : /^明天這樣走：\s+時間\t地點\t說明\s*\n\s*10:00\t🦕 科博館\t看恐龍\s*\n\s*14:00–16:00\t國美館[^]*要改再說。\s*$/;
    check(`itinerary: ${part ? "a piece of one" : "a message with one"} is copied as the table it is`, got.text === got.plain && says.test(got.text) && /<table/.test(got.html) && !/itinerary/.test(got.html) && got.back === "table itinerary" && got.same, JSON.stringify(got));
  }

  // Written line by line: a table, and from the second stop on a timeline.
  await until(() => p.sockets.some((s) => s.joined.length));
  const rows = () => row("i3").locator("tbody tr").count(), write = (...stops) => { p.tables.messages.find((m) => m.id === "i3").body = table(...stops); tell(p, "UPDATE", "i3"); };
  const first = await kinds("i3");
  write(...STOPS.slice(0, 2));
  check("itinerary: a table with one stop is one from the second", first === "table" && await until(async () => await rows() === 2 && await kinds("i3") === "table itinerary"), [first, await kinds("i3")]);
  await page.evaluate(() => { window.back = 0; new MutationObserver(() => { for (const id of ["i0", "i3"]) if (!document.querySelector(`.msg[data-id="${id}"] .itinerary`)) window.back++; }).observe(document.querySelector("#messages"), { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] }); });
  write(...STOPS);
  const grown = await until(async () => await rows() === 3);
  p.tables.message_reactions.push({ message_id: "i0", channel_id: CH, emoji: "👍", user_id: null, agent_id: "a2", created_at: iso() }); tell(p, "UPDATE", "i0");
  arrive(p, { ...p.tables.messages[0], id: "next", body: "好", created_at: iso() });
  const redrawn = await until(async () => await row("i0").locator(".reaction").count() && await row("next").count());
  check("itinerary: it stays one while the message grows and others change", grown && redrawn && await kinds("i0") === "table itinerary" && await kinds("i3") === "table itinerary" && await page.evaluate(() => window.back) === 0, [grown, redrawn, await kinds("i0"), await kinds("i3"), await page.evaluate(() => window.back)]);
});

// An open file has a step of its own in the history, which knows the channel it was opened in.
await part("channel address", {}, async (b) => {
  const { p, page, $ } = b, [X, Y] = [1, 2].map((n) => `00000000-0000-4000-8000-00000000000${n}`), at = (id) => `${home}#c=${id}`, usual = p.tables.channels[0];
  p.tables.channels = [{ ...usual, id: X }, { ...usual, id: Y, name: "plans" }];
  p.tables.messages = p.tables.messages.filter((m) => m.id === "m4").flatMap((m) => [{ ...m, channel_id: X, body: "in general" }, { ...m, id: "y1", channel_id: Y, body: "in plans", attachments: [] }]);
  const shows = (text, id) => until(async () => (await $("#messages").innerText()).includes(text) && page.url() === at(id)), steps = () => page.evaluate(() => history.length);
  await page.goto(at(Y));
  check("channel address: a link opens its channel", await shows("in plans", Y), page.url());
  const n = await steps();
  await $("#channels button").filter({ hasText: "general" }).first().click();
  check("channel address: it follows the open one, without a step", await shows("in general", X) && await steps() === n, [page.url(), await steps(), n]);
  await $("#messages .photo").first().click(); await $("#viewer .stage img").waitFor();
  await page.evaluate((id) => document.querySelector(`#channels [data-id="${id}"] button`).click(), Y);
  await until(() => page.evaluate(() => !history.state?.viewer)); await page.waitForTimeout(300); // what comes after the step back
  check("channel address: another channel puts an open file away, and stays", await shows("in plans", Y) && !await $("#viewer").isVisible(), page.url());
  await page.evaluate((id) => { location.hash = `c=${id}`; }, X);
  check("channel address: a link in the open page", await shows("in general", X), page.url());
  await page.goBack();
  check("channel address: Back from it", await shows("in plans", Y), page.url());
  await page.reload();
  check("channel address: the page loaded again", await shows("in plans", Y), page.url());
});
await part("files", { acceptDownloads: true }, async (b) => {
  const { page, $, context } = b;
  await enter(b);
  const row = (text) => $("#messages .msg").filter({ hasText: text }), photo = $("#messages .photo img").first();
  await photo.waitFor();
  check("files: a picture on a message loads", await loaded(photo) === 640);
  check("files: a video from Storage loads", await plays($("#messages video")) && await $("#messages video").evaluate((v) => v.videoWidth > 0 && v.src.includes("/object/sign/")), await $("#messages video").evaluateAll((v) => v.map((x) => x.error?.message)));
  check("files: a recording from Storage loads", await plays($("#messages audio")));
  // The conversation is drawn again between the press and the release (a bot was renamed): the press still counts.
  await photo.hover(); await page.mouse.down();
  b.p.tables.agents[1].display_name = "Coder 2";
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  const redrawn = await until(async () => (await $("#bots").innerText()).includes("Coder 2"));
  await page.mouse.up();
  const big = $("#viewer .stage img");
  check("files: a press on a picture counts, also when the messages are drawn again before the release", redrawn && await until(() => big.isVisible()));
  check("files: it opens large", await loaded(big) === 640);
  await big.click();
  check("files: a click zooms in", await until(() => big.evaluate((n) => new DOMMatrix(getComputedStyle(n).transform).a === 2.5)), await big.getAttribute("style"));
  await shot(b, "photo");
  await big.click();
  await $("#viewer .turn.next").click();
  check("files: the next one of the set", await until(async () => await loaded(big) === 300));
  if (engine === "webkit") { // Playwright can't play a download there: see that the right address is opened
    await $("#viewer-download").click();
    check("files: the download link opens", await until(() => b.p.calls.some((r) => r.url().endsWith("/second.png?token=sample&download=second.png"))));
  } else {
    const [file] = await Promise.all([context.waitForEvent("download"), $("#viewer-download").click()]).catch(() => []);
    check("files: the download link saves the file", file?.suggestedFilename() === "second.png" && readFileSync(await file.path()).equals(FILES["second.png"].body));
  }
  await row("檔案").locator(".file-main", { hasText: "plan.csv" }).click();
  check("files: a CSV shows as text", await until(async () => (await $("#viewer-body pre").allInnerTexts())[0]?.includes("09:30,科博館")));
  await $("#viewer-close").click();

  await $("#attach-input").setInputFiles(pick("photo.png", "film.webm", "tone.wav", "paper.pdf", "notes.txt"));
  const tile = (name) => $(`#attach-list .tile[title="${name}"] .open`);
  check("files: a picked picture shows", await loaded($("#attach-list img")) === 640 && await $("#attach-list img").evaluate((n) => n.src.startsWith("blob:")));
  check("files: a picked video shows", await plays($("#attach-list video")));
  await tile("photo.png").click();
  check("files: a picked picture opens large", await loaded(big) === 640);
  for (const [name, tag] of [["film.webm", "video"], ["tone.wav", "audio"]]) { await tile(name).click(); check(`files: a picked ${tag} plays`, await plays($(`#viewer-body ${tag}`))); }
  await tile("notes.txt").click();
  check("files: picked text stays text", await until(async () => (await $("#viewer-body pre").allInnerTexts())[0]?.includes("<b>not bold</b>")));
  await $("#viewer-close").click();
  await tile("paper.pdf").click();
  check("files: a picked PDF is drawn", await $("#viewer-body iframe").contentFrame().locator("canvas").waitFor().then(() => true, () => false));
  await $("#viewer-close").click();
  await $("#send-btn").click();
  const sent = await until(() => b.call("POST", "/rest/v1/messages")[0]), up = b.call("PUT", "/storage/v1/object/upload/sign/attachments/ws1/c/photo.png")[0];
  check("files: they are uploaded and named in the message", sent?.postDataJSON().attachments.length === 5 && up?.url().includes("token=uptoken") && /multipart/.test(up.headers()["content-type"]) && b.p.calls.filter((r) => r.method() === "PUT" && r.url().includes("/storage/")).length === 5, up?.url());
  check("files: the sent message shows its picture", await loaded($("#messages [data-id^=sent] .photo img")) === 640);
});

await part("previews", {}, async (b) => {
  const { page, $ } = b;
  await enter(b);
  const show = async (name) => { await $("#messages .file-main", { hasText: name }).click(); await $("#viewer-body .center-note").waitFor({ state: "detached" }); return (await $("#viewer-body iframe").elementHandle()).contentFrame(); };
  site.seen.length = 0;
  const frame = await show("paper.pdf");
  // How many points in a part of the page are not white, and how many are red.
  const ink = await frame.locator("canvas").evaluate((c) => [[.05, .1, .5, .2], [.05, .35, .5, .2], [.05, .62, .5, .22], [.7, .5, .2, .3]].map(([x, y, w, h]) => {
    const { data } = c.getContext("2d").getImageData(x * c.width, y * c.height, w * c.width, h * c.height); let dark = 0, red = 0;
    for (let i = 0; i < data.length; i += 4) { if (data[i + 1] < 128) dark++; if (data[i] > 200 && data[i + 1] < 60) red++; }
    return { dark, red, all: data.length / 4 };
  }));
  check("previews: the PDF's Chinese, Helvetica and Symbol are drawn", ink.slice(0, 3).every((x) => x.dark > 50), ink);
  check("previews: its JPEG 2000 picture is drawn", ink[3].red > ink[3].all * .9, ink[3]);
  const own = (what) => site.seen.some((u) => what.test(u));
  for (const [what, path] of [["character maps", /cmaps\/UniCNS-UCS2-H\.bcmap$/], ["fonts", /standard_fonts\/\w+/], ["WebAssembly", /wasm\/openjpeg\.wasm$/]]) check(`previews: PDF.js gets its ${what} from this site`, own(path), site.seen);
  const { width } = await frame.locator("canvas").boundingBox();
  await frame.locator("#in").click();
  check("previews: the PDF zooms in", await until(async () => (await frame.locator("canvas").boundingBox().catch(() => null))?.width > width * 1.3));
  await shot(b, "pdf");
  console.log(`     PDF.js without a real worker: ${fakeWorker.length ? "yes" : "no"}`);
  check("previews: PDF.js has a real worker where it had one before", engine === "chromium" || !fakeWorker.length, fakeWorker[0]);
  // Inside that frame: only the folder of PDF.js may be read.
  const get = (url) => frame.evaluate((u) => fetch(u).then((r) => r.status, () => "refused"), url);
  const refusals = () => b.log.slice(before).filter((l) => l.includes(`${REFUSED}: connect-src`)).length;
  const lib = await get(`${home}v81/vendor/pdfjs-dist-5.4.530/LICENSE`), before = b.log.length;
  const outside = [await get(`${home}v81/app.js`), await get(`${home}v81/vendor/README.md`), await get("https://other.example/x")];
  check("refused in the PDF frame: the rest of this site, and other hosts", lib === 200 && outside.every((x) => x === "refused") && await until(() => refusals() >= 3), [lib, ...outside, ...b.log.slice(before)]);
  await page.waitForTimeout(100);
  b.log.length = before;
  for (const [name, text] of [["a.docx", "第一章 目標"], ["b.xlsx", ""], ["c.pptx", "季度報告"]]) {
    const f = await show(name), says = await f.locator("body").innerText();
    check(`previews: ${name} is drawn`, says.includes(text) && await f.locator(name === "b.xlsx" ? "table.grid td" : ".paper, .slide").count(), says.slice(0, 200));
    if (name === "a.docx") check("previews: with its picture", await until(async () => await f.locator("img").count() && await loaded(f.locator("img").first()) > 0));
    await shot(b, name.slice(2));
  }
});

await part("sound and faces", {}, async (b) => {
  const { page, $, call } = b;
  await page.addInitScript(() => {
    window.sounds = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function () { const s = { state: this.context.state, loud: Math.max(...this.buffer.getChannelData(0)) }; window.sounds.push(s); this.addEventListener("ended", () => { s.ended = true; }); return start.call(this); };
  });
  await enter(b);
  await $("#set-open").click(); await $("#look-open").click(); await $("#sound").click(); await $("#sound").click(); await $("#set-main .sheet-close").click();
  check("sound: it plays to its end", await until(() => page.evaluate(() => window.sounds.length === 1 && window.sounds[0].ended && window.sounds[0].loud > .05)), await page.evaluate(() => window.sounds));
  const bot = (name) => $("#bots li.bot").filter({ hasText: name }), own = (name) => bot(name).locator(".face.own img");
  check("faces: a bot's own picture comes from Storage", await until(() => own("Scout").count()) && await loaded(own("Scout")) === 256 && (await own("Scout").getAttribute("src")).startsWith("blob:"));
  await bot("Coder").click(); await $("#bot-tab-set").click();
  // Only a browser lays it out: the buttons once had no height at all here.
  const acts = await page.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), b = [...document.querySelectorAll("#bot-body .set-rows button")].map((x) => x.getBoundingClientRect()), g = r("#bot-body .set-rows"), f = r("#bot-face .face"), t = r("#bot-title"); return { high: Math.min(g.height, ...b.map((x) => x.height)), apart: b.every((x, i) => !i || x.top >= b[i - 1].bottom - 1), n: b.length, beside: t.left > f.right && t.top >= f.top - 4 && t.bottom < f.bottom }; });
  check("faces: a bot's window has its settings in rows, 44px high, and its name beside its face", acts.high >= 44 && acts.apart && acts.n === 3 && acts.beside, acts);
  await $("#bot-body .dress-open").click();
  const face = () => $(".dress-stage svg").innerHTML(), was = await face();
  await $(".dress-any").click();
  check("faces: the dice gives another face", await until(async () => !await $(".dress-any.rolling").count() && await face() !== was) && await $(".die svg circle").count());
  await shot(b, "face");
  await $("form.dress button.primary").click();
  check("faces: it is saved", await until(() => call("POST", "/functions/v1/api/owner/agents/a2/face")[0]?.postDataJSON().face) && await $("form.dress").waitFor({ state: "detached" }).then(() => true));
  await $("#bot-body .change-icon").click();
  await $("#icon-body input[type=file]").setInputFiles(pick("photo.png"));
  const crop = $("canvas.crop"), pixel = () => crop.evaluate((c) => [...c.getContext("2d").getImageData(3, 128, 1, 1).data]);
  await crop.waitFor();
  const wide = await pixel();
  await $("#icon-body input[type=range]").fill("3");
  const near = await pixel();
  check("faces: a new picture can be cropped", wide[3] === 255 && near[0] > wide[0] + 10, [wide, near]);
  await shot(b, "crop");
  await $("#icon-body button.primary").click();
  check("faces: and is saved and shown", await until(() => own("Coder").count()) && await loaded(own("Coder")) === 256 && call("POST", "/functions/v1/api/owner/agents/a2/icon").at(-1).postDataJSON().image.length > 100);
});

await part("reactions", {}, async (b) => {
  const { page, $, p, call } = b, given = (emoji, by) => ({ message_id: "m4", channel_id: CH, emoji, user_id: null, agent_id: by, created_at: iso() });
  p.tables.message_reactions.push(given("👌", "a1"));
  await enter(b);
  const row = $('#messages [data-id="m4"]'), chips = async () => (await row.locator(".reaction").evaluateAll((all) => all.map((n) => [...n.children].map((x) => x.textContent).join(" ") + (n.getAttribute("aria-pressed") === "true" ? "*" : "")))).join();
  const shows = (want) => until(async () => await chips() === want), box = $("#emoji-pick"), sent = (method) => call(method, "/rest/v1/message_reactions");
  check("reactions: a bot's shows with its name", await chips() === "👌 @scout", await chips());
  // At its button, above or below it, and on the screen: left and top are set by the page.
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await row.locator(".react-btn").scrollIntoViewIfNeeded();
    // A scroll closes the picker, and pictures that come in scroll: wait until all are there and nothing has moved for half a second.
    await $("#messages").evaluate(async (n) => { for (let was = "", same = 0; same < 10; await new Promise((r) => setTimeout(r, 50))) { const now = [n.scrollTop, n.scrollHeight, n.clientHeight].join(); same = now === was && [...n.querySelectorAll("img")].every((i) => i.complete) ? same + 1 : 0; was = now; } });
    await row.hover(); await row.locator(".react-btn").click(); // with a mouse it comes with the message under it
    const { at, button } = await box.evaluate((n) => { const r = n.getBoundingClientRect(), b = document.querySelector('[data-id="m4"] .react-btn').getBoundingClientRect(); return { button: { x: b.x, y: b.y, width: b.width, height: b.height }, at: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, style: [n.style.left, n.style.top].map(parseFloat), wide: innerWidth } }; });
    const middle = button.x + button.width / 2, half = (at.right - at.left) / 2, near = (x, y) => Math.abs(x - y) < 1.5;
    check(`reactions: ${width} wide, the picker opens at its button`, near(at.left, at.style[0]) && near(at.top, at.style[1]) && near(at.left, Math.max(8, Math.min(middle - half, at.wide - 2 * half - 8))) && (near(at.bottom + 6, button.y) || near(at.top - 6, button.y + button.height)), { at, button });
    await shot(b, `emoji-${width}`);
    if (width === 1440) await page.keyboard.press("Escape");
  }
  await box.locator("button", { hasText: "🎉" }).click();
  check("reactions: a picked one is added", await shows("👌 @scout,🎉 你*") && await box.isHidden() && await until(() => sent("POST").length === 1) && sent("POST")[0].postData() === JSON.stringify({ message_id: "m4", emoji: "🎉", user_id: U }), [await chips(), sent("POST")[0]?.postData()]);
  await page.waitForLoadState("networkidle"); await page.waitForTimeout(600); // read again meanwhile
  check("reactions: and is still there when it is read again", await chips() === "👌 @scout,🎉 你*", await chips());
  await row.locator(".reaction", { hasText: "🎉" }).click();
  const gone = await until(() => sent("DELETE")[0]), asked = gone && new URL(gone.url()).searchParams;
  check("reactions: pressing it again takes it back", await shows("👌 @scout") && ["message_id", "user_id", "emoji"].map((k) => asked?.get(k)).join() === `eq.m4,eq.${U},in.(🎉)` && p.tables.message_reactions.length === 1, [await chips(), gone?.url()]);
  await page.waitForTimeout(800);
  p.tables.message_reactions.push(given("👀", "a2"));
  await page.waitForTimeout(500);
  const before = await chips();
  tell(p, "UPDATE", "m4");
  check("reactions: one from elsewhere comes over the live connection", before === "👌 @scout" && await shows("👀 @coder,👌 @scout"), [before, await chips()]);
});

// "Reply" and the emoji button: with a mouse only on the message under it, or that the keyboard is in; for fingers always.
const inSight = (page) => page.locator("#messages .msg:has(.reply-btn)").evaluateAll((all) => all.filter((li) => [...li.querySelectorAll(".reply-btn, .react-btn")].every((n) => getComputedStyle(n).opacity === "1" && getComputedStyle(n).pointerEvents !== "none")).map((li) => li.dataset.id).join());
const settled = ($) => $("#messages").evaluate(async (n) => { for (const i of n.querySelectorAll("img")) i.loading = "eager"; /* also those further up */ for (let was = "", same = 0; same < 10; await new Promise((r) => setTimeout(r, 50))) { const now = [n.scrollTop, n.scrollHeight].join(); same = now === was && [...n.querySelectorAll("img")].every((i) => i.complete) ? same + 1 : 0; was = now; } });
await part("message buttons, a mouse", {}, async (b) => {
  const { page, $, p } = b, row = (id) => $(`#messages [data-id="${id}"]`), away = () => page.mouse.move(700, 5), shown = (want) => until(async () => await inSight(page) === want);
  p.tables.message_reactions.push({ message_id: "m4", channel_id: CH, emoji: "👌", user_id: null, agent_id: "a1", created_at: iso() });
  await enter(b); await away();
  await settled($);
  const places = () => $("#messages").evaluate((n) => JSON.stringify([n.scrollTop, n.scrollHeight, ...[...n.querySelectorAll("li, .text, .acts, .reaction, .chain")].map((x) => { const r = x.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })]));
  await row("m4").scrollIntoViewIfNeeded(); await page.waitForTimeout(200);
  const still = await places();
  check("message buttons: a mouse elsewhere sees none, and the emoji that are there", await shown("") && await row("m4").locator(".reaction").evaluate((n) => n.checkVisibility({ opacityProperty: true })), await inSight(page));
  await row("m4").hover();
  check("message buttons: they come with the message under the mouse, and nothing moves", await shown("m4") && await places() === still, await inSight(page));
  await shot(b, "acts-hover");
  await row("m4").locator(".react-btn").click(); await away();
  check("message buttons: they stay while the emoji are open", await $("#emoji-pick").isVisible() && await shown("m4") && await row("m4").locator(".react-btn").getAttribute("aria-expanded") === "true", await inSight(page));
  p.tables.message_reactions.push({ message_id: "m4", channel_id: CH, emoji: "👀", user_id: null, agent_id: "a2", created_at: iso() });
  tell(p, "UPDATE", "m4"); await row("m4").locator(".reaction").nth(1).waitFor();
  check("message buttons: also when the message is drawn anew meanwhile", await $("#emoji-pick").isVisible() && await inSight(page) === "m4", await inSight(page));
  await $("#emoji-pick button").first().click(); await away();
  check("message buttons: and go when one is picked with the mouse", await shown("") && await row("m4").locator(".react-btn").getAttribute("aria-expanded") === "false", await inSight(page));
  // With the keyboard: on to the next button, which shows with its ring.
  await row("m4").locator(".reaction").last().focus(); await page.keyboard.press("Tab");
  const on = () => page.evaluate(() => [document.activeElement.className, document.activeElement.closest("li")?.dataset.id].join());
  check("message buttons: Tab reaches them, and shows them", await on() === "reply-btn,m4" && await shown("m4"), [await on(), await inSight(page)]);
  await page.keyboard.press("Tab"); await page.keyboard.press("Enter"); await page.keyboard.press("ArrowRight"); await page.keyboard.press("Enter");
  await row("m4").locator(".reaction", { hasText: "👍" }).waitFor(); await page.waitForTimeout(300);
  check("message buttons: an emoji picked with the keyboard leaves it at its button, in sight", await on() === "react-btn,m4" && await shown("m4"), [await on(), await inSight(page)]);
  const bare = await $("#messages .msg:not(.me):has(+ .msg):has(.react-btn):not(:has(.reaction))").first().getAttribute("data-id"), room = () => row(bare).evaluate((n) => n.nextElementSibling.getBoundingClientRect().top - n.getBoundingClientRect().top), had = await room();
  p.tables.message_reactions.push({ message_id: bare, channel_id: CH, emoji: "👌", user_id: null, agent_id: "a1", created_at: iso() }); tell(p, "UPDATE", bare); await row(bare).locator(".reaction").waitFor();
  check("message buttons: the first emoji under a message does not push the next one down", Math.abs(await room() - had) < 1, [had, await room()]);
});
// A laptop whose screen can be touched too: the mouse counts, and a tap must not press what can't be seen. Playwright's own
// taps come with a page that says it is for fingers, so these go in over the debugging protocol, which only Chromium has.
if (engine === "chromium") await part("message buttons, a mouse and a touch screen", {}, async (b) => {
  const { page, $ } = b, reply = $('#messages [data-id="m4"] .reply-btn');
  await enter(b); await page.mouse.move(700, 5); await reply.scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
  const cdp = await page.context().newCDPSession(page), { x, y, width, height } = await reply.boundingBox();
  const tap = async () => { for (const [type, ...touchPoints] of [["touchStart", { x: x + width / 2, y: y + height / 2 }], ["touchEnd"]]) await cdp.send("Input.dispatchTouchEvent", { type, touchPoints }); };
  const unseen = await inSight(page) === "", all = await $("#messages .msg:has(.reply-btn)").evaluateAll((list) => list.map((n) => n.dataset.id).join());
  await tap(); await page.waitForTimeout(400); // for the click that comes of it
  check("message buttons: a tap on the place of an unseen one shows them, and no more", unseen && await until(async () => await inSight(page) === all) && await $("#reply-to").isHidden(), [unseen, await inSight(page)]);
  await tap();
  check("message buttons: a second tap presses it", await until(() => $("#reply-to").isVisible()));
  await page.mouse.move(700, 5); await page.mouse.move(702, 5);
  check("message buttons: with the mouse again they go", await until(async () => await inSight(page) === ""), await inSight(page));
});
await part("message buttons, a tablet", { viewport: { width: 1180, height: 820 }, hasTouch: true, ...(engine !== "firefox" && { isMobile: true }) }, async (b) => {
  const { page, $ } = b; await enter(b);
  const all = await $("#messages .msg:has(.reply-btn)").evaluateAll((list) => list.map((n) => n.dataset.id).join());
  check("message buttons: a wide screen for fingers has them all, as pictures", all && await inSight(page) === all && await $("#messages .reply-btn .word").evaluateAll((list) => list.length && list.every((n) => !n.checkVisibility())), [all, await inSight(page)]);
  if (engine === "chromium") {
    await page.emulateMedia({ forcedColors: "active" });
    check("message buttons: with forced colors, which paint over the picture, the word is there", await $("#messages .reply-btn .word").evaluateAll((list) => list.length && list.every((n) => n.checkVisibility())));
    await page.emulateMedia({ forcedColors: null });
  }
  await $("#messages .reply-btn").last().tap();
  check("message buttons: a tap there replies", await $("#reply-to").isVisible());
});

// What the box of a thread says of @ must be whole: a textarea wraps what has no room, and the box shows one line.
for (const locale of ["zh-TW", "en-US"]) for (const width of [360, 390, 960, 1280]) await part(`thread hint, ${width} ${locale}`, { locale, viewport: { width, height: 800 }, ...(width < 960 && { hasTouch: true, ...(engine !== "firefox" && { isMobile: true }) }) }, async (b) => {
  const { page, $ } = b; await enter(b);
  await $('#messages [data-id="m1"] .more-btn').evaluate((n) => n.click());
  await $("#msg-menu button").first().evaluate((n) => n.click()); // on a phone the menu is still coming up
  const says = (locale === "zh-TW" ? zhHant : en).text["thread.body.at"];
  await until(async () => await $("#second-body").getAttribute("placeholder") === says);
  const got = await $("#second-body").evaluate((n) => {
    const s = getComputedStyle(n), pen = document.createElement("canvas").getContext("2d");
    pen.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
    return { says: n.placeholder, at: !document.getElementById("second-at-btn").hidden, words: Math.ceil(pen.measureText(n.placeholder).width), room: n.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight), high: n.offsetHeight };
  });
  console.log(`thread hint, ${width} ${locale}: ${got.words}px of ${got.room}px`);
  check(`thread hint, ${width} ${locale}: it says that a bot wants an @, whole, on one line`, got.says === says && got.at === width < 960 && got.words <= got.room && got.high === 44, got);
  await shot(b, `thread-hint-${width}-${locale}`);
});
await part("approvals", {}, async (b) => {
  const { $, p, call } = b;
  for (const [id, ago] of [["yes", 50], ["no", 40]]) {
    p.tables.messages.push({ ...p.tables.messages[0], id: `ask-${id}`, type: "approval_request", body: `為什麼 ${id}`, created_at: iso(ago) });
    p.tables.approvals.push({ id: `ap-${id}`, request_message_id: `ask-${id}`, action_summary: `訂票 ${id}`, payload: { cost: 1200 }, status: "pending", decided_by: null, decided_at: null, note: null, expires_at: iso(-3600), approver_ids: [U] });
    p.hub[`/owner/approvals/ap-${id}/decide`] = ({ decision, note }) => {
      Object.assign(p.tables.approvals.find((a) => a.id === `ap-${id}`), { status: decision, note, decided_by: U, decided_at: iso() });
      arrive(p, { ...p.tables.messages[0], id: `said-${id}`, sender_kind: "human", sender_agent_id: null, sender_user_id: U, type: "status", reply_to_id: `ask-${id}`, body: `from the hub\n${note}`, meta: { event: "approval_decided", status: decision }, hop: 0, created_at: iso() });
      return { status: decision };
    };
  }
  await enter(b);
  for (const [id, button, decision, note, pill, by] of [["yes", "核准", "approved", "預算內", "已核准", "核准"], ["no", "拒絕", "rejected", "太貴", "已拒絕", "拒絕"]]) {
    const card = $(`#messages [data-id="ask-${id}"] .card`), has = async (...all) => { const text = await card.innerText(); return all.every((x) => text.includes(x)); };
    check(`approvals, ${decision}: the card that waits has its parts`, await has("核准請求", "待核准", "@scout → 你、擁有者或管理員", `訂票 ${id}`, `為什麼 ${id}`, "期限 ") && await card.locator(".card-decide button").allInnerTexts().then((x) => x.join() === "核准,拒絕"), await card.innerText());
    await card.locator("summary").click();
    check(`approvals, ${decision}: its details open`, await card.locator("pre").isVisible() && (await card.locator("pre").innerText()).includes('"cost": 1200'));
    await card.locator("textarea").fill(note);
    if (id === "yes") await shot(b, "approval");
    await card.getByRole("button", { name: button, exact: true }).click();
    const sent = await until(() => call("POST", `/functions/v1/api/owner/approvals/ap-${id}/decide`)[0]);
    check(`approvals, ${decision}: the right request`, sent?.postData() === JSON.stringify({ decision, note }) && sent.headers().authorization === `Bearer ${token}`, sent?.postData());
    check(`approvals, ${decision}: the page says so, and the card shows how it ended`, await until(async () => await $("#toast").innerText() === pill && await has(pill, "你在 ", ` ${by}`, `理由：${note}`) && !await card.locator(".card-decide").count()), await card.innerText());
    check(`approvals, ${decision}: the answer is in the channel, in the page's words`, await until(async () => (await $(`#messages [data-id="said-${id}"]`).allInnerTexts())[0]?.includes(`${by}了這個請求\n${note}`)), await $(`#messages [data-id="said-${id}"]`).allInnerTexts());
  }
  // One that asks for a channel, with a name as long as they can be.
  const long = `plan-${"x".repeat(75)}`;
  p.tables.approvals.push({ id: "ap-room", request_message_id: "ask-room", action_summary: null, payload: {}, status: "pending",
    decided_by: null, decided_at: null, note: null, expires_at: iso(-3600), approver_ids: [], action: "create_channel", action_args: { name: long, agent_ids: ["a1"] }, made_channel_id: null });
  arrive(p, { ...p.tables.messages[0], id: "ask-room", type: "approval_request", body: `建立頻道 #${long}，加入 @scout\n整理測試`, created_at: iso() });
  const room = $('#messages [data-id="ask-room"] .card');
  check("approvals, a channel: what it would be, and all of it in the card", await until(async () => { const roomText = (await room.allInnerTexts()).join(); return ["建立頻道", `#${long}`, "整理測試", "同意建立"].every((x) => roomText.includes(x)); }) && await room.evaluate((n) => n.scrollWidth <= n.clientWidth), await room.allInnerTexts());
  check("approvals: each was sent once", p.calls.filter((r) => r.url().endsWith("/decide")).length === 2);
});

await part("plans", {}, async (b) => {
  const { $, p, call } = b, [scout, coder] = p.tables.agents;
  const mine = (a) => ({ agent_id: a.id, handle: a.handle, display_name: a.display_name, units: 1, kept: true });
  const free = { ...PLAN, plan: "free", source: "default", bot_messages: { used: 12 }, tasks: { used: 2, limit: 2 }, plans: [{ ...PLAN.plans[0], bots: 1, tasks: 2 }, { ...PLAN.plans[1], tasks: null, intro_price_month: 3, intro_until: null }], choice: { plan: "free", units: 1, from: null, made: false, bots: [mine(scout), mine(coder)] } };
  let now = free;
  scout.plan_pause = "rate";
  p.hub = {
    "/owner/plan": () => now,
    "/owner/plan/choose": ({ agent_ids: ids }) => { coder.plan_pause = ids && !ids.includes("a2") ? "choice" : null; return now = { ...free, choice: { ...free.choice, made: !!ids, bots: free.choice.bots.map((x) => ({ ...x, kept: !ids || ids.includes(x.agent_id) })) } }; },
    "/owner/plan/leave": () => now = { ...free, choice: { ...free.choice, bots: [mine(scout)] } },
    "/owner/agents/a1/resume": () => { scout.plan_pause = null; return {}; },
  };
  await enter(b);
  const bot = (name) => $("#bots li.bot").filter({ hasText: name }), body = $("#plan-body"), sent = (what) => call("POST", `/functions/v1/api/owner/${what}`).at(-1)?.postDataJSON();
  const says = (where, ...all) => until(async () => { const text = await $(where).innerText(); return all.every((x) => text.includes(x)); });
  await $("#set-open").click(); await $("#plan-open").click();
  check("plans: the settings say which one it is and what they cost", await says("#plan-body", "目前方案：Free", "Pro 試營運 US$3／月（正式 US$5）"), await $("#plan-body").innerText());
  await $("#set-main .sheet-close").click();
  check("plans: more bots than fit: the page asks", await says("#plan-note", "最多 1 個 bot"));
  await $("#plan-note button").click();
  check("plans: the sheet shows each with what it gives", await body.locator(".plan").count() === 2 && await says("#plan-body", "發了 12 則，最多 3000 則", "最多 1 個 bot 同時在線，每月 3000 則", "最多 10 個 bot 同時在線，每月 30000 則", "最多自己開 1 個工作區", "最多自己開 5 個工作區", "自己的 bot 圖示"), await body.innerText());
  check("plans: how many tasks are unfinished, and what each plan has room for", await says("#plan-body", "未完成的任務 2 個，同時最多 2 個", "同時最多 2 個未完成的任務", "任務數量不限"), await $("#plan-body").innerText());
  await shot(b, "plans");
  const keep = body.getByRole("button", { name: "就留這些" }), full = await keep.isDisabled();
  await body.getByRole("checkbox", { name: /Coder/ }).uncheck();
  check("plans: only as many bots as fit can be kept", full && await keep.isEnabled() && await says("#plan-body", "選了 1／1 個"));
  await keep.click();
  check("plans: the choice is sent, and the question is gone", await until(() => $("#plan-note").isHidden()) && JSON.stringify(sent("plan/choose")) === '{"agent_ids":["a1"]}', sent("plan/choose"));
  await $("#set-main .sheet-close").click();
  check("plans: the bot that was not chosen is marked", await until(async () => (await bot("Coder").innerText()).includes("到上限，已暫停")));
  await bot("Coder").click();
  check("plans: its sheet says why", await says("#bot-body", "放不下全部的 bot"));
  await $("#bot-body").getByRole("button", { name: "選要留哪些 bot" }).click();
  await body.getByRole("button", { name: "不指定" }).click();
  check("plans: from there the choice can be taken back", await until(async () => !(await bot("Coder").innerText()).includes("到上限，已暫停")) && JSON.stringify(sent("plan/choose")) === '{"agent_ids":null}' && await $("#plan-note").isVisible(), sent("plan/choose"));
  await $("#set-main .sheet-close").click();
  await bot("Scout").click();
  await $("#bot-body").getByRole("button", { name: "讓它繼續" }).click();
  check("plans: a bot that sent too much can go on", await until(async () => !(await bot("Scout").innerText()).includes("到上限，已暫停")) && !!sent("agents/a1/resume"));
  if (await $("#bot-sheet").isVisible()) await $("#bot-sheet .sheet-close").click();
  now = { ...free, plan: "pro", source: "manual", choice: { ...free.choice, plan: "pro", units: 10 } };
  await $("#set-open").click(); await $("#plan-open").click();
  await body.getByRole("button", { name: "改回 Free" }).click();
  check("plans: going back to Free is asked about first", await says("#ask", "現在改回 Free？", "Pro 會馬上結束") && !sent("plan/leave"));
  await $("#ask-yes").click();
  check("plans: and then done", await says("#plan-body", "目前方案：Free") && JSON.stringify(sent("plan/leave")) === '{"leave":true}' && !await body.getByRole("button", { name: "改回 Free" }).count(), sent("plan/leave"));
});

await part("connector update", {}, async (b) => {
  const { p, $ } = b;
  p.tables.connectors[0].capabilities = ["os:macos", "update_command", "update_manual:off"];
  await enter(b);
  await $("#bots").getByText("Scout").first().click();
  const box = $("#bot-body .fix.update");
  check("connector update: the signed release is read, and its version is shown", await until(async () => (await box.textContent().catch(() => "")).includes("0.13.0")), b.log);
  check("connector update: with the command to run", (await box.textContent()).includes("~/.local/bin/botdle update"));
});

await part("looks", {}, async (b) => {
  const { page, $ } = b;
  await enter(b);
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const width of [390, 820, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(150);
      const { wide, bad } = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth, bad: [...document.querySelectorAll("#channel, #composer, #messages")].filter((n) => { const r = n.getBoundingClientRect(); return r.width < 100 || r.left < -1 || r.right > innerWidth + 1; }).map((n) => n.id) }));
      check(`looks: ${colorScheme}, ${width} wide, fits`, wide <= width && !bad.length && await $("#messages .msg").first().isVisible(), { wide, bad });
      await shot(b, `${colorScheme}-${width}`);
    }
  }
});

// ---- on a phone ----
// How far a finger lands on each thing that can be pressed: from the middle of it to each side, as long as the page
// says that this is what is there. So what is cut off, or covered by its neighbour, counts for less.
const knowsPasskeys = ([yes]) => { Object.defineProperty(window, "PublicKeyCredential", { configurable: true, value: yes ? { isConditionalMediationAvailable: async () => false } : undefined }); };
const PHONE = { viewport: { width: 360, height: 740 }, hasTouch: true, reducedMotion: "reduce", ...(engine !== "firefox" && { isMobile: true }) }; // Firefox knows no isMobile
const TINY = { ...PHONE, viewport: { width: 360, height: 640 } }, WIDE = { viewport: { width: 1280, height: 800 } };

// Programs are refused as they are picked: only those, and nothing that was typed or picked with them is lost.
for (const [what, options, no] of [["wide", {}, (n) => `不能傳程式或安裝檔（${n}）`], ["phone", PHONE, (n) => `不能傳程式或安裝檔（${n}）`], ["phone, in English", { ...PHONE, locale: "en-US" }, (n) => `Programs and installers can't be sent (${n})`]]) await part(`programs, ${what}`, options, async (b) => {
  const { page, $ } = b, name = `programs, ${what}`, program = (n) => ({ name: n, mimeType: "application/octet-stream", buffer: Buffer.from("MZ") });
  const long = `${"a_very_long_name_".repeat(8)}.pdf.EXE`;
  await enter(b); await $("#body").fill("打到一半");
  for (const bad of ["setup.exe", long]) {
    await $("#attach-input").setInputFiles([...pick("photo.png"), program(bad), ...pick("notes.txt")]);
    check(`${name}: the toast says which one`, await until(async () => (await $("#toast").innerText()) === no(bad)), await $("#toast").innerText());
    const at = await $("#toast").evaluate((n) => { const r = n.getBoundingClientRect(); return { left: r.left, right: innerWidth - r.right, cut: n.scrollWidth - n.clientWidth, page: document.documentElement.scrollWidth - innerWidth }; });
    check(`${name}: all of it is in sight`, at.left >= 0 && at.right >= 0 && at.cut <= 0 && at.page <= 0, at);
    if (bad !== long) await shot(b, name.replace(/\W+/g, "-"));
    const tiles = await $("#attach-list .tile").evaluateAll((all) => all.map((n) => n.title).join());
    check(`${name}: the others are attached, and the text is still there`, tiles === "photo.png,notes.txt" && await $("#body").inputValue() === "打到一半", tiles);
    while (await $("#attach-list .x").count()) await $("#attach-list .x").first().click();
  }
});

// Notifications. The browser's push service is not asked (it is on the internet), so what it would give is made up
// here; what arrives is handed to sw.js by the browser itself, as if it came from there.
const PUSH = { offered: true, site: origin, public_key: Buffer.alloc(65, 4).toString("base64url"), hide_names: false, muted: [], devices: 0 };
const subscribes = (context) => context.addInitScript(() => {
  let sub = null;
  const endpoint = "https://fcm.googleapis.com/fcm/send/sample";
  PushManager.prototype.getSubscription = async () => sub;
  PushManager.prototype.subscribe = async () => sub = { endpoint, options: {}, toJSON: () => ({ endpoint, keys: { p256dh: "p", auth: "a" } }), unsubscribe: async () => { sub = null; return true; } };
});
if (engine === "chromium") {
  const profile = mkdtempSync(join(tmpdir(), "botdle-profile-"));
  await part("notifications", { profile }, async (b) => {
    const { page, $, p, context } = b;
    const ROOM = "22222222-2222-4222-8222-222222222222"; // sw.js opens only what looks like the id of a channel
    p.tables.channels.push({ ...p.tables.channels[0], id: ROOM, name: "trip" });
    p.rpc.push_state = PUSH;
    await context.grantPermissions(["notifications"], { origin });
    await subscribes(context);
    await enter(b);
    await $("#set-open").click(); await $("#push-open").click(); await $("#push-on").click();
    check("notifications: switched on, and the server is told", await $("#push-test").waitFor().then(() => true, () => false) && b.call("POST", "/functions/v1/api/owner/push/subscribe").length === 1);
    const cdp = await context.newCDPSession(page); let registrationId;
    cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => { registrationId = e.registrations.at(-1)?.registrationId ?? registrationId; });
    await cdp.send("ServiceWorker.enable"); await until(() => registrationId);
    const shown = () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => [n.tag, n.body, n.data.url]));
    const deliver = (data) => cdp.send("ServiceWorker.deliverPushMessage", { origin, registrationId, data }), reply = `botdle:reply:${ROOM}`, SECRET = "11111111-1111-4111-8111-111111111111";
    const REPLY = JSON.stringify({ web_push: 8030, notification: { title: "Botdle", body: "@coder 在 #trip 回覆了你", navigate: `${home}#c=${ROOM}`, lang: "zh-Hant", tag: reply } });
    const worker = await until(() => context.serviceWorkers().find((w) => w.url() === `${home}sw.js`));
    check("notifications: sw.js is at its fixed address", !!worker, context.serviceWorkers().map((w) => w.url()));
    // Wait until sw.js has shown it, and only then read the list. Reading it over and over meanwhile is no way to wait:
    // Chromium forgets a notification that it has noted down but not put up yet when getNotifications() comes in between.
    await worker.evaluate(() => {
      const show = self.registration.showNotification.bind(self.registration);
      self.done = [];
      self.registration.showNotification = async (title, options) => { await show(title, options); self.done.push(options.tag); };
    });
    for (const [what, data, want] of [
      ["a reply", REPLY, [reply, "@coder 在 #trip 回覆了你", `${home}#c=${ROOM}`]],
      ["a 🔒 channel", JSON.stringify({ botdle: { v: 1, kind: "new", channel: SECRET, lang: "zh-Hant" } }), [`botdle:new:${SECRET}`, "有新訊息", `${home}#c=${SECRET}`]],
      ["what can't be read", "garbage", ["botdle:new", "有新訊息", home]],
    ]) {
      await deliver(data);
      const done = await until(() => worker.evaluate((tag) => self.done.includes(tag), want[0])), now = await shown();
      check(`notifications: ${what} is shown`, done && now.some((n) => n.join() === want.join()), { done, now });
    }
    await page.evaluate(() => { window.same = true; });
    await worker.evaluate(async (tag) => { const [notification] = await self.registration.getNotifications({ tag }); self.dispatchEvent(new NotificationEvent("notificationclick", { notification })); }, reply);
    check("notifications: pressing it goes to the channel in the open page, out of the settings", await until(async () => !await $("#settings-sheet").isVisible() && (await $("#channel-title").innerText()).includes("trip")) && await page.evaluate(() => window.same) && !(await shown()).some(([tag]) => tag === reply), await shown());
    // Another tab in front, in another workspace.
    p.tables.workspaces = [{ id: WS, name: "我的工作區", owner_id: U }, { id: "ws2", name: "讀書會", owner_id: U }];
    const CLUB = "33333333-3333-4333-8333-333333333333", other = await context.newPage(); p.tables.channels.push({ ...p.tables.channels[0], id: CLUB, workspace_id: "ws2", name: "club" });
    await other.goto(`${home}#c=${CLUB}`); await until(async () => (await other.locator("#channel-title").innerText()).includes("club"));
    await $(`#channels [data-id="${CH}"] button`).first().click(); await other.bringToFront(); await until(() => other.evaluate(() => Notification.permission === "granted" && document.hasFocus()));
    await worker.evaluate(async (tag) => { self.told = []; const { matchAll } = self.clients; self.clients.matchAll = async (o) => { const all = await matchAll.call(self.clients, o); return all.toSorted((x, y) => y.url.endsWith("333") - x.url.endsWith("333")); };
      await self.registration.showNotification("Botdle", { tag, data: { url: `${self.registration.scope}#c=22222222-2222-4222-8222-222222222222` } });
      const [notification] = await self.registration.getNotifications({ tag }); self.dispatchEvent(new NotificationEvent("notificationclick", { notification })); }, reply);
    check("notifications: of two tabs, the one with the channel's workspace open shows it, and the other stays where it is", await until(async () => (await $("#channel-title").innerText()).includes("trip")) && other.url() === `${home}#c=${CLUB}` && await other.locator("#ws-name").innerText() === "讀書會", [page.url(), other.url()]);
    await other.close();
  });
  rmSync(profile, { recursive: true, force: true });
}
await part("notifications, a phone", { ...PHONE, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1" }, async (b) => {
  const { page, $, p } = b;
  p.rpc.push_state = PUSH;
  await enter(b);
  await $("#menu").click(); await $("#set-open").click(); await $("#push-open").click();
  check("notifications, a phone: an iPhone is told to add Botdle to the Home Screen, and has no switch yet", await $("#push-state").innerText().then((s) => s.includes("主畫面")) && !await $("#push-on").isVisible());
  check("notifications, a phone: nothing is wider than the screen", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.getElementById("set-push").scrollWidth <= innerWidth));
});

// While the scripts are on their way, which on a phone takes a second or more: something to see at once, and never a
// sign-in page on the way in. The modules are held back here until the page was looked at.
const LINK = `${home}#access_token=${token}&refresh_token=sample&expires_in=3600&expires_at=${expires_at}&token_type=bearer&type=magiclink`;
for (const [name, options, to, words, frame, end] of [
  ["back from the mail, desktop", { signedIn: false }, LINK, "正在登入…", true, "app"],
  ["back from the mail, phone", { signedIn: false, ...PHONE }, LINK, "正在登入…", true, "app"],
  ["back from the mail, English, dark", { signedIn: false, ...PHONE, locale: "en-US", picked: "dark" }, LINK, "Signing you in…", true, "app"],
  ["an expired link", { signedIn: false, ...PHONE }, `${home}#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired`, "這個登入連結已經失效", false, "login"],
  ["opened with the button in the mail", { signedIn: false, ...PHONE }, `${home}#token_hash=abc123`, "正在打開登入…", false, "login"],
  ["the server can't be reached", { signedIn: false, ...PHONE, answers: (p, req) => /\/(user|bootstrap|workspace_members)$/.test(new URL(req.url()).pathname) ? null : answer(p, req), fine: /ERR_FAILED|Failed to (load|fetch)|Load failed|NetworkError|access control checks|status of 0|CORS request did not succeed/ }, LINK, "正在登入…", true, "login"],
  ["signed out", { signedIn: false }, home, "載入中…", false, "login"],
  ["signed out, English", { signedIn: false, ...PHONE, locale: "en-US" }, home, "Loading…", false, "login"],
  ["signed out, French", { signedIn: false, locale: "fr-FR" }, home, "Loading…", false, "login"],
  ["the button in the mail, English", { signedIn: false, ...PHONE, locale: "en-US" }, `${home}#token_hash=abc123`, "Opening the sign-in…", false, "login"],
  ["signed in", {}, home, "載入中…", true, "app"],
]) await part(`loading, ${name}`, options, async (b) => {
  const { page, $, call } = b, EARLY = [["GET", "/auth/v1/user"], ["GET", "/rest/v1/workspace_members", "workspaces"], ["POST", "/functions/v1/api/owner/bootstrap"], ["GET", "/rest/v1/channel_members", "permission=eq.admin"]];
  const early = () => EARLY.map(([method, path, about = ""]) => call(method, path).filter((r) => r.url().includes(about)).length).join(), say = (what, ok, detail) => check(`loading, ${name}: ${what}`, ok, detail), usual = site.answer;
  let held = [];
  site.answer = (path, req, res) => {
    if (usual(path, req, res)) return true;
    if (!held || !/\.js$/.test(path) || /\/(theme|early|boot|config)\.js$/.test(path)) return false;
    held.push([req, res]);
    return true;
  };
  await page.addInitScript(() => { // what is on the page before each picture the browser draws
    const seen = globalThis.__seen = [], shown = (id) => { const n = document.getElementById(id); return !!n?.checkVisibility({ visibilityProperty: true }) && n.innerText.trim() !== ""; };
    const look = () => { const now = document.body ? ["loading", "login", "app"].filter(shown).join("+") || "nothing" : "nothing"; if (seen.at(-1) !== now) seen.push(now);
      if (now !== "app") for (const text of [document.title, document.documentElement.lang, (document.body?.innerText ?? "").replaceAll("繁體中文", "" /* in the list of languages */)]) if (/[\u3400-\u9fff]|^zh/.test(text)) globalThis.__chinese = text; // the conversation of this test is in Chinese
      requestAnimationFrame(look); };
    requestAnimationFrame(look);
  });
  // What is there now is noted when the next picture is drawn: nothing goes on, or is read, before that.
  const noted = () => page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => ok())));
  try {
    await page.goto(to, { waitUntil: "commit" });
    const at = await until(() => page.evaluate(() => {
      const text = document.getElementById("loading")?.innerText ?? "", box = (s) => { const n = document.querySelector(s), r = n?.getBoundingClientRect(); return !!r && r.width > 0 && r.height > 0; };
      return document.getElementById("app") /* all of index.html is there */ && text.trim() && { text, login: box("#login"), app: document.getElementById("app").checkVisibility({ visibilityProperty: true }), head: box("#loading .f-head"), side: box("#loading .f-side"), high: document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth };
    }), 3000);
    say("the name and what is going on are there before the scripts", !!at && at.text.includes("Botdle") && at.text.includes(words) && !at.login && !at.app, at);
    say(frame ? "in the outline of the main page" : "without the outline of the main page", !!at && at.head === frame && at.side === (frame && !options.hasTouch) && at.high, at);
    if (to === LINK) say("who it is and their workspace are asked for before app.js is there", await until(() => early() === "1,1,1,1", 3000), early());
    await shot(b, `loading-${name.replace(/\W+/g, "-")}`);
    await noted();
  } finally {
    const waiting = held; held = null;
    for (const [req, res] of waiting) server.emit("request", req, res);
    site.answer = usual;
  }
  if (end === "app") await $("#messages .msg").first().waitFor(); else await $("#login").waitFor();
  const asked = early(); await noted();
  const seen = await page.evaluate(() => globalThis.__seen);
  say(`then the ${end === "app" ? "main" : "sign-in"} page, with nothing empty and no other page on the way`, seen.filter((x, i) => x !== "nothing" || i > 0).join() === `loading,${end}`, seen);
  if (options.locale) say("no Chinese in any frame on the way", !await page.evaluate(() => globalThis.__chinese), await page.evaluate(() => globalThis.__chinese));
  if (name === "an expired link") say("which says so as well", (await $("#login-msg").innerText()).startsWith(words));
  if (name.startsWith("the server")) say("which says why, and the link can be tried again", await until(async () => (await $("#login-msg").innerText()).includes("連不到伺服器")) && page.url() === to, await $("#login-msg").innerText());
  // What early.js asked is not asked a second time.
  if (to === LINK && end === "app") say("and not again after that", asked === "1,1,1,1" && page.url() === home, [page.url(), asked]);
  if (end === "app") say("the main page is not laid out behind anything after that", await $("#loading").evaluate((n) => !n.classList.contains("ahead")));
});
for (const [name, options, words, works] of [
  ["the button of the mail, desktop", {}, "正在登入…", true],
  ["the button of the mail, phone, English, dark", { ...PHONE, locale: "en-US", picked: "dark" }, "Signing you in…", true],
  ["the button of a mail that is over", { ...PHONE, fine: /status of 403/, answers: (p, req) => /\/auth\/v1\/verify$/.test(req.url()) ? [403, { code: "otp_expired", msg: "Email link is invalid or has expired" }] : answer(p, req) }, "正在登入…", false],
]) await part(`loading, ${name}`, { signedIn: false, ...options }, async (b) => {
  const { page, $ } = b, say = (what, ok, detail) => check(`loading, ${name}: ${what}`, ok, detail);
  let go; const pressed = new Promise((r) => { go = r; });
  await page.route(/\/auth\/v1\/verify$/, async (r) => { if (r.request().method() === "POST") await pressed; await r.fallback(); });
  await page.goto(`${home}#token_hash=abc123`);
  await $("#login-link-go").click();
  const at = await page.evaluate(() => ({ text: document.getElementById("loading").innerText, login: document.getElementById("login").checkVisibility(), head: !!document.querySelector("#loading .f-head")?.checkVisibility() }));
  say("it says at once that it is signing in, in the outline of the main page", at.text.includes(words) && !at.login && at.head, at);
  await shot(b, `loading-${name.replace(/\W+/g, "-")}`);
  await page.evaluate(() => { const seen = globalThis.__came = []; new MutationObserver(() => { const now = ["loading", "login", "app"].filter((id) => !document.getElementById(id).hidden).join("+"); if (seen.at(-1) !== now) seen.push(now); }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["hidden"] }); });
  go();
  if (works) await $("#messages .msg").first().waitFor();
  else say("then why not", await until(async () => (await $("#login-msg").innerText()).startsWith("這個登入連結已經失效")) && await $("#login-form").isVisible(), await $("#login-msg").innerText());
  const came = await page.evaluate(() => globalThis.__came.filter((x) => x !== "loading"));
  say(`and the ${works ? "main" : "sign-in"} page comes next`, came.join() === (works ? "app" : "login"), came);
});
// Why a link did not work is in view on a low phone, also when the passkey button comes after it and pushes it down.
for (const [name, options, to, words, late] of [
  ["Chinese", {}, "#error=access_denied&error_code=otp_expired", "這個登入連結已經失效"],
  ["English", { locale: "en-US" }, "#error=access_denied&error_code=otp_expired", en.text["login.expired"].slice(0, 20)],
  ["not from the address", { answers: (p, req) => /\/(user|bootstrap|workspace_members)$/.test(new URL(req.url()).pathname) ? null : answer(p, req), fine: /ERR_FAILED|Failed to (load|fetch)|Load failed|NetworkError|access control checks|status of 0|CORS request did not succeed/ }, LINK.slice(home.length), "連不到伺服器"],
  ["while they type", {}, "#error=access_denied&error_code=otp_expired", "這個登入連結已經失效", "typing"],
  ["the button much later", {}, "#error=access_denied&error_code=otp_expired", "這個登入連結已經失效", "slow"],
]) await part(`a link that did not work, 390 by 664, ${name}`, { signedIn: false, ...PHONE, viewport: { width: 390, height: 664 }, ...options }, async (b) => {
  const { page, $, p, context } = b, what = `a link that did not work, 390 by 664, ${name}`, msg = $("#login-msg"), top = () => $("#login").evaluate((n) => n.scrollTop); // it scrolls, not the page
  const inView = () => msg.evaluate((n) => { const r = n.getBoundingClientRect(); return n.textContent !== "" && r.top >= 0 && r.bottom <= innerHeight + .5; });
  let go; const wait = new Promise((ok) => { go = ok; });
  p.passkeys = []; await context.addInitScript(knowsPasskeys, [true]);
  await context.addInitScript(() => { globalThis.__asked = 0; const see = Element.prototype.scrollIntoView; Element.prototype.scrollIntoView = function (...a) { if (this.id === "login-msg") globalThis.__asked++; return see.apply(this, a); }; });
  const times = () => page.evaluate(() => globalThis.__asked);
  if (late) await context.route("**/auth/v1/settings", async (route) => { await wait; await route.fallback(); });
  await page.goto(home + to); await $("#login").waitFor();
  if (late === "typing") await $("#email").focus();
  if (late === "slow") check(`${what}: it does not wait for the button for ever`, await until(async () => await times() === 1, 5000), await times());
  const before = await top(); go();
  await $("#login-passkey").waitFor();
  if (!late) check(`${what}: it can be read, below the button`, await until(async () => (await msg.innerText()).includes(words) && await inView(), 5000), [await msg.innerText(), await msg.boundingBox(), await top()]);
  await page.waitForTimeout(1200); // longer than the page waits for the button
  check(`${what}: the page ${late ? "stays where it was when the button comes" : "went there once"}`, await times() === (late === "typing" ? 0 : 1) && (!late || await top() === before), [await times(), before, await top()]);
  if (!late) check(`${what}: which is a way down`, await top() > 0, await top());
  check(`${what}: and the keyboard is where it was`, await page.evaluate(() => document.activeElement.id) === (late === "typing" ? "email" : ""), await page.evaluate(() => document.activeElement.id));
  await shot(b, `link-failed-${name.replace(/\W+/g, "-")}`);
});
await part("loading, the server takes the button of the mail and never answers", { signedIn: false, ...PHONE, fine: /ERR_ABORTED|aborted|timed out/i }, async (b) => {
  const { page, $ } = b;
  await page.addInitScript(() => { const after = AbortSignal.timeout.bind(AbortSignal); AbortSignal.timeout = (ms) => after(ms === 20000 ? 500 : ms); });
  let deaf = true;
  await page.route(/\/auth\/v1\/verify$/, (r) => deaf ? undefined : r.fallback());
  await page.goto(`${home}#token_hash=abc123`);
  await $("#login-link-go").click();
  check("the server never answers: it says so, with the button again", await until(async () => (await $("#login-msg").innerText()).includes("連不到伺服器") && await $("#login-link-go").isEnabled(), 5000) && !await $("#loading").isVisible(), await $("#login-msg").innerText());
  deaf = false; await $("#login-link-go").click();
  check("and pressing it once more signs in", await $("#messages .msg").first().waitFor().then(() => true, () => false));
});
await part("loading, the button of the mail in a browser without AbortSignal.timeout", { signedIn: false }, async (b) => {
  await b.page.addInitScript(() => { AbortSignal.timeout = undefined; });
  await b.page.goto(`${home}#token_hash=abc123`); await b.$("#login-link-go").click();
  check("signs in all the same", await b.$("#messages .msg").first().waitFor({ timeout: 5000 }).then(() => true, () => false));
});
await part("loading, back from the mail to the workspace they were in", { signedIn: false }, async (b) => {
  const { page, $, call } = b;
  await page.addInitScript(([k, v]) => localStorage.setItem(k, v), [`botdle.workspace.${U}`, WS]);
  await page.goto(LINK); await $("#messages .msg").first().waitFor();
  check("the workspace they were in is asked for once", call("GET", "/rest/v1/workspaces").filter((r) => r.url().includes("channels")).length === 1 && call("GET", "/rest/v1/channel_members").filter((r) => r.url().includes("permission=eq.admin")).length === 1, call("GET", "/rest/v1/workspaces").map((r) => r.url()));
});
await part("loading, answers that were asked for with another token", {}, async (b) => {
  await b.page.addInitScript(() => { globalThis.botdleEarly = { get: () => ({ bearer: "Bearer someone.else", answer: Promise.resolve(new Response("[]", { headers: { "Content-Type": "application/json" } })) }), delete() {} }; });
  await b.page.goto(home);
  check("they are not used", await b.$("#messages .msg").first().waitFor({ timeout: 5000 }).then(() => true, () => false));
});
for (const last of [false, true]) await part(`loading, a server that does not send what is in the workspace along${last ? ", for the one they were in" : ""}`, { fine: /status of 400/, answers: (p, req) => decodeURIComponent(req.url()).includes("channels(*)") ? [400, { code: "PGRST200", message: "no relationship" }] : answer(p, req) }, async (b) => {
  if (last) await b.page.addInitScript(([k, v]) => localStorage.setItem(k, v), [`botdle.workspace.${U}`, WS]);
  await b.page.goto(home); await b.$("#messages .msg").first().waitFor();
  check("it is asked for one by one, and all there", await b.$("#channels li").count() > 0 && await b.$("#bots li.bot").count() > 0 && b.call("GET", "/rest/v1/channels").length > 0, [await b.$("#channels li").count(), await b.$("#bots li.bot").count(), b.call("GET", "/rest/v1/channels").length]);
});
await part("several workspaces", {}, async (b) => {
  const { p, $, call } = b, member = (id, role, created_at) => ({ user_id: U, workspace_id: id, role, display_name: "小安", workspace: { id, name: id, owner_id: role === "owner" ? U : "u9", created_at } });
  p.tables.workspace_members = [member("theirs", "admin", iso(9000)), member("later", "owner", iso(100)), member(WS, "owner", iso(500))];
  await enter(b);
  check("several workspaces: their own oldest one opens, without the function", await $("#ws-name").innerText() === WS && !call("POST", "/functions/v1/api/owner/bootstrap").length, await $("#ws-name").innerText());
  // The real server sends what is in the workspace along, as flows.mjs has it.
  const { channels, agents, connectors, workspace_members } = p.tables, inside = { channels, agents: agents.toSorted((a, b) => a.handle < b.handle ? -1 : 1).map((a) => ({ ...a, connectors: connectors.filter((c) => c.agent_id === a.id) })), people: workspace_members.map(({ workspace: _, ...m }) => m) };
  for (const m of workspace_members) Object.assign(m.workspace, inside);
  const looks = () => b.page.evaluate(() => ["channels", "bots"].map((id) => document.getElementById(id).innerText).join("|")), before = await looks();
  const from = p.calls.length, asked = () => p.calls.slice(from).map((r) => /\/rest\/v1\/(\w+)/.exec(r.url())?.[1]).filter(Boolean);
  await b.page.evaluate((user) => localStorage.removeItem(`botdle.workspace.${user}`), U);
  await b.page.reload(); await $("#messages .msg").first().waitFor();
  check("several workspaces: what is in it comes with it, and is not waited for again", asked().includes("messages") && !asked().slice(0, asked().indexOf("messages")).some((x) => ["channels", "agents", "connectors"].includes(x)) && await looks() === before && before.length > 5, [asked(), before, await looks()]);
});
await part("two tabs, each in a workspace of its own", {}, async (b) => {
  const { p, $, page, context } = b, CLUB = "33333333-3333-4333-8333-333333333333", other = await context.newPage(), o = (s) => other.locator(s);
  p.tables.workspaces = [{ id: WS, name: "我的工作區", owner_id: U }, { id: "ws2", name: "讀書會", owner_id: U }];
  p.tables.channels.push({ ...p.tables.channels[0], id: CLUB, workspace_id: "ws2", name: "club" });
  p.tables.workspace_members.push({ user_id: U, workspace_id: "ws2", role: "owner", display_name: "小安" });
  await enter(b);
  await other.goto(`${home}#c=${CLUB}`); await until(async () => (await o("#channel-title").innerText()).includes("club"));
  const names = async () => [await $("#ws-name").innerText(), await o("#ws-name").innerText()].join();
  check("two tabs: each shows its own", await names() === "我的工作區,讀書會", await names());
  await $("#body").fill("寫到一半"); await o("#body").fill("另一邊的");
  // Without the channel in the address: only the tab itself knows.
  for (const x of [page, other]) await x.evaluate(() => history.replaceState(null, "", location.pathname));
  await Promise.all([page.reload(), other.reload()]);
  await $("#messages .msg").first().waitFor(); await until(async () => (await o("#channel-title").innerText()).includes("club"));
  check("two tabs: both loaded again, each is where it was, with what was typed there", await names() === "我的工作區,讀書會" && await until(async () => await $("#body").inputValue() === "寫到一半" && await o("#body").inputValue() === "另一邊的"), [await names(), await $("#body").inputValue(), await o("#body").inputValue()]);
  const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  check("two tabs: and it is out of the storage again", !/寫到一半|另一邊的/.test(kept), kept);
  await page.goto(`${home}about/`); await page.goBack(); await $("#messages .msg").first().waitFor();
  check("two tabs: to another page and Back: the same", await until(async () => await $("#body").inputValue() === "寫到一半") && await names() === "我的工作區,讀書會", [await names(), await $("#body").inputValue()]);
  await other.close();
});
const PRESSED = "button, a[href], summary, select, textarea, input:not([type=hidden]), [role=button], [role=option], [role=tab]";
const SMALLER = [ // the only ones that may be, each with why
  [".msg .text a, .msg .text .at-bot, .notice-line .name-btn", "in the middle of a sentence: the lines above and below are as close (WCAG 2.5.8, inline)"],
  [".po article a", "as above, in a policy page or a guide"],
  [".msg.cont.talk .face-btn", "behind the cover of .msg.cont until it is scrolled to; the bot's name above opens the same"],
];
const reaches = (page, within) => page.evaluate(([pressed, smaller, within]) => {
  const root = document.querySelector(within), hand = (n) => getComputedStyle(n).cursor === "pointer";
  // Also what only looks like it can be pressed: a script may listen there.
  const all = [...root.querySelectorAll("*")].filter((n) => n.matches(pressed) || (hand(n) && !hand(n.parentElement) && !n.closest(`label, ${pressed}`) && !n.querySelector(pressed)));
  const at = (n) => { for (; n; n = n.parentElement) { if (all.includes(n)) return n; if (n.matches("label") && n.control) return n.control; } };
  return all.flatMap((n) => {
    const box = n.matches("[type=checkbox], [type=file]") && n.labels[0] || n;
    if (!box.checkVisibility({ visibilityProperty: true })) return [];
    box.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const r = [...box.getClientRects()].sort((a, b) => b.width - a.width)[0];
    if (!r?.width) return [];
    const x = r.x + r.width / 2, y = r.y + r.height / 2, hit = (dx, dy) => at(document.elementFromPoint(x + dx, y + dy)) === n;
    const far = (dx, dy) => { let d = 0; for (let step = 4; step >= .25; step /= 2) while (d < 60 && hit(dx * (d + step), dy * (d + step))) d += step; return d; };
    const name = n.id ? `#${n.id}` : `${n.parentElement.id ? `#${n.parentElement.id} > ` : ""}${n.localName}${[...n.classList].map((c) => `.${c}`).join("")}`;
    const [wide, high] = hit(0, 0) ? [far(-1, 0) + far(1, 0), far(0, -1) + far(0, 1)] : [0, 0];
    return [{ name, says: (n.getAttribute("aria-label") ?? box.textContent).trim().slice(0, 20), wide, high, why: smaller.find(([s]) => n.matches(s))?.[1] }];
  });
}, [PRESSED, SMALLER, within]);
const deletable = (channels) => channels.map((c) => ({ archived_at: null, is_default: false, ...c })); // none is the default one, so that all of a channel's settings are there
const SMALL = engine === "firefox" ? 43 : 43.5; // measured in steps of .25 from the middle, and Firefox finds nothing in the last half pixel of an edge
const touched = [];
// must: what has to be among them, or the check would pass on a page that shows too little.
async function fits({ page }, where, within, ...must) {
  const all = await reaches(page, within), small = all.filter((x) => !x.why && Math.min(x.wide, x.high) < SMALL);
  const none = await page.evaluate(([within, must]) => must.filter((s) => ![...document.querySelector(within).querySelectorAll(s)].some((n) => n.checkVisibility({ visibilityProperty: true }))), [within, must]);
  touched.push(...all.map((x) => ({ where, ...x })));
  check(`touch: ${where}, each of ${all.length} is 44 by 44 or more`, all.length && !small.length && !none.length, [...small.map((x) => `\n  ${x.name} "${x.says}" ${x.wide} x ${x.high}`), ...none.map((s) => `\n  not there: ${s}`)].join(""));
}
// my_workspaces() for someone in five, two of them their own. max: how many of those they may have.
const fiveOf = (max) => ({ max_owned: max, owned: 2, workspaces: [[WS, "我的工作區", true, true], ["ws2", "旅行計畫", true, true], ["ws3", "山貓讀書會", false, true], ["ws4", "週末樂團", false], ["ws5", "實驗室", false]].map(([id, name, mine, news = false]) => ({ id, name, mine, news, owner_id: mine ? U : "u2", role: mine ? "owner" : "member", created_at: iso(9000) })) });
const LONG = Array.from({ length: 9 }, (_, i) => `第${i + 1}段說明這次的安排，內容不短，要好幾行才放得下，所以會先摺起來。`).join("\n\n");
const LONGER = Array.from({ length: 14 }, (_, i) => `第${i + 1}段說明這次的安排，內容不短，要好幾行才放得下。`).join("\n\n");
const SHORT = "行程排好了，**星期五**前要決定訂哪一家。";
const POINTS = { "/owner/summary": () => ({ enabled: true }), "/owner/messages/m14/summary": () => ({ summary: SHORT }), "/owner/messages/m15/summary": () => ({ summary: SHORT }), "/owner/messages/m16/summary": () => [502, { message: "summary_refused: no" }] };
// A channel with all there is to press in it: people, bots in every state, quotes, emoji, files, a folded text.
function busy(p) {
  const { agents, connectors, channel_members, messages, message_reactions, approvals, workspace_members, message_state_log, audit_log, channels } = Object.assign(p.tables, { message_state_log: [], audit_log: [] });
  channels.push({ ...channels[0], id: "c-trip", name: "trip" });
  workspace_members.push({ user_id: "u2", workspace_id: WS, role: "member", display_name: "阿明" });
  for (const [i, name] of ["Writer", "Ada", "Planner", "Newcomer"].entries()) {
    const id = `a${i + 3}`;
    agents.push({ ...agents[1], id, handle: name.toLowerCase(), display_name: name });
    if (name !== "Newcomer") connectors.push({ ...connectors[1], id: `k${i + 3}`, agent_id: id });
    if (i < 2) channel_members.push({ ...channel_members[1], id: `g-${id}`, agent_id: id });
  }
  Object.assign(connectors[0], { capabilities: ["os:macos", "update_command", "update_manual:off"] });
  Object.assign(connectors[2], { last_heartbeat_at: iso(9000), last_poll_at: iso(9000) }); // Writer is offline
  const say = (id, ago, body, more) => messages.push({ ...messages[0], id, body, created_at: iso(ago), ...more }), mine = { sender_kind: "human", sender_agent_id: null, sender_user_id: U, hop: 0 };
  say("m5", 80, "我看可以，@scout 你覺得呢？", { ...mine, sender_user_id: "u2" });
  say("m6", 78, "再加一站", { ...mine, sender_user_id: "u2", attachments: [{ path: "ws1/c/dot.png", name: "dot.png", mime: "image/png", size: 99 }] }); // as small as a picture gets
  say("m7", 70, "@all 誰有空？", mine);
  say("m8", 60, LONG, { reply_to_id: "m1" });
  say("m9", 58, "資料在 https://example.com/a 請看", { reply_to_id: "m5" });
  say("m10", 50, "好，就這樣", { ...mine, reply_to_id: "m1" });
  say("m11", 45, "Ada 加入了", { sender_kind: "system", sender_agent_id: null, meta: { event: "bot_joined", agent_id: "a4", handle: "ada", display_name: "Ada" } });
  say("m12", 40, "要訂票", { type: "approval_request" });
  say("m13", 30, "@coder @ada 幫我看", mine);
  // Long enough for a button that shows the main point: after a name, after one's own, and one that then fails.
  say("m14", 28, LONGER); say("m15", 26, LONGER, mine); say("m16", 24, LONGER); say("m17", 22, LONGER);
  approvals.push({ id: "ap1", request_message_id: "m12", action_summary: "訂票", payload: { cost: 1200 }, status: "pending", decided_by: null, decided_at: null, note: null, expires_at: iso(-3600), approver_ids: [U] });
  for (const [message_id, emoji, by] of [["m4", "👌", "a1"], ["m4", "🎉", "a2"], ["m4", "👀", "a3"], ["m5", "👍", "a1"], ["m7", "👀", "a2"], ["m7", "👌", "a1"], ["m8", "👍", null]]) message_reactions.push({ message_id, channel_id: CH, emoji, agent_id: by, user_id: by ? null : U, created_at: iso() });
  const step = (message_id, connector_id, state, more) => message_state_log.push({ id: message_state_log.length + 1, message_id, channel_id: CH, connector_id, state, reason_code: null, detail: {}, at: iso(50), ...more });
  for (const k of ["k1", "k2"]) for (const s of ["dispatched", "replied"]) step("m7", k, s);
  step("m7", "k5", "failed", { reason_code: "not_in_channel" }); // a button that adds it
  step("m7", "k3", "dispatched"); // a command to copy
  step("m13", "k2", "dispatched"); step("m10", "k1", "replied", { detail: { no_reply: true, reaction: "👀" } }); // one bot: 👀 with an arrow
  step("m5", "k1", "replied", { detail: { no_reply: true } }); step("m5", "k2", "replied", { detail: { no_reply: true, reaction: "👀" } }); // seen, and "I answer later"
  message_reactions.push({ message_id: "m5", channel_id: CH, emoji: "👀", agent_id: "a2", user_id: null, created_at: iso() });
  for (let i = 0; i < 51; i++) audit_log.push({ id: i + 1, workspace_id: WS, at: iso(i * 60), actor_kind: "user", actor_user_id: U, action: "channel.paused", target_type: "channel", target_id: CH, detail: {} });
  Object.assign(p.rpc, { audit_people: [{ user_id: U, role: "owner", name: "小安" }], channel_roster: ["a1", "a2"].map((agent_id) => ({ agent_id, connection: { replies: "at_once" }, owner: { user_id: U }, last_seen_at: iso(3), human_only: false, open_task_count: 0, open_tasks: [] })) });
  p.hub = { ...POINTS, "/owner/connect": (b) => ({ agent: { handle: b.handle, display_name: b.display_name }, connect_code: "bdc_sample", expires_at: iso(-1800) }),
    "/owner/pair/lookup": () => ({ requested_name: "Helper", requested_mode: "polling", capabilities: [], connector_version: "botdle-py/0.12.0", expires_at: iso(-600) }) };
}
const onPhone = async (b) => { busy(b.p); await enter(b); await b.$("#channel-faces .face").first().waitFor(); };
const CHAT = { ...PHONE, fine: /^error: (Failed to load resource: .* status of 50[02]|no words for this error: +down$)/, answers: (p, req) => p.down && req.method() === "POST" && req.url().includes("/rest/v1/messages") ? [500, { message: "down" }] : answer(p, req) };

// ---- deleting a channel: its name is copied, and pasted ----
for (const [size, options] of [["wide", {}], ["phone", PHONE]]) await part(`deleting a channel, ${size}`, options, async (b) => {
  const { page, $, p, context } = b, yes = $("#delete-yes"), box = $("#delete-name"), copy = $("#delete-copy button"), say = (what, ...is) => check(`deleting a channel, ${size}: ${what}`, ...is);
  if (engine === "chromium") await context.grantPermissions(["clipboard-read", "clipboard-write"]); // the others know no such permissions
  p.tables.channel_briefs = []; p.tables.channels = deletable(p.tables.channels);
  const ask = async () => { await enter(b); await $("#channel-gear").click(); await toRoom(b, "manage"); await $("#channel-delete").click(); await copy.waitFor(); };
  const focused = () => box.evaluate((n) => n === document.activeElement), press = () => size === "phone" ? copy.tap() : copy.click();
  await ask();
  say("the box has the focus, and is named by what to do and the channel", await focused() && await page.getByRole("textbox", { name: "輸入頻道名稱來確認 general", exact: true }).count() === 1);
  await box.fill("gen"); await press();
  say("the copy button says so, below too", await until(async () => await copy.innerText() === "已複製 ✓" && await $("#toast").innerText() === "已複製頻道名稱"), await copy.innerText());
  say("then the box has the focus, with what was typed, and nothing can be deleted", await focused() && await box.inputValue() === "gen" && await yes.isDisabled());
  if (engine === "chromium") {
    const has = await page.evaluate(() => navigator.clipboard.readText());
    say("exactly the name is copied", has === "general", JSON.stringify(has));
    await page.keyboard.press("ControlOrMeta+a"); await page.keyboard.press("ControlOrMeta+v");
    say("pasted, it can be deleted", await box.inputValue() === "general" && await yes.isEnabled(), await box.inputValue());
    await box.fill("#"); await page.keyboard.press("End"); await page.keyboard.press("ControlOrMeta+v");
    say("after a # too", await box.inputValue() === "#general" && await yes.isEnabled(), await box.inputValue());
    await page.evaluate(() => navigator.clipboard.writeText("something else"));
  }
  const asked = () => p.calls.filter((r) => r.method() === "POST" && r.url().endsWith("/delete")).length;
  await box.fill("general"); await copy.focus(); for (let i = 0; i < 4; i++) await page.keyboard.down("Enter"); await page.keyboard.up("Enter");
  say("Enter held down on the copy button deletes nothing, with the name there too", await focused() && await yes.isEnabled() && await $("#delete-sheet").isVisible() && !asked(), asked());
  if (size === "phone") await fits(b, "deleting a channel", "#delete-sheet", "#delete-copy button", "#delete-name", "#delete-yes");
  // Without the clipboard API: a text field in the sheet, as the page behind it can't have the focus.
  await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true }); document.addEventListener("copy", () => { window.copied = document.activeElement.value; }); });
  await box.fill("gen"); await press();
  say("the old way copies the name", await page.evaluate(() => window.copied) === "general");
  say("and leaves the focus and what was typed", await focused() && await box.inputValue() === "gen" && await yes.isDisabled() && !await $("#delete-sheet textarea").count());
  if (engine === "chromium") {
    await page.keyboard.press("ControlOrMeta+a"); await page.keyboard.press("ControlOrMeta+v");
    say("pasted, it is the name", await box.inputValue() === "general" && await yes.isEnabled(), await box.inputValue());
  }
  for (const [what, name] of [["80 letters", `a${"bcdefghij".repeat(9)}`.slice(0, 80)], ["80 wide letters", "頻道名稱很長的時候".repeat(9).slice(0, 80)]]) {
    p.tables.channels[0].name = name; await ask();
    const at = () => page.evaluate(() => {
      const r = (s) => { const { left, right, top, bottom } = document.querySelector(s).getBoundingClientRect(); return { left, right, top, bottom }; }, sheet = document.querySelector("#delete-sheet"), body = document.querySelector("#delete-form");
      return { wide: [sheet, body].map((n) => n.scrollWidth - n.clientWidth), box: r("#delete-name"), name: r("#delete-channel"), copy: r("#delete-copy button") };
    });
    const was = await at();
    say(`${what}: nothing sticks out, and the button is whole beside the name`, was.wide.every((n) => n <= 0) && was.name.left >= was.box.left - 1 && was.name.right <= was.copy.left && was.copy.right <= was.box.right + 1 && was.name.bottom <= was.box.top && was.copy.top >= was.name.top, was);
    await press(); await until(async () => await copy.innerText() === "已複製 ✓");
    const now = await at(); say(`${what}: nothing moves when it is pressed`, Math.abs(now.box.top - was.box.top) < 1 && Math.abs(now.name.right - was.name.right) < 1, [was, now]);
  }
});

// ---- the main point of a long message ----
for (const [size, options] of [["wide", {}], ["phone", PHONE]]) await part(`main point, ${size}`, { ...options, fine: CHAT.fine }, async (b) => {
  const { page, $, p, call } = b, list = $("#messages"), row = (id) => $(`#messages [data-id="${id}"]`), ask = (id) => row(id).locator(".point-btn"), point = (id) => row(id).locator(".point"), say = (what, ...is) => check(`main point, ${size}: ${what}`, ...is);
  busy(p);
  p.tables.messages = p.tables.messages.filter((m) => ["m1", "m14", "m15", "m16", "m17"].includes(m.id));
  // Someone else's, with a quote, a picture and an emoji: nothing in it is folded.
  p.tables.messages.push({ ...p.tables.messages[0], id: "m18", body: LONGER, created_at: iso(25), sender_kind: "human", sender_agent_id: null, sender_user_id: "u2", reply_to_id: "m1", attachments: [{ path: "ws1/c/dot.png", name: "dot.png", mime: "image/png", size: 99 }] });
  p.tables.message_reactions.push({ message_id: "m18", channel_id: CH, emoji: "👍", agent_id: "a1", user_id: null, created_at: iso() });
  p.tables.messages.push({ ...p.tables.messages[0], id: "t1", body: LONGER, created_at: iso(20), thread_root_id: "m18" });
  p.rpc.channel_threads = ({ p_root_ids: ids }) => [200, ids.filter((x) => x === "m18").map((root_id) => ({ root_id, replies: 1, last_at: iso(20), people: [], seen_at: iso(1), unread: 0 }))]; p.rpc.thread_seen = () => [200, null];
  for (const id of ["m17", "m18", "t1"]) p.hub[`/owner/messages/${id}/summary`] = () => ({ summary: SHORT.repeat(6) }); // some lines
  await enter(b); await ask("m17").waitFor();
  const top = (n) => n.evaluate((x) => x.getBoundingClientRect().top), still = (a, z) => Math.abs(a - z) <= 1, rest = () => page.waitForTimeout(100);
  const atEnd = () => list.evaluate((n) => n.scrollHeight - n.scrollTop - n.clientHeight < 4);
  const whole = (n) => n.evaluate((x) => { const r = x.getBoundingClientRect(), box = x.closest("#messages, [data-part=messages]").getBoundingClientRect(); return r.top >= box.top && r.bottom <= box.bottom + 1; });
  const focused = (n) => n.evaluate((x) => x === document.activeElement);
  say("the newest message is still in sight", await atEnd());
  const rows = await list.evaluate((n) => [...n.querySelectorAll(".point-btn")].map((btn) => {
    const at = (x) => x?.getBoundingClientRect(), text = btn.closest(".text"), a = at(btn), t = at(text), f = at(text.querySelector(".fold-btn")), words = document.createRange(); words.setStart(text, 0); words.setEndBefore(btn.parentNode);
    return { id: btn.closest("li").dataset.id, folded: !!f, inside: a.left >= t.left && a.right <= t.right && a.bottom <= t.bottom, below: a.top >= at(words).bottom - 1, line: !f || (Math.abs(f.top - a.top) < 1 && Math.abs(f.bottom - a.bottom) < 1 && f.right <= a.left), up: Math.round(t.bottom - a.bottom), high: a.height };
  }));
  say("each button is at the end of its frame, in one line after the one that shows all", rows.length === 5 && rows.every((r) => r.inside && r.below && r.line) && rows.filter((r) => r.folded).map((r) => r.id).join() === "m14,m16,m17", rows);
  say("it stands and looks the same with and without that one", new Set(rows.map((r) => `${r.up} ${r.high}`)).size === 1, rows);
  const faces = await list.evaluate((n) => ["m14", "m16", "m18"].map((id) => { const li = n.querySelector(`[data-id="${id}"]`), [f, x] = [".avatar", ".text"].map((s) => li.querySelector(s).getBoundingClientRect()); return Math.abs(f.top - x.top); }));
  say("the face stays beside the text", faces.every((d) => d <= 4), faces);
  await shot(b, `point-${size}-before`);

  // By the keyboard, on a folded one.
  await ask("m14").evaluate((n) => n.scrollIntoView({ block: "center" })); await rest();
  const fold = row("m14").locator(".fold-btn"), was = [await top(row("m14")), await top(fold)];
  await ask("m14").focus(); await page.keyboard.press("Enter"); await row("m14").locator(".point.done").waitFor(); await rest();
  const now = [await top(row("m14")), await top(fold)];
  say("it shows as plain text, and the keyboard is at it", await point("m14").locator("p").textContent() === SHORT && await focused(point("m14")) && !await ask("m14").count());
  say("neither the message nor the button that shows all moves", still(was[0], now[0]) && still(was[1], now[1]), [was, now]);
  say("only that message was asked for", p.calls.filter((r) => /\/messages\/.*\/summary$/.test(r.url()) && r.method() === "POST").length === 1 && call("POST", "/functions/v1/api/owner/summary").length === 1);
  const under = (id) => row(id).evaluate((li) => { const at = (s) => li.querySelector(`:scope > ${s}`)?.getBoundingClientRect(), box = at(".point"), below = [at(".attachments"), at("div.acts")].filter((r) => r?.height); return box.top >= at(".text").bottom && below.every((r) => r.top >= box.bottom); });
  say("it is under the frame", await under("m14"));
  await fold.click(); await rest();
  say("shown whole, it is still there", await fold.getAttribute("aria-expanded") === "true" && await point("m14").isVisible() && await under("m14"));
  await fold.click(); await rest(); say("and folded again", await fold.getAttribute("aria-expanded") === "false" && await point("m14").isVisible());

  // The answer comes while what is below is read: that stays where it is, also when it belongs to the same message.
  for (const [id, what] of [["m15", async () => row("m18").locator(".text")], ["m18", async () => row("m18").locator(".attachments")]]) {
    let give; const late = new Promise((ok) => { give = ok; });
    await b.context.route(`**/messages/${id}/summary`, async (route) => { await late; await route.fallback(); });
    await ask(id).evaluate((n) => n.scrollIntoView({ block: "center" })); await rest();
    await ask(id).click(); await row(id).locator(".point.busy").waitFor();
    await row(id).evaluate((li) => { const ol = li.parentNode; ol.scrollTop += li.querySelector(":scope > .point").getBoundingClientRect().bottom - ol.getBoundingClientRect().top + (li.dataset.id === "m18" ? -4 : 2); }); await rest();
    const read = await what(), before = await top(read);
    give(); await row(id).locator(".point.done").waitFor(); await rest();
    say(`${id}: what is read below it stays in place`, still(await top(read), before), [before, await top(read)]);
    say(`${id}: and it is in its place`, await under(id));
  }

  // It fails, and works the second time.
  await ask("m16").evaluate((n) => n.scrollIntoView({ block: "center" })); await rest();
  await ask("m16").click(); await row("m16").locator(".point.failed").waitFor();
  const again = point("m16").locator("button"); await again.waitFor();
  say("when it fails, the way to try again is under the frame", await under("m16") && await whole(again));
  p.hub["/owner/messages/m16/summary"] = () => ({ summary: SHORT });
  await again.focus(); await page.keyboard.press("Enter"); await row("m16").locator(".point.done").waitFor();
  say("and trying again works, with the keyboard at it", await focused(point("m16")));

  // At the very bottom, the last one.
  let give; const late = new Promise((ok) => { give = ok; });
  await b.context.route("**/messages/m17/summary", async (route) => { await late; await route.fallback(); });
  await list.evaluate((n) => { n.scrollTop = n.scrollHeight; }); await rest();
  await ask("m17").click(); await row("m17").locator(".point.busy").waitFor(); await rest();
  say("at the very bottom, the last one's comes into sight", await whole(point("m17")) && await atEnd());
  give(); await row("m17").locator(".point.done").waitFor(); await rest();
  say("and so does the answer", await whole(point("m17")) && await atEnd());
  await shot(b, `point-${size}`);

  // In a thread, which shows the same message as the channel.
  await row("m18").locator(".more-btn").evaluate((n) => n.click()); await $("#msg-menu button").first().evaluate((n) => n.click());
  const root = $('#thread [data-id="m18"]'); await root.locator(".point.done").waitFor();
  say("a thread has it in the same place", await root.evaluate((li) => li.querySelector(":scope > .text").nextElementSibling.matches(".point") && !li.querySelector(".point-btn")));
  const answer = $('#thread [data-id="t1"]');
  await $("#thread [data-part=messages]").evaluate((n) => { n.scrollTop = n.scrollHeight; }); await rest();
  await answer.locator(".point-btn").focus(); await page.keyboard.press("Enter"); await answer.locator(".point.done").waitFor(); await rest();
  say("pressed in a thread, at its very bottom: in sight, with the keyboard at it", await whole(answer.locator(".point")) && await focused(answer.locator(".point")));
});

// A finger that presses twice: the button is gone by the second time, and that one may not open the thread. Nothing tells
// a page that both belong together, so each of them stands for a phone that is slow to draw, or a finger that is slow.
await part("main point, pressed twice", PHONE, async (b) => {
  const { page, $, p } = b, list = $("#messages"), cases = [];
  busy(p);
  const [first] = p.tables.messages, who = { folded: {}, whole: { sender_kind: "human", sender_agent_id: null, sender_user_id: "u2", hop: 0 }, own: { sender_kind: "human", sender_agent_id: null, sender_user_id: U, hop: 0 } };
  p.tables.messages.splice(0);
  // at: how far down the button the finger is. edge: the button is at the lower edge, so that the list moves up with the press.
  for (const kind of Object.keys(who)) for (const [pause, at, edge] of [[120, .1, false], [420, .5, false], [900, .1, false], ...(kind === "folded" ? [[1800, .5, false]] : []), [120, .5, true], [900, .9, true]]) cases.push({ id: `two${cases.length}`, kind, pause, at, edge });
  cases.forEach(({ id, kind }, i) => p.tables.messages.push({ ...first, id, body: LONGER, created_at: iso(200 - i), ...who[kind] }));
  p.tables.messages.push({ ...first, id: "end", body: LONGER, created_at: iso(5) });
  let give; const late = new Promise((ok) => { give = ok; });
  await b.context.route("**/messages/two*/summary", async (route) => { await late; await route.fallback(); });
  for (const { id } of cases) p.hub[`/owner/messages/${id}/summary`] = () => ({ summary: SHORT });
  p.rpc.channel_threads = () => [200, []]; p.rpc.thread_seen = () => [200, null];
  await enter(b); await $('[data-id="end"] .point-btn').waitFor();
  const wrong = [], hidden = [];
  for (const { id, kind, pause, at, edge } of cases) {
    const btn = $(`#messages [data-id="${id}"] .point-btn`), what = `${kind}, ${pause} ms, at ${at}${edge ? ", at the lower edge" : ""}`;
    await btn.evaluate((n, edge) => { const ol = n.closest("#messages"), r = n.getBoundingClientRect(), o = ol.getBoundingClientRect(); ol.scrollTop += edge ? r.bottom - o.bottom + edge : r.top - (o.top + o.bottom) / 2; }, edge && (kind === "folded" ? 60 : 2)); // after the one that shows all it has to be clear of the way down to the latest
    await page.waitForTimeout(350); // and the press before is over
    const r = await btn.evaluate((n) => { const { left, top, width, height } = n.getBoundingClientRect(); return { left, top, width, height }; }), x = r.left + r.width / 2, y = r.top + r.height * at;
    await page.touchscreen.tap(x, y); await $(`#messages [data-id="${id}"] .point.busy`).waitFor();
    if (edge && !await $(`#messages [data-id="${id}"] .point`).evaluate((n) => { const r = n.getBoundingClientRect(), o = n.closest("#messages").getBoundingClientRect(); return r.top >= o.top && r.bottom <= o.bottom; })) hidden.push(what);
    await page.waitForTimeout(pause); await page.touchscreen.tap(x, y); await page.waitForTimeout(150);
    if (await $("#thread").isVisible()) { wrong.push(what); await $("#thread-close").click(); await $("#thread").waitFor({ state: "hidden" }); }
  }
  check("main point, pressed twice: no thread opens", !wrong.length, `\n  ${wrong.join("\n  ")}`);
  check("main point, pressed at the lower edge, further up than the end: the line that says it is working is in sight", !hidden.length, `\n  ${hidden.join("\n  ")}`);
  give(); await page.waitForTimeout(1100);
  // The words themselves still open it, also right under a main point that was asked for.
  await $(`#messages [data-id="${cases[0].id}"] .text`).evaluate((n) => n.scrollIntoView({ block: "center" })); await page.waitForTimeout(350);
  await $(`#messages [data-id="${cases[0].id}"] .text`).tap({ position: { x: 60, y: 40 } }); await $("#thread").waitFor();
  check("main point, pressed twice: a press on the words still opens the thread", await $("#thread").isVisible());
});

// ---- the list of bots to mention: only once an @ is typed ----
for (const [size, options] of [["wide", {}], ["phone", PHONE]]) await part(`mentions, ${size}`, options, async (b) => {
  const { page, $, p } = b, phone = size === "phone", list = $("#mention-list"), rect = (s) => $(s).evaluate((n) => { const r = n.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, wide: r.width, high: r.height }; });
  for (let i = 1; i <= 8; i++) { // more than fit
    p.tables.agents.push({ ...p.tables.agents[1], id: `h${i}`, handle: `helper-${i}`, display_name: `Helper ${i}` });
    p.tables.channel_members.push({ ...p.tables.channel_members[1], id: `g-h${i}`, agent_id: `h${i}` });
  }
  await onPhone(b);
  await $("#body").click(); await page.waitForTimeout(100);
  const rest = await rect("#composer"), row = await rect("#composer-row");
  check(`mentions, ${size}: a tap into the text box brings up no list, and nothing stands over the box`, await list.isHidden() && row.top - rest.top <= 9, [rest.top, row.top]);
  check(`mentions, ${size}: ${phone ? "a button for it, and the hint is one line" : "with a keyboard there is no button for it"}`, await $("#at-btn").isVisible() === phone && row.high < 60, row.high);
  if (phone) await $("#at-btn").tap(); else await page.keyboard.type("@");
  await list.waitFor();
  check(`mentions, ${size}: @ lists them all, the box in focus and in its place`, await list.locator("[role=option]").count() === 13 && await $("#body").inputValue() === "@" && await page.evaluate(() => document.activeElement.id === "body") && (await rect("#composer")).top === rest.top, await list.innerText());
  // Cut in half, the last one in sight says that there are more; also with the keyboard of a phone open.
  const cut = () => list.evaluate((n) => { const r = n.getBoundingClientRect(), end = r.bottom - n.clientTop; const part = [...n.children].map((x) => { const y = x.getBoundingClientRect(); return (end - y.top) / y.height; }).filter((x) => x > 0 && x < 1); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, part, scrolls: n.scrollHeight > n.clientHeight }; });
  for (const height of phone ? [740, 568, 400, 320] : [900, 600]) {
    const { width } = page.viewportSize();
    await page.setViewportSize({ width, height }); await page.waitForTimeout(100);
    const got = await cut(), head = await rect("#channel-head"), box = await rect("#composer-row");
    check(`mentions, ${size}, ${height} high: under the title, over the box, and half a row shows that there are more`, got.scrolls && got.top >= head.bottom && got.bottom <= box.top && got.left >= 0 && got.right <= width && got.part.length === 1 && got.part[0] > .3 && got.part[0] < .8, { got, head, box });
    if (height < 600) await shot(b, `mentions-${size}-${height}`);
  }
  await page.setViewportSize(phone ? PHONE.viewport : { width: 1440, height: 900 }); await page.waitForTimeout(100);
  await shot(b, `mentions-${size}`);
  await page.keyboard.press("ArrowUp");
  check(`mentions, ${size}: the arrows bring the last one into sight`, await list.evaluate((n) => n.lastElementChild.getAttribute("aria-selected") === "true" && n.lastElementChild.getBoundingClientRect().bottom <= n.getBoundingClientRect().bottom));
  const all = list.locator("[data-id=all]");
  if (phone) await all.tap(); else await all.click();
  check(`mentions, ${size}: a pick goes into the box, which keeps the focus, and before sending it says how many it wakes`, await $("#body").inputValue() === "@all " && await list.isHidden() && await page.evaluate(() => document.activeElement.id === "body") && (await $("#all-note").innerText()).startsWith("@all 會叫醒這個頻道的 12 個 bot"), [await $("#body").inputValue(), await $("#all-note").innerText()]);
  await shot(b, `mentions-${size}-all`);
  if (!phone) return;
  await $("#body").fill("");
  for (const width of [390, 360, 320]) { // where it would leave less than eight letters a line, the button gives way
    await page.setViewportSize({ width, height: 700 }); await page.waitForTimeout(100);
    const text = await rect("#body"), found = await $("#at-btn").isVisible();
    check(`mentions, ${width} wide: the box keeps room to write`, text.wide >= 136 && found === width >= 360 && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), [text.wide, found]);
  }
});

// The letters that are in sight, by their own places: what CSS cuts off is still in the text.
const rowsSeen = (list) => list.evaluate((n) => [...n.children].map((row) => {
  const lines = [...row.querySelectorAll(".who > *")].map((part) => {
    const walk = document.createTreeWalker(part, NodeFilter.SHOW_TEXT); let text = "";
    for (let t; (t = walk.nextNode());) {
      const box = t.parentElement, edge = box.getBoundingClientRect(), cut = box.scrollWidth > box.clientWidth, end = Math.min(edge.right, row.querySelector(".who").getBoundingClientRect().right) - (cut ? parseFloat(getComputedStyle(box).fontSize) : 0);
      for (let i = 0; i < t.length; i++) { const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + 1); const at = r.getBoundingClientRect(); if (at.right <= end + 1) text += t.data[i]; }
      if (cut) text += "…";
    }
    return text;
  });
  const r = row.getBoundingClientRect(), inside = [...row.querySelectorAll("*")].every((x) => { const y = x.getBoundingClientRect(); return !y.height || x.closest(".face") || y.top >= r.top && y.bottom <= r.bottom && y.right <= r.right; });
  return { lines, high: r.height, inside };
}));
// Names that start alike, on the narrowest phone: what is in sight tells them apart, and each row is as high as ever.
await part("mentions, names alike", { ...PHONE, viewport: { width: 320, height: 568 } }, async (b) => {
  const { page, $, p } = b, list = $("#mention-list");
  const alike = [["claude-workstation-taipei-01", "Claude Workstation Taipei 01"], ["claude-workstation-taipei-02", "Claude Workstation Taipei 02"],
    ["claude-workstation-01-taipei-main-office", "Claude Workstation 01 Taipei Main Office"], ["claude-workstation-02-taipei-main-office", "Claude Workstation 02 Taipei Main Office"],
    ["studio-1", "台北辦公室的共用工作站第一號機"], ["studio-2", "台北辦公室的共用工作站第二號機"]];
  for (const [i, [handle, display_name]] of alike.entries()) {
    p.tables.agents.push({ ...p.tables.agents[1], id: `n${i}`, handle, display_name, human_only: i === 1 });
    p.tables.channel_members.push({ ...p.tables.channel_members[1], id: `g-n${i}`, agent_id: `n${i}` });
  }
  await onPhone(b);
  await $("#body").fill("@"); await list.waitFor();
  for (const [lang, name] of [["zh", "Chinese"], ["en", "English"]]) {
    if (lang === "en") { await page.evaluate(() => localStorage.setItem("botdle.lang", "en")); await page.reload(); await $("#channel-faces .face").first().waitFor(); await $("#body").fill("@"); await list.waitFor(); }
    const rows = await rowsSeen(list), of = (k) => rows.map((r) => r.lines[k]).filter(Boolean);
    check(`mentions, names alike, ${name}: no two bots have the same name in sight, nor the same handle`, rows.length === 11 && [0, 1].every((k) => new Set(of(k)).size === of(k).length), rows.map((r) => r.lines));
    check(`mentions, names alike, ${name}: every row is 44 high, with all of it inside`, rows.every((r) => Math.abs(r.high - 44) < .1 && r.inside), rows);
    await shot(b, `mentions-alike-${lang}`);
  }
});

// ---- people to mention, after the bots ----
// Two of the same name who came on different days, one with a long name, and 阿明 (busy), who is not in this channel. The hub
// answers with the places of the names, as in these messages.
const LONGEST = "Wilhelmina-Featherstonehaugh-Montgomery-of-the-Northern-Office";
function peopled(p) {
  const { workspace_members: people, channel_members: inside, messages } = p.tables;
  for (const [user_id, role, display_name, day] of [["p1", "member", "小美", "2026-03-04"], ["p2", "admin", "小美", "2026-07-19"], ["p3", "member", LONGEST, "2026-05-06"], ["p4", "member", "Ben", "2026-05-07"]]) {
    people.push({ user_id, workspace_id: WS, role, display_name, created_at: `${day}T04:00:00Z` });
    if (role === "member") inside.push({ id: `g-${user_id}`, kind: "human", user_id, agent_id: null, channel_id: CH, workspace_id: WS, permission: "post" });
  }
  const say = (id, ago, body, mentioned_people, more) => messages.push({ ...messages[0], id, body, mentioned_people, created_at: iso(ago), sender_kind: "human", sender_agent_id: null, sender_user_id: "p4", hop: 0, ...more });
  say("w1", 9, "👋 @小安 週六可以嗎？", [{ id: U, at: 2, len: 3 }]); // code points: the hand is one
  say("w2", 8, `@${LONGEST} 跟 @小美 一起去`, [{ id: "p3", at: 0, len: LONGEST.length + 1 }, { id: "p1", at: LONGEST.length + 4, len: 3 }]);
  say("w3", 7, "@Ben 收到", [{ id: "p4", at: 0, len: 4 }], { sender_user_id: U });
}
for (const [size, options] of [["wide", {}], ["phone", PHONE]]) await part(`mention people, ${size}`, options, async (b) => {
  const { page, $, p, call } = b, phone = size === "phone", what = `mention people, ${size}`, list = $("#mention-list"), press = (n) => phone ? n.tap() : n.click();
  peopled(p); await onPhone(b);
  // In the conversation.
  const drawnAt = await $("#messages").evaluate((box) => [...box.querySelectorAll(".at-person")].map((n) => {
    const s = getComputedStyle(n), text = n.closest(".text"), room = (text.closest(".bubble") ?? text).getBoundingClientRect();
    return { id: n.closest(".msg").dataset.id, says: n.textContent, me: n.classList.contains("at-me"), filled: s.backgroundColor !== "rgba(0, 0, 0, 0)" && s.backgroundColor !== getComputedStyle(text).backgroundColor, inside: [...n.getClientRects()].every((r) => r.left >= room.left - .5 && r.right <= room.right + .5), lines: n.getClientRects().length };
  }));
  check(`${what}: each name is marked where it stands, and only you are "@你", on a ground of its own`, drawnAt.map((x) => `${x.id} ${x.says} ${x.me} ${x.filled}`).join("|") === `w1 @你 true true|w2 @${LONGEST} false false|w2 @小美 false false|w3 @Ben false false`, drawnAt);
  check(`${what}: the words around a name stay`, await $('[data-id="w1"] .text').innerText() === "👋 @你 週六可以嗎？", await $('[data-id="w1"] .text').innerText());
  check(`${what}: a long name stays in its message${phone ? ", on more lines than one" : ""}, and the page is no wider`, drawnAt.every((x) => x.inside) && (!phone || drawnAt[1].lines > 1) && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector("#messages").scrollWidth <= document.querySelector("#messages").clientWidth), drawnAt);
  // The list.
  await press($("#body")); if (phone) await $("#at-btn").tap(); else await page.keyboard.type("@");
  await list.waitFor();
  const rows = await list.evaluate((n) => [...n.children].map((x) => ({ id: x.dataset.id, person: x.querySelector(".person")?.textContent ?? null, face: !!x.querySelector(".face"), how: x.querySelector(".how").textContent, says: x.innerText.replace(/\s+/g, " ") }))), seen = await rowsSeen(list);
  const at = rows.findIndex((r) => r.person !== null), people = rows.slice(at);
  check(`${what}: @all, the bots, then who can read this channel, without you`, rows[0].id === "all" && at === 5 && rows.slice(1, at).every((r) => r.face) && people.map((r) => r.id).sort().join() === "person:p1,person:p2,person:p3,person:p4", rows);
  check(`${what}: a person has a letter for a face, and a word says that it is a person`, people.every((r) => r.person.length === 1 && !r.face && /^人・(成員|管理員)$/.test(r.how)) && rows.slice(0, at).every((r) => !r.how.includes("人・")), rows);
  check(`${what}: every row is 44 high, with all of it inside`, seen.every((r) => Math.abs(r.high - 44) < .1 && r.inside), seen);
  const twins = seen.filter((_, i) => /person:p[12]/.test(rows[i].id)).map((r) => r.lines.join(" "));
  check(`${what}: two of the same name have different words in sight`, twins.length === 2 && twins[0] !== twins[1] && twins.every((x) => x.startsWith("小美") && !x.includes("…")), twins);
  await list.locator('[data-id="person:p1"]').scrollIntoViewIfNeeded(); await shot(b, `people-${size}`);
  // With a click or a finger, then with the keys.
  await press(list.locator('[data-id="person:p1"]'));
  const note = () => $("#all-note").innerText();
  check(`${what}: a pick puts the name in the box, which keeps the focus, and the note says who is told, and which of the two`, await $("#body").inputValue() === "@小美 " && await list.isHidden() && await page.evaluate(() => document.activeElement.id === "body") && /^會通知 小美（.*3月4日.*）。$/.test(await note()), [await $("#body").inputValue(), await note()]);
  await page.keyboard.type("@be"); await list.waitFor(); await page.keyboard.press("Enter");
  await page.keyboard.type("@"); await list.waitFor(); await page.keyboard.press("ArrowUp");
  const last = rows.at(-1).id.slice(7), name = last === "p3" ? LONGEST : "小美";
  await page.keyboard.press("Enter"); await page.keyboard.type("好嗎");
  check(`${what}: the keys pick too`, await $("#body").inputValue() === `@小美 @Ben @${name} 好嗎`, await $("#body").inputValue());
  const box = await $("#all-note").evaluate((n) => ({ over: n.scrollWidth > n.clientWidth, right: n.getBoundingClientRect().right, wide: innerWidth, page: document.documentElement.scrollWidth, says: n.innerText }));
  check(`${what}: the note names all three, inside the page`, ["小美", "Ben", name].every((x) => box.says.includes(x)) && !box.over && box.right <= box.wide && box.page <= box.wide, box);
  await shot(b, `people-${size}-note`);
  await press($("#send-btn"));
  const sent = () => call("POST", "/rest/v1/messages");
  await until(() => sent().length);
  check(`${what}: what is sent calls each by the id, once`, sent().length === 1 && sent()[0].postDataJSON().body === `<@p1> <@p4> <@${last}> 好嗎`, sent().map((r) => r.postDataJSON()));
  check(`${what}: then the box and the note are empty`, await $("#body").inputValue() === "" && await $("#all-note").isHidden());
});
// Picked with the caret inside a half-typed name, in the channel's box and in a thread's: nothing of the name is left behind.
for (const [size, options] of [["wide", {}], ["phone", PHONE]]) await part(`mention inside a name, ${size}`, options, async (b) => {
  const { page, $, p } = b, phone = size === "phone", root = p.tables.messages.find((m) => m.id === "m5");
  p.tables.messages.push({ ...root, id: "t1", thread_root_id: "m5", body: "答", created_at: iso(3) });
  p.rpc.channel_threads = ({ p_root_ids: ids }) => [200, ids.filter((x) => x === "m5").map((root_id) => ({ root_id, replies: 1, last_at: iso(3), people: [], seen_at: iso(1), unread: 0 }))];
  await onPhone(b);
  const { handle } = p.tables.agents[0], typed = `@${handle.slice(0, -1)}`;
  for (const [where, box, list] of [["channel", $("#body"), $("#mention-list")], ["thread", $("#thread textarea"), $("#thread [role=listbox]")]]) {
    if (where === "thread") { await $(".thread-row").first().click(); await box.waitFor(); }
    await box.focus(); await page.keyboard.type(typed);
    for (let i = typed.length; i > 2; i--) await page.keyboard.press("ArrowLeft");
    const row = list.locator(`[data-id="${handle}"]`); await row.waitFor();
    await (phone ? row.tap() : row.click());
    const got = await box.evaluate((x) => ({ text: x.value, at: x.selectionStart, focus: document.activeElement === x }));
    check(`mention inside a name, ${size}, ${where}: the whole name once, the caret behind it, the box keeps the focus`, got.text === `@${handle} ` && got.at === got.text.length && got.focus, got);
  }
});
// The narrowest phone, both languages: English has the longer words.
await part("mention people, 320 wide", { ...PHONE, viewport: { width: 320, height: 568 } }, async (b) => {
  const { page, $, p } = b, list = $("#mention-list");
  peopled(p); await onPhone(b);
  for (const [lang, name] of [["zh", "Chinese"], ["en", "English"]]) {
    if (lang === "en") { await page.evaluate(() => localStorage.setItem("botdle.lang", "en")); await page.reload(); await $("#channel-faces .face").first().waitFor(); }
    await $("#body").fill("@"); await list.waitFor();
    const seen = await rowsSeen(list), ids = await list.locator("[role=option]").evaluateAll((all) => all.map((n) => n.dataset.id)), of = (id) => seen[ids.indexOf(`person:${id}`)].lines.join(" ");
    const over = await page.evaluate(() => ["html", "#messages", "#mention-list", "#composer"].filter((s) => { const n = document.querySelector(s); return n.scrollWidth > n.clientWidth; }));
    check(`mention people, 320 wide, ${name}: nothing is wider than its place`, !over.length, over);
    check(`mention people, 320 wide, ${name}: every row is 44 high, with all of it inside`, seen.length === 9 && seen.every((r) => Math.abs(r.high - 44) < .1 && r.inside), seen);
    check(`mention people, 320 wide, ${name}: two of the same name have different words in sight`, of("p1") !== of("p2"), [of("p1"), of("p2")]);
    await list.locator('[data-id="person:p1"]').scrollIntoViewIfNeeded(); await shot(b, `people-320-${lang}`);
    const came = p.tables.workspace_members.filter((m) => ["p1", "p2"].includes(m.user_id)), was = came.map((m) => m.created_at);
    came.forEach((m, i) => { m.created_at = `2026-03-04T0${i + 1}:05:00+00:00`; });
    await page.reload(); await $("#channel-faces .face").first().waitFor(); await $("#body").fill("@"); await list.waitFor();
    const day = await rowsSeen(list), at = await list.locator("[role=option]").evaluateAll((all) => all.map((n) => n.dataset.id)), [one, two] = ["p1", "p2"].map((id) => day[at.indexOf(`person:${id}`)].lines.join(" "));
    check(`mention people, 320 wide, ${name}: also when both came on the same day`, one !== two, [one, two]);
    came.forEach((m, i) => { m.created_at = was[i]; });
    await page.reload(); await $("#channel-faces .face").first().waitFor(); await $("#body").fill("@"); await list.waitFor();
    await list.locator('[data-id="person:p3"]').tap();
    const note = await $("#all-note").evaluate((n) => ({ says: n.innerText, over: n.scrollWidth > n.clientWidth || document.documentElement.scrollWidth > innerWidth }));
    check(`mention people, 320 wide, ${name}: the note about a long name is no wider either`, note.says.includes(LONGEST) && !note.over, note);
  }
});

// In Safari the browser's own file button is as large as ever, whatever the size of the input: it lay over the buttons beside it.
await part("mentions, the buttons of a phone", PHONE, async (b) => {
  const { page, $ } = b, asked = [];
  await onPhone(b);
  page.on("filechooser", () => asked.push(at));
  await page.evaluate(() => { // pasting would ask the browser for what was copied: only where the tap lands counts here
    document.querySelector("#paste-btn").hidden = false;
    addEventListener("click", (e) => { if (e.target.closest("#paste-btn")) { e.stopPropagation(); e.preventDefault(); } }, true);
  });
  let at;
  for (const id of ["at-btn", "paste-btn"]) for (const [x, y] of [[0, 0], [-15, 0], [0, 15], [-15, 15]]) {
    at = `${id} ${x},${y}`;
    const r = await $(`#${id}`).boundingBox();
    await page.touchscreen.tap(r.x + r.width / 2 + x, r.y + r.height / 2 + y);
  }
  at = "attach-btn";
  const chosen = page.waitForEvent("filechooser"); await $("#attach-btn").tap(); await chosen; // the last one: any before it are here by now
  check("mentions, the buttons of a phone: only the paperclip asks for a file", asked.join() === "attach-btn", asked);
  check("mentions, the buttons of a phone: what is in the paperclip is cut to nothing", await $("#attach-input").evaluate((n) => getComputedStyle(n).clipPath) === "inset(50%)");
});

// ---- times, half an hour after midnight ----
// The same clock wherever a time is written: 00:28 where a day has 24 hours, 12:28 AM where it has two halves.
for (const [locale, clock, others] of [["zh-TW", /^00:28$/, /[上下]午|凌晨|中午|24:28|12:28/], ["en-GB", /^00:28$/, /\b[ap]m\b|24:28|12:28/i], ["en-US", /^12:28\sAM$/, /00:28|24:28/]]) await part(`times, ${locale}`, { locale, timezoneId: "Asia/Taipei" }, async (b) => {
  const { page, $, p } = b, at = "2026-01-05T00:28:09+08:00", says = clock.source.slice(1, -1), many = (n) => new RegExp(says, "g")[Symbol.match](n)?.length ?? 0;
  busy(p);
  const [first] = p.tables.messages;
  p.tables.messages = [{ ...first, id: "n1", body: "one" }, { ...first, id: "n2", body: "two", sender_agent_id: "a2" }, { ...first, id: "n3", body: "three", reply_to_id: "n1" }, { ...first, id: "n4", body: "four", type: "approval_request" }].map((m) => ({ ...m, created_at: at }));
  p.tables.message_reactions = [];
  Object.assign(p.tables.approvals[0], { request_message_id: "n4", expires_at: "2099-01-05T00:28:09+08:00" });
  p.tables.message_state_log = ["dispatched", "failed"].map((state, i) => ({ id: i + 1, message_id: "n1", channel_id: CH, connector_id: "k2", state, reason_code: null, detail: {}, at }));
  for (const e of p.tables.audit_log) e.at = at;
  p.rpc.search_messages = p.tables.messages.slice(0, 1);
  // All that is written in there, also what only shows with the mouse on it.
  const written = (within) => $(within).evaluate((n) => [n.textContent, ...[...n.querySelectorAll("[title]")].map((x) => x.title)].join("\n"));
  const right = async (what, within, least) => { const text = await written(within); check(`times, ${locale}: ${what}`, many(text) >= least && !others.test(text), text.slice(0, 1500)); };
  await enter(b);
  const whens = await $("#messages .msg-head .when").allTextContents();
  check(`times, ${locale}: beside each name`, whens.length === 4 && whens.every((x) => clock.test(x)), whens);
  await right("the quote, the time an approval ends and the steps of a bot too", "#messages", 7);
  await $("#search-open").click(); await $("#search-text").fill("one"); await $("#search-results .hit").first().waitFor();
  await right("a message that was looked for", "#search-results", 1);
  await page.keyboard.press("Escape"); await $("#search-sheet").waitFor({ state: "hidden" });
  await $("#set-open").click(); await $('#set-nav [data-set="audit"]').click(); await $("#audit-list li").first().waitFor();
  await right("the audit log", "#audit-list li:first-child time", 1);
});

// ---- the buttons under a message, and room for one more ----
// Nothing on the page may move when they come and go, not by a hair, and they lie on nothing. Also with a third button
// as large as the emoji one, put into the page here, and with more emoji than fit in a line.
async function crowded(b, third) {
  busy(b.p);
  for (const message_id of ["m9", "m13"]) for (const emoji of ["👌", "🎉", "👀", "👍", "😂"]) for (const agent_id of ["a1", "a2", "a4"]) b.p.tables.message_reactions.push({ message_id, channel_id: CH, emoji, agent_id, user_id: null, created_at: iso() });
  const was = site.change;
  if (third) site.change = (path, body) => !path.endsWith("app.js") ? body : `${String(body).replace(/replyButton\(m, pane\), reactButton\(m, pane\)|reactButton\(m, pane\), replyButton\(m, pane\)/g, "$&, thirdButton(m)")}
    function thirdButton(m) { const n = reactButton(m); if (n) n.className += " third"; return n; }`;
  try { await enter(b); } finally { site.change = was; }
  await settled(b.$);
}
// What is wrong with where the buttons are: off the screen, on each other, or on what is said.
const misplaced = ($) => $("#messages").evaluate((box) => {
  const all = [...box.querySelectorAll(".msg")].filter((li) => li.querySelector(".reply-btn")), at = (n) => n.getBoundingClientRect(), room = at(box);
  const on = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5;
  return [...(box.scrollWidth > box.clientWidth ? ["the list is wider than its box"] : []), ...all.flatMap((li) => {
    const buttons = [...li.querySelectorAll(".reply-btn, .react-btn")].map(at), rest = [...li.querySelectorAll(".text, .quote, .reaction, .attachments > *, .card, .point, .chain, .eyes-all, .when, .who")].filter((n) => n.checkVisibility()).map(at);
    return [buttons.some((r) => r.left < room.left || r.right > room.right || r.width < 30 || r.height < 30) && "off the screen, or squeezed", buttons.some((r, i) => buttons.some((o, j) => j > i && on(r, o))) && "on each other", buttons.some((r) => rest.some((o) => on(r, o))) && "on something else"].filter(Boolean).map((x) => `${li.dataset.id}: ${x}`);
  })];
});
// ---- 👀: one for the bot that has a message and the people who pressed it ----
for (const [size, options] of [["wide", {}], ["phone", PHONE]]) for (const locale of ["zh-TW", "en-US"]) await part(`👀, ${size}, ${locale}`, { ...options, locale, reducedMotion: "no-preference" }, async (b) => {
  const { page, $, p } = b, say = (what, ...rest) => check(`👀, ${size}, ${locale}: ${what}`, ...rest), zh = locale === "zh-TW", T = p.tables;
  const base = { ...T.messages[0], attachments: [], sender_kind: "human", sender_agent_id: null, sender_user_id: U, hop: 0 }, more = (id, ago, x) => T.messages.push({ ...base, id, body: "@scout 看一下", created_at: iso(ago), ...x });
  T.messages = T.messages.filter((m) => m.id === "m1");
  more("mine", 60); more("theirs", 50, { sender_user_id: "u2" }); more("still", 40);
  T.message_state_log = [];
  const step = (message_id, connector_id, state, x) => T.message_state_log.push({ id: T.message_state_log.length + 1, message_id, channel_id: CH, connector_id, state, reason_code: null, detail: {}, at: iso(30), ...x });
  for (const id of ["mine", "theirs"]) {
    step(id, "k1", "dispatched"); step(id, "k1", "processing");
    for (const [emoji, agent_id] of [["🎉", "a1"], ["👌", "a2"], ["👍", "a1"], ["👍", "a2"]]) T.message_reactions.push({ message_id: id, channel_id: CH, emoji, agent_id, user_id: null, created_at: iso() });
  }
  step("still", "k1", "dispatched");
  await enter(b); await settled($);
  const row = (id) => $(`#messages [data-id="${id}"]`), eyes = (id) => row(id).locator(".acts > .eyes"), names = (id) => row(id).locator(".acts [data-emoji=👀]"), arrow = (id) => row(id).locator(".eyes-open"), about = (id) => row(id).locator(".eyes-all");
  const looks = (id) => row(id).locator(":scope > .acts").evaluate((n) => [...n.querySelectorAll(".reaction")].map((x) => { const r = x.getBoundingClientRect(), c = getComputedStyle(x); return { eyes: x.matches(".eyes"), top: r.top, high: r.height, same: [c.fontSize, c.fontWeight, c.color, c.backgroundColor, c.border, c.borderRadius].join(), name: (x.querySelector("[data-emoji]") ?? x).lastElementChild.getBoundingClientRect().left - r.left }; }));
  for (const id of ["mine", "theirs"]) {
    const [first, second, ...others] = await looks(id);
    say(`${id}: it is the first of the emoji and wraps with them, as high as the others and like them`, first.eyes && !second.eyes && others.length === 2 && [0, ...size === "wide" ? [] : [first.high + 10]].some((x) => Math.abs(second.top - first.top - x) < .1) && Math.abs(first.high - second.high) < .1 && first.same === second.same && Math.abs(first.name - second.name) < .1, [first, second]);
  }
  say("nothing is off the screen or lies on something", !(await misplaced($)).length, await misplaced($));
  const [hears, does] = zh ? ["👀：@scout", "看細節：@scout 處理中"] : ["👀: @scout", "Show details: @scout working on it"];
  say("two buttons, and a screen reader hears which is which: who is in it, and how it is doing", await row("mine").getByRole("button", { name: hears, exact: true, pressed: false }).count() === 1 && await row("mine").getByRole("button", { name: does, exact: true, expanded: false }).count() === 1, await eyes("mine").innerHTML());
  // Side by side in one frame: neither takes a press that is meant for the other, and the ring of each is all in sight.
  const parts = () => eyes("mine").evaluate((n) => {
    n.scrollIntoView({ block: "center" });
    const frame = n.getBoundingClientRect(), [a, z] = [...n.children].map((x) => x.getBoundingClientRect()), y = (z.top + z.bottom) / 2, on = (x, y) => document.elementFromPoint(x, y)?.closest("button");
    return { apart: z.left - a.right, inside: a.left >= frame.left && z.right <= frame.right, at: [z.left - 1, z.left + 1].map((x) => [y - 17, y, y + 17].map((y) => on(x, y) === n.children[0] ? "names" : on(x, y) === n.children[1] ? "arrow" : "-").join()), wide: z.width, line: getComputedStyle(n.children[1]).borderLeftWidth };
  });
  const lie = await parts(), all = (s) => s.split(",").every((x) => x === (lie.at[0] === s ? "names" : "arrow"));
  say("the arrow is beside the names, with a line between, and neither lies on the other", Math.abs(lie.apart) < .1 && lie.inside && lie.line === "1px" && (size === "wide" ? lie.at.map((x) => x.split(",")[1]).join() === "names,arrow" && lie.wide >= 24 : all(lie.at[0]) && all(lie.at[1]) && lie.wide >= 44), lie);

  // At work: a badge with three dots that move, unless someone wants no motion. The shape stays, also in forced colours.
  const badge = () => eyes("mine").locator(".badge.busy").evaluate((n) => { const r = n.getBoundingClientRect(), c = getComputedStyle(n), dots = [...n.children].map((x) => getComputedStyle(x)); return { wide: r.width, high: r.height, dots: dots.map((d) => d.width).join(), moves: dots.map((d) => d.animationName).join(), apart: new Set([c.backgroundColor, dots[0].backgroundColor, ...[n.closest(".eyes"), n.closest("button")].map((x) => getComputedStyle(x).backgroundColor).filter((x) => x !== "rgba(0, 0, 0, 0)")]).size }; });
  const moving = await badge(); await page.emulateMedia({ reducedMotion: "reduce" }); const calm = await badge();
  say("at work it has a badge with three dots that move", moving.wide > moving.high && moving.high > 8 && moving.dots.split(",").length === 3 && moving.moves === "hopdot,hopdot,hopdot" && moving.apart >= 2, moving);
  say("with less motion they stand still, and the badge stays", calm.moves === "none,none,none" && calm.wide === moving.wide && calm.high === moving.high && calm.dots === moving.dots, calm);
  if (engine !== "webkit") { await page.emulateMedia({ forcedColors: "active" }); const forced = await badge(); await page.emulateMedia({ forcedColors: "none" }); say("in forced colours the badge and its dots can be told from the button", forced.apart === 2, forced); }
  await shot(b, `eyes-${size}-${locale}`);

  // The arrow opens, and never adds or takes back an emoji.
  const sent = () => p.calls.filter((r) => r.method() !== "GET" && r.url().includes("/rest/v1/message_reactions"));
  await arrow("mine").click();
  const says = (await about("mine").innerText()).replace(/\s+/g, " ");
  say("the arrow shows the bot, its state and its steps, under the row", (zh ? /^@scout 處理中 已送出 [\d:]+ 處理中 [\d:]+$/ : /^@scout working on it Sent [\d:]+.* Working [\d:]+.*$/).test(says)
    && await row("mine").evaluate((n) => { const [acts, all] = [":scope > .acts", ".eyes-all"].map((s) => n.querySelector(s).getBoundingClientRect()); return acts.bottom <= all.top && all.left >= 0 && all.right <= innerWidth; }), says);
  await shot(b, `eyes-${size}-${locale}-open`);
  await page.waitForTimeout(500);
  say("and sends nothing", !sent().length, sent().map((r) => r.method()));
  // The names add one's own to the same 👀, as in any other emoji, and nobody else's is touched.
  const us = (id) => names(id).locator("> :last-child").innerText(), ones = async (id) => (await row(id).locator(".acts .emoji").allInnerTexts()).filter((x) => x.startsWith("👀")).length, you = zh ? "你、" : "You, ", others = () => T.message_reactions.filter((r) => r.user_id !== U).length, had = others();
  const pressed = async (id) => [await us(id), await names(id).getAttribute("aria-pressed"), await ones(id)].join("|"), pair = "@scout", on = `${you}${pair}|true|1`, off = `${pair}|false|1`;
  await names("mine").click();
  say("the names add one's own to it", await until(async () => await pressed("mine") === on) && await until(() => sent().length === 1) && sent()[0].method() === "POST" && await about("mine").isVisible(), [await pressed("mine"), sent().length]);
  const blue = (id) => row(id).locator(":scope > .acts").evaluate((n, id) => { const like = n.appendChild(document.createElement("button")); like.className = "reaction"; like.ariaPressed = "true"; const [a, b] = [like, n.querySelector(".eyes")].map((x) => { const c = getComputedStyle(x); return [c.borderColor, c.backgroundColor, c.color].join(); }); like.remove(); return [a, b]; });
  const [like, frame] = await blue("mine"); say("the whole frame is blue then, as with any other emoji", like === frame, [like, frame]);
  await shot(b, `eyes-${size}-${locale}-mine`);
  await names("mine").click();
  say("and take it back, and only that", await until(async () => await pressed("mine") === off) && await until(() => sent().length === 2) && sent()[1].method() === "DELETE" && others() === had, [await pressed("mine"), sent().map((r) => r.method())]);
  await row("mine").hover(); await row("mine").locator(".react-btn").click(); await $("#emoji-pick button", { hasText: "👀" }).click();
  say("picked from the list, it is in the same one", await until(async () => await pressed("mine") === on) && await until(() => sent().length === 3) && !(await misplaced($)).length, [await pressed("mine"), await misplaced($)]);
  // The same with the keyboard, which stays where it is.
  const at = (n) => n.evaluate((x) => x === document.activeElement);
  await names("mine").focus(); await page.keyboard.press("Enter");
  say("the keyboard takes it back at the names, and stays there", await until(async () => await pressed("mine") === off) && await until(() => sent().length === 4) && await at(names("mine")), await pressed("mine"));
  await page.keyboard.press("Tab"); const next = await at(arrow("mine")), ring = await arrow("mine").evaluate((n) => { const c = getComputedStyle(n); return n.matches(":focus-visible") && c.outlineStyle !== "none" && parseFloat(c.outlineWidth) >= 2; });
  await page.keyboard.press("Space"); const shut = await about("mine").isHidden(); await page.keyboard.press("Enter"); await page.waitForTimeout(300);
  say("Tab leads on to the arrow, which has a ring and closes and opens with the keyboard, and sends nothing", next && ring && shut && await about("mine").isVisible() && sent().length === 4, [next, ring, shut, sent().length]);

  // Drawn anew: it stays open, and the keyboard stays on it. It has only seen it: no badge, and nothing in it moves.
  await arrow("mine").focus(); const [was] = await looks("mine");
  step("mine", "k1", "replied", { detail: { no_reply: true } }); tell(p, "UPDATE", "mine");
  const calmed = await until(async () => !await eyes("mine").locator(".badge").count()), [now] = await looks("mine");
  say("only seen: the badge is gone, and the names and the height stay", calmed && now.high === was.high && now.name === was.name, [was, now]);
  say("drawn anew, it is still open, with the keyboard on it", await about("mine").isVisible() && await arrow("mine").evaluate((n) => n === document.activeElement && n.getAttribute("aria-expanded") === "true"));
  await page.keyboard.press("Enter"); say("the keyboard closes it", await about("mine").isHidden());
  // A line gives way to it, and it gives way to a line.
  const high = () => row("still").evaluate((n) => n.getBoundingClientRect().height), line = await high();
  step("still", "k1", "processing"); tell(p, "UPDATE", "still"); await eyes("still").waitFor(); const chip = await high();
  await arrow("still").focus(); step("still", "k1", "replied"); tell(p, "UPDATE", "still"); await row("still").locator(".chain .ok").waitFor();
  say("when it comes and goes, the message grows by a few pixels at most", chip - line <= 8 && !await eyes("still").count(), [line, chip, await high()]);
  say("once it is gone, the keyboard is at what came in its place", await row("still").locator(".chain summary").evaluate((n) => n === document.activeElement));
  // The bot answers: its name goes, and one's own stays, a 👀 like any other emoji, in its place.
  await names("mine").click(); await until(async () => await pressed("mine") === on); await arrow("mine").focus();
  const left = async () => (await looks("mine"))[0], placed = await left();
  step("mine", "k1", "replied", { detail: {}, at: iso(-5) }); T.message_state_log = T.message_state_log.filter((l) => l.message_id !== "mine" || !l.detail.no_reply); tell(p, "UPDATE", "mine");
  const alone = await until(async () => !await arrow("mine").count()), plain = await left();
  say("the bot has answered: one's own 👀 stays, without an arrow, a badge or anything open", alone && await pressed("mine") === `${zh ? "你" : "You"}|true|1` && !await row("mine").locator(".badge, .eyes-all").count() && await names("mine").evaluate((n) => n.matches(".reaction")), await row("mine").innerText());
  say("it looks as before and did not move up or down, and the keyboard is on it", plain.same === placed.same && Math.abs(plain.high - placed.high) < .1 && Math.abs(plain.name - placed.name) < .1 && await at(names("mine")), [placed, plain]);
  await names("mine").click(); say("taken back, it is gone", await until(async () => !await ones("mine")), await row("mine").innerText());
});

// ---- several bots: one line under the message, which opens a group for each way they are doing ----
for (const [size, options] of [["wide", {}], ["phone", PHONE]]) for (const locale of ["zh-TW", "en-US"]) await part(`several bots, ${size}, ${locale}`, { ...options, locale, reducedMotion: "reduce" }, async (b) => {
  const { page, $, p } = b, say = (what, ...rest) => check(`several bots, ${size}, ${locale}: ${what}`, ...rest), zh = locale === "zh-TW", phone = size === "phone", T = p.tables;
  const [agent, conn, member] = [T.agents[1], T.connectors[1], T.channel_members[1]], base = { ...T.messages[0], attachments: [], sender_kind: "human", sender_agent_id: null, sender_user_id: U, hop: 0 };
  for (const x of ["agents", "connectors", "channel_members", "message_reactions", "approvals", "message_state_log"]) T[x] = [];
  const step = (message_id, n, state, x) => T.message_state_log.push({ id: T.message_state_log.length + 1, message_id, channel_id: CH, connector_id: `k${n}`, state, reason_code: null, detail: {}, at: iso(30), ...x });
  // 24 bots, some of each kind: 12 for its approval, 1 and 2 stuck, 3 failed, 4 to 6 at work, 7 to 17 waiting, the rest done.
  const handle = (n) => n === 9 ? "a-bot-with-quite-a-long-name-32ch" : `helper-${n}`, away = { last_heartbeat_at: iso(9000), last_poll_at: iso(9000) };
  for (let n = 0; n < 24; n++) {
    T.agents.push({ ...agent, id: `b${n}`, handle: handle(n), display_name: handle(n) }); T.connectors.push({ ...conn, id: `k${n}`, agent_id: `b${n}`, last_heartbeat_at: iso(3), last_poll_at: iso(3), ...n === 1 && away });
    if (n !== 2) T.channel_members.push({ ...member, id: `g${n}`, agent_id: `b${n}` });
    step("all", n, "dispatched");
  }
  step("all", 0, "replied", { detail: { no_reply: true } }); step("all", 2, "accepted"); step("all", 3, "failed", { reason_code: "hop_limit" });
  for (const n of [4, 5, 6]) step("all", n, "processing");
  for (let n = 18; n < 24; n++) step("all", n, "replied", { at: iso(20) });
  for (const n of [4, 5]) step("two", n, "dispatched");
  // One of every kind that needs someone, with one whose assistant is used in another workspace now.
  T.agents.push({ ...agent, id: "b24", handle: "moved", display_name: "moved" }); T.channel_members.push({ ...member, id: "g24", agent_id: "b24" });
  T.connectors.push({ ...conn, id: "k24", agent_id: "b24", capabilities: ["mcp"], version: null, status: "offline", last_heartbeat_at: iso(900), last_poll_at: iso(900), away_since: iso(600) });
  step("moved", 0, "replied", { detail: { no_reply: true } }); step("moved", 3, "failed", { reason_code: "hop_limit" }); step("moved", 4, "processing"); for (const n of [1, 5, 24]) step("moved", n, "dispatched");
  T.messages = [{ ...base, id: "all", body: "@all 大家好", created_at: iso(60) }, { ...base, id: "ask", type: "approval_request", sender_kind: "agent", sender_agent_id: "b0", sender_user_id: null, body: "買雲端空間", reply_to_id: "all", created_at: iso(25) }, { ...base, id: "two", body: "@helper-4 @helper-5", created_at: iso(10) }];
  T.messages.push({ ...base, id: "moved", body: "@all 還有誰在", created_at: iso(9) }, { ...T.messages[1], id: "ask2", reply_to_id: "moved", created_at: iso(8) });
  T.approvals = ["ask", "ask2"].map((id) => ({ id: `ap-${id}`, request_message_id: id, action_summary: "買雲端空間", payload: {}, status: "pending", decided_by: null, decided_at: null, note: null, expires_at: iso(-3600), approver_ids: [] }));
  T.message_reactions = [{ message_id: "all", channel_id: CH, emoji: "👀", agent_id: "b4", user_id: null, created_at: iso(20) }, { message_id: "all", channel_id: CH, emoji: "👀", agent_id: null, user_id: "u2", created_at: iso(20) }];
  await enter(b); await settled($);
  const row = $('[data-id="all"]'), box = row.locator(":scope > .chain > details.box"), line = box.locator(":scope > summary"), rows = box.locator(".target"), add = row.locator(".adds button");
  const flat = async (n) => (await n.innerText()).replace(/\s+/g, " ").trim(), says = zh ? "24 個 bot：1 個等你核准 · 2 個卡住 · 1 個失敗 · 20 個不用處理" : "24 bots: 1 to approve · 2 stuck · 1 failed · 20 fine";
  say("one line says how many there are, and how many of them need someone", await flat(line) === says, await flat(line));
  const lines = () => line.evaluate((n) => { const text = n.querySelector("span:not(.icon)"), c = getComputedStyle(text); return Math.round(text.getBoundingClientRect().height / parseFloat(c.lineHeight)); });
  say("... two lines of it at most, though there are 24", await lines() <= (phone ? 2 : 1), await lines());
  say("closed, it is as wide as what it says, and nothing of it is off the screen", !await rows.filter({ visible: true }).count() && !(await misplaced($)).length && await box.evaluate((n) => { const a = n.getBoundingClientRect(), m = n.closest(".msg").getBoundingClientRect(); return a.left >= m.left - .5 && a.right <= m.right + .5; }), await misplaced($));
  say("a person's 👀 stays an emoji like any other, without the bots and without an arrow", (await row.locator(":scope > .acts [data-emoji]").allInnerTexts()).length === 1 && !(await flat(row.locator(":scope > .acts"))).includes("@") && !await row.locator(".eyes, .badge").count(), await flat(row.locator(":scope > .acts")));
  say("what one press solves is in sight", await add.isVisible() && await flat(add) === (zh ? "把 @helper-2 加入 #general" : "Add @helper-2 to #general"), await add.allInnerTexts());
  await shot(b, `several-${size}-${locale}`);
  const told = async () => { const { nodes } = await (await page.context().newCDPSession(page)).send("Accessibility.getFullAXTree"); return nodes.filter((n) => n.properties?.some((x) => x.name === "expanded")).map((n) => [n.name?.value.replace(/\s+/g, " ").trim(), n.properties.find((x) => x.name === "expanded").value.value]).find(([name]) => name?.startsWith("24 "))?.join("|"); };
  if (engine === "chromium") say("a screen reader hears the same numbers, and that it is closed", await told() === `${says}|false`, await told());

  await line.focus(); await page.keyboard.press("Enter"); await rows.first().waitFor();
  if (engine === "chromium") say("opened with the keyboard: a screen reader hears that, and the same numbers", await told() === `${says}|true`, await told());
  const heads = async () => (await box.locator(".group-head").allInnerTexts()).join(" | "), wanted = zh ? "等你核准（1） | 卡住（2） | 失敗（1） | 處理中（3） | 正常等待，不用處理（11） | 看過或結束（6）" : "To approve (1) | Stuck (2) | Failed (1) | Working on it (3) | Waiting as usual, nothing to do (11) | Read or done (6)";
  say("the groups come in order with their numbers, and every bot is in one of them", await heads() === wanted && await rows.count() === 24, await heads());
  say("the button is in the bot's row now, once", await add.isHidden() && await box.locator(".add-it button").filter({ visible: true }).count() === 1);
  const tints = await box.locator(".group").evaluateAll((all) => all.map((n) => [n.className.match(/asks|stuck|fail|work|wait|done/)[0], getComputedStyle(n).backgroundColor])), plain = tints.at(-1)[1];
  say("those that need someone stand on a tint, the others don't", tints.every(([g, c]) => ["asks", "stuck", "fail"].includes(g) === (c !== plain)), tints);
  const waiting = box.locator(".group.wait"), names = waiting.locator(".names");
  if (phone) {
    say("on a phone those that wait are only names, until they are opened", await names.isVisible() && !await waiting.locator(".target").filter({ visible: true }).count() && (await flat(names)).includes(`@${handle(9)}`), await flat(waiting));
    await waiting.locator(":scope > summary").tap(); await waiting.locator(".target").first().waitFor();
  }
  if (phone) { const low = await box.locator("summary").filter({ visible: true }).evaluateAll((all) => all.map((n) => n.getBoundingClientRect().height).filter((h) => h < 44)); say("every line can be pressed with a finger", !low.length, low); }
  say("each that waits has a row, which says what it waits for", await waiting.locator(".target").filter({ visible: true }).count() === 11 && await names.filter({ visible: true }).count() === 0, await flat(waiting));
  const target = rows.filter({ hasText: /@helper-1(?!\d)/ }), body = target.locator(".body");
  await target.locator("summary").first()[phone ? "tap" : "click"]();
  say("a row opens the reason, the command and the steps", await body.isVisible() && (await body.innerText()).includes("sh ~/.botdle/run-helper-1.sh") && await body.locator(".step").first().isVisible(), await body.innerText());
  const over = await box.evaluate((n) => [n, ...n.querySelectorAll("*")].filter((x) => x.checkVisibility() && !x.closest("code, pre") && (x.getBoundingClientRect().right > n.getBoundingClientRect().right + .5 || x.getBoundingClientRect().left < n.getBoundingClientRect().left - .5)).map((x) => `${x.localName}.${x.className}`));
  say("open, all of it is inside its frame, and that inside the message", !over.length && !(await misplaced($)).length && await box.evaluate((n) => n.getBoundingClientRect().width <= 560.5), [over, await misplaced($)]);
  await shot(b, `several-${size}-${locale}-open`);

  // Drawn anew: what is open stays open, and so does the keyboard, also when a bot goes to another group.
  const now = target.locator("summary").first(); await now.focus();
  step("all", 1, "replied", { at: iso(5) }); step("all", 4, "replied", { at: iso(5) }); tell(p, "UPDATE", "all");
  const moved = await until(async () => /(處理中（2）|Working on it \(2\))/.test(await heads()) && /(卡住（1）|Stuck \(1\))/.test(await heads()) && /(看過或結束（8）|Read or done \(8\))/.test(await heads()));
  say("one that was stuck has answered: the numbers follow, its row is still open, and the keyboard is on it", moved && await rows.count() === 24 && await body.isVisible() && await now.evaluate((n) => n === document.activeElement), await heads());
  await line.click(); say("closed again, the button is back under it", !await rows.filter({ visible: true }).count() && await add.isVisible());
  await add.focus(); await page.keyboard.press("Enter");
  say("the button adds the bot", await until(() => p.calls.some((r) => r.method() === "POST" && r.url().includes("/rest/v1/channel_members") && r.postData().includes('"b2"'))), p.calls.map((r) => r.method()).join());
  say("two that wait: one sentence, and no heading says it again", await flat($('[data-id="two"] .box > summary')) === (zh ? "2 個 bot 正常等待" : "2 bots waiting as usual") && !await $('[data-id="two"] .group-head').count(), await flat($('[data-id="two"] .chain')));

  const other = $('[data-id="moved"] .box'), sum = other.locator(":scope > summary"), gone = other.locator(".group.away"), all = zh ? "6 個 bot：1 個等你核准 · 1 個卡住 · 1 個失敗 · 1 個在別處 · 2 個不用處理" : "6 bots: 1 to approve · 1 stuck · 1 failed · 1 elsewhere · 2 fine";
  await sum.scrollIntoViewIfNeeded();
  const high = await sum.locator("span:not(.icon)").evaluate((n) => Math.round(n.getBoundingClientRect().height / parseFloat(getComputedStyle(n).lineHeight)));
  say("one that is used in another workspace is counted by itself, with those that need someone, and the line is no higher for it", await flat(sum) === all && high <= (phone ? 2 : 1), [await flat(sum), high]);
  await shot(b, `several-${size}-${locale}-away`);
  await sum[phone ? "tap" : "click"](); await gone.waitFor();
  say("open, it is after the ones that failed, on their kind of tint, and says why", (await other.locator(".group").evaluateAll((l) => l.map((n) => n.classList[1]).join())) === "asks,stuck,fail,away,work,wait"
    && await gone.evaluate((n) => getComputedStyle(n).backgroundColor === getComputedStyle(n.parentNode.querySelector(".group.stuck")).backgroundColor) && (await flat(gone)).endsWith(zh ? "在別處使用（1） @moved 已改到別的工作區使用，換回來才會收到" : "Used elsewhere (1) @moved now used in another workspace, gets this once switched back"), await flat(gone));
  await shot(b, `several-${size}-${locale}-away-open`);
});

// The longest a closed one gets on a phone: every three ways of doing, which are all named, and all seven. Any other mix says less.
for (const width of [320, 390]) for (const locale of ["zh-TW", "en-US"]) await part(`several bots, ${width} wide, ${locale}`, { ...PHONE, viewport: { width, height: 740 }, locale }, async (b) => {
  const { $, p } = b, T = p.tables, zh = locale === "zh-TW", say = (what, ...rest) => check(`several bots, ${width} wide, ${locale}: ${what}`, ...rest), KINDS = ["asks", "stuck", "fail", "away", "work", "wait", "done"];
  const [agent, conn, member] = [T.agents[1], T.connectors[1], T.channel_members[1]], base = { ...T.messages[0], attachments: [], sender_kind: "human", sender_agent_id: null, sender_user_id: U, hop: 0 };
  for (const x of ["agents", "connectors", "channel_members", "message_reactions", "approvals", "message_state_log", "messages"]) T[x] = [];
  T.workspace_members[0].role = "member"; p.hub = { "/owner/bootstrap": () => ({ workspace: { id: WS, name: "我的工作區", owner_id: "u2" } }) }; // an owner decides on every request
  const many = (kind) => ["work", "wait", "done"].includes(kind) ? 10 : 1, old = { capabilities: ["mcp"], version: null, status: "offline", last_heartbeat_at: iso(900), last_poll_at: iso(900), away_since: iso(600) };
  const step = (message_id, id, state, x) => T.message_state_log.push({ id: T.message_state_log.length + 1, message_id, channel_id: CH, connector_id: `k-${id}`, state, reason_code: null, detail: {}, at: iso(30), ...x });
  for (const kind of KINDS) for (let n = 0; n < many(kind); n++) {
    const id = `${kind}${n}`, at = iso(kind === "stuck" ? 9000 : 3);
    T.agents.push({ ...agent, id, handle: id, display_name: id }); T.channel_members.push({ ...member, id: `g-${id}`, agent_id: id });
    T.connectors.push({ ...conn, id: `k-${id}`, agent_id: id, last_heartbeat_at: at, last_poll_at: at, ...kind === "away" && old });
  }
  const threes = KINDS.flatMap((x, i) => KINDS.slice(i + 1).flatMap((y, j) => KINDS.slice(i + j + 2).map((z) => [x, y, z])));
  const mixes = [...threes, KINDS].flatMap((kinds) => kinds.includes("asks") ? [[kinds, U], [kinds, "u2"]] : [[kinds]]);
  for (const [i, [kinds, who]] of mixes.entries()) {
    const m = `mix${i}`;
    T.messages.push({ ...base, id: m, body: "@all", created_at: iso(900 - i) });
    for (const kind of kinds) for (let n = 0; n < many(kind); n++) {
      const id = `${kind}${n}`; step(m, id, "dispatched");
      if (kind === "fail") step(m, id, "failed", { reason_code: "hop_limit" });
      if (kind === "work") step(m, id, "processing");
      if (kind === "done") step(m, id, "replied");
      if (kind === "asks") step(m, id, "replied", { detail: { no_reply: true } });
    }
    if (!who) continue;
    T.messages.push({ ...base, id: `ask${i}`, type: "approval_request", sender_kind: "agent", sender_agent_id: "asks0", sender_user_id: null, body: "?", reply_to_id: m, created_at: iso(300 - i) });
    T.approvals.push({ id: `ap${i}`, request_message_id: `ask${i}`, action_summary: "?", payload: {}, status: "pending", decided_by: null, decided_at: null, note: null, expires_at: iso(-3600), approver_ids: [who] });
  }
  await enter(b); await settled($);
  const seen = await $("#messages").evaluate((box) => [...box.querySelectorAll("details.box > summary > span:not(.icon)")].map((n) => ({ says: n.textContent, lines: Math.round(n.getBoundingClientRect().height / parseFloat(getComputedStyle(n).lineHeight)) })));
  const longest = zh ? ["34 個 bot：1 個等你核准 · 1 個卡住 · 1 個失敗 · 1 個在別處 · 30 個不用處理", "34 個 bot：1 個等核准 · 1 個卡住 · 1 個失敗 · 1 個在別處 · 30 個不用處理"]
    : ["34 bots: 1 to approve · 1 stuck · 1 failed · 1 elsewhere · 30 fine", "34 bots: 1 for approval · 1 stuck · 1 failed · 1 elsewhere · 30 fine"];
  say("all seven ways at once: each that needs someone is named", seen.slice(-2).map((x) => x.says).join("|") === longest.join("|"), seen.slice(-2));
  say("whatever they are doing, two lines at most", seen.length === mixes.length && seen.every((x) => x.lines <= 2), [seen.length, mixes.length, seen.filter((x) => x.lines > 2)]);
  const last = $(`[data-id="mix${mixes.length - 2}"]`); await last.evaluate((n) => n.scrollIntoView({ block: "center" }));
  say("nothing sticks out", !(await misplaced($)).length, await misplaced($));
  await shot(b, `several-${width}-${locale}-longest`);
});

// Two that one press adds: once the first is in, the button of the second stands where its own was.
for (const [size, options] of [["wide", {}], ["phone", PHONE]]) await part(`several bots, two to add, ${size}`, { ...options, fine: /status of 503|^error: no words for this error: +down$/ }, async (b) => {
  const { page, $, p } = b, T = p.tables, say = (what, ...rest) => check(`several bots, two to add, ${size}: ${what}`, ...rest), ids = T.channel_members.filter((m) => m.agent_id).map((m) => m.agent_id).slice(0, 2);
  T.messages = [{ ...T.messages[0], id: "two", attachments: [], sender_kind: "human", sender_agent_id: null, sender_user_id: "u2", hop: 0, body: "@all", created_at: iso(5) }];
  T.message_state_log = ids.map((agent_id, i) => ({ id: i + 1, message_id: "two", channel_id: CH, connector_id: null, state: "failed", reason_code: "not_in_channel", detail: { agent_id }, at: iso(4) }));
  const gone = T.channel_members.filter((m) => ids.includes(m.agent_id)); T.channel_members = T.channel_members.filter((m) => !gone.includes(m));
  await enter(b); await settled($);
  const adds = $('[data-id="two"] .adds button'), sent = () => p.calls.filter((r) => r.method() === "POST" && r.url().includes("/rest/v1/channel_members")).map((r) => r.postDataJSON().agent_id).join(), at = (n) => n.evaluate((x) => { const r = x.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  const [x, y] = await at(adds.first()), press = () => size === "phone" ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
  await page.clock.setFixedTime(Date.now()); // the second press comes right after, however slow this computer is
  // On its way none can be pressed, which a screen reader hears; the keyboard stays where it is.
  let answer, tries = 0; const held = new Promise((r) => { answer = r; });
  await page.route(/rest\/v1\/channel_members/, async (route) => { if (route.request().method() !== "POST") return route.fallback(); tries++; await held; await route.fulfill({ status: 503, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: '{"message":"down"}' }); });
  const off = () => adds.evaluateAll((all) => all.map((n) => n.getAttribute("aria-disabled")).join());
  await adds.first().focus(); await page.keyboard.press("Enter");
  say("while the first is on its way, both are off, and the keyboard is still on it", await until(() => tries === 1) && await off() === "true,true" && await adds.first().evaluate((n) => n === document.activeElement), await off());
  await page.keyboard.press("Enter"); await adds.nth(1).click({ force: true }); await page.waitForTimeout(200);
  say("and pressing them sends nothing", tries === 1, tries);
  answer(); await until(async () => await off() === "false,false"); await page.unroute(/rest\/v1\/channel_members/);
  await press();
  say("refused: it can be pressed again at once", await until(() => sent() === ids[0]), sent());
  T.channel_members.push(gone.find((m) => m.agent_id === ids[0])); tell(p, "UPDATE", "two");
  await until(async () => await adds.count() === 1);
  const under = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest(".adds button")?.dataset.key, [x, y]);
  say("then the button of the other stands there", under?.includes(ids[1]), under);
  await press(); await page.waitForTimeout(300);
  say("a second press right away adds no other", sent() === ids[0], sent());
  await adds.first().focus(); await page.keyboard.press("Enter");
  say("the keyboard does, as it stands on that one", await until(() => sent() === ids.join()), sent());
});

for (const [size, third, options] of [["wide", false, {}], ["wide", true, {}], ["a narrow window, English", true, { viewport: { width: 390, height: 800 }, locale: "en-US" }]]) await part(`message buttons stay put, ${size}${third ? ", a third one" : ""}`, options, async (b) => {
  const { page, $ } = b, name = `message buttons, ${size}${third ? ", a third one" : ""}`;
  await crowded(b, third);
  const places = () => $("#messages").evaluate((n) => [`the list ${n.scrollHeight} ${n.scrollTop}`, ...[...n.querySelectorAll("li, li *")].map((x) => { const r = x.getBoundingClientRect(); return `${x.closest("li").dataset.id} ${x.localName}.${x.className} ${[r.x, r.y, r.width, r.height]}`; })]);
  const rows = await $("#messages .msg:has(.reply-btn)").evaluateAll((all) => all.map((n) => ({ id: n.dataset.id, buttons: n.querySelectorAll(".reply-btn, .react-btn").length }))), moved = [], unseen = [];
  for (const { id } of rows) {
    const row = $(`#messages [data-id="${id}"]`);
    await row.evaluate((n) => { n.scrollIntoView({ block: "end" }); n.closest("#messages").scrollTop += 90; }); /* clear of what floats at the bottom */ await page.mouse.move(200, 5); await until(async () => !(await inSight(page)).split(",").includes(id));
    const was = await places(), same = async (what) => {
      if (!await until(async () => (await inSight(page)).split(",").includes(id), 2000)) unseen.push(`${id}, ${what}`);
      const now = await places(), off = now.findIndex((x, i) => x !== was[i]); if (off >= 0 || now.length !== was.length) moved.push(`${id}, ${what}: ${was[off]} -> ${now[off]}`);
    };
    const { x, y, height } = await row.boundingBox(); await page.mouse.move(x + 3, y + height - 6); await same("the mouse on it");
    await row.locator(".react-btn").first().click(); await page.mouse.move(200, 5); await same("its emoji open");
    await page.keyboard.press("Escape");
    await row.locator(".reply-btn, .react-btn").first().focus(); await page.keyboard.press("Tab"); await same("the keyboard on the next one");
    await page.evaluate(() => document.activeElement.blur());
    await page.evaluate(() => document.body.classList.add("touching")); await same("a finger on the screen of a laptop");
    await page.evaluate(() => document.body.classList.remove("touching"));
  }
  const kinds = await $("#messages").evaluate((n) => [".me", ".cont:not(.me)", ".msg:not(.cont):not(.me)", ".msg:has(.reaction)", ".msg:has(.attachments)", ".msg:last-child"].filter((s) => !n.querySelector(`${s}:has(.reply-btn)`)));
  check(`${name}: all kinds of messages are there, each with its buttons`, rows.length > 10 && !kinds.length && rows.every((r) => r.buttons === (third ? 3 : 2)), [kinds, rows]);
  check(`${name}: they come with the mouse, the emoji, the keyboard and a finger`, !unseen.length, unseen);
  check(`${name}: and nothing moves`, !moved.length, moved.slice(0, 5).join("\n  "));
  const wrong = await misplaced($);
  check(`${name}: each has its room`, !wrong.length, wrong.join("\n  "));
});
for (const width of [320, 360, 390]) for (const locale of ["zh-TW", "en-US"]) await part(`message buttons stay put, a phone, ${width}, ${locale}`, { ...PHONE, viewport: { width, height: 740 }, locale }, async (b) => {
  const { page, $ } = b, name = `message buttons, a phone, ${width}, ${locale}`;
  await crowded(b, true);
  const all = await $("#messages .msg:has(.reply-btn)").count(), wrong = await misplaced($), near = await overlaps(page, "#messages", ".third");
  check(`${name}: three under each, always there`, all > 10 && (await inSight(page)).split(",").length === all && await $("#messages .third").count() === all, await inSight(page));
  check(`${name}: each has its room, and takes nothing of a neighbour's`, !wrong.length && !near.length, [...wrong, ...near].join("\n  "));
});

// ---- the conversation while it is read, and where its top edge falls ----
const TRIP = "c-trip";
// A second channel with a lot in it: names, several in a row from one sender, one's own, a notice, a long one, a table, pictures.
function talkative(p) {
  const { messages, channels } = p.tables, mine = { sender_kind: "human", sender_agent_id: null, sender_user_id: U, hop: 0 };
  channels.push({ ...channels[0], id: TRIP, name: "trip" }, { ...channels[0], id: "c-quiet", name: "quiet" });
  p.tables.channel_members.push(...["a1", "a2"].map((agent_id) => ({ ...p.tables.channel_members[0], id: `t-${agent_id}`, agent_id, channel_id: TRIP })));
  const words = ["好", "我查過了，週末兩天都有空位。", "路線先這樣排：上午看展，中午在附近吃飯，下午去河邊走走，晚上再決定要不要留下來看表演。",
    `可以。\n\n${"這一段比較長，說明為什麼要早一點出門，還有路上可能會遇到的狀況。".repeat(4)}\n\n最後再確認一次時間。`];
  for (let i = 0; i < 60; i++) {
    const kind = [{ sender_agent_id: "a1" }, { sender_agent_id: "a1" }, mine, { sender_agent_id: "a2" }, { sender_agent_id: "a2" }, { sender_agent_id: "a2" }, { sender_agent_id: "a1", reply_to_id: `t${i - 3}` }, mine, mine][i % 9];
    messages.push({ ...messages[0], id: `t${i}`, channel_id: TRIP, body: i === 40 ? TEXT : words[(i * 5 + (i >> 2)) % 4], created_at: iso(9000 - i * 100), ...kind, ...(i === 31 && { body: "加入了", sender_kind: "system", sender_agent_id: null, meta: { event: "bot_joined", agent_id: "a2", handle: "coder", display_name: "Coder" } }) });
  }
}
const goInto = async ({ page, $ }, name) => {
  if (await $("body.side-drawer:not(.menu-open)").count()) await $("#menu").click();
  await $("#channels button").filter({ hasText: name }).first().click();
};
// What the conversation shows, before each picture the browser draws: [state, how long it was there], in order.
const watchTalk = (page) => page.addInitScript(() => {
  const seen = globalThis.__talk = [], shows = (n) => !!n?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && n.getBoundingClientRect().height > 0;
  const now = () => {
    const get = (s) => document.querySelector(s);
    if (!shows(get("#app"))) return "loading";
    for (const [state, what] of [["messages", "#messages .msg .text"], ["empty", "#messages .empty b, #messages .empty p"], ["waiting", "#messages > .wait"]]) if ([...document.querySelectorAll(what)].some(shows)) return state;
    return "blank";
  };
  const look = () => {
    const state = document.body ? now() : "nothing", at = performance.now();
    if (seen.at(-1)?.[0] !== state) seen.push([state, 0, at]);
    seen.at(-1)[1] = Math.round(at - seen.at(-1)[2]);
    const bar = [...document.querySelectorAll(".f-rows > :last-child > :last-child")].find(shows); if (bar) (globalThis.__bars ??= []).push(bar.getBoundingClientRect().bottom);
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
});
const talkSeen = async ({ page }, from = 0) => (await page.evaluate(() => globalThis.__talk.map(([state, ms]) => [state, ms]))).slice(from);
// What the page asks for there waits from hold() to go(), and fails while `down`.
async function holdBack(page, what) {
  const it = { down: false, held: null, go() {}, hold() { it.held = new Promise((ok) => { it.go = () => { it.held = null; ok(); }; }); } };
  await page.route(what, async (route) => { await it.held; await (it.down ? route.abort() : route.fallback()); });
  return it;
}
const MESSAGES = /\/rest\/v1\/messages\?/;
for (const [size, options] of [["wide", {}], ["phone", PHONE]]) await part(`waiting for messages, ${size}`, { ...options, fine: /ERR_FAILED|Failed to (load|fetch)|Load failed|NetworkError|access control checks|status of 0|CORS request did not succeed/ }, async (b) => {
  const { page, $, p } = b, say = (what, ok, detail) => check(`waiting for messages, ${size}: ${what}`, ok, detail);
  talkative(p); await watchTalk(page);
  const read = await holdBack(page, MESSAGES); read.hold();
  await page.goto(home, { waitUntil: "commit" });
  await until(() => $("#app").isVisible()); await page.waitForTimeout(150);
  await shot(b, `waiting-reload-${size}`);
  await page.waitForTimeout(800);
  const rows = await page.evaluate(() => { const list = document.getElementById("messages"), l = list.getBoundingClientRect(), bars = [...list.querySelectorAll(".f-rows i")].map((n) => n.getBoundingClientRect()); return { bars: bars.length, inside: bars.every((r) => r.top >= l.top && r.bottom <= l.bottom && r.left >= l.left && r.right <= l.right), still: list.scrollHeight <= list.clientHeight, text: list.innerText.trim(), hidden: [...list.querySelectorAll(".f-rows")].every((n) => n.getAttribute("aria-hidden") === "true") }; });
  say("the outline of messages is there, with words that a screen reader finds", rows.bars > 4 && rows.inside && rows.still && rows.hidden && rows.text === "載入中…", rows);
  read.go(); await $("#messages .msg").first().waitFor(); await page.waitForTimeout(300);
  let seen = await talkSeen(b);
  say("the page opens without anything white between the outline and the messages", seen.filter(([x]) => x !== "nothing").map(([x]) => x).join() === "loading,waiting,messages", seen);
  const bars = await page.evaluate(() => globalThis.__bars ?? []);
  say("and the outline stays where it is meanwhile", bars.length > 1 && Math.max(...bars) - Math.min(...bars) <= 4, [Math.min(...bars), Math.max(...bars)]);
  // Read at once: no outline that flashes. On a busy computer even this takes longer, and then it comes late and stays.
  const patient = (seen) => { const i = seen.findIndex(([x]) => x === "waiting"); return i < 0 || (seen[i - 1]?.[0] === "blank" && seen[i - 1][1] >= 200 && seen[i][1] >= 250); };
  await page.waitForLoadState("networkidle");
  let from = (await talkSeen(b)).length - 1; await goInto(b, "quiet"); await $("#messages .empty").waitFor(); await page.waitForTimeout(500);
  seen = await talkSeen(b, from); say("a channel that is there at once shows no outline, and one without messages says so", patient(seen) && seen.at(-1)[0] === "empty", seen);
  // A slow one: the outline comes after a moment, and once it is there it stays long enough to be seen.
  read.hold();
  from = (await talkSeen(b)).length - 1; await goInto(b, "trip");
  await until(async () => (await talkSeen(b, from)).some(([x]) => x === "waiting"));
  say("a screen reader is told once that it is being read", await $("#arrived").textContent() === "載入中…");
  await shot(b, `waiting-switch-${size}`);
  read.go(); await $("#messages .msg").first().waitFor(); await page.waitForTimeout(300);
  seen = await talkSeen(b, from); const ms = Object.fromEntries(seen);
  say("a slow one shows the outline after a moment, not for an instant only, and never says that it is empty", seen.map(([x]) => x).join() === "empty,blank,waiting,messages" && ms.blank < 1000 && patient(seen), seen);
  say("what was said about it is gone", await $("#arrived").textContent() === "");
  await page.waitForLoadState("networkidle");
  // Back to one that was open before, while the outline still stays: what was read for the other does not take its place.
  p.tables.channels.push({ ...p.tables.channels[0], id: "c-left", name: "left" }); p.tables.messages.push({ ...p.tables.messages[0], id: "left1", channel_id: "c-left", body: "said in the channel that was left" });
  await page.reload(); await $("#messages .msg").first().waitFor(); await page.waitForLoadState("networkidle");
  read.hold(); await goInto(b, "left");
  await page.evaluate(() => new Promise((ok) => { const look = () => document.querySelector("#messages > .wait:not(.soon)") ? ok() : requestAnimationFrame(look); look(); })); // at once: it stays .3 seconds
  const answered = page.waitForResponse((r) => MESSAGES.test(r.url()) && r.url().includes("c-left")); read.go(); await answered; await page.waitForTimeout(60);
  read.hold(); from = (await talkSeen(b)).length - 1;
  await page.evaluate(() => [...document.querySelectorAll("#channels li")].find((li) => li.textContent.includes("general")).querySelector("button").click()); await page.waitForTimeout(700);
  seen = await talkSeen(b, from);
  say("left for one that was open before while its outline stayed, it does not come in its place", seen.map(([x]) => x).join() === "waiting,messages" && await $("#messages .msg").count() > 3 && !(await $("#messages").innerText()).includes("said in the channel"), seen);
  read.go(); await page.waitForLoadState("networkidle");
  await goInto(b, "trip"); await $("#messages .msg").first().waitFor(); await page.waitForLoadState("networkidle");
  // One that was open before is there at once, however long it takes to read it again.
  read.hold();
  from = (await talkSeen(b)).length - 1; await goInto(b, "general"); await page.waitForTimeout(700);
  seen = await talkSeen(b, from); say("one that was open before never shows the outline", seen.map(([x]) => x).join() === "messages", seen);
  read.go(); await page.waitForLoadState("networkidle");
  // It can't be read: nothing that looks as if it still came.
  p.tables.channels.push({ ...p.tables.channels[0], id: "c-new", name: "newer" }); await page.reload(); await $("#messages .msg").first().waitFor(); await page.waitForLoadState("networkidle");
  read.down = true;
  await goInto(b, "newer"); await $("#messages .empty").waitFor(); await page.waitForTimeout(700);
  const failed = await page.evaluate(() => ({ wait: !!document.querySelector("#messages > .wait"), says: document.getElementById("messages").innerText }));
  await shot(b, `waiting-failed-${size}`);
  say("one that can't be read says so instead", !failed.wait && failed.says.includes("讀不到") && !failed.says.includes("載入中"), failed);
  await $("#messages .empty button").focus(); await page.keyboard.press("Enter"); await $("#messages .wait").waitFor().catch(() => {}); await $("#messages .empty button").waitFor();
  say("tried again with the keyboard and failed again: it is on the button still", await until(() => $("#messages .empty button").evaluate((n) => n === document.activeElement), 3000), await page.evaluate(() => document.activeElement.outerHTML.slice(0, 200)));
  read.hold(); read.down = false; await $("#messages .empty button").click(); read.go(); // held: the page also tries by itself
  await until(() => $("#messages .empty b").filter({ hasNotText: "讀不到" }).isVisible());
  say("and is read when it is tried again", await until(() => $("#messages .empty b").filter({ hasNotText: "讀不到" }).isVisible()), await $("#messages").innerText());
  // The same when the page opens: in its place, not in a strip above the page.
  read.down = true; await page.reload(); await $("#messages .empty button").waitFor();
  say("a page that opens and can't read the messages says so in their place", !await $("#loading").isVisible() && (await $("#messages").innerText()).includes("讀不到"), await $("body").innerText());
  read.hold(); read.down = false; await $("#messages .empty button").click(); read.go();
  say("and shows them when it is tried again", await $("#messages .msg").first().waitFor().then(() => true, () => false));
});

// What the top edge of the conversation cuts through: names, faces and lines of text. 2px of a line are above and under its letters.
const cutAtTop = (page) => page.evaluate(() => {
  const list = document.getElementById("messages"), edge = list.getBoundingClientRect().top, cut = [];
  const look = (r, what) => { if (r.height && r.top + 2 < edge - .5 && r.bottom - 2 > edge + .5) cut.push(`${what} ${Math.round(edge - r.top)}/${Math.round(r.height)}`); };
  for (const li of list.children) {
    const box = li.getBoundingClientRect(); if (box.bottom < edge || box.top > edge) continue;
    for (const n of li.querySelectorAll(".msg-head, .avatar > *")) look(n.getBoundingClientRect(), n.className);
    const texts = document.createTreeWalker(li, NodeFilter.SHOW_TEXT), range = document.createRange();
    while (texts.nextNode()) if (texts.currentNode.parentElement.checkVisibility({ opacityProperty: true })) { range.selectNodeContents(texts.currentNode); const quote = texts.currentNode.parentElement.closest(".quote")?.getBoundingClientRect(); for (const r of range.getClientRects()) if (!quote || r.bottom <= quote.bottom + 1 /* the rest of it is out of sight */) look(r, texts.currentNode.data.slice(0, 12)); }
  }
  const last = list.lastElementChild.getBoundingClientRect(), frame = list.getBoundingClientRect();
  return { cut, end: list.scrollHeight - list.scrollTop - list.clientHeight, under: Math.round(frame.bottom - last.bottom), first: [...list.children].some((li) => { const d = li.getBoundingClientRect().top - edge; return d >= 0 && d <= 30; }) };
});
const atRest = (page) => page.evaluate(async () => { const n = document.getElementById("messages"); for (let was = "", same = 0; same < 6; await new Promise((r) => setTimeout(r, 50))) { const now = [n.scrollTop, n.scrollHeight, n.clientHeight, n.getAnimations().length].join(); same = now === was ? same + 1 : 0; was = now; } });
// How far from the middle a message is that was looked for, once the page has gone there.
const foundPlace = async ({ page, $ }, id) => { await $(`[data-id="${id}"].found`).waitFor(); await atRest(page); return $(".found").evaluate((n) => { const l = document.getElementById("messages"), a = l.getBoundingClientRect(), r = n.getBoundingClientRect(); return { aside: (r.top + r.bottom - a.top - a.bottom) / 2, end: l.scrollHeight - l.scrollTop - l.clientHeight, under: a.bottom - l.lastElementChild.getBoundingClientRect().bottom }; }); };
for (const [size, options, heights] of [["wide", {}, [700, 717, 733, 748, 764, 781, 800, 823, 850, 877, 900]], ["phone", PHONE, [600, 619, 640, 655, 673, 690, 712, 740, 761, 780]]]) await part(`top of the conversation, ${size}`, options, async (b) => {
  const { page, $, p } = b, say = (what, ok, detail) => check(`top of the conversation, ${size}: ${what}`, ok, detail), width = page.viewportSize().width;
  talkative(p); await enter(b);
  const bad = [], whole = [], under = [];
  for (const height of heights) {
    await page.setViewportSize({ width, height });
    await goInto(b, "general"); await goInto(b, "trip"); await page.waitForLoadState("networkidle"); await atRest(page);
    const got = await cutAtTop(page); under.push(got.under); whole.push(got.first);
    if (got.cut.length || got.end > 1) bad.push([height, got]);
    if (height === heights[0]) await shot(b, `top-${size}`);
  }
  say("after a change of channel no name, face or line is cut in half, at the very bottom", !bad.length, bad);
  say("the last message has room under it, not much", under.every((x) => x >= 8 && x <= 64), under);
  // Where nothing was said by the page, it leaves the edge alone.
  const list = $("#messages"), where = () => list.evaluate((n) => [Math.round(n.scrollTop), n.scrollHeight, n.clientHeight].join());
  const steps = async (act, ms) => { // the places the page goes through meanwhile
    await list.evaluate((n) => { const all = globalThis.__steps = []; let on = true; globalThis.__stop = () => { on = false; }; const look = () => { const now = `${Math.round(n.scrollTop)}/${n.style.getPropertyValue("--fit")}`; if (all.at(-1) !== now) all.push(now); if (on) requestAnimationFrame(look); }; look(); });
    await act(); await page.waitForTimeout(ms); await atRest(page);
    return page.evaluate(() => { globalThis.__stop(); return globalThis.__steps; });
  };
  await list.evaluate((n) => { n.scrollTop -= 777; }); await page.waitForTimeout(300);
  let was = await where(); await page.evaluate(() => window.dispatchEvent(new Event("focus"))); await page.waitForLoadState("networkidle"); await page.waitForTimeout(300);
  say("who scrolls up stays exactly there", await where() === was, [was, await where()]);
  const row = await list.evaluate((n) => { const t = n.getBoundingClientRect().top, li = [...n.children].find((x) => x.dataset.id && x.getBoundingClientRect().top > t); return li.dataset.id; }), y = () => $(`[data-id="${row}"]`).evaluate((n) => n.getBoundingClientRect().top);
  const before = await y(); arrive(p, { ...p.tables.messages.find((m) => m.id === "t0"), id: "late", body: "後來才說的", created_at: iso() }); await $('[data-id="late"]').waitFor({ state: "attached" }); await atRest(page);
  say("also when a message comes in", Math.abs(await y() - before) <= 1, [before, await y()]);
  // Back at the newest: the box to write in grows, as for a longer text. The end stays in sight, and nothing hops afterwards.
  await $("#to-latest").click(); await atRest(page);
  say("the button that leads down ends the same way", !(await cutAtTop(page)).cut.length, await cutAtTop(page));
  let went = await steps(() => $("#body").fill("一行\n兩行\n三行\n四行"), 500);
  say("the box to write in grows: the newest message stays in sight and nothing hops", went.every((x, i) => !i || parseInt(x) >= parseInt(went[i - 1])) && new Set(went.map((x) => x.split("/")[1])).size === 1 && (await cutAtTop(page)).end <= 1, went);
  await $("#body").fill("");
  // A window that gets lower in several steps, as by a keyboard.
  const { height } = page.viewportSize();
  went = await steps(async () => { for (let i = 1; i <= 6; i++) await page.setViewportSize({ width, height: height - i * 23 }); }, 600);
  let got = await cutAtTop(page);
  say("a window that gets lower: one more step once it stays, and nothing is cut", !got.cut.length && got.end <= 1 && new Set(went.map((x) => x.split("/")[1])).size <= 2, [went, got]);
  was = await where(); await page.waitForTimeout(500); say("and then it is still", await where() === was, [was, await where()]);
  // A picture that gets its height late.
  went = await steps(async () => { arrive(p, { ...p.tables.messages[0], id: "pic", channel_id: TRIP, body: "照片", attachments: [{ path: "ws1/c/photo.png", name: "photo.png", mime: "image/png", size: FILES["photo.png"].body.length }], created_at: iso() }); await loaded($('[data-id="pic"] .photo img')); }, 400);
  got = await cutAtTop(page);
  say("a picture that comes late is in sight, and nothing is cut", !got.cut.length && got.end <= 1, [went, got]);
  // Larger letters.
  await page.evaluate(() => { document.body.style.fontSize = "20px"; }); await goInto(b, "general"); await goInto(b, "trip"); await page.waitForLoadState("networkidle"); await atRest(page);
  got = await cutAtTop(page); say("larger letters: nothing is cut", !got.cut.length && got.end <= 1, got);
  await page.evaluate(() => { document.body.style.fontSize = ""; });
  // What the page goes by further up is counted as if the room under the last message were the usual one.
  const usual = size === "wide" ? 24 : 20, fit = () => list.evaluate((n) => parseFloat(n.style.getPropertyValue("--fit")) || 0);
  for (let less = 0; Math.abs(await fit()) < 6 && less < 80; less += 7) { await page.setViewportSize({ width, height: height - less }); await goInto(b, "general"); await goInto(b, "trip"); await atRest(page); }
  const off = await fit(), up = (far) => list.evaluate((n, d) => { n.scrollTop = n.scrollHeight - n.clientHeight - d; }, far + off).then(() => page.waitForTimeout(150));
  await up(397); const near = await $("#to-latest").isVisible(); await up(403);
  say("the button that leads down comes at 400px from the end, whatever the room there is", Math.abs(off) >= 6 && !near && await $("#to-latest").isVisible(), [off, near]);
  const say2 = (id, body, more) => arrive(p, { ...p.tables.messages.find((m) => m.id === "t0"), id, body, created_at: iso(), ...more });
  await up(120); await up(83); /* the button goes first, and gives its room to the list */ const stood = await list.evaluate((n) => n.scrollTop); say2("far", "離底部遠一點"); await $('[data-id="far"]').waitFor({ state: "attached" }); await atRest(page);
  const stays = await list.evaluate((n) => n.scrollTop) === stood; await $("#messages").evaluate((n) => { n.scrollTop = n.scrollHeight; }); await page.waitForTimeout(150);
  await goInto(b, "general"); await goInto(b, "trip"); await atRest(page); const again = await fit();
  await list.evaluate((n, d) => { n.scrollTop = n.scrollHeight - n.clientHeight - d; }, 77 + again); await page.waitForTimeout(150); say2("near", "離底部很近"); await $('[data-id="near"]').waitFor({ state: "attached" }); await atRest(page);
  say("a new message is followed from less than 80px, not from more", stays && (await cutAtTop(page)).end <= 1, [off, stays, again, await cutAtTop(page)]);
  await list.evaluate((n) => { n.scrollTop -= 900; }); await goInto(b, "general"); await goInto(b, "trip"); await atRest(page);
  got = await cutAtTop(page); say("left further up, a channel is at its newest message again", got.end <= 1 && !got.cut.length, got);
  // To what someone answered, or what was searched for: right in the middle, wherever the top edge falls. At the end of
  // the list as near to it as the usual room allows.
  const place = (id) => foundPlace(b, id);
  const away = [], middle = ({ aside }) => Math.abs(aside) <= 1.5, done = async () => { await page.mouse.move(5, 5); await page.keyboard.press("Shift"); };
  for (const id of ["t51", "t42", "t33", "t24", "t15"]) {
    await $(`[data-id="${id}"] .quote-fold`).click(); await $(`[data-id="${id}"] .quote-go`).click();
    const at = await place(`t${id.slice(1) - 3}`); if (!middle(at)) away.push([id, at]);
    await done();
  }
  say("a message that was answered is right in the middle", !away.length, away);
  const look = async (id) => {
    p.rpc.search_messages = p.tables.messages.filter((m) => m.id === id);
    await $("#search-open").click(); await $("#search-text").fill(id); await $("#search-results .hit").first().click(); await $("#search-sheet").waitFor({ state: "hidden" });
    const at = await place(id); await done(); return at;
  };
  for (const id of ["t44", "t37", "t20", "t11"]) { const at = await look(id); if (!middle(at)) away.push([id, at]); }
  await goInto(b, "general"); const across = await look("t29"); if (Math.abs(across.aside) > 4) /* the row of the button that leads down comes in after it */ away.push(["t29", across]);
  say("so is one that was searched for, also from another channel", !away.length, away);
  await goInto(b, "general"); await goInto(b, "trip"); await atRest(page);
  const last = await look("near"); say("one at the end is in sight, with the usual room under it", last.end <= 1 && Math.abs(last.under - usual) <= 1.5 && last.aside > 0, [await fit(), last]);
});

const photo = (id) => ({ body: "照片", attachments: [{ path: `ws1/${id}/photo.png`, name: "photo.png", mime: "image/png", size: FILES["photo.png"].body.length }] });
// ---- the day at the top: which one the messages are of, however far someone scrolls ----
for (const [size, options] of [["wide", {}], ["390 wide", { ...PHONE, viewport: { width: 390, height: 844 } }]]) await part(`the day at the top, ${size}`, options, async (b) => {
  const { page, $, p } = b, T = p.tables, midnight = new Date().setHours(0, 0, 0, 0), passed = Date.now() - midnight;
  talkative(p); T.messages = T.messages.filter((m) => m.channel_id !== TRIP);
  // Twenty messages on each of three days, the last of them today, and in a thread some of yesterday and of today.
  const when = (days, i, of) => new Date(days ? new Date(midnight).setDate(new Date(midnight).getDate() - days) + 9 * 3600000 + i * 600000 : midnight + passed * (i + 1) / (of + 1)).toISOString();
  const say = (id, at, more) => ({ ...T.messages[0], id, channel_id: TRIP, thread_root_id: null, reply_to_id: null, sender_agent_id: "a1", body: `${id}：${"週末的行程又改了一點，大家看看這樣可不可以。".repeat(4)}`, created_at: at, ...more });
  for (const days of [3, 1, 0]) for (let i = 0; i < 20; i++) T.messages.push(say(`d${days}-${i}`, when(days, i, 20), { sender_agent_id: i % 3 ? "a1" : "a2" }));
  const threads = { "d1-19": [1, 0], "d0-2": [0] };
  for (const [root, days] of Object.entries(threads)) for (const d of days) for (let i = 0; i < 15; i++) T.messages.push(say(`${root}-r${d}-${i}`, d ? new Date(Date.parse(when(1, 19)) + (i + 1) * 1000).toISOString() : when(0, 3 + i, 20), { thread_root_id: root }));
  T.messages.find((m) => m.id === "d3-9").body = `${"很長的一則。".repeat(12)}\n\n`.repeat(50); T.messages.find((m) => m.id === "d3-4").body = "見 https://example.com/plan";
  for (const [id, to] of [["d1-19", "d1-2"], ["d1-19-r1-14", "d1-19-r1-2"]]) Object.assign(T.messages.find((m) => m.id === id), { reply_to_id: to, attachments: photo(id).attachments });
  p.rpc.channel_threads = ({ p_root_ids: ids }) => [200, ids.filter((id) => threads[id]).map((root_id) => { const all = T.messages.filter((m) => m.thread_root_id === root_id); return { root_id, replies: all.length, last_at: all.at(-1).created_at, people: [{ user_id: null, agent_id: "a1" }], seen_at: all.at(-1).created_at, unread: 0 }; })];
  p.rpc.thread_seen = () => [200, null];
  await enter(b); await goInto(b, "trip"); await $('[data-id="d0-19"]').waitFor(); await page.waitForLoadState("networkidle"); await atRest(page);
  const drawn = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  for (const [where, list, first, last, middle, older] of [
    ["the channel", "#messages", "d1-19", "d0-0", { "d3-6": /\d/, "d1-8": /^昨天$/, "d0-9": /^今天$/ }, "d1-8"],
    ["a thread", '#thread [data-part="messages"]', "d1-19-r1-14", "d1-19-r0-0", { "d1-19-r1-7": /^昨天$/, "d1-19-r0-6": /^今天$/ }, "d1-19-r0-6"],
  ]) {
    const is = (what, ok, detail) => check(`the day at the top, ${size}, ${where}: ${what}`, ok, detail), box = $(list), li = (id) => $(`${list} [data-id="${id}"]`);
    if (where === "a thread") { await $('#messages [data-id="d1-19"] .thread-row').click(); await li("d1-19-r0-14").waitFor(); await page.waitForLoadState("networkidle"); await page.waitForTimeout(300); }
    const to = async (id, down) => { await li(id).evaluate((n, down) => { const l = n.parentNode; l.scrollTop += n.getBoundingClientRect().top - l.getBoundingClientRect().top - down; }, down); await drawn(); };
    // The days that show while someone scrolls, from the top edge on, and what would be pressed in the middle of the first of them.
    const days = () => box.evaluate((l) => {
      const was = l.className; l.classList.add("dated"); try {
      const { top, bottom, left, width } = l.getBoundingClientRect(), all = [...l.querySelectorAll(".day:not(.unread)")].filter((n) => getComputedStyle(n).opacity === "1").map((n) => [n, n.getBoundingClientRect()]).filter(([, r]) => r.bottom > top && r.top < bottom);
      const [day, r] = all[0] ?? []; if (!day) return { all: [] };
      const at = () => document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2), pressed = at(); day.style.pointerEvents = "auto"; const over = at() === day; day.style.pointerEvents = "";
      return { all: all.map(([n, r]) => ({ text: n.textContent, y: r.top - top, end: r.bottom - top })), pressed: pressed?.closest("li")?.dataset.id ?? null, in: l.contains(pressed) && pressed !== day, over, wide: r.width / width, aside: r.left + r.width / 2 - left - l.clientWidth / 2 };
      } finally { l.className = was; }
    });
    for (const [id, text] of Object.entries(middle)) {
      await to(id, -10); const d = await days();
      is(`in the middle of a day (${id}) that day stands at the top, small and in the middle`, d.all.length === 1 && text.test(d.all[0].text) && Math.abs(d.all[0].y - 8) <= 1 && d.wide < .5 && Math.abs(d.aside) <= 1, d);
      is(`and it lies over the message, which can be pressed through it (${id})`, d.over && d.in && d.pressed === id, d);
    }
    // From one day to the next, a little at a time.
    const steps = []; await to(last, 140);
    for (let i = 0; i < 80 && !(i > 20 && steps.at(-1).all[0]?.text === "今天" && steps.at(-1).all[0].y < 9); i++) { await box.evaluate((n) => { n.scrollTop += 4; }); await drawn(); steps.push(await days()); }
    const tops = steps.map((s) => s.all[0]?.y < 9 ? s.all[0].text : "").filter((x, i, all) => x !== all[i - 1]), none = steps.filter((s) => !(s.all[0]?.y < 9)).length;
    is("the next day takes its place, and at no time do two lie on each other", tops.filter(Boolean).join() === "昨天,今天" && none <= 8 && steps.every((s) => s.all.every((d, i, all) => !i || d.y >= all[i - 1].end)) && steps.some((s) => s.all.length === 2), [tops, none, steps.map((s) => s.all)]);
    // What is between them gets lower or higher, and nobody scrolls: a quote is folded, a picture comes late.
    await box.evaluate((n) => { n.style.overflowAnchor = "none"; }); const fold = li(first).locator(".quote-fold"), high = () => li(first).evaluate((n) => n.offsetHeight), low = await high(); await fold.evaluate((n) => n.click()); const open = await high() - low;
    await to(last, 55 + open); const apart = await days(); await fold.evaluate((n) => n.click()); await page.waitForTimeout(100); const close = await days();
    is("also when a quote is folded and nobody scrolls", open > 10 && apart.all.map((d) => d.text).join() === "昨天,今天" && close.all[0].text === "今天" && close.all[0].y < 28, [open, apart.all, close.all]);
    await li(first).locator(".photo img").evaluate((n) => { n.style.cssText = `height: ${n.offsetHeight + 60}px; max-height: none`; }); await page.waitForTimeout(100); const lower = await days();
    is("and when a picture gets its height", lower.all.map((d) => d.text).join() === "昨天,今天" && lower.all[0].y < 9, lower.all);
    is("the line to both sides of a day belongs to the message under it, and goes up with that", await li(last).evaluate((n) => getComputedStyle(n).borderImageSource.includes("gradient") && n.previousElementSibling.matches(".day")));
    await to(last, 60); await to(first, 40); const back = await days(); is("and back again", back.all[0].text === "昨天" && back.all[0].y < 9, back);
    is("each day is there once to be read out, and none is left out", await box.evaluate((l) => { const all = [...l.querySelectorAll(".day")]; return new Set(all.map((n) => n.textContent)).size === all.length && all.every((n) => n.checkVisibility({ visibilityProperty: true }) && !n.closest("[aria-hidden]")); }));
    // Older ones come in above what is read. Without the browser's own hold on it, which WebKit doesn't have.
    await box.evaluate((n) => { n.style.overflowAnchor = "none"; }); await to(older, 30);
    const y = () => li(older).evaluate((n) => n.getBoundingClientRect().top), stood = await y(), from = where === "a thread" ? first : null;
    const came = T.messages.length; for (let i = 0; i < 6; i++) arrive(p, say(`${older}-old${i}`, from ? new Date(Date.parse(T.messages.find((m) => m.id === from).created_at) + (i + 1) * 1000).toISOString() : when(2, i), from && { thread_root_id: "d1-19" }));
    await li(`${older}-old5`).waitFor({ state: "attached" }); await page.waitForTimeout(200);
    is("older messages come in above: the one that is read stays, under the same day", T.messages.length === came + 6 && Math.abs(await y() - stood) <= 1 && middle[older].test((await days()).all[0].text), [stood, await y(), await days()]);
    // At the end something new comes in: the messages move up, the day stays.
    await box.evaluate((n) => { n.scrollTop = n.scrollHeight; }); await page.waitForTimeout(200); await atRest(page);
    if (size === "wide") await page.emulateMedia({ reducedMotion: "no-preference" });
    await box.evaluate((l) => { const all = globalThis.__days = [], until = performance.now() + 900, look = () => { all.push([...l.querySelectorAll(".day:not(.under)")].map((n) => Math.round(n.getBoundingClientRect().top - l.getBoundingClientRect().top)).find((y) => y > -40)); if (performance.now() < until) requestAnimationFrame(look); }; look(); });
    arrive(p, say(`${where}-new`, iso(), where === "a thread" && { thread_root_id: "d1-19" })); await li(`${where}-new`).waitFor({ state: "attached" }); await page.waitForTimeout(1000);
    const held = await page.evaluate(() => globalThis.__days); is("a new message comes in at the end: the day does not move", held.length > 5 && held.every((y) => y === 8), [...new Set(held)]);
    // It shows while someone scrolls and goes a second after they stop, and not when the page scrolls by itself.
    // seen: how much of it shows, at each step since `act` began, and how long after the last scroll.
    const seen = async (act, ms) => {
      await box.evaluate((l, ms) => { const all = [], until = performance.now() + ms; let last = -1; const on = () => { last = performance.now(); }; l.addEventListener("scroll", on);
        globalThis.__seen = new Promise((done) => { const look = () => { const now = performance.now(), top = l.getBoundingClientRect().top; const here = [...l.querySelectorAll(".day:not(.unread)")].filter((n) => Math.abs(n.getBoundingClientRect().top - top - 8) <= 1).map((n) => Number(getComputedStyle(n).opacity)); if (here.length) all.push([last < 0 ? -1 : Math.round(now - last), Math.max(...here)]); if (now < until) requestAnimationFrame(look); else { l.removeEventListener("scroll", on); done(all); } }; look(); }); }, ms);
      await act(); return page.evaluate(() => globalThis.__seen);
    };
    const most = (all) => Math.max(...all.map(([, o]) => o)), move = (by) => box.evaluate((l, by) => { l.scrollTop += by; }, by);
    const hand = async (by) => {
      if (size !== "wide") return box.evaluate((l, by) => { l.dispatchEvent(new Event("touchmove", { bubbles: true })); l.scrollTop += by; }, by);
      const r = await box.boundingBox(); await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2); await page.mouse.wheel(0, by);
    };
    const gone = () => until(() => box.evaluate((l) => !l.matches(".dated") && ![...l.querySelectorAll(".day")].some((n) => n.getAnimations().length)));
    for (const motion of ["reduce", "no-preference"]) {
      await page.emulateMedia({ reducedMotion: motion }); await to(older, 20); await gone();
      const all = await seen(() => hand(30), 2000), after = all.filter(([ms]) => ms >= 0), part = after.filter(([, o]) => o > 0 && o < 1), first = after.findIndex(([, o]) => o < 1);
      is(`someone scrolls: it shows, stays for a second and ${motion === "reduce" ? "is gone at once" : "fades"}`, after[0]?.[1] === 1 && first > 0 && after[first][0] >= 900 && after.at(-1)[1] === 0 && !after.slice(first).some(([, o]) => o === 1) && (motion === "reduce" ? !part.length : part.length > 1), [after[0], after[first], after.at(-1), part.length]);
    }
    const rest = await box.evaluate((l, id) => { const r = l.getBoundingClientRect(), n = document.elementFromPoint(r.left + l.clientWidth / 2, r.top + 18); return n.closest("li")?.dataset.id ?? n.closest("li")?.className; }, older);
    is("gone, it is in no one's way", rest === older, rest);
    // The page moves by itself while the day fades, and the next one comes to where it is. The fade is held halfway for it.
    await to(last, 140); await gone(); await hand(2);
    await box.evaluate(async (l) => { for (const end = performance.now() + 5000; performance.now() < end; await new Promise(requestAnimationFrame)) { const a = l.querySelector(".day.held:not(.under)")?.getAnimations()[0]; if (a) { a.pause(); a.currentTime = 50; globalThis.__fades = a.effect.target; return; } } });
    const both = () => box.evaluate((l, id) => { const all = [globalThis.__fades, l.querySelector(`[data-id="${id}"]`).previousElementSibling], [a, b] = all.map((n) => n.getBoundingClientRect()); return { seen: all.map((n) => Number(getComputedStyle(n).opacity)), over: a.bottom > b.top && b.bottom > a.top }; }, last);
    const halfway = await both(); await move(95); await drawn(); const met = await both();
    is("it fades and the next day comes there: only that one is seen", halfway.seen[0] > 0 && halfway.seen[0] < 1 && !halfway.over && met.over && met.seen.join() === "0,1", [halfway, met]); await to(older, -10); await gone();
    is("they go on: it stays all the time", (await seen(async () => { for (let i = 0; i < 4; i++) { await hand(i % 2 ? 20 : -20); await page.waitForTimeout(500); } }, 1900)).filter(([ms]) => ms >= 0).every(([, o]) => o === 1)); await gone();
    const on = await seen(() => box.evaluate(async (l) => { l.dispatchEvent(new Event("touchmove", { bubbles: true })); for (const end = performance.now() + 1700; performance.now() < end;) { l.scrollTop += 1; await new Promise(requestAnimationFrame); } }), 1600);
    is("the list goes on by itself after a finger: so does the day", on.filter(([ms]) => ms >= 0).length > 9 && on.filter(([ms]) => ms >= 0).every(([, o]) => o === 1), on.filter(([, o]) => o < 1).slice(0, 5)); await gone();
    is("the page scrolls by itself: it does not show", most(await seen(() => move(-40), 400)) === 0);
    await box.evaluate((l) => { l.tabIndex = -1; l.focus(); }); is("with a key it shows", most(await seen(() => page.keyboard.press("ArrowUp"), 500)) === 1); await gone();
    await $(where === "a thread" ? '#thread [data-part="body"]' : "#body").focus(); is("but not for a key in the box", most(await seen(async () => { await page.keyboard.press("ArrowUp"); await move(-10); }, 400)) === 0);
    await li(older).evaluate((n) => { const t = n.appendChild(document.createElement("textarea")); t.style.cssText = "position: absolute; top: 0"; t.focus({ preventScroll: true }); });
    is("nor in a box in the list", most(await seen(async () => { await page.keyboard.press("ArrowUp"); await move(-10); }, 400)) === 0); await li(older).locator("textarea").evaluate((n) => n.remove());
    const press = (type, x, buttons) => box.evaluate((l, [type, x, buttons]) => { const r = l.getBoundingClientRect(); l.dispatchEvent(new PointerEvent(type, { bubbles: true, buttons, clientX: x ? r.right - 4 : r.left + 4, clientY: r.top + 50 })); }, [type, x, buttons]);
    await press("pointerdown", 1, 1); await page.waitForTimeout(400); const pulled = most(await seen(() => move(-10), 300)); await press("pointerup", 1, 0); await gone();
    const let_go = most(await seen(() => move(-10), 300)); await press("pointerdown", 0, 1); const beside = most(await seen(() => move(-10), 300)); await press("pointerup", 0, 0);
    is("the scroll bar counts for as long as it is held, and no other press does", pulled === 1 && let_go === 0 && beside === 0, [pulled, let_go, beside]);
    // Between two days it stands as ever, for as long as the line beside it is in sight.
    const between = () => box.evaluate((l, id) => Number(getComputedStyle(l.querySelector(`[data-id="${id}"]`).previousElementSibling).opacity), last), stands = [];
    for (const down of [140, 60, 34, 30, 10]) { await to(last, down); stands.push(await between()); }
    is("between two days it stays where it is, until its line is out of sight", stands.join() === "1,1,1,0,0", stands);
    await box.evaluate((n) => { n.scrollTop = n.scrollHeight; }); await atRest(page); await gone();
    arrive(p, say(`${where}-quiet`, iso(), where === "a thread" && { thread_root_id: "d1-19" })); const came2 = await seen(() => li(`${where}-quiet`).waitFor({ state: "attached" }), 900);
    is("a new message comes in at the end: it does not show", came2.length > 5 && most(came2) === 0, most(came2));
    if (where === "the channel") {
      await hand(-60); await until(() => box.evaluate((l) => l.matches(".dated")));
      const away = await seen(() => goInto(b, "general"), 900); await goInto(b, "trip"); await li("d0-19").waitFor(); await gone();
      await goInto(b, "general"); await atRest(page); const back = await seen(async () => { await goInto(b, "trip"); await li("d0-19").waitFor(); }, 1200);
      is("another channel opens at its end: it does not show there, nor what was there before", away.at(-1)?.[1] !== 1 && !await box.evaluate((l) => l.matches(".dated")) && back.length > 5 && most(back) === 0, [away.at(-1), most(back)]);
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
  }
  const is = (what, ok, detail) => check(`the day at the top, ${size}: ${what}`, ok, detail), list = $("#messages");
  const under = (sel) => list.evaluate((l, sel) => { const n = l.querySelector(sel), line = document.createRange(); line.selectNodeContents(n); const day = [...l.querySelectorAll(".day:not(.unread):not(.under)")].map((d) => d.getBoundingClientRect()).find((r) => r.top - l.getBoundingClientRect().top >= 7), top = n.getBoundingClientRect().top; return { top: top - l.getBoundingClientRect().top, day: day && day.bottom - l.getBoundingClientRect().top }; }, sel);
  await $("#thread-close").click(); await $("#thread").waitFor({ state: "hidden" });
  // The thread opens beside the channel, which gets narrower: what is read there stays.
  const reads = $('#messages [data-id="d1-8"]'), top = () => reads.evaluate((n) => n.getBoundingClientRect().top - n.parentNode.getBoundingClientRect().top), wide = () => list.evaluate((n) => n.clientWidth);
  await reads.evaluate((n) => { n.parentNode.scrollTop += n.getBoundingClientRect().top - n.parentNode.getBoundingClientRect().top + 10; }); await drawn(); const stood = await top(), was = await wide();
  await $('#messages [data-id="d1-19"] .thread-row').evaluate((n) => n.click()); await $("#thread").waitFor(); await atRest(page);
  is("a thread opens: what is read in the channel stays", (size !== "wide" || await wide() < was - 100) && Math.abs(await top() - stood) <= 1, [stood, await top(), was, await wide()]);
  await $("#thread-close").click(); await $("#thread").waitFor({ state: "hidden" });
  // A thread of today only: the day is named above what it is about.
  await $('#messages [data-id="d0-2"] .thread-row').click(); await $('#thread [data-id="d0-2-r0-14"]').waitFor(); await $('#thread [data-part="messages"]').evaluate((n) => { n.scrollTop = 0; });
  is("a thread of today begins with it", await $('#thread [data-part="messages"] > li').first().evaluate((n) => n.matches(".day") && n.textContent === "今天" && n.nextElementSibling.dataset.id === "d0-2"));
  await $("#thread-close").click(); await $("#thread").waitFor({ state: "hidden" });
  // What the page goes to is not hidden behind it.
  p.rpc.search_messages = T.messages.filter((m) => m.id === "d3-9"); if (!await $("#search-open").isVisible()) await $("#menu").click();
  await $("#search-open").click(); await $("#search-text").fill("很長"); await $("#search-results .hit").first().click(); await $('#messages [data-id="d3-9"].found').waitFor(); await atRest(page);
  let got = await under('[data-id="d3-9"]'); is("a message that is higher than the list begins under the day", got.day && got.top >= got.day && got.top < 60, got);
  await list.evaluate((n) => { n.scrollTop += 300; }); await drawn();
  is("and the day lies over it, marked as it is", await list.evaluate((l) => { const n = [...l.querySelectorAll(".day:not(.under)")].find((d) => d.getBoundingClientRect().top - l.getBoundingClientRect().top === 8), r = n.getBoundingClientRect(), at = () => document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2), text = at(); n.style.pointerEvents = "auto"; const over = at(); n.style.pointerEvents = ""; return !!text.closest(".found .text") && over === n; }));
  await list.evaluate((l) => { const n = l.querySelector('[data-id="d3-4"]'); l.scrollTop += n.getBoundingClientRect().bottom - l.getBoundingClientRect().top + 5; }); await drawn();
  await $('#messages [data-id="d3-4"] a').evaluate((n) => n.focus()); await atRest(page); got = await under('[data-id="d3-4"] a'); is("nor is a link that the keyboard goes to", got.day && got.top >= got.day, got);
  // The names to choose from lie over a day that is behind them.
  await $("#body").fill("@"); await $("#mention-list").waitFor(); await atRest(page);
  const behind = await page.evaluate(async () => {
    const names = document.getElementById("mention-list"), a = names.getBoundingClientRect(), l = document.getElementById("messages"), n = l.querySelector('[data-id="d0-0"]').previousElementSibling;
    l.scrollTop += n.getBoundingClientRect().top - (a.top + a.bottom) / 2; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const r = n.getBoundingClientRect(); n.style.pointerEvents = "auto"; const over = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); n.style.pointerEvents = "";
    return { day: n.textContent, inside: r.top >= a.top && r.bottom <= a.bottom, under: names.contains(over) };
  });
  is("the names to choose from lie over a day", behind.day === "今天" && behind.inside && behind.under, behind);
  await $("#body").fill(""); await atRest(page);
  // The line above what is unread goes on up, and no day lies on it.
  await $("#to-latest").evaluate((n) => n.click()); await atRest(page); await goInto(b, "general"); await page.waitForLoadState("networkidle"); await atRest(page);
  for (let i = 0; i < 25; i++) T.messages.push(say(`late${i}`, new Date(Date.now() - 1000 + i * 10).toISOString(), { sender_agent_id: "a2" })); tell(p, "INSERT", "late24");
  await goInto(b, "trip"); await page.waitForLoadState("networkidle"); await $("#messages .unread").waitFor(); await atRest(page);
  const line = () => list.evaluate((l) => { const n = l.querySelector(".unread"), t = l.getBoundingClientRect().top, r = n.getBoundingClientRect(); return { y: r.top - t, end: r.bottom - t, on: [...l.querySelectorAll(".day:not(.unread):not(.under)")].some((d) => { const q = d.getBoundingClientRect(); return q.top < r.bottom && q.bottom > r.top; }), wide: r.width / l.clientWidth }; });
  const lines = [await line()]; for (let i = 0; i < 20; i++) { await list.evaluate((n) => { n.scrollTop += 4; }); await drawn(); lines.push(await line()); }
  is("the line above what is unread is not held, and no day lies on it", lines[0].y >= 0 && lines[0].y <= 20 && lines[0].wide > .5 && lines.every((l, i) => !l.on && (!i || Math.abs(lines[i - 1].y - l.y - 4) <= 1)) && lines.at(-1).end < 0, lines);
  const d = await list.evaluate((l) => [...l.querySelectorAll(".day:not(.unread):not(.under)")].filter((n) => n.getBoundingClientRect().bottom > l.getBoundingClientRect().top).map((n) => n.textContent)); is("and then the day is at the top again", d.join() === "今天", d);
  await shot(b, `day-${size}`);
  // Where the first of them is the first of a day, that day stands right above the line, and both are in sight.
  const more = (id, days) => { for (let i = 0; i < 25; i++) T.messages.push(say(`${id}${i}`, when(days, i, 25), { channel_id: "c-quiet", sender_agent_id: "a2" })); tell(p, "INSERT", `${id}24`); };
  more("before", 1); await goInto(b, "quiet"); await $('#messages [data-id="before24"]').waitFor(); await page.waitForLoadState("networkidle"); await atRest(page);
  if (await $("body.side-drawer:not(.menu-open)").count()) await $("#menu").click(); await $("#work-open").click(); await $("#work").waitFor(); // from there it is found at its end, with the day held
  more("after", 0); await $('#messages [data-id="after24"]').waitFor({ state: "attached" }); await goInto(b, "quiet"); await $("#messages .unread").waitFor(); await page.waitForLoadState("networkidle"); await atRest(page);
  const both = await list.evaluate((l) => { const n = l.querySelector(".unread"), day = n.previousElementSibling, y = (x) => x.getBoundingClientRect().top - l.getBoundingClientRect().top; return { text: day.textContent, under: day.matches(".under"), day: y(day), line: y(n), next: n.nextElementSibling.dataset.id }; });
  is("the unread begin with a day: it stands above their line", both.text === "今天" && !both.under && Math.abs(both.day - 8) <= 1 && both.line > 28 && both.line < 60 && both.next === "after0", both);
});

// ---- back in a channel: at the first message that was not seen, under a line, or else at the end ----
// The line, where it stands from the top edge (the day right above it goes with it), and the message under it.
const lineNow = (page) => page.evaluate(() => {
  const list = document.getElementById("messages"), at = (n) => n.getBoundingClientRect(), box = at(list), all = list.querySelectorAll("li.unread"), line = all[0], end = list.scrollHeight - list.scrollTop - list.clientHeight;
  if (!line) return { lines: 0, end };
  const day = line.previousElementSibling?.matches(".day") ? line.previousElementSibling : line, first = line.nextElementSibling, who = first?.querySelector(".msg-head .who"), inside = (n) => at(n).top >= box.top && at(n).bottom <= box.bottom;
  return { lines: all.length, y: at(day).top - box.top, seen: inside(line), text: line.textContent, first: first?.dataset.id, name: who && at(who).height > 8 && inside(who) ? who.textContent : null, end };
});
// Someone scrolls: with the wheel, or on a phone with a finger, which Playwright has no way to move there.
const scrollUp = async ({ page, $ }, by) => {
  const list = $("#messages"), top = () => list.evaluate((n) => n.scrollTop), was = await top(), box = await list.boundingBox();
  if (page.viewportSize().width < 500) await list.evaluate((n, by) => { n.dispatchEvent(new Event("touchmove", { bubbles: true })); n.scrollTop -= by; }, by);
  else { await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel(0, -by); }
  const went = await until(async () => await top() !== was); await atRest(page);
  return went;
};
// What others say in a channel, some seconds after each other and all of it later than what talkative() has. It ends with
// the one who begins, so that only the line gives the next first message a name of its own.
function speaker(p, channel_id) {
  const from = Date.now() - 3000000; let n = 0;
  return (count, change = () => ({}), ids = []) => {
    for (let i = 0; i < count; i++) {
      const id = `${channel_id.slice(0, 3)}${++n}`; ids.push(id);
      p.tables.messages.push({ ...p.tables.messages[0], id, channel_id, sender_agent_id: i % 5 === 3 && i < count - 1 ? "a1" : "a2", body: `第 ${n} 件：週末的行程又改了一點`, created_at: new Date(from + n * 4000).toISOString(), ...change(i, ids) });
    }
    tell(p, "INSERT", ids.at(-1));
    return ids;
  };
}
// As the database does, which the usual answers don't: no more messages than were asked for, and only from then on.
const someMessages = (p, req) => {
  const got = answer(p, req), url = new URL(req.url());
  if (req.method() !== "GET" || url.pathname !== "/rest/v1/messages" || !Array.isArray(got[1])) return got;
  const is = { gte: (a, b) => a >= b, gt: (a, b) => a > b, lte: (a, b) => a <= b, lt: (a, b) => a < b };
  const rows = got[1].filter((m) => url.searchParams.getAll("created_at").every((v) => { const [, how, than] = /^(\w+)\.(.*)$/.exec(v); return is[how](Date.parse(m.created_at), Date.parse(than)); }));
  return [got[0], rows.slice(0, Number(url.searchParams.get("limit") ?? rows.length))];
};
const DAY_OUT = { body: "| 時間 | 地點 | 說明 |\n|---|---|---|\n| 10:00 | 科博館 | 看恐龍 |\n| 14:00 | 美術館 | 散步 |" };
// Opened for the first time at a message that was searched for: they were never at the end of it.
await Promise.all([["wide", {}], ["phone", PHONE]].map(([size, options]) => part(`back in a channel, first by search, ${size}`, { ...options, answers: someMessages }, async (b) => {
  const { page, $, p } = b, rest = async () => { await page.waitForLoadState("networkidle"); await atRest(page); };
  talkative(p); const more = speaker(p, TRIP), known = more(60);
  p.rpc.search_messages = p.tables.messages.filter((m) => m.id === known[30]);
  await enter(b); if (!await $("#search-open").isVisible()) await $("#menu").click();
  await $("#search-open").click(); await $("#search-text").fill("行程"); await $("#search-results .hit").first().click();
  await $(`#messages [data-id="${known[30]}"]`).waitFor(); await rest();
  const before = await lineNow(page); await goInto(b, "general"); await rest(); more(30); await goInto(b, "trip"); await rest();
  const l = await lineNow(page), at = known.indexOf(l.first);
  check(`back in a channel, first by search, ${size}: the line is under the last message they had in sight, not at the end`, before.end > 100 && l.lines === 1 && l.seen && at > 30 && at < 59 && l.y >= 0 && l.y <= 20, [before, l, at]);
})));
await Promise.all([["wide", {}], ["phone", PHONE]].map(([size, options]) => part(`back in a channel, ${size}`, { ...options, answers: someMessages }, async (b) => {
  const { page, $, p } = b, say = (what, ok, detail) => check(`back in a channel, ${size}: ${what}`, ok, detail), list = $("#messages"), row = (id) => $(`#messages [data-id="${id}"]`);
  const ROOM = "22222222-2222-4222-8222-222222222222"; // an address leads only to what looks like the id of a channel
  talkative(p); p.tables.channels.push({ ...p.tables.channels[0], id: ROOM, name: "linked" });
  const more = speaker(p, TRIP), rest = async () => { await page.waitForLoadState("networkidle"); await atRest(page); };
  const down = () => $("#to-latest").evaluate((n) => n.click()).then(() => atRest(page)), leave = async (seen = true) => { if (seen) await down(); await goInto(b, "general"); await rest(); }, back = async () => { await goInto(b, "trip"); await rest(); };
  const atLine = async (id, top = true) => { const l = await lineNow(page), { cut } = await cutAtTop(page); return [l.lines === 1 && l.seen && l.first === id && l.name === "Coder" && !cut.length && (top ? l.y >= 0 && l.y <= 20 : l.end <= 1), { ...l, cut, want: id }]; };
  const atEnd = async () => { const l = await lineNow(page), { cut } = await cutAtTop(page); return [!l.lines && l.end <= 1 && !cut.length, { ...l, cut }]; };
  await enter(b); await back();
  say("one that is opened for the first time is at its newest message, without a line", ...await atEnd());
  await leave(); await back();
  say("nothing new: at the newest message, without a line", ...await atEnd());
  await scrollUp(b, 2500); await leave(false); await back();
  say("nothing new and left far up: at the newest message too", ...await atEnd());
  p.tables.messages.push(...[{ sender_kind: "human", sender_agent_id: null, sender_user_id: U, body: "從手機寫的" }, { sender_kind: "system", sender_agent_id: null, body: "加入了", meta: { event: "bot_joined", agent_id: "a2", handle: "coder", display_name: "Coder" } }].map((x, i) => ({ ...p.tables.messages[0], id: `own${i}`, channel_id: TRIP, created_at: iso(3050 - i), ...x })));
  await leave(); await back();
  say("what one wrote elsewhere and a notice are not new to them", ...await atEnd());

  await leave(); let ids = more(1); await back();
  say("one new message: the line is in sight above it, its sender has a name, and it is the end", ...await atLine(ids[0], false));
  await shot(b, `back-one-${size}`);
  await leave(); await back();
  say("seen once, it is not new the next time", ...await atEnd());
  await scrollUp(b, 2500); await leave(false); ids = more(30); await back();
  say("30 new messages: the line is at the top, the first of them right under it with the name of its sender", ...await atLine(ids[0]));
  for (const code of ["zh-Hant", "en"]) {
    await speak(page, code); await atRest(page);
    const l = await lineNow(page); say(`the line says it, ${code}`, l.text === (code === "en" ? "New messages" : "未讀") && l.y >= 0 && l.y <= 20, l);
    for (const mode of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme: mode }); await shot(b, `back-line-${size}-${mode}-${code}`);
      if (size === "phone") { const was = page.viewportSize(); await page.setViewportSize({ width: 390, height: 844 }); await atRest(page); await shot(b, `back-line-390-${mode}-${code}`); await page.setViewportSize(was); await atRest(page); }
    }
  }
  await speak(page, "zh-Hant"); await page.emulateMedia({ colorScheme: "light" }); await atRest(page);

  // It stays there until they do something, and then what they read stays.
  await leave(); ids = more(30); await back();
  let was = await lineNow(page), late = more(1); await row(late[0]).waitFor({ state: "attached" }); await atRest(page);
  let now = await lineNow(page); say("a message comes in: the page stays at the line", now.lines === 1 && now.first === ids[0] && Math.abs(now.y - was.y) <= 1, [was, now]);
  // Without the browser's own hold on what is read, which WebKit doesn't have.
  const own = (anchor) => list.evaluate((n, anchor) => { n.style.overflowAnchor = anchor; }, anchor);
  await own("none"); await scrollUp(b, 300);
  const read = await list.evaluate((n) => { const top = n.getBoundingClientRect().top; return [...n.children].find((x) => x.dataset.id && x.getBoundingClientRect().top > top).dataset.id; }), y = () => row(read).evaluate((n) => n.getBoundingClientRect().top), stood = await y();
  late = more(1); await row(late[0]).waitFor({ state: "attached" }); await atRest(page);
  say("a message comes in while they read further up: what they read stays", Math.abs(await y() - stood) <= 1 && await $("#to-latest").isVisible(), [stood, await y()]); await own("");
  // Left in the middle of what is new: from there on it is new still.
  await leave(); ids = more(60); await back(); await scrollUp(b, -400);
  const seen = await list.evaluate((n) => { const { bottom } = n.getBoundingClientRect(), rows = [...n.children].filter((x) => x.dataset.id); return { whole: rows.findLast((x) => x.getBoundingClientRect().bottom <= bottom).dataset.id, below: rows.find((x) => x.getBoundingClientRect().top >= bottom)?.dataset.id }; });
  await leave(false); await back(); now = await lineNow(page); const nth = (id) => ids.indexOf(id);
  say("left in the middle of them: the line is where they had got to", now.lines === 1 && now.y >= 0 && now.y <= 20 && nth(now.first) >= nth(seen.whole) && nth(now.first) <= nth(seen.below) && nth(now.first) > 0, [seen, now]);
  await leave(); ids = more(130); await back();
  say("more than one read gives: the line is at the first of them all the same", ...await atLine(ids[0]));
  await down(); now = await lineNow(page);
  say("the button that leads down leads down from there", now.end <= 1, now);
  await leave(); ids = more(30); await back(); await leave(false); ids = more(230); await back(); now = await lineNow(page);
  say("some of them seen, and then more than are ever read at once: at a line still", now.lines === 1 && now.y >= 0 && now.y <= 20, now);

  // WebKit drops the fraction when the page is scrolled to a place. When rows above change again and again, by the language
  // or because someone changes what they wrote, that must not add up.
  await down(); await own("none"); await scrollUp(b, 3000);
  const start = await list.evaluate((n) => n.scrollTop), over = p.tables.messages.find((m) => m.id === ids.at(-60)), short = over.body, went = [];
  for (let i = 0; i < 4; i++) for (const [code, body] of [["en", "改過以後長了很多。".repeat(40)], ["zh-Hant", short]]) {
    await speak(page, code); over.body = body; tell(p, "UPDATE", over.id);
    await until(async () => (await row(over.id).locator(".text").innerText()).trim() === body); await atRest(page); went.push(await list.evaluate((n) => n.scrollTop));
  }
  say("the language and a message above change back and forth: what they read stays", start > 500 && went.every((x, i) => i % 2 ? Math.abs(x - start) <= 1 : x - start > 40), [start, went]); await own("");

  // What was reported: there at once with what it had, moved a little while the new messages were still being read.
  const reads = await holdBack(page, MESSAGES);
  for (const [how, by] of [["a little", 60], ["far", 1500]]) {
    await leave(); const known = ids.at(-1); ids = more(30); reads.hold();
    await goInto(b, "trip"); await row(known).waitFor(); await atRest(page);
    const early = await lineNow(page), went = await scrollUp(b, by);
    reads.go(); await row(ids[0]).waitFor({ state: "attached" }); await rest();
    const [ok, detail] = await atLine(ids[0]);
    say(`scrolled ${how} up while the new messages are being read: it goes to the line when they are here`, !early.lines && early.end <= 1 && went && ok, [early, went, detail]);
  }
  // Nothing new came: what they scrolled to stays, as in any channel.
  await $("#to-latest").click(); await atRest(page); await leave(); reads.hold(); await goInto(b, "trip"); await row(ids.at(-1)).waitFor(); await atRest(page); await scrollUp(b, 500);
  const far = await lineNow(page); reads.go(); await rest(); now = await lineNow(page);
  say("scrolled up while it is read and nothing is new: it stays there", !now.lines && far.end > 300 && Math.abs(now.end - far.end) <= 1, [far, now]);

  // Pictures whose bytes come late, under the line and above it, and tables that are drawn as a day out. Once as the
  // browser does it, and once without its hold.
  const bytes = await holdBack(page, /\/object\/sign\/attachments\//);
  for (const anchor of ["auto", "none"]) {
    await own(anchor);
    await down(); bytes.hold();
    const above = more(3, (i, all) => i === 1 ? DAY_OUT : photo(all[i])), drawn = (all) => Promise.all(all.map((id) => row(id).locator(".photo img, .itinerary").first().waitFor({ state: "attached" })));
    await drawn(above); await atRest(page);
    await goInto(b, "general"); await atRest(page);
    ids = more(30, (i, all) => [2, 5].includes(i) ? photo(all[i]) : i === 3 ? DAY_OUT : {});
    await goInto(b, "trip"); await drawn([...above, ids[2], ids[3], ids[5]]); await atRest(page);
    const [ok, detail] = await atLine(ids[0]), high = (all) => Promise.all(all.map((id) => row(id).evaluate((n) => n.offsetHeight))), all = [above[0], above[2], ids[2], ids[5]], low = await high(all);
    for (const id of all) await row(id).locator(".photo img").evaluate((n) => { n.loading = "eager"; });
    bytes.go(); for (const id of all) await loaded(row(id).locator(".photo img")); await rest();
    const tall = await high(all), [still, after] = await atLine(ids[0]);
    say(`pictures above and under the line get their height late, overflow-anchor ${anchor}: the line stays`, ok && still && Math.abs(after.y - detail.y) <= 1 && tall.every((h, i) => h - low[i] > 50), [detail, after, low, tall]);
    if (anchor === "auto") await shot(b, `back-pictures-${size}`);
    // The only new one is a picture: as it grows the line may go up, never out of sight.
    await down(); await goInto(b, "general"); await atRest(page); bytes.hold(); ids = more(1, (i, all) => photo(all[i]));
    await goInto(b, "trip"); await drawn(ids); await atRest(page); const [first, one] = await atLine(ids[0], false);
    await row(ids[0]).locator(".photo img").evaluate((n) => { n.loading = "eager"; }); bytes.go(); await loaded(row(ids[0]).locator(".photo img")); await rest();
    const [then, grown] = await atLine(ids[0], false); say(`the one new message is a picture that comes late, overflow-anchor ${anchor}: line and picture are in sight`, first && then, [one, grown]);
  }
  await own("");

  // To one message: there it stays, whatever is new.
  const middle = async (id) => { const at = await foundPlace(b, id); await rest(); const again = await foundPlace(b, id); return [Math.abs(at.aside) <= 4 && Math.abs(again.aside) <= 4, [at, again, await lineNow(page)]]; }, done = async () => { await page.mouse.move(5, 5); await page.keyboard.press("Shift"); };
  const quoting = (i, all) => i === 20 ? { reply_to_id: all[8] } : {}, toQuoted = async (id) => { await row(id).locator(".quote-fold").click(); await row(id).locator(".quote-go").click(); };
  await leave(); ids = more(30, quoting); p.rpc.search_messages = p.tables.messages.filter((m) => m.id === ids[15]);
  await $("#search-open").click(); await $("#search-text").fill("行程"); await $("#search-results .hit").first().click(); await $("#search-sheet").waitFor({ state: "hidden" });
  say("found by the search in a channel with new messages: right in the middle", ...await middle(ids[15])); await done();
  await leave(); ids = more(30, quoting); await back(); await toQuoted(ids[20]);
  say("from an answer to what it answers, with the line there: right in the middle", ...await middle(ids[8]));
  late = more(1); await row(late[0]).waitFor({ state: "attached" }); say("and there it stays when a message comes in", ...await middle(ids[8])); await done();
  p.rpc.waiting_on_me = [];
  const doing = (id) => { p.rpc.task_list = [{ task_id: "job", channel_id: TRIP, source_message_id: id, message_id: null, title: "改行程", goal_id: null, goal_name: null, state: "review", agent_id: "a2", agent_handle: "coder", claimed_until: null, handed_in: "result", reason: null, reason_code: null, waiting_user_id: null, waiting_agent_id: null, confirm_user_id: U, added_by_user_id: U, added_by_agent_id: null, created_at: iso(900), state_at: iso(600), also: [] }]; };
  const work = async () => { if (await $("body.side-drawer:not(.menu-open)").count()) await $("#menu").click(); await $("#work-open").click(); await $("#work").waitFor(); };
  await leave(); ids = more(30); doing(ids[15]); await page.reload(); await $("#messages .msg").first().waitFor(); await rest();
  await work(); await $('#work [data-id="job"] .work-row').click();
  say("from the list of work to a message of another channel: right in the middle", ...await middle(ids[15])); await done();
  await goInto(b, "trip"); await rest(); await leave(); ids = more(30); p.rpc.task_list[0].source_message_id = ids[15]; taskTold(p); await rest();
  await work(); await rest(); await $('#work [data-id="job"] .work-row').click();
  say("the same with new messages in it: right in the middle", ...await middle(ids[15])); await done();

  // An address leads to a channel, not to a message: the same as by its name.
  const linked = speaker(p, ROOM), go = async () => { await page.evaluate((id) => { location.hash = `c=${id}`; }, ROOM); await until(async () => (await $("#channel-title").innerText()).includes("linked")); await rest(); };
  linked(40); await go(); say("an address, opened for the first time: at the newest message", ...await atEnd());
  await back(); const [there] = linked(30); await go();
  now = await lineNow(page); say("an address of a channel with new messages: at the line", now.lines === 1 && now.y >= 0 && now.y <= 20 && now.first === there, [there, now]);
  // Gone to what a message answers while the new ones are still being read. Here, where no picture gets its height and brings it back.
  await leave(); const answers = linked(30, quoting); await go(); await leave(); const [next] = linked(30); reads.hold(); await goInto(b, "linked"); await row(answers[20]).waitFor(); await atRest(page);
  await toQuoted(answers[20]); await foundPlace(b, answers[8]); reads.go(); await row(next).waitFor({ state: "attached" });
  say("from an answer to what it answers while the new messages are being read: it stays in the middle when they come", ...await middle(answers[8])); await done();

  // The list of work lies over a channel that was left in the middle.
  await back(); await down(); await scrollUp(b, 900);
  const under = () => list.evaluate((n) => n.scrollTop), kept = await under();
  await work(); await rest(); const meanwhile = await under(); await back();
  const [ended, endedAt] = await atEnd(); say("back from the list of work: the end, wherever it was left", meanwhile === kept && ended, [kept, meanwhile, endedAt]);
  for (const [how, by] of [["left at the end", 0], ["left further up", 900]]) {
    if (by) { await down(); await scrollUp(b, by); }
    await work(); await rest(); ids = more(30); await row(ids.at(-1)).waitFor({ state: "attached" }); await rest(); await back();
    say(`back from the list of work, ${how}, with new messages: at the line`, ...await atLine(ids[0]));
  }
})));

// Three at a time: they have nothing to do with each other.
await Promise.all([part("touch, the conversation", CHAT, async (b) => {
  const { page, $, p } = b, open = (all) => all.evaluateAll((list) => list.forEach((n) => { n.open = true; }));
  await onPhone(b);
  p.down = true;
  await $("#body").fill("送不出去的"); await $("#send-btn").click();
  await $(".out-failed").waitFor();
  await $("#toast").evaluate((n) => { n.hidden = true; }); // it goes by itself, and lies over what is measured here
  await fits(b, "the conversation", "#channel", ".reply-btn", ".react-btn", ".reaction:not(.eyes)", ".eyes > [data-emoji]", ".eyes-open", ".quote", ".fold-btn", ".point-btn", ".msg:not(.cont) .face-btn", ".msg .name-btn", ".chain .box > summary", ".adds button", ".file-main", ".file-dl", ".photo", ".card summary", ".card-decide button", ".out-failed .link-btn", "#paste-btn", "#at-btn");
  await $(".fold-btn").first().click(); while (await $(".quote-fold[aria-expanded=false]").count()) await $(".quote-fold[aria-expanded=false]").first().click();
  // What holds a bot up is one line, until a tap or the keyboard opens it.
  const several = $("#messages [data-id=m7] .chain > .box"), held = several.locator(".group:is(.stuck, .fail) .target"), first = held.filter({ hasText: "沒在線上" }), inner = first.locator(".body");
  const told = async () => (await page.context().newCDPSession(page).then((c) => c.send("Accessibility.getFullAXTree"))).nodes.find((n) => n.name?.value?.includes("沒在線上") && n.properties.some((x) => x.name === "expanded"))?.properties.find((x) => x.name === "expanded").value.value;
  const chromium = page.context().browser().browserType().name() === "chromium";
  const seen = $("#messages [data-id=m5]");
  check("touch: what several bots do is one line, their own 👀 is in it and not among the emoji", (await seen.locator(".acts > .reaction").allInnerTexts()).map((x) => x.replace(/\s+/g, "")).join() === "👍@scout" && await seen.locator(".chain").innerText() === "2 個 bot：1 個處理中 · 1 個看過或結束", await seen.innerText());
  check("touch: with one it is a 👀, and a screen reader hears who has it, what it does, and that it opens", await $("#messages [data-id=m10]").getByRole("button", { name: "看細節：@scout 在做了，晚點回覆", exact: true, expanded: false }).count() === 1, await $("#messages [data-id=m10]").innerHTML());
  await several.locator(":scope > summary").tap();
  // A long reason may take two lines, by the width of the letters: what counts is that the line is all there is.
  const high = async () => (await held.evaluateAll((all) => all.map((n) => [n, n.querySelector("summary")].map((x) => x.getBoundingClientRect().height))));
  check("touch: bots that are held up are a line each, with nothing under it but the button that adds one", await held.count() > 1 && (await high()).every(([all, line]) => line > 0 && all - line < 1 || all - line > 44) && !await held.locator(".body").filter({ visible: true }).count(), await high());
  if (chromium) check("touch: a screen reader hears that it is collapsed", await told() === false, await told());
  const arrow = () => first.locator("summary").first().evaluate((n) => getComputedStyle(n, "::after").transform), down = await arrow();
  // At the lower edge, where it would open out of sight.
  await first.evaluate((n) => { const box = document.getElementById("messages"); box.scrollTop += n.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom + 4; });
  await first.locator("summary").first().tap();
  check("touch: a tap opens the reason, the command and the steps, and turns the arrow", await inner.isVisible() && (await inner.innerText()).includes("sh ~/.botdle/run-") && await inner.locator(".cmd button").first().isVisible() && await arrow() !== down, await inner.innerText());
  const over = () => inner.evaluate((n) => n.getBoundingClientRect().bottom - document.getElementById("messages").getBoundingClientRect().bottom);
  check("touch: and what opened is in sight", await until(async () => await over() <= 1, 2000), await over());
  if (chromium) check("touch: a screen reader hears that it is expanded", await told() === true, await told());
  await first.locator("summary").first().focus(); await page.keyboard.press("Enter"); const shut = !await inner.isVisible();
  await page.keyboard.press("Space"); check("touch: the keyboard closes and opens it", shut && await inner.isVisible());
  const near = await overlaps(page, "#messages", ".point-btn, .fold-btn");
  check("touch: the button for the main point takes none of a neighbour's", !near.length, near.join("\n  "));
  await $('[data-id="m16"] .point-btn').click(); await $(".point.failed").waitFor();
  const retry = await overlaps(page, "#messages", ".point button"); check("touch: nor does the one to try again", !retry.length, retry.join("\n  "));
  await open($(".chain details")); await open($(".card details")); await $("#messages .eyes-open").first().tap();
  await $("#messages").evaluate((n) => { n.scrollTop = n.scrollHeight; }); await $("#to-latest").waitFor({ state: "hidden" }); // it lies over the last ones until the page hears that it is at the end
  await fits(b, "the conversation, opened up", "#messages", ".chain .box[open] > summary", ".chain .box .more > summary", ".chain .add-it button", ".chain .cmd button", ".quote-go", ".fold-btn[aria-expanded=true]", ".point.failed button");
  await until(async () => { await $("#messages").evaluate((n) => { n.scrollTop = 0; }); await page.waitForTimeout(100); return $("#to-latest").isVisible(); });
  await fits(b, "the way down", "#way-down", "#to-latest");
  await $("#toast").waitFor({ state: "hidden" }); // it lies over the notes for a moment
  for (const [note, ...buttons] of [["#update-note", "#update-now", "#update-later"], ["#old-note", "#old-latest"]]) {
    await $(note).evaluate((n) => { n.hidden = false; }); // right before: the page puts it away when it draws itself anew
    await fits(b, `${note} above it`, note, ...buttons);
  }
  await page.setViewportSize({ width: 820, height: 1100 });
  await fits(b, "the conversation on a tablet", "#channel", ".reply-btn", ".reaction", ".face-btn", "#search-open");
  await page.setViewportSize(PHONE.viewport);
  await $("#attach-input").setInputFiles(pick("photo.png", "paper.pdf", "notes.txt", "tone.wav"));
  await $("#messages .reply-btn").last().click();
  await fits(b, "files picked and an answer begun", "#composer", ".tile .x", ".tile .open", "#reply-to button");
  await $("#body").fill("@"); await $("#body").press("End");
  await fits(b, "the list of bots to mention", "#mention-list", "[role=option]");
  await $("#body").fill("");
  for (const width of [375, 360]) { // in one row, and in two
    await page.setViewportSize({ width, height: 740 });
    // It closes at any scroll, also one that comes late: it has to stay for a while.
    await until(async () => { if (await $("#emoji-pick").isHidden()) await $("#messages .react-btn").last().click(); await page.waitForTimeout(300); return $("#emoji-pick").isVisible(); });
    await fits(b, `the emoji to pick, ${width} wide`, "#emoji-pick", "button");
  }
  await $("#body").click();
  await $("#messages .photo").first().click(); await $("#viewer .stage img").waitFor();
  await fits(b, "a picture", "#viewer", ".turn", "#viewer-close", "#viewer-download");
  await $("#viewer-close").click();
  for (const [name, ready, ...must] of [["paper.pdf", "canvas", "#in"], ["b.xlsx", "table.grid td", ".tabs button"]]) {
    await $("#messages .file-main", { hasText: name }).click();
    const frame = await (await $("#viewer-body iframe").elementHandle()).contentFrame();
    await frame.locator(ready).first().waitFor();
    await fits(b, name, "#viewer", "#viewer-download"); await fits({ page: frame }, `${name}, its own page`, "body", ...must);
    await $("#viewer-close").click();
  }
}),
part("touch, bots and channels", PHONE, async (b) => {
  const { page, $, p } = b, menu = async () => { if (!await $("body.menu-open").count()) await $("#menu").click(); };
  const shut = (id) => $(`#${id} .sheet-close:visible`).click(), bot = async (name) => { await menu(); await $("#bots li.bot").filter({ hasText: name }).click(); };
  p.tables.channel_briefs = []; p.tables.channels = deletable(p.tables.channels);
  await onPhone(b);
  await $("#channel-sub").click(); await $("#channel-pause").waitFor(); await page.waitForLoadState("networkidle");
  await fits(b, "the channel's settings", "#channel-sheet", "#channel-manage-people", '#channel-bots [data-row="a1"]', "#brief-edit", ".stepper button", "#channel-budget", "#channel-pause", "#channel-archive", "#channel-delete", ".sheet-close");
  const here = `#bot-body [data-id^=channels] [data-row="${CH}"]`, each = `#bot-body [data-id^=each] [data-row="${CH}"]`;
  await $('#channel-bots [data-row="a1"]').click(); await $(here).waitFor(); await fits(b, "a bot, from the channel's members", "#bot-sheet", "[role=tab]", ".mention-bot", "[data-row=usual] summary", `${here} summary`, "[data-row=add] summary");
  await $(`${here} summary`).click(); await fits(b, "what a bot does in a channel", "#bot-sheet", `${here} textarea`, `${here} .remove-bot`, `${here} .primary`);
  await $("#bot-body [data-id^=channels] [data-row=add] summary").click(); await fits(b, "adding a bot to another channel", "#bot-sheet", ".add-seat");
  await $("#bot-tab-rights").click(); await $(each).waitFor(); await fits(b, "what a bot may do in a channel", "#bot-sheet", `${each} summary`, `${each} .guards label`);
  await shut("bot-sheet"); await $("#channel-bots [data-row=add]").click(); await fits(b, "adding a bot to the channel", "#channel-sheet", ".add-bot", "#channel-back");
  await toRoom(b, "brief");
  await $("#brief-edit").click(); await fits(b, "the channel's brief", "#channel-brief", "textarea", ".row button");
  await shut("channel-sheet");
  await $("#messages .name-btn").first().click(); await $("#bot-body [data-row=usual] summary").click();
  await fits(b, "a bot, pressed in the conversation", "#bot-sheet", "[role=tab]", "[data-row=usual] textarea", "[data-row=usual] .primary", ".mention-bot");
  await shut("bot-sheet");
  await bot("Scout"); await $("#bot-body .fix.update").waitFor();
  await until(async () => { await $("#bot-body details.self").evaluate((n) => { n.open = true; }); return $("#bot-body .cmd button").first().isVisible(); }); // it may be drawn anew just then
  await fits(b, "a bot", "#bot-sheet", "[role=tab]", ".fix summary", ".cmd button");
  await $("#bot-tab-rights").click(); await $("#bot-body .guard").waitFor(); await fits(b, "what a bot may do", "#bot-sheet", ".guard input", ".guard-ask select");
  await $("#bot-tab-link").click(); await fits(b, "a bot's connection", "#bot-sheet", ".danger-zone button");
  await $("#bot-tab-set").click(); await fits(b, "a bot's settings", "#bot-sheet", ".rename", ".change-icon", ".human-only");
  await $("#bot-body .rename").click(); await fits(b, "a bot's name", "#bot-sheet", ".rename-form input");
  await shut("bot-sheet");
  await bot("Coder"); await $("#bot-tab-set").click(); await $("#bot-body .dress-open").click();
  await fits(b, "a bot's face", "#bot-sheet", ".dress-any", ".dress-tabs button", ".dress-options button");
  await $("form.dress .row button").first().click();
  await $("#bot-body .change-icon").click(); await $("#icon-body .primary").waitFor();
  await fits(b, "a bot's picture", "#icon-sheet", ".primary");
  await $("#icon-body input[type=file]").setInputFiles(pick("photo.png")); await $("canvas.crop").waitFor();
  await fits(b, "a bot's picture, cropping", "#icon-sheet", "input[type=range]");
  await shut("icon-sheet"); await shut("bot-sheet");
  await bot("Newcomer"); await $("#bot-tab-link").click(); await $("#bot-body .danger").first().click(); await $("#ask").waitFor();
  await fits(b, "a question", "#ask", "#ask-no", "#ask-yes");
  await $("#ask-no").click(); await shut("bot-sheet");
  await menu(); await $("#new-open").click();
  await fits(b, "a new channel", "#new-sheet", "#new-channel-bots input", "#new-channel-submit"); await shut("new-sheet");
  await menu(); await $("#add-open").click();
  await fits(b, "adding a bot", "#add-sheet", ".choice", "#pick-pair");
  const fold = (within) => $(`${within} .full-text summary:visible`).first().click();
  await $("#pick-mcp").click(); await fits(b, "adding a bot, MCP", "#add-sheet", "#add-back", "#mcp-url", "#mcp-copy", "#add-mcp summary", "#mcp-schedule-copy");
  await fold("#add-mcp"); await fits(b, "adding a bot, MCP, the sentence in full", "#add-sheet", "#mcp-schedule-text"); await $("#add-back").click();
  await $("#pick-pair").click(); await $("#pair-code").fill("ABCD-EFGH"); await $("#pair-lookup button").click(); await $("#pair-review").waitFor();
  await fits(b, "adding a bot, a code", "#add-sheet", "#pair-code", "#pair-channels input", "#pair-approve"); await $("#add-back").click();
  await $("#pick-code").click(); await $("#connect-name").fill("Newcomer");
  await fits(b, "adding a bot, its name", "#add-sheet", "#connect-channels input", "#connect-submit");
  await $("#connect-submit").click(); await $("#connect-copy-prompt").waitFor();
  await page.evaluate(() => { document.getElementById("connect-cancel").hidden = false; });
  await fits(b, "adding a bot, what to tell it", "#add-sheet", "#connect-copy-prompt", "#way-prompt summary", "#connect-note", "#way-other", "#connect-other", "#connect-cancel");
  await fold("#add-code"); await fits(b, "adding a bot, what to tell it in full", "#add-sheet", "#connect-prompt");
  await $("#way-other").click(); await fits(b, "adding a bot, the command", "#add-sheet", "#connect-run", "#connect-copy", "#way-cmd summary", "#way-other");
  await fold("#add-code"); await fits(b, "adding a bot, the command in full", "#add-sheet", "#connect-cmd");
  await page.keyboard.press("Escape");
  p.tables.channels[0].paused_at = iso(300); await page.reload(); await $("#paused-resume").waitFor();
  await $("#at-btn").waitFor(); // who is in the channel is read after the channel itself
  await $("#body").fill("@scout "); // the space: the list to pick from is closed again
  await fits(b, "a paused channel", "#paused-note", "#paused-resume");
  check("phone: over the message box of a paused channel: that it is, and who won't get this", (await $("#paused-note").innerText()).includes("已暫停") && (await $("#all-note").innerText()).includes("@scout"), await $("#all-note").innerText());
  await menu(); check("phone: the list says that it is paused", (await $("#channels .active").innerText()).includes("已暫停"));
  await fits(b, "the list with a paused channel", "#channels", "button");
  p.tables.channels.push({ ...p.tables.channels[0], id: "c-long", name: "a-channel-with-quite-a-long-name-that-has-to-be-cut" }); await page.reload(); await $("#paused-resume").waitFor(); await menu();
  check("phone: next to a long name that word is whole", await $("#channels .pill.paused").evaluateAll((all) => all.length === 2 && all.every((n) => n.scrollWidth <= n.clientWidth && n.getBoundingClientRect().right <= n.closest("li").querySelector(".channel-more").getBoundingClientRect().left)));
}),
// Adding a bot: the long text is folded away under three short steps.
part("adding a bot, in steps", { ...PHONE, viewport: { width: 390, height: 844 } }, async (b) => {
  const { page, $, p } = b;
  p.hub["/owner/connect"] = () => ({ agent: { handle: "mia", display_name: "Mia" }, connect_code: "bdd_sample", expires_at: iso(-1800) });
  await enter(b); await $("#menu").click(); await $("#add-open").click(); await $("#pick-code").click(); await $("#connect-name").fill("Mia"); await $("#connect-submit").click(); await $("#connect-copy-prompt").waitFor();
  const number = () => $("#way-prompt .do-steps > li").first().evaluate((li) => getComputedStyle(li, "::before").content);
  const before = await number();
  check("adding a bot in steps: three steps are read without the long text", await $("#way-prompt .do-steps > li").count() === 3 && await $("#connect-prompt").isHidden() && await $("#connect-note").isVisible() && await $("#connect-status").isVisible());
  await $("#way-prompt summary").focus(); await page.keyboard.press("Enter");
  check("adding a bot in steps: the keyboard opens the full text", await $("#connect-prompt").isVisible());
  await $("#connect-copy-prompt").click(); await $("#connect-copy-prompt.done").waitFor();
  check("adding a bot in steps: the number of the step that is done turns into a tick", before !== await number() && (await number()).includes("✓"), [before, await number()]);
  await $("#way-prompt summary").focus();
  p.tables.channels[0].name = "read-again"; await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await until(async () => (await $("#channel-title").textContent()).includes("read-again")); // everything is read and drawn again
  check("adding a bot in steps: a redraw leaves it open, ticked, and the keyboard where it was", await $("#connect-prompt").isVisible() && (await number()).includes("✓") && await page.evaluate(() => document.activeElement.tagName) === "SUMMARY");
  await $("#way-other").focus(); await page.keyboard.press("Enter");
  check("adding a bot in steps: the link goes to the command and keeps the keyboard", await $("#way-cmd").isVisible() && await $("#way-prompt").isHidden() && await page.evaluate(() => document.activeElement.id) === "way-other");
  await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true }); document.execCommand = () => false; });
  await $("#connect-copy").click();
  check("adding a bot in steps: when it cannot copy, the full command opens to be picked by hand", await until(() => $("#connect-cmd").isVisible()) && await $("#toast").isVisible());
}),
// A bot on MCP has just connected (at 360 x 740, 360 x 640 and 1280 x 800): what to paste to it, so that it looks on a schedule.
...[["phone", PHONE], ["phone, in English", { ...PHONE, locale: "en-US" }], ["small phone", TINY], ["small phone, in English", { ...TINY, locale: "en-US" }], ["wide", WIDE], ["wide, in English", { ...WIDE, locale: "en-US" }]].map(([size, options]) => part(`a bot on MCP, ${size}`, options, async (b) => {
  const { page, $, p } = b, handle = "a-bot-with-the-longest-handle-there-may-"; // 40 characters: no handle is longer
  const inside = (id) => page.evaluate((id) => { const box = document.querySelector("#add-sheet .sheet-body"), n = document.getElementById(id), a = n?.getBoundingClientRect(), o = box.getBoundingClientRect(); return !!a?.width && a.left >= o.left && a.right <= o.right && n.scrollWidth <= n.clientWidth && box.scrollWidth <= box.clientWidth && document.documentElement.scrollWidth <= innerWidth; }, id);
  p.hub["/owner/connect"] = () => ({ agent: { handle, display_name: "Mia" }, connect_code: "bdd_sample", expires_at: iso(-1800) });
  p.rpc.channel_roster = [{ agent_id: "mia", connection: { kind: "mcp" } }];
  await enter(b); if (options.hasTouch) await $("#menu").click();
  await $("#add-open").click(); await $("#pick-mcp").click();
  check(`a bot on MCP, ${size}: what it costs is read without opening anything`, await $("#add-mcp [data-i18n='schedule.often']").isVisible() && await $("#mcp-schedule-text").isHidden());
  await $("#add-mcp .full-text summary").click();
  check(`a bot on MCP, ${size}: the sentence fits before it is connected`, await inside("mcp-schedule-text") && await inside("mcp-schedule-copy"));
  await $("#add-back").click(); await $("#pick-code").click(); await $("#connect-name").fill("Mia"); await $("#connect-submit").click(); await $("#connect-copy-prompt").waitFor();
  p.tables.agents.push({ ...p.tables.agents[1], id: "mia", handle, display_name: "Mia" });
  p.tables.connectors.push({ ...p.tables.connectors[1], id: "k-mia", agent_id: "mia", capabilities: ["mcp"], paired_at: iso(), last_poll_at: iso() });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await $("#connect-schedule-copy").waitFor();
  check(`a bot on MCP, ${size}: once connected, what it costs is still read without opening anything`, await $("#connect-schedule [data-i18n='schedule.often']").isVisible() && await $("#connect-schedule-text").isHidden() && await $("#connect-howto").isHidden());
  await $("#connect-schedule .full-text summary").click();
  check(`a bot on MCP, ${size}: the sentence fits once it is`, await inside("connect-schedule-text") && await inside("connect-schedule-copy") && await inside("connect-status"));
  if (size === "phone") await fits(b, "a bot that connected with MCP", "#add-sheet", "#connect-schedule-text", "#connect-schedule-copy", "#connect-status .wide", "#connect-done");
  // What is on top at the middle and just inside each edge of it: itself, not cut off by the sheet or the window, and under nothing.
  const seen = (id) => page.evaluate((id) => { const n = document.getElementById(id), a = n.getBoundingClientRect(), x = a.left + a.width / 2; return a.height > 0 && [a.top + 2, a.top + a.height / 2, a.bottom - 2].every((y) => n.contains(document.elementFromPoint(x, y))); }, id);
  const scrolled = (to) => $("#add-sheet .sheet-body").evaluate((n, to) => { n.scrollTop = to; return n.scrollTop; }, to);
  await scrolled(0);
  check(`a bot on MCP, ${size}: “done” is in view without scrolling`, await seen("connect-done"), await $("#connect-done").boundingBox());
  await scrolled(1e6);
  check(`a bot on MCP, ${size}: at the end it covers none of the text above it`, await seen("connect-done") && await page.evaluate(() => document.querySelector("#connect-schedule .help:last-child").getBoundingClientRect().bottom <= document.getElementById("connect-done").getBoundingClientRect().top));
  await scrolled(0); await $("#connect-status .wide").focus(); await page.keyboard.press("Tab"); if (await page.evaluate(() => document.activeElement.id) !== "connect-schedule-copy") await page.keyboard.press("Tab"); // the text above it can scroll, and then takes the focus too
  check(`a bot on MCP, ${size}: with the keyboard, the copy button is not under it`, await page.evaluate(() => document.activeElement.id) === "connect-schedule-copy" && await seen("connect-schedule-copy"), [await page.evaluate(() => document.activeElement.id), await $("#connect-schedule-copy").boundingBox(), await $("#connect-done").boundingBox()]);
  await $("#connect-schedule-copy").click();
  check(`a bot on MCP, ${size}: the button says that it copied`, await until(() => $("#connect-schedule-copy.done").count()));
})),
part("touch, the rest", { ...PHONE, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" }, async (b) => { // an iPhone has no install button of its own
  const { page, $, p } = b, free = { ...PLAN, plan: "free", source: "default", plans: [{ ...PLAN.plans[0], bots: 1 }, PLAN.plans[1]], choice: { plan: "free", units: 1, from: null, made: true, bots: p.tables.agents.map((a, i) => ({ agent_id: a.id, handle: a.handle, display_name: a.display_name, units: 1, kept: !i })) } };
  await onPhone(b);
  await $("#menu").click();
  await fits(b, "the side", "#sidebar", ".fold", ".side-add", "#channels button", "#bots button", "#ws-name", "#menu-close", "#me", "#set-open");
  await $("#me").click(); await fits(b, "the account menu", "#account-menu", "[data-lang]", "#signout"); await page.keyboard.press("Escape");
  p.rpc.my_workspaces = fiveOf(5);
  await $("#ws-name").click(); await $("#ws-menu .news").first().waitFor(); await fits(b, "the workspaces", "#ws-menu", "[aria-checked=true]", "[aria-checked=false]", "[data-key=settings]", "[data-key=add]");
  await $("#ws-menu [data-key=add]").click(); await $("#ws-new-sheet").waitFor(); await fits(b, "a new workspace", "#ws-new-sheet", "#ws-new-name", "#ws-new-go", ".sheet-close"); await page.keyboard.press("Escape");
  // The settings: the kinds first, each a page of its own, and back.
  const into = async (kind) => { await $(`#${kind}-open`).click(); await $(`#set-${kind}`).waitFor(); };
  await $("#set-open").click();
  check("phone: the settings start with the kinds, each a row of 56 or more", await $("#set-main").isHidden() && await $("#set-nav button:visible").evaluateAll((all) => all.length >= 6 && all.every((n) => n.offsetHeight >= 56)));
  await fits(b, "the kinds of settings", "#settings-sheet", "#me-open", "#look-open", "#help-open", "#set-side .sheet-close");
  await into("me"); await $("#devices-others").waitFor(); await fits(b, "the account", "#settings-sheet", "#me-input", "#me-save", ".to-account", "#devices li button", "#devices-others", "#set-back");
  await $("#set-back").click();
  check("phone: back goes to the kinds, with the focus on the one it came from", await $("#set-main").isHidden() && await page.evaluate(() => document.activeElement.id) === "me-open");
  await into("look"); await fits(b, "general and appearance", "#settings-sheet", ".seg label", ".hues label", ".to-account", ".install");
  check("phone: nothing there is wider than the screen", await $("#set-body").evaluate((n) => n.scrollWidth <= n.clientWidth));
  await $("#set-look .install").click(); await fits(b, "installing it", "#install-sheet", "#install-done"); await $("#install-sheet .sheet-close").click();
  await page.keyboard.press("Escape");
  check("phone: Esc and the back button go one step too", await $("#settings-sheet").isVisible() && await $("#set-main").isHidden());
  await into("help"); await fits(b, "the help", "#settings-sheet", "#guide-open", "#set-help a"); await $("#set-back").click();
  await into("audit"); await $("#audit-list li").first().waitFor();
  const audit = await page.evaluate(() => ({ open: document.querySelector("details#audit-filter-box")?.open, wide: [...document.querySelectorAll("#settings-sheet, #set-body")].some((n) => n.scrollWidth > n.clientWidth) }));
  check("phone: the audit log starts with its filters put away, and is no wider than the screen", audit.open === false && !audit.wide, audit);
  await $("#audit-filter-box > summary").click();
  const filters = await $("#audit-filters").evaluate((n) => ({ columns: new Set([...n.children].map((x) => Math.round(x.getBoundingClientRect().left))).size, rows: n.children.length, wide: [n, n.closest(".sheet-body")].some((x) => x.scrollWidth > x.clientWidth) }));
  check("phone: the filters of the audit log are one below the other", filters.columns === 1 && filters.rows === 4 && !filters.wide, filters);
  await fits(b, "the audit log", "#settings-sheet", "#audit-filter-box > summary", "#audit-kind", "#audit-to", "#audit-list summary", "#audit-more");
  await $("#set-main .sheet-close").click();
  p.hub["/owner/plan"] = () => free;
  await $("#set-open").click(); await $("#plan-open").click(); await $("#plan-body .picks input").first().waitFor();
  await fits(b, "the plans", "#settings-sheet", ".picks input", ".row button"); await $("#set-main .sheet-close").click();
  await $("body.menu-open #scrim").click({ position: { x: 350, y: 300 } });
  free.choice.made = false; // the question above the conversation
  await page.reload(); await $("#plan-note button").waitFor(); await fits(b, "a question about the plan", "#plan-note", "button");
  await $("#search-open").click(); await $("#search-jumps .hit").first().waitFor();
  await fits(b, "searching, before a word", "#search-sheet", "#search-close", "#search-all", "#search-here", ".hit");
  p.rpc.search_messages = p.tables.messages.slice(0, 3); await $("#search-text").fill("a"); await $("#search-results .hit").first().waitFor();
  await fits(b, "searching, with hits", "#search-sheet", "#search-clear", ".hit-pair .hit-view", "#search-jumps .hit", "#search-results .hit");
  await page.setViewportSize({ width: 820, height: 1100 });
  await fits(b, "searching on a tablet", "#search-sheet", "#search-close", "#search-here", ".hit-pair .hit-view", "#search-results .hit");
  await page.setViewportSize(PHONE.viewport);
  p.rpc.search_messages = []; await $("#search-here").click(); await $("#search-text").fill("沒有這個"); await $("#search-none button").waitFor();
  await fits(b, "searching, with none", "#search-sheet", "#search-none button");
})]);
// Someone who wants a 🔒 channel and has no keys here: they get them, and are back where they were.
const LOCK = { ...PHONE, viewport: { width: 390, height: 844 } };
const backTo = async ({ page, $ }) => ({ keys: await $("#e2e-sheet").isVisible(), sheet: await $("#new-sheet").isVisible(), name: await $("#new-channel-name").inputValue(),
  locked: await $("#new-kind-locked").isChecked(), focus: await page.evaluate(() => document.activeElement.id) });
const chosen = (b, name) => until(async () => { const at = await backTo(b); return !at.keys && at.sheet && at.name === name && at.locked && at.focus === "new-kind-locked"; }, 5000);
const halfWay = (b, name) => until(async () => { const at = await backTo(b); return !at.keys && at.sheet && at.name === name && !at.locked; }, 5000);
const goBack = ({ $ }) => $("#e2e-sheet").getByRole("button", { name: zhHant.text["e2e.back"], exact: true });
// Where a recovery code could be left behind: any four of its groups in a row, with or without the lines between them.
const traces = async ({ page, p }, code) => {
  const places = await page.evaluate(() => ({ page: document.documentElement.outerHTML + document.documentElement.textContent, boxes: [...document.querySelectorAll("input, textarea")].map((n) => n.value).join("|"), address: location.href, history: JSON.stringify(history.state) ?? "",
    title: document.title, local: JSON.stringify({ ...localStorage }), session: JSON.stringify({ ...sessionStorage }), name: window.name }));
  places.sent = p.calls.map((r) => `${r.url()} ${r.postData() ?? ""}`).join("|");
  const four = code.split("-").map((x, i, all) => all.slice(i, i + 4).join("")).filter((x) => x.length === 16);
  return Object.entries(places).filter(([, text]) => { const bare = text.replace(/[^A-Za-z0-9]/g, "").toUpperCase(); return four.some((x) => bare.includes(x)); }).map(([place]) => place);
};
const makesIt = async (b, name, what) => {
  const { page, $, p } = b;
  await $("#new-channel-submit").click();
  const opened = await until(async () => await $("#new-sheet").isHidden() && (await $("#channel-title").innerText()).includes(name));
  const row = p.tables.channels.find((c) => c.name === name);
  check(`${what}: and then the 🔒 channel is made and open`, opened && row?.e2e && p.tables.e2e_channels.some((c) => c.channel_id === row.id) && p.tables.e2e_roster.some((m) => m.channel_id === row.id && m.w) && await $("#body").isVisible(), [await $("#channel-title").innerText(), row, await page.evaluate(() => document.getElementById("new-channel-msg").textContent)]);
};
await part("🔒 keys from a new channel", LOCK, async (b) => {
  const { $, p } = b, what = "🔒 keys from a new channel";
  lockable(p); await enter(b); await drawn(b); await openNew(b);
  await $("#new-channel-name").fill("secret-trip");
  await $("#new-kind-locked").click();
  check(`${what}: without keys the switch stays off, and the way to them opens`, !await $("#new-kind-locked").isChecked() && await $("#e2e-sheet").isVisible());
  const code = await makeKeys(b), back = await chosen(b, "secret-trip");
  check(`${what}: done, it is the new channel again with 🔒 chosen, the name kept and the focus on 🔒`, back, await backTo(b));
  check(`${what}: the code is kept nowhere, and was sent nowhere`, code.length === 39 && !(await traces(b, code)).length, await traces(b, code));
  await makesIt(b, "secret-trip", what);
  // What isn't sent there is not kept for later: that is said before they go to another workspace.
  p.rpc.my_workspaces = fiveOf(5); await $("#body").fill("half a secret");
  const other = async () => { await $("#menu").click(); await $("#ws-name").click(); await $('#ws-menu [data-key="ws2"]').click(); await $("#ask").waitFor(); };
  await other(); await shot(b, "ws-unsent");
  check(`${what}: another workspace: it says what will be gone, and "stay" has the focus`, await $("#ask-title").innerText() === "#secret-trip 還有沒送出的字" && await $("#ask-text").innerText() === "切換後會消失。" && (await $("#ask .row button").allInnerTexts()).join() === "留在這裡,切換" && await $("#ask-no").evaluate((n) => n === document.activeElement));
  await $("#ask-no").click();
  check(`${what}: they stay, the text too, and it is stored nowhere`, await $("#ask").isHidden() && await $("#body").inputValue() === "half a secret" && !(await traces(b, "half a secret")).length, await traces(b, "half a secret"));
});
await part("🔒 keys, back half way", LOCK, async (b) => {
  const { page, $, p } = b, what = "🔒 keys, back half way", kept = (how, code) => `${what}: ${how} leads to the new channel, the name kept${code ? " and the code gone" : ""}`;
  lockable(p); await enter(b); await drawn(b); await openNew(b);
  await $("#new-channel-name").fill("secret-trip");
  const codes = [];
  const toCode = async () => { await $("#new-kind-locked").click(); await $("#e2e-body .primary").click(); codes.push(await $("#e2e-body .e2e-code code").textContent()); };
  for (const [how, leave] of [["Esc", () => page.keyboard.press("Escape")], ["the x", () => $("#e2e-sheet .sheet-close").click()], ["the button", () => goBack(b).click()]]) {
    await $("#new-kind-locked").click(); await $("#e2e-body .primary").waitFor();
    if (how === "the button") await fits(b, "getting keys from a new channel", "#e2e-sheet", "button");
    await leave();
    check(kept(how), await halfWay(b, "secret-trip"), await backTo(b));
    await toCode();
    if (how === "Esc") check(`${what}: while the code is shown it is on the page, and nowhere else`, String(await traces(b, codes[0])) === "page", await traces(b, codes[0]));
    if (how === "the button") await fits(b, "the code, from a new channel", "#e2e-sheet", "button");
    await leave();
    check(kept(`${how}, with the code on the page,`, true), await halfWay(b, "secret-trip") && await until(async () => !(await traces(b, codes.at(-1))).length, 5000), [await backTo(b), await traces(b, codes.at(-1))]);
  }
  for (const [how, press] of [["the x", ".sheet-close"], ["the button", "#e2e-body > .link-btn"]]) {
    await toCode(); // the browser tells of the closing only later: the code must not wait for that
    check(`${what}: ${how} takes the code off the page at once`, await $("#e2e-sheet").evaluate((n, press) => { n.querySelector(press).click(); return !n.open && !document.getElementById("e2e-body").childElementCount; }, press));
    await halfWay(b, "secret-trip");
  }
  check(`${what}: each time it was another code, and nothing was sent`, new Set(codes).size === 5 && !p.tables.e2e_identities.length);
  await $("#new-kind-locked").click(); await makeKeys(b);
  check(`${what}: done after all, 🔒 is chosen`, await chosen(b, "secret-trip"), await backTo(b));
});
await part("🔒 keys from the settings", LOCK, async (b) => {
  const { $, p } = b, what = "🔒 keys from the settings", back = ({ page, $ }) => until(async () => await $("#e2e-sheet").isHidden() && await $("#settings-sheet").isVisible() && await $("#new-sheet").isHidden() && await page.evaluate(() => document.activeElement.closest("#me-e2e") !== null), 5000);
  lockable(p); await enter(b); await drawn(b); await openSettings(b); await $("#me-e2e button").click();
  const code = await makeKeys(b);
  check(`${what}: done, it is the settings again, on the row it started from`, await back(b), await backTo(b));
  await $("#me-e2e button").click(); await $("#e2e-body summary").first().waitFor();
  const number = $("#e2e-body .e2e-number"), says = await $("#e2e-body").innerText();
  check(`${what}: their page is short: the number and what 🔒 protects are put away`, await number.isHidden() && await $("#e2e-body .e2e-list").first().isHidden() && says.startsWith("這台裝置可以讀 🔒 頻道，不用再做什麼。"), says);
  await fits(b, "the page of the keys", "#e2e-sheet", "summary", ".small-btn", ".e2e-last .link-btn");
  await $("#e2e-body summary").first().click(); await number.waitFor();
  check(`${what}: the number is there when it is asked for`, /^\d{5}( \d{5}){5}$/.test((await number.textContent()).trim()), await number.textContent());
  await $("#e2e-body summary").nth(1).click();
  check(`${what}: what 🔒 protects, opened: also that nobody outside has reviewed the encryption`, await $("#e2e-body").getByText(zhHant.text["e2e.unreviewed"], { exact: true }).isVisible());
  await fits(b, "the page of the keys, all of it open", "#e2e-sheet", "summary");
  await $("#e2e-sheet .sheet-close").click();
  check(`${what}: the code is kept nowhere`, !(await traces(b, code)).length, await traces(b, code));

  // Another browser of the same person, where only the code opens the keys.
  const there = async (walk) => { const other = await open(LOCK); lockable(other.p); Object.assign(other.p.tables, { e2e_identities: p.tables.e2e_identities, e2e_backups: p.tables.e2e_backups }); await enter(other); await drawn(other); await walk(other); };
  await there(async (other) => {
    await openNew(other); await other.$("#new-channel-name").fill("second-place"); await other.$("#new-kind-locked").click();
    await fits(other, "the code of keys from elsewhere, from a new channel", "#e2e-sheet", "form input", "form .primary");
    await other.page.keyboard.press("Escape");
    check("🔒 a recovery code from a new channel: Esc leads back to it, the name kept", await halfWay(other, "second-place"), await backTo(other));
    await other.$("#new-kind-locked").click(); if (await goBack(other).count()) await goBack(other).click();
    check("🔒 a recovery code from a new channel: so does the button", await halfWay(other, "second-place"), await backTo(other));
    if (await other.$("#e2e-sheet").isHidden()) await other.$("#new-kind-locked").click();
    await typeCode(other, code);
    check("🔒 a recovery code from a new channel: opened, it is the new channel again with 🔒 chosen", await chosen(other, "second-place"), await backTo(other));
    check("🔒 a recovery code from a new channel: the code is kept nowhere, and was sent nowhere", !(await traces(other, code)).length, await traces(other, code));
    await makesIt(other, "second-place", "🔒 a recovery code from a new channel");
    await other.close("🔒 a recovery code from a new channel");
  });
  await there(async (other) => {
    await openSettings(other); await other.$("#me-e2e button").click(); await typeCode(other, code);
    check("🔒 a recovery code from the settings: opened, it is the settings again", await back(other), await backTo(other));
    await other.close("🔒 a recovery code from the settings");
  });
});
// A new phone, and a 🔒 channel that is open: what is left to do comes by itself, and isn't behind a window.
await part("🔒 a channel on a new device", LOCK, async (b) => {
  const { $, p } = b, what = "🔒 a channel on a new device", on = ({ $ }) => $("#channel-title").innerText();
  lockable(p); await enter(b); await drawn(b); await openNew(b); await $("#new-channel-name").fill("only-me"); await $("#new-kind-locked").click();
  const code = await makeKeys(b); await chosen(b, "only-me"); await makesIt(b, "only-me", what);
  const there = async (walk, change = () => {}) => {
    const other = await open(LOCK); lockable(other.p);
    for (const t of Object.keys(p.tables)) if (t.startsWith("e2e_") || ["channels", "channel_members"].includes(t)) other.p.tables[t] = structuredClone(p.tables[t]);
    change(other.p.tables);
    await enter(other); await drawn(other); await walk(other); await other.close(what);
  };
  const goTo = async ({ $ }, name) => { await $("#menu").click(); await $("#channels button", { hasText: name }).first().click(); await until(async () => (await $("#channel-title").innerText()).includes(name)); await $("#e2e-note button").waitFor(); }; // the title changes at once, the bar only when the messages are read
  await there(async (other) => {
    const { $ } = other;
    await goTo(other, "only-me");
    const bar = await $("#e2e-note").innerText();
    check(`${what}: over the message box, that they have set it up before`, bar.includes("你設定過 🔒 頻道了") && bar.includes("輸入救援碼"), bar);
    await $("#e2e-note button").click(); await $("#e2e-body form input").fill(code);
    const box = await $("#e2e-body form .primary").boundingBox(), finger = [box.x + box.width / 2, box.y + box.height / 2], { mouse } = other.page;
    await mouse.click(...finger);
    const asks = await $("#e2e-title", { hasText: "only-me" }).waitFor({ timeout: 5000 }).then(() => true, () => false), text = await $("#e2e-body").innerText();
    // Where the finger was, and where the button is now: a second press 0.7 seconds later reaches neither.
    const goAt = await $("#e2e-body .primary").boundingBox(), said = await other.page.evaluate(() => document.activeElement.id);
    await other.page.waitForTimeout(700); await mouse.click(...finger); await mouse.click(goAt.x + goAt.width / 2, goAt.y + goAt.height / 2); await other.page.waitForTimeout(200);
    check(`${what}: a second press 0.7 seconds later confirms nothing`, await $("#e2e-sheet").isVisible() && await $("#e2e-note").isVisible() && await $("#e2e-body .primary").isVisible());
    check(`${what}: the keyboard is on the title of the new page`, said === "e2e-title", said);
    check(`${what}: opened, the check of that channel comes by itself`, asks && text.includes("只有你一個人") && (await $("#toast").innerText()).includes("打開了，這台裝置可以讀 🔒 頻道"), text);
    check(`${what}: the code is kept nowhere`, !(await traces(other, code)).length, await traces(other, code));
    await fits(other, "the check of a channel with nobody else", "#e2e-sheet", "summary", ".primary");
    await $("#e2e-body summary").click(); await $("#e2e-body .e2e-code code").waitFor(); await fits(other, "the same with the code to compare", "#e2e-sheet", "summary", ".primary");
    await $("#e2e-body .primary").click();
    check(`${what}: confirmed, it is the channel, with nothing left to do`, await until(async () => await $("#e2e-sheet").isHidden() && await $("#e2e-note").isHidden() && (await on(other)).includes("only-me"), 5000));
  });
  await there(async (other) => { // from the settings that channel waits
    const { $ } = other;
    await goTo(other, "only-me"); await openSettings(other); await $("#me-e2e button").click(); await typeCode(other, code);
    check(`${what}: from the settings it is the settings again, and the channel still asks`, await until(async () => await $("#e2e-sheet").isHidden() && await $("#settings-sheet").isVisible() && await $("#e2e-note").evaluate((n) => !n.hidden && n.innerText.includes("先確認成員名單")), 5000));
  });
  await there(async (other) => { // closed while the code is being tried: what comes next waits for them
    const { $, page } = other; let go, asked = 0; const held = new Promise((ok) => { go = ok; });
    await page.route(/rest\/v1\/e2e_backups/, async (route) => { asked++; await held; await route.fallback(); });
    await goTo(other, "only-me"); await $("#e2e-note button").click(); await typeCode(other, code);
    await until(() => asked > 0); await $("#e2e-sheet .sheet-close").click(); go();
    const done = await until(async () => (await $("#e2e-note").innerText()).includes("先確認成員名單"), 5000); await page.waitForTimeout(300);
    check(`${what}: closed meanwhile, nothing comes up over what they are doing`, done && await $("#e2e-sheet").isHidden());
  });
  // Nothing to check: another channel's keys, here one that this person was let into and has no code for.
  await there(async (other) => {
    const { $ } = other;
    await goTo(other, "only-me"); await $("#e2e-note button").click(); await typeCode(other, code);
    check(`${what}: with nothing to check it is the channel again`, await until(async () => await $("#e2e-sheet").isHidden() && (await on(other)).includes("only-me") && await $("#e2e-note").isVisible(), 5000), await $("#e2e-body").innerText());
  }, (T) => { T.e2e_states = []; });
});
// Back in a 🔒 channel with new messages, with the real encryption on both sides: another person made it, and gave out its code.
await Promise.all([["wide", {}], ["phone", LOCK]].map(([size, options]) => part(`back in a channel, 🔒, ${size}`, { ...options, answers: someMessages }, async (b) => {
  const { page, $, p } = b, say = (what, ok, detail) => check(`back in a channel, 🔒, ${size}: ${what}`, ok, detail), T = p.tables, rest = async () => { await page.waitForLoadState("networkidle"); await atRest(page); };
  const ANN = "33333333-3333-4333-8333-333333333333", ROOM = "44444444-4444-4444-8444-444444444444", manage = true;
  lockable(p); await enter(b); await drawn(b); await openSettings(b); await $("#me-e2e button").click(); await makeKeys(b); await until(() => T.e2e_identities.length);
  const [{ enc, sig }] = T.e2e_identities, me = { id: U, kind: "person", device: null, enc, sig }, { identity: ann } = await e2e.createIdentity({ id: ANN, kind: "person" });
  const room = await e2e.Channel.create(ann, { channel: ROOM, roster: [{ ...ann.contact, manage }, { ...me, manage }], pins: { [U]: await e2e.fingerprint(me) } }), { h, s, wraps } = room.pending;
  await room.accept(e2e.forMember(room.pending, ANN));
  T.workspace_members.push({ user_id: ANN, workspace_id: WS, role: "member", display_name: "小晴" });
  T.e2e_identities.push({ id: "i-ann", user_id: ANN, enc: ann.contact.enc, sig: ann.contact.sig, created_at: iso(), retired_at: null });
  T.channels.push({ ...T.channels[0], id: ROOM, name: "with-ann", e2e: true });
  T.e2e_channels.push({ channel_id: ROOM, epoch: 1, grant_hash: room.hash(1) }); T.e2e_grants.push({ channel_id: ROOM, epoch: 1, h, s, hash: room.hash(1), issuer: ANN });
  for (const id of [ANN, U]) { T.e2e_roster.push({ channel_id: ROOM, epoch: 1, ref: id, w: wraps[id] }); T.channel_members.push({ id: `r-${id}`, kind: "human", user_id: id, agent_id: null, channel_id: ROOM, workspace_id: WS, permission: "admin" }); }
  let n = 0; const from = Date.now() - 3000000;
  const says = async (count) => {
    const ids = [];
    for (let i = 0; i < count; i++) {
      const id = `55555555-5555-4555-8555-${String(++n).padStart(12, "0")}`; ids.push(id);
      T.messages.push({ ...T.messages[0], id, channel_id: ROOM, body: "", e2e: await room.seal({ id, type: "text", mentions: [], reply_to: null }, { text: `只有我們知道的第 ${n} 件事` }), sender_kind: "human", sender_agent_id: null, sender_user_id: ANN, mentioned_agent_ids: [], reply_to_id: null, hop: 0, created_at: new Date(from + n * 4000).toISOString() });
    }
    tell(p, "INSERT", ids.at(-1)); return ids;
  };
  await says(40); await page.reload(); await $("#messages .msg").first().waitFor(); await drawn(b);
  await goInto(b, "with-ann"); await $("#e2e-note button").click(); await typeCode(b, await room.code()); await until(() => $("#e2e-sheet").isHidden()); await rest();
  const row = (id) => $(`#messages [data-id="${id}"]`), opened = await until(async () => (await $("#messages").innerText()).includes("只有我們知道的第 40 件事")); await atRest(page);
  await goInto(b, "general"); await rest(); await goInto(b, "with-ann"); await rest();
  let l = await lineNow(page); say("what another person wrote is opened, and with nothing new it is at the end", opened && !l.lines && l.end <= 1, [opened, l]);
  const fine = (l, id) => l.lines === 1 && l.seen && l.first === id && l.name === "小晴" && l.y >= 0 && l.y <= 20, text = (id) => row(id).locator(".text").innerText();
  await goInto(b, "general"); await rest(); let ids = await says(30); await goInto(b, "with-ann"); await rest(); l = await lineNow(page);
  say("new messages: the line is at the top, over the first of them, which is opened", fine(l, ids[0]) && await text(ids[0]) === "只有我們知道的第 41 件事" && !(await cutAtTop(page)).cut.length, l);
  await shot(b, `back-locked-${size}`);
  const reads = await holdBack(page, MESSAGES);
  await $("#to-latest").click(); await atRest(page); await goInto(b, "general"); await rest(); const known = ids.at(-1); ids = await says(30); reads.hold();
  await goInto(b, "with-ann"); await row(known).waitFor(); await atRest(page); const went = await scrollUp(b, 60); reads.go(); await row(ids[0]).waitFor({ state: "attached" }); await rest(); l = await lineNow(page);
  say("scrolled a little up while the new messages are being read: it goes to the line when they are here", went && fine(l, ids[0]), l);
})));
// The bots that can't come into a 🔒 channel, and why.
const lockedChannel = async (b) => { // a person with keys, in the settings of their 🔒 channel, where members are added
  const { $ } = b;
  await enter(b); await drawn(b); await openSettings(b); await $("#me-e2e button").click(); await makeKeys(b);
  await $("#e2e-sheet").waitFor({ state: "hidden" });
  if (await $("#set-back").isVisible()) await $("#set-back").click();
  await $("#settings-sheet .sheet-close:visible").click();
  await openNew(b); await $("#new-channel-name").fill("secret-trip"); await $("#new-kind-locked").check(); await $("#new-channel-submit").click();
  await $("#new-sheet").waitFor({ state: "hidden" }); await $("#channel-gear").click(); await toRoom(b, "people");
};
const whoCan = async (b) => { await b.$("#e2e-add").click(); await b.$(".e2e-pick h3").waitFor(); return await b.$(".e2e-pick").innerText(); };
await part("🔒 adding bots", LOCK, async (b) => {
  const { page, $, p } = b, none = "你的 bot 要先更新連線程式", times = (text, part) => text.split(part).length - 1;
  lockable(p); for (const c of p.tables.connectors) c.version = "botdle-py/0.18.1";
  await lockedChannel(b);
  let text = await whoCan(b);
  check("🔒 adding bots: all of an old connector: one sentence, and no list that looks like something to fix", times(text, none) === 1 && !/@scout|@coder/.test(text), text);
  await shot(b, "locked-no-bots");
  p.tables.connectors[0].version = "botdle-py/0.19.0"; p.tables.connectors[1].capabilities = ["mcp"];
  await page.reload(); await $("#channel-gear").click(); await toRoom(b, "people");
  text = await whoCan(b);
  const rows = await $(".e2e-pick .member").allInnerTexts();
  check("🔒 adding bots: once a connector can, each bot has its own reason", !text.includes(none) && rows.find((r) => r.includes("@scout"))?.includes("要先在它的電腦上做一次設定") && rows.find((r) => r.includes("@coder"))?.includes("會讓 Botdle 讀到內容"), rows);
  await $(".e2e-pick .member", { hasText: "@scout" }).locator("button").click();
  check("🔒 adding bots: one without keys: the command that makes them, and nothing to add yet", (await $("#e2e-body .cmd code").innerText()) === "~/.local/bin/botdle join --bot scout" && !await $("#e2e-body .e2e-number").count(), await $("#e2e-body").innerText());
  await shot(b, "locked-bot-setup");
});
for (const [size, options] of [["phone", LOCK], ["small", { ...LOCK, viewport: { width: 320, height: 640 } }], ["desktop", {}]]) await part(`🔒 sharing, ${size}`, options, async (b) => {
  const { page, $, p, call } = b, what = `🔒 sharing, ${size}`, body = $("#e2e-body"), words = (key, more = {}) => zhHant.text[key].replace(/\{(\w+)\}/g, (_, k) => more[k]);
  const general = crypto.randomUUID(); // a record takes only real ids
  p.tables = JSON.parse(JSON.stringify(p.tables).replaceAll(`"${CH}"`, `"${general}"`));
  lockable(p); await lockedChannel(b); await $("#channel-sheet .sheet-close:visible").click();
  await $("#body").fill("the train leaves at nine"); await $("#send-btn").click(); await $("#messages .msg", { hasText: "the train leaves at nine" }).waitFor();
  const row = $("#messages .msg", { hasText: "the train leaves at nine" }); await row.hover(); await row.getByTitle("分享", { exact: true }).click();
  await until(async () => (await body.locator("select option").count()) > 1);
  await body.locator("select").selectOption({ label: "@scout，在 #general" }); await body.locator("textarea").fill("整理成一句話");
  await fits(b, `sharing, picking, ${size}`, "#e2e-sheet", "button", "select"); await shot(b, `share-pick-${size}`);
  const title = () => page.evaluate(() => { const n = document.activeElement; return n.id === "e2e-title" && (n.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(""); });
  await page.getByRole("button", { name: words("share.preview") }).press("Enter"); await body.locator("pre").waitFor();
  check(`${what}: by keyboard to the preview, the focus is on the title, and what can't be taken back is said with it`, String(await title()).includes("收不回來"), await title());
  const text = await body.locator("pre").textContent();
  await fits(b, `sharing, the preview, ${size}`, "#e2e-sheet", "button"); await shot(b, `share-preview-${size}`);
  const sent = () => call("POST", "/rest/v1/messages").map((r) => r.postDataJSON()).flat().filter((m) => m.channel_id === general), go = body.getByRole("button", { name: "分享到 #general" });
  p.tables.channels.find((c) => c.id === general).human_wake_policy = "all_agents"; await go.click(); await body.locator("#share-note").waitFor();
  check(`${what}: the channel changed: nothing left, and the preview says so at the top`, !sent().length && (await body.innerText()).includes("所有的 bot") && await body.locator("#share-note").evaluate((n) => { const r = n.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }) && String(await title()).includes("還沒有送出"), await title());
  await fits(b, `sharing, the preview again, ${size}`, "#e2e-sheet", "button"); await shot(b, `share-changed-${size}`);
  await go.click(); await page.getByRole("button", { name: "到 #general 看" }).waitFor();
  check(`${what}: what was sent is what the preview showed, and the focus is on the title`, sent().length === 1 && sent()[0].body === text && String(await title()).includes("分享好了"), [sent().length, await title()]);
  await fits(b, `sharing, done, ${size}`, "#e2e-sheet", "button"); await shot(b, `share-done-${size}`);
});
// The sign-in page is one column: the form and what is written under it.
const column = async ({ page }, what, step, field, texts) => {
  const got = await page.evaluate(([step, field, under]) => {
    const $ = (s) => document.querySelector(s), edges = (s) => { const r = $(s).getBoundingClientRect(); return { left: +r.left.toFixed(1), right: +r.right.toFixed(1), width: +r.width.toFixed(1), height: +r.height.toFixed(1) }; };
    const form = edges(step), middle = (form.left + form.right) / 2;
    // Each line as it is drawn: the words themselves and an icon beside them, not the box they are in.
    const lines = (n) => {
      const rects = [...n.querySelectorAll(".i")].flatMap((i) => [...i.getClientRects()]), walk = document.createTreeWalker(n, NodeFilter.SHOW_TEXT), range = document.createRange();
      for (let t; (t = walk.nextNode());) if (t.data.trim()) { range.selectNodeContents(t); rects.push(...range.getClientRects()); }
      const rows = [];
      for (const r of rects.filter((x) => x.width).sort((a, b) => a.top + a.bottom - b.top - b.bottom)) {
        const row = rows.at(-1), y = (r.top + r.bottom) / 2;
        if (row && y < row.bottom) { row.left = Math.min(row.left, r.left); row.right = Math.max(row.right, r.right); row.bottom = Math.max(row.bottom, r.bottom); }
        else rows.push({ left: r.left, right: r.right, bottom: r.bottom });
      }
      return rows.map((r) => ({ off: +((r.left + r.right) / 2 - middle).toFixed(1), left: +r.left.toFixed(1), right: +r.right.toFixed(1) }));
    };
    return { form, field: edges(field),
      texts: under.map((s) => [s, [...document.querySelectorAll(s)].filter((n) => n.checkVisibility()).flatMap(lines)]),
      sideways: [document.documentElement, $("#login")].map((n) => n.scrollWidth - n.clientWidth) };
  }, [step, field, texts]);
  const { form, field: box } = got;
  check(`${what}: ${field} is as wide as the form`, ["left", "right", "width"].every((k) => Math.abs(box[k] - form[k]) <= 1), { form, [field]: box });
  for (const [s, lines] of got.texts) check(`${what}: ${s} is centred under the form`, lines.length && lines.every((l) => Math.abs(l.off) <= 2 && l.left >= form.left - 1 && l.right <= form.right + 1), { form, lines });
  return got;
};
for (const [size, options] of [["desktop", {}], ["phone", { ...PHONE, viewport: { width: 390, height: 844 } }]]) await part(`login column, ${size}`, { ...options, signedIn: false, app: true }, async (b) => {
  const { page, $ } = b;
  await page.goto(home);
  // No browser here offers to install, and the installed app never does: shown by hand to be measured.
  await $("#login-card .install").evaluate((n) => { n.hidden = false; });
  const under = ["#login-about", "#login-card .install"];
  const address = (what) => column(b, what, "#login-form", "#email", ["#login-form .help", ...under]);
  const code = (what) => column(b, what, "#login-code", "#login-digits", ["#login-msg", "#login-code .help", ...under]);
  const steps = [await address(`login column, ${size}`)];
  await $("#email").fill("demo@example.com"); await $("#login-send").click(); await $("#login-msg.ok-text").waitFor();
  steps.push(await code(`login column, ${size}, the code`));
  if (size === "phone") {
    check("login column, phone: nothing scrolls sideways", steps.every((got) => got.sideways.every((x) => x <= 0)), steps.map((got) => got.sideways));
    return;
  }
  await $("#login select[data-lang]").selectOption("en");
  await until(() => page.evaluate(() => document.documentElement.lang.startsWith("en")));
  await code("login column, desktop, English, the code");
  await $("#login-other").click();
  await address("login column, desktop, English");
  await page.goto(`${home}?signin=password`); await $("#login-password").waitFor();
  await $("#login-card .install").evaluate((n) => { n.hidden = false; });
  await column(b, "login column, desktop, English, a password", "#login-password", "#password", under);
});

await Promise.all([part("touch, signing in", { ...PHONE, signedIn: false, app: true }, async (b) => {
  await b.page.goto(home); await b.$("#login").waitFor();
  await fits(b, "signing in", "#login", "#email", "#login-send", "#login-about", "[data-lang]");
  await b.$("#email").fill("demo@example.com"); await b.$("#login-send").click(); await b.$("#login-code").waitFor(); // when the server has answered
  await fits(b, "the code from the mail", "#login", "#login-digits", "#login-code-go", "#login-again", "#login-other", "[data-lang]");
  await b.page.goto(`${home}?mail=en#token_hash=abc`); await b.$("#login-link").waitFor();
  await fits(b, "the button in the mail", "#login", "#login-link-go", "#login-link-no", "[data-lang]");
  await b.page.goto(`${home}?signin=password`); await b.$("#login-password").waitFor();
  await fits(b, "signing in with a password", "#login", "#password-email", "#password", "#password-go", "[data-lang]");
}),
part("touch, about", { ...PHONE, signedIn: false }, async (b) => {
  await b.page.goto(`${home}about/`); await b.$(".ab-foot a").first().waitFor();
  await fits(b, "what Botdle is", "body", ".ab-brand", ".ab-cta", ".ab-foot a", "[data-lang]", "summary");
}),
part("the about page", { signedIn: false, reducedMotion: "reduce" }, async ({ page, $ }) => {
  for (const lang of ["zh-Hant", "en"]) for (const width of [320, 360, 390, 701, 861, 961, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${home}about/?lang=${lang}`); await $(".ab-foot a").first().waitFor();
    const { broken, wide } = await page.evaluate(() => ({
      broken: [...document.querySelectorAll(".ab-signin, .ab-cta, .ab-foot a")].filter((a) => { const r = document.createRange(); r.selectNodeContents(a); return r.getClientRects().length !== 1; }).map((a) => a.textContent),
      wide: [...document.querySelectorAll("body *")].filter((n) => n.checkVisibility() && n.getBoundingClientRect().right > innerWidth + .5).map((n) => n.className),
    }));
    check(`about, ${lang}, ${width} wide: each button and link is on one line and nothing is wider than the page`, !broken.length && !wide.length && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), { broken, wide });
    // Fonts differ from one device to another: the same with wider letters.
    const over = await page.evaluate(() => { document.body.style.letterSpacing = document.querySelector("h1").style.letterSpacing = ".06em"; return [...document.querySelectorAll("body *")].filter((n) => n.checkVisibility() && n.getBoundingClientRect().right > innerWidth + .5).map((n) => n.className || n.localName); });
    check(`about, ${lang}, ${width} wide: nor with wider letters`, !over.length, over);
  }
  const help = $("#connect details"), foot = $('.ab-foot a[href="#connect"]');
  const inSight = () => page.evaluate(() => { const n = document.querySelector("#connect summary"), r = n.getBoundingClientRect(); return n.parentNode.open && document.activeElement === n && r.top >= document.querySelector(".ab-top").getBoundingClientRect().bottom - 1 && r.bottom <= innerHeight; });
  check("about: how to connect a bot is closed at first", await help.getAttribute("open") === null && await $("#stuck").isHidden());
  await foot.click();
  check("about: the link at the foot opens it, in sight and with the keyboard at it", await until(inSight));
  await $(".ab-phone").scrollIntoViewIfNeeded();
  check("about: with its picture", await until(() => $(".ab-phone").evaluate((n) => n.complete && n.naturalWidth > 0)));
  await $("#connect summary").click(); await foot.click();
  check("about: also a second time", await until(inSight));
  await page.goto("about:blank"); await page.goto(`${home}about/#connect`); await until(() => page.evaluate(() => document.querySelector("#connect details").open && scrollY > 0));
  await page.keyboard.press("Tab"); // the browser starts from what the address names, and gives nothing the focus itself
  check("about: so does a link from elsewhere, and Tab goes on from there", await until(inSight));
}),
part("touch, consent", PHONE, async (b) => {
  await b.page.goto(consent); await b.$("#details").waitFor();
  await fits(b, "letting an app in", "main", "#approve", "#deny", "#home", "[data-lang]");
  await at(b, { "/owner/mcp/workspaces": places(["Home", LONG_PLACE, "Studio"]) }); await b.$("#places input").first().waitFor();
  await fits(b, "choosing a workspace for it", "main", "#places .kind", "#approve", "#deny");
  await at(b, { "/owner/mcp/workspaces": places(["Home", LONG_PLACE], { connected: { workspace_id: "w9", workspace_name: LONG_PLACE, handle: "an-agent-with-quite-a-long-name", display_name: "Sample Agent" } }) }); await b.$("#places input").first().waitFor();
  await b.$("#places input").nth(2).check();
  await fits(b, "moving it to another", "main", "#places .kind", "#moves .learn-more summary", "#approve", "#deny");
}),
part("touch, first steps", { ...PHONE, guide: null }, async (b) => { // someone who never put them away, whose own bot never came
  const { page, $, p, call } = b, messages = p.tables.messages.splice(0);
  Object.assign(p.tables.connectors[0], { capabilities: ["hosted"] }); p.tables.connectors.pop();
  await page.goto(home); await $("#channel.welcome #guide button").first().waitFor();
  await fits(b, "the first steps, a whole page", "#guide", "button");
  p.tables.messages.push(...messages);
  await enter(b); await $("#channel:not(.welcome) #guide button").first().waitFor();
  await fits(b, "the first steps, a strip", "#guide", ".guide-fold");
  const high = await $("#guide").evaluate((n) => n.offsetHeight);
  check("phone: the first steps, put away, take no more than 56 above the messages", high <= 56 && await $("#guide .guide-now").isHidden(), high);
  await $("#guide .guide-fold").click(); await fits(b, "the first steps, opened", "#guide", ".guide-fold", ".guide-now button");
  await $("#guide .guide-head .icon-btn").click();
  check("phone: that they were closed goes with the account", await $("#guide").isHidden() && await until(() => call("PUT", "/auth/v1/user")[0]?.postDataJSON().data?.guide === "off"));
}),
part("touch, first step of a member", { ...PHONE, guide: null }, async (b) => {
  const { page, $, p, call } = b, messages = p.tables.messages.splice(0);
  p.hub["/owner/bootstrap"] = () => ({ workspace: { id: WS, name: "小安的工作區", owner_id: "u2" } }); for (const m of p.tables.workspace_members) if (m.user_id === U) m.role = "member";
  await page.goto(home); await $("#channel.welcome #guide .guide-bots li").first().waitFor();
  await fits(b, "the one step, a whole page", "#guide", "button");
  p.tables.messages.push(...messages.filter((m) => m.sender_kind === "agent").map((m) => ({ ...m, sender_user_id: null }))); // they have said nothing themselves
  await enter(b); await $("#channel:not(.welcome) #guide .guide-fold").waitFor();
  const high = await $("#guide").evaluate((n) => n.offsetHeight);
  check("phone: the one step, put away, takes no more than 56 above the messages", high <= 56 && await $("#guide .guide-now").isHidden(), high);
  await $("#guide .guide-fold").click(); await fits(b, "the one step, opened", "#guide", ".guide-fold");
  await $("#guide .guide-head .icon-btn").click();
  check("phone: that a member closed it goes with the account, under a name of its own", await $("#guide").isHidden() && await until(() => call("PUT", "/auth/v1/user").at(-1)?.postDataJSON().data?.guide_member === "off"));
})]);

// ---- the language of the device ----
// A page opened for the first time is in the right language as it is first drawn, all of it, and never shows another.
const DEVICES = [["zh-TW", "zh-Hant"], ["zh-HK", "zh-Hant"], ["zh-CN", "zh-Hant"], ["en-US", "en"], ["ja-JP", "en"], ["ja-JP,zh-TW", "zh-Hant"], ["ja-JP,en-US,zh-TW", "en"]];
const TEXTS = { "zh-Hant": zhHant.text, en: en.text }, CJK = /[\u3000-\u9fff\uff00-\uffef]/;
const plain = (v) => (typeof v === "string" ? [v] : Object.values(v)).map((s) => s.replace(/\*\*|`/g, "").trim());
const only = (a, b) => { const others = new Set(Object.values(b).flatMap(plain)); return new Set(Object.values(a).flatMap(plain).filter((s) => !others.has(s))); };
const FOREIGN = { "zh-Hant": only(en.text, zhHant.text), en: only(zhHant.text, en.text) };
// What of these words belongs to the other language: one of its texts, and Chinese or a run of English words that no table has.
// The names of the languages are written in their own, and ＋ is a sign.
const mixed = (code, words) => words.filter((s) => ![zhHant.name, en.name, "＋"].includes(s)).filter((s) => FOREIGN[code].has(s) || (code === "en" ? CJK.test(s) : /[a-z]{2,}(?: [a-z']{2,}){2,}/.test(s)));
// Every word there is, also in what is not open yet, and what a screen reader or the mouse is told.
const wordsOf = () => {
  const found = [document.title], walk = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode());) {
    if ((n.nodeType === 3 ? n.parentElement : n).closest("[lang]").lang !== document.documentElement.lang) continue; // says itself that it is in another language
    if (n.nodeType === 3) { if (!n.parentElement.closest("script, style, code, title, option:not([value=''])")) found.push(n.data); } else for (const a of ["aria-label", "title", "placeholder", "alt"]) found.push(n.getAttribute(a) ?? "");
  }
  return [...new Set(found.map((s) => s.trim()).filter(Boolean))];
};
// Before each time the page is drawn: its language, and what can be read on it.
const watchFrames = () => {
  window.frames0 = [];
  const look = () => {
    const root = document.documentElement;
    if (document.body) {
      const said = document.body.innerText.trim(), now = JSON.stringify([root.lang, said]);
      const blank = [...document.querySelectorAll("[data-i18n]")].filter((n) => n.checkVisibility() && !n.textContent.trim()).map((n) => n.dataset.i18n);
      if (now !== look.last) window.frames0.push({ lang: root.lang, said: said.split("\n").map((s) => s.trim()).filter(Boolean), blank });
      look.last = now;
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
};
await Promise.all(DEVICES.map(([device, code]) => part(`device ${device}`, { signedIn: false, locale: device.split(",")[0] }, async (b) => {
  const { page, $, p, context } = b, tags = device.split(",");
  if (engine === "chromium") await (await context.newCDPSession(page)).send("Emulation.setUserAgentOverride", { userAgent: await page.evaluate(() => navigator.userAgent), acceptLanguage: device });
  else await context.addInitScript((tags) => Object.defineProperty(Navigator.prototype, "languages", { get: () => tags }), tags);
  await context.addInitScript(watchFrames);
  // The words come late, as on a slow line: whatever is drawn before them is seen.
  await context.route(/\/locales\//, async (route) => { await until(() => page.evaluate(() => window.frames0?.length).catch(() => 0), 300); await route.continue(); });
  const look = async (name, opened) => {
    await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => ok()))); // what is there now is noted by then
    const { lang, asked, words, frames } = await page.evaluate(`({ lang: document.documentElement.lang, asked: navigator.languages.join(), words: (${wordsOf})(), frames: window.frames0 })`);
    check(`device ${device}: ${name} is ${code}`, asked === device && lang === code, { asked, lang });
    check(`device ${device}: ${name} has no other language on it`, words.length > 10 && !mixed(code, words).length, mixed(code, words));
    if (!opened) return;
    // Before the first words: nothing yet, or the outline of the main page, a moment before boot.js says what is going on.
    const wordless = (f) => !f.said.length && !f.blank.length || f.said.join() === "Botdle" && f.blank.join() === "loading";
    const first = frames.find((f) => (engine !== "firefox" || f.lang) && !wordless(f)); // Firefox draws before the script, with no words and no language
    check(`device ${device}: ${name} is right as it is first drawn`, first?.lang === code && first.said.length && !first.blank.length, first);
    check(`device ${device}: ${name} never shows another language`, frames.every((f) => (f.lang === code || engine === "firefox" && !f.lang) && !mixed(code, f.said).length), frames.map((f) => [f.lang, ...mixed(code, f.said)]));
  };
  await page.goto(home); await $("#login").waitFor(); await look("the sign-in page", true);
  await shot(b, `lang-${device}-signin`);
  await page.goto(`${home}about/`); await $("#stuck code").waitFor({ state: "attached" }); await look("the about page", true);
  await shot(b, `lang-${device}-about`);
  await page.goto(`${home}oauth/consent/`); await $("#msg:not(:empty)").waitFor(); await look("the consent page", true);
  // Signed in, among people who write no language of ours, so that every word is the page's own.
  Object.assign(p.tables, { messages: p.tables.messages.map((m) => ({ ...m, body: "1 2 3" })), workspace_members: [{ ...p.tables.workspace_members[0], display_name: "Ann" }] });
  Object.assign(p.hub, { "/owner/bootstrap": () => ({ workspace: { id: WS, name: "Botdle", owner_id: U } }), "/owner/workspace-invites/list": () => ({ invites: [] }) });
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [`sb-${new URL(SUPABASE_URL).host.split(".")[0]}-auth-token`, JSON.stringify(session)]);
  await page.goto(home); await $("#messages .msg").first().waitFor(); await page.waitForLoadState("networkidle"); await look("the main page", true);
  await shot(b, `lang-${device}-main`);
  for (const [name, press, there, close] of [["the account menu", "#me", "#account-menu", "#me"], ["the account", "#set-open", "#settings-sheet", "#settings-sheet .sheet-close:visible"], ["adding a bot", "#add-open", "#add-sheet", "#add-sheet .sheet-close"], ["the channel's settings", "#channel-gear", "#channel-sheet", "#channel-sheet .sheet-close:visible"], ["the workspaces", "#ws-name", "#ws-menu", "#ws-name"], ["search", "#search-open", "#search-sheet", "#search-close"]]) {
    await $(press).click(); await $(there).waitFor(); await page.waitForLoadState("networkidle"); await until(async () => !(await $(there).innerText()).includes(TEXTS[code].loading)); await look(name); await $(close).click();
  }
  for (const [name, line, there] of [["the workspace", "settings", "#settings-sheet"], ["a new workspace", "add", "#ws-new-sheet"]]) {
    await $("#ws-name").click(); await $(`#ws-menu [data-key="${line}"]`).click(); await $(there).waitFor(); await page.waitForLoadState("networkidle"); await until(async () => !(await $(there).innerText()).includes(TEXTS[code].loading)); await look(name); await $(`${there} .sheet-close:visible`).click();
  }
})));
// What was picked by hand comes before the device, and the about page and the main page keep one choice.
await part("a picked language", { signedIn: false, locale: "zh-TW" }, async ({ page, $ }) => {
  const lang = () => page.evaluate(() => document.documentElement.lang);
  await page.goto(`${home}about/`); await $("[data-lang]").selectOption("en"); await page.goto(home); await $("#login").waitFor();
  check("a picked language: from the about page to the main page", await lang() === "en" && !mixed("en", await page.evaluate(wordsOf)).length, await lang());
  await $("#login [data-lang]").selectOption(""); await page.goto(`${home}about/`); await $("#stuck code").waitFor({ state: "attached" });
  check("a picked language: back to the device's, from the main page to the about page", await lang() === "zh-Hant" && !mixed("zh-Hant", await page.evaluate(wordsOf)).length, await lang());
});

// ---- buttons that are only a picture ----
// Each says what it does to a screen reader and on hover, takes 44 by 44 with a mouse as with a finger, and takes
// nothing of its neighbour. reaches() sees only what is on top, so the overlap is counted from each box and its ::before,
// as far as they are not cut off: what is scrolled away under a sheet's title is not there to press.
function overlaps(page, within, of) { return page.evaluate(([pressed, within, of]) => {
  const all = [...document.querySelector(within).querySelectorAll(pressed)].filter((n) => n.checkVisibility({ visibilityProperty: true }));
  const area = (n) => {
    let { left, right, top, bottom } = whole(n);
    for (let p = n.parentElement; p; p = p.parentElement) if (getComputedStyle(p).overflowY !== "visible") {
      const r = p.getBoundingClientRect();
      left = Math.max(left, r.left); right = Math.min(right, r.right); top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom);
    }
    return { left, right, top, bottom };
  };
  const whole = (n) => {
    const r = n.getBoundingClientRect(), s = getComputedStyle(n, "::before");
    if (s.content === "none" || s.position !== "absolute" || getComputedStyle(n).position === "static") return r;
    return { left: Math.min(r.left, r.left + parseFloat(s.left)), right: Math.max(r.right, r.right - parseFloat(s.right)), top: Math.min(r.top, r.top + parseFloat(s.top)), bottom: Math.max(r.bottom, r.bottom - parseFloat(s.bottom)) };
  };
  const name = (n) => n.id || `${n.className} "${(n.getAttribute("aria-label") ?? n.textContent).trim().slice(0, 20)}"`;
  return all.filter((n) => n.matches(of)).flatMap((n) => all.filter((o) => o !== n && !n.contains(o) && !o.contains(n)).flatMap((o) => {
    const a = area(n), b = area(o), wide = Math.min(a.right, b.right) - Math.max(a.left, b.left), high = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return wide > .5 && high > .5 ? [`${name(n)} and ${name(o)}: ${wide.toFixed(1)} x ${high.toFixed(1)}`] : [];
  }));
}, [PRESSED, within, of]); }
function speak(page, code) { return page.evaluate((code) => { const s = document.querySelector("[data-lang]"); s.value = code; s.dispatchEvent(new Event("change")); }, code); }
async function pictureButton({ page }, size, within, selector) {
  const named = () => page.locator(`${within} ${selector}`).evaluateAll((all) => all.filter((n) => n.checkVisibility({ visibilityProperty: true })).map((n) => ({ label: n.getAttribute("aria-label"), title: n.title })));
  const zh = await named(); await speak(page, "en"); const en = await named(); await speak(page, "zh-Hant");
  check(`icons, ${size}: ${selector} has aria-label and title, in the language of the page`, zh.length && en.length === zh.length && zh.every((x, i) => x.label && x.title && en[i].label && en[i].title && en[i].label !== x.label && en[i].title !== x.title), { zh, en });
  // With a mouse, those on a message come one message at a time: all of them at once, the way the page itself keeps one in sight.
  await page.locator("#messages .react-btn").evaluateAll((all) => all.forEach((n) => n.setAttribute("aria-expanded", "true")));
  const found = (await reaches(page, within)).filter((x) => selector.startsWith("#") ? x.name === selector : `${x.name}.`.includes(`${selector}.`));
  const small = found.filter((x) => Math.min(x.wide, x.high) < 43.5), over = await overlaps(page, within, selector);
  check(`icons, ${size}: ${selector} takes 44 by 44, none of it a neighbour's`, found.length && !small.length && !over.length, [...small.map((x) => `\n  ${x.name} "${x.says}" ${x.wide} x ${x.high}`), ...over.map((x) => `\n  ${x}`)].join(""));
}
const iconButtons = (size, options) => part(`icon buttons, ${size}`, options, async (b) => {
  const { page, $ } = b, phone = size === "phone", shut = (id) => $(`#${id} .sheet-close:visible`).click(), side = async () => { if (phone && !await $("body.menu-open").count()) await $("#menu").click(); };
  await onPhone(b);
  await pictureButton(b, size, "#messages", ".react-btn");
  if (phone) { await pictureButton(b, size, "#messages", ".reply-btn"); await pictureButton(b, size, "#composer-row", "#at-btn"); }
  check(`icons, ${size}: “Reply” ${phone ? "is only a picture" : "has its word"}`, await $("#messages .reply-btn .word").evaluateAll((all, phone) => all.length && all.every((n) => n.checkVisibility() !== phone), phone));

  // The way down has its words, on one line, and nothing moves for it: it lies over the end of the messages.
  const laid = () => page.evaluate(() => ["messages", "composer"].flatMap((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; }).join());
  await $("#to-latest").waitFor({ state: "hidden" }); const without = await laid();
  await until(async () => { await $("#messages").evaluate((n) => { n.scrollTop = 0; }); await page.waitForTimeout(100); return $("#to-latest").isVisible(); });
  check(`icons, ${size}: the way down moves neither the messages nor the text box`, await laid() === without, [without, await laid()]);
  for (const [code, words] of [["zh-Hant", "回到最新訊息"], ["en", "Jump to latest"]]) {
    await speak(page, code);
    const got = await $("#to-latest").evaluate((n) => {
      const text = n.querySelector("[data-i18n]"), range = document.createRange(), r = n.getBoundingClientRect(), list = document.getElementById("messages").getBoundingClientRect();
      range.selectNodeContents(text);
      return { says: n.innerText.trim(), title: n.title, wide: text.getBoundingClientRect().width, lines: range.getClientRects().length, arrow: n.querySelector(".i-down").checkVisibility(), high: r.height,
        over: r.top > list.top && r.bottom <= list.bottom && r.left >= list.left && r.right <= list.right, onTop: n.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)), inside: document.documentElement.scrollWidth <= innerWidth };
    });
    check(`icons, ${size}: the way down says “${words}” beside its arrow, on one line, over the messages and the page no wider`,
      got.says === words && got.title === words && got.wide > 40 && got.lines === 1 && got.arrow && got.high >= 44 && got.over && got.onTop && got.inside, got);
    await shot(b, `latest-${size}-${code}`);
  }
  // Among older messages it stays, also at their end: there it covers none of the last one.
  const clear = await page.evaluate(() => { const [old, list, btn] = ["old-note", "messages", "to-latest"].map((id) => document.getElementById(id)); old.hidden = btn.hidden = false; list.scrollTop = list.scrollHeight;
    const got = [list.querySelector(".msg:last-of-type").getBoundingClientRect().bottom, btn.getBoundingClientRect().top]; old.hidden = true; list.scrollTop = 0; return got; });
  check(`icons, ${size}: among older messages it stands below the last one`, clear[0] <= clear[1], clear);
  await speak(page, "zh-Hant");
  await $("#to-latest").click();

  await side();
  await pictureButton(b, size, "#sidebar", "#set-open");
  await $("#add-open").click(); await $("#pick-mcp").click();
  await pictureButton(b, size, "#add-sheet", "#add-back");
  await shut("add-sheet");
  if (await $("body.menu-open").count()) await $("#menu-close").click();
  await $("#search-open").click();
  await pictureButton(b, size, "#search-sheet", "#search-close");
  await $("#search-close").click();
  await $("#messages .photo").first().click(); await $("#viewer .stage img").waitFor();
  await pictureButton(b, size, "#viewer", "#viewer-close");
  await pictureButton(b, size, "#viewer", ".turn");
  await $("#viewer-close").click();
  if (!phone) await $("#menu-close").click(); // put away, so that the button that brings it back is there
  await pictureButton(b, size, "#channel-head", "#menu");
  await $("#menu").click();
  await pictureButton(b, size, "#sidebar", "#menu-close");
});
await Promise.all([iconButtons("desktop", {}), iconButtons("phone", PHONE)]);

// ---- a file taken out, and put back ----
// The five seconds don't run out while it is being measured.
const holdUndo = (page) => page.evaluate(() => { const real = window.setTimeout; window.setTimeout = (f, ms, ...a) => real(f, ms === 5000 ? 1e9 : ms, ...a); window.runUndo = () => { window.setTimeout = real; }; });
await part("undo on a phone", PHONE, async (b) => {
  const { page, $, call } = b, names = () => $("#attach-list .tile").evaluateAll((all) => all.map((n) => n.title)), focus = () => page.evaluate(() => document.activeElement.id || document.activeElement.localName);
  const box = (id) => $(id).evaluate((n) => { const r = n.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; });
  const long = [`${"很長的檔名".repeat(30)}.txt`, `${"averylongname".repeat(15)}.txt`];
  await enter(b); await holdUndo(page);
  await $("#attach-input").setInputFiles([...pick("photo.png"), ...long.map((name) => ({ ...pick("notes.txt")[0], name }))]);
  for (const name of long) {
    await $("#attach-list .tile").filter({ hasText: name }).locator(".x").tap();
    const at = await box("#undo"), btn = await box("#undo-btn"), text = await $("#undo-said").evaluate((n) => ({ cut: n.scrollWidth > n.clientWidth, wide: n.clientWidth, says: n.textContent }));
    check(`undo: a long name (${name.slice(0, 5)}) is cut short, 360 wide`, at.left >= 0 && at.right <= 360 && btn.left >= at.left && btn.right <= at.right && text.cut && text.wide > 100 && text.says.includes(name) && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), { at, btn, text });
    check("undo: a finger on × brings up no keyboard", !["body", "undo-btn"].includes(await focus()) || await page.evaluate(() => document.activeElement === document.body), await focus());
    await fits(b, "putting a file back", "#undo", "#undo-btn");
    await $("#undo-btn").tap();
    check("undo: it is back in its place, and the note is gone", (await names()).join() === ["photo.png", ...long].join() && await $("#undo").isHidden() && await page.evaluate(() => document.activeElement.id !== "body"), await names());
  }
  await $("#attach-list .x").first().tap();
  await $("#attach-input").setInputFiles({ name: "empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) });
  await $("#toast").waitFor();
  const [one, two] = [await box("#undo"), await box("#toast")];
  check("undo: another note shows below it, and covers none of it", two.top >= one.bottom && two.right <= 360, { one, two });
  await $("#undo-btn").tap();
  check("undo: also with that one there; the picture shows again", (await names())[0] === "photo.png" && await loaded($("#attach-list img")) === 640, await names());
  await $("#attach-list .x").first().focus(); await page.keyboard.press("Enter");
  check("undo: × with a key goes to undo", await focus() === "undo-btn", await focus());
  await page.keyboard.press("Enter");
  check("undo: and undo with a key to the text box", await page.evaluate(() => document.activeElement.matches("textarea#body")) && (await names()).length === 3, await focus());
  const hold = async () => { for (let i = 0; i < 4; i++) await page.keyboard.down("Enter"); await page.keyboard.up("Enter"); }, posts = () => call("POST", "/rest/v1/messages").length;
  await $("textarea#body").fill("not done yet"); await $("#attach-list .x").first().focus(); await hold();
  check("undo: Enter held down on × takes one out, no more", await focus() === "undo-btn" && (await names()).length === 2 && !posts(), [await focus(), await names(), posts()]);
  await hold();
  check("undo: held down on undo it puts it back, and sends nothing", (await names()).length === 3 && await $("textarea#body").inputValue() === "not done yet" && !posts(), [await names(), posts()]);
  await $("textarea#body").fill("");
  await page.evaluate(() => window.runUndo());
  await page.clock.install(); // timers asked for from here on can be run ahead
  await $("#attach-list .x").first().focus(); await page.keyboard.press("Enter"); await page.clock.fastForward(60000);
  check("undo: with the focus on it, it waits longer than five seconds", await $("#undo").isVisible() && await focus() === "undo-btn", await focus());
  await $("textarea#body").focus(); await page.clock.fastForward(3000);
  const there = await $("#undo").isVisible(); await page.clock.fastForward(2000);
  check("undo: five seconds after the focus left it is gone, the focus where it was put", there && await $("#undo").isHidden() && await page.evaluate(() => document.activeElement.matches("textarea#body")) && (await names()).length === 2, [there, await focus()]);
  await $("#attach-list .x").first().tap(); await page.clock.fastForward(2000); await $("#undo-said").hover(); await page.clock.fastForward(60000);
  const waits = await $("#undo").isVisible(); await page.mouse.move(180, 400); const goesOn = await $("#undo").isVisible(); await page.clock.fastForward(3000);
  check("undo: with the mouse on it, it waits, and then has what was left", waits && goesOn && await $("#undo").isHidden(), [waits, goesOn]);
});

// ---- light and dark ----
// Every visible text and what is typed in a field, against what is really behind it: 4.5, or 3 when it is large (WCAG 1.4.3).
// Behind it are the grounds of all it lies in, see-through ones and faded ones worked out. What lies on a picture, is only
// decoration, can't be used now or lies under an open dialog is left out. `shapes` are told apart from the ground by their
// own colour (3, WCAG 1.4.11), and `rings` by the outline they have while the keyboard is at them.
const contrasts = (page, within, shapes, rings) => page.evaluate(([within, shapes, rings]) => {
  const style = (n, pseudo) => getComputedStyle(n, pseudo);
  const read = (text) => { // rgb(), or color(srgb ...) from a color-mix()
    const [, how, body] = /^(rgba?|color)\((.*)\)$/.exec(text) ?? [], srgb = how === "color";
    const n = body?.replace(/^srgb /, "").split(/[\s,/]+/).map((x) => x === "none" ? 0 : Number(x));
    if (!n || n.length < 3 || n.some(Number.isNaN)) throw new Error(`can't read the colour ${text}`);
    return [...n.slice(0, 3).map((x) => srgb ? x * 255 : x), n[3] ?? 1];
  };
  const over = (top, under) => [...[0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])), 1];
  const light = (c) => { const [r, g, b] = c.map((v) => v / 255).map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
  const ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
  const shown = (n) => n.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const holds = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  // Some grounds are a ::before that lies over the whole of it (the channel that is open, the switch of the search).
  const drawn = (n, x, y) => ["::before", "::after"].flatMap((which) => {
    const s = style(n, which);
    if (s.content === "none" || s.position !== "absolute" || (s.maskImage || s.webkitMaskImage || "none") !== "none") return [];
    let to = n; while (to.parentElement && style(to).position === "static") to = to.parentElement;
    const r = to.getBoundingClientRect(), move = new DOMMatrix(s.transform === "none" ? "" : s.transform);
    const left = r.left + to.clientLeft + parseFloat(s.left) + move.e, top = r.top + to.clientTop + parseFloat(s.top) + move.f;
    return holds({ left, top, right: left + parseFloat(s.width), bottom: top + parseFloat(s.height) }, x, y) ? [read(s.backgroundColor)] : [];
  });
  // -> [the colour as it is seen, its ground], or null on a picture
  const seen = (colour, n, x, y) => {
    const up = [];
    for (let at = n; at; at = at.parentElement) {
      const s = style(at), own = read(s.backgroundColor), grounds = [own, ...drawn(at, x, y)];
      if (/url\(/.test(s.backgroundImage)) return null;
      up.unshift({ grounds, faded: Number(s.opacity) });
      if (grounds.some((c) => c[3] === 1) && !up.some((u) => u.faded < 1)) break;
      if ([...at.querySelectorAll("img, canvas, video")].some((m) => m.checkVisibility({ visibilityProperty: true }) && holds(m.getBoundingClientRect(), x, y))) return null;
      const beside = []; // what is laid over its neighbours has them behind it (the menu button in a channel's row)
      if (s.position === "absolute") for (let by = at.previousElementSibling; by; by = by.previousElementSibling) if (shown(by) && holds(by.getBoundingClientRect(), x, y)) beside.unshift(read(style(by).backgroundColor), ...drawn(by, x, y));
      if (beside.length) up.unshift({ grounds: beside, faded: 1 });
    }
    const paint = (i, under) => {
      if (i === up.length) return [over(colour, under), under];
      const inside = paint(i + 1, up[i].grounds.reduce((u, c) => over(c, u), under));
      return inside.map((c) => over([...c.slice(0, 3), up[i].faded], under));
    };
    return paint(0, [255, 255, 255, 1]);
  };
  const name = (n) => { const one = (x) => x.id ? `#${x.id}` : `${x.localName}${[...x.classList].map((c) => `.${c}`).join("")}`, up = n.parentElement; return n.id || !up ? one(n) : `${up.id || !up.parentElement ? "" : `${one(up.parentElement)} > `}${one(up)} > ${one(n)}`; };
  const hex = (c) => `#${c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
  const found = { count: 0, bad: [] };
  const judge = (n, says, pair, least) => {
    if (!pair) return;
    const got = ratio(...pair);
    found.count++;
    if (got < least) found.bad.push(`${name(n)} "${says.trim().replace(/\s+/g, " ").slice(0, 24)}" ${hex(pair[0])} on ${hex(pair[1])} ${got.toFixed(2)} (${least})`);
  };
  const middle = (r) => [r.left + r.width / 2, r.top + r.height / 2];
  const words = (n, says, s, r) => { const size = parseFloat(s.fontSize); judge(n, says, seen(read(s.color), n, ...middle(r)), size >= 24 || (size >= 18.66 && s.fontWeight >= 700) ? 3 : 4.5); };
  const root = document.querySelector(within), mid = root.getBoundingClientRect(),
    modal = root.matches("dialog:modal") ? document.elementFromPoint(...middle(mid))?.closest("dialog") : [...document.querySelectorAll("dialog:modal")].at(-1); // the one on top need not be the last in the page
  if (modal && !modal.contains(root)) throw new Error(`${within} is under #${modal.id}`);
  const OUT = ".sr, [aria-hidden=true], :disabled, [aria-disabled=true], option, script, style";
  const out = (n) => n.closest(OUT) || n.closest("label")?.control?.disabled || !shown(n);
  const all = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), range = document.createRange();
  for (let text; (text = all.nextNode());) {
    const n = text.parentElement;
    if (!text.data.trim() || n.localName === "textarea" || out(n)) continue;
    range.selectNodeContents(text);
    const r = [...range.getClientRects()].find((x) => x.width > 1 && x.height > 1);
    if (r) words(n, text.data, style(n), r);
  }
  for (const n of root.querySelectorAll("input:not([type=checkbox], [type=radio], [type=file], [type=range]), textarea, select")) {
    const says = n.selectedOptions?.[0]?.text || n.value || n.placeholder;
    if (says && !out(n)) words(n, says, style(n, n.value || n.selectedOptions ? null : "::placeholder"), n.getBoundingClientRect());
  }
  if (shapes) for (const n of root.querySelectorAll(shapes)) if (shown(n)) judge(n, "", seen(read(style(n).backgroundColor), n.parentElement.closest("button"), ...middle(n.getBoundingClientRect())), 3);
  if (rings) {
    const before = document.activeElement;
    for (const n of root.querySelectorAll(rings)) {
      n.focus({ preventScroll: true, focusVisible: true });
      if (document.activeElement !== n || !shown(n)) continue;
      const s = style(n), within = parseFloat(s.outlineOffset) < 0; // on itself, or around it
      judge(n, "its ring", s.outlineStyle === "none" || !parseFloat(s.outlineWidth) ? [[0, 0, 0], [0, 0, 0]] : seen(read(s.outlineColor), within ? n : n.parentElement, ...middle(n.getBoundingClientRect())), 3);
    }
    before?.focus?.({ preventScroll: true });
  }
  return found;
}, [within, shapes, rings]);
// A thread beside its channel, or over it: a ground of its own, one block for the message it is about, a bar beside that message in the channel.
for (const [size, options] of [["wide", { viewport: { width: 1440, height: 900 } }], ["narrow", { viewport: { width: 960, height: 800 } }], ["phone", { ...PHONE, viewport: { width: 390, height: 844 } }]]) for (const picked of ["light", "dark"]) await part(`a thread looks apart, ${size}, ${picked}`, { ...options, picked, reducedMotion: "reduce" }, async (b) => {
  const { page, $, p } = b, phone = size === "phone", say = (what, ...is) => check(`a thread looks apart, ${size}, ${picked}: ${what}`, ...is), CODE = "先跑 `make plan`：\n```\n09:30 科博館\n```";
  busy(p);
  const [first] = p.tables.messages, ann = { sender_kind: "human", sender_agent_id: null, sender_user_id: "u2", hop: 0 }, me = { ...ann, sender_user_id: U }, add = (id, ago, body, more) => p.tables.messages.push({ ...first, id, body, created_at: iso(ago), ...more });
  p.tables.messages.splice(0); add("q", 21, LONG, ann); add("r", 20, CODE, { reply_to_id: "q" }); add("own", 19, "我的 `make plan`", me); add("bare", 18, "我可以開車", ann); add("liked", 17, "我也可以"); add("told", 16, "@scout 查停車場", ann);
  add("t1", 9, "先訂票嗎？", { ...ann, thread_root_id: "r" }); add("t2", 8, "週六人很多", { ...ann, thread_root_id: "r" }); add("t3", 7, CODE, { thread_root_id: "r", reply_to_id: "t1" }); add("t4", 1, "用 `make plan`，@scout 再看一次", { ...me, thread_root_id: "r" });
  p.tables.message_reactions.splice(0, Infinity, { message_id: "liked", channel_id: CH, emoji: "👍", user_id: U, agent_id: null, created_at: iso(1) });
  p.tables.message_state_log = ["dispatched", "processing"].map((state, i) => ({ id: i + 1, message_id: "t4", channel_id: CH, connector_id: "k1", state, reason_code: null, detail: {}, at: iso(1) }));
  p.tables.message_state_log.push(...["dispatched", "replied"].map((state, i) => ({ ...p.tables.message_state_log[0], id: i + 3, message_id: "told", state })));
  p.rpc.channel_threads = ({ p_root_ids: ids }) => [200, ids.filter((x) => x === "r").map((root_id) => ({ root_id, replies: 4, last_at: iso(1), people: [{ user_id: "u2", agent_id: null }], seen_at: iso(1), unread: 0 }))];
  p.rpc.thread_seen = () => [200, null];
  await enter(b);
  await page.evaluate(() => { // colours as they are drawn: the browser works out color-mix() and var()
    const pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true }), rgb = (c) => { pen.clearRect(0, 0, 1, 1); pen.fillStyle = c; pen.fillRect(0, 0, 1, 1); return [...pen.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    const light = (c) => { const [r, g, b] = rgb(c).map((v) => v / 255).map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
    window.ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return Math.round((x + .05) / (y + .05) * 100) / 100; };
    window.one = (q) => document.querySelector(q); window.css = (q, pseudo) => getComputedStyle(one(q), pseudo); window.ground = (q) => css(q).backgroundColor; window.at = (q) => one(q).getBoundingClientRect();
    window.line = (q) => /^(.*?\)) 0px 0px 0px 1px inset$/.exec(css(q).boxShadow)?.[1]; // the thin line around it
  });
  const open = async (id) => {
    if (await $("#thread").isVisible()) { await $("#thread-close").click(); await $("#thread").waitFor({ state: "hidden" }); }
    await $(`#messages [data-id=${id}] .more-btn`).evaluate((n) => n.click()); await $("#msg-menu button").first().evaluate((n) => n.click());
    await $(`#thread [data-id=${id}]`).waitFor(); await page.waitForLoadState("networkidle"); await page.mouse.move(0, 0);
  };
  const readable = async (what) => { const { bad, count } = await contrasts(page, "#thread"); say(`${what}: all there is to read can be read`, count > 5 && !bad.length, [count, bad]); };
  const flat = async (what) => { const got = await page.evaluate(() => [...document.querySelectorAll("html, #messages, #thread, #thread [data-part=messages]")].filter((n) => n.scrollWidth > n.clientWidth).map((n) => n.id || n.dataset.part || n.localName)); say(`${what}: nothing moves sideways`, !got.length, got); };
  // The bar in the channel: whole, and as high as what is seen of the message.
  const bar = async (id, last) => {
    const got = await page.evaluate(([id, last]) => {
      one(`#messages [data-id=${id}]`).scrollIntoView({ block: "nearest" });
      const li = `#messages [data-id=${id}]`, s = css(li, "::after"), of = at(li), marked = [...document.querySelectorAll(".msg")].filter((n) => getComputedStyle(n, "::after").content !== "none").map((n) => n.dataset.id).join();
      return { marked, there: document.elementFromPoint(of.left + parseFloat(s.left) + 2, of.bottom - parseFloat(s.bottom) - 4)?.dataset.id, color: ratio(s.backgroundColor, ground("#channel")), wide: s.width, left: of.left + parseFloat(s.left) - at("#messages").left, top: parseFloat(s.top), end: of.bottom - parseFloat(s.bottom) - at(`${li} ${last}`).bottom };
    }, [id, last]);
    say(`${id}: only it has a bar in the channel, that can be seen, whole`, got.marked === id && got.there === id && got.color >= 3 && got.wide === "4px" && got.left >= 0 && got.top === 0, got);
    say(`${id}: the bar ends where what is in sight does (${last}), not under buttons that are not`, got.end >= -1 && got.end <= 14, got);
  };
  // The block: from side to side, with one thin line around it and no bubble in it.
  const block = async (id) => {
    const got = await page.evaluate((id) => {
      const li = `#thread [data-id=${id}]`, s = css(`${li} > .text`), of = at(li), all = at("#thread"), face = one(`${li} > .avatar > *`);
      return { apart: ground(li) === ground("#channel"), line: !!line(li), sides: [of.left - all.left, all.right - of.right], bubble: [s.backgroundColor, s.boxShadow, s.borderRadius, s.paddingLeft, s.paddingRight].join(), tail: face ? getComputedStyle(face, "::after").content : "none", code: one(`${li} code`) && ground(`${li} code`) === ground("#thread"),
        face: face && Math.round(at(`${li} > .text`).top - face.getBoundingClientRect().top) };
    }, id);
    say(`${id}: its message is one block, with no bubble in it`, got.apart && got.line && got.sides.every((x) => x >= 4 && x <= 16) && got.bubble === "rgba(0, 0, 0, 0),none,0px,0px,0px" && got.tail === "none" && got.code !== false, got);
    if (["bare", "told"].includes(id)) say(`${id}: the face is level with what is said`, Math.abs(got.face) <= 2, got); // short, so nothing is scrolled
  };

  await open("r"); await $("#messages .thread-row").waitFor({ state: "attached" }); await $("#thread .dots").waitFor(); await readable("answers"); await flat("answers"); await block("r"); if (!phone) await bar("r", ".thread-row");
  const whole = await page.evaluate(() => ({ where: one("#thread-where").checkVisibility() && one("#thread-where").textContent, apart: ground("#thread") !== ground("#channel"),
    edge: ["#thread", "#channel"].map((x) => ratio(css("#thread").borderLeftColor, ground(x))), edgeWide: css("#thread").borderLeftWidth, field: ["#thread", "#thread [data-part=composer-row]"].map((x) => ratio(css("#thread [data-part=composer-row]").borderTopColor, ground(x))),
    first: ground('#messages [data-id="q"] > .text') === css("html").getPropertyValue("--bubble").trim() }));
  say("its head names the channel", whole.where === "# general", whole);
  say("its ground is not that of the channel, and the line between them and that of its box can be seen", whole.apart && (phone || (whole.edgeWide === "1px" && whole.edge.every((x) => x >= 3))) && whole.field.every((x) => x >= 3), whole);
  const parts = await page.evaluate(() => {
    one("#thread [data-id=t1]").insertAdjacentHTML("beforeend", '<span class="file-chip">plan.csv</span>'); // as while a file is on its way
    const chip = ground("#thread .file-chip") !== ground("#thread") && !!line("#thread .file-chip"); one("#thread .file-chip").remove();
    const li = (id) => `#thread [data-id=${id}]`, on = (q, under) => ground(q) !== ground(under), filter = (q, pseudo) => css(q, pseudo).filter;
    return { bubble: on(`${li("t1")} > .text`, "#thread") && !!line(`${li("t1")} > .text`), letter: ground(`${li("t1")} .person`) === ground(`${li("t1")} > .text`) && !!line(`${li("t1")} .person`), dots: on("#thread .dots", "#thread") && !!line("#thread .dots"), day: !on("#thread .day", "#thread"), mine: !!line(`${li("t4")} > .text`),
      tails: [filter(`${li("t1")} > .avatar > *`, "::after"), filter("#thread .dots", "::before")].every((x) => x.startsWith("drop-shadow")), follows: css(`${li("t2")}.cont`, "::before").backgroundColor === ground("#thread"),
      code: [`${li("t3")} pre`, `${li("t3")} code:not(pre *)`].every((q) => ground(q) === ground("#thread")), file: chip, mineCode: on(`${li("t4")} code`, `${li("t4")} > .text`) };
  });
  for (const [what, ok] of Object.entries(parts)) say(`it can be told from what is under it: ${what}`, ok, parts);
  // What the message answers: one line, until it is opened.
  const quote = $("#thread [data-id=r] .quote"), high = () => quote.evaluate((n) => ({ lines: Math.round(n.querySelector(".quote-gist").getBoundingClientRect().height / parseFloat(getComputedStyle(n.querySelector(".quote-gist")).lineHeight)), name: n.querySelector("b").getBoundingClientRect(), gist: n.querySelector(".quote-gist").getBoundingClientRect(), more: n.querySelector(".i").getBoundingClientRect(), time: n.querySelector(".when").checkVisibility() }));
  const folded = await high(), one = folded.lines === 1 && folded.name.right <= folded.gist.left && folded.gist.right <= folded.more.left && !folded.time && Math.abs(folded.name.top - folded.gist.top) < 6;
  say("what it answers takes one line, the name and the words", one, folded);
  await $("#thread [data-id=t2] .reply-btn").evaluate((n) => n.click());
  say("what is answered stands on a ground of its own", await page.evaluate(() => ground("#thread [data-part=reply-to]") !== ground("#thread")));
  if (!phone) for (const what of ["#thread-close", "#thread [data-id=t2] .reply-btn", "#thread [data-id=t2] .react-btn", "#thread [data-id=t2] .more-btn"]) {
    if (what !== "#thread-close") await $("#thread [data-id=t2] > .text").hover();
    await $(what).hover({ force: true }); say(`the mouse on ${what.split(" ").at(-1)} is seen`, await page.evaluate((q) => ![ground("#thread"), "rgba(0, 0, 0, 0)"].includes(ground(q)), what));
  }
  await shot(b, `thread-look-${size}-${picked}`);
  for (const [id, last] of [["own", ".when"], ["bare", ".text"], ["liked", ".reaction"], ["told", ".chain"]]) {
    await open(id); await flat(id); await block(id); if (!phone) await bar(id, last);
    if (id === "bare" && !phone) { const spare = await page.evaluate(() => at("#thread [data-id=bare]").bottom - at("#thread [data-id=bare] > .text").bottom); say("there is little room under the message for buttons that are not in sight", spare <= 42, spare); }
  }
  await readable("no answer yet");
});
const mode = (page) => page.evaluate(() => document.documentElement.dataset.mode);
// All there is to read, once: every screen is shown and handed to sweep(where, within, what has to be there, ...).
async function tour(b, sweep) {
  const { page, $, p } = b;
  const drawer = async () => { if (await $("body.side-drawer:not(.menu-open)").count()) await $("#menu").click(); };
  const unfold = (within) => $(`${within} details`).evaluateAll((list) => list.forEach((n) => { n.open = true; }));
  // A bot's page may be drawn anew at any time, with its <details> shut: they are opened in the same step, then and from
  // then on, before anything can look.
  const keepUnfolded = (within) => page.evaluate((within) => {
    const root = document.querySelector(within), open = () => { for (const n of root.querySelectorAll("details:not([open])")) n.open = true; };
    new MutationObserver(open).observe(root, { childList: true, subtree: true }); open();
  }, within);
  const shut = (id) => $(`#${id} .sheet-close:visible`).click(), bot = async (name) => { await drawer(); await $("#bots li.bot").filter({ hasText: name }).click(); };
  busy(p);
  const [, coder, , ada, planner] = p.tables.connectors; // with Scout, who is well, and Writer, who is away: every dot there is
  p.tables.connectors.push({ ...coder, id: "k6", agent_id: "a6", capabilities: ["mcp"], last_heartbeat_at: iso(900), last_poll_at: iso(900) }); // Newcomer comes by now and then
  coder.self_status = "busy"; ada.self_status = "model_auth_failed"; Object.assign(planner, { last_heartbeat_at: iso(150), last_poll_at: iso(150) });
  p.tables.channel_briefs = []; p.tables.channels = deletable(p.tables.channels);
  p.tables.channel_members.push({ id: "g-u2", kind: "human", user_id: "u2", agent_id: null, channel_id: CH, workspace_id: WS, permission: "post" });
  for (const [id, sender_user_id, ago] of [["w1", "u2", 86], ["w2", U, 85]]) p.tables.messages.push({ ...p.tables.messages[0], id, sender_kind: "human", sender_agent_id: null, sender_user_id, hop: 0, body: "@小安 和 @阿明 一起去", created_at: iso(ago), mentioned_people: [{ id: U, at: 0, len: 3 }, { id: "u2", at: 6, len: 3 }] });
  await enter({ page, $ }); await $("#channel-faces .face").first().waitFor();
  for (const [id, state] of [["m14", "done"], ["m16", "failed"]]) { await $(`[data-id="${id}"] .point-btn`).click(); await $(`.point.${state}`).waitFor(); }
  p.down = true;
  await $("#body").fill("送不出去的"); await $("#send-btn").click(); await $(".out-failed").waitFor();
  p.down = false;
  await $("#attach-input").setInputFiles(pick("photo.png", "paper.pdf")); await $("#messages .msg:has(.reply-btn)").last().hover(); await $("#messages .reply-btn").last().click(); await $("#body").fill("@"); await $("#mention-list [role=option]").first().waitFor();
  await unfold("#messages"); await $(".eyes-open").evaluateAll((all) => all.forEach((n) => n.click()));
  await sweep("the conversation", "#channel", [".msg.me .text", ".msg:not(.me) .text", ".msg .text code", ".msg .text table", ".fold-btn", ".msg:not(.me) .point-btn", ".msg.me .point-btn", ".point.failed .small-btn", ".point.done", ".point.failed", ".name-btn", ".quote", ".reaction", ".box > summary", ".box .group.stuck", ".box .group.fail", ".box .group.done", ".box .group-head", ".eyes", ".eyes .badge", ".eyes-all .step", ".card", ".file-main", ".notice-line", ".out-failed", "#reply-to", "#attach-list .tile", "#mention-list [role=option]", "#mention-list .person", ".msg:not(.me) .at-me", ".msg:not(.me) .at-person:not(.at-me)", ".msg.me .at-me", ".msg.me .at-person:not(.at-me)"]);
  await $("#body").fill(""); await holdUndo(page); await $("#attach-list .x").last().click(); await page.mouse.move(0, 0);
  await sweep("a file taken out", "#undo", ["#undo-said", "#undo-btn"], undefined, "button"); await $("#undo-btn").hover(); await sweep("a file taken out, the mouse on undo", "#undo", ["#undo-btn"]); await $("#undo-btn").click(); await page.evaluate(() => window.runUndo());
  await drawer();
  await sweep("the side", "#sidebar", ["#channels .active", "#bots .off", ".face .dot.ok", ".face.busy .dot.warn", ".face:not(.busy) .dot.warn", ".face .dot.bad", ".face .dot:not(.ok, .warn, .bad)", "#ws-name", "#me", "#me-line", "#set-open"], ".face .dot", "button");
  await $("#me").click(); await sweep("the account menu", "#account-menu", ["#account-name", "#account-mail", "[data-lang]", "#signout"], undefined, "button"); await page.keyboard.press("Escape");
  p.rpc.my_workspaces = fiveOf(2);
  await $("#ws-name").focus(); await page.keyboard.press("Enter"); await $("#ws-menu .news").first().waitFor(); await sweep("the workspaces", "#ws-menu", ["[aria-checked=true]", "b", "small", ".news", "[aria-disabled=true]"], undefined, "button"); await page.keyboard.press("Escape");
  await $("#set-open").click(); if (await $("#set-main").isHidden()) await sweep("the kinds of settings", "#settings-sheet", ["#set-nav button", "#people-count"]);
  const kind = async (id) => { if (await $("#set-back").isVisible()) await $("#set-back").click(); await $(`#${id}-open`).click(); };
  await kind("me"); await $("#devices-others").waitFor(); await sweep("the account", "#settings-sheet", ["#me-input", ".to-account", "#devices .pill", "small", "#devices li button", "#devices-others", "#devices .help", "#assistants-all summary"]);
  await kind("look"); await sweep("general and appearance", "#settings-sheet", [".seg label", ".help"]);
  await kind("people"); await $("#ws-people .member").first().waitFor(); await sweep("the members", "#settings-sheet", [".member", "#link-uses", ".picks label"]);
  await kind("audit"); await $("#audit-list li").first().waitFor(); await unfold("#set-audit");
  await sweep("the audit log", "#settings-sheet", ["#audit-list li", "#audit-kind", "#audit-more"]); await shut("settings-sheet");
  await drawer(); await $("#new-open").click(); await $("#new-channel-submit").click();
  await sweep("a new channel, with an error", "#new-sheet", ["#new-channel-msg:not(:empty)", "#new-channel-bots label", ".prefixed", "#new-channel-submit"]); await shut("new-sheet");
  await drawer(); await $("#add-open").click(); await sweep("adding a bot", "#add-sheet", [".choice small", "#pick-pair"]);
  await $("#pick-code").click(); await sweep("adding a bot, its name", "#add-sheet", ["#add-steps li", "#connect-name", "#connect-submit"]);
  await $("#connect-name").fill("Newcomer"); await $("#connect-submit").click(); await $("#connect-copy-prompt").waitFor();
  await $("#connect-copy-prompt").click(); await $("#connect-copy-prompt.done").waitFor(); await unfold("#add-sheet");
  await sweep("adding a bot, what to tell it", "#add-sheet", [".status-box", "#way-other", "#connect-note", "#connect-prompt", ".do-steps .done", ".full-text summary"]); await shut("add-sheet");
  await keepUnfolded("#bot-sheet");
  for (const [name, ...must] of [["Scout", "#bot-state", ".fix", ".cmd", "[data-id^=channels] summary b"], ["Ada", "#bot-state", ".fix"]]) {
    await bot(name); for (const x of must) await $(`#bot-sheet ${x}`).first().waitFor(); // in sight: the new version is read meanwhile
    await sweep(`a bot, ${name}`, "#bot-sheet", must);
    for (const [page, what] of [["set", ".set-rows .now"], ["rights", ".guard th"], ["link", ".danger-zone button"]]) { await $(`#bot-tab-${page}`).click(); await $(`#bot-page-${page} ${what}`).first().waitFor(); await sweep(`a bot, ${name}, ${page}`, "#bot-sheet", [what]); }
    await shut("bot-sheet");
  }
  if (await $("body.menu-open").count()) await $("#menu-close").click();
  await $("#channel-gear").click(); await $("#channel-pause").waitFor({ state: "attached" }); await page.waitForLoadState("networkidle");
  await sweep("the channel's settings", "#channel-sheet", ["#channel-manage-people", "#channel-bots .rows > button", await $("#channel-side").isVisible() ? "#room-manage" : "#channel-pause"]);
  await $('#channel-bots [data-row="a1"]').click(); await $("#bot-body .remove-bot").first().waitFor({ state: "attached" }); await unfold("#bot-sheet"); await sweep("a bot, from the channel's members", "#bot-sheet", [".duty-form textarea", ".remove-bot", ".add-seat", ".pill.you"]);
  await $("#bot-tab-rights").click(); await unfold("#bot-sheet"); await sweep("what a bot may do in each channel", "#bot-sheet", [".guards label", "[data-id^=each] summary b"]); await shut("bot-sheet");
  for (const [id, ...shows] of [["brief", "#brief-edit"], ["limits", "#channel-budget"], ["manage", "#channel-pause", "#channel-delete"]]) { await toRoom(b, id); await sweep(`the channel's settings, ${id}`, "#channel-sheet", shows); }
  await shut("channel-sheet");
  await $("#search-open").click(); await $("#search-jumps .hit").first().waitFor(); await sweep("searching, before a word", "#search-sheet", [".hit", "#search-text", "#search-all"]);
  p.rpc.search_messages = p.tables.messages.slice(0, 3); await $("#search-text").fill("檔案"); await $("#search-results .hit").first().waitFor();
  await sweep("searching, with hits", "#search-sheet", ["#search-results .hit", "#search-results mark", "#search-here", ...(await $("body.side-drawer").count() ? [] : [".hit[aria-selected=true]"])]);
  await $("#search-close").click();
}
const LOOK = { reducedMotion: "reduce", fine: CHAT.fine, answers: CHAT.answers }; // reduce: nothing is caught halfway through a movement
const THEMES = ["blue", "green", "pink", "purple", "amber"];
// Sweeps a screen in each of the modes; `device` says which the device has.
const sweeper = ({ page }, size, modes) => async (where, within, must, ...more) => {
  for (const device of modes) {
    await page.emulateMedia({ colorScheme: device });
    const on = await until(async () => await mode(page) === device);
    const none = await page.evaluate(([within, must]) => must.filter((s) => ![...document.querySelector(within).querySelectorAll(s)].some((n) => n.checkVisibility({ visibilityProperty: true }))), [within, must]);
    const picks = await page.$$eval("input[name=theme]", (all) => all.map((n) => n.value)), themes = picks.length ? picks : THEMES; // the about page has none to pick
    const bad = [];
    let count = 0;
    for (const theme of [...themes, "blue"]) { // blue again: it is what stays
      await page.evaluate((x) => { document.documentElement.dataset.theme = x; }, theme);
      const got = await contrasts(page, within, ...more);
      count += got.count; bad.push(...got.bad.map((x) => `${theme}: ${x}`));
    }
    check(`contrast: ${where}, ${device}, ${size}, every set of colours: enough for all of ${count}`, on && count && !bad.length && !none.length, [...new Set(bad), ...none.map((s) => `not there: ${s}`)].map((x) => `\n  ${x}`).join(""));
  }
};
await Promise.all([
  // From the first moment: what <html> says when <body> comes, and the ground of every frame.
  ...[["the device in dark", { colorScheme: "dark" }], ["the device in light, dark picked", { colorScheme: "light", picked: "dark" }]].map(([name, options]) => part(`no flash, ${name}`, options, async (b) => {
    const { page } = b;
    await page.addInitScript(() => {
      const seen = window.firstSeen = { order: [], grounds: [] }, note = (list, x) => { if (list.at(-1) !== x) list.push(x); };
      new MutationObserver((all) => { for (const m of all) { if (m.type === "attributes") note(seen.order, document.documentElement.dataset.mode); for (const n of m.addedNodes) if (n.localName === "body" || n.rel === "stylesheet") note(seen.order, n.localName); } })
        .observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-mode"] });
      const frame = () => { if (document.body) note(seen.grounds, getComputedStyle(document.body).backgroundColor); requestAnimationFrame(frame); };
      requestAnimationFrame(frame);
    });
    await enter(b);
    const { order, grounds, dark } = await page.evaluate(() => {
      const n = document.body.appendChild(document.createElement("p")); n.style.background = "var(--paper)";
      return { ...window.firstSeen, dark: document.documentElement.dataset.mode === "dark" && getComputedStyle(n).backgroundColor };
    });
    check(`no flash, ${name}: it is dark before style.css and the page are there`, order.join().startsWith("dark,link,body") && !order.includes("light"), order);
    check(`no flash, ${name}: and every frame is`, grounds.join("|") === dark && dark !== "rgb(255, 255, 255)", { grounds, dark });
  })),
  part("light or dark", { ...LOOK, colorScheme: "light" }, async (b) => {
    const { page, $ } = b, device = (colorScheme) => page.emulateMedia({ colorScheme }), is = (want) => until(async () => await mode(page) === want, 2000);
    const bar = () => page.evaluate(() => [document.querySelector("meta[name=theme-color]").content, getComputedStyle(document.documentElement).getPropertyValue("--bg-sidebar").trim()]);
    const open = async () => { await $("#set-open").click(); await $("#look-open").click(); }, picked = () => $("input[name=mode]:checked").evaluateAll((all) => all.map((n) => n.value).join());
    await enter(b);
    const [light, side] = await bar();
    await device("dark");
    check("light or dark: it follows the device while the page is open", side && await is("dark"), await mode(page));
    const [dark, darkSide] = await bar();
    check("light or dark: the bar of the window has the colour of the left side in both", light === side && dark === darkSide && light !== dark, { light, side, dark, darkSide });
    await open();
    check("light or dark: at first the device is what is picked", await picked() === "system", await picked());
    await $("input[name=mode]").nth(0).focus(); await page.keyboard.press("ArrowDown");
    check("light or dark: with the keyboard, light is picked and wins over the device", await is("light") && await picked() === "light" && (await bar())[0] === light, [await mode(page), await picked(), await bar()]);
    await device("light"); await device("dark"); await page.waitForTimeout(100);
    check("light or dark: also when the device changes", await mode(page) === "light", await mode(page));
    await enter(b); await page.reload(); await $("#messages .msg").first().waitFor();
    check("light or dark: a reload keeps it", await mode(page) === "light" && (await bar())[0] === light, [await mode(page), await bar()]);
    await open();
    check("light or dark: and the sheet says so", await picked() === "light", await picked());
    await $("input[name=mode]").nth(1).focus(); await page.keyboard.press("ArrowUp");
    check("light or dark: back to the device", await is("dark") && await picked() === "system", [await mode(page), await picked()]);
    await device("light");
    check("light or dark: which it follows again", await is("light"), await mode(page));
    const theme = () => page.evaluate(() => [document.documentElement.dataset.theme, document.querySelector("input[name=theme]:checked")?.value, getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()]);
    const [blue, , was] = await theme();
    await $("input[name=theme][value=pink]").check();
    const [pink, , now] = await theme(), [colour] = await bar();
    check("colours: blue at first; picking another changes the page and the bar at once", blue === "blue" && pink === "pink" && now !== was && colour !== light, [blue, pink, was, now, colour]);
    const samples = await $(".swatch").evaluateAll((all) => all.map((n) => getComputedStyle(n).getPropertyValue("--accent").trim()));
    check("colours: each sample shows its own", new Set(samples).size === 5 && samples[0] === was && samples[2] === now, samples);
    await page.reload(); await $("#messages .msg").first().waitFor();
    check("colours: a reload keeps it, and the mode stays the device's", (await theme()).join() === ["pink", "pink", now].join() && (await bar())[0] === colour && await mode(page) === "light", await theme());
  }),
  part("contrast", { ...LOOK, colorScheme: "light" }, async (b) => {
    await tour(b, sweeper(b, "wide", ["light", "dark"]));
    // One colour made too weak, or all of the above proves nothing.
    await b.page.evaluate(() => document.documentElement.style.setProperty("--muted", "#777f87"));
    const { bad } = await contrasts(b.page, "#channel");
    check("contrast: a colour that is too weak is found", bad.length && bad.every((x) => x.includes("#777f87")), bad);
  }),
  part("a code that is over, and a brief that someone else changed", { ...PHONE, ...LOOK, fine: /status of 409/, viewport: { width: 390, height: 844 }, colorScheme: "light" }, async (b) => {
    const { page, $, p } = b, make = p.hub["/owner/connect"] ?? HUB["/owner/connect"], ch = p.tables.channels[0].id;
    p.hub = { ...p.hub, "/owner/connect": (body, p) => ({ ...(make?.(body, p) ?? { connect_code: "bdd_sample0000code" }), agent: { handle: "orca", display_name: "Orca" }, expires_at: new Date(Date.now() - 60000).toISOString() }),
      [`/owner/channels/${ch}/brief`]: () => [409, { message: "the brief was changed meanwhile: it is at version 4" }] };
    await enter(b);
    await $("#menu").click(); await $("#add-open").click(); await $("#pick-code").click(); await $("#connect-form input").first().fill("Orca"); await $("#connect-submit").click();
    await $("#connect-status.bad").waitFor();
    const { bad, count } = await contrasts(page, "#add-code .row.end");
    check("a code that is over: the button for a new one can be read", count && !bad.length && await $("#connect-again.primary").count() === 1, bad);
    await $("#add-sheet .sheet-head button").last().click(); await page.keyboard.press("Escape"); await page.reload(); await $("#messages .msg").first().waitFor();
    await $("#channel-gear").click(); await toRoom(b, "brief"); await $("#brief-edit").click(); await $("#channel-brief .primary").click();
    const said = $("#channel-brief form [role=status]", { hasText: "剛才有人改了" }); await said.waitFor();
    const [mine, form] = [await said.boundingBox(), await $("#channel-brief form").boundingBox()];
    check("a brief that someone else changed: that is said across the whole form", mine.width > form.width * 0.9, { mine, form });
  }),
  part("contrast, phone", { ...PHONE, ...LOOK, viewport: { width: 390, height: 844 }, colorScheme: "dark" }, (b) => tour(b, sweeper(b, "phone", ["dark"]))),
  part("contrast, signing in", { ...LOOK, signedIn: false, app: true, colorScheme: "light", answers: (p, req) => req.url().includes("/auth/v1/otp") ? [500, { message: "down" }] : answer(p, req) }, async (b) => {
    const { page, $ } = b;
    await page.goto(home); await $("#login").waitFor();
    await $("#email").fill("demo@example.com"); await $("#login-send").click(); await $("#login-msg:not(:empty)").waitFor();
    const must = ["h1", "#email", "#login-send", "#login-msg", "#login-about", "[data-lang]", ".help"];
    await sweeper(b, "wide", ["light", "dark"])("signing in", "#login", must);
    await page.setViewportSize({ width: 390, height: 844 });
    await sweeper(b, "phone", ["dark"])("signing in", "#login", must);
  }),
  part("contrast, about", { ...LOOK, signedIn: false, colorScheme: "light" }, async (b) => {
    const { page, $ } = b;
    await page.goto(`${home}about/`); await $("#stuck code").waitFor({ state: "attached" });
    await $("details").evaluateAll((all) => all.forEach((n) => { n.open = true; }));
    for (const [size, viewport] of [["wide", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
      await page.setViewportSize(viewport);
      await sweeper(b, size, ["light", "dark"])("what Botdle is", "body", ["h1", ".ab-cta", ".ab-note", ".ab-demo .chain", ".ab-privacy p", "summary", "#stuck", ".ab-foot a"], undefined, "a, summary");
    }
  }),
]);

// The page reads everything again and is drawn anew while the mouse button is down: the click still counts.
async function pressThroughRead({ page, $ }, target, change, at) {
  await target.hover(at && { position: at });
  await page.mouse.down();
  const drawn = await change();
  await page.evaluate(() => window.dispatchEvent(new Event("focus"))); // as on coming back to the window
  const redrawn = await until(() => drawn.count());
  await page.mouse.up();
  return !!redrawn;
}
// The language on the sign-in page: small and in the same corner in every state of that page, and over nothing.
const cornerNow = ({ page }) => page.evaluate(async () => {
  const login = document.getElementById("login"), lang = login.querySelector(".lang"), out = { over: [], at: [] };
  for (const to of [0, login.scrollHeight]) { // where it is on the page, so also: it goes along when that is scrolled
    login.scrollTop = to;
    const box = (r) => ({ left: r.left, right: r.right, top: r.top + login.scrollTop, bottom: r.bottom + login.scrollTop }), mine = box(lang.getBoundingClientRect()), range = document.createRange();
    out.at.push([login.getBoundingClientRect().right - mine.right, mine.top].map(Math.round).join());
    // The whole picture: what is said there can be anywhere in it, but for its first 12px (put() in home.js).
    const art = document.getElementById("login-art").getBoundingClientRect(), rects = [["#login-art", new DOMRect(art.x, art.y + 12, art.width, art.height - 12)]], walk = document.createTreeWalker(document.getElementById("login-card"), NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode());) {
      if (n.nodeType === 3 && n.data.trim() && n.parentElement.checkVisibility()) { range.selectNodeContents(n); rects.push(...[...range.getClientRects()].map((r) => [n.data.trim().slice(0, 20), r])); }
      else if (n.nodeType === 1 && n.matches("input, button, a, .status-box") && n.checkVisibility()) rects.push([n.id || n.className, n.getBoundingClientRect()]);
    }
    out.seen = rects.length;
    for (const [name, r] of rects) { const o = box(r); if (r.width && r.height && o.left < mine.right && o.right > mine.left && o.top < mine.bottom && o.bottom > mine.top) out.over.push(name); }
  }
  login.scrollTop = 0;
  const box = lang.getBoundingClientRect(), select = lang.querySelector("select"), s = select.getBoundingClientRect();
  return { ...out, box: { left: box.left, right: box.right, top: box.top }, says: [...lang.children].filter((n) => getComputedStyle(n).opacity !== "0").map((n) => n.textContent).join(""), width: Math.min(box.width, s.width), height: Math.min(box.height, s.height), type: parseFloat(getComputedStyle(select).fontSize), words: parseFloat(getComputedStyle(lang).fontSize),
    sideways: Math.max(...[document.documentElement, login].map((n) => n.scrollWidth - n.clientWidth)) };
});
// Its words, its icons and its ring against what they really lie on; and the list when it is open, against its own ground.
const cornerFaint = ({ page }) => page.evaluate(() => {
  const lang = document.querySelector("#login .lang"), r = lang.getBoundingClientRect(), style = (n) => getComputedStyle(n), select = lang.querySelector("select");
  const rgb = (text) => { const m = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(text); if (!m) throw new Error(`can't read the colour ${text}`); return m.slice(1).map(Number); };
  const light = (c) => c.map((v) => v / 255).map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [light(rgb(a)), light(rgb(b))].sort((m, n) => n - m); return (x + .05) / (y + .05); };
  const ground = style(document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2).find((n) => !lang.contains(n) && style(n).backgroundColor !== "rgba(0, 0, 0, 0)")).backgroundColor;
  const all = { words: ratio(style(lang.querySelector("[data-lang-name]")).color, ground), list: ratio(style(select.options[0]).color, style(select).backgroundColor) };
  for (const i of lang.querySelectorAll(".i")) all[i.className] = ratio(style(i).backgroundColor, ground);
  if (style(lang).outlineStyle !== "none") all.ring = ratio(style(lang).outlineColor, ground);
  const dark = document.documentElement.dataset.mode === "dark";
  return { all, low: Object.entries(all).filter(([, x]) => x < 4.5), scheme: style(select).colorScheme === (dark ? "dark" : "light") && (light(rgb(style(select).backgroundColor)) < .2) === dark };
});
for (const [size, options] of [["wide", {}], ["wide and low", { viewport: { width: 800, height: 360 } }], ["phone, 390", { ...PHONE, viewport: { width: 390, height: 844 } }], ["phone, 360", { ...TINY, locale: "en-US" }], ["phone on its side", { ...PHONE, viewport: { width: 667, height: 375 } }]]) await part(`sign-in language, ${size}`, { ...options, ...LOOK, signedIn: false, colorScheme: "light" }, async (b) => {
  const { page, $, context } = b, say = (what, ...more) => check(`sign-in language, ${size}: ${what}`, ...more), device = options.locale ? en : zhHant, kept = () => page.evaluate(() => localStorage.getItem("botdle.lang"));
  const states = {
    "the address": ["", "#login-form"], "a link that is too old": ["#error=access_denied&error_code=otp_expired", "#login-msg.error"], "a password": ["?signin=password", "#login-password"],
    "the button in the mail": ["?mail=en#token_hash=abc", "#login-link"], "an invite": ["#invite=tok", "#login-invited"], "the code": ["", "#login-form"],
  };
  const open = async (to, there) => { await page.evaluate(() => { sessionStorage.clear(); for (const k of Object.keys(localStorage)) if (k !== "botdle.lang") localStorage.removeItem(k); }); await page.goto("about:blank"); await page.goto(home + to); await $(there).waitFor(); };
  const walk = async (words, more = "", notched = 0) => {
    const all = {};
    for (const [name, [to, there]] of Object.entries(states)) {
      await open(to, there);
      if (name === "the code") { await $("#email").fill("demo@example.com"); await $("#login-send").click(); await $("#login-code").waitFor(); }
      all[name] = await cornerNow(b);
      if (process.env.SHOTS) await shot(b, `corner-${size}-${words.name === "English" ? "en" : "zh"}-${name}${more}`.replace(/[ ,]+/g, "-"));
    }
    const list = Object.values(all), tell = (f) => Object.entries(all).map(([name, x]) => `\n  ${name}: ${JSON.stringify(f(x))}`).join("");
    say(`${words.name}${more}, in the same corner in every state, also when it is scrolled`, new Set(list.flatMap((x) => x.at)).size === 1 && list.every((x) => x.box.top < notched + 10 && x.box.right > page.viewportSize().width - 100), tell((x) => [x.at, x.box]));
    say(`${words.name}${more}, over nothing in any state`, list.every((x) => x.seen > 4 && !x.over.length), tell((x) => x.over));
    say(`${words.name}${more}, it names the language in use`, list.every((x) => x.says === words.name), tell((x) => x.says));
    say(`${words.name}${more}, 44 to press, small to read, and 16 for an iPhone not to zoom in`, list.every((x) => x.width >= 44 && x.height >= 44 && x.words <= 14 && x.type >= 16), tell(({ width, height, words, type }) => ({ width, height, words, type })));
    say(`${words.name}${more}, nothing scrolls sideways`, list.every((x) => x.sideways <= 0), tell((x) => x.sideways));
    return list;
  };
  await page.goto(home); await $("#login").waitFor();
  await walk(device);
  // Another language: at once, and after the page is loaded again. Following the device again, it still says which one that is.
  const other = device === en ? zhHant : en, code = other === en ? "en" : "zh-Hant", pick = $("#login select[data-lang]"), title = () => $("#login h1").innerText();
  await open("", "#login-form"); await pick.selectOption(code);
  say("another one is there at once", (await cornerNow(b)).says === other.name && await title() === other.text["login.title"] && await kept() === code, await title());
  await page.reload(); await $("#login").waitFor();
  say("and after the page is loaded again", (await cornerNow(b)).says === other.name && await title() === other.text["login.title"] && await pick.inputValue() === code, await title());
  await walk(other);
  await open("", "#login-form"); await pick.selectOption("");
  const auto = async () => (await cornerNow(b)).says === device.name && await title() === device.text["login.title"] && await pick.inputValue() === "" && await kept() === null;
  say("the device's again: it says which that is, not that it follows", await auto(), await title());
  await page.reload(); await $("#login").waitFor();
  say("and that after the page is loaded again", await auto(), await title());
  say("following the device is in the list", (await pick.locator("option").allTextContents()).join() === [device.text["lang.auto"], zhHant.name, en.name].join(), await pick.locator("option").allTextContents());
  // With the keyboard it comes right before the form, and shows where one is.
  await $("#email").focus(); await page.keyboard.press("Shift+Tab");
  say("it comes before the form", await pick.evaluate((n) => n === document.activeElement), await page.evaluate(() => document.activeElement.outerHTML.slice(0, 80)));
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme }); await until(async () => await mode(page) === colorScheme);
    const bad = [];
    for (const theme of THEMES) {
      await page.evaluate((x) => { document.documentElement.dataset.theme = x; }, theme);
      const got = await cornerFaint(b);
      if (got.low.length || !got.all.ring || !got.scheme || Object.keys(got.all).length !== 5) bad.push([theme, got]);
    }
    say(`${colorScheme}: words, icons, the ring of the keyboard and the open list can be told from their ground`, !bad.length, bad);
    await shot(b, `corner-${size}-${colorScheme}-ring`.replace(/[ ,]+/g, "-"));
  }
  // Its row takes room above the card: what a press came to is seen all the same.
  const otp = "**/auth/v1/otp*", down = (route) => route.fulfill({ status: 500, headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" }, body: JSON.stringify({ message: "down" }) });
  await open("", "#login-form"); await context.route(otp, down);
  await $("#email").fill("demo@example.com"); await $("#login-send").click(); await $("#login-msg.error:not(:empty)").waitFor();
  const seen = () => $("#login-msg").evaluate((n) => { const r = n.getBoundingClientRect(); return [r.top, r.bottom, innerHeight].map(Math.round); }), [top, bottom, high] = await seen();
  say("why the mail was not sent is in view", top >= 0 && bottom <= high, [top, bottom, high]);
  await context.unroute(otp, down);
  if (engine !== "chromium") return; // only there can a notch be made
  const cdp = await context.newCDPSession(page), notch = options.isMobile && size !== "phone on its side" ? { top: 59, bottom: 34 } : { top: 20, left: 59, right: 59, bottom: 21 };
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: notch });
  const list = await walk(device, ", with a notch", notch.top);
  say("clear of the notch", list.every((x) => x.box.top >= notch.top && x.box.right <= page.viewportSize().width - (notch.right ?? 0)), list.map((x) => x.box));
});
await part("pressed while drawn", {}, async (b) => {
  const { page, $, p } = b;
  await enter(b);
  const [scout, coder] = p.tables.agents, conn = p.tables.connectors[1];
  let renamed = 0;
  const rename = () => { const name = `Scout ${++renamed}`; scout.display_name = name; return $("#bots li").filter({ hasText: name }); };
  const bot = $("#bots li").filter({ hasText: coder.display_name }), sheet = (id = "bot-sheet") => until(() => $(`#${id}`).isVisible(), 3000);
  const shut = async (id) => { if (await $(`#${id}`).isVisible()) await $(`#${id} .sheet-close:visible`).click(); };
  // Coder has a drawn face: its eyes follow the pointer, which is no change of the row.
  check("pressed: the page is drawn anew under a bot", await pressThroughRead(b, bot.locator("button"), rename));
  check("pressed: and the bot's window still opens", await sheet());
  await shut("bot-sheet");
  // A row that stays is the old element: what it opens has to be as it is now.
  await bot.evaluate((n) => { n.stayed = true; });
  conn.version = "botdle-py/0.12.7"; // in the window, not in the row
  const drawn = rename();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await drawn.waitFor();
  check("pressed: a row that says the same is the same element", await bot.evaluate((n) => n.stayed === true));
  await bot.locator("button").click();
  check("pressed: and opens the bot as it is now", await until(async () => (await $("#bot-page-link").textContent()).includes("0.12.7"), 3000));
  await shut("bot-sheet");
  conn.last_heartbeat_at = conn.last_poll_at = iso(86400);
  const gone = rename();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await gone.waitFor();
  check("pressed: a bot that stopped is marked asleep", await until(async () => await $("#bots li.bot.off .face.asleep").count() === 1));
  await page.waitForTimeout(100); // its animation is at another place by now
  check("pressed: the page is drawn anew under a sleeping bot", await pressThroughRead(b, bot.locator("button"), rename));
  check("pressed: and its window still opens", await sheet());
  await shut("bot-sheet");
  for (const what of ["name", "line", "face"]) { // WebKit drops the click when the text under the pointer is written again, also unchanged
    check(`pressed: the page is drawn anew under one's own ${what}`, await pressThroughRead(b, $(`#me-${what}`), rename, what === "face" ? undefined : { x: 6, y: 8 })); // on the letters
    check(`pressed: and the account menu still opens, from the ${what}`, await until(() => $("#account-menu").isVisible(), 3000));
    await page.keyboard.press("Escape"); await $("#account-menu").waitFor({ state: "hidden" });
  }
  check("pressed: the page is drawn anew under the gear", await pressThroughRead(b, $("#set-open"), rename));
  check("pressed: and the settings still open", await sheet("settings-sheet"));
});

await part("pressed while drawn, a channel", {}, async (b) => {
  const { $, p } = b;
  p.tables.channels.push({ ...p.tables.channels[0], id: "c-random", name: "random" });
  await enter(b);
  const another = () => { p.tables.channels.push({ ...p.tables.channels[0], id: "c-zeta", name: "zeta" }); return $("#channels li").filter({ hasText: "zeta" }); };
  check("pressed: the page is drawn anew under a channel", await pressThroughRead(b, $("#channels li").filter({ hasText: "random" }).locator("button").first(), another));
  check("pressed: and the channel still opens", await until(async () => await $("#channel-title").innerText() === "# random", 3000), await $("#channel-title").innerText());
});

await part("pressed while drawn, a bot to mention", {}, async (b) => {
  const { $, p } = b;
  await enter(b);
  const [scout, coder] = p.tables.agents;
  let renamed = 0;
  const rename = () => { const name = `Scout ${++renamed}`; scout.display_name = name; return $("#bots li").filter({ hasText: name }); };
  for (const who of [coder.handle, "all"]) {
    const row = $(`#mention-list [data-id="${who}"]`);
    await $("#body").fill("@"); await row.waitFor();
    check(`pressed: the page is drawn anew under @${who}`, await pressThroughRead(b, row, rename));
    check(`pressed: and @${who} is in the message`, await until(async () => await $("#body").inputValue() === `@${who} `, 3000), await $("#body").inputValue());
  }
});

await part("pressed while drawn, a bot's new name", {}, async (b) => {
  const { page, $, p } = b;
  await enter(b);
  const [scout, coder] = p.tables.agents;
  const rename = (a, name) => { a.display_name = name; return $("#bots li").filter({ hasText: name }); };
  await $("#bots li").filter({ hasText: coder.display_name }).locator("button").click();
  await $("#bot-tab-set").click();
  const button = $("#bot-body .rename"), field = $("#bot-body .rename-form input");
  check("pressed: the page is drawn anew under the button to rename", await pressThroughRead(b, button, () => rename(scout, "Scout 1")));
  check("pressed: and it still asks for the name", await until(() => field.isVisible(), 3000));
  if (await field.isVisible()) await $("#bot-body .rename-form button[type=button]").click();
  // The button stays the old element: the name it offers has to be the one of now.
  const drawn = rename(coder, "Coder 2");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await drawn.waitFor();
  await button.click();
  check("pressed: with the name as it is now", await field.inputValue() === "Coder 2", await field.inputValue());
});

// Something comes above or among the messages while the button is down, and it is let go beside it: the click still counts.
await part("pressed while it moves, a message that was not sent", { fine: CHAT.fine, answers: CHAT.answers }, async (b) => {
  const { page, $, p, call } = b, row = $("#messages .msg.out"), again = row.locator("button").first();
  p.tables.messages.length = 1; // few enough that all of them move
  await enter(b);
  const sent = () => call("POST", "/rest/v1/messages").length, top = async () => (await again.boundingBox()).y;
  p.down = true;
  await $("#body").fill("送不出去的"); await $("#send-btn").click(); await $(".out-failed").waitFor();
  const tip = () => page.evaluate(() => { document.getElementById("passkey-tip").hidden = false; });
  const hide = () => page.evaluate(() => { document.getElementById("passkey-tip").hidden = true; });
  const news = () => arrive(p, { ...p.tables.messages[0], id: "came", body: "剛好有人說話", created_at: iso() });
  for (const [what, move, aside, counts] of [["a line comes above", tip, 0, true], ["a message comes in", news, 0, true], ["let go somewhere else", tip, 300, false]]) {
    await hide();
    const { x, y, width, height } = await again.boundingBox(), at = [x + width / 2, y + height / 2], before = sent();
    await page.mouse.move(...at); await page.mouse.down();
    await move();
    check(`pressed: ${what}: the button is not under the pointer any more`, await until(async () => Math.abs(await top() - y) > height / 2, 3000), [y, await top()]);
    if (aside) await page.mouse.move(at[0] + aside, at[1]);
    await page.mouse.up();
    check(`pressed: ${what}: ${counts ? "it is sent again, once" : "it is not"}`, (!counts || await until(() => sent() > before, 2000)) && (await page.waitForTimeout(300), sent() === before + (counts ? 1 : 0)), sent() - before);
    await $(".out-failed").waitFor(); // refused again
  }
  // Something opened over the page meanwhile: what is behind it is not pressed.
  const before = sent();
  await hide(); await again.hover(); await page.mouse.down(); await tip();
  await page.keyboard.press("ControlOrMeta+k"); await $("#search-sheet").waitFor(); await page.mouse.up(); await page.waitForTimeout(300);
  check("pressed: the search opened over it: it is not sent", sent() === before, sent() - before);
  await page.keyboard.press("Escape"); await $("#search-sheet").waitFor({ state: "hidden" });
  // Some can be pressed a little beside what is seen of them.
  await hide();
  const name = $("#messages .name-btn").first(), { x, y } = await name.boundingBox();
  check("pressed: just above a bot's name is still its button", await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".name-btn"), [x + 8, y - 2]));
  await page.mouse.move(x + 8, y - 2); await page.mouse.down(); await tip(); await page.mouse.up();
  check("pressed: and opens the bot, moved away meanwhile", await until(() => $("#bot-sheet").isVisible(), 2000));
});

// It moved because they scrolled, or they let go on the button next to it: neither is a press.
await part("pressed while it moves, a request to approve", {}, async (b) => {
  const { page, $, p } = b, cases = ["scrolled", "beside"];
  for (const id of cases) {
    p.tables.messages.push({ ...p.tables.messages[0], id: `ask-${id}`, type: "approval_request", body: "為什麼\n".repeat(20), created_at: iso(30) });
    p.tables.approvals.push({ id: `ap-${id}`, request_message_id: `ask-${id}`, action_summary: "訂票", payload: {}, status: "pending", decided_by: null, decided_at: null, note: null, expires_at: iso(-3600), approver_ids: [U] });
    p.hub[`/owner/approvals/ap-${id}/decide`] = () => ({ status: "approved" });
  }
  await enter(b);
  const decided = () => p.calls.filter((r) => r.url().endsWith("/decide")).length;
  const card = async (id) => {
    const row = $(`#messages [data-id="ask-${id}"]`), yes = row.getByRole("button", { name: "核准", exact: true }), no = row.getByRole("button", { name: "拒絕", exact: true });
    await yes.evaluate((x) => x.scrollIntoView({ block: "center" })); await page.waitForTimeout(100);
    return { row, yes, no, was: await yes.boundingBox(), before: decided() };
  };
  {
    const { yes, was, before } = await card("scrolled");
    await yes.hover(); await page.mouse.down(); await page.mouse.wheel(0, -120);
    check("pressed: scrolled away: the button is not under the pointer any more", await until(async () => Math.abs((await yes.boundingBox()).y - was.y) > was.height, 3000));
    await page.mouse.up(); await page.waitForTimeout(300);
    check("pressed: scrolled away: nothing is approved", decided() === before, decided() - before);
  }
  {
    const { row, yes, no, was, before } = await card("beside"), next = await no.boundingBox(), y = was.y + was.height / 2;
    await page.mouse.move(was.x + was.width - 0.5, y); await page.mouse.down();
    await row.evaluate((x) => { x.style.position = "relative"; x.style.top = "1px"; });
    check("pressed: let go on the one beside it: it moved a little, and the other is near", (await yes.boundingBox()).y !== was.y && next.x - was.x - was.width < 9, [was, next]);
    await page.mouse.move(next.x + 0.5, y); await page.mouse.up(); await page.waitForTimeout(300);
    check("pressed: let go on the one beside it: nothing is approved", decided() === before, decided() - before);
  }
});

// A finger is another matter: the browser gives its click to what is under it when it lets go, wherever it went down.
if (engine === "chromium") await part("pressed while it moves, a finger", PHONE, async (b) => {
  const { page, $, p } = b, cdp = await page.context().newCDPSession(page);
  p.tables.messages.push({ ...p.tables.messages[0], id: "ask", type: "approval_request", body: "為什麼", created_at: iso(30) });
  p.tables.approvals.push({ id: "ap", request_message_id: "ask", action_summary: "訂票", payload: {}, status: "pending", decided_by: null, decided_at: null, note: null, expires_at: iso(-3600), approver_ids: [U] });
  p.hub["/owner/approvals/ap/decide"] = () => ({ status: "approved" });
  // One for two bots that are not here, each with a button that adds it, and one for a single bot, with an emoji a bot put there.
  p.tables.messages.push({ ...p.tables.messages[0], id: "mine", sender_kind: "human", sender_agent_id: null, sender_user_id: U, body: "你們看一下", created_at: iso(20) });
  p.tables.messages.push({ ...p.tables.messages.at(-1), id: "solo", body: "你看一下", created_at: iso(18) });
  const step = (connector_id, state, more) => p.tables.message_state_log.push({ id: p.tables.message_state_log.length + 1, message_id: "mine", channel_id: CH, connector_id, state, reason_code: null, detail: {}, at: iso(15), ...more });
  p.tables.message_state_log = [];
  for (const [i, handle] of ["left", "right"].entries()) {
    p.tables.agents.push({ ...p.tables.agents[0], id: `out${i}`, handle, display_name: handle }); p.tables.connectors.push({ ...p.tables.connectors[0], id: `kout${i}`, agent_id: `out${i}` });
    step(`kout${i}`, "failed", { reason_code: "not_in_channel" });
  }
  const emoji = (...all) => { p.tables.message_reactions = all.map((x) => ({ message_id: "m4", channel_id: CH, emoji: x, user_id: null, agent_id: "a2", created_at: iso() })).concat({ message_id: "solo", channel_id: CH, emoji: "👀", user_id: null, agent_id: "a2", created_at: iso() }); };
  emoji("🎉", "👍");
  await enter(b);
  await page.evaluate(() => { window.clicks = []; window.addEventListener("click", (e) => { if (window.letGo) Object.defineProperty(e, "clientX", { value: letGo }); const x = e.target.closest("#messages button"); clicks.push(x ? x.dataset.emoji ?? x.textContent : ""); }, true); });
  const middle = async (x) => { const r = await x.boundingBox(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
  const sheet = (css) => page.evaluate((css) => { const x = new CSSStyleSheet(); x.replaceSync(css); document.adoptedStyleSheets = [x]; }, css); // drawn anew, a message would lose a style of its own
  const shift = (id, x, y) => sheet(`#messages [data-id="${id}"] { position: relative; left: ${x}px; top: ${y}px; }`);
  const show = async (x) => { await x.evaluate((n) => n.scrollIntoView({ block: "center" })); await page.waitForTimeout(300); };
  // What the click went to, once it is there: what comes of it has begun by then. After a finger that slid a little, a click
  // says where it was let go on a Mac, and where it went down on Linux: here always the first.
  const press = async (at, move = async () => {}, aside = 0) => {
    await page.evaluate((x) => { clicks.length = 0; window.letGo = x; }, aside && at.x + aside);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y }] }); await move();
    if (aside) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: at.x + aside, y: at.y }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await until(() => page.evaluate(() => clicks.length)); return page.evaluate(() => clicks[0]);
  };
  const anew = async (id, button) => { // its message, and with it the button
    const was = await button.elementHandle(), said = p.tables.messages.find((m) => m.id === id); said.body += "。"; tell(p, "UPDATE", id);
    await until(() => was.evaluate((x) => !x.isConnected)); check(`pressed: ${id} is drawn anew`, await was.evaluate((x) => !x.isConnected));
  };

  const row = $('#messages [data-id="m4"]'), reply = row.locator(".reply-btn"), answering = () => $("#reply-to").isVisible();
  await show(row.locator(".text").first());
  const text = await middle(row.locator(".text").first()), button = await middle(reply);
  let to = await press(text, () => shift("m4", text.x - button.x, text.y - button.y));
  check("pressed: a finger on the words, and a button comes under it: it is not pressed", to === "回覆" && !await answering(), to);
  await press(text);
  check("pressed: a finger on the button, which stays: it is", await answering());
  await $("#reply-to button").tap(); await sheet("");
  await show(reply);
  await press(await middle(reply), () => anew("m4", reply));
  check("pressed: a finger on the button, drawn anew meanwhile: it is", await answering());
  await $("#reply-to button").tap();
  // Beside it, where a phone still gives it the tap:
  await show(reply);
  // this browser sees to that as it goes down already, another only when it is let go: as if it was not there at first.
  await sheet('#messages [data-id="m4"] .reply-btn { pointer-events: none; }');
  to = await press(await middle(reply), () => shift("m4", 0, 0.9));
  check("pressed: a finger just beside the button, which moves by less than a pixel: it is", to === "回覆" && await answering(), to);
  await $("#reply-to button").tap(); await sheet("");
  // Another emoji of the same message.
  const party = row.locator('[data-emoji="🎉"]'), sent = () => p.calls.filter((r) => r.method() !== "GET" && /react/.test(r.url())).length, before = sent();
  await show(party);
  const at = await middle(party);
  to = await press(at, async () => { emoji("👍"); await anew("m4", party); const now = await middle(row.locator('[data-emoji="👍"]')); await shift("m4", at.x - now.x, at.y - now.y); });
  await page.waitForTimeout(100);
  check("pressed: a finger on an emoji, and another one is there instead: it is not pressed", to === "👍" && sent() === before, [to, sent() - before]);
  await sheet("");
  // 👀 that a bot put there, and one takes the message on: the button looks different, and is the same.
  const mine = $('#messages [data-id="mine"]'), eyes = $('#messages [data-id="solo"]').locator('[data-emoji="👀"]'), into = async (id, x, at) => { const now = await middle(x); await shift(id, at.x - now.x, at.y - now.y); };
  await show(eyes);
  const seen = await middle(eyes), looks = await eyes.getAttribute("class"), had = sent();
  to = await press(seen, async () => { step("k1", "processing", { message_id: "solo" }); await anew("solo", eyes); await into("solo", eyes, seen); });
  check("pressed: a finger on the eyes, and a bot takes it on meanwhile: they are", to === "👀" && await eyes.getAttribute("class") !== looks && await until(() => sent() === had + 1), [to, looks, sent() - had]);
  await sheet("");
  const [left, right] = ["left", "right"].map((x) => mine.locator(".adds").getByRole("button", { name: `把 @${x} 加入 #general`, exact: true })), added = () => p.calls.filter((r) => r.method() === "POST" && r.url().includes("/channel_members")).length;
  await show(left);
  const add = await middle(left);
  to = await press(add, async () => { await anew("mine", left); await into("mine", right, add); }); await sheet(""); await page.waitForTimeout(100);
  check("pressed: a finger on the button that adds a bot, and the one for another is there instead: it is not", to.includes("@right") && !added(), [to, added()]);
  const files = $('#messages [data-id="m2"]'), pdf = files.locator('[data-file$="paper.pdf"]');
  await show(pdf);
  const file = await middle(pdf);
  to = await press(file, async () => { await anew("m2", pdf); await into("m2", files.locator('[data-file$="a.docx"]'), file); }); await sheet("");
  check("pressed: a finger on a file, and another one is there instead: it does not open", to.includes("a.docx") && !await $("#viewer").isVisible(), to);

  const ask = $('#messages [data-id="ask"]'), yes = ask.getByRole("button", { name: "核准", exact: true }), no = ask.getByRole("button", { name: "拒絕", exact: true });
  const decided = async () => p.calls.filter((r) => r.url().endsWith("/decide")).length + (await yes.count() && await yes.isDisabled() ? 1 : 0); // they are off from the press on
  await show(yes);
  const under = async (at) => { const now = await middle(yes); await shift("ask", at.x - now.x, at.y - now.y); };
  const words = await middle(ask.locator(".card-action")), other = await middle(no), first = await middle(yes);
  to = await press(words, () => under(words)); await sheet("");
  check("pressed: a finger on the words of a request, and its button comes under it: nothing is sent", to === "核准" && !await decided(), to);
  to = await press(other, async () => { await anew("ask", no); await under(other); }); await sheet("");
  check("pressed: a finger on one button, drawn anew, and the one beside it comes under it: nothing is sent", to === "核准" && !await decided(), to);
  to = await press(first, () => sheet('#messages [data-id="ask"] .card-decide .primary { display: none; }')); await sheet("");
  check("pressed: a finger on a button that is hidden, and the one beside it comes under it: nothing is sent", to === "拒絕" && !await decided(), to);
  const edge = await no.boundingBox(), rim = { x: edge.x + 1, y: other.y };
  to = await press(rim, () => under({ x: rim.x - 3, y: rim.y }), -3); await sheet("");
  check("pressed: a finger that slides off a button's edge, and the one beside it comes there: nothing is sent", to === "核准" && !await decided(), to);
  to = await press(await middle(yes));
  check("pressed: a finger on the button, and nothing moves: it is sent", to === "核准" && await until(() => p.calls.some((r) => r.url().endsWith("/decide") && r.postData().includes("approved"))), to);
});

// The settings of a channel are pages; each has a step in the browser's history, and back goes to the row that was pressed.
for (const [size, options] of [["wide", {}], ["phone", PHONE]]) await part(`channel settings, ${size}`, options, async (b) => {
  const { page, $, p } = b, small = size === "phone", say = (what, ...is) => check(`channel settings, ${size}: ${what}`, ...is);
  const on = () => page.evaluate(() => document.activeElement.id || document.activeElement.dataset.row), title = () => $("#channel-heading").innerText(), steps = () => page.evaluate(() => history.state?.room ?? 0);
  p.rpc = { ...p.rpc, is_workspace_admin: true, channel_roster: p.tables.agents.map((a) => ({ agent_id: a.id, handle: a.handle, connection: { replies: "when_it_checks" }, owner: { user_id: U }, open_task_count: 0, open_tasks: [], duty: null, human_only: false })) };
  p.tables.bot_permission_blocks = [{ agent_id: p.tables.agents[0].id, layer: "bot_owner", channel_id: null, action: "attach_files" }];
  p.tables.agents.push({ ...p.tables.agents[0], id: "spare", handle: "spare", display_name: "Spare" }); // one to add
  await enter(b); const named = await $("#channel-title").innerText();
  await $("#channel-gear").click(); await $("#channel-bots .pill.warn").waitFor(); await page.waitForLoadState("networkidle");
  say(small ? "one page, with no rows to choose from" : "the rows on the left, the members beside them", await $("#channel-side").isVisible() === !small && await $("#channel-bots").isVisible() && await $("#channel-settings").isVisible() === small);
  await toRoom(b, "bots"); const id = p.tables.agents[0].id, row = $(`#channel-bots [data-row="${id}"]`); await row.click();
  const mine = `[data-row="${CH}"]`, usual = $("#bot-body [data-row=usual] textarea"), shut = () => $("#bot-sheet").waitFor({ state: "hidden" });
  await $("#bot-tab-rights").click(); const box = $(`#bot-body [data-id^=each] ${mine} .idle`); await box.waitFor();
  say("a bot has a window of its own, with a tick that has no effect told in its name", await box.isChecked() && await page.getByRole("checkbox", { name: /傳檔案 現在沒有作用/ }).count() === 1);
  await $("#bot-tab-state").click(); await $("#bot-body [data-row=usual] summary").click(); await usual.fill("half a wo");
  await $("#bot-body").evaluate((n) => { n.scrollTop = 30; }); const down = await $("#bot-body").evaluate((n) => n.scrollTop);
  p.tables.agents[0].display_name = "Renamed"; await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  say("news comes in: the page, how far down it is, what is typed and the keyboard stay", await until(async () => await $("#bot-title").innerText() === "Renamed") && await $("#bot-body").evaluate((n) => n.scrollTop) === down && await usual.inputValue() === "half a wo" && await usual.evaluate((n) => n === document.activeElement), await $("#bot-title").innerText());
  const far = await $("#channel-panel").evaluate((n) => n.scrollTop);
  await page.goBack(); await shut(); say("the browser's back button: the list, on that bot, where it was", await until(async () => await on() === id) && await $("#channel-bots").isVisible() && await steps() === 1 && await $("#channel-panel").evaluate((n) => n.scrollTop) === far, [await on(), await steps()]);
  await row.press("Enter"); await $("#bot-sheet").waitFor(); await page.keyboard.press("Escape"); await shut(); say("Esc, with the keyboard: the same", await on() === id && await $("#channel-sheet").isVisible() && await steps() === 1, [await on(), await steps()]);
  const add = $("#channel-bots [data-row=add]");
  await row.press("Enter"); await $("#bot-sheet").waitFor();
  say("closed, and at once on to another row: the keyboard stays there", await page.evaluate(() => new Promise((done) => { const sheet = document.getElementById("bot-sheet"); sheet.addEventListener("close", () => setTimeout(() => done(document.activeElement.dataset.row === "add"))); sheet.close(); document.querySelector("#channel-bots [data-row=add]").focus(); })), await on());
  await add.press("Enter"); await $("#channel-back").press("Enter"); say("adding one is a page: the arrow goes back to its row", await until(async () => await on() === "add") && await until(async () => await steps() === 1), [await on(), await steps()]);
  if (small) {
    await add.press("Enter"); await page.keyboard.press("Escape"); say("Esc goes one step too", await until(async () => await on() === "add") && await $("#channel-sheet").isVisible() && await until(async () => await steps() === 1), [await on(), await steps()]);
  }
  await page.goBack(); say("then it closes, and the channel is still open", await until(() => $("#channel-sheet").isHidden()) && await $("#channel-title").innerText() === named && await steps() === 0 && await $("#body").isVisible(), page.url());
});

// Who is in the channel, from its name on: a real browser says what a press hits, where things are and who has the keyboard.
for (const [size, options] of [["wide", {}], ["phone", PHONE]]) await part(`channel members, ${size}`, options, async (b) => {
  const { page, $, p } = b, small = size === "phone", say = (what, ...is) => check(`channel members, ${size}: ${what}`, ...is), on = () => page.evaluate(() => document.activeElement.id || document.activeElement.dataset.row), [ch] = p.tables.channels;
  p.rpc = { ...p.rpc, is_workspace_admin: true };
  p.tables.channels = [{ ...ch, paused_at: iso(7200), paused_by: U }]; p.tables.channel_briefs = [];
  for (let i = 0; i < 29; i++) p.tables.workspace_members.push({ user_id: `${10 + i}000000-0000-4000-8000-00000000000a`, workspace_id: WS, role: "admin", display_name: `Person ${i}` });
  await enter(b);
  const press = async (x, y) => { await page.mouse.click(x, y); const came = await until(() => $("#channel-sheet").isVisible(), 3000); if (came) { await $("#channel-sheet .sheet-close:visible").click(); await $("#channel-sheet").waitFor({ state: "hidden" }); } return came; };
  for (const name of ["qa", "a-channel-with-a-name-that-is-much-too-long-for-any-screen-to-show-in-full-because-it-goes-on-and-on"]) {
    p.tables.channels[0].name = name; await page.evaluate(() => window.dispatchEvent(new Event("focus"))); await until(async () => (await $("#channel-title").innerText()).includes(name));
    const [title, sub, faces] = [await $("#channel-title").boundingBox(), await $("#channel-sub-text").boundingBox(), await $("#channel-gear").boundingBox()];
    say(`${name.length} letters: the name opens it, the words below it too, and neither lies under the faces`, await press(title.x + 6, title.y + 4) && await press(sub.x + sub.width - 4, sub.y + sub.height - 3) && Math.max(title.x + title.width, sub.x + sub.width) <= faces.x, { title, sub, faces });
    const taken = await page.evaluate(() => [...document.querySelectorAll("#channel-head > button")].filter((x) => x.offsetWidth).flatMap((x) => { const r = x.getBoundingClientRect(), y = r.top + r.height / 2; return [r.left + 1, r.right - 1].filter((at) => !x.contains(document.elementFromPoint(at, y))).map((at) => `${x.id} at ${at}`); }));
    say(`${name.length} letters: it takes no press from the buttons beside it`, !taken.length, taken);
    say(`${name.length} letters: nothing goes past the side`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await $("#channel-sub").focus(); await page.keyboard.press("Enter"); await $("#channel-sheet").waitFor(); await page.waitForLoadState("networkidle");
  const top = await $("#channel-resume").boundingBox(), people = await $("#channel-bots h3").first().boundingBox();
  say("paused: that and the way out of it are seen at once, above the members", top.y > 0 && top.y + top.height <= people.y && people.y < page.viewportSize().height && await $("#channel-paused").isVisible(), { top, people });
  say("nothing in it goes past the side", await $("#channel-panel").evaluate((n) => n.scrollWidth <= n.clientWidth));
  const all = $('#channel-bots [data-row="all people"]'), rows = $("#channel-bots [data-row=people] > .member"), before = await rows.count();
  await all.focus(); await page.keyboard.press("Enter");
  say("a long list opens at a press, and the keyboard stays on the row", before === 8 && await rows.count() === 30 && await on() === "all people" && await all.getAttribute("aria-expanded") === "true", [before, await rows.count(), await on()]);
  await all.evaluate((n) => { n.closest("#channel-panel").style.overflowAnchor = "none"; n.scrollIntoView({ block: "center" }); }); // Safari doesn't hold a place by itself
  await page.keyboard.press("Enter"); const row = await all.boundingBox();
  say("folded again, the row is still in sight", await rows.count() === 8 && row.y >= 0 && row.y + row.height <= page.viewportSize().height, row);
  await $("#channel-manage-people").click(); await $("#settings-sheet").waitFor(); await page.goBack(); await $("#settings-sheet").waitFor({ state: "hidden" });
  say("back from managing them: the list, on the row that was pressed", await $("#channel-sheet").isVisible() && await until(async () => await on() === "channel-manage-people"), await on());
  await page.goBack(); await $("#channel-sheet").waitFor({ state: "hidden" });
  say("and back once more: the channel, on its name", await until(async () => await on() === "channel-sub") && page.url().startsWith(home), [await on(), page.url()]);
});

// Led elsewhere with the settings open: their steps in the history are neither to hold that up nor to bring the old channel back.
for (const [size, options] of [["wide", {}], ["phone", PHONE]]) for (const [what, file] of [["a notification from another workspace"], ["taken out of the workspace"], ["signed out elsewhere"], ["a link"], ["a link, with a window on top"],
  ...size === "wide" ? [["archived", true], ["deleted", true], ["deleted by someone else", true], ["taken out of the channel", true]] : []]) await part(`led elsewhere from the settings, ${size}, ${what}`, { ...options, fine: /ERR_ABORTED|Failed to (fetch|load resource)|no longer in this workspace/ }, async (b) => {
  const { page, $, p } = b, [X, Y, CLUB] = [1, 2, 3].map((n) => `00000000-0000-4000-8000-00000000000${n}`), at = (id) => `${home}#c=${id}`, [usual] = p.tables.channels, [m4] = p.tables.messages.filter((m) => m.id === "m4");
  p.tables.channel_briefs = [];
  p.tables.channels = deletable([{ ...usual, id: X, is_default: true }, { ...usual, id: Y, name: "plans" }, { ...usual, id: CLUB, workspace_id: "ws2", name: "club" }]);
  p.tables.workspaces = [{ id: WS, name: "Home", owner_id: U }, { id: "ws2", name: "Club", owner_id: U }];
  p.tables.workspace_members.push({ user_id: U, workspace_id: "ws2", role: "owner", display_name: "小安" });
  p.tables.channel_members = [X, Y].flatMap((c) => ["a1", "a2"].map((agent_id) => ({ id: `${c}-${agent_id}`, kind: "agent", agent_id, channel_id: c, workspace_id: WS, permission: "post" })));
  p.tables.messages = [{ ...m4, channel_id: X }, { ...m4, id: "y1", channel_id: Y }, { ...m4, id: "z1", channel_id: CLUB, workspace_id: "ws2", attachments: [] }];
  p.rpc = { ...p.rpc, push_state: PUSH, is_workspace_admin: true, channel_roster: p.tables.agents.map((a) => ({ agent_id: a.id, handle: a.handle, connection: { replies: "when_it_checks" }, owner: { user_id: U }, open_task_count: 0, open_tasks: [], duty: null, human_only: false })) };
  p.tables.agents.push({ ...p.tables.agents[0], id: "spare", handle: "spare", display_name: "Spare" }); // one to add, on a page of its own
  const plans = () => p.tables.channels.find((c) => c.id === Y);
  p.hub[`/owner/channels/${Y}/archive`] = () => { Object.assign(plans(), { archived_at: iso(), archived_by: U }); return {}; };
  p.hub[`/owner/channels/${Y}/delete`] = () => { p.tables.channels = p.tables.channels.filter((c) => c.id !== Y); return {}; };
  await page.goto(at(Y)); await $("#messages .msg").first().waitFor(); await $("#channel-push").waitFor({ state: "attached" });
  if (file) { await $("#messages .photo").first().click(); await $("#viewer .stage img").waitFor(); }
  await $("#channel-gear").click(); await page.waitForLoadState("networkidle"); const here = what === "archived" || what === "deleted"; await toRoom(b, here ? "manage" : "bots");
  if (!here) { await $("#channel-bots [data-row=a1]").click(); await $("#bot-body [data-row=usual] summary").waitFor(); if (!what.endsWith("on top")) { await $("#bot-sheet .sheet-close").click(); await $("#channel-bots [data-row=add]").click(); } await page.waitForTimeout(300); }
  // Where it ends, and that it stays there.
  const ends = async (name, id) => {
    const there = async () => await $("#app").isVisible() && (await $("#channel-title").innerText()).includes(name) && await $("#channel-sheet").isHidden() && page.url() === at(id);
    const came = await until(there, 5000); await page.waitForTimeout(500);
    check(`led elsewhere from the settings, ${size}: ${what}: it gets there, and stays`, came && await there(), [await $("#channel-title").innerText(), page.url(), await $("#app").isVisible()]);
  };
  if (what.startsWith("a notification")) { await page.evaluate((id) => navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { botdle: "open", channel: id }, ports: [] })), CLUB); await ends("club", CLUB); }
  else if (what === "taken out of the workspace") {
    p.tables.workspace_members = p.tables.workspace_members.filter((m) => m.workspace_id !== WS); p.hub["/owner/bootstrap"] = () => ({ workspace: { id: "ws2", name: "Club", owner_id: U } });
    await page.evaluate(() => window.dispatchEvent(new Event("focus"))); await ends("club", CLUB);
  } else if (what.startsWith("signed out")) {
    await page.evaluate((key) => { window.before = true; localStorage.removeItem(key); new BroadcastChannel(key).postMessage({ event: "SIGNED_OUT", session: null }); }, `sb-${new URL(SUPABASE_URL).host.split(".")[0]}-auth-token`);
    check(`led elsewhere from the settings, ${size}: ${what}: the sign-in page, loaded again`, await until(async () => { try { return await $("#login").isVisible() && await page.evaluate(() => !window.before); } catch { return false; } }, 5000), page.url());
  } else if (what.startsWith("a link")) {
    await page.evaluate((id) => { location.hash = `c=${id}`; }, X); await ends("general", X);
    await page.goBack(); await ends("plans", Y);
  } else if (!here) {
    // Two steps of the settings and one of the file go at once: not one more, which would be out of Botdle.
    if (what.startsWith("taken")) p.tables.channel_members = p.tables.channel_members.filter((m) => m.channel_id !== Y); // and the channel can't be read any more
    p.tables.channels = p.tables.channels.filter((c) => c.id !== Y);
    await page.evaluate(() => window.dispatchEvent(new Event("focus"))); await ends("general", X);
    check(`led elsewhere from the settings: ${what}, a file beside: the file is closed`, await $("#viewer").isHidden());
  } else {
    if (what === "archived") { await $("#channel-archive").click(); await $("#ask-yes").click(); } else { await $("#channel-delete").click(); await $("#delete-name").fill("plans"); await $("#delete-yes").click(); }
    await ends("general", X);
    check(`led elsewhere from the settings: ${what}, a file beside: nothing says there is no such channel`, !(await $("#toast").innerText()).includes(zhHant.text["link.missing"]), await $("#toast").innerText());
  }
});

// A browser says "change" of a field that goes away while it is typed in.
await part("a bot taken out while its duty is typed", {}, async (b) => {
  const { page, $, p } = b;
  p.rpc = { ...p.rpc, is_workspace_admin: true, channel_roster: p.tables.agents.map((a) => ({ agent_id: a.id, handle: a.handle, connection: { replies: "when_it_checks" }, owner: { user_id: U }, open_task_count: 0, open_tasks: [], duty: null, human_only: false })) };
  await enter(b);
  await $("#channel-gear").click();
  const row = $("#channel-bots [data-row=rows] > button").first(); await row.waitFor();
  const gone = await row.getAttribute("data-row");
  const sent = () => p.calls.filter((r) => r.url().endsWith("/duty") || r.method() === "PATCH").map((r) => r.postData()), here = `#bot-body [data-id^=channels] [data-row="${CH}"]`, duty = $(`${here} textarea`), hops = $("#channel-hops");
  p.hub[`/owner/channels/${CH}/bots/${gone}/duty`] = () => ({});
  const write = async () => { await $(`${here} summary`).click(); await duty.click(); };
  await row.click(); await write(); await duty.fill("saved before"); await $(`${here} .primary`).click(); await until(() => sent().length === 1);
  await duty.waitFor({ state: "hidden" });
  await write(); await page.keyboard.type(" and half a wo");
  p.tables.channel_members = p.tables.channel_members.filter((m) => m.agent_id !== gone);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  check("taken out while its duty is typed: its row goes from the list", await until(async () => !await $(`#channel-bots [data-row=rows] > [data-row="${gone}"]`).count()));
  await page.waitForLoadState("networkidle");
  check("taken out while its duty is typed: neither the half word nor an older one is sent", sent().length === 1, sent());
  await $("#bot-sheet .sheet-close").click();
  check("closed: the keyboard is on the list's title, as its row is gone", await until(() => page.evaluate(() => document.activeElement.id === "channel-heading")), await page.evaluate(() => document.activeElement.outerHTML.slice(0, 200)));
  check("nor when its window is closed", sent().length === 1, sent());
  await toRoom(b, "limits"); await hops.fill("12"); await page.keyboard.press("Tab"); await until(() => sent().length === 2);
  await hops.click(); await page.keyboard.type("5");
  Object.assign(p.tables.channels.find((c) => c.id === CH), { archived_at: iso(), archived_by: U });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await until(async () => !await hops.count()); await page.waitForLoadState("networkidle");
  check("archived while a limit is typed: it stays as it was saved", !await hops.count() && sent().length === 2, sent());
});

// Signed out from another device: the database and the hub refuse it, and Auth no longer knows it.
const REFUSES = (p, req) => p.out && /\/(rest|functions)\/v1\//.test(req.url()) ? [401, { code: "PT401", message: "signed_out: this device is signed out" }]
  : p.out && req.url().includes("/auth/v1/user") ? [403, { code: 403, error_code: "session_not_found", msg: "Session from session_id claim in JWT does not exist" }] : answer(p, req);
await part("signed out from elsewhere", { answers: REFUSES, fine: /Failed to load resource: .* status of 40[13]/ }, async (b) => {
  const { page, $, p, call } = b;
  await enter(b);
  await page.evaluate(() => { window.toasts = 0; new MutationObserver(() => { window.toasts++; sessionStorage.setItem("toasts", window.toasts); }).observe(document.getElementById("toast"), { childList: true }); });
  const before = call("GET", "/auth/v1/user").length;
  await $("#body").fill("not for them");
  p.out = true;
  await $("#send-btn").click();
  check("signed out from elsewhere: the next message leads to the sign-in page, and why", await until(async () => await $("#login").isVisible() && (await $("#login-msg").innerText()).includes("已經登出")), await $("#login-msg").innerText());
  check("signed out from elsewhere: Auth was asked once, no error was shown on the way", call("GET", "/auth/v1/user").length === before + 1 && !await page.evaluate(() => sessionStorage.getItem("toasts")), [call("GET", "/auth/v1/user").length - before, await page.evaluate(() => sessionStorage.getItem("toasts"))]);
  check("signed out from elsewhere: the message is not left there", !await $("#body").inputValue() && !await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes("not for them")));
});
// An account that may not make 🔒 channels: it sees that there are some, and why not here. Then with the plan, and after it.
for (const [size, options, words] of [["phone", LOCK, zhHant], ["phone, in English", { ...LOCK, locale: "en-US" }, en], ["desktop", { ...WIDE, reducedMotion: "reduce" }, zhHant]]) await part(`🔒 without the plan, ${size}`, options, async (b) => {
  const { page, $, p, call } = b, what = `🔒 without the plan, ${size}`, t = (k) => words.text[k].replaceAll("{name}", "Pro"), files = [];
  page.on("request", (r) => { if (/\/(secret|secret-rooms)\.js|\/e2e\//.test(new URL(r.url()).pathname)) files.push(r.url()); });
  const access = (open, keys) => { p.rpc.e2e_access = { open, keys, plan: "Pro" }; }, note = $("#new-kind-note"), submit = $("#new-channel-submit");
  const wide = () => page.evaluate(() => [document.documentElement, ...document.querySelectorAll("#new-sheet, #new-channel, #new-channel *")].filter((n) => !n.closest(".face") && n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).display !== "inline").map((n) => n.id || n.className || n.tagName));
  lockable(p); access(false, false); p.hub["/owner/plan"] = () => ({ enforced: false });
  await enter(b); await openNew(b); await $("#new-kind-plan").waitFor();
  const toggle = $("#new-kind-locked"), flat = async () => (await note.innerText()).replace(/\s+/g, " ").trim();
  check(`${what}: a switch, off, with the name of the plan, nothing explained yet, and nothing came up by itself`, await $("#new-kind-plan").innerText() === "Pro" && !await toggle.isChecked() && !await note.innerText() && await page.getByRole("switch", { name: `${t("new.lock")} Pro` }).count() === 1 && await page.locator("dialog[open]").count() === 1);
  await $("#new-channel-name").fill("secret-trip");
  await toggle.focus(); await page.keyboard.press("Space"); // as with a keyboard
  check(`${what}: pressed with the keyboard, it stays off and says whose it is, and no more`, await until(async () => await flat() === t("new.kind.plan")) && !await toggle.isChecked() && !await note.locator("button, a").count(), [await flat(), await toggle.isChecked()]);
  check(`${what}: a screen reader is told, at once and on the switch`, await toggle.evaluate((n) => document.getElementById(n.getAttribute("aria-describedby")).textContent) === t("new.kind.plan") && await page.getByRole("status").filter({ hasText: "Pro" }).count() === 1);
  await $("#new-channel-kind label").click();
  check(`${what}: nor does a press on its row turn it on`, !await toggle.isChecked() && !call("POST", "/rest/v1/rpc/e2e_create_channel").length);
  check(`${what}: nothing sticks out sideways`, !(await wide()).length, await wide());
  if (options.hasTouch) await fits(b, `${what}: a new channel`, "#new-sheet", "#new-channel-kind label", "#new-channel-submit", "#new-channel-name");
  await sweeper(b, size, ["light", "dark"])("🔒 without the plan", "#new-sheet", ["#new-kind-plan", "#new-kind-note .lock-plan p"]);
  check(`${what}: none of the code for the encryption was loaded`, !files.length, files);
  // On the plan now, in the same page.
  await $("#new-sheet .sheet-close").click(); access(true, true); await openNew(b);
  check(`${what}: with the plan since: Pro isn't written there`, await until(() => $("#new-kind-plan").isHidden()) && !await toggle.isChecked() && !await note.innerText());
  await $("#new-channel-name").fill("secret-trip"); await toggle.click();
  check(`${what}: where keys are made it says that nobody outside has reviewed this, and nothing of a trial`, (await $("#e2e-body").innerText()).includes(t("e2e.unreviewed")) && !/試用|trial/i.test(await $("#e2e-sheet").innerText()));
  await makeKeys(b); await chosen(b, "secret-trip");
  const limits = ["new.lock.sealed", "new.lock.sees", "new.lock.bots", "new.lock.code", "e2e.unreviewed"].map(t);
  check(`${what}: with keys and the switch on: every limit, and nothing of plans`, (await note.locator("li").allInnerTexts()).join("|") === limits.join("|") && !await note.locator(".lock-plan").count() && await $("#new-channel-bots").isHidden(), await note.innerText());
  check(`${what}: that fits as well`, !(await wide()).length, await wide());
  if (options.hasTouch) await fits(b, `${what}: a new 🔒 channel`, "#new-sheet", "#new-channel-kind label", "#new-channel-submit", "#new-channel-name");
  await sweeper(b, size, ["light", "dark"])("🔒 with the plan", "#new-sheet", ["#new-kind-note li"]);
  await toggle.click();
  check(`${what}: turned off: a normal one, with the name`, !await note.innerText() && !await toggle.isChecked() && await $("#new-channel-name").inputValue() === "secret-trip" && await $("#new-channel-bots").isVisible());
  await toggle.click();
  await makesIt(b, "secret-trip", what);
  // And over again: what is there goes on.
  access(false, true); await page.reload(); await drawn(b); await $("#e2e-note").waitFor({ state: "hidden" });
  if (!(await $("#channel-title").innerText()).includes("secret-trip")) { if (options.hasTouch) await $("#menu").click(); await $("#channels button", { hasText: "secret-trip" }).first().click(); }
  await $("#body").fill("still here"); await $("#send-btn").click();
  const sent = await until(() => p.tables.messages.find((m) => m.e2e));
  check(`${what}: the plan over: writing in the 🔒 channel goes on, encrypted`, !!sent && !sent.body && await until(async () => (await $("#messages").innerText()).includes("still here")) && await $("#e2e-note").isHidden(), sent);
  await page.evaluate(() => window.dispatchEvent(new Event("focus"))); await page.waitForLoadState("networkidle"); // now as the server has it
  check(`${what}: ... and is read again from what was sent`, (await $("#messages").innerText()).includes("still here"), await $("#messages").innerText());
  await openNew(b); await $("#new-kind-plan").waitFor(); await toggle.click();
  check(`${what}: the plan over: no new ones, and that what they have stays`, await until(async () => (await note.innerText()).includes(t("new.kind.kept"))) && !await toggle.isChecked() && await $("#e2e-sheet").isHidden(), await note.innerText());
  check(`${what}: that fits too`, !(await wide()).length, await wide());
});
// The plan ends between the opening of the sheet and the press: refused, and nothing else is made of it.
// A normal channel that is made: the fake server answers with its row.
const MAKES = (p, req) => { if (req.method() !== "POST" || !new URL(req.url()).pathname.endsWith("/rest/v1/channels")) return answer(p, req); const row = { id: "made1", hop_limit: 10, e2e: null, ...req.postDataJSON() }; p.tables.channels.push(row); return [201, [row]]; };
for (const [size, options] of [["phone", LOCK], ["desktop", WIDE]]) await part(`🔒 refused when sent, ${size}`, { ...options, answers: MAKES, fine: /Failed to load resource: .* status of 403/ }, async (b) => {
  const { $, p, call } = b, what = `🔒 refused when sent, ${size}`, toggle = $("#new-kind-locked"), note = $("#new-kind-note"), msg = $("#new-channel-msg");
  lockable(p); p.hub["/owner/plan"] = () => PLAN;
  await enter(b); await drawn(b); await openNew(b); await $("#new-channel-name").fill("secret-trip"); await toggle.click(); await makeKeys(b); await chosen(b, "secret-trip");
  p.rpc.e2e_create_channel = () => [403, { code: "42501", message: "e2e_plan: opening a 🔒 channel needs a plan that has them" }];
  const asked = () => call("POST", "/rest/v1/rpc/e2e_create_channel").length;
  const stays = async () => await $("#new-sheet").isVisible() && await toggle.isChecked() && await $("#new-channel-name").inputValue() === "secret-trip";
  await $("#new-channel-submit").click();
  check(`${what}: why, the name kept, and the switch still on`, await until(async () => (await msg.innerText()).includes(zhHant.text["err.e2e.plan"])) && await stays() && (await note.innerText()).includes(zhHant.text["new.kind.kept"]), [await msg.innerText(), await note.innerText()]);
  const button = note.getByRole("button", { name: zhHant.text["plan.open"] });
  check(`${what}: with limits on, the way to the plans is there, large enough for a finger`, await button.isVisible() && (await button.boundingBox()).height >= 44);
  const ready = () => until(() => $("#new-channel-submit").isEnabled());
  await $("#new-channel-submit").click(); await until(() => asked() === 2); await ready(); await $("#new-channel-name").press("Enter"); await until(() => asked() === 3); await ready();
  check(`${what}: sent again and again, it asks for a 🔒 one each time and never for a normal one`, asked() === 3 && !call("POST", "/rest/v1/channels").length && await stays(), [asked(), call("POST", "/rest/v1/channels").length]);
  if (options.hasTouch) await fits(b, `${what}: a new channel`, "#new-sheet", "#new-channel-kind label", ".lock-plan button", "#new-channel-submit", "#new-channel-name");
  await shot(b, `refused-${size}`);
  const seen = b.page.viewportSize(); await b.page.setViewportSize({ width: seen.width, height: 480 });
  const box = await $("#new-channel-kind").evaluate((n) => [n.scrollHeight, n.clientHeight]);
  check(`${what}: on a screen too low for it all, the words under the switch aren't cut off`, box[0] <= box[1] + 1, box);
  await b.page.setViewportSize(seen);
  await toggle.click();
  check(`${what}: turned off by the person: a normal one, with the name`, !await toggle.isChecked() && !await msg.innerText() && await $("#new-channel-name").inputValue() === "secret-trip");
  await $("#new-channel-submit").click();
  check(`${what}: ... and then it is made`, await until(() => call("POST", "/rest/v1/channels").length === 1) && asked() === 3);
});
// Something of 🔒 can't be read, and is tried again: with a keyboard, first in vain.
const NO_READ = (p, req) => p.down && new URL(req.url()).pathname.endsWith(`/${p.down}`) ? [500, { message: "internal error" }] : answer(p, req);
for (const [size, options, words] of [["phone", LOCK, zhHant], ["desktop, in English", { ...WIDE, locale: "en-US" }, en]]) await part(`🔒 tried again, ${size}`, { ...options, answers: NO_READ, fine: /Failed to load resource: .* status of 500/ }, async (b) => {
  const { page, $, p } = b, t = (k) => words.text[k], button = $("#e2e-note button"), at = () => page.evaluate(() => document.activeElement.outerHTML.slice(0, 160)), on = (loc) => loc.evaluate((n) => n === document.activeElement);
  lockable(p); await enter(b); await drawn(b); await openNew(b); await $("#new-channel-name").fill("secret-trip"); await $("#new-kind-locked").click(); await makeKeys(b); await chosen(b, "secret-trip"); await makesIt(b, "secret-trip", `🔒 tried again, ${size}`);
  const T = p.tables; T.channels = T.channels.filter((c) => c.name === "secret-trip");
  for (const [down, bar, still] of [["e2e_access", "e2e.bar.unloaded", "e2e.still"], ["e2e_states", "e2e.bar.failed", "e2e.state.still"]]) {
    const what = `🔒 tried again, ${size}, ${down}`, says = t(still).split("{why}")[0];
    p.down = down; await page.reload(); await $("#e2e-note", { hasText: t(bar) }).waitFor(); await page.waitForLoadState("networkidle");
    await $("#toast").evaluate((n) => n.replaceChildren());
    await button.evaluate((n) => { n.old = true; }); await button.focus(); await page.keyboard.press("Enter");
    check(`${what}: in vain: it says so where it can be seen`, await until(async () => await $("#toast").isVisible() && (await $("#toast").innerText()).includes(says)) && (await $("#e2e-note").innerText()).includes(t(bar)), await $("#toast").textContent());
    await page.waitForLoadState("networkidle");
    check(`${what}: the keyboard is on the button that took its place`, await button.evaluate((n) => !n.old) && await on(button), await at());
    p.down = null; await page.keyboard.press("Enter"); await $("#e2e-note").waitFor({ state: "hidden" }); await page.waitForLoadState("networkidle");
    // A phone would open its keyboard in the box.
    check(`${what}: read: the keyboard goes on to ${options.hasTouch ? "the channel's settings" : "the box to write in"}`, await on($(options.hasTouch ? "#channel-gear" : "#body")) && await $("#e2e-sheet").isHidden(), await at());
  }
  p.down = "e2e_joinable"; await $("#channel-gear").click(); await toRoom(b, "people"); await $("#e2e-add").click(); const list = $("#e2e-body .e2e-pick"); await list.locator("[role=alert]").waitFor();
  check(`🔒 tried again, ${size}: who may join can't be read: that and why, nobody to add and not that there is nobody`, (await list.innerText()).trim() === t("e2e.add.failed").replace("{why}", t("err.server")) && !await list.locator("button, .member").count(), await list.innerText());
});
// Who can't be added for their plan is told apart before any number is compared, and who manages it alone reads what that means.
for (const [size, options, words] of [["phone", LOCK, zhHant], ["phone, in English", { ...LOCK, locale: "en-US" }, en], ["desktop", { ...WIDE, reducedMotion: "reduce" }, zhHant]]) await part(`🔒 members and plans, ${size}`, options, async (b) => {
  const { page, $, p, call } = b, what = `🔒 members and plans, ${size}`, t = (k) => words.text[k].replaceAll("{name}", "Pro").replaceAll("{manage}", words.text["e2e.compare.manage"]).replaceAll("**", "");
  const [MEI, BO, KAI] = [1, 2, 3].map((n) => `${String(n).repeat(8)}-2222-4222-8222-222222222222`), sweep = sweeper(b, size, ["light", "dark"]);
  const wide = (within) => page.evaluate((s) => [document.documentElement, ...document.querySelectorAll(`${s}, ${s} *`)].filter((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).display !== "inline" && !n.closest(".face")).map((n) => n.id || n.className || n.tagName), within);
  lockable(p); p.tables.workspace_members.push(...[[MEI, "Mei"], [BO, "Bo"], [KAI, "Kai"]].map(([user_id, display_name]) => ({ user_id, workspace_id: WS, role: "member", display_name })));
  p.joinable = [U, MEI, KAI];
  await enter(b); await drawn(b); await openNew(b); await $("#new-channel-name").fill("secret-trip"); await $("#new-kind-locked").click(); await makeKeys(b); await chosen(b, "secret-trip"); await makesIt(b, "secret-trip", what);
  // Mei and Bo have keys, Kai has none; Bo isn't on a plan.
  for (const id of [MEI, BO]) p.tables.e2e_identities.push({ id: `i-${id}`, user_id: id, retired_at: null, created_at: iso(), ...await page.evaluate(async (id) => { const { identity } = await (await import(performance.getEntriesByType("resource").find((r) => r.name.endsWith("/e2e/e2e.js")).name)).createIdentity({ id, kind: "person" }); return { enc: identity.contact.enc, sig: identity.contact.sig }; }, id) });
  await $("#channel-gear").click(); await toRoom(b, "people"); await $("#e2e-sole").scrollIntoViewIfNeeded();
  check(`${what}: the only manager reads what that means and what to do, and nothing came up`, (await $("#e2e-sole").innerText()).replace(/\s+/g, " ").trim() === `${t("e2e.sole")} ${t("e2e.sole.alone")}` && await page.locator("dialog[open]").count() === 1, await $("#e2e-sole").innerText());
  check(`${what}: that fits`, !(await wide("#channel-sheet")).length, await wide("#channel-sheet"));
  await sweep("🔒 the only manager", "#channel-sheet", ["#e2e-sole"]);
  await whoCan(b); const row = (name) => $(".e2e-pick .member", { hasText: name }), at = async (name) => ({ text: await row(name).innerText(), buttons: await row(name).locator("button").count() + await row(name).evaluate((n) => +n.matches("button")) });
  const [mei, bo, kai] = [await at("Mei"), await at("Bo"), await at("Kai")];
  check(`${what}: who isn't on the plan: that beside the name, and no button, though they have keys`, bo.text.includes(t("e2e.add.plan")) && !bo.buttons && !bo.text.includes(t("e2e.add.nokeys")), bo);
  check(`${what}: who has no keys and who can be added are as before`, kai.text.includes(t("e2e.add.nokeys")) && !kai.buttons && mei.buttons === 1, [mei, kai]);
  check(`${what}: the list fits`, !(await wide("#e2e-sheet")).length, await wide("#e2e-sheet"));
  await sweep("🔒 who can be added", "#e2e-sheet", [".e2e-pick .member"]);
  // Mei's plan ends while the numbers are compared.
  p.rpc.e2e_grant = () => [400, { code: "42501", message: `e2e_member: ${MEI} can't be added on their plan` }];
  await row("Mei").locator("button").click(); const go = $("#e2e-body .primary"); await until(() => go.isEnabled()); await go.click();
  const said = async () => await $("#e2e-body .error").innerText();
  await until(said);
  check(`${what}: refused after comparing: what they need and what to do then, not that keys changed`, call("POST", "/rest/v1/rpc/e2e_grant").length && (await said()).includes(t("err.e2e.guest")) && !/鑰匙|keys/.test(await said()) && await go.isEnabled(), await said());
  check(`${what}: and that fits too`, !(await wide("#e2e-sheet")).length, await wide("#e2e-sheet"));
  b.log.splice(0, b.log.length, ...b.log.filter((x) => !/status of 400/.test(x))); // that refusal
});
// Several who can't stay in the list as they are: one left, one has new keys, and a third is taken out.
const letsIn = async (b, name) => { // compares the numbers and adds them
  await whoCan(b); await b.$(".e2e-pick .member", { hasText: name }).locator("button").click(); const n = b.p.tables.e2e_grants.length;
  await until(() => b.$("#e2e-body .primary").isEnabled()); await b.$("#e2e-body .primary").click(); await until(() => b.p.tables.e2e_grants.length > n);
  await b.$("#e2e-body .e2e-code, #e2e-body code").first().waitFor(); await b.$("#e2e-sheet .sheet-close").click(); await b.$("#e2e-sheet").waitFor({ state: "hidden" });
};
const inSecret = async (b) => { // the page loaded anew, with their 🔒 channel open
  await enter(b); await drawn(b); if (await b.$("body.side-drawer:not(.menu-open)").count()) await b.$("#menu").click();
  await b.$("#channels button", { hasText: "secret-trip" }).first().click(); await until(async () => (await b.$("#channel-title").innerText()).includes("secret-trip"));
};
const tooWide = ({ page }, within) => page.evaluate((s) => [document.documentElement, ...document.querySelectorAll(`${s}, ${s} *`)].filter((n) => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).display !== "inline" && !n.closest(".face")).map((n) => n.id || n.className || n.tagName), within);
const saying = (words) => (k, v = {}) => { const x = words.text[k], one = typeof x === "string" ? x : v.n === 1 ? x.one : x.other; return Object.entries(v).reduce((s, [a, c]) => s.replaceAll(`{${a}}`, c), one).replaceAll("**", ""); };
// What to run when a bot takes no message of a 🔒 channel, on the narrowest phone. A break after a hyphen reads as a space there.
for (const [where, options] of [["a small phone", { ...LOCK, viewport: { width: 320, height: 640 } }], ["a phone, in English", { ...LOCK, locale: "en-US" }]]) await part(`what a bot needs for 🔒, ${where}`, options, async (b) => {
  const { $, p } = b, at = iso(5), name = `what a bot needs for 🔒, ${where}`, C = (id) => p.tables.connectors.find((c) => c.id === id);
  p.tables.messages.push({ id: "m9", workspace_id: WS, channel_id: CH, type: "text", hop: 0, sender_kind: "human", sender_user_id: U, sender_agent_id: null, body: "@scout 排行程", mentioned_agent_ids: ["a1"], created_at: at, attachments: [] });
  p.tables.agents[0].handle = "trip-scout"; C("k1").capabilities = ["update_command"];
  p.tables.message_state_log = [{ id: 1, message_id: "m9", channel_id: CH, connector_id: "k1", state: "failed", reason_code: "other", detail: { agent_id: "a1", e2e: "owner_off" }, at }];
  await enter(b); const line = $("#messages .msg").last().locator(".chain");
  if (!await line.locator(".hint").first().isVisible()) await line.locator("summary, button").first().click();
  await line.locator(".learn-more > summary").click(); await line.locator(".learn-more .cmd").last().waitFor();
  const cut = await line.evaluate((n) => [n.querySelector(".hint")].flatMap((c) => { const words = []; const walk = document.createTreeWalker(c, NodeFilter.SHOW_TEXT); for (let t; (t = walk.nextNode());) for (const m of t.data.matchAll(/[!-~]*-[!-~]+/g)) { const r = document.createRange(); r.setStart(t, m.index); r.setEnd(t, m.index + m[0].length); if (new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 1) words.push(m[0]); } return words; }));
  check(`${name}: no command or option is cut in two`, !cut.length, cut.join(" | "));
  // At any width, as where a line ends changes with the words: the sentence on top, whose options are no line of their own.
  const split = await line.evaluate((n) => { const hint = n.querySelector(".hint"), codes = [...hint.querySelectorAll(".to-do code")], at = []; hint.style.display = "block"; for (let w = 160; w <= 320; w += 4) { hint.style.width = `${w}px`; if (codes.some((c) => c.getClientRects().length > 1)) at.push(w); } hint.removeAttribute("style"); return { codes: codes.length, at }; });
  check(`${name}: an option in the sentence stays whole at any width`, split.codes > 0 && !split.at.length, JSON.stringify(split));
  check(`${name}: nothing is wider than the page`, !(await tooWide(b, "#messages .chain")).length, await tooWide(b, "#messages .chain"));
  check(`${name}: the line for listen can be copied, the one without its options can't`, await line.locator(".cmd", { hasText: "listen" }).locator("button").count() === 1 && await line.locator(".cmd", { hasText: "run --profile" }).locator("button").count() === 0);
});
for (const [size, options, words] of [["phone", LOCK, zhHant], ["phone, in English", { ...LOCK, locale: "en-US" }, en], ["desktop", { ...WIDE, reducedMotion: "reduce" }, zhHant]]) await part(`🔒 several out of date, ${size}`, options, async (b) => {
  const { page, $, p } = b, what = `🔒 several out of date, ${size}`, t = saying(words), sweep = sweeper(b, size, ["light", "dark"]), [MEI, BO, KAI, LIN] = [1, 2, 3, 4].map((n) => `${String(n + 1).repeat(8)}-2222-4222-8222-222222222222`);
  const pictures = async (name) => { for (const colorScheme of ["light", "dark"]) { await page.emulateMedia({ colorScheme }); await until(async () => await mode(page) === colorScheme); await shot(b, `${name}-${size.replaceAll(/[ ,]+/g, "-")}-${colorScheme}`); } };
  lockable(p); p.tables.workspace_members.push(...[[MEI, "Mei"], [BO, "Bo"], [KAI, "Kai"], [LIN, "Lin"]].map(([user_id, display_name]) => ({ user_id, workspace_id: WS, role: "member", display_name })));
  await enter(b); await drawn(b); await openNew(b); await $("#new-channel-name").fill("secret-trip"); await $("#new-kind-locked").click(); await makeKeys(b); await chosen(b, "secret-trip"); await makesIt(b, "secret-trip", what);
  for (const id of [MEI, BO, KAI, LIN]) await hasKeys(p, id);
  await $("#channel-gear").click(); await toRoom(b, "people"); for (const name of ["Mei", "Bo", "Kai", "Lin"]) await letsIn(b, name);
  await $("#channel-sheet .sheet-close:visible").click(); await until(() => page.evaluate(() => !history.state?.room)); // its step back is done: one on its way stops a page that loads
  leavesWorkspace(p, MEI); const anew = await hasKeys(p, BO);
  await inSecret(b); await $("#channel-gear").click(); await toRoom(b, "people");
  const kai = $("#channel-people details", { hasText: "Kai" }); await kai.locator("summary").click(); await kai.locator(".remove-bot").click(); await $("#ask").waitFor();
  const asked = (await $("#ask").innerText()).replace(/\s+/g, " ");
  check(`${what}: before anything is done it says who goes too, and who is compared next`, asked.includes(t("e2e.remove.ask", { who: ["Kai", t("e2e.who.left", { n: 1 })].join(t("list.comma")) })) && asked.includes(t("e2e.remove.next", { who: "Bo" })) && listOf(p).length === 5, asked);
  check(`${what}: the question fits`, !(await tooWide(b, "#ask")).length, await tooWide(b, "#ask")); await sweep("🔒 who goes too", "#ask", ["#ask-yes"]); await pictures("several-ask");
  await $("#ask-yes").click(); const go = $("#e2e-body .primary"); await until(() => go.isEnabled());
  const page_ = await $("#e2e-body").innerText();
  check(`${what}: then the numbers of who has new keys, and still nothing is changed`, page_.includes(t("e2e.compare.again", { who: "Bo" })) && page_.includes(t("e2e.skip")) && listOf(p).length === 5, page_);
  check(`${what}: that fits`, !(await tooWide(b, "#e2e-sheet")).length, await tooWide(b, "#e2e-sheet")); await sweep("🔒 compared again", "#e2e-sheet", [".warn-box", ".primary"]); await pictures("several-compare");
  leavesWorkspace(p, LIN); await go.click(); await $("#e2e-body [role=alert].warn-box").waitFor(); await until(() => go.isEnabled());
  const anew_ = await $("#e2e-body").innerText();
  check(`${what}: another one leaves meanwhile: nothing is sent, and the page is drawn anew`, listOf(p).length === 5 && anew_.includes(t("e2e.confirm.anew")) && anew_.includes("Lin") && anew_.includes(t("e2e.compare.again", { who: "Bo" })), anew_);
  check(`${what}: that fits too`, !(await tooWide(b, "#e2e-sheet")).length, await tooWide(b, "#e2e-sheet")); await sweep("🔒 compared, drawn anew", "#e2e-sheet", [".warn-box", ".primary"]); await pictures("several-anew");
  if (size === "desktop") check(`${what}: all of it is seen without scrolling`, await page.evaluate(() => { const body = document.querySelector("#e2e-body"), last = body.lastElementChild.getBoundingClientRect(); return body.scrollHeight <= body.clientHeight && last.bottom <= body.getBoundingClientRect().bottom; }), await page.evaluate(() => { const b = document.querySelector("#e2e-body"); return [b.scrollHeight, b.clientHeight]; }));
  await go.click();
  check(`${what}: one change: three are out, one is in with the new keys`, await until(() => listOf(p).length === 2) && listOf(p).some((m) => m.id === BO && m.enc === anew.contact.enc) && p.tables.e2e_channels.at(-1).epoch === 6, listOf(p).map((m) => m.id));
  await $("#e2e-body .e2e-code code").waitFor(); await $("#e2e-sheet .sheet-close").click(); await $("#e2e-sheet").waitFor({ state: "hidden" });
  // Who is compared leaves themselves: there is nobody to compare any more.
  await hasKeys(p, BO); await whoCan(b); await $(".e2e-pick .member", { hasText: "Bo" }).locator("button").click(); await until(() => go.isEnabled());
  leavesWorkspace(p, BO); await go.click(); await until(async () => !await $(".e2e-number").count());
  const rest = await $("#e2e-body").innerText();
  check(`${what}: whoever is compared leaves: what is left to do is said, and nothing is sent`, listOf(p).length === 2 && rest.includes(t("e2e.rest.out", { who: "Bo" })), rest);
  check(`${what}: and nothing about the step before is over it`, !await $("#toast").isVisible());
  check(`${what}: and that fits`, !(await tooWide(b, "#e2e-sheet")).length, await tooWide(b, "#e2e-sheet")); await sweep("🔒 nobody left to compare", "#e2e-sheet", [".warn-box", ".primary"]); await pictures("several-rest");
  await go.click(); check(`${what}: and it can be done`, await until(() => listOf(p).length === 1) && await until(async () => !await $("#e2e-sheet").isVisible()), listOf(p).map((m) => m.id));
});
// The question before a device is signed out, for an account without 🔒 keys and for one that has them.
const LOST = "裝置弄丟了？也換一組 🔒 鑰匙";
for (const [size, options] of [["desktop", {}], ["phone", PHONE], ["phone, 390", { ...PHONE, viewport: { width: 390, height: 844 } }]]) await part(`signing out a device, ${size}`, { ...options, reducedMotion: "reduce", deviceScaleFactor: 2 }, async (b) => {
  const { page, $, p, call } = b, sweep = sweeper(b, size, ["light", "dark"]);
  const account = async () => { await enter(b); if (!await $("#me").isVisible() || await $("body.side-drawer:not(.menu-open)").count()) await $("#menu").click(); await $("#set-open").click(); if (await $("#set-main").isHidden()) await $("#me-open").click(); await $("#devices-others").waitFor(); };
  const pictures = async (name) => { for (const colorScheme of ["light", "dark"]) { await page.emulateMedia({ colorScheme }); await until(async () => await mode(page) === colorScheme); await shot(b, `device-${name}-${size}-${colorScheme}`); } };
  const phone = $("#devices li", { hasText: "iPhone" }).locator("button"), link = $("#ask .link-btn"), lines = async () => (await $("#ask-text > p").allTextContents()).join("|");
  const when = () => $("#devices li", { hasText: "iPhone" }).locator("small").textContent(), TEXT = "它要重新登入才能再用，沒送出的草稿會清掉。";
  await account(); await phone.click(); await $("#ask").waitFor(); await pictures("plain");
  check(`signing out a device, ${size}: which one and what happens, nothing about keys for who has none`, await lines() === `${await when()}|${TEXT}`, await lines());
  p.rpc.e2e_access = { open: true, keys: true, plan: "Pro" }; p.tables.e2e_identities = [];
  await account(); await $("#me-e2e").waitFor(); await phone.click(); await $("#ask").waitFor();
  check(`signing out a device, ${size}: nor for who may have keys and made none`, await lines() === `${await when()}|${TEXT}`, await lines());
  p.tables.e2e_identities = [{ id: "i1", enc: "x", sig: "y", user_id: U, created_at: iso(90000) }];
  await account(); await $("#me-e2e").waitFor(); await phone.click(); await $("#ask").waitFor(); await pictures("keys");
  check(`signing out a device, ${size}: with keys, one more`, await lines() === `${await when()}|${TEXT}|${LOST}`, await lines());
  check(`signing out a device, ${size}: it is all in sight`, await $("#ask").evaluate((n) => { const r = n.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && [n, ...n.querySelectorAll("*")].every((x) => x.scrollWidth <= x.clientWidth + 1 || getComputedStyle(x).display === "inline"); }));
  check(`signing out a device, ${size}: the keyboard starts on "cancel", not on that line`, await page.evaluate(() => document.activeElement.id) === "ask-no");
  if (options.hasTouch) await fits(b, `signing out a device, ${size}`, "#ask", ".link-btn", "summary", "#ask-no", "#ask-yes");
  await page.evaluate(() => document.activeElement.blur()); // a ring shows on what gets the focus, not on what has it
  await sweep("signing out a device", "#ask", [".link-btn", "#ask-yes"], undefined, "button");
  await link.click(); await $("#e2e-body .warn-box").waitFor();
  check(`signing out a device, ${size}: the line leads to making new keys, and signs nothing out`, await $("#ask").isHidden() && (await $("#e2e-body").innerText()).includes("我知道") && !call("POST", "/rest/v1/rpc/sign_out_device").length, await $("#e2e-body").innerText());
  check(`signing out a device, ${size}: the keyboard is in that window`, await page.evaluate(() => document.getElementById("e2e-sheet").contains(document.activeElement)));
  await page.keyboard.press("Escape"); await $("#e2e-sheet").waitFor({ state: "hidden" });
  check(`signing out a device, ${size}: closed, it is back on the button that asked`, await phone.evaluate((n) => document.activeElement === n));
  await phone.click(); await $("#ask-no").click();
  check(`signing out a device, ${size}: and after "cancel"`, await until(() => phone.evaluate((n) => document.activeElement === n), 2000));
  await $("#devices-others").click(); await $("#ask").waitFor(); await pictures("others");
  check(`signing out a device, ${size}: all others, as short`, await lines() === `另外 2 個登入會結束，沒送出的草稿會清掉。|${LOST}`, await lines());
  await $("#ask .learn-more summary").click();
  check(`signing out a device, ${size}: how long links to files still work is one press away`, (await $("#ask .learn-more p").innerText()) === "已經打開過的檔案連結，最多還能用 1 小時。");
});

// What comes late to the sign-in page may not push away the button that is being pressed: a press that ends beside it is none.
for (const [size, options] of [["desktop", {}], ["phone", PHONE], ["phone, 390", { ...PHONE, viewport: { width: 390, height: 844 } }]]) {
  await part(`signing in, ${size}, more buttons during the press`, { ...options, signedIn: false, reducedMotion: "reduce" }, async (b) => {
    const { page, $, call, p, context } = b, what = `signing in, ${size}`;
    let asked, say; const wasAsked = new Promise((ok) => { asked = ok; }), said = new Promise((ok) => { say = ok; });
    await context.addInitScript(knowsPasskeys, [true]);
    p.passkeys = [];
    await context.route("**/auth/v1/settings", async (route) => { asked(); await said; await route.fallback(); });
    await page.goto(home); await $("#email").fill("demo@example.com"); await wasAsked;
    check(`${what}: no passkeys before the server has said so`, await $("#login-passkey").isHidden());
    const at = async () => (await $("#login-send").boundingBox()).y, box = await $("#login-send").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
    say(); await $("#login-passkey").waitFor();
    check(`${what}: the button for the mail stays when passkeys come`, await at() === box.y, [box.y, await at()]);
    await $("#login-card .install").evaluate((n) => { n.hidden = false; });
    check(`${what}: and when the one to install comes`, await at() === box.y, [box.y, await at()]);
    await page.mouse.up();
    check(`${what}: that press sends the mail`, await until(() => call("POST", "/auth/v1/otp").length === 1, 3000), call("POST", "/auth/v1/otp").length);
  });
}
// ---- the check for robots: human.js, web/human-check/ ----
// Auth with its CAPTCHA protection on: every sign-in needs a token of the check, and each is good once.
const guarded = () => {
  const used = new Set(), needs = /^\/auth\/v1\/(otp|token|passkeys\/authentication\/options)$/;
  return (p, req) => {
    const path = new URL(req.url()).pathname;
    if (!needs.test(path) || /grant_type=refresh_token/.test(req.url())) return answer(p, req);
    const token = req.postDataJSON().gotrue_meta_security?.captcha_token, fresh = /^sample-/.test(token ?? "") && !used.has(token);
    used.add(token);
    return fresh ? answer(p, req) : [400, { code: 400, error_code: "captcha_failed", msg: `captcha protection: request disallowed (${token ? "timeout-or-duplicate" : "no captcha_token found"})` }];
  };
};
const REFUSALS = /status of 400|ERR_FAILED|Failed to load resource/;
const sentMail = (b) => b.call("POST", "/auth/v1/otp"), tokenOf = (r) => r.postDataJSON().gotrue_meta_security?.captcha_token;
const LOW = { ...PHONE, viewport: { width: 390, height: 664 } }, NARROW = { ...PHONE, viewport: { width: 320, height: 568 } };
const send = async ({ page, $ }, email = "demo@example.com") => { await page.goto(home); await $("#email").fill(email); await $("#login-send").click(); };
// Until the page has a token at hand: one that is pressed before goes without, and Auth says whether it wants one.
const countTokens = ({ context }) => context.addInitScript(() => { addEventListener("message", (e) => { if (e.data?.state === "token") window.tokens = (window.tokens ?? 0) + 1; }); });
const tokenHere = ({ page }) => page.waitForFunction(() => window.tokens);
const humanText = ({ $ }) => $("#login-check > p").innerText();
// Where the button for the mail is in the card, whether it and the languages are in sight, and whether all of the check is in sight and in the page.
const layout = ({ page }) => page.evaluate(() => {
  const at = (id) => document.getElementById(id).getBoundingClientRect(), slot = at("login-check"), inSight = (r) => r.height > 0 && r.top >= 0 && r.bottom <= innerHeight, parts = [...document.querySelectorAll("#login-check > p, #login-check iframe, #login-check button")].filter((n) => n.checkVisibility({ visibilityProperty: true })).map((n) => n.getBoundingClientRect());
  return { send: at("login-send").top - at("login-card").top, within: document.documentElement.scrollWidth <= innerWidth && parts.length > 0 && parts.every((r) => r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight + 1), slot: slot.top, sight: inSight(at("login-send")), langs: inSight(document.querySelector("#login .lang").getBoundingClientRect()) };
});

await part("human check, unseen", { signedIn: false, answers: guarded() }, async (b) => {
  const { page, $ } = b;
  await countTokens(b);
  await page.goto(home); await $("#login-form").waitFor(); await tokenHere(b);
  const places = await layout(b);
  check("human check, unseen: nothing of it shows", await $("#login-check").isHidden() && await $("#login-check iframe").isHidden());
  await $("#email").fill("demo@example.com"); await $("#login-send").click();
  await $("#login-digits").waitFor();
  check("human check, unseen: one request, with what the check gave", sentMail(b).length === 1 && /^sample-/.test(tokenOf(sentMail(b)[0])), sentMail(b).map(tokenOf));
  check("human check, unseen: the button did not move meanwhile", places.send > 0);
  await page.clock.install(); await page.evaluate(() => { const m = JSON.parse(localStorage.getItem("botdle.mailed")); localStorage.setItem("botdle.mailed", JSON.stringify({ ...m, at: m.at - 61000 })); });
  await page.reload(); await tokenHere(b); await $("#login-again").click();
  await until(() => sentMail(b).length === 2);
  check("human check, unseen: the next mail takes another", sentMail(b).length === 2 && new Set(sentMail(b).map(tokenOf)).size === 2, sentMail(b).map(tokenOf));
});
// Pressed before the check is through: only a server that wants one makes anybody wait.
await part("human check, unseen, pressed early", { signedIn: false, answers: guarded(), fine: REFUSALS }, async (b) => {
  const { page, $, context } = b;
  let go; const later = new Promise((ok) => { go = ok; });
  await context.route("https://challenges.cloudflare.com/**", async (route) => { await later; await route.fallback(); });
  await send(b); await until(() => sentMail(b).length === 1); await page.waitForTimeout(200);
  check("human check, unseen, pressed early: sent at once, and nothing shows while the check is on its way", sentMail(b).length === 1 && tokenOf(sentMail(b)[0]) === undefined && await $("#login-check").isHidden());
  go(); await $("#login-digits").waitFor();
  check("human check, unseen, pressed early: then the mail goes by itself with what it gave", sentMail(b).length === 2 && /^sample-/.test(tokenOf(sentMail(b)[1])) && await $("#login-check").isHidden(), sentMail(b).map(tokenOf));
});
for (const [what, how] of [["the frame is blocked", "gone"], ["Cloudflare's script is blocked", "no script"], ["Cloudflare refuses", "block"], ["it wants a press", "ask"], ["it never ends", "silent"]]) {
  await part(`human check, switched off, ${what}`, { signedIn: false, fine: REFUSALS }, async (b) => {
    b.human.how = how;
    const from = Date.now();
    await send(b); await b.$("#login-digits").waitFor();
    check(`human check, switched off, ${what}: the mail is sent, and nobody is told anything`, sentMail(b).length === 1 && tokenOf(sentMail(b)[0]) === undefined && await b.$("#login-check").isHidden(), `${Date.now() - from} ms`);
    if (how === "silent") check("human check, switched off, it never ends: and the mail did not wait for it", Date.now() - from < 10000, `${Date.now() - from} ms; the check is given up after 20 s`);
  });
}
for (const [size, options] of [["desktop", {}], ["phone", PHONE], ["390 by 664", LOW], ["390 by 664, English", { ...LOW, locale: "en-US" }], ["320", NARROW], ["320, dark, English", { ...NARROW, colorScheme: "dark", locale: "en-US" }]]) {
  const what = `human check, a press, ${size}`, words = /English/.test(size) ? en.text : zhHant.text;
  await part(what, { ...options, signedIn: false, answers: guarded(), fine: REFUSALS, reducedMotion: "reduce" }, async (b) => {
    const { page, $, human } = b;
    human.how = "ask";
    if (/664/.test(size)) { await b.context.addInitScript(knowsPasskeys, [true]); b.p.passkeys = []; } // with that button too, there is the least room
    await page.goto(home); if (/664/.test(size)) await $("#login-passkey").waitFor();
    await $("#email").fill("old@example.com");
    const before = await layout(b);
    await $("#login-send").click(); await $("#login-check iframe").waitFor();
    const now = await layout(b);
    check(`${what}: it says what to do, in the page's language, and all of it is in sight`, await humanText(b) === words["human.ask"] && now.within, [await humanText(b), now]);
    check(`${what}: the button for the mail stays where it was`, now.send === before.send, [before, now]);
    if (/664/.test(size)) check(`${what}: it is in sight before and after, and the languages before`, before.sight && before.langs && now.sight, [before, now]);
    check(`${what}: the frame has the focus and a name`, await page.evaluate(() => document.activeElement.tagName) === "IFRAME" && await $("#login-check iframe").getAttribute("title") === words["human.title"]);
    await shot(b, `human-ask-${size.replace(/\W+/g, "-")}`);
    await $("#email").fill("demo@example.com"); // another address: what waited for the press is over
    check(`${what}: another address puts it away, and the button still stays`, await $("#login-check iframe").isHidden() && (await layout(b)).send === before.send && await $("#login-send").isEnabled());
    await $("#login-send").click(); await $("#login-check iframe").waitFor();
    const refusals = sentMail(b).length;
    await page.keyboard.press("Tab"); await page.keyboard.press("Space"); // the keyboard is in the frame already
    await $("#login-digits").waitFor();
    const last = sentMail(b).slice(refusals);
    check(`${what}: pressed with the keyboard, the mail goes by itself, to the new address`, last.length === 1 && last[0].postDataJSON().email === "demo@example.com" && /^sample-/.test(tokenOf(last[0])), last.map((r) => r.postData()));
    check(`${what}: and it is gone from the page`, await $("#login-check").isHidden());
  });
}
for (const [how, key] of [["block", "human.blocked"], ["gone", "human.failed"], ["no script", "human.failed"]]) for (const [size, options] of [["desktop", {}], ["390 by 664", LOW], ["320", NARROW]]) {
  const what = `human check, ${how}, ${size}`;
  await part(what, { ...options, signedIn: false, answers: guarded(), fine: REFUSALS, reducedMotion: "reduce" }, async (b) => {
    const { page, $, human } = b;
    human.how = how;
    if (/664/.test(size)) { await b.context.addInitScript(knowsPasskeys, [true]); b.p.passkeys = []; } // with that button too, there is the least room
    await page.goto(home); if (/664/.test(size)) await $("#login-passkey").waitFor();
    await $("#email").fill("demo@example.com");
    const before = await layout(b);
    await $("#login-send").click(); await $("#login-check button").waitFor();
    const now = await layout(b);
    check(`${what}: says why and has a button to try again, all in sight, in the page's own words only`, await humanText(b) === zhHant.text[key] && now.within && !/captcha|[a-z]{4}/i.test((await $("#login-card").innerText()).replace(/Botdle|Email|passkey|繁體中文|English/gi, "")), [await humanText(b), now, await $("#login-card").innerText()]);
    check(`${what}: the button for the mail stays, and can be pressed`, now.send === before.send && await $("#login-send").isEnabled(), [before, now]);
    if (/664/.test(size)) check(`${what}: it is in sight before and after, and the languages before`, before.sight && before.langs && now.sight, [before, now]);
    await shot(b, `human-${how.replace(" ", "-")}-${size.replace(/\W+/g, "-")}`);
    human.how = "pass"; await $("#login-check button").click(); await $("#login-digits").waitFor();
    check(`${what}: tried again, the mail goes by itself`, sentMail(b).filter(tokenOf).length === 1);
  });
}
// Come with the invite of a friend: what it says stands above the form, and the check below it.
for (const [size, options] of [["390 by 664", LOW], ["390 by 664, English, dark", { ...LOW, locale: "en-US", colorScheme: "dark" }], ["320", NARROW], ["320, English", { ...NARROW, locale: "en-US" }]]) {
  const what = `human check, a friend's invite, ${size}`, by = "a-friend-with-quite-a-long-name-that-has-to-break";
  await part(what, { ...options, signedIn: false, answers: guarded(), fine: REFUSALS, reducedMotion: "reduce" }, async (b) => {
    const { page, $, human, p, call } = b;
    p.hub = { "/v1/invites/look": () => ({ invited_by: by }), "/v1/invites/open": () => ({}) }; human.how = "ask";
    if (/664/.test(size)) { await b.context.addInitScript(knowsPasskeys, [true]); p.passkeys = []; }
    await page.goto(`${home}#code=friend-code`); await $("#login-friend", { hasText: by }).waitFor(); if (/664/.test(size)) await $("#login-passkey").waitFor();
    await $("#email").fill("demo@example.com");
    const before = await layout(b);
    await shot(b, `human-friend-before-${size.replace(/\W+/g, "-")}`);
    await $("#login-send").click(); await $("#login-check iframe").waitFor();
    const now = await layout(b), box = await $("#login-friend").evaluate((n) => ({ cut: n.scrollWidth > n.clientWidth, there: n.checkVisibility() }));
    await shot(b, `human-friend-${size.replace(/\W+/g, "-")}`);
    check(`${what}: all of the check is in sight, and the button for the mail with it, where it was`, now.within && now.sight && now.send === before.send && box.there && !box.cut, [before, now, box]);
    await page.frameLocator("#login-check iframe").locator("input").click(); await $("#login-digits").waitFor();
    check(`${what}: the account is opened once, and the mail goes with the token`, call("POST", "/functions/v1/api/v1/invites/open").length === 1 && sentMail(b).length === 2 && /^sample-/.test(tokenOf(sentMail(b)[1])), sentMail(b).map(tokenOf));
  });
}
await part("human check, a friend's invite, switched off, it never ends", { signedIn: false, fine: REFUSALS }, async (b) => {
  b.p.hub = { "/v1/invites/look": () => ({ invited_by: "demo" }), "/v1/invites/open": () => ({}) }; b.human.how = "silent";
  await b.page.goto(`${home}#code=friend-code`); await b.$("#login-friend").waitFor(); await b.$("#email").fill("demo@example.com");
  const from = Date.now(); await b.$("#login-send").click(); await b.$("#login-digits").waitFor();
  check("human check, a friend's invite, switched off, it never ends: the mail doesn't wait for it", sentMail(b).length === 1 && tokenOf(sentMail(b)[0]) === undefined && Date.now() - from < 10000, `${Date.now() - from} ms`);
});
await part("human check, always refused", { signedIn: false, fine: REFUSALS, answers: (p, req) => new URL(req.url()).pathname === "/auth/v1/otp" ? [400, { code: 400, error_code: "captcha_failed", msg: "captcha protection: request disallowed (invalid-input-secret)" }] : answer(p, req) }, async (b) => {
  await send(b); await b.$("#login-check button").waitFor();
  const n = sentMail(b).length; await b.page.waitForTimeout(600);
  check("human check, always refused: tried twice, then it is up to the person", n === 2 && sentMail(b).length === 2, [n, sentMail(b).length]);
});
await part("human check, password", { signedIn: false, fine: REFUSALS, answers: ((open) => (p, req) => { const got = open(p, req); return got[0] === 200 ? passwords(p, req) : got; })(guarded()) }, async (b) => {
  const { page, $, human } = b;
  human.how = "ask";
  await page.goto(`${home}?${BY_PASSWORD}`); await $("#login-password").waitFor();
  await byPassword(b, RIGHT, SECRET); await $("#login-check iframe").waitFor();
  check("human check, password: a refusal by the check is not called a wrong password", await $("#password-msg").innerText() === "");
  await page.frameLocator("#login-check iframe").locator("input").click();
  await $("#messages .msg").first().waitFor();
  check("human check, password: pressed, it signs in without typing the password again", page.url() === home);
  check("human check, password: signed in, the frame is gone", await $("#login-check iframe").count() === 0);
});
await part("human check, signed in", {}, async (b) => {
  await enter(b);
  check("human check, signed in: nothing of it is asked for", !b.human.asked.length, b.human.asked);
});
await part("human check, others who send messages", { signedIn: false, answers: guarded(), fine: REFUSALS }, async (b) => {
  const { page, $, human } = b;
  human.how = "ask";
  await page.goto(home); await until(() => human.given);
  // From the page itself, so not from the frame: it is not believed.
  await page.evaluate(() => postMessage({ botdle: "human-check", state: "token", token: "sample-forged" }, "*"));
  await $("#email").fill("demo@example.com"); await $("#login-send").click(); await $("#login-check iframe").waitFor();
  check("human check, others who send messages: a token from elsewhere is not used", !sentMail(b).map(tokenOf).includes("sample-forged"), sentMail(b).map(tokenOf));
});
// Passkeys, where the browser and the server have them, and nothing of them where one doesn't. How they work is in flows.mjs.
const PASSKEYS = [["k1", "Windows · Chrome", 4000, null], ["k2", "放在客廳書桌左邊抽屜裡的那台很舊但還能用的筆記型電腦 the-old-laptop-in-the-left-drawer", 90000, 3000], ["k3", "iCloud Keychain", 9000000, 86400]]
  .map(([id, friendly_name, ago, used]) => ({ id, friendly_name, created_at: iso(ago), ...(used !== null && { last_used_at: iso(used) }) }));
// WebKit on Linux knows none. Whether this one suggests any for the address is not what is looked at here: it doesn't.
// What stands in for the browser's own window goes on navigator.credentials, which `window.kept` holds on to: WebKit
// throws away such an object when nobody has it, makes a new one the next time, and the real function is back.
await part("passkeys, where there are none", { signedIn: false }, async (b) => {
  const { page, $, call, p, context } = b, about = () => p.calls.filter((r) => /passkeys|\/settings$/.test(new URL(r.url()).pathname)).map((r) => new URL(r.url()).pathname);
  await context.addInitScript(knowsPasskeys, [true]);
  await page.goto(home); await $("#login").waitFor(); await until(() => about().length);
  await page.waitForTimeout(200);
  check("passkeys: switched off at the server: one question, and nothing of them at the sign-in page", about().join() === "/auth/v1/settings" && await $("#login-passkey").isHidden() && !await $("#login-msg").innerText(), about());
  // Switched on while somebody is signed in: loading the page again is enough to find them in the settings.
  const settings = async () => { await $("#set-open").click(); await $("#devices-others").waitFor(); };
  await $("#email").fill("demo@example.com"); await $("#login-send").click(); await $("#login-digits").fill("123456"); await $("#login-code-go").click(); await $("#app").waitFor();
  await settings(); await page.waitForTimeout(200);
  check("passkeys: switched off: nothing of them in the settings", await $("#passkeys").isHidden());
  p.passkeys = []; await page.reload(); await $("#app").waitFor(); await settings();
  check("passkeys: switched on meanwhile: there after loading the page again, with the button to add one", await until(() => $("#passkeys-add").isVisible()));
  await page.evaluate(() => localStorage.clear());
  await context.addInitScript(knowsPasskeys, [false]); p.passkeys = PASSKEYS; p.calls.length = 0;
  await page.goto("about:blank"); await page.goto(home); await $("#login").waitFor(); await page.waitForTimeout(200);
  check("passkeys: a browser that knows none: not even that question", !about().length && await $("#login-passkey").isHidden(), about());
  await $("#email").fill("demo@example.com"); await $("#login-send").click(); await $("#login-digits").fill("123456"); await $("#login-code-go").click(); await $("#app").waitFor();
  await $("#set-open").click(); await $("#devices-others").waitFor(); await page.waitForTimeout(200);
  check("passkeys: nor anything in the settings", !about().length && await $("#passkeys").isHidden(), about());
  await $("#devices li button[aria-label]").first().click(); await $("#ask").waitFor();
  check("passkeys: nor in the question before signing out", !/passkey/i.test(await $("#ask").innerText()), await $("#ask").innerText());
});
// Asked once whether to add one, right after signing in by mail. account: what Auth has of the person; amr: how they signed in.
const asksOnce = () => {
  const it = { account: {}, method: "otp", ago: 5 };
  const who = () => ({ ...user, user_metadata: it.account });
  const made = () => ({ ...session, user: who(), access_token: `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: U, role: "authenticated", exp: expires_at, amr: [{ method: it.method, timestamp: Math.floor(Date.now() / 1000) - it.ago }] })}.c2FtcGxl` });
  it.answers = (p, req) => {
    const path = new URL(req.url()).pathname;
    if (path === "/auth/v1/user") { if (req.method() === "PUT") Object.assign(it.account, req.postDataJSON().data); return [200, who()]; }
    return path === "/auth/v1/verify" || path === "/auth/v1/token" ? [200, made()] : answer(p, req);
  };
  return it;
};
const byCode = async ({ $ }) => { await $("#email").fill("demo@example.com"); await $("#login-send").click(); await $("#login-digits").fill("123456"); await $("#login-code-go").click(); };
{
  // Signs in, waits until the page has asked all it asks, and says whether the line is there.
  const seen = async (b, { passkeys = [], must = false } = {}) => {
    b.p.passkeys = passkeys; b.p.rpc.must_confirm = must;
    await b.context.addInitScript(knowsPasskeys, [true]);
    await b.page.goto(b.to ?? home); await $in(b); return b.$("#passkey-tip").isVisible();
  };
  const $in = async (b) => { await b.$("#login").waitFor(); await byCode(b); await b.$("#app").waitFor(); await b.page.waitForTimeout(500); };
  const tip = asksOnce();
  await part("passkey tip, once", { signedIn: false, answers: tip.answers }, async (b) => {
    const { page, $, call, p } = b;
    check("passkey tip: signed in by mail, none yet: asked", await seen(b));
    check("passkey tip: it doesn't stand in the way: the channel is there and can be typed in", await $("#body").isEditable() && !await page.locator("dialog[open]").count());
    await page.reload(); check("passkey tip: not answered: still there after loading the page again", await until(() => $("#passkey-tip").isVisible()));
    await $("#passkey-tip-no").click();
    check("passkey tip: not now: gone, and the account keeps that", await $("#passkey-tip").isHidden() && await until(() => tip.account.passkey_tip === "off") && await until(() => page.evaluate(() => !Object.keys(localStorage).some((k) => k.startsWith("botdle.passkey-tip")))), tip.account);
    p.calls.length = 0; await page.reload(); await $("#app").waitFor(); await page.waitForTimeout(500);
    check("passkey tip: not again, and nothing is asked for it", await $("#passkey-tip").isHidden() && !call("GET", "/auth/v1/passkeys").length);
    const other = await open({ signedIn: false, answers: tip.answers });
    check("passkey tip: answered on one device, not asked on another", !await seen(other));
    await other.close("passkey tip, on another device");
  });
  for (const [name, of, set, more = {}] of [
    ["signed in with a passkey", {}, { method: "webauthn" }], ["signed in with a password", {}, { method: "password" }], ["signed in by mail an hour ago", {}, { ago: 3600 }],
    ["has a passkey", { passkeys: PASSKEYS }, {}], ["the server has none", { passkeys: null }, {}], ["a code would be asked for first", { must: true }, {}],
    ["the first steps are shown", {}, {}, { guide: null }],
  ]) await part(`passkey tip, not where: ${name}`, { signedIn: false, answers: Object.assign(asksOnce(), set).answers, ...more }, async (b) => {
    if (more.guide === null) { b.p.tables.messages.length = 0; b.p.tables.connectors[0].capabilities = ["hosted"]; b.p.tables.connectors.pop(); } // their own bot never came
    check(`passkey tip: ${name}: not asked`, !await seen(b, of));
    if (more.guide === null) check("passkey tip: those are there instead", await b.$("#guide").isVisible());
  });
  await part("passkey tip, a link to a channel", { signedIn: false, answers: asksOnce().answers }, async (b) => {
    b.p.tables.channels.push({ ...b.p.tables.channels[0], id: "22222222-2222-4222-8222-222222222222", name: "plans" }); b.to = `${home}#c=22222222-2222-4222-8222-222222222222`;
    check("passkey tip: in the channel they were going to", await seen(b) && (await b.$("#channel-title").innerText()).includes("plans"), await b.$("#channel-title").innerText());
  });
  await part("passkey tip, an assistant waits", { signedIn: false, answers: asksOnce().answers }, async (b) => {
    b.p.passkeys = []; b.p.rpc.must_confirm = false;
    await b.context.addInitScript(knowsPasskeys, [true]); await b.page.goto(home); await b.$("#login").waitFor();
    await b.page.evaluate(() => localStorage.setItem("botdle.oauth", "auth1"));
    await byCode(b); await b.page.waitForURL(/oauth\/consent/);
    check("passkey tip: on to the assistant's page, nothing asked on the way", !b.call("GET", "/auth/v1/passkeys").length);
    await b.page.waitForTimeout(300);
  });
  for (const [size, options] of [["desktop", {}], ["phone", PHONE]]) for (const locale of ["zh-TW", "en-US"]) {
    const what = `passkey tip, ${size}, ${locale}`;
    await part(what, { ...options, locale, signedIn: false, reducedMotion: "reduce", deviceScaleFactor: 2, answers: asksOnce().answers }, async (b) => {
      const { page, $ } = b;
      check(`${what}: there`, await seen(b));
      for (const colorScheme of ["light", "dark"]) { await page.emulateMedia({ colorScheme }); await until(async () => await mode(page) === colorScheme); await shot(b, `passkey-tip-${size}-${locale}-${colorScheme}`); }
      if (options.hasTouch) await fits(b, what, "#channel", "#passkey-tip-go", "#passkey-tip-no");
      check(`${what}: the text box stays in view`, await $("#body").evaluate((n) => n.getBoundingClientRect().bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth));
      await sweeper(b, what, ["light", "dark"])("the line", "#passkey-tip", ["#passkey-tip-go", "#passkey-tip-no"], undefined, "button");
    });
  }
}
// Signed in where the keys of 🔒 channels are not open yet: a line says so, after the one about a passkey, and so does an empty 🔒 channel.
for (const [size, options] of [["desktop", {}], ["phone", PHONE]]) for (const locale of ["zh-TW", "en-US"]) {
  const what = `🔒 not open here, ${size}, ${locale}`, { text } = locale === "en-US" ? en : zhHant;
  await part(what, { ...options, locale, signedIn: false, reducedMotion: "reduce", deviceScaleFactor: 2, answers: asksOnce().answers }, async (b) => {
    const { page, $, p } = b, look = sweeper(b, what, ["light", "dark"]), tip = $("#locked-tip");
    const pictures = async (name) => { for (const colorScheme of ["light", "dark"]) { await page.emulateMedia({ colorScheme }); await until(async () => await mode(page) === colorScheme); await shot(b, `lock-${name}-${size}-${locale}-${colorScheme}`); } };
    lockable(p); p.passkeys = []; p.rpc.must_confirm = false;
    p.tables.e2e_identities.push({ id: "i1", user_id: U, enc: "made", sig: "elsewhere", created_at: iso(), retired_at: null });
    p.tables.channels.push({ ...p.tables.channels[0], id: "22222222-2222-4222-8222-222222222222", name: "plans", e2e: true });
    await b.context.addInitScript(knowsPasskeys, [true]);
    await page.goto(home); await $("#login").waitFor(); await byCode(b); await $("#app").waitFor(); await $("#passkey-tip").waitFor();
    check(`${what}: one line at a time: the one about a passkey is first`, await until(() => tip.evaluate((n) => !n.hidden)) && !await tip.isVisible());
    // Nobody has seen it yet, so it is still to be said.
    await page.reload(); await $("#passkey-tip").waitFor(); check(`${what}: loaded again before that one is answered: it still waits behind it`, await until(() => tip.evaluate((n) => !n.hidden)) && !await tip.isVisible());
    await $("#passkey-tip-no").click(); await tip.waitFor();
    check(`${what}: then this one`, (await tip.innerText()).includes(text["e2e.tip"]) && await $("#body").isEditable(), await tip.innerText());
    await pictures("tip");
    if (options.hasTouch) await fits(b, what, "#channel", "#locked-tip-go", "#locked-tip-no");
    check(`${what}: the text box stays in view`, await $("#body").evaluate((n) => n.getBoundingClientRect().bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth));
    await look("the line", "#locked-tip", ["#locked-tip-go", "#locked-tip-no"], undefined, "button");
    if (await $("body.side-drawer:not(.menu-open)").count()) await $("#menu").click();
    await $("#channels li", { hasText: "plans" }).click(); await $("#messages .empty-lock").waitFor();
    check(`${what}: an empty 🔒 channel says it itself, so the line isn't there as well`, (await $("#messages").innerText()).includes(text["e2e.empty.locked"]) && !(await $("#messages").innerText()).includes(text["e2e.empty.help"]) && !await tip.isVisible(), await $("#messages").innerText());
    await pictures("empty");
    if (options.hasTouch) await fits(b, `${what}: the empty channel`, "#channel", "#messages .empty button");
    await look("the empty channel", "#messages", [".empty button"], undefined, "button");
    await $("#messages .empty button").click(); await $("#e2e-body form").waitFor();
    check(`${what}: its button opens the window for the recovery code`, (await $("#e2e-body").innerText()).includes(text["e2e.locked.lead"]), await $("#e2e-body").innerText());
    await page.keyboard.press("Escape");
    await page.reload(); check(`${what}: loaded again, not answered: still there`, await until(() => tip.evaluate((n) => !n.hidden)));
    if (await $("body.side-drawer:not(.menu-open)").count()) await $("#menu").click();
    await $("#channels li", { hasText: "general" }).click(); await $("#locked-tip-no").click(); check(`${what}: not now: gone`, await tip.isHidden());
    await page.reload(); await $("#me-e2e").waitFor({ state: "attached" }); await page.waitForTimeout(300);
    check(`${what}: loaded again: not said again`, await tip.evaluate((n) => n.hidden));
  });
}
for (const [size, options] of [["desktop", {}], ["phone", PHONE]]) for (const locale of ["zh-TW", "en-US"]) {
  const what = `passkeys, ${size}, ${locale}`;
  await part(what, { ...options, locale, signedIn: false, reducedMotion: "reduce", deviceScaleFactor: 2 }, async (b) => {
    const { page, $, p, context } = b, sweep = sweeper(b, what, ["light", "dark"]);
    const pictures = async (name) => { for (const colorScheme of ["light", "dark"]) { await page.emulateMedia({ colorScheme }); await until(async () => await mode(page) === colorScheme); await shot(b, `passkeys-${name}-${size}-${locale}-${colorScheme}`); } };
    const see = (id) => page.evaluate((id) => document.getElementById(id).scrollIntoView({ block: "end" }), id);
    await context.addInitScript(knowsPasskeys, [true]); p.passkeys = [];
    await page.goto(home); await $("#login-passkey").waitFor(); await pictures("login");
    if (options.hasTouch) await fits(b, `${what}: the sign-in page`, "#login", "#email", "#login-send", "#login-passkey");
    await sweep("the sign-in page with passkeys", "#login-card", ["#login-send", "#login-passkey"], undefined, "button");
    // Someone who never added one sees the button, presses it, and the browser says only that nothing came of it.
    await page.evaluate(() => { (window.kept = navigator.credentials).get = async () => { throw new DOMException("no", "NotAllowedError"); }; });
    await $("#login-passkey").click(); await until(async () => await $("#login-msg").innerText());
    const [how, sets, account] = await page.evaluate(() => ["#login-msg", '[data-i18n="set.title"]', '[data-i18n="set.me"]'].map((s) => document.querySelector(s).textContent));
    check(`${what}: no passkey yet: it says to sign in by email first, and where to add one, by the names that are there`, /email|信/.test(how) && how.includes(`${sets} › ${account}`), how);
    check(`${what}: and all of it is in view`, await $("#login-msg").evaluate((n) => { const r = n.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth; }));
    await pictures("login-stopped");
    await $("#email").fill("demo@example.com"); await $("#login-send").click(); await $("#login-digits").waitFor();
    check(`${what}: not beside the code, when the mail is on its way`, await $("#login-passkey").isHidden());
    await $("#login-digits").fill("123456"); await $("#login-code-go").click(); await $("#app").waitFor();
    if (options.hasTouch) await $("#menu").click();
    await $("#set-open").click(); if (await $("#set-main").isHidden()) await $("#me-open").click();
    const open = async (list) => { p.passkeys = list; await $("#look-open").evaluate((n) => n.click()); await $("#me-open").evaluate((n) => n.click()); await $("#devices-others").waitFor(); await until(async () => await $("#passkeys li").count() === list.length && await $("#passkeys-add").count()); await see("passkeys"); };
    for (const [name, list] of [["none", []], ["one", PASSKEYS.slice(0, 1)], ["many", PASSKEYS]]) { await open(list); await pictures(name); }
    if (options.hasTouch) await fits(b, `${what}: the list`, "#settings-sheet", "#passkeys li button", "#passkeys-add");
    check(`${what}: nothing is cut off or sticks out`, await page.evaluate(() => { const box = document.getElementById("set-body"); return box.scrollWidth <= box.clientWidth && [...document.querySelectorAll("#passkeys *")].every((n) => n.getBoundingClientRect().right <= box.getBoundingClientRect().right); }));
    await sweep("the list of passkeys", "#passkeys", [".rename", ".danger", "#passkeys-add"], undefined, "button");
    await $("#passkeys .rename").nth(1).click(); await pictures("rename");
    if (options.hasTouch) await fits(b, `${what}: renaming`, "#settings-sheet", "#passkeys form button", "#passkeys form input");
    await page.keyboard.press("Escape");
    check(`${what}: Esc ends the renaming, not the settings`, !await $("#passkeys form").count() && await $("#settings-sheet").isVisible());
    await $("#devices-others").click(); await $("#ask").waitFor(); await pictures("others");
    check(`${what}: before signing out the others it says that passkeys stay`, /passkey/i.test(await $("#ask-text").innerText()), await $("#ask-text").innerText());
    await $("#ask-no").click();
    p.rpc.must_confirm = () => [200, true];
    await see("passkeys"); await $("#passkeys-add").click(); await $("#confirm-sheet").waitFor(); await pictures("confirm");
    await $("#confirm-go").click(); await $("#confirm-digits").waitFor(); await pictures("confirm-code");
    if (options.hasTouch) await fits(b, `${what}: the code`, "#confirm-sheet", "#confirm-digits", "#confirm-no", "#confirm-go", "#confirm-again");
    await sweep("the code before a passkey", "#confirm-sheet", ["#confirm-go", "#confirm-no"], undefined, "button");
    await page.keyboard.press("Escape");
    check(`${what}: Esc closes only the question`, await until(async () => await $("#confirm-sheet").isHidden() && await $("#passkeys-add").isEnabled()) && await $("#settings-sheet").isVisible());
  });
}

// 🔒 with a passkey, from the first time to a device that can't open them with it. The browser's own window is played:
// what a passkey gives depends on the device and on which one it is. For real: ONLY=locked in flows.mjs.
const devicePasskeys = ([device, id]) => {
  window.device = { device, id, says: null, gave: [] };
  const four = new Uint8Array(4).buffer, base64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b)));
  (window.kept = navigator.credentials).get = async (o) => {
    const { device, id, says, none } = window.device;
    if (says) throw new DOMException("not now", says);
    if (none) return { id: btoa(`credential-${id}`).replaceAll("=", ""), type: "public-key", response: { clientDataJSON: four, authenticatorData: four, signature: four, userHandle: null }, getClientExtensionResults: () => ({}) };
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(device + id), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const first = await crypto.subtle.sign("HMAC", key, o.publicKey.extensions.prf.eval.first);
    window.device.gave.push(base64(first));
    return { id: btoa(`credential-${id}`).replaceAll("=", ""), type: "public-key", response: { clientDataJSON: four, authenticatorData: four, signature: four, userHandle: null }, getClientExtensionResults: () => ({ prf: { results: { first } } }) };
  };
  window.kept.create = async () => { window.device.made = true; return { id: btoa("credential-made").replaceAll("=", ""), type: "public-key", response: { clientDataJSON: four, attestationObject: four }, getClientExtensionResults: () => window.device.adds ?? {} }; };
};
for (const [size, options] of [["desktop", {}], ["phone", LOCK]]) for (const locale of ["zh-TW", "en-US"]) {
  const what = `🔒 with a passkey, ${size}, ${locale}`, { text } = locale === "en-US" ? en : zhHant, how = { ...options, locale, reducedMotion: "reduce", deviceScaleFactor: 2 };
  await part(what, { ...how, signedIn: false }, async (first) => {
    const gave = [];
    const helpers = (b) => {
      const { page, $ } = b, look = sweeper(b, what, ["light", "dark"]);
      return { ...b, go: (key, box = "#e2e-body") => $(`${box} button`, { hasText: text[key] }).first().click(),
        at: async (key) => { await $("#e2e-body p", { hasText: text[key].slice(0, 30) }).first().waitFor(); },
        // Pictures, sizes for a finger, contrast, and that nothing is cut off.
        see: async (name, within, ...must) => {
          for (const colorScheme of ["light", "dark"]) { await page.emulateMedia({ colorScheme }); await until(async () => await mode(page) === colorScheme); await shot(b, `lock-passkey-${name}-${size}-${locale}-${colorScheme}`); }
          if (options.hasTouch) await fits(b, `${what}: ${name}`, within, ...must);
          await page.evaluate(() => document.activeElement?.blur()); // pressed with the mouse: it has the focus without a ring
          await look(name, within, must, undefined, "button");
          check(`${what}: ${name}: nothing sticks out`, await $(within).evaluate((n) => { const box = n.getBoundingClientRect(); return n.scrollWidth <= n.clientWidth && [...n.querySelectorAll("*")].filter((x) => x.checkVisibility()).every((x) => x.getBoundingClientRect().right <= box.right + 1); }));
        },
        settings: async () => { if (await $("#settings-sheet").isVisible()) return; if (await $("body.side-drawer:not(.menu-open)").count()) await $("#menu").click(); await $("#set-open").click(); if (await $("#set-main").isHidden()) await $("#me-open").click(); await $("#me-e2e button").waitFor(); } };
    };
    const signIn = async (b) => { await b.page.goto(home); await b.$("#login-passkey").waitFor(); await b.$("#login-passkey").click(); await b.$("#app").waitFor(); await b.$("#me-e2e").waitFor({ state: "attached" }); };
    const there = async (device, signedIn, walk) => { // another device of this person, with the same server
      const strict = guarded(), b = await open({ ...how, signedIn, answers: (p, req) => (p.robots ? strict : answer)(p, req) }); lockable(b.p); b.p.passkeys = first.p.passkeys;
      for (const t of ["e2e_identities", "e2e_backups", "e2e_passkey_backups"]) b.p.tables[t] = structuredClone(first.p.tables[t]);
      await b.context.addInitScript(knowsPasskeys, [true]); await b.context.addInitScript(devicePasskeys, [device, "k1"]);
      if (signedIn) { await enter(b); await drawn(b); } else await signIn(b);
      await walk(helpers(b)); gave.push([b, await b.page.evaluate(() => window.device.gave)]); await b.close(`${what}: another device`);
    };

    // The first device: keys and passkey in one go.
    first.p.passkeys = PASSKEYS.slice(0, 2); lockable(first.p);
    await first.context.addInitScript(knowsPasskeys, [true]); await first.context.addInitScript(devicePasskeys, ["desk", "k1"]);
    await signIn(first); const one = helpers(first), { $ } = first;
    await one.settings(); await $("#me-e2e button").click(); await $("#e2e-body .primary").click();
    const code = await $("#e2e-body .e2e-code code").textContent(), box = $("#e2e-body form input[type=checkbox]");
    check(`${what}: with the code, this passkey is offered and ticked`, await box.isChecked() && (await $("#e2e-body").innerText()).includes(text["e2e.passkey.reads"]));
    await box.scrollIntoViewIfNeeded(); await one.see("first", "#e2e-body", "form .primary", "label.check");
    await typeCode(first, code); await $("#e2e-sheet").waitFor({ state: "hidden" });
    check(`${what}: done, and it says so`, (await $("#toast").innerText()) === text["e2e.made.also"] && first.p.tables.e2e_passkey_backups.length === 1, await $("#toast").innerText());
    const marked = $("#passkeys li", { hasText: text["passkeys.opens"] });
    check(`${what}: in the list, the row of this passkey says that it opens them too, and no other`, await until(async () => await marked.count() === 1 && await marked.getAttribute("data-id") === "k1", 5000), await $("#passkeys").innerText());
    await marked.scrollIntoViewIfNeeded(); await one.see("row", "#passkeys", "li button", "#passkeys-add");

    // The same passkey where it gives the same: signed in and open at once.
    await there("desk", false, async (b) => {
      await b.$("#toast").waitFor(); const said = await b.$("#toast").innerText(); // the row is there before the keys are read
      check(`${what}: another device, one press: signed in, and they are open`, said === text["e2e.opened"], said);
      await shot(b, `lock-passkey-opened-${size}-${locale}`);
      await b.settings(); check(`${what}: ... and the row says that this device reads them`, (await b.$("#me-e2e").innerText()).includes(text["e2e.state.ready"]), await b.$("#me-e2e").innerText());
    });
    // Where it gives something else: signed in, and the recovery code with why.
    await there("laptop", false, async (b) => {
      await b.settings(); await b.$("#me-e2e button").click(); await b.at("e2e.locked.unopened");
      check(`${what}: it doesn't open here: the code is asked for, and nothing was written`, await b.$("#e2e-body form input").first().isVisible() && !b.call("POST", "/rest/v1/rpc/e2e_add_passkey_backup").length);
      await b.see("unopened", "#e2e-body", "form .primary", "label.check");
      b.p.tables.e2e_passkey_backups = [1, 2, 3, 4, 5].map((n) => ({ ...first.p.tables.e2e_passkey_backups[0], id: `old${n}`, created_at: iso(9e6 - n * 9e5) }));
      await b.page.reload(); await b.$("#me-e2e").waitFor({ state: "attached" }); // reloaded, what the passkey gave is gone
      await b.settings(); await b.$("#me-e2e button").click(); await b.at("e2e.locked.passkey.lead"); await b.go("e2e.passkey.open"); await b.at("e2e.locked.unopened");
      check(`${what}: five copies: it says that the oldest one goes`, (await b.$("#e2e-body .e2e-also").innerText()).includes(text["e2e.passkey.full"].split("{day}")[0]), await b.$("#e2e-body").innerText());
      await b.see("full", "#e2e-body", "form .primary", "label.check");
      await typeCode(b, code); await b.$("#e2e-sheet").waitFor({ state: "hidden" });
      check(`${what}: ... and it did, and it opens here from now on`, (await b.$("#toast").innerText()) === text["e2e.opened.also"] && b.p.tables.e2e_passkey_backups.length === 5 && !b.p.tables.e2e_passkey_backups.some((c) => c.id === "old1"), await b.$("#toast").innerText());
    });
    // Signed in by mail: a button, and what it says when it is cancelled.
    await there("desk", true, async (b) => {
      const before = site.seen.length, ours = () => site.seen.slice(before).filter((x) => x.endsWith("/human.js")).length;
      await b.settings(); await b.see("locked-row", "#me-e2e", "button"); const early = ours(); await b.$("#me-e2e button").click(); await b.at("e2e.locked.passkey.lead");
      check(`${what}: our part of the check for robots comes with the window, so that a press has nothing to wait for`, !early && await until(() => ours() === 1), [early, ours()]);
      await b.see("locked", "#e2e-body", ".e2e-way .primary", "form button", "form input");
      await b.page.evaluate(() => { window.device.says = "NotAllowedError"; }); await b.go("e2e.passkey.open"); await b.$("#e2e-body .e2e-way .error", { hasText: /./ }).waitFor();
      check(`${what}: cancelled: words, and the button is there again with the keyboard on it`, (await b.$("#e2e-body .e2e-way .error").innerText()) === text["e2e.passkey.stopped"] && await b.$("#e2e-body .e2e-way .primary").isEnabled() && await b.page.evaluate(() => document.activeElement.closest(".e2e-way") !== null));
      await b.see("stopped", "#e2e-body", ".e2e-way .primary", ".error");
      // Auth wants to know that a person is here, and the check wants a press.
      check(`${what}: nothing of the check for robots was asked for until then`, !b.human.asked.length, b.human.asked);
      const at = () => b.$("#e2e-body .e2e-way .primary").evaluate((n) => n.getBoundingClientRect().top - n.closest("#e2e-body").firstElementChild.getBoundingClientRect().top);
      await b.page.evaluate(() => { window.device.says = null; }); b.p.robots = true; b.human.how = "ask";
      const top = await at(); await b.go("e2e.passkey.open"); await b.$("#e2e-body .e2e-way iframe").waitFor();
      check(`${what}: a press is wanted: it says so under the button, which stays where it was`, (await b.$("#e2e-body .human-check > p").innerText()) === text["human.ask"] && await at() === top, [top, await at()]);
      await b.see("robots", "#e2e-body", ".e2e-way .primary", "form input");
      await b.page.frameLocator("#e2e-body iframe").locator("input").click(); await b.$("#e2e-sheet").waitFor({ state: "hidden" });
      check(`${what}: pressed: the passkey goes with the token`, /^sample-/.test(tokenOf(b.call("POST", "/auth/v1/passkeys/authentication/options").at(-1)) ?? "") && !await b.$("#e2e-body iframe").count());
      b.p.robots = false; b.log.splice(0, b.log.length, ...b.log.filter((x) => !/status of 400/.test(x))); // that refusal
      check(`${what}: again: open, without the code`, (await b.$("#toast").innerText()) === text["e2e.opened"] && !b.call("POST", "/auth/v1/passkeys/authentication/verify").length);
      // This device has the keys now: another passkey is let open them.
      await b.$("#me-e2e button").click(); await b.$("#e2e-body button", { hasText: text["e2e.passkey.go"] }).waitFor(); await b.see("ready", "#e2e-body", ".e2e-more button");
      await b.go("e2e.passkey.go"); await b.at("e2e.passkey.lead"); await b.see("add", "#e2e-body", ".primary");
      await b.go("e2e.passkey.pick"); await b.$("#e2e-body .error", { hasText: /./ }).waitFor();
      check(`${what}: one that opens them already: it says so`, (await b.$("#e2e-body .error").innerText()) === text["e2e.passkey.already"]);
      await b.page.evaluate(() => { window.device.id = "k2"; }); await b.go("e2e.passkey.pick"); await b.at("e2e.passkey.code"); await b.see("add-code", "#e2e-body", "form .primary", "form input");
      await typeCode(b, code); await b.$("#e2e-body .e2e-more").waitFor();
      check(`${what}: with the code, the other one is added`, (await b.$("#toast").innerText()) === text["e2e.passkey.added"] && b.p.tables.e2e_passkey_backups.length === 2, await b.$("#toast").innerText());
      check(`${what}: the code is kept nowhere`, !(await traces(b, code)).length, await traces(b, code));
    });
    // One whose keeper gives nothing for 🔒: what can be done, and another one added from there.
    await there("vault", true, async (b) => {
      b.p.passkeys = [PASSKEYS[0], { ...PASSKEYS[2], friendly_name: "Bitwarden" }]; b.p.rpc.must_confirm = false;
      const none = b.$("#e2e-body .e2e-none"), note = b.$("#passkeys-note"), says = (key) => until(async () => await note.count() && await note.innerText() === text[key]);
      await b.page.evaluate(() => { window.device.none = true; }); await b.settings(); await b.$("#me-e2e button").click(); await b.at("e2e.locked.passkey.lead"); await b.go("e2e.passkey.open");
      const named = text["e2e.passkey.none.named"].replace("{name}", PASSKEYS[0].friendly_name);
      check(`${what}: one set up in another browser gives nothing here: which one, and to use that browser or the code`, await until(async () => (await none.innerText()).includes(named)) && (await none.innerText()).includes(text["e2e.passkey.none.elsewhere"]) && !await none.locator("button").count(), await none.innerText());
      await none.scrollIntoViewIfNeeded(); await b.see("no-prf-elsewhere", "#e2e-body", ".e2e-way .primary", "form button");
      await b.page.evaluate(() => { window.device.id = "k3"; }); await b.go("e2e.passkey.open"); await until(async () => await none.locator("button").count());
      check(`${what}: one that was never set up gives nothing: what can be done, not as an error, and no name is guessed`, (await none.innerText()).includes(text["e2e.passkey.none"]) && (await none.innerText()).includes(text["e2e.passkey.none.add"]) && !(await none.innerText()).includes("Bitwarden") && !await b.$("#e2e-body .error", { hasText: /./ }).count(), await none.innerText());
      await none.scrollIntoViewIfNeeded(); await b.see("no-prf", "#e2e-body", ".e2e-way .primary", ".e2e-none button", "form button");
      // Nothing is said when it is added: no word that it can't. The next one says no, the one after that yes.
      await b.go("passkeys.add");
      check(`${what}: the button there adds one, and it says to try whether that one opens them`, await says("passkeys.added.unsure") && (await b.$("#toast").innerText()) === text["passkeys.added"] && b.p.passkeys.length === 3, await b.$("#toast").innerText());
      await b.page.evaluate(() => { window.device.adds = { prf: { enabled: false } }; }); await b.$("#passkeys-add").click();
      check(`${what}: added one that can't: said under the list, and the message says only that it was added`, await says("passkeys.added.no") && (await b.$("#toast").innerText()) === text["passkeys.added"], await b.$("#toast").innerText());
      await note.scrollIntoViewIfNeeded(); await b.see("added-no-prf", "#passkeys", "#passkeys-add", "li button");
      await b.page.evaluate(() => { window.device.adds = { prf: { enabled: true } }; }); await b.$("#passkeys-add").click();
      check(`${what}: added one that can: the step that is left`, await says("passkeys.added.yes") && (await b.$("#toast").innerText()) === text["passkeys.added"], await b.$("#toast").innerText());
      await note.scrollIntoViewIfNeeded(); await b.see("added-yes", "#passkeys", "#passkeys-add", "li button");
      check(`${what}: ... and nothing of it went to the server`, !b.p.calls.some((r) => /prf/.test(r.postData() ?? "")));
    });
    // One was picked that opens nothing, while another one does: that one is offered, also before new keys.
    await there("tablet", true, async (b) => {
      await b.page.evaluate(() => { window.device.id = "k3"; }); await b.settings(); await b.$("#me-e2e button").click(); await b.at("e2e.locked.passkey.lead"); await b.go("e2e.passkey.open"); await b.at("e2e.locked.other.new");
      await b.see("other", "#e2e-body", ".e2e-way .primary", "form button", "form input", "label.check");
      await b.$("#e2e-body > .link-btn").last().click(); await b.$("#e2e-body .warn-box").waitFor(); check(`${what}: before new keys it says to try the others`, (await b.$("#e2e-body").innerText()).includes(text["e2e.renew.try"].split("**")[1]));
      await b.see("renew-other", "#e2e-body", ".primary");
    });
    // Signed in by mail, for the first time: the passkey is asked for on the page of the code.
    for (const b of [await open({ ...how, signedIn: true })]) {
      lockable(b.p); b.p.passkeys = first.p.passkeys; await b.context.addInitScript(knowsPasskeys, [true]); await b.context.addInitScript(devicePasskeys, ["desk", "k1"]);
      await enter(b); await drawn(b); const mail = helpers(b); await mail.settings(); await b.$("#me-e2e button").click(); await b.$("#e2e-body .primary").click();
      const also = b.$("#e2e-body .e2e-also .small-btn"), code = await b.$("#e2e-body .e2e-code code").textContent(); await also.waitFor(); await also.scrollIntoViewIfNeeded();
      await mail.see("first-mail", "#e2e-body", "form > .primary", ".e2e-also .small-btn");
      await b.$("#e2e-body form input[type=text]").fill(code); await also.click(); await b.$("#e2e-body input[type=checkbox]").waitFor(); await mail.see("first-mail-picked", "#e2e-body", "form > .primary", "label.check");
      check(`${what}: signed in by mail: the passkey is picked, and the code and what was typed stay`, await b.$("#e2e-body .e2e-code code").textContent() === code && await b.$("#e2e-body form input[type=text]").inputValue() === code);
      await b.$("#e2e-body form > button").click(); await b.$("#e2e-sheet").waitFor({ state: "hidden" });
      check(`${what}: ... and both are done at once`, (await b.$("#toast").innerText()) === text["e2e.made.also"] && b.p.tables.e2e_passkey_backups.length === 1);
      gave.push([b, await b.page.evaluate(() => window.device.gave)]); await b.close(`${what}: signed in by mail`);
    }
    // New keys on the first device: the last page names the passkeys to replace, and leads to them.
    first.p.tables.e2e_passkey_backups.push({ ...first.p.tables.e2e_passkey_backups[0], id: "second", passkey_id: "k2" });
    await first.page.reload(); await $("#me-e2e").waitFor({ state: "attached" }); await one.settings(); await $("#me-e2e button").click(); await one.go("e2e.renew.go"); await $("#e2e-body .warn-box").waitFor();
    check(`${what}: before new keys: the passkeys that open them are to be deleted and added anew`, (await $("#e2e-body .learn-more").textContent()).includes(text["e2e.renew.passkeys"]) && (await $("#e2e-body").innerText()).includes(text["more.about"]));
    await one.go("e2e.renew.yes"); const newer = await $("#e2e-body .e2e-code code").textContent();
    check(`${what}: with the new code no passkey is offered`, !await $("#e2e-body .e2e-also").count());
    await typeCode(first, newer); await $("#e2e-body .e2e-old li").first().waitFor();
    // It comes only once: a second press of the button before it must not put it away.
    const last = await $("#e2e-body .wide:not(.primary)").boundingBox(); await first.page.mouse.click(last.x + last.width / 2, last.y + last.height / 2); await first.page.waitForTimeout(200);
    check(`${what}: new keys: a second press at once doesn't close the last page`, await $("#e2e-body .e2e-old").isVisible());
    await until(async () => !await $("#e2e-body .wide:disabled").count());
    check(`${what}: new keys: it names the old passkeys, and says why they have to go`, (await $("#e2e-body .e2e-old li").allInnerTexts()).join() === PASSKEYS.slice(0, 2).map((x) => x.friendly_name).join() && (await $("#e2e-sheet").innerText()).includes(text["e2e.renewed.lead"].split("**")[0]) && await $("#e2e-title").innerText() === text["e2e.renewed"], await $("#e2e-sheet").innerText());
    await one.see("renewed", "#e2e-body", ".primary", "button.wide:not(.primary)");
    await one.go("e2e.renewed.go"); await until(() => first.page.evaluate(() => document.activeElement?.id === "passkeys"));
    const box_ = await $("#passkeys").evaluate((n) => { const r = n.querySelector("li").getBoundingClientRect(), s = document.getElementById("set-body").getBoundingClientRect(); return [document.activeElement === n, r.top >= s.top && r.top < s.bottom]; });
    check(`${what}: its button leads to the list of passkeys, in sight`, box_.every(Boolean) && await $("#e2e-sheet").isHidden(), box_);
    await shot(first, `lock-passkey-renewed-list-${size}-${locale}`);
    check(`${what}: the old ones are marked there, in words`, await $("#passkeys li", { hasText: text["passkeys.old"] }).count() === 2, await $("#passkeys").innerText());
    await one.see("old-marked", "#passkeys", "li button", "#passkeys-add");
    gave.push([first, await first.page.evaluate(() => window.device.gave)]);
    const sent = gave.flatMap(([b]) => b.p.calls.map((r) => `${r.url()} ${r.postData() ?? ""} ${JSON.stringify(r.headers())}`)).join("\n"), all = gave.flatMap(([, x]) => x);
    check(`${what}: what the passkeys gave is in no request`, all.length >= 3 && !all.some((x) => sent.includes(x) || sent.includes(x.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""))), all.length);
  });
}

// The account in the settings, with more sign-ins than fit: several that say the same of themselves, some long unused.
const MANY = () => { const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", [, phone] = SIGN_INS().devices, DAY = 86400;
  return { devices: [["m1", MAC, 0, 3 * DAY], ["m2", MAC, 2 * 3600, 5 * DAY], ["m3", MAC, 2 * DAY, 9 * DAY + 5000], ["m4", phone.user_agent, 3 * DAY, 30 * DAY], ["m5", MAC, 20 * DAY, 21 * DAY], ["m6", MAC, 33 * DAY, 40 * DAY], ["m7", phone.user_agent, 60 * DAY, 90 * DAY]]
    .map(([id, user_agent, used, since], i) => ({ id, user_agent, signed_in_at: iso(since), last_used_at: iso(used), current: !i })), assistants: SIGN_INS().assistants }; };
const accountPage = async (b) => { // the settings, on the account, the way a person gets there
  const { $ } = b;
  await enter(b); if (await $("body.side-drawer:not(.menu-open)").count()) await $("#menu").click();
  await $("#set-open").click(); if (await $("#set-main").isHidden()) await $("#me-open").click(); await $("#devices-others").waitFor();
};
for (const [size, options] of [["desktop", {}], ["phone", PHONE]]) for (const locale of ["zh-TW", "en-US"]) await part(`the account page, ${size}, ${locale}`, { ...options, locale, reducedMotion: "reduce", deviceScaleFactor: 2 }, async (b) => {
  const { page, $, p, context } = b;
  const pictures = async (name) => { for (const colorScheme of ["light", "dark"]) { await page.emulateMedia({ colorScheme }); await until(async () => await mode(page) === colorScheme); await shot(b, `account-${name}-${size}-${locale}-${colorScheme}`); } };
  await context.addInitScript(knowsPasskeys, [true]); p.passkeys = PASSKEYS.slice(0, 1); p.rpc.my_sign_ins = MANY();
  p.rpc.e2e_access = { open: true, keys: true, plan: "Pro" }; p.tables.e2e_identities = [];
  await accountPage(b); await $("#passkeys li").waitFor();
  await pictures("top");
  const what = `the account page, ${size}, ${locale}`, rows = $("#devices > ul > li"), box = $("#set-body"), red = () => page.evaluate(() => { const bad = getComputedStyle(document.getElementById("signout")).color; return [...document.querySelectorAll("#devices button, #assistants button")].filter((n) => getComputedStyle(n).color === bad).map((n) => n.textContent); });
  check(`${what}: this device first and marked, then those in use, the latest first`, await rows.count() === 4 && await rows.locator(".pill").count() === 1 && await rows.first().locator(".pill").isVisible() && await rows.first().getAttribute("aria-current") === "true", await $("#devices").innerText());
  check(`${what}: those that say the same of themselves differ in what is written under them and in what their buttons say`, new Set(await rows.allInnerTexts()).size === 4 && new Set(await $("#devices li button[aria-label]").evaluateAll((all) => all.map((n) => n.ariaLabel))).size === 6);
  check(`${what}: the long unused are folded away, and it says how many`, (await $("#devices-old summary").innerText()).includes("3") && !await $("#devices-old li").first().isVisible());
  check(`${what}: signing out others is not in red`, !(await red()).length, await red());
  // Not so many windows long: that depends on the fonts of the computer. Three devices and an assistant, each a row of 44 or more.
  const high = () => box.evaluate((n) => n.scrollHeight), folded = await high();
  await box.evaluate((n) => { n.scrollTop = 1e6; }); await pictures("end");
  if (options.hasTouch) await fits(b, what, "#settings-sheet", "#devices-old summary", "#assistants-all summary", ".to-account", "#devices li button", "#devices-others", "#passkeys-add");
  await $("#devices-old summary").click(); await $("#assistants-all summary").click();
  check(`${what}: what is folded away makes it that much shorter`, await high() - folded >= 4 * 44, [folded, await high()]);
  if (options.hasTouch) await fits(b, `${what}, unfolded`, "#settings-sheet", "#devices-old li button", "#assistants li button");
  check(`${what}: nothing sticks out`, await box.evaluate((n) => n.scrollWidth <= n.clientWidth && [...n.querySelectorAll("#devices *, #assistants *")].every((x) => x.getBoundingClientRect().right <= n.getBoundingClientRect().right)));
  await $("#devices-old").evaluate((n) => n.scrollIntoView()); await pictures("unfolded");
  const second = rows.nth(1).locator("button"), at = await rows.nth(1).locator("small").textContent();
  await second.click(); await $("#ask").waitFor(); await pictures("asked");
  check(`${what}: the question says which one, by when it signed in`, await $("#ask-text p").first().textContent() === at && !b.call("POST", "/rest/v1/rpc/sign_out_device").length, await $("#ask-text").innerText());
  await $("#ask-no").click();
  const toMenu = async (from) => { // where the language and signing out are, from where people may look for them
    await from.click(); await $("#account-menu").waitFor(); await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => {})))); // the drawer has come in
    check(`${what}: its line leads to the menu that has them, all of it in sight`, await $("#settings-sheet").isHidden() && await $("#account-menu").evaluate((n) => { const r = n.getBoundingClientRect(), me = document.getElementById("me").getBoundingClientRect(); return n.contains(document.activeElement) && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= me.top && [...n.querySelectorAll("select, #signout")].every((x) => x.checkVisibility()); }));
  };
  await toMenu(rows.first().locator(".to-account")); await pictures("menu");
  await page.keyboard.press("Escape"); await $("#set-open").click(); await $("#look-open").click(); await pictures("look");
  check(`${what}: neither the language nor signing out here is in the settings as well`, !await $("#settings-sheet :is([data-lang], #signout)").count());
  if (options.hasTouch) await fits(b, `${what}: general and appearance`, "#settings-sheet", "#set-look .to-account");
  await toMenu($("#set-look .to-account"));
  await page.keyboard.press("Escape");
  await $("#menu-close").click(); // and with the side put away
  await page.evaluate(() => document.getElementById("look-open").click()); // as the search does
  await toMenu($("#set-look .to-account"));
});

// Signing out loads the page again. A read that ends before the new page is there must not draw the old one.
// How long that takes is not the test's to say, so here the test is what loads the page again.
for (const table of ["channels", "messages", "message_state_log"]) {
  site.change = (path, body) => path.endsWith("/app.js") ? String(body).replace("location.reload();\n    return true;", "window.loadAgain = () => location.reload();\n    return true;") : body;
  await part(`sign-out during a read of ${table}`, { answers: (p, req) => req.url().includes("/auth/v1/logout") ? [204, ""] : answer(p, req) }, async (b) => {
    const { page, $ } = b;
    await enter(b);
    let open;
    const shut = new Promise((ok) => (open = ok)), held = [];
    await page.route(`${SUPABASE_URL}/rest/v1/${table}?*`, async (route) => { held.push(route.request()); await shut; await route.fallback(); });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    check(`sign-out during a read of ${table}: the read is under way`, await until(() => held.length));
    for (const id of table === "messages" ? ["#me", "#signout"] : ["#set-open", "#devices .to-account", "#signout"]) await $(id).click(); // the account menu, opened by itself and from the settings
    check(`sign-out during a read of ${table}: the page is about to be loaded again`, await until(() => page.evaluate(() => !!window.loadAgain)));
    const answered = held.map((r) => r.response());
    open();
    await Promise.all(answered);
    await page.waitForTimeout(500); // what the old page does with the answer
    await page.evaluate(() => window.loadAgain());
    check(`sign-out during a read of ${table}: the sign-in page is there`, await until(() => $("#login").isVisible()));
  });
}
// Such a read can also fail, cut off or refused. The page must not draw itself to say so.
await part("sign-out during a read that fails", { fine: /Failed to load resource|Failed to fetch|Load failed|NetworkError|CORS request did not succeed/, answers: (p, req) => req.url().includes("/auth/v1/logout") ? [204, ""] : answer(p, req) }, async (b) => {
  const { page, $ } = b;
  await enter(b);
  let open, held = 0;
  const shut = new Promise((ok) => (open = ok));
  await page.route(`${SUPABASE_URL}/rest/v1/messages?*`, async (route) => { held++; await shut; await route.abort(); });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  check("sign-out during a read that fails: the read is under way", await until(() => held));
  await $("#me").click();
  await $("#signout").click();
  check("sign-out during a read that fails: the page is about to be loaded again", await until(() => page.evaluate(() => !!window.loadAgain)));
  open();
  await page.waitForTimeout(500); // what the old page does with the failure
  await page.evaluate(() => window.loadAgain());
  check("sign-out during a read that fails: the sign-in page is there", await until(() => $("#login").isVisible()));
});
// A read waits a moment before it starts. One that was wanted just before signing out must not start after it.
await part("sign-out before a read that waits", { answers: (p, req) => req.url().includes("/auth/v1/logout") ? [204, ""] : answer(p, req) }, async (b) => {
  const { page, $ } = b;
  await enter(b);
  await page.evaluate(() => {
    const real = window.setTimeout.bind(window);
    window.waiting = [];
    window.setTimeout = (f, ms, ...args) => ms === 150 ? window.waiting.push(f) : real(f, ms, ...args);
    window.dispatchEvent(new Event("focus"));
  });
  check("sign-out before a read that waits: it waits", await until(() => page.evaluate(() => window.waiting.length)));
  await $("#me").click();
  await $("#signout").click();
  check("sign-out before a read that waits: the page is about to be loaded again", await until(() => page.evaluate(() => !!window.loadAgain)));
  const before = b.call("GET", "/rest/v1/channels").length;
  await page.evaluate(() => { for (const f of window.waiting) f(); });
  await page.waitForTimeout(300);
  check("sign-out before a read that waits: nothing is read any more", b.call("GET", "/rest/v1/channels").length === before);
  await page.evaluate(() => window.loadAgain());
  check("sign-out before a read that waits: the sign-in page is there", await until(() => $("#login").isVisible()));
});
site.change = (path, body) => body;

// ---- the list of work ----
// What task_list() and waiting_on_me() give: every state, every kind of row, names as long as they get, and more than fit.
const FAR = "a-handle-that-is-as-long-as-it-can-be", LONG_CHANNEL = "a-channel-name-that-is-much-longer-than-its-place-in-the-list";
function works(p, most = 24) {
  busy(p);
  const { channels, agents, connectors, channel_members } = p.tables;
  channels.push({ ...channels[0], id: "c-wide", name: LONG_CHANNEL, paused_at: iso(500) }, { ...channels[0], id: "c-locked", name: "locked", e2e: true });
  agents.push({ ...agents[1], id: "a9", handle: FAR, display_name: FAR }); connectors.push({ ...connectors[1], id: "k9", agent_id: "a9" }); channel_members.push({ ...channel_members[1], id: "g-a9", agent_id: "a9" });
  p.tables.messages.push({ ...p.tables.messages[0], id: "trip1", channel_id: "c-trip", body: "@coder 排行程", sender_kind: "human", sender_agent_id: null, sender_user_id: U, hop: 0, created_at: iso(500) });
  const bot = (i, state, x) => ({ agent_id: `a${i}`, connector_id: `k${i}`, state, reason: null, sealed: null, reaction: null, no_reply: false, at: iso(300), ...x });
  const handles = { a1: "scout", a2: "coder", a3: "writer", a4: "ada", a5: "planner", a9: FAR };
  const task = (id, state, title, agent, goal, x = {}) => ({ task_id: id, channel_id: CH, source_message_id: "m13", message_id: null, title, goal_id: goal && `g-${goal}`, goal_name: goal, state, agent_id: agent, agent_handle: agent && handles[agent], claimed_until: state === "doing" ? iso(-7200) : null, handed_in: state === "review" ? "result" : null,
    reason: null, reason_code: null, waiting_user_id: null, waiting_agent_id: null, confirm_user_id: U, added_by_user_id: U, added_by_agent_id: null, created_at: iso(9000), state_at: iso(600), also: [], ...x });
  const row = (message_id, body, bots, x) => ({ kind: "message", message_id, channel_id: CH, created_at: iso(720), at: iso(600), body, files: [], bots, ...x });
  const TRIP = "春季出遊", SITE = "新網站上線";
  p.rpc.waiting_on_me = [
    row("m12", "要訂票", [{ agent_id: "a2" }], { kind: "approval", created_at: iso(40), at: iso(40) }),
    row("m7", "@coder @scout 比較三家旅館的價錢，列成表", [bot(2, "timeout", { reason: "processing_timeout" }), bot(1, "replied")], { created_at: iso(70) }),
    row("w-locked", null, [bot(2, "failed", { reason: "human_only" })], { channel_id: "c-locked" }),
  ];
  p.rpc.task_history = [["added", null, "open", U, null, null], ["claimed", "open", "doing", null, "a1", "a1"], ["progress", "doing", "doing", null, "a1", "a1", "找到兩家了，還差一家"], ["handed_in", "doing", "review", null, "a1", "a1"], ["returned", "review", "doing", U, null, "a1", "少了交通時間，請補上"], ["handed_in", "doing", "review", null, "a1", "a1"]]
    .map(([kind, from_state, to_state, by_user_id, by_agent_id, agent_id, note = null], i) => ({ at: iso(9000 - i * 1500), kind, from_state, to_state, by_user_id, by_agent_id, agent_id, reason_code: null, note }));
  return p.rpc.task_list = [
    task("t-review", "review", "把三天兩夜的行程排出來", "a1", TRIP, { source_message_id: "m1", also: [{ agent_id: "a2", agent_handle: "coder", state: "done", replied: true }, { agent_id: "a3", agent_handle: "writer", state: "timeout", replied: false }] }),
    task("t-reply", "review", "整理訂房網站的評價", "a2", TRIP, { handed_in: "reply", state_at: iso(900) }),
    task("t-blocked", "blocked", "訂高鐵票", "a1", TRIP, { reason: "不知道要坐哪一班，早上八點或十點都有位子", waiting_user_id: U, state_at: iso(1200) }),
    task("t-failed", "doing", "把首頁的圖換成新的", "a3", SITE, { reason_code: "processing_timeout", also: [{ agent_id: "a2", agent_handle: "coder", state: "open", replied: false }] }),
    task("t-long", "blocked", `${"這個標題寫得很長，放不下的地方要截掉，".repeat(8)}`, "a9", `${"一個名稱很長的目標".repeat(7)}`, { channel_id: "c-wide", reason: "缺資料".repeat(30), waiting_agent_id: "a9", state_at: iso(7300) }),
    task("t-doing", "doing", "寫關於我們的頁面", "a2", SITE, { state_at: iso(200) }), task("t-away", "doing", "校對全部的文字", "a3", SITE),
    task("t-open", "open", "檢查手機上的樣子", null, SITE, { state_at: iso(4000) }), task("t-late", "open", "整理照片", null, TRIP, { reason_code: "task_overdue", confirm_user_id: "u2" }),
    task("t-theirs", "review", "估交通費", "a4", TRIP, { confirm_user_id: "u2" }), task("trip1", "done", "找科博館的開放時間", "a2", TRIP, { source_message_id: "trip1", channel_id: "c-trip" }),
    ...Array.from({ length: most }, (_, i) => task(`t-${i}`, i % 5 ? "open" : "done", `第 ${i + 1} 件還沒分到目標的事`, i % 5 ? null : "a1", null, { state_at: iso(20000 + i * 3600) })),
  ];
}
// A task changed, as the live connection tells it.
function taskTold(p) { for (const s of p.sockets) for (const { topic, ids } of s.joined) if (ids.tasks) s.send({ topic, ref: null, event: "postgres_changes", payload: { ids: [ids.tasks], data: { type: "UPDATE", schema: "public", table: "tasks", commit_timestamp: iso(), columns: [], record: {}, old_record: {}, errors: null } } }); }
async function workList(b, size) {
  const { page, $, p, call } = b, phone = size === "phone", say = (what, ok, detail) => check(`work, ${size}: ${what}`, ok, detail);
  const rows = works(p), drawer = async () => { if (phone) { await $("#menu").click(); await until(() => $("#sidebar").evaluate((n) => n.getBoundingClientRect().x === 0)); } };
  const open = async () => { await drawer(); await $("#work-open").click(); await $("#work").waitFor(); };
  const held = () => $("#messages").evaluate((n) => [n.scrollTop, n.clientHeight, n.scrollHeight]);
  // Another language can move the conversation by a pixel: a line of the message at its top edge gets another height. That
  // is for the pictures only, and so not counted: the place is compared before them, and taken anew after them.
  let place = null; const places = [], samePlace = async () => { if (place) places.push([place, await held()].map((x) => x.join())); };
  const both = async (name, again = () => {}) => { await samePlace(); for (const mode of ["light", "dark"]) { await page.emulateMedia({ colorScheme: mode }); for (const code of ["zh-Hant", "en"]) { await speak(page, code); await again(); await page.evaluate(() => { for (const id of ["work", "task-body"]) document.getElementById(id).scrollTop = 0; }); await shot(b, `${name}-${size}-${mode}-${code}`); } await speak(page, "zh-Hant"); } await page.emulateMedia({ colorScheme: "light" }); if (place) place = await held(); };
  const answers = (path, f) => { p.hub = { ...p.hub, [path]: f }; };
  await enter(b); await $("#work-count").waitFor({ state: "attached" });
  // Somewhere in the middle, with a word begun and a file.
  await $("#body").fill("打到一半"); await $("#attach-input").setInputFiles(pick("photo.png")); await $("#attach-list > *").first().waitFor();
  // Once the pictures are in and the list has fitted its end to them, or it would still change under the place taken here.
  await settled($);
  await $("#messages").evaluate((n) => { n.scrollTop = n.scrollHeight / 2; }); await page.waitForTimeout(150);
  place = await held();
  if (phone) {
    // Above the icon's lines (they begin at 6/24 of it), inside the button, so it covers neither them nor the title.
    const at = await $("#menu").evaluate((n) => { const box = (x) => x.getBoundingClientRect(), badge = n.querySelector("#menu-count"), r = box(n), c = box(badge), i = box(n.querySelector(".i")); return { says: badge.textContent, button: [r.width, r.height], clear: c.bottom <= i.top + i.height * 6 / 24, inside: c.left >= r.left && c.right <= r.right && c.top >= r.top }; });
    say("the menu's button shows how many wait, and says it", /^5 件等你處理$/.test(await $("#menu").evaluate((n) => document.getElementById(n.getAttribute("aria-describedby")).textContent)) && at.says === "5" && at.clear && at.inside && Math.min(...at.button) >= 44, JSON.stringify(at));
    await shot(b, "work-phone-badge");
  }
  await drawer();
  const entry = await $("#work-open").evaluate((n) => { const r = n.getBoundingClientRect(), c = document.getElementById("work-count").getBoundingClientRect(); return { high: r.height, over: r.bottom <= document.getElementById("side-scroll").getBoundingClientRect().top + .5, inside: c.right <= r.right && c.left > r.left + r.width / 2 }; });
  say("the way to it is above both lists, 44 high, with the number at its end", entry.high >= 43.5 && entry.over && entry.inside, entry);
  const spoken = await $("#work-open").ariaSnapshot();
  say("what is heard there: its name and how many wait", /button "任務 5 件等你處理"/.test(spoken), spoken);
  if (phone) { await shot(b, "work-phone-side"); await page.keyboard.press("Escape"); await until(() => $("body.menu-open").count().then((n) => !n)); }
  await open();
  if (phone) say("the side closes", await until(async () => !await $("body.menu-open").count()));
  const look = () => page.evaluate(() => {
    const box = document.getElementById("work"), r = box.getBoundingClientRect(), all = [...box.querySelectorAll("li")].filter((n) => n.checkVisibility());
    const cut = all.flatMap((n) => [...n.querySelectorAll(".pill, time, .work-how, .work-acts button, .work-more, .work-how b")].filter((x) => { const a = x.getBoundingClientRect(), o = n.getBoundingClientRect(); return a.width && (a.right > o.right + .5 || a.bottom > o.bottom + .5 || x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).display !== "inline"); }).map((x) => x.textContent.slice(0, 40)));
    return { wide: box.scrollWidth > box.clientWidth || document.documentElement.scrollWidth > innerWidth, cut, low: all.filter((n) => n.querySelector(".work-row").offsetHeight < 44).length, count: all.length,
      tall: all.filter((n) => n.querySelector(".work-what").offsetHeight > 52).length, columns: new Set(all.map((n) => Math.round(n.getBoundingClientRect().left))).size,
      head: r.top >= document.getElementById("channel-head").getBoundingClientRect().bottom - .5, end: r.bottom <= innerHeight + .5, under: document.elementFromPoint(r.left + r.width / 2, r.bottom - 5)?.closest("#work") === box };
  });
  const most = rows.filter((x) => x.state !== "done").length + 1, fine = (l) => l.count === most && !l.wide && !l.cut.length && !l.low && !l.tall && l.columns === 1 && l.head && l.end && l.under;
  let l = await look();
  say("one column, rows at least 44 high, titles on two lines at most, nothing cut off, no scrolling sideways, all of it over the conversation", fine(l), l);
  const over = await overlaps(page, "#work", ".work-row, .work-more, .work-acts button"); say("no two buttons lie over each other", !over.length, over);
  if (phone) await fits(b, "the list of work", "#channel", ".work-row", ".work-more", ".work-acts button", "summary", "#menu", "#search-open");
  await both("work");
  await speak(page, "en"); l = await look(); say("the same in English", fine(l), l); await speak(page, "zh-Hant");
  await $("#work .work-group").nth(1).evaluate((n) => n.scrollIntoView()); await shot(b, `work-${size}-goals`);
  await $("#work").evaluate((n) => { n.scrollTop = n.scrollHeight / 2; }); await shot(b, `work-${size}-further`); await $("#work").evaluate((n) => { n.scrollTop = 0; });
  await $("#work summary:visible").first().click(); await $("#work summary:visible").last().click();
  await sweeper(b, size, ["light", "dark"])("the list of work", "#channel", [".work-what", ".work-why.fail", ".work-why:not(.fail)", ".stuck", ".work-group h2", ".pill.you", ".pill.bad", ".pill.warn", ".pill.ok", ".pill.paused", ".work-acts .primary", "summary", "time"], null, ".work-row");
  await $("#work summary:visible").last().scrollIntoViewIfNeeded(); await shot(b, `work-${size}-done`);
  await $("#work summary:visible").first().click(); await $("#work summary:visible").last().click(); await $("#work").evaluate((n) => { n.scrollTop = 0; });
  await drawer(); await page.evaluate(() => document.activeElement.blur()); // pressed with the mouse it shows no ring
  await sweeper(b, size, ["light", "dark"])("the way to it, open", "#sidebar", ["#work-open[aria-current]"], null, "#work-open");
  if (phone) await page.keyboard.press("Escape");
  await page.emulateMedia({ colorScheme: "light" });
  // ---- what is heard, and the keyboard ----
  const tree = await $("#channel").ariaSnapshot();
  say("what is heard: the name, the groups as headings, each row as one button with its state", /heading "任務" \[level=\d\]/.test(tree) && ["等你處理", "新網站上線", "春季出遊", "沒有目標"].every((x) => tree.includes(`heading "${x}" [level=2]`) && tree.includes(`region "${x}"`)) && /button "把三天兩夜的行程排出來 待你確認 @scout .*general .*"/.test(tree) && tree.includes('button "「把三天兩夜的行程排出來」的任務細節"'), tree.slice(0, 3000));
  say("nothing of the conversation under it is", !tree.includes("textbox") && !tree.includes("我看可以"));
  await $("#work").focus();
  const walk = []; for (let i = 0; i < 9; i++) { await page.keyboard.press("Tab"); walk.push(await page.evaluate(() => { const n = document.activeElement, r = n.getBoundingClientRect(), s = getComputedStyle(n); return [`${n.closest("li")?.dataset.id}:${n.dataset.do}`, r.top >= document.getElementById("work").getBoundingClientRect().top - 1 && r.bottom <= innerHeight + 1, s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2]; })); }
  say("Tab goes through a row and its buttons, then to the next, each in sight and with a ring", walk.map(([id]) => id).join() === "t-review:go,t-review:more,t-review:done,t-review:return,t-reply:go,t-reply:more,t-reply:done,t-reply:return,t-blocked:go" && walk.every(([, seen, ring]) => seen && ring), walk);
  // ---- one task ----
  await $('#work [data-id="t-review"] .work-more').focus(); await page.keyboard.press("Enter"); await $("#task-log li + li").first().waitFor(); await until(() => $("#task-bot option").count().then((n) => n > 2));
  const inside = () => page.evaluate(() => { const box = document.querySelector("dialog[open] .sheet-body"), r = box.getBoundingClientRect(); return { wide: box.scrollWidth > box.clientWidth, on: r.left >= 0 && r.right <= innerWidth + .5 && r.bottom <= innerHeight + .5, out: [...box.querySelectorAll("*")].filter((n) => n.checkVisibility() && n.getBoundingClientRect().right > r.right + .5).map((n) => n.id || n.className) }; });
  let i = await inside(); say("its window fits", !i.wide && i.on && !i.out.length, i);
  const laid = await overlaps(page, "#task-sheet", "button"); say("no two buttons in it lie over each other", !laid.length, laid);
  await both("task");
  if (phone) { await fits(b, "a task", "#task-sheet", "[data-do=go]", "[data-do=done]", "[data-do=return]", "#task-bot"); }
  await sweeper(b, size, ["light", "dark"])("a task", "#task-sheet", [".pill.you", "#task-title", "#task-log p", "#task-also li", "dt"]); await page.emulateMedia({ colorScheme: "light" });
  await $("#task-body").evaluate((n) => { n.scrollTop = n.scrollHeight; }); await shot(b, `task-${size}-log`);
  if (phone) await fits(b, "a task, further down", "#task-sheet", "#task-name", "#task-goal");
  const heard = await $("#task-sheet").ariaSnapshot();
  say("what is heard in it: a window named after the task, fields with names, the record as a list", /dialog "把三天兩夜的行程排出來"/.test(heard) && ["附一句話給 bot", "標題", "目標"].every((x) => heard.includes(x)) && /list/.test(heard), heard);
  await page.keyboard.press("Escape");
  say("Escape closes it, and the keyboard is back on its button", await until(() => page.evaluate(() => !document.getElementById("task-sheet").open && document.activeElement.closest("li")?.dataset.id === "t-review" && document.activeElement.dataset.do === "more")), await page.evaluate(() => document.activeElement.outerHTML.slice(0, 200)));
  await $('#work [data-id="t-long"] .work-more').click(); await $("#task-log li + li").first().waitFor(); i = await inside(); say("with names as long as they get it fits too", !i.wide && i.on && !i.out.length, i); await shot(b, `task-${size}-long`); await page.keyboard.press("Escape");
  // ---- a change ----
  answers("/owner/tasks/t-review/decide", () => { const x = rows.find((r) => r.task_id === "t-review"); Object.assign(x, { state: "done", state_at: iso(0) }); taskTold(p); return x; });
  await $('#work [data-id="t-review"] [data-do=done]').press("Enter");
  say("done with the keyboard: it is gone from what waits, the number is one less, and the keyboard is on the next", await until(() => $("#work-count .sr").textContent().then((x) => x === "4 件等你處理")) && await page.evaluate(() => document.activeElement.closest("li")?.dataset.id) === "t-reply", await page.evaluate(() => document.activeElement.outerHTML.slice(0, 200)));
  Object.assign(rows.find((r) => r.task_id === "t-doing"), { state: "review" }); await $('#work [data-id="t-doing"] .work-row').focus(); taskTold(p);
  say("a bot hands in: the row comes to what waits by itself, and the keyboard with it", await until(() => $('#work [data-group=you] [data-id="t-doing"]').count()) && await page.evaluate(() => document.activeElement.closest("li")?.dataset.id) === "t-doing");
  // ---- deleting one ----
  answers("/owner/tasks/t-away/delete", () => { rows.splice(rows.findIndex((r) => r.task_id === "t-away"), 1); taskTold(p); return { task_id: "t-away", deleted: true }; });
  await $('#work [data-id="t-away"] .work-more').click(); await $("#task-acts [data-do=delete]").waitFor(); i = await inside();
  const last = await $("#task-acts").evaluate((n) => [n.lastElementChild.dataset.do, getComputedStyle(n.lastElementChild).color !== getComputedStyle(n.firstElementChild).color]);
  say("delete comes last in the window of a task, in the colour of danger, and it all fits", last[0] === "delete" && last[1] && !i.wide && i.on && !i.out.length, [last, i]);
  if (phone) await fits(b, "a task that can be deleted", "#task-sheet", "[data-do=delete]");
  await shot(b, `task-delete-${size}`); await $("#task-acts [data-do=delete]").click(); await $("#ask-yes").waitFor();
  say("it asks before", await $("#ask-title").textContent() === "刪除這個任務？" && await $("#ask-text").textContent() === "原訊息會留著。" && !call("POST", "/functions/v1/api/owner/tasks/t-away/delete").length);
  await shot(b, `task-delete-ask-${size}`); await $("#ask-yes").click();
  say("deleted: the window closes, the row is gone, a word says so and the keyboard is in the list", await until(() => page.evaluate(() => !document.getElementById("task-sheet").open && !document.querySelector('#work [data-id="t-away"]') && document.getElementById("toast").textContent === "已刪除" && document.activeElement.id === "work")) && call("POST", "/functions/v1/api/owner/tasks/t-away/delete").length === 1, await page.evaluate(() => document.activeElement.outerHTML.slice(0, 200)));
  // ---- back ----
  const back = async () => { await drawer(); await $("#channels .c-row, #channels li > :first-child").filter({ hasText: "general" }).first().click(); await until(() => $("#work").isHidden()); };
  await samePlace(); place = null;
  say("the conversation under it stays where it is meanwhile", places.length === 3 && places.every(([was, now]) => was === now), places);
  await back(); await page.waitForLoadState("networkidle"); await atRest(page); const [top, high, all] = await held();
  say("back in the channel: at its newest message, the word and the file are as they were", all - high - top <= 1 && await $("#body").inputValue() === "打到一半" && await $("#attach-list > *").count() > 0, [top, high, all]);
  // ---- to a message ----
  const at = (id) => page.evaluate((id) => { const n = document.querySelector(`#messages [data-id="${id}"]`), r = n?.getBoundingClientRect(), v = document.getElementById("messages").getBoundingClientRect(); return { found: !!n?.classList.contains("found"), seen: !!r && r.top < v.bottom - 20 && r.bottom > v.top + 20 && (r.height > v.height || (r.top >= v.top - 1 && r.bottom <= v.bottom + 1)), on: document.activeElement === n }; }, id);
  for (const [id, to, where] of [["t-blocked", "m13", "general"], ["trip1", "trip1", "trip"], ["m12", "m12", "general"]]) {
    await open(); if (id === "trip1") await $("[data-group=g-春季出遊] summary").click();
    const target = $(`#work [data-id="${id}"] .work-row`); if (phone) await target.tap(); else await target.click();
    await until(async () => (await at(to)).found); await page.waitForTimeout(100);
    const got = await at(to);
    say(`a row of #${where} leads to its message: in sight, marked, and the keyboard there`, got.found && got.seen && got.on && (await $("#channel-title").textContent()).includes(where), got);
    if (id === "t-blocked") await shot(b, `work-${size}-found`);
    if (id === "m12") say("an approval that is no task is decided at its message", await $('#messages [data-id="m12"] .card-decide button').count() === 2);
  }
  // ---- a message becomes a task ----
  const more = (id) => $(`#messages [data-id="${id}"] .more-btn`);
  await $('[data-id="m5"]').scrollIntoViewIfNeeded(); if (!phone) await $('[data-id="m5"]').hover();
  await more("m5").click(); await $("#msg-menu button:last-child").waitFor();
  const box = await $("#msg-menu").boundingBox(), page_ = page.viewportSize();
  say("the menu of a message: on the page, with the keyboard in it", box.x >= 0 && box.y >= 0 && box.x + box.width <= page_.width && box.y + box.height <= page_.height && await page.evaluate(() => document.activeElement.role === "menuitem" || document.activeElement.getAttribute("role") === "menuitem"), box);
  await shot(b, `task-menu-${size}`);
  if (phone) await fits(b, "the menu of a message", "#msg-menu", "button");
  await sweeper(b, size, ["light", "dark"])("the menu of a message", "#msg-menu", ["b"]); await page.emulateMedia({ colorScheme: "light" });
  await page.keyboard.press("ArrowDown"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter"); await $("#task-add-sheet").waitFor(); await until(() => $("#task-add-bot option").count().then((n) => n > 2));
  say("the title is there to be changed, without the name", await $("#task-add-title").inputValue() === "我看可以，@scout 你覺得呢？", await $("#task-add-title").inputValue());
  i = await inside(); say("the small window fits", !i.wide && i.on && !i.out.length, i);
  const reopen = async () => { await page.keyboard.press("Escape"); await $("#task-add-sheet").waitFor({ state: "hidden" }); await more("m5").click(); await $("#msg-menu button:last-child").click(); await until(() => $("#task-add-bot option").count().then((n) => n > 2)); };
  await both("task-add", reopen); await reopen();
  await $("#task-add-goal").selectOption("new"); await $("#task-add-goal-name").fill("春季出遊"); await shot(b, `task-add-${size}-goal`);
  if (phone) { await fits(b, "making a task", "#task-add-sheet", "#task-add-title", "#task-add-goal", "#task-add-goal-name", "#task-add-bot", "#task-add-go"); say("nothing zooms in when it is typed in", await page.evaluate(() => [...document.querySelectorAll("#task-add-sheet :is(input, select), #task-sheet :is(input, select, textarea)")].every((n) => parseFloat(getComputedStyle(n).fontSize) >= 16))); }
  await sweeper(b, size, ["light", "dark"])("making a task", "#task-add-sheet", ["#task-add-heading", "#task-add-help", "#task-add-go"]); await page.emulateMedia({ colorScheme: "light" });
  answers("/owner/tasks", (x) => { const made = { ...rows[0], task_id: "t-new", state: "open", agent_id: null, agent_handle: null, title: x.title, source_message_id: x.message_id, goal_id: x.goal_id, goal_name: "春季出遊", state_at: iso(0), also: [] }; if (!rows.some((r) => r.task_id === "t-new")) rows.push(made); return { ...made, duplicate: false }; });
  await $("#task-add-title").press("Enter"); await $("#task-add-sheet").waitFor({ state: "hidden" });
  say("added with Enter, to the goal of that name that is there", call("POST", "/functions/v1/api/owner/tasks").at(-1).postDataJSON().goal_id === "g-春季出遊" && !call("POST", "/functions/v1/api/owner/goals").length);
  await more("m5").click(); say("now the menu opens it", await $("#msg-menu button:last-child").textContent() === "打開任務"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter"); await $("#task-sheet").waitFor(); await page.keyboard.press("Escape");
  // ---- nothing ----
  p.rpc.task_list = []; p.rpc.waiting_on_me = []; taskTold(p);
  await open(); await $("#work-none button").waitFor();
  const none = await page.evaluate(() => { const n = document.getElementById("work-none"), r = n.getBoundingClientRect(), w = document.getElementById("work"); return { inside: r.left >= 0 && r.right <= innerWidth, wide: w.scrollWidth > w.clientWidth, down: w.scrollHeight > w.clientHeight, high: n.querySelector("button").offsetHeight, count: document.getElementById("work-count").hidden }; });
  say("nothing at all: a sentence and a button, no number, nothing to scroll", none.inside && !none.wide && !none.down && none.high >= (phone ? 43.5 : 24) && none.count, none);
  await $("#toast").waitFor({ state: "hidden" }); await both("work-none");
  await sweeper(b, size, ["light", "dark"])("the list of work, empty", "#work", ["#work-none p", "#work-none button"], null, "#work-none button");
}
// "加入任務" of a message of #general, from wherever the page is.
async function fromMessage({ page, $ }, size, id) {
  if (await $("#work").isVisible()) { if (size === "phone") await $("#menu").click(); await $("#channels li > :first-child").filter({ hasText: "general" }).first().click(); await until(() => $("#work").isHidden()); }
  const button = $(`#messages [data-id="${id}"] .more-btn`); await button.scrollIntoViewIfNeeded(); if (size === "desktop") await $(`#messages [data-id="${id}"]`).hover();
  await settled($); // a list that still moves closes the menu again
  await button.click(); await $("#msg-menu button:last-child").click();
}
const SHARP = process.env.SHOTS ? { deviceScaleFactor: 2 } : {};
await Promise.all([part("work, desktop", { ...LOOK, ...SHARP }, (b) => workList(b, "desktop")), part("work, phone", { ...PHONE, ...LOOK, ...SHARP }, (b) => workList(b, "phone")),
  // In a 🔒 channel the way to it is there and says why it does nothing.
  ...[["desktop", {}], ["phone", PHONE]].map(([size, options]) => part(`work in a 🔒 channel, ${size}`, { ...options, ...LOOK, ...SHARP }, async (b) => {
    const { page, $, p, call } = b; busy(p);
    p.tables.channels[0].e2e = true;
    await enter(b); const button = $('#messages [data-id="m5"] .more-btn');
    await $('[data-id="m5"]').scrollIntoViewIfNeeded(); if (size === "desktop") await $('[data-id="m5"]').hover();
    await button.click(); const said = await $("#msg-menu").ariaSnapshot();
    check(`work, 🔒, ${size}: the menu says that it can't and why`, /menuitem "加入任務" \[disabled\]/.test(said) && await $("#msg-menu small").textContent() === "🔒 頻道還不能加任務，因為標題會存成沒有加密的文字", said);
    for (const mode of ["light", "dark"]) { await page.emulateMedia({ colorScheme: mode }); await shot(b, `task-locked-${size}-${mode}`); }
    // What can't be pressed is passed over there, and this has to be read.
    await $("#msg-menu button:last-child").evaluate((n) => n.removeAttribute("aria-disabled"));
    await sweeper(b, size, ["light", "dark"])("why not in a 🔒 channel", "#msg-menu", ["b", "small"]);
    await $("#msg-menu button:last-child").evaluate((n) => n.setAttribute("aria-disabled", "true"));
    await page.keyboard.press("Enter"); await page.waitForTimeout(100);
    check(`work, 🔒, ${size}: and nothing happens`, await $("#task-add-sheet").isHidden() && !call("POST", "/functions/v1/api/owner/tasks").length);
    await page.keyboard.press("Escape");
  }))]);
// A plan that has room for two tasks, and both places are taken.
await Promise.all([["desktop", {}], ["phone", PHONE]].map(([size, options]) => part(`work, full, ${size}`, { ...options, ...LOOK, ...SHARP, fine: /409/ }, async (b) => {
  const { page, $, p, call } = b, phone = size === "phone", say = (what, ok, detail) => check(`work, full, ${size}: ${what}`, ok, detail);
  const FULL = "Free 方案同時最多 2 個任務，完成一個就能再加", rows = works(p, 0), pick = (id, x = {}) => Object.assign(rows.find((r) => r.task_id === id), x);
  p.rpc.task_list = [pick("t-review"), pick("t-blocked", { waiting_user_id: U, confirm_user_id: "u2", added_by_user_id: "u2" }), pick("trip1")];
  p.rpc.waiting_on_me = p.rpc.waiting_on_me.filter((x) => x.message_id === "m7"); p.rpc.task_quota = { used: 2, limit: 2, plan: "Free" };
  p.tables.messages.push({ ...p.tables.messages.find((m) => m.id === "m13"), id: "off1", body: "@coder 訂民宿，訂好跟 @阿明 說", mentioned_people: [{ id: "u2", at: 15, len: 3 }], mentioned_agent_ids: ["a2"], created_at: iso(20), type: "task_request", task_listed: false });
  p.hub = { ...p.hub, "/owner/plan": () => ({ ...PLAN, tasks: { used: 0, limit: null } }), "/owner/tasks": () => [409, { error: "conflict", message: "task_limit: at most 2 unfinished tasks at a time, on the plan Free", limit: 2, plan: "Free" }] };
  await enter(b); const add = () => fromMessage(b, size, "m7");
  const open = async () => { if (phone) await $("#menu").click(); await $("#work-open").click(); await $("#work-full").waitFor(); };
  await open();
  const top = () => page.evaluate(() => { const at = (id) => document.getElementById(id).getBoundingClientRect(), q = at("work-quota"), f = at("work-full"), g = at("work-groups"), w = document.getElementById("work"); return { order: q.top < f.top && q.bottom <= f.top + .5 && f.bottom <= g.top + .5, in: q.top >= at("channel-head").bottom && f.right <= innerWidth, wide: w.scrollWidth > w.clientWidth }; });
  let at = await top(), heard = await $("#work").ariaSnapshot();
  say("on top how many of how many, then why no more fit; all of it in sight", at.order && at.in && !at.wide && /2 \/ 2/.test(await $("#work-quota").innerText()) && await $("#work-full").textContent() === FULL, at);
  say("heard: what is counted, not two bare numbers", heard.includes("未完成的任務 2 個，最多 2 個") && !heard.includes("2 / 2") && heard.includes(FULL), heard);
  await shot(b, `work-full-${size}`);
  await sweeper(b, size, ["light", "dark"])("how much of the plan is taken", "#work", ["#work-quota span", "#work-quota b", "#work-full"]); await page.emulateMedia({ colorScheme: "light" });
  await add(); await $("#task-add-full").waitFor();
  await $("#task-add-title").fill("我打的標題"); await $("#task-add-title").press("Enter"); await until(() => $("#task-add-msg").textContent());
  say("added all the same: refused in the same words, and what was typed is still there", await $("#task-add-msg").textContent() === FULL && await $("#task-add-full").isHidden() && await $("#task-add-title").inputValue() === "我打的標題" && call("POST", "/functions/v1/api/owner/tasks").length === 1, await $("#task-add-msg").textContent());
  const box = await $("#task-add-msg").boundingBox(), go = await $("#task-add-go").boundingBox(), wide = page.viewportSize();
  say("that is in sight", box.x >= 0 && box.x + box.width <= wide.width && box.y + box.height <= go.y + .5 && go.y + go.height <= wide.height, [box, go]);
  await shot(b, `task-add-full-${size}`);
  await page.keyboard.press("Escape"); await open(); await speak(page, "en"); at = await top();
  const kept = p.rpc.task_list, waits = p.rpc.waiting_on_me; p.rpc.task_list = []; p.rpc.waiting_on_me = []; taskTold(p); await $("#work-none button").waitFor();
  const none = await page.evaluate(() => { const box = (id) => document.getElementById(id).getBoundingClientRect(), w = document.getElementById("work"); return { over: box("work-unlisted").bottom <= box("work-none").top + .5 && box("work-full").bottom <= box("work-unlisted").top + .5, scrolls: w.scrollHeight > w.clientHeight || w.scrollWidth > w.clientWidth }; });
  say("nothing listed, and full: how much, why, that others count, and the way back, with nothing to scroll; no word of adding one", await $("#work-none p").innerText() === "No tasks here" && none.over && !none.scrolls && /archived channels/.test(await $("#work-unlisted").innerText()), none);
  await sweeper(b, size, ["light", "dark"])("that others count", "#work", ["#work-unlisted"]); await page.emulateMedia({ colorScheme: "light" });
  await speak(page, "zh-Hant"); await shot(b, `work-full-none-${size}`); await speak(page, "en");
  p.rpc.task_list = kept; p.rpc.waiting_on_me = waits; taskTold(p); await $('#work [data-id="t-review"]').waitFor();
  say("the same in English", at.order && at.in && !at.wide && await $("#work-full").textContent() === "The Free plan has room for 2 tasks at a time. Finish one to add another", at); await speak(page, "zh-Hant");
  if (phone) await $("#menu").click(); await $("#channels li > :first-child").filter({ hasText: "general" }).first().click(); await until(() => $("#work").isHidden());
  const card = $('#messages [data-id="off1"] .card'); await card.scrollIntoViewIfNeeded();
  const shown = await card.innerText();
  say("a hand-off that found no room says so on its card, not as a failure, beside whom it calls", ["送出時任務已滿，沒有進任務清單。派工照常。", "訂好跟 @阿明 說"].every((x) => shown.includes(x)) && await card.locator(".at-person").innerText() === "@阿明", shown);
  await shot(b, `task-notlisted-${size}`);
})));
// The same for someone who is not the owner: only that it is full.
await Promise.all([["desktop", {}], ["phone", PHONE]].map(([size, options]) => part(`work, full for a member, ${size}`, { ...options, ...LOOK, ...SHARP, fine: /409/ }, async (b) => {
  const { page, $, p } = b, phone = size === "phone", say = (what, ok, detail) => check(`work, full for a member, ${size}: ${what}`, ok, detail);
  const FULL = "任務已滿，有任務完成後才能再加", rows = works(p, 0), pick = (id, x = {}) => Object.assign(rows.find((r) => r.task_id === id), x);
  p.rpc.task_list = [pick("t-review"), pick("t-blocked", { waiting_user_id: U, confirm_user_id: "u2", added_by_user_id: "u2" })];
  for (const m of p.tables.workspace_members) if (m.user_id === U) m.role = "member"; p.rpc.waiting_on_me = p.rpc.waiting_on_me.filter((x) => x.message_id === "m7"); p.rpc.task_quota = { full: true };
  p.hub = { ...p.hub, "/owner/plan": () => ({ ...PLAN, tasks: { used: 0, limit: null } }), "/owner/bootstrap": () => ({ workspace: { id: WS, name: "我的工作區", owner_id: "u2" } }), "/owner/tasks": () => [409, { error: "conflict", message: "task_limit: at most 2 unfinished tasks at a time, on the plan Free", limit: 2, plan: "Free" }] };
  await enter(b); const add = () => fromMessage(b, size, "m7");
  if (phone) await $("#menu").click(); await $("#work-open").click(); await $("#work-full").waitFor();
  const box = () => page.evaluate(() => { const at = (id) => document.getElementById(id).getBoundingClientRect(), f = at("work-full"), g = at("work-groups"), w = document.getElementById("work"); return { over: f.top >= at("channel-head").bottom && f.bottom <= g.top + .5, in: f.right <= innerWidth && w.scrollWidth <= w.clientWidth }; });
  let at = await box(); const heard = await $("#work").ariaSnapshot();
  say("one sentence on top, seen and heard, and no number", at.over && at.in && await $("#work-full").innerText() === FULL && heard.includes(FULL) && await $("#work-quota").isHidden() && await $("#work-unlisted").isHidden(), [at, heard]);
  await shot(b, `work-full-member-${size}`);
  const there = $('#work [data-id="t-blocked"]');
  say("one that waits for them, though they can't send it back: where to answer, and no button for it", (await there.innerText()).includes("請到原訊息回覆") && !await there.locator(".work-acts").count(), await there.innerText());
  await sweeper(b, size, ["light", "dark"])("that it is full", "#work", ["#work-full", ".work-why:not(.fail)"]); await page.emulateMedia({ colorScheme: "light" });
  await add(); await $("#task-add-full").waitFor(); const before = await $("#task-add-full").innerText();
  await $("#task-add-title").press("Enter"); await until(() => $("#task-add-msg").textContent());
  say("the window says the same, before and after it is refused", before === FULL && await $("#task-add-msg").textContent() === FULL, [before, await $("#task-add-msg").textContent()]);
  await shot(b, `task-add-full-member-${size}`);
  await page.keyboard.press("Escape"); if (phone) await $("#menu").click(); await $("#work-open").click(); await $("#work-full").waitFor(); await speak(page, "en"); at = await box();
  say("the same in English", at.over && at.in && await $("#work-full").innerText() === "The task list is full. You can add another once tasks are finished", at);
})));
// A database from before it: nothing of it shows, and the rest is there.
await part("work, not there yet", { fine: /404/ }, async (b) => {
  const { $, p, call } = b, not = () => [404, { code: "PGRST202", message: "Could not find the function", details: null, hint: null }];
  Object.assign(p.rpc, { task_list: not, waiting_on_me: not, channel_threads: not });
  await enter(b); const hidden = await until(() => $("#work-open").isHidden());
  check("work, not there yet: no way to it and no menu at the messages, which are there", hidden && !await $(".more-btn").count() && await $(".reply-btn").count() > 0 && call("POST", "/rest/v1/rpc/task_list").length === 1);
  check("work, not there yet: what else such a database refuses is not asked for", !call("POST", "/rest/v1/rpc/task_quota").length && !p.calls.some((x) => x.url().includes("task_listed")));
});

// ---- swipe to reply: a finger moves a message to the left to answer it, to the right to make it a task ----
// In Chromium the fingers come in over the debugging protocol, so what the browser does with them itself is real too:
// scrolling, and the click after a tap. The others have no such way: there the page is told of touches, and nothing scrolls.
const ASIDE = { ...PHONE, viewport: { width: 390, height: 844 }, reducedMotion: "no-preference" };
function chatting(p) {
  const { messages, workspace_members } = p.tables, [first] = messages, person = (sender_user_id) => ({ sender_kind: "human", sender_agent_id: null, sender_user_id, hop: 0 }), mine = person(U), other = person("u2"), coder = { sender_agent_id: "a2" };
  workspace_members.push({ user_id: "u2", workspace_id: WS, role: "member", display_name: "阿明" });
  const files = (...names) => ({ attachments: names.map((name) => ({ path: `ws1/c/${name}`, name, mime: FILES[name].mime, size: FILES[name].body.length })) });
  const all = [
    ...Array.from({ length: 12 }, (_, i) => [`f${i}`, ["週末想去台中走走。", "可以，我先查車票。", "上午的車比較空。", "那就早一點出門。"][i % 4], [other, {}, coder, mine][i % 4]]),
    ["table", "| 方案 | 房型 | 早餐 | 停車場 | 取消期限 | 評分 | 離車站多遠 | 每晚價格 | 備註 |\n|---|---|---|---|---|---|---|---|---|\n| 河邊旅店 | 雙人房 | 有供應 | 免費停車 | 三天以前 | 很不錯 | 走路十分鐘 | 兩千四百元 | 靠近公園 |"],
    ["code", `用這一行重排：\n\`\`\`\nmake plan ${"--stop museum ".repeat(9)}\n\`\`\``, coder],
    ["small", "| 地點 | 門票 |\n|---|---|\n| 植物園 | 免費 |"],
    ["link", `行程放在這裡：\n\n${home}about/`, other],
    ["photo", "這是上次拍的", { ...coder, ...files("photo.png") }],
    ["tone", "錄了一段", { ...other, ...files("tone.wav") }],
    ["system", "Coder 加入了", { sender_kind: "system", sender_agent_id: null, meta: { event: "bot_joined", agent_id: "a2", handle: "coder", display_name: "Coder" } }],
    ["tasked", "找一家離車站近的旅館", other],
    ["bot", "車票查好了：週六早上九點那班還有位子，十一點以前會到。要我先幫大家留四個位子嗎？"],
    ["mine", "先留四個，晚上再確認人數。", mine],
    ["other", "我可以開車去車站接大家。", other],
    ["coder", "好，我把集合時間加進行程表。", coder],
    ["last", "晚點見！", mine],
  ];
  p.tables.messages = all.map(([id, body, more], i) => ({ ...first, attachments: [], id, body, created_at: iso(4000 - i * 100), ...more }));
  p.rpc.task_list = [{ task_id: "t1", channel_id: CH, source_message_id: "tasked", message_id: null, title: "找一家離車站近的旅館", goal_id: null, goal_name: null, state: "open", agent_id: null, agent_handle: null, claimed_until: null, handed_in: null, reason: null, reason_code: null,
    waiting_user_id: null, waiting_agent_id: null, confirm_user_id: U, added_by_user_id: U, added_by_agent_id: null, created_at: iso(3000), state_at: iso(3000), also: [] }];
}
// Keeps what was ever seen beside a message, or a message out of its place, after every step of a finger.
const watchSwipes = (page) => page.evaluate(() => {
  window.swiped = []; const list = document.getElementById("messages");
  new MutationObserver(() => { for (const li of list.querySelectorAll(".msg")) { const act = li.querySelector(".swipe-act"), by = parseFloat(li.style.getPropertyValue("--swipe")) || 0; if (act || by) window.swiped.push(`${li.dataset.id} ${act?.dataset.act} ${by}`); } }).observe(list, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style"] });
});
const chatOpen = async (b) => { chatting(b.p); await enter(b); await b.$('#messages [data-id="last"] .reply-btn').waitFor();
  await until(() => b.$("#messages .photo img").count()); await until(() => b.$("#messages audio").evaluateAll((all) => all.length > 0 && all.every((n) => n.readyState > 0 || n.error))); // it is taller once it is there
  // The page reads again soon after it opens, and keeps the rows that are as it drew them: so not with what settled() puts on the pictures.
  const how = await b.$("#messages").evaluateHandle((n) => [...n.querySelectorAll("img")].map((i) => [i, i.getAttribute("loading")]));
  await settled(b.$); await how.evaluate((all) => { for (const [i, was] of all) if (was) i.setAttribute("loading", was); else i.removeAttribute("loading"); });
  await watchSwipes(b.page); };
const fingers = async ({ page }) => {
  const cdp = engine === "chromium" && await page.context().newCDPSession(page);
  let down = [];
  const tell = (type, was = down) => cdp ? cdp.send("Input.dispatchTouchEvent", { type, touchPoints: down }) : page.evaluate(([type, down, was]) => {
    type = type.toLowerCase();
    if (type === "touchstart" && down.length === 1) window.pressed = document.elementFromPoint(down[0].x, down[0].y); // all that follows goes there, wherever the finger is
    const target = window.pressed, point = ({ x, y, id }) => { const at = { identifier: id, target, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y }; try { return new Touch(at); } catch { return at; } };
    const touches = down.map(point), all = { touches, targetTouches: touches, changedTouches: (down.length ? down.slice(-1) : was).map(point) }, how = { bubbles: true, cancelable: true, composed: true };
    let e; try { e = new TouchEvent(type, { ...how, ...all }); } catch { e = new Event(type, how); for (const [k, value] of Object.entries(all)) Object.defineProperty(e, k, { value }); } // WebKit on a desktop may have no such events
    target.dispatchEvent(e);
  }, [type, down, was]);
  const lift = async (type) => { const was = down; down = []; await tell(type, was); await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))); };
  const to = async (x, y) => { // a little at a time, as a finger does
    const from = down[0], n = Math.max(1, Math.ceil(Math.hypot(x - from.x, y - from.y) / 8));
    for (let i = 1; i <= n; i++) { down = [{ id: 0, x: from.x + (x - from.x) * i / n, y: from.y + (y - from.y) * i / n }, ...down.slice(1)]; await tell("touchMove"); }
  };
  const put = async (x, y) => { down = [...down, { id: down.length, x, y }]; await tell("touchStart"); };
  return { put, to, up: () => lift("touchEnd"), cancel: () => lift("touchCancel"), by: (dx, dy = 0) => to(down[0].x + dx, down[0].y + dy) };
};
// The middle of a message, or of something in it, once that is in the middle of the list.
const middleOf = ({ $ }, id, what = ".text") => $(`#messages [data-id="${id}"]`).evaluate(async (li, what) => {
  const n = li.querySelector(what) ?? li, top = () => n.getBoundingClientRect().top;
  for (let was = null; was !== top();) { // a finger lands on what is drawn, and the list may still be on its way to its end
    n.scrollIntoView({ block: "center", behavior: "instant" }); was = top();
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
  }
  const r = n.getBoundingClientRect(); return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
}, what);
const swipe = async (b, hand, id, dx, { what, lift = true } = {}) => { // from where there is room for it, or from the thing in the message
  const at = await middleOf(b, id, what), wide = b.page.viewportSize().width; await hand.put(what ? at.x : wide * (dx > 0 ? .25 : .75), at.y); await hand.by(dx); if (lift) await hand.up();
};
const answering = ({ page }) => page.evaluate(() => [document.getElementById("reply-to").innerHTML, document.getElementById("body").value, document.activeElement.id]);
const making = ({ page }) => page.evaluate(() => { // the window that makes a task, and where the keyboard is
  const get = (id) => document.getElementById(id), title = get("task-add-title");
  return [get("task-add-sheet").matches(":modal"), title.value, title.selectionStart, title.selectionEnd, get("task-add-goal").innerHTML, get("task-add-goal").value, get("task-add-bot").innerHTML, get("task-add-bot").value, get("task-add-new").hidden, get("task-add-help").hidden, get("task-add-go").disabled, get("task-add-msg").textContent, document.activeElement.id];
});
const quotes = ({ $ }, words) => until(async () => await $("#reply-to").isVisible() && (await $("#reply-to").innerText()).includes(words) && await $("#task-add-sheet").isHidden(), 2000);
const asksFor = ({ $ }, words) => until(async () => await $("#task-add-sheet").isVisible() && (await $("#task-add-title").inputValue()).includes(words) && await $("#task-add-bot option").count() > 2 && await $("#reply-to").isHidden(), 2000);
const made = (b) => b.call("POST", "/functions/v1/api/owner/tasks").length;
const putAway = async ({ page, $ }) => {
  if (await $("#task-add-sheet").isVisible()) { await page.keyboard.press("Escape"); await $("#task-add-sheet").waitFor({ state: "hidden" }); }
  if (await $("#reply-to").isVisible()) await $("#reply-to button").evaluate((n) => n.click());
};
const remains = ({ $ }) => $("#messages").evaluate((n) => [...n.querySelectorAll(".swiping, .ready, .swipe-act"), ...[...n.querySelectorAll(".msg")].filter((li) => li.style.getPropertyValue("--swipe"))].map((x) => `${x.dataset.id ?? x.className} ${x.getAttribute("style")}`));
const clean = (b) => until(async () => !(await remains(b)).length, 2000);
const swiped = ({ page }) => page.evaluate(() => window.swiped.splice(0));
// A gesture that isn't for the page: nothing moved or came beside a message, and nothing opened.
const untouched = async (b) => { const got = { swiped: await swiped(b), answers: await b.$("#reply-to").isVisible(), makes: await b.$("#task-add-sheet").isVisible(), left: await remains(b) }; return [!got.swiped.length && !got.answers && !got.makes && !got.left.length, got]; };
// First in every part, or "nothing happens" would prove nothing.
const answers = async (b, hand, say, id = "other", words = "我可以開車") => { await swipe(b, hand, id, -90); say(`to the left, ${id} is answered`, await quotes(b, words) && (await swiped(b)).some((x) => x.startsWith(`${id} reply`)), await answering(b)); await putAway(b); await clean(b); await swiped(b); };
const makes = async (b, hand, say, id = "other", words = "我可以開車") => { await swipe(b, hand, id, 90); say(`to the right, ${id} is made a task`, await asksFor(b, words) && (await swiped(b)).some((x) => x.startsWith(`${id} task`)), await making(b)); await putAway(b); await clean(b); await swiped(b); };
const both = async (...of) => { await answers(...of); await makes(...of); };
const aside = (what, options, walk) => part(`swipe to reply, ${what}`, { ...ASIDE, ...options }, async (b) => { const hand = await fingers(b); await walk(b, hand, (text, ...is) => check(`swipe to reply, ${what}: ${text}`, ...is)); });
const WAYS = [["right", 1, "task"], ["left", -1, "reply"]];

await Promise.all([
  ...[["390 wide, light", { deviceScaleFactor: 2, colorScheme: "light" }, zhHant], ["360 wide, dark, English", { viewport: { width: 360, height: 740 }, colorScheme: "dark", locale: "en-US" }, en], ["320 wide, English", { viewport: { width: 320, height: 640 }, locale: "en-US" }, en]].map(([what, options, words]) => aside(what, options, async (b, hand, say) => {
    const { $, page } = b, wide = page.viewportSize().width;
    await chatOpen(b);
    const look = (id) => $(`#messages [data-id="${id}"]`).evaluate((li) => {
      const list = document.getElementById("messages"), box = (n) => { const r = n?.getBoundingClientRect(); return r && { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; }, tag = li.querySelector(".swipe-act"), in_ = tag ? [tag, ...tag.querySelectorAll("*")] : [];
      const alpha = (c) => c === "transparent" || /[,/] ?0\)$/.test(c);
      return { swiping: li.classList.contains("swiping"), ready: li.classList.contains("ready"), by: parseFloat(li.style.getPropertyValue("--swipe")) || 0, text: box(li.querySelector(".text")), row: box(li), tag: box(tag), act: tag?.dataset.act, says: tag?.textContent.trim(),
        fits: in_.every((n) => n.scrollWidth <= n.clientWidth + 1 || getComputedStyle(n).display === "inline"), hidden: !!tag?.closest("[aria-hidden=true]"), seen: !!tag?.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
        colours: tag && [getComputedStyle(tag).color, getComputedStyle(tag).backgroundColor, ...in_.slice(1).map((n) => getComputedStyle(n).backgroundColor)].join(),
        shape: JSON.stringify(in_.flatMap((n) => [null, "::before", "::after"].map((p) => { const s = getComputedStyle(n, p); return [s.transform, s.scale, s.fontWeight, s.borderTopWidth, s.boxShadow, s.maskImage, s.outlineStyle, alpha(s.backgroundColor)]; }))),
        list: [list.scrollTop, list.scrollHeight, list.scrollLeft].join(), sideways: Math.max(getComputedStyle(list).overflowX === "hidden" ? 0 : list.scrollWidth - list.clientWidth, document.documentElement.scrollWidth - innerWidth) };
    });
    const colours = {};
    for (const [id, quoted] of [["bot", "車票查好了"], ["mine", "先留四個"]]) for (const [way, sign, act] of WAYS) {
      const name = `${id}, to the ${way}`, shoot = wide === 390 && id === "bot";
      await middleOf(b, id); const before = await look(id);
      await swipe(b, hand, id, 44 * sign, { lift: false }); const half = await look(id);
      await hand.by(26 * sign); await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => {})))); const over = await look(id);
      await hand.by((wide * .7 - 70) * sign); const far = await look(id);
      if (shoot) await shot(b, `swipe-${way}-ready`);
      const went = (x) => (x.text.left - before.text.left) * sign, all = [half, over, far];
      say(`${name}: the message follows the finger, not yet ready`, half.swiping && !half.ready && half.by * sign > 10 && went(half) > 10, [before.text, half]);
      say(`${name}: then it is ready, a little further on, and it stops before the half of the screen`, [over, far].every((x) => x.swiping && x.ready) && over.by * sign > half.by * sign && far.by * sign >= over.by * sign && went(far) <= wide / 2, [over, far]);
      say(`${name}: ready is another shape too, not only another colour`, over.tag && over.shape !== half.shape, [half.shape, over.shape]);
      say(`${name}: the side it left says what it does, for the eyes only`, all.every((x) => x.act === act && x.says === words.text[act === "reply" ? "reply" : "work.add"] && x.hidden && x.seen), all);
      say(`${name}: the words of it have their room, clear of the message`, far.tag && far.fits && far.tag.left >= 0 && far.tag.right <= wide && (sign < 0 ? far.tag.left >= far.text.right - 1 : far.tag.right <= far.text.left + 1), far);
      say(`${name}: the list neither scrolls nor grows, to no side`, all.every((x) => x.list === before.list && x.sideways <= 0 && Math.abs((x.row.bottom - x.row.top) - (before.row.bottom - before.row.top)) < .5), [before, ...all]);
      if (far.tag) {
        colours[act] = far.colours;
        const tag = $(`#messages [data-id="${id}"] .swipe-act`); await tag.evaluate((n) => n.removeAttribute("aria-hidden")); // what is only decoration isn't measured, and this has to be read
        const { count, bad } = await contrasts(page, "#messages .swipe-act");
        say(`${name}: and can be read`, count && !bad.length, [count, ...bad]);
      }
      await hand.up();
      say(`${name}: let go, it is there to be ${act === "reply" ? "answered" : "made a task"}, and none is made yet`, await (act === "reply" ? quotes : asksFor)(b, quoted) && !made(b), [await answering(b), await making(b)]);
      say(`${name}: and the message is back in its place`, await clean(b) && await until(async () => { const now = await look(id); return ["left", "right"].every((k) => Math.abs(now.text[k] - before.text[k]) < .5); }, 2000), [await remains(b), before.text, (await look(id)).text]);
      if (shoot) await shot(b, `swipe-${way}-after`);
      await putAway(b); await page.evaluate(() => document.activeElement.blur()); // or its ring is in the next picture
    }
    say("the two sides have colours of their own", colours.reply && colours.task && colours.reply !== colours.task, colours);
  })),
  aside("the same as the buttons", {}, async (b, hand, say) => {
    const { $, page } = b, press = async (id, what = ".reply-btn") => { await middleOf(b, id, what); await $(`#messages [data-id="${id}"] ${what}`).tap(); };
    await chatOpen(b);
    // First all with the buttons, then all with the finger: a tap that comes right after a swipe isn't one.
    const reply = async (how) => { // with nothing written, with a draft, and with another one being answered already
      const got = {};
      for (const id of ["bot", "mine", "other", "photo"]) for (const [draft, answered] of [["", null], ["打到一半", null], ["打到一半", "coder"]]) {
        await putAway(b); await $("#body").fill(draft); if (answered) { await how(answered); await quotes(b, "好，我把集合時間"); }
        await $("#body").evaluate((n) => n.blur());
        await how(id); await clean(b); got[[id, draft, answered]] = await answering(b);
      }
      return got;
    };
    const task = async (how) => {
      const got = {};
      for (const id of ["bot", "mine", "photo", "link"]) {
        await how(id); await clean(b); await until(() => $("#task-add-bot option").count().then((n) => n > 2), 2000);
        const open = await making(b); await page.keyboard.press("Escape"); await $("#task-add-sheet").waitFor({ state: "hidden" });
        got[id] = [...open, ...await page.evaluate(() => [document.activeElement.className, document.activeElement.closest(".msg")?.dataset.id])];
        await page.evaluate(() => document.activeElement.blur());
      }
      return got;
    };
    const differ = (a, b, fine) => Object.keys(a).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]) || !fine(b[k], k)).map((k) => [k, a[k], b[k]]);
    const pressed = await reply(press), chosen = await task(async (id) => { await press(id, ".more-btn"); await $("#msg-menu button:last-child").tap(); });
    const drawn = await reply((id) => swipe(b, hand, id, -90)), box = await answering(b), asked = await task((id) => swipe(b, hand, id, 90)), now = await answering(b);
    let no = differ(pressed, drawn, ([quote, words, on], k) => quote && words.endsWith(k.split(",")[1]) && on === "body");
    say("to the left, its reply button: quote, draft and focus, also in place of another one", !no.length, no);
    no = differ(chosen, asked, (got, id) => got[0] && got[1] && got.at(-1) === id);
    say("to the right, its menu: the same window, the title chosen, and the focus after it", !no.length, no);
    say("what was being written is left alone behind the window", box[0] && now[0] === box[0] && now[1] === box[1], [box, now]);
    say("no task was made by any of it", !made(b), made(b));
  }),
  aside("not far enough", {}, async (b, hand, say) => {
    const { $ } = b;
    await chatOpen(b); await both(b, hand, say); await $("#body").fill("打到一半");
    const place = () => $('#messages [data-id="bot"] .text').evaluate((n) => { const r = n.getBoundingClientRect(); return [r.left, r.right].map(Math.round).join(); });
    await middleOf(b, "bot"); const before = await place();
    const back = async (what) => {
      const went = (await swiped(b)).some((x) => x.startsWith("bot")), home = await clean(b) && await until(async () => await place() === before, 2000);
      say(`${what}: it goes back, and nothing opens`, went && home && await $("#reply-to").isHidden() && await $("#task-add-sheet").isHidden() && await $("#body").inputValue() === "打到一半", [went, home, await remains(b), await answering(b)]);
    };
    for (const [way, sign] of WAYS) {
      await swipe(b, hand, "bot", 45 * sign); await back(`${way}, 45px`);
      await swipe(b, hand, "bot", 100 * sign, { lift: false }); await hand.by(-80 * sign); await hand.up(); await back(`${way}, far, and back again`);
      await swipe(b, hand, "bot", 90 * sign, { lift: false }); await hand.cancel(); await back(`${way}, taken away by the system`);
      await swipe(b, hand, "bot", 90 * sign, { lift: false }); await hand.put(100, 300); await hand.by(-10); await hand.up(); await back(`${way}, a second finger`);
    }
    await $("#body").fill(""); await both(b, hand, say);
  }),
  aside("up and down", {}, async (b, hand, say) => {
    const { $ } = b, top = () => $("#messages").evaluate((n) => n.scrollTop), x = b.page.viewportSize().width / 2;
    await chatOpen(b); await both(b, hand, say);
    const ways = await $('#messages [data-id="bot"]').evaluate((n) => getComputedStyle(n).touchAction.split(" ").sort().join(" "));
    say("the browser is told that aside is not its own", ways === "pan-y pinch-zoom", ways); // Chromium has nothing to scroll there and does without, others may go back a page
    for (const [what, ...path] of [["straight down", [0, 200]], ["slanted to the right, more down than aside", [90, 120]], ["slanted to the left", [-90, 120]], ["down, and right after", [0, 60], [120, 0]], ["down, and left after", [0, 60], [-120, 0]]]) {
      const { y } = await middleOf(b, "small"), before = await top();
      await hand.put(x, y); for (const by of path) await hand.by(...by); await hand.up();
      if (engine === "chromium") say(`${what}: the list scrolls`, before - await top() > 30, [before, await top()]);
      say(`${what}: and nothing else`, ...await untouched(b));
      await atRest(b.page);
    }
  }),
  aside("from the edge", {}, async (b, hand, say) => {
    await chatOpen(b); await both(b, hand, say);
    const wide = b.page.viewportSize().width;
    for (const id of ["bot", "mine"]) for (const [what, x, dx] of [["left", 3, 120], ["left", 20, 120], ["right", wide - 3, -120], ["right", wide - 20, -120]]) {
      const { y } = await middleOf(b, id); await hand.put(x, y); await hand.by(dx); await hand.up();
      say(`${id}, from ${x}px, the ${what} edge: left to the system`, ...await untouched(b));
    }
    for (const [x, dx, opens] of [[30, 90, asksFor], [wide - 30, -90, quotes]]) {
      const { y } = await middleOf(b, "bot"); await hand.put(x, y); await hand.by(dx); await hand.up();
      say(`from ${x}px on it is a swipe`, await opens(b, "車票查好了"), await answering(b)); await putAway(b); await clean(b); await swiped(b);
    }
  }),
  aside("what scrolls sideways itself", {}, async (b, hand, say) => {
    const { $ } = b;
    await chatOpen(b); await both(b, hand, say);
    { const id = "table", what = ".table";
      const box = $(`#messages [data-id="${id}"] ${what}`), at = () => box.evaluate((n) => n.scrollLeft);
      say(`${id}: it is wider than its room`, await box.evaluate((n) => n.scrollWidth - n.clientWidth > 100));
      await swipe(b, hand, id, -120, { what });
      if (engine === "chromium") say(`${id}: it scrolls`, await until(async () => await at() > 50, 2000), await at());
      say(`${id}: and nothing opens`, ...await untouched(b));
      await box.evaluate((n) => { n.scrollLeft = 0; }); await swipe(b, hand, id, 120, { what });
      say(`${id}: at its end neither`, ...await untouched(b));
      if (engine === "chromium") {
        const list = () => $("#messages").evaluate((n) => n.scrollTop), { x, y } = await middleOf(b, id, what), before = await list();
        await hand.put(x, y); await hand.by(0, 150); await hand.up();
        say(`${id}: up and down, the list scrolls from there`, before - await list() > 30, [before, await list()]); await atRest(b.page); await swiped(b);
      }
    }
    // Lines of code break to fit, and so does a small table: like any words.
    for (const [id, what, words] of [["small", ".table", "植物園"], ["code", "pre", "用這一行重排"]]) {
      await swipe(b, hand, id, -90, { what }); say(`${id}, which has its room: it is answered`, await quotes(b, words), await answering(b));
      await putAway(b); await clean(b); await swiped(b);
    }
    for (const dx of [-90, 90]) { await swipe(b, hand, "tone", dx, { what: "audio" }); say(`a recording keeps its own bar, ${dx}px`, ...await untouched(b)); }
  }),
  aside("links and pictures", {}, async (b, hand, say) => {
    const { $, context } = b, link = $('#messages [data-id="link"] .text a'), opened = [];
    await chatOpen(b); context.on("page", (page) => opened.push(page));
    await middleOf(b, "link", ".text a"); await link.tap();
    say("a tap opens the link as before", await until(() => opened.length) && opened.length === 1, opened.length);
    await opened.pop()?.close(); await b.page.bringToFront(); await middleOf(b, "photo", ".photo"); await $('#messages [data-id="photo"] .photo').tap();
    say("and the picture", await until(() => $("#viewer").isVisible()) && !opened.length, opened.length);
    await $("#viewer-close").click(); await $("#viewer").waitFor({ state: "hidden" }); await both(b, hand, say);
    await b.page.evaluate(() => document.addEventListener("touchend", (e) => setTimeout(() => e.target.click()))); // also where a click comes after a swipe
    for (const [id, what, words] of [["link", ".text a", "行程放在這裡"], ["photo", ".photo", "這是上次拍的"]]) for (const [way, sign, act] of WAYS) {
      await swipe(b, hand, id, 45 * sign, { what });
      say(`${id}, a little to the ${way}: nothing opens`, await clean(b) && await $("#viewer").isHidden() && (await untouched(b))[1].answers === false && await $("#task-add-sheet").isHidden() && !opened.length, [await answering(b), opened.length]);
      await swipe(b, hand, id, 90 * sign, { what });
      say(`${id}, to the ${way}: only what the swipe is for`, await (act === "reply" ? quotes : asksFor)(b, words) && await $("#viewer").isHidden() && !opened.length, [await answering(b), opened.length]);
      await putAway(b); await clean(b);
    }
  }),
  aside("each side by its own rules", {}, async (b, hand, say) => {
    const { $, p, page } = b, move = (id) => $(`#messages [data-id="${id}"]`).evaluate((li) => [parseFloat(li.style.getPropertyValue("--swipe")) || 0, li.querySelector(".swipe-act")?.dataset.act ?? null, li.classList.contains("ready")]);
    await chatOpen(b); await middleOf(b, "tasked", ".more-btn"); await $('#messages [data-id="tasked"] .more-btn').tap();
    say("a task already: its menu says so", await until(async () => await $("#msg-menu button:last-child").textContent() === zhHant.text["work.show"], 2000), await $("#msg-menu button:last-child").textContent()); await page.keyboard.press("Escape");
    await both(b, hand, say);
    // Over to the other side in one go: what it does goes by where the finger is.
    for (const [sign, opens, act] of [[1, quotes, "reply"], [-1, asksFor, "task"]]) {
      await swipe(b, hand, "bot", 80 * sign, { lift: false }); const first = await move("bot"); await hand.by(-160 * sign); const then = await move("bot"); await hand.up();
      say(`from one side to the other: ${act}`, first[0] * sign > 0 && first[1] !== act && first[2] && then[0] * sign < 0 && then[1] === act && then[2] && await opens(b, "車票查好了"), [first, then]); await putAway(b); await clean(b); await swiped(b);
    }
    await swiped(b); await swipe(b, hand, "tasked", 90); say("a task already: not to the right", ...await untouched(b));
    await swipe(b, hand, "tasked", -80, { lift: false }); const first = await move("tasked"); await hand.by(160); const then = await move("tasked"); await hand.up();
    say("a task already: over to the right it stops at its place, and nothing opens", first[1] === "reply" && then[0] === 0 && then[1] === null && await clean(b) && await $("#reply-to").isHidden() && await $("#task-add-sheet").isHidden() && await $("#task-sheet").isHidden(), [first, then]); await swiped(b);
    await answers(b, hand, say, "tasked", "找一家離車站近的旅館");
    for (const dx of [-90, 90]) { await swipe(b, hand, "system", dx); const [ok, got] = await untouched(b); say(`a notice, ${dx}px`, ok && !await $('#messages [data-id="system"] .reply-btn').count(), got); }
    // Words of it are chosen, by a finger held on it: a finger on them moves the choice.
    await $('#messages [data-id="bot"] .text').evaluate((n) => { const range = document.createRange(); range.selectNodeContents(n); getSelection().removeAllRanges(); getSelection().addRange(range); });
    await swipe(b, hand, "bot", 90); say("words of it are chosen", ...await untouched(b));
    await page.evaluate(() => getSelection().removeAllRanges()); await both(b, hand, say, "bot", "車票查好了");
    Object.assign(p.tables.channels[0], { archived_at: iso(), archived_by: U }); await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    say("the channel is archived: no buttons", await until(async () => !await $("#messages :is(.reply-btn, .more-btn)").count() && await $("#messages .msg").count()));
    await swiped(b);
    for (const [id, dx] of [["bot", -90], ["bot", 90], ["mine", -90], ["mine", 90]]) { await swipe(b, hand, id, dx); say(`the channel is archived: ${id}, ${dx}px`, ...await untouched(b)); }
  }),
  aside("no list of work yet", { fine: /404/ }, async (b, hand, say) => {
    const { $, p } = b, not = () => [404, { code: "PGRST202", message: "Could not find the function", details: null, hint: null }];
    chatting(p); Object.assign(p.rpc, { task_list: not, waiting_on_me: not });
    await enter(b); await until(async () => await $("#work-open").isHidden() && !await $(".more-btn").count()); await settled($); await watchSwipes(b.page);
    await answers(b, hand, say); await swipe(b, hand, "other", 90); say("not to the right", ...await untouched(b));
  }),
  aside("a 🔒 channel", { ...LOCK, reducedMotion: "no-preference" }, async (b, hand, say) => {
    const { $, p, page } = b;
    lockable(p); await lockedChannel(b); await $("#channel-sheet .sheet-close:visible").click();
    await $("#body").fill("鑰匙放在老地方"); await $("#send-btn").click();
    await until(() => p.tables.messages.some((m) => m.e2e)); await page.waitForLoadState("networkidle");
    const row = $("#messages .msg", { hasText: "鑰匙放在老地方" }); await row.locator(".more-btn").waitFor(); await settled($); await watchSwipes(page);
    const id = await row.getAttribute("data-id");
    await answers(b, hand, say, id, "鑰匙放在老地方"); await swipe(b, hand, id, 90); say("not to the right", ...await untouched(b));
  }),
  aside("reduced motion", { reducedMotion: "reduce" }, async (b, hand, say) => {
    const { $ } = b;
    await chatOpen(b);
    for (const id of ["bot", "mine"]) for (const [way, sign, act] of WAYS) {
      const look = () => $(`#messages [data-id="${id}"]`).evaluate((li) => {
        const box = (n) => { const { x, y, width, height } = n.getBoundingClientRect(); return { x, y, width, height }; }, text = li.querySelector(".text"), tag = li.querySelector(".swipe-act"), t = box(text), g = tag && box(tag);
        const covers = g ? Math.max(0, Math.min(t.x + t.width, g.x + g.width) - Math.max(t.x, g.x)) * Math.max(0, Math.min(t.y + t.height, g.y + g.height) - Math.max(t.y, g.y)) / (t.width * t.height) : 0;
        return { at: JSON.stringify([box(li), t]), swiping: li.classList.contains("swiping"), ready: li.classList.contains("ready"), act: tag?.dataset.act, says: tag?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && g.x >= 0 && g.x + g.width <= innerWidth && tag.textContent.trim(), covers, moving: li.getAnimations({ subtree: true }).filter((a) => a.effect.getComputedTiming().duration > 1).length };
      });
      await middleOf(b, id); const before = await look();
      await swipe(b, hand, id, 45 * sign, { lift: false }); const half = await look(); await hand.by(60 * sign); const over = await look();
      const words = zhHant.text[act === "reply" ? "reply" : "work.add"];
      say(`${id}, to the ${way}: the message stays where it is, and what it does is said`, half.swiping && !half.ready && over.ready && [half, over].every((x) => x.at === before.at && x.act === act && x.says === words && !x.moving), [before, half, over]);
      say(`${id}, to the ${way}: most of the message is still to be read`, over.act && over.covers < .3, over.covers);
      await hand.up(); say(`${id}, to the ${way}: it does the same`, await (act === "reply" ? quotes : asksFor)(b, id === "bot" ? "車票查好了" : "先留四個") && await clean(b) && (await look()).at === before.at, await answering(b)); await putAway(b);
    }
  }),
  aside("drawn anew meanwhile", {}, async (b, hand, say) => {
    const { $, p, page } = b, row = $('#messages [data-id="bot"]'), go = (id) => page.evaluate((id) => document.querySelector(`#channels [data-id="${id}"] button`).click(), id);
    p.tables.channels.push({ ...p.tables.channels[0], id: "c-plans", name: "plans" });
    await chatOpen(b); await both(b, hand, say); await until(() => p.sockets.some((s) => s.joined.length));
    for (const [i, [way, sign]] of WAYS.entries()) {
      await swipe(b, hand, "bot", 90 * sign, { lift: false });
      p.tables.message_reactions.push({ message_id: "bot", channel_id: CH, emoji: ["👌", "👍"][i], user_id: null, agent_id: "a2", created_at: iso() }); tell(p, "UPDATE", "bot");
      await row.locator(".reaction").nth(i).waitFor(); await hand.by(10 * sign); await hand.up();
      say(`${way}, an emoji comes while it is held: nothing is left behind`, await clean(b), await remains(b));
      await putAway(b); await both(b, hand, say, "bot", "車票查好了");
      await swipe(b, hand, "bot", 90 * sign, { lift: false });
      await go("c-plans"); await until(async () => !await row.count()); await hand.by(10 * sign); await hand.up();
      const none = async () => await $("#reply-to").isHidden() && await $("#task-add-sheet").isHidden() && await clean(b);
      say(`${way}, another channel is opened while it is held: nothing opens there`, await none(), [await answering(b), await remains(b)]);
      await go(CH); await row.waitFor(); await settled($);
      say(`${way}, nor back here`, await none(), [await answering(b), await remains(b)]);
    }
    await both(b, hand, say);
  }),
  aside("a mouse", { hasTouch: engine === "chromium" }, async (b, hand, say) => {
    const { $, page } = b, x = page.viewportSize().width / 2; await chatOpen(b);
    for (const [id, dx] of [["bot", -120], ["bot", 120], ["mine", -120], ["mine", 120]]) {
      const { y } = await middleOf(b, id); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y, { steps: 12 }); await page.mouse.up();
      say(`${id}, pulled ${dx}px: nothing happens`, ...await untouched(b));
      await page.evaluate(() => getSelection().removeAllRanges());
    }
    await $('#messages [data-id="bot"] .reply-btn').click(); say("its button is there as before", await quotes(b, "車票查好了"), await answering(b)); await putAway(b);
    if (engine === "chromium") await both(b, hand, say);
  }),
]);

// ---- a press on a message opens its thread ----
// At once, so the words have moved under the mouse, or are covered, by the second of two presses.
const AT = Object.fromEntries(["room", "en", "zh", "mix", "under"].map((x, i) => [x, `00000000-0000-4000-8000-00000000000${i + 1}`])); // an address has only such
const TOLD = {
  en: "The harbour walk begins beside the old lighthouse and follows the seawall towards the fishing market, where the morning boats unload before the cafes open; afterwards it climbs through narrow streets to a small garden with a wonderful view over the whole bay and the islands beyond.",
  zh: "早上先從車站出發，沿著河邊的步道慢慢走到植物園，中午在附近的小餐廳吃飯，下午再去科學博物館看恐龍化石，晚上回到旅館休息以前可以順便逛夜市，買一些點心和飲料帶回去，隔天早上再決定要不要去海邊看日出。",
  mix: `第一行 first line\n第二行 second line\n\n| 時間 | 地點 |\n| --- | --- |\n| Day | Bus |\n| | Tram |\n\n${home}about/ 是介紹`,
};
const threadChat = async (b) => {
  const { p, page } = b, [first] = p.tables.messages, say = (id, ago, body) => ({ ...first, id: AT[id] ?? id, channel_id: AT.room, body, attachments: [], created_at: iso(ago), sender_kind: "human", sender_agent_id: null, sender_user_id: "u2", hop: 0 });
  p.tables.workspace_members.push({ user_id: "u2", workspace_id: WS, role: "member", display_name: "阿明" });
  p.tables.messages = [...Array.from({ length: 8 }, (_, i) => say(`f${i}`, 900 - i, i % 2 ? "可以，我先查車票。" : "週末想去台中走走。")), ...Object.entries(TOLD).map(([id, body], i) => say(id, 60 - i, body)), { ...say("under", 5, "我來帶路。"), thread_root_id: AT.en }];
  for (const row of [...p.tables.channels, ...p.tables.channel_members]) for (const k of ["id", "channel_id"]) if (row[k] === CH) row[k] = AT.room;
  await page.addInitScript(() => { // what is played on the panel, and whether anything can be scrolled aside meanwhile
    window.played = []; const play = Element.prototype.animate;
    Element.prototype.animate = function (frames, how) {
      if (this.id === "thread") { const one = { frames, how, wide: 0, stopped: false }; window.played.push(one); const a = play.call(this, frames, how), look = () => { one.wide = Math.max(one.wide, document.documentElement.scrollWidth - innerWidth, document.body.scrollWidth - innerWidth); if (a.playState === "running") requestAnimationFrame(look); else one.stopped = true; }; look(); return a; }
      return play.call(this, frames, how);
    };
  });
  await enter(b); await page.evaluate(() => document.fonts.ready);
};
const threadOpen = ({ $ }) => $("#thread").isVisible(), threadOf = { list: "#second-messages" };
// Where the letter is that these words begin with, or one after it.
const letterAt = ({ page }, id, words, { list = "#messages", nth = 0, across = .4 } = {}) => page.evaluate(async ([id, words, list, nth, across]) => {
  const text = () => document.querySelector(`${list} [data-id="${id}"] > .text`), top = () => text().getBoundingClientRect().top;
  await Promise.all(document.getElementById("thread").getAnimations().map((a) => a.finished));
  for (let was = null; was !== top();) { // in sight, and at rest
    const r = text().getBoundingClientRect(), box = document.querySelector(list).getBoundingClientRect(); if (r.top < box.top || r.bottom > box.bottom) text().scrollIntoView({ block: "center", behavior: "instant" });
    was = top(); await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
  }
  const walk = document.createTreeWalker(text(), NodeFilter.SHOW_TEXT), range = document.createRange();
  for (let n; (n = walk.nextNode());) { const i = n.data.indexOf(words); if (i < 0) continue; range.setStart(n, i + nth); range.setEnd(n, i + nth + 1); const r = range.getClientRects()[0]; return { x: r.left + r.width * across, y: r.top + r.height / 2 }; }
}, [AT[id], words, list, nth, across]);
// What is selected, how far into the text of which message, and in which list.
const selects = ({ page }) => page.evaluate((ids) => {
  const s = getSelection(); if (s.isCollapsed) return "";
  const r = s.getRangeAt(0), box = r.startContainer.parentElement.closest(".text"), before = document.createRange(); before.selectNodeContents(box); before.setEnd(r.startContainer, r.startOffset);
  return `${box.closest("[id$=messages]").id} ${ids[box.parentNode.dataset.id]} ${String(before).length} ${String(s).trim()}`;
}, Object.fromEntries(Object.entries(AT).map(([name, id]) => [id, name])));
const pressTimes = async ({ page }, { x, y }, n) => { await page.mouse.move(x, y); for (let i = 1; i <= n; i++) { await page.mouse.down({ clickCount: i }); await page.mouse.up({ clickCount: i }); } };
const shutThread = async (b) => { await b.page.evaluate(() => getSelection().removeAllRanges()); await b.$("#thread-close").click(); await until(async () => !await threadOpen(b) && !await b.page.evaluate(() => location.hash.includes("&t="))); };
const opens = (what, options, walk) => part(`thread opens, ${what}`, { reducedMotion: "no-preference", ...options }, async (b) => { await threadChat(b); await walk(b, (text, ...is) => check(`thread opens, ${what}: ${text}`, ...is)); });

await Promise.all([
  opens("a mouse", {}, async (b, say) => {
    const { page, $ } = b;
    for (const [id, words, nth] of [["en", "wonderful", 3], ["en", "islands", 1], ["zh", "恐龍", 0], ["zh", "早上再決定", 3], ["zh", "日出", 1]]) {
      const at = await letterAt(b, id, words, { nth }); await pressTimes(b, at, 2);
      const got = await selects(b), moved = await letterAt(b, id, words, { nth });
      // The words in the thread open nothing: what the browser selects there by itself is what is asked for.
      await page.evaluate(() => getSelection().removeAllRanges()); await pressTimes(b, await letterAt(b, id, words, { nth, ...threadOf }), 2);
      const own = await selects(b);
      say(`two presses on ${words} open it and select the same word as the browser does, where it stood before the lines changed`, await threadOpen(b) && own !== "" && got === own.replace("second-messages", "messages") && Math.hypot(moved.x - at.x, moved.y - at.y) > 20, [got, own, at, moved]);
      await shutThread(b);
    }
    for (const [what, id, words, how, want] of [["the last letter of a word, at its end", "en", "wonderful", { nth: 8, across: .9 }, "wonderful"], ["a cell beside another", "mix", "Day", { nth: 1 }, "Day"], ["the end of all its words", "mix", "是介紹", { nth: 2, across: .9 }, "介紹"]]) {
      await pressTimes(b, await letterAt(b, id, words, how), 2); say(`two presses on ${what}, take that word only`, (await selects(b)).endsWith(` ${want}`), await selects(b));
      say("and the keyboard is out of the box, as they are not writing", await page.evaluate(() => document.activeElement === document.body)); await shutThread(b);
    }
    { // What the first was on is other by the second, or gone, before or while that is held down. In one turn, or the page draws it anew.
      const again = async (what) => {
        const at = await letterAt(b, "en", "wonderful", { nth: 3 }); await pressTimes(b, at, 1);
        const got = await page.evaluate(([id, what, { x, y }]) => {
          const row = document.querySelector(`#messages [data-id="${id}"]`), send = (type, clientX) => document.body.dispatchEvent(new MouseEvent(type, { detail: 2, buttons: 1, clientX, clientY: y, bubbles: true, cancelable: true }));
          if (what === "other") row.querySelector(":scope > .text").textContent = "something else, which is about as long as it was ".repeat(8);
          if (what === "gone") row.remove();
          send("mousedown", x); const first = String(getSelection()); if (what === "gone later") row.remove();
          send("mousemove", x - 60); return [first, String(getSelection())];
        }, [AT.en, what, at]);
        await page.evaluate(() => getSelection().removeAllRanges()); await page.reload(); await $(`#second-messages [data-id="${AT.under}"]`).waitFor(); await shutThread(b); return got.join("/");
      };
      const got = [await again("other"), await again("gone"), await again("gone later")];
      say("nothing is selected in a message that has changed, or is gone", got.join() === "/,/,wonderful/", got);
    }
    await pressTimes(b, await letterAt(b, "mix", "second"), 3);
    say("three take the whole line", /^messages mix \d+ 第二行 second line$/.test(await selects(b)), await selects(b)); await shutThread(b);
    { // the second is held down and moved
      const at = await letterAt(b, "mix", "first", { nth: 1 }); await pressTimes(b, at, 1); await page.mouse.down({ clickCount: 2 });
      const word = await selects(b); await page.mouse.move(at.x + 4, at.y); const still = await selects(b);
      const to = await letterAt(b, "mix", "second", { nth: 2 }); await page.mouse.move(to.x, to.y, { steps: 6 }); const down = await selects(b);
      const back = await letterAt(b, "mix", "第一行"); await page.mouse.move(back.x, back.y, { steps: 6 }); const up = await selects(b); await page.mouse.up({ clickCount: 2 });
      await page.mouse.move(to.x, to.y); const after = await selects(b);
      say("the second, held down and moved, takes more words, both ways, until it is let go", / first$/.test(word) && still === word && / first line\s+第二行 second$/.test(down) && / 第一行 first$/.test(up) && after === up, [word, still, down, up, after]);
      await shutThread(b);
    }
    { // back where it was pressed, it is what is there now, no more what it was over; another message changes nothing; it grows from the word
      const at = await letterAt(b, "mix", "first", { nth: 1 }); await pressTimes(b, at, 1); await page.mouse.down({ clickCount: 2 });
      const to = await letterAt(b, "mix", "第一行"); await page.mouse.move(to.x, to.y, { steps: 6 }); const out = await selects(b);
      const backwards = await page.evaluate(() => { const s = getSelection(), r = s.getRangeAt(0); return s.focusNode === r.startContainer && s.focusOffset === r.startOffset; });
      const other = await $(`#messages [data-id="${AT.zh}"] > .text`).evaluate((n) => { const r = n.getBoundingClientRect(); return { x: r.left + 20, y: r.bottom - 8 }; }); await page.mouse.move(other.x, other.y); const over = await selects(b);
      await page.mouse.move(at.x, at.y); const back = await selects(b); await page.mouse.up({ clickCount: 2 });
      say("moved out and back it takes less again, and over another message it stays", / 第一行 first$/.test(out) && over === out && / first/.test(back) && !back.includes("第一行") && backwards, [out, over, back, backwards]); await shutThread(b);
    }
    { // no word there
      const at = await $(`#messages [data-id="${AT.mix}"] td:empty`).evaluate((n) => { n.scrollIntoView({ block: "center", behavior: "instant" }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await pressTimes(b, at, 1); await page.mouse.down({ clickCount: 2 }); const word = await letterAt(b, "mix", "Tram"); await page.mouse.move(word.x, word.y, { steps: 3 }); await page.mouse.up({ clickCount: 2 });
      say("two presses where there is no word open it and select nothing", await threadOpen(b) && await selects(b) === "", await selects(b)); await shutThread(b);
    }
    // Each browser has one of these, or both.
    for (const [gone, other] of [["caretRangeFromPoint", "caretPositionFromPoint"], ["caretPositionFromPoint", "caretRangeFromPoint"]]) if (await page.evaluate((other) => !!document[other], other)) {
      await page.evaluate((gone) => { document[gone] = undefined; }, gone); await pressTimes(b, await letterAt(b, "en", "wonderful", { nth: 3 }), 2); const got = await selects(b);
      await page.evaluate((gone) => { delete document[gone]; }, gone); say(`a browser without ${gone} selects the word too`, / wonderful$/.test(got), got); await shutThread(b);
    }
    { // a key while it is down: it is a press no more, and its end is nothing
      const at = await letterAt(b, "en", "harbour"); await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.keyboard.press("Shift"); await page.mouse.up();
      say("a key while it is down: nothing opens", !await threadOpen(b));
    }
    { // where the panel comes, over the end of a line that was there
      const wide = await letterAt(b, "en", "The harbour"), line = await $(`#messages [data-id="${AT.en}"] > .text`).evaluate((n) => n.getBoundingClientRect().right);
      await pressTimes(b, { x: line - 40, y: wide.y }, 2);
      const under = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest("#thread"), [line - 40, wide.y]);
      say("the second lands on the panel, and still selects in the channel", under && (await selects(b)).startsWith("messages en "), [under, await selects(b)]); await shutThread(b);
    }
    { // a link that comes under the second press is not pressed
      const at = await letterAt(b, "en", "The harbour"); await pressTimes(b, at, 1);
      await page.evaluate(([x, y]) => { const a = document.createElement("a"); a.id = "under-it"; a.href = "#nowhere"; a.style.cssText = `position:fixed;z-index:99;left:${x - 20}px;top:${y - 20}px;width:40px;height:40px`; document.body.append(a); }, [at.x, at.y]);
      await page.mouse.down({ clickCount: 2 }); await page.mouse.up({ clickCount: 2 });
      say("a link that has come under the second is not pressed", await threadOpen(b) && !page.url().includes("nowhere") && / The$/.test(await selects(b)), [page.url(), await selects(b)]);
      await page.evaluate(() => document.getElementById("under-it").remove()); await shutThread(b);
    }
    const from = await letterAt(b, "mix", "first"), to = await letterAt(b, "mix", "line");
    await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 6 }); await page.mouse.up();
    say("a drag selects, and opens nothing", !await threadOpen(b) && (await selects(b)).includes("irst"), await selects(b));
    await page.mouse.click(from.x, from.y); say("the press that puts that away opens nothing", !await threadOpen(b) && await selects(b) === "", await selects(b));
    await page.waitForTimeout(600); await page.mouse.click(from.x, from.y); say("and the next one opens", await threadOpen(b)); await shutThread(b);
  }),
  // The panel is over the whole page: the word is selected in it.
  opens("a mouse, narrow", { viewport: { width: 800, height: 900 } }, async (b, say) => {
    for (const [id, words, nth] of [["en", "wonderful", 3], ["zh", "恐龍", 0]]) {
      await pressTimes(b, await letterAt(b, id, words, { nth }), 2); const got = await selects(b);
      await b.page.evaluate(() => getSelection().removeAllRanges()); await pressTimes(b, await letterAt(b, id, words, { nth, ...threadOf }), 2); const own = await selects(b);
      say(`two presses on ${words} select it in the panel`, got !== "" && got === own, [got, own]); await shutThread(b);
    }
  }),
  ...[["desktop", {}], ["phone", ASIDE]].flatMap(([where, size]) => [
    opens(`${where}, the way in`, size, async (b, say) => {
      const { page, $ } = b, held = []; let hold = true;
      await page.route((u) => u.pathname.endsWith("/messages") && u.searchParams.get("thread_root_id") === `eq.${AT.en}`, (r) => { if (hold) held.push(r); else r.fallback(); });
      const press = (at) => size.hasTouch ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y);
      // Looked at in the same turn as the press: nothing is waited for.
      await page.evaluate(() => addEventListener("click", () => { window.atOnce = !document.getElementById("thread").hidden; window.where = document.activeElement.id; }, { once: true }));
      await press(await letterAt(b, "en", "harbour"));
      say("it is open as the press ends, with the keyboard in it", await page.evaluate(() => window.atOnce && window.where === (document.body.classList.contains("side-drawer") || matchMedia("(pointer: coarse)").matches ? "thread-title" : "second-body")), await page.evaluate(() => [window.atOnce, window.where]));
      const first = () => $(`#second-messages [data-id="${AT.en}"] > .text`).evaluate((n) => { const r = n.getBoundingClientRect(), list = document.getElementById("second-messages").getBoundingClientRect(); return r.top >= list.top && r.bottom <= list.bottom && n.textContent.length > 200; });
      say("the message is there before what is under it is read", await until(() => held.length > 0) && await first(), held.length); // the page asks a moment after the press
      say("and stays in sight while that takes long", await until(() => $("#second-messages .wait").isVisible()) && await first());
      await until(() => page.evaluate(() => window.played[0]?.stopped));
      const played = await page.evaluate(() => window.played);
      say("it comes in shortly, by where it is and how clear, and nothing can be scrolled aside", played.length === 1 && played[0].frames.every((f) => Object.keys(f).every((k) => ["opacity", "transform"].includes(k))) && played[0].how.duration >= 150 && played[0].how.duration <= 200 && played[0].wide <= 0, played);
      hold = false; for (const r of held.splice(0)) await r.fallback();
      say("then the answers, once each", await until(async () => await $("#second-messages .msg").count() === 2 && !await $("#second-messages .wait").count()) && await $(`#second-messages [data-id="${AT.en}"]`).count() === 1);
      await page.evaluate(() => addEventListener("click", () => { window.shutNow = document.getElementById("thread").hidden; }, { once: true }));
      await $("#thread-close").click(); say("it closes at once, and plays nothing", await until(() => page.evaluate(() => document.getElementById("thread").hidden)) && await page.evaluate(() => window.played.length === 1));
      // It takes a press while it comes in.
      await until(() => page.evaluate(() => !location.hash.includes("&t="))); if (!size.hasTouch) await page.waitForTimeout(500);
      await press(await letterAt(b, "en", "harbour")); const close = await $("#thread-close").evaluate((n) => { const r = n.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return n.contains(hit); });
      say("what is in it can be pressed while it comes", close);
      await page.reload(); await $(`#second-messages [data-id="${AT.under}"]`).waitFor();
      say("loaded again, it is there and plays nothing", await threadOpen(b) && await page.evaluate(() => window.played.length === 0));
    }),
    opens(`${where}, by a link`, size, async (b, say) => {
      await b.page.goto("about:blank"); await b.page.goto(`${home}#c=${AT.room}&t=${AT.en}`); await b.$(`#second-messages [data-id="${AT.under}"]`).waitFor();
      say("it plays nothing", await threadOpen(b) && await b.page.evaluate(() => window.played.length === 0));
    }),
    opens(`${where}, by a link, answers of two days`, size, async (b, say) => {
      const { page, $, p } = b, link = `#c=${AT.room}&t=${AT.en}`, root = p.tables.messages.find((m) => m.id === AT.en), ago = (s) => new Date(Date.now() - s * 1000).toISOString();
      root.created_at = ago(2 * 86400); p.tables.channels.push({ ...p.tables.channels[0], id: "c-trip", name: "trip" });
      for (let i = 0; i < 40; i++) p.tables.messages.push({ ...root, id: `days${i}`, thread_root_id: AT.en, body: `第 ${i + 1} 則。${"改成早上出發，大家看看可不可以。".repeat(4)}`, created_at: ago(i < 20 ? 93600 - i : 60 - i) });
      // How much was seen, at the most, of a day held at the top of either list.
      await page.addInitScript(() => { window.daySeen = 0; const look = () => { for (const n of document.querySelectorAll(".day.held:not(.under)")) if (n.checkVisibility()) window.daySeen = Math.max(window.daySeen, Number(getComputedStyle(n).opacity)); requestAnimationFrame(look); }; requestAnimationFrame(look); });
      // The newest are of today, unless midnight has passed since the first of them.
      const since = new Date(Date.now() - 60000).getDate(), newest = (text) => text === "今天" || (text === "昨天" && new Date().getDate() !== since);
      const box = $("#second-messages"), hand = async (list, by) => {
        if (size.hasTouch) return list.evaluate((l, by) => { l.dispatchEvent(new Event("touchmove", { bubbles: true })); l.scrollTop += by; }, by);
        const r = await list.boundingBox(); await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2); await page.mouse.wheel(0, by);
      };
      const held = () => box.evaluate((l) => [...l.querySelectorAll(".day.held:not(.under)")].map((n) => [n.textContent, Number(getComputedStyle(n).opacity)])), seen = () => page.evaluate(() => window.daySeen);
      const arrives = async (how) => {
        await $('#second-messages [data-id="days39"]').waitFor(); await atRest(page); await page.waitForTimeout(300);
        const at = await box.evaluate((l) => ({ end: l.scrollHeight - l.scrollTop - l.clientHeight, scrolls: l.scrollHeight > l.clientHeight * 1.5 }));
        say(`${how}: the thread is open at its newest answer, under its link`, await threadOpen(b) && at.scrolls && at.end < 4 && await page.evaluate(() => location.hash) === link, at);
        say(`${how}: the page went there by itself, so no day shows`, await seen() === 0 && (await held()).length === 1, [await seen(), await held()]);
        say(`${how}: nothing is played`, await page.evaluate(() => window.played.length === 0));
        await hand(box, -60);
        say(`${how}: someone scrolls: the day shows`, await until(async () => { const all = await held(); return all.length === 1 && newest(all[0][0]) && all[0][1] === 1; }, 900), await held());
        say(`${how}: and goes again after that`, await until(async () => (await held()).every(([, o]) => o === 0), 3000), await held());
      };
      await page.goto("about:blank"); await page.goto(`${home}${link}`); await arrives("loaded with it");
      const follow = () => page.evaluate((to) => { window.daySeen = 0; window.stayed = true; window.played = []; location.hash = to; }, link);
      await shutThread(b); await hand($("#messages"), -40); await until(() => $("#messages").evaluate((l) => l.matches(".dated"))); await until(() => $("#messages").evaluate((l) => !l.matches(".dated") && ![...l.querySelectorAll(".day")].some((n) => n.getAnimations().length)));
      await follow(); await arrives("followed in its channel");
      await shutThread(b); await goInto(b, "trip"); await atRest(page);
      await follow(); await arrives("followed from another channel");
      say("followed: the page was not loaded again", await page.evaluate(() => window.stayed === true));
    }),
    opens(`${where}, less motion`, { ...size, reducedMotion: "reduce" }, async (b, say) => {
      const at = await letterAt(b, "en", "harbour"); if (size.hasTouch) await b.page.touchscreen.tap(at.x, at.y); else await b.page.mouse.click(at.x, at.y);
      say("it opens, and plays nothing", await threadOpen(b) && await b.page.evaluate(() => window.played.length === 0));
    }),
  ]),
  opens("a finger, twice", ASIDE, async (b, say) => {
    const { page, $ } = b;
    const words = await letterAt(b, "en", "harbour");
    // What comes under the finger: a button of the panel, put there.
    await page.evaluate(([x, y]) => { const n = document.getElementById("thread-close"); n.style.cssText = `position:fixed;z-index:99;left:${x - 22}px;top:${y - 22}px`; }, [words.x, words.y]);
    await Promise.all([1, 2].map(() => page.touchscreen.tap(words.x, words.y))); say("the second presses nothing of the panel, and selects nothing", await threadOpen(b) && await selects(b) === "", await selects(b));
    await page.waitForTimeout(500); await page.touchscreen.tap(words.x, words.y); say("a later one does", await until(async () => !await threadOpen(b)));
    await until(() => page.evaluate(() => !location.hash.includes("&t=")));
    await page.evaluate(() => { document.getElementById("thread-close").style.cssText = ""; document.activeElement.blur(); });
    const far = await letterAt(b, "en", "islands"); await page.touchscreen.tap(far.x, far.y); const open = await threadOpen(b); await $("#thread-close").press("Enter"); say("and a key right after it does", open && await until(async () => !await threadOpen(b)), open);
  }),
]);

// The side bar: two small +, and the channels and the bots each scrolling by themselves under headings that stay.
const HEADS = ["channels-fold", "new-open", "bots-fold", "add-open"];
// What is where in the side bar; null for what is not there.
const sideNow = (page) => page.evaluate((heads) => {
  const get = (id) => document.getElementById(id), rect = (n) => n && n.getBoundingClientRect().toJSON(), bar = rect(get("sidebar")), side = get("side-scroll");
  const hits = (n, r) => n.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  const inside = (r, o) => r.top >= o.top - 1 && r.bottom <= o.bottom + 1;
  const box = (id) => {
    const n = get(`${id}-rows`), rows = [...get(id).children], last = rows.at(-1), r = rect(n);
    return n && { ...r, top0: n.scrollTop, high: n.scrollHeight, room: n.clientHeight, over: getComputedStyle(n).overflowY, content: get(id).offsetHeight,
      all: rows.every((li) => inside(rect(li), r)), last: !!last && inside(rect(last), r) && hits(last, rect(last)), lastBottom: rect(last)?.bottom };
  };
  return { channels: box("channels"), bots: box("bots"), side: { ...rect(side), high: side.scrollHeight, room: side.clientHeight },
    heads: heads.map((id) => { const n = get(id), r = rect(n); return { id, x: r?.x, y: r?.y, top: r?.top, bottom: r?.bottom, shown: !!n && inside(r, bar) && r.bottom <= innerHeight && hits(n, r) }; }) };
}, HEADS);
// Turns the wheel over one of the two lists, to its end. Where there is no wheel, sets where it is scrolled to.
async function toEnd(page, id) {
  const at = await page.evaluate((id) => { const r = (document.getElementById(`${id}-rows`) ?? document.getElementById("side-scroll")).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, id);
  try { await page.mouse.move(at.x, at.y); await page.mouse.wheel(0, 20000); }
  catch { await page.evaluate((id) => { const n = document.getElementById(`${id}-rows`); if (n && /auto|scroll/.test(getComputedStyle(n).overflowY)) n.scrollTop = n.scrollHeight; }, id); }
  await until(() => page.evaluate((id) => { const n = document.getElementById(`${id}-rows`); return n && n.scrollTop > n.scrollHeight - n.clientHeight - .5; }, id), 2000); // all the way: WebKit glides there, and 1px before the end the last row is not all in sight
}
async function sideBar(b, where) {
  const { page, $, p } = b, phone = where === "phone";
  const channel = p.tables.channels[0], bot = p.tables.agents[1];
  const some = (n, of, make) => [...of, ...Array.from({ length: Math.max(0, n - of.length) }, (_, i) => make(i))];
  const few = { channels: [...p.tables.channels], agents: [...p.tables.agents] };
  const many = { channels: some(40, few.channels, (i) => ({ ...channel, id: `c-${i}`, name: `area-${i}` })), agents: some(30, few.agents, (i) => ({ ...bot, id: `x${i}`, handle: `extra${i}`, display_name: `Extra ${i}` })) };
  const show = async (channels, agents) => {
    Object.assign(p.tables, { channels: [...channels], agents: [...agents] });
    await enter(b);
    await until(async () => await $("#channels li").count() === channels.length && await $("#bots li.bot").count() === agents.length);
    if (!phone) return;
    await $("#menu").click();
    await until(() => $("#sidebar").evaluate((n) => n.getBoundingClientRect().x === 0 && getComputedStyle(n).visibility === "visible"));
  };
  const say = (what, ok, detail) => check(`side bar, ${where}: ${what}`, ok, detail);
  const fitsAll = (s) => !!s && s.high <= s.room + 1 && s.all && s.height - s.content <= 20;
  const still = (side) => side.high <= side.room + 1;

  await show(few.channels, few.agents);
  const plus = await page.evaluate(() => ["new-open", "add-open"].map((id) => {
    const n = document.getElementById(id), r = n.getBoundingClientRect();
    const text = [n, ...n.querySelectorAll("*")].filter((x) => [...x.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) && x.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && x.offsetWidth > 2 && x.offsetHeight > 2 && parseFloat(getComputedStyle(x).fontSize) > 0);
    return { id, wide: r.width, high: r.height, text: text.map((x) => x.textContent.trim()), label: n.getAttribute("aria-label"), title: n.title };
  }));
  say("each + looks 24 to 28 square", plus.every((x) => x.wide >= 23.5 && x.wide <= 28.5 && x.high >= 23.5 && x.high <= 28.5), plus);
  say("each + shows no words, and has a name and a tooltip", plus.every((x) => !x.text.length && x.label && x.title), plus);
  const pressed = (await reaches(page, "#side-scroll")).filter((x) => x.name === "#new-open" || x.name === "#add-open");
  say("each + takes a press 44 by 44", pressed.length === 2 && pressed.every((x) => Math.min(x.wide, x.high) >= 43.5), pressed);
  await page.evaluate(() => { document.getElementById("side-scroll").scrollTop = 0; });
  let s = await sideNow(page);
  const under = (s) => s.heads[2].top - (s.channels?.lastBottom ?? NaN);
  say("little of both: neither scrolls, the bots come right under the channels", fitsAll(s.channels) && fitsAll(s.bots) && still(s.side) && under(s) >= -1 && under(s) <= 20, { under: under(s), ...s });

  await show(many.channels, many.agents);
  const seen = await page.evaluate(() => { const r = document.querySelector("#channels .active").getBoundingClientRect(), v = document.getElementById("channels-rows")?.getBoundingClientRect(); return { row: [r.top, r.bottom], view: v && [v.top, v.bottom], ok: !!v && r.top >= v.top - 1 && r.bottom <= v.bottom + 1 }; });
  say("much of both: the open channel, the last of them, is in sight from the start", seen.ok, seen);
  await page.evaluate(() => { const n = document.getElementById("channels-rows"); if (n) n.scrollTop = 0; });
  s = await sideNow(page);
  const { channels: c, bots: a } = s;
  say("much of both: each list scrolls, the side bar does not", !!c && !!a && c.high > c.room && a.high > a.room && /auto|scroll/.test(c.over) && /auto|scroll/.test(a.over) && still(s.side), s);
  say("much of both: the two are about as high, but for a row or so", !!c && !!a && c.height >= 88 && Math.abs(c.height - a.height) <= 88, { channels: c?.height, bots: a?.height });
  const stayed = (t) => t.heads.every((h, i) => h.shown && Math.abs(h.x - s.heads[i].x) < 1 && Math.abs(h.y - s.heads[i].y) < 1);
  say("much of both: the headings and each + are in sight", s.heads.every((h) => h.shown), s.heads);
  for (const [id, other] of [["channels", "bots"], ["bots", "channels"]]) {
    const before = await sideNow(page);
    await toEnd(page, id);
    const t = await sideNow(page);
    say(`scrolling the ${id} to the end shows the last one, and the ${other} stay where they were`, !!t[id] && t[id].top0 > 0 && t[id].last && t[other]?.top0 === before[other]?.top0, { before, after: t });
    say(`scrolling the ${id} moves no heading and no +`, stayed(t), { before: s.heads, after: t.heads });
  }

  const kept = await page.evaluate(() => { const n = document.getElementById("bots-rows"); if (!n) return null; n.scrollTop = 150; return n.scrollTop; });
  p.tables.agents.push({ ...bot, id: "fresh", handle: "fresh", display_name: "Fresh" });
  for (const x of p.sockets) for (const { topic, ids } of x.joined) if (ids.agents) x.send({ topic, ref: null, event: "postgres_changes", payload: { ids: [ids.agents], data: { type: "INSERT", schema: "public", table: "agents", commit_timestamp: iso(), columns: [{ name: "id", type: "text" }], record: { id: "fresh" }, errors: null } } });
  const drawn = await until(() => $("#bots li.bot", { hasText: "Fresh" }).count());
  const now = await page.evaluate(() => document.getElementById("bots-rows")?.scrollTop ?? null);
  say("drawn anew, the bots stay scrolled where they were", !!drawn && kept > 0 && Math.abs(now - kept) <= 1, { drawn, before: kept, after: now });

  for (const [much, little, channels, agents] of [["channels", "bots", many.channels, few.agents], ["bots", "channels", few.channels, many.agents]]) {
    await show(channels, agents);
    const t = await sideNow(page), big = t[much], small = t[little];
    say(`many ${much}, few ${little}: the few are all there, with no room left empty`, fitsAll(small) && still(t.side), t);
    // Under the few channels, or under the box that the many channels fill.
    const gap = t.heads[2].top - (much === "bots" ? t.channels?.lastBottom : t.channels?.bottom);
    const left = t.side.bottom - (t.bots?.bottom ?? NaN);
    say(`many ${much}, few ${little}: the many scroll and take the rest of the side bar`, !!big && big.high > big.room && gap >= -1 && gap <= 20 && left >= -1 && left <= 20 && t.heads.every((h) => h.shown), { gap, left, ...t });
  }

  // On a low screen both lists still show several rows: nothing else in the side bar takes their height.
  const { width, height } = page.viewportSize();
  const rows = () => page.evaluate(() => Object.fromEntries(["channels", "bots"].map((id) => {
    const v = document.getElementById(`${id}-rows`).getBoundingClientRect();
    return [id, [...document.querySelectorAll(`#${id} > li`)].filter((li) => { const r = li.getBoundingClientRect(); return r.top >= v.top - 1 && r.bottom <= v.bottom + 1 && li.contains(document.elementFromPoint(r.x + r.width / 2, r.bottom - 6)); }).length];
  })));
  await show(many.channels, many.agents);
  for (const [high, least] of [[720, 4], [600, 3]]) {
    await page.setViewportSize({ width, height: high });
    await page.evaluate(() => { for (const id of ["channels-rows", "bots-rows", "side-scroll"]) document.getElementById(id).scrollTop = 0; });
    const n = await rows(), t = await sideNow(page);
    say(`${high} high: ${least} channels and ${least} bots or more are in sight, with the headings`, n.channels >= least && n.bots >= least && t.heads.every((h) => h.shown), { ...n, heads: t.heads });
  }

  // A real wheel, or a real finger, over each part: the tests above would also pass where neither did anything.
  // On a screen too low for all of it, the whole side bar scrolls, also from the rows and headings between the lists.
  const cdp = phone && engine === "chromium" ? await page.context().newCDPSession(page) : null;
  const roll = async (id, by) => {
    // Drawn where it was scrolled to, WebKit goes by that; and the glide of the wheel before this one is over.
    await until(async () => {
      const was = JSON.stringify(await tops());
      await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
      return JSON.stringify(await tops()) === was;
    }, 2000);
    const at = await $(`#${id}`).evaluate((n) => { const r = n.getBoundingClientRect(), foot = document.getElementById("side-foot").getBoundingClientRect().top, top = Math.max(r.top, 0), end = Math.min(r.bottom, foot); return { x: r.x + r.width / 2, y: (top + end) / 2, seen: end - top > 8 }; });
    if (!at.seen) return false;
    if (cdp) {
      const touch = (type, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: at.x, y }] });
      await touch("touchStart", at.y);
      for (let i = 1; i <= 8; i++) { await touch("touchMove", at.y - by * i / 8); await page.waitForTimeout(16); }
      await touch("touchEnd");
    } else { await page.mouse.move(at.x, at.y); await page.mouse.wheel(0, by); }
    return true;
  };
  const tops = () => page.evaluate(() => Object.fromEntries(["sidebar", "side-scroll", "channels-rows", "bots-rows"].map((id) => [id, document.getElementById(id).scrollTop])));
  const rest = () => page.evaluate(() => { for (const id of ["sidebar", "side-scroll", "channels-rows", "bots-rows"]) document.getElementById(id).scrollTop = 0; });
  const moves = async (over, what) => { const was = (await tops())[what], there = await roll(over, 60); return there && !!await until(async () => (await tops())[what] > was + 5, 2000); };
  if (!phone || cdp) for (const high of [height, 600, 480, 300]) {
    const at = `${phone ? "a finger" : "the wheel"}, ${high} high`;
    await page.setViewportSize({ width, height: high });
    await rest();
    await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))); // the rows are fitted in the frame after it
    const size = await page.evaluate(() => { const n = document.getElementById("sidebar"); return { low: n.scrollHeight > n.clientHeight + 1, side: document.getElementById("side-scroll").scrollHeight - document.getElementById("side-scroll").clientHeight }; });
    say(`${at}: it moves the channels`, await moves("channels-rows", "channels-rows"), await tops());
    if (size.low) {
      await rest();
      say(`${at}: from a heading it moves the whole side bar`, await moves("channels-fold", "sidebar"), await tops());
    }
    await $("#bots-rows").evaluate((n) => n.scrollIntoView({ block: "nearest" }));
    say(`${at}: it moves the bots`, await moves("bots-rows", "bots-rows"), { size, ...await tops() });
    say(`${at}: no list is cut off by the part around it`, size.side <= 1, size);
    await $("#sidebar").evaluate((n) => { n.scrollTop = n.scrollHeight; });
    say(`${at}: at its end, the last list ends above the account, which is in sight`, await page.evaluate((id) => { const foot = document.getElementById("side-foot").getBoundingClientRect(), r = document.getElementById(id).getBoundingClientRect(); return r.bottom <= foot.top + 1 && foot.bottom <= innerHeight + 1; }, "bots-rows"));
  }
  await page.setViewportSize({ width, height });
}
await Promise.all([part("side bar, desktop", {}, (b) => sideBar(b, "desktop")), part("side bar, phone", PHONE, (b) => sideBar(b, "phone"))]);

// The foot of the side bar: who is signed in, with a small menu over it, and the gear beside it.
const LONG_NAME = "名字很長很長很長很長很長很長很長很長的人 With Quite A Long Name", LONG_MAIL = "a.person-with-a-very-long-address.for-the-sidebar@mail.department.long-company-name.example.com";
const mailed = (email) => ({ answers: (p, req) => new URL(req.url()).pathname === "/auth/v1/user" ? [200, { ...user, email }] : answer(p, req) });
async function footOf(b, { name, email }) { // with this name and this address
  const { page, $, p } = b;
  p.tables.workspace_members[0].display_name = name;
  await page.addInitScript(([key, email]) => { if (!location.protocol.startsWith("http")) return; const kept = JSON.parse(localStorage.getItem(key) ?? "null"); if (kept) { kept.user.email = email; localStorage.setItem(key, JSON.stringify(kept)); } }, [`sb-${new URL(SUPABASE_URL).host.split(".")[0]}-auth-token`, email]);
  await enter(b);
  await $(name ? "#me-name:not(.none)" : "#me-name.none").waitFor({ state: "attached" });
}
// With the drawer open where the side bar is one, and at rest.
async function sideOpen({ page, $ }) {
  if (await $("body.side-drawer:not(.menu-open)").count()) await $("#menu").click();
  await until(() => $("#sidebar").evaluate((n) => n.getBoundingClientRect().x === 0 && getComputedStyle(n).visibility === "visible"));
}
const drawerOpen = ({ page }) => page.evaluate(() => document.body.classList.contains("menu-open"));
const inMenu = ({ page }) => page.evaluate(() => ({ open: !!document.getElementById("account-menu")?.checkVisibility(), said: document.getElementById("me").getAttribute("aria-expanded"), at: document.activeElement.id || document.activeElement.localName, inside: !!document.activeElement.closest("#account-menu"), lang: document.documentElement.lang }));
const isShut = async (b) => { const s = await inMenu(b); return !s.open && s.said === "false"; };
// null for what is not there.
const footNow = ({ page }) => page.evaluate(() => {
  const get = (id) => document.getElementById(id), rect = (id) => { const n = get(id); if (!n?.checkVisibility()) return null; const { left, right, top, bottom, width, height } = n.getBoundingClientRect(); return { left, right, top, bottom, width, height }; };
  const hits = (n) => { const r = n.getBoundingClientRect(); return n.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); };
  const line = (id) => { const n = get(id); return n && { cut: n.scrollWidth > n.clientWidth, dots: getComputedStyle(n).textOverflow === "ellipsis", right: n.getBoundingClientRect().right, lines: n.getBoundingClientRect().height / parseFloat(getComputedStyle(n).lineHeight) }; };
  const menu = get("account-menu"), mail = get("account-mail"), range = document.createRange();
  if (mail) range.selectNodeContents(mail);
  const boxes = [...range.getClientRects()], around = menu?.getBoundingClientRect();
  return { wide: innerWidth, high: innerHeight, page: document.documentElement.scrollWidth, side: rect("sidebar"), foot: rect("side-foot"), me: rect("me"), gear: rect("set-open"), menu: rect("account-menu"),
    name: line("me-name"), line: line("me-line"), hit: { me: hits(get("me")), gear: !!get("set-open") && hits(get("set-open")) },
    items: menu ? [...menu.querySelectorAll("select, button")].filter((n) => n.checkVisibility()).map((n) => { const r = n.getBoundingClientRect(); return { id: n.id || n.localName, top: r.top, bottom: r.bottom, width: r.width, height: r.height, seen: hits(n) }; }) : [],
    mail: mail && { says: mail.textContent, seen: boxes.length > 0 && boxes.every((r) => r.left >= around.left && r.right <= around.right && r.top >= around.top && r.bottom <= around.bottom) && mail.scrollWidth <= mail.clientWidth && mail.scrollHeight <= mail.clientHeight + 1 } };
});
// Above the button, all of it on the screen.
const lies = (s) => !!s.menu && s.menu.left >= 0 && s.menu.top >= 0 && s.menu.right <= s.wide && s.menu.bottom <= s.me.top + .5 && s.page <= s.wide;
const SCREENS = { phone: [[360, 640], [390, 844], [667, 375]], desktop: [[1280, 720]] };
const accountMenu = (size, options) => part(`account menu, ${size}`, { ...options, viewport: { width: SCREENS[size][0][0], height: SCREENS[size][0][1] }, ...mailed(LONG_MAIL) }, async (b) => {
  const { page, $, p } = b, phone = size === "phone", least = phone ? 43.5 : 24;
  const say = (what, ok, detail) => check(`account menu, ${size}: ${what}`, ok, detail);
  const again = async (name) => { p.tables.workspace_members[0].display_name = name; await page.reload(); await $("#messages .msg").first().waitFor(); await page.waitForLoadState("networkidle"); await sideOpen(b); };
  await footOf(b, { name: "Ann", email: LONG_MAIL }); await sideOpen(b);
  const plain = await footNow(b);
  await again(LONG_NAME);
  for (const [code, menu, settings, out] of [["zh-Hant", "帳號選單", "設定", "登出這台裝置"], ["en", "Account menu", "Settings", "Sign out on this device"]]) {
    await speak(page, code);
    const button = (name, exact) => $("#side-foot").getByRole("button", { name, exact });
    say(`${code}: a screen reader hears two buttons, “${menu}” and “${settings}”`, await $("#side-foot").getByRole("button").count() === 2 && await button(menu, false).count() === 1 && await button(settings, true).count() === 1 && await $("#me").getAttribute("aria-haspopup") === "dialog", await $("#side-foot").innerHTML());
    for (const [width, height] of SCREENS[size]) {
      const at = `${code}, ${width}x${height}`;
      await page.setViewportSize({ width, height }); await sideOpen(b);
      let s = await footNow(b);
      say(`${at}: the two are side by side, neither on the other, and high enough`, !!s.gear && s.me.right <= s.gear.left + .5 && s.gear.right <= s.side.right && s.me.top < s.gear.bottom && s.gear.top < s.me.bottom && s.me.bottom <= s.high && s.hit.me && s.hit.gear && [s.me, s.gear].every((r) => r.height >= 43.5 && r.width >= 43.5), s);
      say(`${at}: a long name and a long address end in dots, one line each, and take nothing of the gear`, [s.name, s.line].every((x) => x?.cut && x.dots && x.lines < 1.6 && x.right <= s.gear?.left) && Math.abs(s.foot.height - plain.foot.height) <= 1 && s.side.width <= s.wide && s.page <= s.wide, s);
      await $("#me").click();
      say(`${at}: it opens the menu and not the settings`, await until(async () => { const now = await inMenu(b); return now.open && now.said === "true"; }, 2000) && !await $("#settings-sheet").isVisible() && await $("#account-menu").getByRole("button", { name: out }).count() === 1, await inMenu(b));
      s = await footNow(b);
      say(`${at}: it lies above the button, all of it on the screen`, lies(s) && s.hit.me, s);
      say(`${at}: what can be pressed in it is in sight and high enough`, s.items.length === 2 && s.items.every((x) => x.seen && x.height >= least), s.items);
      const [lang, leave] = s.items;
      say(`${at}: signing out keeps its distance from the language`, leave.top - lang.bottom >= 12, s.items);
      say(`${at}: the whole address can be read there`, s.mail?.says === LONG_MAIL && s.mail.seen, s);
      await shot(b, `account-${size}-${code}-${width}`);
      await $("#me").click();
      say(`${at}: the same button closes it${phone ? ", the drawer stays" : ""}`, await until(() => isShut(b), 2000) && (!phone || await drawerOpen(b)), await inMenu(b));
    }
  }
  await speak(page, "zh-Hant");

  // Turned while it is open, it stays, at its new place.
  if (phone) {
    await $("#me").click();
    for (const [width, height] of [[360, 640], [667, 375], [390, 844]]) {
      await page.setViewportSize({ width, height });
      say(`turned to ${width}x${height} it stays open, in its place`, await until(async () => lies(await footNow(b)), 2000) && (await inMenu(b)).open, await footNow(b));
    }
    await page.keyboard.press("Escape");
  }
  // So little room that it has to scroll: it keeps its top on the screen, and a redraw where it was scrolled to.
  else {
    await page.setViewportSize({ width: 320, height: 256 }); await $("body.side-drawer").waitFor(); await sideOpen(b); await $("#me").click();
    const box = () => $("#account-menu").evaluate((n) => ({ top: n.getBoundingClientRect().top, at: n.scrollTop, more: n.scrollHeight - n.clientHeight }));
    await $("#account-menu").evaluate((n) => { n.scrollTop = 999; });
    const was = await box();
    say("with little room it scrolls, and its top stays on the screen", was.more > 20 && was.at > 20 && was.top >= 0, was);
    await $("#account-lang").evaluate((n) => { n.value = "en"; n.dispatchEvent(new Event("change", { bubbles: true })); });
    const now = await box();
    say("drawn again it is still scrolled as far", now.at > 20 && now.top >= 0, { was, now });
    await speak(page, "zh-Hant"); await page.keyboard.press("Escape"); await $("#me").click();
    say("opened again it starts at the top", (await box()).at === 0, await box());
    await page.keyboard.press("Escape"); await page.setViewportSize({ width: 1280, height: 720 }); await $("body:not(.side-drawer)").waitFor();
  }
  // The notch and the bar at the bottom, which only Chromium can pretend to have.
  if (phone && engine === "chromium") {
    const cdp = await page.context().newCDPSession(page), insets = (all) => cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: all });
    for (const [width, height, at] of [[390, 844, { top: 47, bottom: 34 }], [667, 375, { left: 47, right: 47, bottom: 21 }]]) {
      await insets(at); await page.setViewportSize({ width, height }); await sideOpen(b); await $("#me").click();
      const s = await footNow(b), { left = 0, right = 0, top = 0, bottom = 0 } = at;
      say(`${width}x${height} with a notch: neither the menu nor the two buttons are under it, nor under the bar at the bottom`, lies(s) && s.menu.top >= top && s.menu.left >= left && s.menu.right <= width - right && s.me.left >= left && s.me.bottom <= height - bottom && s.gear.bottom <= height - bottom && s.items.every((x) => x.seen), s);
      await shot(b, `account-notch-${width}`);
      await page.keyboard.press("Escape");
    }
    await insets({}); await page.setViewportSize({ width: 390, height: 844 }); await sideOpen(b);
  }

  // The language: at once, and the menu stays where it can be seen.
  await $("#me").click();
  for (const code of ["en", "zh-Hant", ""]) {
    await $("#account-lang").selectOption(code);
    const s = await footNow(b), now = await inMenu(b), all = await $("[data-lang]").evaluateAll((all) => all.map((n) => n.value));
    say(`picking the language “${code}” there holds at once, the menu stays, and the settings say the same`, now.open && now.lang === (code || "zh-Hant") && lies(s) && all.length >= 2 && all.every((x) => x === code), { now, all, s });
  }
  await page.keyboard.press("Escape");
  say("Esc closes it, with the focus back on the button", await isShut(b) && (await inMenu(b)).at === "me" && (!phone || await drawerOpen(b)), await inMenu(b));
  await $("#me").click();
  if (phone) {
    const aside = async () => { const { width, height } = page.viewportSize(), side = await $("#sidebar").boundingBox(); await page.mouse.click((side.x + side.width + width) / 2, height / 2); };
    await aside();
    say("a press beside the drawer closes only the menu, with the focus back on the button", await until(() => isShut(b), 2000) && await drawerOpen(b) && (await inMenu(b)).at === "me", await inMenu(b));
    await aside();
    say("the next one closes the drawer", await until(async () => !await drawerOpen(b), 2000));
    await sideOpen(b); await $("#me").click();
    await $("#channels .active").click();
    say("a press on a channel closes it", await until(() => isShut(b), 2000), await inMenu(b));
  } else {
    await $("#channel-head").click({ position: { x: 300, y: 4 } });
    say("a press elsewhere closes it, with the focus back on the button", await until(() => isShut(b), 2000) && (await inMenu(b)).at === "me", await inMenu(b));
    await $("#me").click(); await $("#body").click();
    say("a press in the text box closes it, and the text box has the focus", await until(() => isShut(b), 2000) && (await inMenu(b)).at === "body", await inMenu(b));
    await $("#me").click(); await page.keyboard.press("ControlOrMeta+k"); await $("#search-sheet").waitFor();
    say("the search, opened with the keyboard, closes it", await isShut(b), await inMenu(b));
    await $("#search-close").click();
  }
  await sideOpen(b); await $("#me").click(); await $("#set-open").click(); await $("#settings-sheet").waitFor();
  say("the gear opens the settings, and closes the menu", await isShut(b), await inMenu(b));
  await $("#settings-sheet .sheet-close:visible").click();

  // Without a name it leads to where one is written.
  await again(null); await $("#me-name.none").waitFor({ state: "attached" });
  say("without a name the button says to set one", (await $("#me-name").innerText()) === "設定你的名字", await $("#me").innerText());
  await $("#me").click();
  const s = await footNow(b);
  say("without a name: a line of the menu says so too, high enough", lies(s) && s.items.length === 3 && s.items[0].id === "account-set-name" && s.items.every((x) => x.seen && x.height >= least) && !await $("#account-name").isVisible(), s);
  await $("#account-set-name").click(); await $("#me-input").waitFor();
  say("and leads to the field for it", await isShut(b) && await until(async () => (await inMenu(b)).at === "me-input", 2000), await inMenu(b));
});
// The menu under the workspace's name: where it lies, what tells the workspaces apart, and a press beside it.
const ALIKE = "二〇二六年秋季台灣東部自行車環島與山屋住宿規劃小組第";
for (const [size, options] of [["desktop", { viewport: { width: 1280, height: 720 } }], ["phone", { ...PHONE, viewport: { width: 390, height: 844 } }]]) await part(`workspace menu, ${size}`, options, async (b) => {
  const { page, $, p } = b, phone = size === "phone", say = (what, ok, detail) => check(`workspace menu, ${size}: ${what}`, ok, detail), open = () => $("#ws-menu").isVisible();
  const five = fiveOf(5); p.rpc.my_workspaces = five;
  await enter(b); await sideOpen(b);
  const seen = () => page.evaluate(() => {
    const box = document.getElementById("ws-menu"), r = box.getBoundingClientRect(), name = document.getElementById("ws-name").getBoundingClientRect();
    return { box: [r.left, r.top, r.right, r.bottom].map(Math.round), inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, under: r.top >= name.bottom, sideways: box.scrollWidth > box.clientWidth || document.documentElement.scrollWidth > innerWidth, scrolls: box.scrollHeight > box.clientHeight, top: box.scrollTop,
      rows: [...box.querySelectorAll("button")].map((n) => ({ key: n.dataset.key, high: n.offsetHeight, name: n.querySelector("b").textContent, cut: [...n.querySelectorAll("b, small")].some((x) => { const at = x.getBoundingClientRect(), own = n.getBoundingClientRect(); return at.left < own.left || at.right > own.right || at.bottom > own.bottom || getComputedStyle(x).textOverflow === "ellipsis" || x.scrollWidth > x.clientWidth; }), check: getComputedStyle(n.querySelector(".i")).visibility })), at: document.activeElement.dataset.key || document.activeElement.id || document.activeElement.outerHTML.slice(0, 80) };
  });
  const lies = (s) => s.inside && s.under && !s.sideways && s.rows.every((x) => x.high >= 44 && !x.cut);
  await $("#ws-name").click();
  let s = await seen();
  say("under the name, inside the screen, each line 44 high or more, the new one last", lies(s) && s.rows.map((x) => x.key).join() === `${WS},ws2,ws3,ws4,ws5,settings,add`, s);
  say("only the open one has a mark that shows, and the focus", s.rows.slice(0, 5).map((x) => x.check).join() === "visible,hidden,hidden,hidden,hidden" && s.at === WS, s);
  await shot(b, `workspaces-${size}`);
  // Beside it: only the menu goes. On a phone that is the shade over the page, and the drawer stays.
  if (phone) await page.mouse.click(380, 600); else await page.mouse.click(700, 30);
  say("a press beside it closes it, with the focus on the name", await until(async () => !await open(), 2000) && (await seen()).at === "ws-name" && (!phone || await drawerOpen(b)), await seen());
  // Names of 80 that are alike but for the end, one without a space, and more of them than fit.
  five.workspaces = [{ ...five.workspaces[0], name: `${ALIKE}一梯次` }, ...["二", "三"].map((n, i) => ({ ...five.workspaces[1], id: `l${i}`, name: `${ALIKE.repeat(3).slice(0, 76)}${n}梯次` })), { ...five.workspaces[1], id: "l2", name: "W".repeat(80) }, ...Array.from({ length: 12 }, (_, i) => ({ ...five.workspaces[3], id: `m${i}`, name: `第 ${i + 1} 個` }))];
  await $("#ws-name").click(); await $("#ws-menu [data-key=l1]").waitFor(); s = await seen();
  say("long names are written out, so those that end differently can be told apart, and many scroll", lies(s) && s.scrolls && new Set(s.rows.map((x) => x.name)).size === s.rows.length, s);
  await shot(b, `workspaces-long-${size}`);
  await page.keyboard.press("End"); s = await seen();
  say("... down to the last one, with the focus in sight", s.at === "add" && s.top > 0 && await $("#ws-menu [data-key=add]").evaluate((n) => n.getBoundingClientRect().bottom <= n.parentElement.getBoundingClientRect().bottom), s);
  for (const [width, height] of phone ? [[320, 568], [667, 375]] : [[1280, 400]]) {
    await page.setViewportSize({ width, height }); await page.waitForTimeout(300); s = await seen();
    say(`${width} by ${height}: it stays inside the screen`, lies(s) && await open(), s);
  }
  await page.setViewportSize(options.viewport); await page.keyboard.press("Escape");
  say("Esc closes it, and only it", !await open() && (await seen()).at === "ws-name" && (!phone || await drawerOpen(b)), await seen());
  // The keyboard alone: open it, go to the last line, make one.
  await page.keyboard.press("Enter"); await until(open, 2000); await page.keyboard.press("ArrowUp"); s = await seen(); await page.keyboard.press("Enter"); await $("#ws-new-sheet").waitFor();
  const font = await $("#ws-new-name").evaluate((n) => ({ size: parseFloat(getComputedStyle(n).fontSize), at: document.activeElement === n, wide: document.documentElement.scrollWidth <= innerWidth }));
  say("the arrow up goes to the last line, which opens the form with the name focused, in letters of 16 or more", s.at === "add" && font.at && font.size >= 16 && font.wide, [s.at, font]);
  await page.keyboard.press("Escape");
  say("Esc closes the form, with the focus back on the name", await until(async () => (await seen()).at === "ws-name", 2000) && !await $("#ws-new-sheet").isVisible(), await seen());
  // Left for another one: the hub is told what was looked at. The page is on its way out by then, and context.route doesn't see
  // that request, so the page notes it: it has to go out at once, and to outlive the page.
  p.tables.workspaces = [{ id: WS, name: "我的工作區", owner_id: U }, { id: "l1", name: "旅行計畫", owner_id: U }];
  await page.evaluate(() => { const real = window.fetch; window.fetch = (to, how) => { if (document.hidden && how?.keepalive && String(to).endsWith("/rpc/workspace_seen")) localStorage.setItem("test.left", how.body); return real(to, how); }; });
  await $("#ws-name").click(); await $("#ws-menu [data-key=l1]").click();
  say("another one pressed: it opens", await until(async () => await $("#app").isVisible() && await $("#ws-name").textContent() === "旅行計畫", 8000), await $("#ws-name").textContent());
  const left = await page.evaluate(() => localStorage.getItem("test.left"));
  say("... and the one that was left counts as looked at up to then", left === JSON.stringify({ p_workspace_id: WS }), left);
});
// The settings in three groups, and from the page of the name to the menu of the workspaces.
for (const [size, options] of [["desktop", { viewport: { width: 1280, height: 720 } }], ["phone", { ...PHONE, viewport: { width: 390, height: 844 } }]]) await part(`settings groups, ${size}`, options, async (b) => {
  const { page, $, p } = b, phone = size === "phone", say = (what, ok, detail) => check(`settings groups, ${size}: ${what}`, ok, detail);
  p.rpc.my_workspaces = fiveOf(5);
  await enter(b); await sideOpen(b);
  await $("#set-open").click(); await $("#set-nav").waitFor();
  const titles = () => $("#set-nav h3").evaluateAll((all) => all.filter((n) => n.checkVisibility()).map((n) => n.textContent));
  say("each group has its title", (await titles()).join() === "個人與這台裝置,這個工作區,說明", await titles());
  await shot(b, `settings-${size}`);
  await page.evaluate(() => { document.getElementById("help-open").hidden = true; });
  say("a group with nothing in it has no title", (await titles()).join() === "個人與這台裝置,這個工作區", await titles());
  await page.evaluate(() => { document.getElementById("help-open").hidden = false; });
  await $("#ws-open").click(); const go = $("#ws-body .to-spaces"); await go.waitFor();
  const high = await go.evaluate((n) => n.offsetHeight);
  say("the page of the name has the button, 44 high or more", high >= 44, high);
  await shot(b, `settings-ws-${size}`);
  await go.click(); await $("#ws-menu .news").first().waitFor();
  await page.waitForTimeout(400); // the drawer slides in
  const at = await page.evaluate(() => { const r = document.getElementById("ws-menu").getBoundingClientRect(), name = document.getElementById("ws-name").getBoundingClientRect(); return { settings: document.getElementById("settings-sheet").open, focus: document.getElementById("ws-menu").contains(document.activeElement), inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, under: r.top >= name.bottom, off: Math.round(r.left - name.left), drawer: document.body.classList.contains("menu-open") }; });
  say("it closes the settings and opens the menu under the name, with the focus in it", !at.settings && at.focus && at.inside && at.under && Math.abs(at.off) <= 8 && at.drawer === phone, at);
  await shot(b, `settings-menu-${size}`);
  // With the side put away, from the search panel: the button has to bring the side back.
  await page.keyboard.press("Escape"); await $("#menu-close").click();
  await $("#search-open").click(); await $("#search-text").fill("工作區名稱"); await $("#hit-f-ws").click();
  await $("#ws-body .to-spaces").click(); await $("#ws-menu .news").first().waitFor();
  await page.waitForTimeout(400);
  const back = await page.evaluate(() => { const m = document.getElementById("ws-menu"), r = m.getBoundingClientRect(), side = document.getElementById("sidebar"); return { focus: m.contains(document.activeElement), side: side.getBoundingClientRect().x === 0 && getComputedStyle(side).visibility === "visible", inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight }; });
  say("with the side put away, it comes back with the menu and the focus", back.focus && back.side && back.inside, back);
});
// Only the keyboard, also in the drawer.
const accountKeys = (size, options) => part(`account menu, the keyboard, ${size}`, options, async (b) => {
  const { page, $ } = b, phone = size === "phone", key = async (...all) => { for (const k of all) await page.keyboard.press(k); };
  const say = (what, ok, detail) => check(`account menu, the keyboard, ${size}: ${what}`, ok, detail);
  await enter(b); await sideOpen(b);
  const start = async () => { await $("#me").focus(); await key("Enter"); await until(async () => (await inMenu(b)).inside, 2000); };
  await start();
  let now = await inMenu(b);
  say("Enter opens it, with the focus in it but on no line yet", now.open && now.said === "true" && now.at === "account-menu", now); // on the list of languages, a phone may open that by itself
  // Without :open the page can't tell a list that is open from one that is shut, and leaves the arrows to it.
  const tells = await page.evaluate(() => CSS.supports("selector(:open)")), picked = () => $("#account-lang").inputValue(), was = await picked();
  const [lang, out] = ["account-lang", "signout"], went = [];
  for (const k of tells ? ["ArrowDown", "ArrowDown", "ArrowUp", "End", "Home", "ArrowUp", "ArrowDown"] : ["ArrowDown", "End", "ArrowUp"]) { await key(k); went.push((await inMenu(b)).at); }
  say("the arrows, Home and End go from line to line and round, and change no language", went.join() === (tells ? [lang, out, lang, out, lang, out, lang] : [lang, out, lang]).join() && await picked() === was && (await inMenu(b)).open, { went, tells, picked: await picked() });
  if (engine === "chromium") { // the others show the list outside the page, where no test can press
    await key("Space");
    const list = () => $("#account-lang").evaluate((n) => n.matches(":open"));
    say("Space opens the list of languages", await until(list, 2000));
    await key("End", "Enter"); await until(async () => !await list(), 2000);
    now = await inMenu(b);
    say("in it the keys pick a language, which holds at once, and the menu stays", await picked() === "en" && now.lang === "en" && now.open && now.at === lang, { picked: await picked(), now });
    await key("Space"); await until(list, 2000); await key("ArrowUp", "Enter"); await until(async () => !await list(), 2000);
    now = await inMenu(b);
    say("so do the arrows", await picked() === "zh-Hant" && now.lang === "zh-Hant" && now.open && now.at === lang, { picked: await picked(), now });
    await key("Space"); await until(list, 2000); await key("Escape"); await until(async () => !await list(), 2000);
    say("Esc in the list closes only the list", (await inMenu(b)).open, await inMenu(b));
  }
  await key("Escape");
  now = await inMenu(b);
  say("Esc closes it, with the focus back on the button", await isShut(b) && now.at === "me" && (!phone || await drawerOpen(b)), now);
  await start(); await key("ArrowUp");
  say("the arrow up goes to the last line first", (await inMenu(b)).at === out, await inMenu(b));
  await key("Tab");
  now = await inMenu(b);
  // In WebKit Tab passes over buttons, a setting of the Mac: that it closes is all there is to see.
  say("Tab from the last line closes it and goes on to the gear", await isShut(b) && (engine === "webkit" || now.at === "set-open"), now);
  await start(); await key("ArrowDown", "Shift+Tab");
  now = await inMenu(b);
  say("Shift+Tab from the first line closes it too", await isShut(b) && !now.inside, now);
  if (phone) say("the drawer is still open", await drawerOpen(b));
  await $("#set-open").focus(); await key("Enter");
  say("Enter on the gear opens the settings", await until(() => $("#settings-sheet").isVisible(), 2000));
});
await Promise.all([accountMenu("phone", PHONE), accountMenu("desktop", { reducedMotion: "reduce" }), accountKeys("phone", PHONE), accountKeys("desktop", {})]);

// Names in the side bar, by what can be seen of them: the letters that are neither cut off nor under a "…" of CSS.
const sideRows = (page) => page.evaluate(() => {
  const box = (n) => n.getBoundingClientRect(), marks = (s) => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)];
  const bar = box(document.getElementById("sidebar")), view = document.getElementById("bots-rows");
  return Object.fromEntries([...document.querySelectorAll("#bots li.bot")].map((li) => {
    const pieces = [], text = li.querySelector(".bot-text"), room = box(text), walk = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    let cut = false;
    for (let n; (n = walk.nextNode());) {
      if (n.parentElement.closest(".sr") || !n.data.trim()) continue;
      const lids = []; // what may cut it off, itself or around it
      for (let x = n.parentElement; x !== li.parentElement; x = x.parentElement) if (getComputedStyle(x).overflowX !== "visible") lids.push(x);
      let shown = "";
      for (const { segment, index } of marks(n.data)) {
        const r = document.createRange(); r.setStart(n, index); r.setEnd(n, index + segment.length);
        const at = r.getBoundingClientRect();
        if (at.right <= Math.min(bar.right, room.right) + 1 && lids.every((x) => at.right <= box(x).right + 1 && at.bottom <= box(x).bottom + 2)) shown += segment; else cut = true;
      }
      cut ||= lids.some((x) => x.scrollWidth > x.clientWidth + 1);
      pieces.push({ of: n.parentElement.closest(".bot-sub") ? "sub" : n.parentElement.closest("b") ? "name" : "at", shown: shown + (shown === n.data ? "" : "…") });
    }
    const said = (of, by = "") => pieces.filter((x) => x.of === of).map((x) => x.shown).join(by);
    return [li.dataset.id, { head: [said("name"), said("at")].filter(Boolean), sub: said("sub", " "), cut, title: li.title, wide: view.scrollWidth > view.clientWidth + 1 }];
  }));
});
async function sideNames(b, where) {
  const { page, $, p } = b, phone = where.startsWith("phone"), words = (where.endsWith("English") ? en : zhHant).text;
  const [bot, conn] = [p.tables.agents[1], p.tables.connectors[1]];
  const say = (what, ok, detail) => check(`side names, ${where}: ${what}`, ok, detail);
  const make = (names) => names.map((x, i) => { const [display_name, handle] = [x].flat(); return { ...bot, id: `n${i}`, handle: handle ?? display_name, display_name }; });
  // Every bot has a connection that is fine, but for what `states` says of it.
  const show = async (agents, states = {}) => {
    Object.assign(p.tables, { agents, connectors: agents.map((a) => ({ ...conn, id: `k-${a.id}`, agent_id: a.id, version: "botdle-py/0.13.0", ...states[a.id] })) });
    await enter(b);
    await until(async () => await $("#bots li.bot").count() === agents.length);
    if (!phone) return;
    await $("#menu").click();
    await until(() => $("#sidebar").evaluate((n) => n.getBoundingClientRect().x === 0 && getComputedStyle(n).visibility === "visible"));
  };
  const change = (type, id) => { for (const x of p.sockets) for (const { topic, ids } of x.joined) if (ids.agents) x.send({ topic, ref: null, event: "postgres_changes", payload: { ids: [ids.agents], data: { type, schema: "public", table: "agents", commit_timestamp: iso(), columns: [{ name: "id", type: "text" }], record: { id }, errors: null } } }); };
  const differ = (rows) => new Set(rows.map((r) => r.head.join(" "))).size === rows.length;

  // Alike at the start, in the middle or at both ends, and one that shares only its first word with the others.
  const long = make(["claude-code-workstation-taipei-01", "claude-code-workstation-taipei-02", "claude-code-workstation-tainan-01", "claude-code-workstation-tainan-02", "claude-company",
    ["Twin", "twin-workstation-one"], ["Twin", "twin-workstation-two"], ["小幫手", "helpdesk"], ["claude-workstation-taipei-kiosk", "other-one"], ["Harbor", "harbor-desk"], ["小otter", "otter"], ["TW-IN", "twin-capitals"],
    ["workstation-for-the-whole-office", "office-1"], ["workstation-for-the-whole-office", "office-2"], ["Relay", "relay-number-one-for-the-taipei-build-workstation-of-the-office"], ["relay", "relay-number-one-for-the-tainan-build-workstation-of-the-office"]]);
  await show(long);
  let rows = await sideRows(page), all = Object.values(rows);
  say("of four long names alike, each can be told from the others", differ(all.slice(0, 4)) && all.slice(0, 4).every((r) => !r.cut && /^claude-.*….*(taipei|tainan)-0[12]$/.test(r.head[0])), all.slice(0, 4));
  say("one that is short enough is there in full", rows.n4.head.join() === "claude-company", rows.n4);
say("of bots with one name, also in other capitals or with a hyphen, each has its @handle", ["n5", "n6", "n11"].every((id) => rows[id].head.join(" ") === `${long[id.slice(1)].display_name} @${long[id.slice(1)].handle}`), [rows.n5, rows.n6, rows.n11]);
  say("one that is nothing like the @handle has it too, and one that is like it stands alone", rows.n7.head.join(" ") === "小幫手 @helpdesk" && rows.n9.head.join() === "Harbor" && rows.n10.head.join() === "小otter", [rows.n7, rows.n9, rows.n10]);
  say("a name that leaves the @handle no room is cut for it", rows.n8.head.length === 2 && rows.n8.head[0].startsWith("claude-w") && rows.n8.head[1] === "@other-one", rows.n8);
  say("a long name makes room for the @handle on its line", ["n12", "n13"].every((id, i) => /^work.*…$/.test(rows[id].head[0]) && rows[id].head[1] === ["@office-1", "@office-2"][i]), [rows.n12, rows.n13]);
  say("a long @handle keeps what tells it from the others", /taip/.test(rows.n14.head[1]) && /tain/.test(rows.n15.head[1]) && differ(all) && all.every((r) => !r.cut && !r.wide), rows);
  await shot(b, `side-names-${where.replace(" ", "-")}`);

  // The room changes: the names are cut to the new one, and not cut at all when there is enough.
  await $("#sidebar").evaluate((n) => { n.style.width = "230px"; });
  const less = await until(async () => { const now = Object.values(await sideRows(page)); return now.every((r) => !r.cut && !r.wide) && differ(now) && now; }, 2000);
  say("in a narrower side bar too they are told apart, nothing cut off", less, Object.values(await sideRows(page)));
  await $("#sidebar").evaluate((n) => { n.style.width = "440px"; });
  say("in a wider one they are there in full", await until(async () => (await sideRows(page)).n0.head[0] === "claude-code-workstation-taipei-01", 2000), (await sideRows(page)).n0);
  await $("#sidebar").evaluate((n) => { n.style.width = ""; });

  // What tells these apart is too far apart for one row, so the @handle has to. It is fitted to the same line.
  const far = make([["taipei-research-assistant-for-the-office-01", "northresearchassistantoftheofficenumber1"], ["tainan-research-assistant-for-the-office-01", "south-research-assistant-of-the-office-1"], ["taipei-research-assistant-for-the-office-02", "north-research-assistant-of-the-office-2"], ["tainan-research-assistant-for-the-office-02", "south-research-assistant-of-the-office-2"],
    ["aaaa-middle-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "aaaa-middle-1"], ["aaaa-muddle-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "aaaa-muddle-2"], ["aaaa-m" + "a".repeat(44) + "1" + "b".repeat(29), "aaaa-m"], ["aaaa-m" + "a".repeat(44) + "2" + "b".repeat(29), "aaaa"]]);
  await show(far);
  rows = await sideRows(page); all = Object.values(rows);
  say("names that no cut can tell apart have their @handle", differ(all) && all.every((r) => !r.cut && !r.wide) && ["n6", "n7"].every((id, i) => rows[id].head.at(-1) === `@${far[6 + i].handle}`), rows);

  // A flag, a skin colour, a family of signs and an accent are each one sign: whole, or not there.
  const signs = ["Bots🇹🇼", "Bots🇹🇭", "Dev 👍🏻", "Dev 👍🏿", "Home👩‍💻", "Home👩‍🍳", "Cafe\u0301", "Cafe\u0300", ...["🇹🇼", "🇹🇭", "👍🏻", "👍🏿", "👩‍💻", "👩‍🍳", "e\u0301", "e\u0300"].map((x) => `workstation-in-the-office-${x}`), ...["👩‍💻", "👩‍🍳"].map((x) => x.repeat(20)), "🇹🇼".repeat(14), "🇹🇼".repeat(13) + "🇹🇭"];
  await show(make(signs.map((name, i) => [name, `sign-${i}`])));
  rows = await sideRows(page);
  const parts = (s) => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s.normalize())].map((x) => x.segment);
  const broken = await $("#bots li.bot").evaluateAll((all) => all.map((li) => { const out = [], w = document.createTreeWalker(li.querySelector(".bot-head b"), NodeFilter.SHOW_TEXT); while (w.nextNode()) out.push(w.currentNode.data); return [li.dataset.id, out]; }))
    .then((all) => all.map(([id, texts]) => [signs[id.slice(1)], texts]).filter(([name, texts]) => texts.some((x) => parts(x).some((g) => g !== "…" && !parts(name).includes(g)))));
  say("no sign is cut in two", !broken.length && Object.values(rows).every((r) => !r.cut), { broken, rows });
  say("a sign at the end that tells two apart is in sight", signs.slice(0, 16).every((name, i) => rows[`n${i}`].head[0].normalize().endsWith(parts(name).at(-1))) && differ(Object.values(rows)), rows);

  // All there is to say under a name: first what is wrong. What has no room is counted.
  const old = { last_heartbeat_at: iso(90000), last_poll_at: iso(90000), status: "offline" }, was = { version: "botdle-py/0.11.0" };
  const ill = make(["plain", "paused", "waiting", "everything", "failing"]);
  Object.assign(ill[1], { human_only: true, plan_pause: "rate" }); ill[2].human_only = true; Object.assign(ill[3], { human_only: true, plan_pause: "quota" }); ill[4].human_only = true;
  p.tables.delivery_events = ["n2", "n3"].flatMap((id) => Array.from({ length: 12 }, (_, i) => ({ id: `d-${id}-${i}`, message_id: "m1", channel_id: CH, workspace_id: WS, connector_id: `k-${id}`, state: "dispatched", created_at: iso(60), updated_at: iso(60) })));
  await show(ill, { n1: old, n2: { ...old, ...was }, n3: { ...old, ...was }, n4: { self_status: "model_auth_failed", ...was } });
  await until(async () => (await sideRows(page)).n4.sub.includes(words["bot.new"]));
  rows = await sideRows(page);
  const only = words["bot.humanonly"], plan = words["task.plan_paused"], off = words["health.offline"], twelve = words["bot.waiting"].replace("{n}", 12), fresh = words["bot.new"];
  const says = { n0: [], n1: [plan, off, only], n2: [off, only, twelve, fresh], n3: [plan, off, only, twelve, fresh], n4: [words["health.auth"], only, fresh] };
  const wrong = [plan, off, only, words["health.auth"]];
  for (const [id, want] of Object.entries(says)) {
    const { sub, cut, wide, title } = rows[id], at = want.map((x) => sub.indexOf(x));
    const there = at.filter((x) => x >= 0).length, more = want.length - there;
    // The next one had no room: how wide the line would be with it, in the letters of this computer.
    const full = !more || !there || await $(`#bots [data-id="${id}"] .bot-sub`).evaluate((n, [pieces, left, marked]) => {
      const line = n.cloneNode(false), room = n.closest(".bot-text").getBoundingClientRect().width;
      line.style.cssText = "position: absolute; width: max-content; max-width: none; overflow: visible; white-space: nowrap";
      const span = (cls, ...in_) => { const x = document.createElement("span"); x.className = cls; x.append(...in_); return x; };
      line.append(...pieces.map(([x, pill], i) => span(pill ? "pill" : "", !pill && pieces[i + 1]?.[1] === false ? `${x} ·` : x)), ...(left ? [span(`more${marked ? " wrong" : ""}`, ...(marked ? [span("i i-alert")] : []), `+${left}`)] : [])); n.after(line);
      const wide = line.getBoundingClientRect().width; line.remove(); return wide > room - 6;
    }, [want.slice(0, there + 1).map((x) => [x, x === plan || x === only]), more - 1, want.slice(there + 1).some((x) => wrong.includes(x))]);
    say(`under ${ill[id.slice(1)].display_name}: ${want.join(", ") || "nothing"}, from the first on, whole, and how many more`, !cut && !wide && (want.length ? there >= 1 && full && at.slice(0, there).every((x, i) => x >= 0 && (!i || x > at[i - 1])) : !sub) && (more ? sub.endsWith(` +${more}`) : !sub.includes("+")) && want.every((x) => title.includes(x)), rows[id]);
    // Something wrong among those that are only counted: a mark says so, not only a colour.
    if (more) say(`under ${ill[id.slice(1)].display_name}: the number ${want.slice(there).some((x) => wrong.includes(x)) ? "has" : "has no"} mark`, await $(`#bots [data-id="${id}"] .more .i-alert`).count() === (want.slice(there).some((x) => wrong.includes(x)) ? 1 : 0), rows[id]);
  }
  await shot(b, `side-states-${where.replace(" ", "-")}`);

  const plainly = (tree) => tree.replace(/^( *- )'(.*)'(:?)$/gm, "$1$2$3"); // a line with a colon in it comes in quotes
  const spoken = plainly(await $("#bots").ariaSnapshot()).split("\n");
  for (const [id, want] of Object.entries(says)) say(`a screen reader hears all of ${ill[id.slice(1)].display_name}, each thing once`, want.every((x) => spoken.find((l) => l.includes(`- button "${ill[id.slice(1)].display_name} `))?.split(x).length === 2), spoken);
  p.tables.delivery_events = [];

  // What a screen reader says: the name in one piece, the @handle and how it is, each once.
  await show([...long, ...make([["paused", "paused"]]).map((a) => ({ ...a, id: "ill", human_only: true, plan_pause: "rate" }))], { ill: old });
  const heard = plainly(await $("#bots").ariaSnapshot()), online = words["health.online"];
  for (const a of long) say(`a screen reader hears "${a.display_name} @${a.handle}" and how it is`, heard.split("\n").some((x) => x.trim() === `- button "${a.display_name} @${a.handle} ${online}"`), heard);
  say("and of one with more to say, each thing once", [`paused @paused`, plan, off, only].every((x) => heard.split("\n").find((l) => l.includes("@paused") && l.includes("- button"))?.split(x).length === 2), heard);

  // Another bot comes, and a name is cut in another place: the keyboard stays on its row.
  const row = (id) => $(`#bots li[data-id="${id}"] button`);
  await show(make(["claude-code-workstation-taipei-01", "solo", "tail"]));
  await row("n0").focus();
  await row("n1").evaluate((n) => { n.same = true; });
  const before = (await sideRows(page)).n0.head[0];
  p.tables.agents.unshift({ ...bot, id: "fresh", handle: "claude-code-workstation-taipei-02", display_name: "claude-code-workstation-taipei-02", created_at: iso(99999) });
  change("INSERT", "fresh");
  const drawn = await until(async () => await $("#bots li.bot").count() === 4 && (await sideRows(page)).n0.head[0] !== before);
  say("drawn anew, the row with the keyboard keeps it", drawn && await row("n0").evaluate((n) => document.activeElement === n), { drawn, at: await page.evaluate(() => document.activeElement.outerHTML.slice(0, 200)) });
  say("a row that says the same is not drawn anew", await row("n1").evaluate((n) => n.same));

  // The same while the window of that bot is open: closed, the keyboard is on its row again.
  await page.keyboard.press("Enter"); await $("#bot-sheet").waitFor();
  const cut = (await sideRows(page)).n0.head[0];
  p.tables.agents.find((a) => a.id === "fresh").display_name = "workstation taipei 02";
  p.tables.agents.push({ ...bot, id: "more", handle: "more", display_name: "more" }); change("INSERT", "more");
  const anew = await until(async () => await $("#bots li.bot").count() === 5 && (await sideRows(page)).n0.head[0] !== cut);
  // A browser that draws a frame before it says "close" has let go of the keyboard by then.
  await page.evaluate(() => document.addEventListener("close", () => document.activeElement.blur(), { capture: true, once: true }));
  await page.keyboard.press("Escape"); await $("#bot-sheet").waitFor({ state: "hidden" });
  say("drawn anew under the open window of the bot: closed, the keyboard is on its row again", anew && await until(() => row("n0").evaluate((n) => document.activeElement === n), 2000), { anew, at: await page.evaluate(() => document.activeElement.outerHTML.slice(0, 200)) });
}
await Promise.all([["desktop", { viewport: { width: 1280, height: 720 } }], ["phone", PHONE]].flatMap(([where, options]) =>
  [["", {}], [" English", { locale: "en-US" }]].map(([more, lang]) => part(`side names, ${where}${more}`, { ...options, ...lang }, (b) => sideNames(b, where + more)))));

// Ten channels and thirteen bots, of every kind there is: the lists show whole rows, all as high, and use the height there is.
async function sideRoom(b, where) {
  const { page, $, p } = b, phone = where === "phone", [bot, conn] = [p.tables.agents[1], p.tables.connectors[1]];
  const say = (what, ok, detail) => check(`side bar, rows, ${where}: ${what}`, ok, detail);
  const old = { last_heartbeat_at: iso(90000), last_poll_at: iso(90000), status: "offline" }, was = { version: "botdle-py/0.11.0" };
  const kinds = { "a-ready": {}, asleep: old, failing: { self_status: "model_auth_failed", ...was }, busy: { self_status: "busy" }, people: {}, update: was, none: null, unstarted: { last_heartbeat_at: null, last_poll_at: null }, "twin-one": {}, "twin-two": old,
    mcp: { version: "mcp", capabilities: ["mcp"], last_heartbeat_at: iso(900), last_poll_at: iso(900) }, everything: { ...old, ...was }, "revoked-workstation-in-the-office-far-away": { status: "revoked" } };
  const all = Object.keys(kinds);
  p.tables.agents = all.map((handle, i) => ({ ...bot, id: handle, handle, display_name: handle.startsWith("twin") ? "Twin" : handle, created_at: iso(9000 - i), human_only: ["people", "failing", "everything"].includes(handle), plan_pause: handle === "everything" ? "rate" : null }));
  p.tables.connectors = all.filter((id) => kinds[id]).map((id) => ({ ...conn, id: `k-${id}`, agent_id: id, version: "botdle-py/0.13.0", ...kinds[id] }));
  p.tables.delivery_events = [1, 2].map((i) => ({ id: `d${i}`, message_id: "m1", channel_id: CH, workspace_id: WS, connector_id: "k-everything", state: "dispatched", created_at: iso(60), updated_at: iso(60) }));
  p.tables.channels = Array.from({ length: 10 }, (_, i) => ({ ...p.tables.channels[0], id: i ? `c-${i}` : CH, name: i ? `room-${i}` : "general" }));
  await enter(b);
  if (phone) { await $("#menu").click(); await until(() => $("#sidebar").evaluate((n) => n.getBoundingClientRect().x === 0)); }
  await until(async () => (await sideRows(page)).failing.sub.includes((phone ? zhHant : en).text["bot.new"])); // the last to be known
  const now = () => page.evaluate(() => {
    const rect = (n) => n.getBoundingClientRect(), get = (id) => document.getElementById(id), bar = get("sidebar");
    const list = (id) => {
      const v = rect(get(`${id}-rows`)), rows = [...document.querySelectorAll(`#${id} > li`)].map((li) => { const r = rect(li); return { high: r.height, seen: Math.min(r.bottom, v.bottom) - Math.max(r.top, v.top) }; });
      return { whole: rows.filter((r) => r.seen >= r.high - 1).length, part: rows.filter((r) => r.seen > 1 && r.seen < r.high - 1).length, high: [Math.min(...rows.map((r) => r.high)), Math.max(...rows.map((r) => r.high))] };
    };
    return { channels: list("channels"), bots: list("bots"), itself: bar.scrollHeight - bar.clientHeight, blank: rect(get("channels-fold")).top - rect([...get("side-scroll").parentNode.children].at([...bar.children].indexOf(get("side-scroll")) - 1)).bottom + rect(get("side-foot")).top - rect(get("bots-rows")).bottom };
  });
  const botsNow = () => page.evaluate(() => { const v = document.getElementById("bots-rows").getBoundingClientRect(), seen = [...document.querySelectorAll("#bots > li")].map((li) => { const r = li.getBoundingClientRect(); return [r.height, Math.min(r.bottom, v.bottom, innerHeight) - Math.max(r.top, v.top)]; }); return { whole: seen.filter(([h, x]) => x >= h - 1).length, part: seen.filter(([h, x]) => x > 1 && x < h - 1).length, rows: seen, channels: document.getElementById("channels-rows").offsetHeight }; });
  const good = (s, least) => !s.channels.part && !s.bots.part && s.channels.whole >= least && s.bots.whole >= least && s.bots.high[1] - s.bots.high[0] < 1 && s.blank >= -1 && s.blank <= s.channels.whole + s.bots.whole && s.itself <= 1;
  const sizes = phone ? [[360, 640, 4], [390, 844, 6]] : [[1280, 600, 4], [1280, 700, 5], [1280, 720, 5], [1366, 768, 6], [1280, 800, 6], [1440, 900, 7]];
  for (const [width, height, least] of sizes) {
    await page.setViewportSize({ width, height });
    let s; const ok = await until(async () => good(s = await now(), least), 2000);
    say(`${width} by ${height}: ${least} or more of each, none in part, the bots all as high, and no height left over`, ok, s);
  }
  await shot(b, `side-rows-${where}`);

  // One more row in the side bar, above the lists.
  await page.setViewportSize({ width: sizes[0][0], height: 720 });
  await $("#side-head").evaluate((n) => { const row = document.createElement("div"); row.id = "more-above"; row.style.cssText = "flex: none; height: 44px"; n.after(row); });
  let s; say("720 high with a row more above: 4 or more of each, whole", await until(async () => good(s = await now(), 4), 2000), s);
  await $("#more-above").evaluate((n) => n.remove());

  // Scrolled by the keyboard, and then in a window of another height, what is in sight are whole rows.
  await $("#bots li:last-child button").focus();
  say("the keyboard on the last bot: it is in sight, and no other in part", await until(async () => { s = await now(); return !s.bots.part && await $("#bots li:last-child").evaluate((n) => n.getBoundingClientRect().bottom <= document.getElementById("side-foot").getBoundingClientRect().top + 1); }, 2000), s);
  await $("#bots-rows").evaluate((n) => { n.scrollTop = 2 * n.querySelector("li").getBoundingClientRect().height; });
  await page.setViewportSize({ width: sizes[0][0], height: 700 });
  say("scrolled two rows and in a lower window: still whole rows", await until(async () => !(s = await now()).bots.part, 2000), s);
  await $("#bots-fold").click();
  say("the bots folded: all the channels are there, with nothing set on them", await until(async () => (s = await now()).channels.whole === 10, 2000), s);
  await $("#bots-fold").click();

  // Larger letters: each row as high as the highest needs to be, and whole.
  for (const size of [22, 30]) {
    const off = [];
    await page.evaluate((size) => { document.body.style.fontSize = `${size}px`; }, size); // nothing but the letters: the side bar stays as large as it was
    say(`letters become ${size}px: no row in part`, await until(async () => { s = await now(); return !s.channels.part && !s.bots.part && s.bots.high[1] - s.bots.high[0] < 1; }, 3000), s);
    for (const height of [860, 880, 900, 920, 940]) { // what is left over makes rows higher, and could hide it at one height
      await page.setViewportSize({ width: sizes[0][0], height });
      if (!await until(async () => { s = await now(); return !s.channels.part && !s.bots.part && s.bots.high[1] - s.bots.high[0] < 1 && s.channels.high[1] - s.channels.high[0] < 1 && s.bots.whole > 2; }, 1500)) off.push([height, s]);
    }
    say(`letters of ${size}px: rows of one height, none in part`, !off.length, off);
  }
  await page.evaluate(() => { document.body.style.fontSize = ""; });

  // One line under a name at most: the first thing there is to say is whole, the others are counted.
  const lines = await sideRows(page), words = (phone ? zhHant : en).text;
  say("nothing in a row is cut off", Object.values(lines).every((r) => !r.cut && !r.wide), lines);
  say("of much to say, what is wrong is there and the rest is a number", lines.everything.sub.startsWith(words["task.plan_paused"]) && / \+\d$/.test(lines.everything.sub), lines.everything);
  say("two of one name have their @handle beside it", lines["twin-one"].head.join(" ") === "Twin @twin-one" && lines["twin-two"].head.join(" ") === "Twin @twin-two", lines);

  // The dot says how a bot is, by its shape as well, and no z's lie on it.
  const dots = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll("#bots li")].map((li) => { const d = li.querySelector(".dot"), c = getComputedStyle(d); return [li.dataset.id, { there: d.checkVisibility() && d.offsetWidth > 9, shape: d.childElementCount ? "pill" : c.backgroundImage === "none" ? "full" : c.backgroundImage.includes("closest-side") ? "ring" : "moon", z: !!li.querySelector(".zzz")?.checkVisibility() }]; })));
  const want = { "a-ready": "full", asleep: "moon", failing: "full", busy: "pill", people: "full", update: "full", none: "ring", unstarted: "ring", "twin-one": "full", "twin-two": "moon", mcp: "full", everything: "moon", "revoked-workstation-in-the-office-far-away": "ring" };
  say("each bot has a dot, whose shape tells asleep from not connected and from there, and no z's", Object.entries(want).every(([id, shape]) => dots[id].there && dots[id].shape === shape && !dots[id].z), dots);
  await page.emulateMedia({ forcedColors: "active" });
  const forced = await page.evaluate(() => {
    if (!matchMedia("(forced-colors: active)").matches) return null; // not in this browser
    const of = (id) => getComputedStyle(document.querySelector(`#bots [data-id="${id}"] .dot`));
    return { page: getComputedStyle(document.body).backgroundColor, full: of("a-ready").backgroundColor, moon: of("asleep").backgroundImage, ring: of("none").backgroundImage, own: of("asleep").forcedColorAdjust };
  });
  say("with the system's own few colours the dots keep their shapes", !forced || ![forced.page, "rgba(0, 0, 0, 0)"].includes(forced.full) && forced.moon !== "none" && forced.ring !== "none" && [undefined /* Safari has neither */, "none"].includes(forced.own), forced);
  await page.emulateMedia({ forcedColors: "none" });
  say("elsewhere a bot asleep still has its z's", await $("#channel-faces .face.asleep .zzz").count() === 0 || await $("#channel-faces .face.asleep .zzz").first().evaluate((n) => n.checkVisibility()));
  // No channel in use: the bots have the room, in whole rows.
  p.tables.channels = p.tables.channels.map((c) => ({ ...c, archived_at: iso(10) }));
  await page.setViewportSize({ width: sizes[0][0], height: 720 }); await page.reload(); await $("#bots li.bot").nth(all.length - 1).waitFor({ state: "attached" });
  if (phone) await $("#menu").click();
  say("no channel in use: no bot in part", await until(async () => { s = await botsNow(); return !s.part && s.whole > 5; }, 3000), s);
}
await Promise.all([part("side bar, rows, desktop", { locale: "en-US" }, (b) => sideRoom(b, "desktop")), part("side bar, rows, phone", PHONE, (b) => sideRoom(b, "phone"))]);

// ---- direct messages: a third list in the side bar, and a conversation of two ----
function directs(p, { rooms = 6 } = {}) {
  const who = { mei: ["p-mei", "陳怡君"], joe: ["p-joe", "林志豪"], amy: ["p-amy", "Amy Wu"], ken: ["p-ken", "張家瑋"], lin: ["p-lin", "王小琳"], old: ["p-old", "許育誠"] };
  const T = p.tables, dm = (channel_id, one, ago, more) => ({ channel_id, group: false, people: [{ user_id: who[one][0] }], at: iso(ago), seen_at: iso(0), hidden: false, unread: 0, can_post: true, ...more });
  T.channels = ["general", "design", "release", "support", "data", "random"].slice(0, rooms).map((name, i) => ({ ...T.channels[0], id: i ? `c-${i}` : CH, name }));
  T.agents.push(...["writer", "tester", "planner", "helper"].map((handle, i) => ({ ...T.agents[1], id: `b${i}`, handle, display_name: handle[0].toUpperCase() + handle.slice(1) })));
  T.connectors.push(...T.agents.slice(2).map((a) => ({ ...T.connectors[0], id: `k-${a.id}`, agent_id: a.id })));
  T.workspace_members.push(...Object.entries(who).filter(([one]) => one !== "old").map(([one, [user_id, display_name]]) => ({ user_id, workspace_id: WS, role: one === "ken" ? "admin" : "member", display_name })));
  T.dm_members = ["d-mei", "d-joe", "d-amy", "d-old", "d-three"].map((channel_id) => ({ channel_id, workspace_id: WS }));
  const said = (id, channel_id, from, ago, body) => ({ id, workspace_id: WS, channel_id, type: "text", hop: 0, sender_kind: "human", sender_user_id: from, body, created_at: iso(ago), attachments: [] });
  T.messages = T.messages.slice(0, 1);
  T.messages.push(said("g1", CH, "p-mei", 60, "下週的時程我放在文件裡了。"),
    said("x1", "d-mei", "p-mei", 900, "早安，昨天說的那份報價單你有空看一下嗎？"), said("x2", "d-mei", U, 840, "看了，第三項的數字要再確認。"), said("x3", "d-mei", "p-mei", 800, "好，我問一下廠商，下午回你。"),
    said("x4", "d-old", "p-old", 90000, "交接的檔案都放好了。"), said("x5", "d-joe", "p-joe", 300, "會議改到三點。"));
  p.dms = [dm("d-joe", "joe", 300, { unread: 2 }), dm("d-mei", "mei", 800), dm("d-three", "amy", 2000, { group: true, people: [{ user_id: "p-amy" }, { user_id: "p-lin" }] }), dm("d-amy", "amy", 5000), dm("d-old", "old", 90000, { people: [{ user_id: "p-old", left: true, name: who.old[1] }], can_post: false })];
  p.rpc.my_dms = () => [200, { enabled: !p.dmsOff, max_people: 8, dms: p.dmsOff ? [] : p.dms }];
  p.rpc.dm_open = ({ p_people: [id] }) => { const has = p.dms.find((x) => !x.group && x.people[0].user_id === id), made = has ?? { ...dm(`d-${id}`, "mei", 0), people: [{ user_id: id }] }; if (!has) p.dms.unshift(made); made.hidden = false; return [200, { channel_id: made.channel_id, made: !has }]; };
  p.rpc.dm_seen = ({ p_channel_id: id }) => { p.dms.find((x) => x.channel_id === id).unread = 0; return [200, null]; };
  p.rpc.dm_hide = ({ p_channel_id: id }) => { p.dms.find((x) => x.channel_id === id).hidden = true; return [200, null]; };
  p.rpc.push_state = { offered: true, site: origin, public_key: Buffer.alloc(65, 4).toString("base64url"), hide_names: false, muted: ["d-amy"], devices: 0 };
}
const dmRow = ({ $ }, id) => $(`#dms li[data-id="${id}"] > button:first-child`);
async function directRoom(b, { phone, lang }) {
  const { page, $, p } = b, say = (what, ok, detail) => check(`direct messages, ${phone ? "phone" : "desktop"}, ${lang}: ${what}`, ok, detail);
  const text = (lang === "en" ? en : zhHant).text, name = `dm-${phone ? "phone" : "desktop"}-${lang}${b.dark ? "-dark" : ""}`;
  directs(p, { rooms: 6 });
  await enter(b); await $("#dms li").nth(4).waitFor({ state: "attached" });
  const side = async () => { if (phone && !await $("body.menu-open").count()) { await $("#menu").click(); await until(() => $("#sidebar").evaluate((n) => n.getBoundingClientRect().x === 0)); } };
  await side();
  // Three lists share the height, each in whole rows.
  const now = () => page.evaluate(() => Object.fromEntries(["channels", "dms", "bots"].map((id) => {
    const v = document.getElementById(`${id}-rows`).getBoundingClientRect(), rows = [...document.querySelectorAll(`#${id} > li`)].map((li) => { const r = li.getBoundingClientRect(); return [r.height, Math.min(r.bottom, v.bottom) - Math.max(r.top, v.top)]; });
    return [id, { whole: rows.filter(([h, x]) => x >= h - 1).length, part: rows.filter(([h, x]) => x > 1 && x < h - 1).length, high: Math.min(...rows.map(([h]) => h)) }];
  }).concat([["over", document.getElementById("sidebar").scrollHeight - document.getElementById("sidebar").clientHeight], ["foot", document.getElementById("side-foot").getBoundingClientRect().bottom <= innerHeight + 1]])));
  for (const [width, height, least] of phone ? [[390, 844, 4], [360, 740, 3], [360, 640, 2]] : [[1440, 600, 2], [1440, 720, 3], [1440, 900, 5]]) {
    await page.setViewportSize({ width, height });
    let s; const ok = await until(async () => { s = await now(); return ["channels", "dms", "bots"].every((id) => !s[id].part && s[id].whole >= Math.min(least, 5)) && s.over <= 1 && s.foot; }, 2500);
    say(`${width} by ${height}: ${least} or more of each of the three, none in part`, ok, s);
  }
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  say("what can be pressed is 44px with a finger", !phone || await $("#dms button").evaluateAll((all) => all.every((n) => n.offsetHeight >= 43.5 && n.offsetWidth >= 43.5)));
  await shot(b, `${name}-1-list`);

  // From a name in a channel.
  if (phone) await $("#channels li.active > button:first-child").click();
  await $('#messages .dm-name').first().click();
  const fits = (id) => $(id).evaluate((n) => { const r = n.getBoundingClientRect(); return r.width > 100 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; });
  say("the card of a person is in the window, and the keyboard is on its button", await fits("#dm-card") && await page.evaluate(() => document.activeElement === document.querySelector("#dm-card button")));
  await shot(b, `${name}-2-card`);
  await $("#dm-card button").click();
  await $("#messages .msg", { hasText: "報價單" }).waitFor();
  say("it leads to the conversation there is with them", await $("#channel-title").textContent() === "陳怡君" && await $("#channel-sub").textContent() === text["dm.two"] && !p.calls.some((r) => r.url().endsWith("/dm_open")));
  say("with a mouse one can write at once", phone || await $("#body").evaluate((n) => n === document.activeElement));
  say("the box says to whom", await $("#body").getAttribute("placeholder") === text["dm.body"].replace("{name}", "陳怡君"));
  const head = await page.evaluate(() => { const r = (id) => document.getElementById(id).getBoundingClientRect(); return { wide: document.documentElement.scrollWidth <= innerWidth, title: r("channel-title").width > 20, gear: r("channel-gear").right <= innerWidth && r("channel-gear").width >= 30, apart: r("channel-sub").right <= r("channel-gear").left + 1 }; });
  say("the head of it fits", Object.values(head).every(Boolean), head);
  await shot(b, `${name}-3-open`);
  await $("#channel-gear").click();
  say("its menu is in the window", await fits("#dm-menu") && await $("#dm-menu button").count() === 2);
  await shot(b, `${name}-4-menu`);
  await page.keyboard.press("Escape");
  say("Escape closes it, and the keyboard is back on the button", await $("#dm-menu").isHidden() && await $("#channel-gear").evaluate((n) => n === document.activeElement));

  // Someone new, from the +.
  await side(); await $("#dm-open").click();
  say("the field to find people has the keyboard", await $("#dm-find").evaluate((n) => n === document.activeElement));
  say("everyone else of the workspace is there, and no bot", await $("#dm-people button").count() === 5);
  await shot(b, `${name}-5-new`);
  await $("#dm-find").fill("小琳"); await page.keyboard.press("Enter");
  await until(async () => await $("#channel-title").textContent() === "王小琳");
  say("Enter on the only one left opens a new conversation, and says who can see it", await $("#channel-title").textContent() === "王小琳" && await until(() => $("#messages .dm-start").isVisible(), 3000) && (await $("#messages .dm-start").textContent()).includes(text["dm.start.two"]) && !await $("#dm-sheet").isVisible());
  await $("#body").fill("@scout 幫我看一下");
  say("a bot that is asked there is not reached, and that is said", await until(() => $("#all-note").isVisible(), 2000) && (await $("#all-note").textContent()) === text["dm.bot"].replace("{at}", "@scout"));
  await shot(b, `${name}-6-start`);
  await $("#body").fill("");

  // Someone who has left.
  await side(); await dmRow(b, "d-old").click(); await $("#messages .msg", { hasText: "交接" }).waitFor();
  say("with someone who left nothing can be written, and it says why", await $("#composer").isHidden() && (await $("#archived-note").textContent()).trim() === text["dm.left.note"].replace("{name}", "許育誠"));
  await shot(b, `${name}-7-left`);
  // The members, in the settings of the workspace.
  await side(); await $("#ws-name").click(); await $('#ws-menu [data-key="settings"]').click();
  await $("#people-open").evaluate((n) => n.click());
  const write = $('#set-people .dm-write[data-dm="p-ken"]'); await $("#set-people summary", { hasText: "張家瑋" }).click(); await write.waitFor();
  say("each of the others has a button there, oneself has none", await $("#set-people .dm-write").count() === 5 && await write.evaluate((n) => { const r = n.getBoundingClientRect(); return r.right <= innerWidth && r.height >= 30; }), await $("#set-people .dm-write").count());
  await shot(b, `${name}-8-people`);
  await write.click();
  say("it closes the settings and opens the conversation", await until(async () => await $("#channel-title").textContent() === "張家瑋" && !await page.evaluate(() => !!document.querySelector("dialog[open]"))));
  // A small group is shown, where there is one.
  await side(); await dmRow(b, "d-three").click();
  say("a small group has the names of all", await until(async () => await $("#channel-title").textContent() === ["Amy Wu", "王小琳"].join(text["list.comma"])));
}
await Promise.all([
  part("direct messages, desktop", SHARP, (b) => directRoom(b, { lang: "zh-Hant" })), part("direct messages, desktop, English and dark", { ...SHARP, locale: "en-US", colorScheme: "dark" }, (b) => directRoom(Object.assign(b, { dark: true }), { lang: "en" })),
]);
await Promise.all([
  part("direct messages, phone", { ...PHONE, ...SHARP, viewport: { width: 390, height: 844 } }, (b) => directRoom(b, { phone: true, lang: "zh-Hant" })),
  part("direct messages, phone, English and dark", { ...PHONE, ...SHARP, viewport: { width: 390, height: 844 }, locale: "en-US", colorScheme: "dark" }, (b) => directRoom(Object.assign(b, { dark: true }), { phone: true, lang: "en" })),
]);
await part("direct messages, off", SHARP, async (b) => {
  const { $, p } = b;
  directs(p); p.dmsOff = true;
  await enter(b);
  const inSight = await b.page.evaluate(() => [...document.querySelectorAll("[id^=dm], .dm-name, .dm-write, #channel-face")].filter((n) => n.checkVisibility()).map((n) => n.id || n.className));
  check("direct messages, off: nothing of them is in sight", !inSight.length, inSight);
  check("direct messages, off: no live connection of them", !p.sockets.some((s) => s.joined.some((j) => "dm_members" in j.ids)));
  await shot(b, "dm-off");
  await b.page.setViewportSize({ width: 390, height: 844 }); await $("#menu").click(); await until(() => $("#sidebar").evaluate((n) => n.getBoundingClientRect().x === 0));
  await shot(b, "dm-off-phone");
});

// The CSP has to refuse what does not belong here, or the checks above prove nothing.
await part("refusals", { realSocket: true, fine: /websocket|can.t establish a connection/i }, async (b) => {
  const { page, log } = b, hub = new URL(SUPABASE_URL).host;
  await enter(b);
  check("the live connection may be opened, with the browser's own WebSocket", await until(() => tried.includes(`${hub}:443`)) && !log.length, [...tried, ...log]);
  const refused = async (what, directive, run) => {
    const from = log.length, ran = await page.evaluate(run);
    const said = await until(() => log.slice(from).find((l) => l.startsWith(`error: ${REFUSED}: ${directive}`)), 3000);
    check(`refused: ${what}`, said && !ran, [ran, ...log.slice(from)]);
  };
  await refused("a script in the page", "script-src", () => { document.body.append(Object.assign(document.createElement("script"), { textContent: "window.ran1 = true" })); return window.ran1; });
  await refused("a script of another host", "script-src", () => new Promise((ok) => document.body.append(Object.assign(document.createElement("script"), { src: "https://other.example/x.js", onload: () => ok(true), onerror: () => ok(false) }))));
  await refused("an onclick attribute", "script-src", () => { const n = document.createElement("button"); n.setAttribute("onclick", "window.ran2 = true"); document.body.append(n); n.click(); return window.ran2; });
  await refused("a style attribute", "style-src", () => { const n = document.createElement("p"); n.setAttribute("style", "margin-left: 9px"); document.body.append(n); return getComputedStyle(n).marginLeft === "9px"; });
  await refused("asking another host", "connect-src", () => fetch("https://other.example/x").then(() => true, () => false));
  await refused("asking for another file where the connector is", "connect-src", () => fetch("https://raw.githubusercontent.com/weiting-tw/Botdle/main/README.md").then(() => true, () => false));
  await refused("a live connection to another host", "connect-src", () => new Promise((ok) => { try { const s = new WebSocket("wss://other.example/x"); s.onopen = () => ok(true); s.onerror = () => ok(false); } catch { ok(false); } }));
  await page.waitForTimeout(100);
  log.length = 0;
});

// ---- the page of third-party licenses ----
// It is in every copy that is published (scripts/licenses.mjs), so also in this one.
{
  const go = async ({ page }, more = "") => { await page.goto(`${home}licenses/${more}`); await page.waitForFunction(() => document.documentElement.lang && document.querySelector("[data-lang] option")); };
  const openAll = (page) => page.evaluate(() => { for (const d of document.querySelectorAll("main details")) d.open = true; });
  const words = ({ $ }) => $("[data-i18n]").evaluateAll((all) => all.map((n) => n.textContent));
  await part("licenses", { signedIn: false, locale: "zh-TW", reducedMotion: "reduce" }, async (b) => {
    const { page, $ } = b;
    for (const lang of ["zh-Hant", "en"]) {
      const wide = [];
      for (const width of [360, 390, 701, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        await go(b, `?lang=${lang}`);
        if (width === 390 || width === 1440) await shot(b, `licenses-${lang}-${width}`);
        await openAll(page);
        wide.push(...await page.evaluate(() => { const w = innerWidth; return [...document.querySelectorAll("body *")].filter((n) => n.checkVisibility() && (n.getBoundingClientRect().right > w + .5 || n.localName === "pre" && n.scrollWidth > n.clientWidth)).map((n) => `${w}: ${n.localName} ${n.textContent.slice(0, 30)}`).concat(document.documentElement.scrollWidth > w ? [`${w}: the page`] : []); }));
      }
      check(`licenses: ${lang}: from 360 to 1440 wide nothing is wider than the page, with every text open`, !wide.length, wide.slice(0, 5));
      const said = await words(b), { text } = lang === "en" ? en : zhHant;
      check(`licenses: ${lang}: its words are in that language, also in the title`, said.includes(text["licenses.intro"]) && !mixed(lang, said).length && await page.title() === `${text["licenses.title"]} · Botdle`, [said, await page.title()]);
      const links = await page.$$eval("a[data-keep]", (all) => all.map((a) => a.href));
      check(`licenses: ${lang}: its links to other pages keep the language`, links.length === 2 && links.every((u) => new URL(u).searchParams.get("lang") === lang), links);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await go(b);
    check("licenses: the language of the device, and every text closed", await $("h1").textContent() === zhHant.text["licenses.title"] && await $("main details").count() > 8 && await $("main pre >> visible=true").count() === 0);
    await $("main summary").first().click();
    check("licenses: pressing one opens its text", await $("main pre >> visible=true").count() === 1 && (await $("main pre").first().innerText()).length > 500);
    await $("main summary").nth(1).focus(); await page.keyboard.press("Enter");
    check("licenses: and so does the keyboard", await $("main pre >> visible=true").count() === 2);
    await shot(b, "licenses-open-1440");
    await $("[data-lang]").selectOption("en");
    check("licenses: another language can be picked, and what is open stays so", await $("h1").textContent() === en.text["licenses.title"] && await page.title() === `${en.text["licenses.title"]} · Botdle` && await $("main pre >> visible=true").count() === 2);
    const [file] = await Promise.all([page.waitForEvent("download"), $("main a[download]").click()]);
    check("licenses: the list is saved under a name that says what it is", file.suggestedFilename() === "botdle-sbom.json" && JSON.parse(readFileSync(await file.path(), "utf8")), file.suggestedFilename());
    check("licenses: without the policy pages there is no empty foot", await $("footer").isHidden());
    await $(".ab-brand").click(); await page.waitForURL("**/about/");
    await $('footer a[href="../licenses/"]').scrollIntoViewIfNeeded(); await shot(b, "licenses-about-1440");
    await $('footer a[href="../licenses/"]').click(); await page.waitForURL("**/licenses/");
    check("licenses: the foot of the page about Botdle leads there, still in English", await until(async () => await $("h1").textContent() === en.text["licenses.title"]));
    await $(".ab-signin").click(); await page.waitForURL(home); await $("#login").waitFor();
    check("licenses: the sign-in has no link to it", await $('#login a[href*="licenses"]').count() === 0);
  });
  await part("licenses without scripts", { signedIn: false, javaScriptEnabled: false }, async ({ page, $ }) => {
    await page.goto(`${home}licenses/`);
    check("licenses: without scripts its words are there in both languages, and no picker", await $("h1").innerText() === `${zhHant.text["licenses.title"]} · ${en.text["licenses.title"]}` && (await $("main > p, main li > p").allInnerTexts()).every((s) => s.includes(" · ")) && await $(".lang").isHidden());
    await $("main summary").first().click();
    check("licenses: and the texts open", await $("main pre >> visible=true").count() === 1);
  });
  for (const [size, options] of [["wide", {}], ["phone", PHONE]]) await part(`licenses from the settings, ${size}`, options, async (b) => {
    const { page, $, context } = b, its = $('#set-help a[href="licenses/"]');
    await enter(b); if (size === "phone") await $("#menu").click();
    await $("#set-open").click(); await $("#help-open").click(); await its.waitFor();
    await shot(b, `licenses-settings-${size}`);
    const [beside] = await Promise.all([context.waitForEvent("page"), its.click()]);
    await beside.waitForURL("**/licenses/");
    check(`licenses: from the settings it opens beside the app, ${size}`, await until(() => beside.locator("main details").first().isVisible()) && await $("#settings-sheet").isVisible());
    await beside.close();
  });
  await part("touch, licenses", { ...PHONE, signedIn: false }, async (b) => {
    await go(b); await openAll(b.page);
    await fits(b, "the page of licenses", "body", ".ab-brand", ".ab-signin", "[data-lang]", "main summary", "main a[download]");
    await b.page.goto(`${home}about/`); await b.$('footer a[href="../licenses/"]').scrollIntoViewIfNeeded();
    await fits(b, "the foot of the page about Botdle, with the one to the licenses", "footer", 'a[href="../licenses/"]');
    await shot(b, "licenses-about-phone");
  });
  await part("contrast, licenses", { signedIn: false, reducedMotion: "reduce", colorScheme: "light" }, async (b) => {
    for (const width of [1440, 390]) {
      await b.page.setViewportSize({ width, height: 900 });
      await go(b); await openAll(b.page);
      await sweeper(b, `${width} wide`, ["light", "dark"])("the page of licenses", "body", ["h1", "main summary", ".kind", "main pre", "main a[download]"], undefined, "a, summary");
      await go(b); await shot(b, `licenses-dark-${width}`);
    }
  });
}

// ---- the policy pages ----
// Made from docs/policies/ with everything filled in, as they go online then (scripts/policies.mjs), with the links to them.
{
  const { NAMES, sample } = await import("../../scripts/policies.mjs");
  const filled = mkdtempSync(join(tmpdir(), "botdle-policies-")), site2 = join(filled, "site"), values = join(filled, "values.json");
  writeFileSync(values, sample(readFileSync(new URL("../../docs/policies/values.json", import.meta.url), "utf8")));
  execFileSync(process.execPath, [fileURLToPath(new URL("../../scripts/publish-web.mjs", import.meta.url)), "build", site2, "81"], { stdio: "inherit", env: { ...process.env, PUBLISH_POLICY_VALUES: values } });
  site.root = site.policies = site2;
  const shown = (page) => page.evaluate(() => [...document.querySelectorAll("article")].filter((a) => a.checkVisibility()).map((a) => a.lang).join());
  const go = async ({ page }, name, more = "") => { await page.goto(`${home}${name}/${more}`); await page.waitForFunction(() => document.documentElement.lang && document.querySelector("[data-lang] option")); };
  await part("policy pages", { signedIn: false, locale: "zh-TW", reducedMotion: "reduce" }, async (b) => {
    const { page, $ } = b;
    for (const name of NAMES) for (const lang of ["zh-Hant", "en"]) {
      const wide = [];
      for (const width of [360, 390, 701, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        await go(b, name, `?lang=${lang}`);
        wide.push(...await page.evaluate(() => { const w = innerWidth; return [...document.querySelectorAll("body *")].filter((n) => n.checkVisibility() && !n.closest("thead") && n.getBoundingClientRect().right > w + .5).map((n) => `${w}: ${n.localName} ${n.textContent.slice(0, 30)}`).concat(document.documentElement.scrollWidth > w ? [`${w}: the page`] : []); }));
        if (width === 390 || width === 1440) await shot(b, `policy-${name}-${lang}-${width}`);
      }
      check(`policy pages: ${name}, ${lang}: from 360 to 1440 wide nothing is wider than the page`, !wide.length, wide.slice(0, 5));
      check(`policy pages: ${name}, ${lang}: only that language is shown, also in the title and around the text`, await shown(page) === lang && await page.evaluate(() => document.title.replace(/ · Botdle$/, "") === [...document.querySelectorAll("h1")].find((h) => h.checkVisibility()).textContent) && !mixed(lang, await $("header, footer").allInnerTexts().then((all) => all.flatMap((s) => s.split("\n")))).length);
      const links = await page.$$eval("a[data-keep]", (all) => all.map((a) => a.href));
      check(`policy pages: ${name}, ${lang}: every link to another page keeps the language`, links.length > 5 && links.every((u) => new URL(u).searchParams.get("lang") === lang), links);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await go(b, "terms");
    check("policy pages: the language of the device", await shown(page) === "zh-Hant");
    await $("[data-lang]").selectOption("en");
    check("policy pages: another can be picked", await shown(page) === "en" && await $(".policies a").first().textContent() === en.text["policy.privacy"]);
    await $(".policies a").first().click(); await page.waitForURL("**/privacy/");
    check("policy pages: and stays on the next page", await until(async () => await shown(page) === "en"));
    // An address made in one language, opened in the other.
    const id = await page.evaluate(() => [...document.querySelectorAll('article[lang="zh-Hant"] h2')].at(-1).id);
    const near = (id) => until(() => page.evaluate((id) => { const top = document.getElementById(id).getBoundingClientRect().top; return top >= 60 && top < innerHeight; }, id));
    for (const [lang, asked, want] of [["en", id, `${id}-en`], ["zh-Hant", `${id}-en`, id], ["en", `${id}-en`, `${id}-en`]]) {
      await page.goto("about:blank"); await go(b, "privacy", `?lang=${lang}#${asked}`);
      check(`policy pages: #${asked} in ${lang} leads to the heading in that language`, !!await near(want));
    }
    await go(b, "privacy"); await $(".ab-brand").click(); await page.waitForURL("**/about/");
    check("policy pages: the name leads to the page about Botdle, which has the links at its foot", await $("footer .policies a").count() === 4);
    await $("footer .policies a").nth(1).click(); await page.waitForURL("**/terms/");
    await $(".ab-signin").click(); await page.waitForURL(home);
    await $("#login-card .policies a").nth(3).click(); await page.waitForURL("**/support/");
    check("policy pages: from the sign-in page to the support page", await until(async () => !!await shown(page)));
  });
  await part("policy pages without scripts", { signedIn: false, javaScriptEnabled: false }, async ({ page, $ }) => {
    await page.goto(`${home}privacy/`);
    check("policy pages: without scripts both languages can be read, and every link has words", await $("article >> visible=true").count() === 2 && await $(".policies a, .ab-signin").evaluateAll((all) => all.every((a) => a.textContent.trim())) && await $(".lang").isHidden());
  });
  await part("policy pages from the settings", {}, async (b) => {
    const { page, $, context } = b;
    await enter(b); await $("#set-open").click(); await $("#help-open").click(); await $("#set-help .policies a").first().waitFor();
    await shot(b, "policy-settings");
    const [beside] = await Promise.all([context.waitForEvent("page"), $("#set-help .policies a").first().click()]);
    await beside.waitForURL("**/privacy/");
    check("policy pages: from the settings they open beside the app", await until(async () => !!await shown(beside)) && await $("#settings-sheet").isVisible());
    check("policy pages: there the one to the licenses is on a line of its own below them", await $("#set-help").evaluate((n) => { const all = [...n.querySelectorAll(".policies a")].map((a) => a.getBoundingClientRect()); return all.length === 5 && all.slice(0, 4).every((r) => r.bottom <= all[4].top + 1); }));
    await beside.close();
  });
  await part("touch, policy pages", { ...PHONE, signedIn: false }, async (b) => {
    for (const name of NAMES) { await go(b, name); await fits(b, `the ${name} page`, "body", ".ab-brand", ".ab-signin", "[data-lang]", ".policies a"); }
    await b.page.goto(home); await b.$("#login-card .policies a").first().waitFor();
    await fits(b, "signing in, with the policy pages", "#login", ".policies a");
    await shot(b, "policy-signin");
  });
  await part("contrast, policy pages", { signedIn: false, reducedMotion: "reduce", colorScheme: "light" }, async (b) => {
    for (const name of NAMES) for (const width of [1440, 390]) {
      await b.page.setViewportSize({ width, height: 900 });
      await go(b, name);
      await sweeper(b, `${width} wide`, ["light", "dark"])(`the ${name} page`, "body", ["h1", "article p", ".policies a"], undefined, "a");
      await shot(b, `policy-${name}-dark-${width}`);
    }
    await b.page.goto(`${home}about/`);
    await sweeper(b, "wide", ["light", "dark"])("the policy links of the page about Botdle", ".policies", ["a"], undefined, "a");
  });
  site.root = built;
  rmSync(filled, { recursive: true, force: true });
}

// ---- the page about Botdle as botdle.com has it ----
// Its words are in the HTML (scripts/pages.mjs): / is English and then follows the reader, /zh-Hant/ is always Chinese.
{
  const made = mkdtempSync(join(tmpdir(), "botdle-www-")), root = join(made, "site"), sites = join(made, "sites.json"), APP = "https://app.botdle.com/";
  const all = JSON.parse(readFileSync(new URL("../../scripts/sites.json", import.meta.url), "utf8"));
  writeFileSync(sites, JSON.stringify({ ...all, www: { ...all.www, url: home, search: true } }));
  execFileSync(process.execPath, [fileURLToPath(new URL("../../scripts/publish-web.mjs", import.meta.url)), "build", root, "81", "www"], { stdio: "inherit", env: { ...process.env, PUBLISH_SITES: sites } });
  site.root = site.www = root;
  const TEXT = { "zh-Hant": zhHant.text, en: en.text }, ZH = `${home}zh-Hant/`;
  const ready = ({ page }) => page.waitForFunction(() => document.querySelector(".ab-demo .face svg, .ab-demo .face[style], .ab-demo .face *")); // the script of the page has run
  const go = async (b, url) => { await b.page.goto("about:blank"); await b.page.goto(url); await ready(b); };
  const state = ({ page }) => page.evaluate(() => ({ lang: document.documentElement.lang, h1: document.querySelector("h1").innerText, title: document.title, picked: document.querySelector("[data-lang]").value, kept: localStorage.getItem("botdle.lang"), sees: document.body.checkVisibility({ visibilityProperty: true }), signIn: [...new Set([...document.querySelectorAll(".ab-signin, .ab-cta")].map((a) => a.href))].join(" ") }));
  const says = async (b, what, lang, picked, kept, signIn) => {
    const now = await state(b), text = TEXT[lang], words = await b.page.evaluate(wordsOf);
    check(`botdle.com: ${what}`, now.lang === lang && now.h1.replace(/\s/g, "") === `${text["about.hero.title1"]}${text["about.hero.title2"]}`.replace(/\s/g, "") && now.title === text["about.meta"] && now.sees && now.picked === picked && now.kept === kept && now.signIn === signIn && !mixed(lang, words).length, { ...now, mixed: mixed(lang, words) });
  };
  // What was sent is what the scripts make of it, so nothing moves when they run.
  const asSent = (page) => page.evaluate(async () => {
    const sent = new DOMParser().parseFromString(await (await fetch(location.href)).text(), "text/html"), of = (d) => [...d.querySelectorAll("title, [data-i18n], [data-i18n-label], #stuck, [data-shot], [data-lang]")].map((n) => { const c = n.cloneNode(true); for (const o of c.querySelectorAll("option")) o.removeAttribute("selected"); return c.outerHTML; }), now = of(document);
    return of(sent).flatMap((x, i) => (x === now[i] ? [] : [`${x}\n${now[i]}`])).concat(now.length > 80 ? [] : ["too few"]);
  });
  for (const [device, locale, lang] of [["Chinese", "zh-TW", "zh-Hant"], ["English", "en-US", "en"]]) await part(`botdle.com, a device in ${device}`, { signedIn: false, locale, reducedMotion: "reduce" }, async (b) => {
    const { page, $ } = b, other = lang === "en" ? "zh-Hant" : "en";
    await go(b, home); await says(b, `${device} device: / is in that language`, lang, "", null, APP);
    if (lang === "en") check("botdle.com: / is sent as the scripts make it in English", !(await asSent(page)).length, await asSent(page));
    await go(b, `${home}?lang=${other}`); await says(b, `${device} device: ?lang=${other} comes first, and is not kept`, other, other, null, `${APP}?lang=${other}`);
    await go(b, ZH); await says(b, `${device} device: /zh-Hant/ is Chinese, and a visit keeps nothing`, "zh-Hant", "zh-Hant", null, `${APP}?lang=zh-Hant`);
    check(`botdle.com, ${device} device: /zh-Hant/ is sent as the scripts make it`, !(await asSent(page)).length, await asSent(page));
    await go(b, home); await $("[data-lang]").selectOption(other); await says(b, `${device} device: another picked on / changes it in place`, other, other, other, APP);
    check("botdle.com: ... at the same address", page.url() === home, page.url());
    await go(b, home); await says(b, `${device} device: and it stays picked`, other, other, other, APP);
    await page.evaluate(() => localStorage.setItem("botdle.lang", "en"));
    await go(b, `${ZH}?lang=en#faq`); await says(b, `${device} device: English picked before, or asked for, doesn't change /zh-Hant/`, "zh-Hant", "zh-Hant", "en", `${APP}?lang=zh-Hant`);
    await $("[data-lang]").selectOption("en"); await page.waitForURL(`${home}#faq`); await ready(b); await says(b, `${device} device: English picked on /zh-Hant/ leads to /, at the same place`, "en", "en", "en", APP);
    await page.goBack(); await ready(b); check(`botdle.com, ${device} device: back again, the picker says Chinese`, await until(async () => { const s = await state(b); return s.lang === "zh-Hant" && s.picked === "zh-Hant"; }), await state(b));
    await $("[data-lang]").selectOption(""); await page.waitForURL(`${home}#faq`); await ready(b); await says(b, `${device} device: following the device, picked there, leads to / too`, lang, "", null, APP);
  });
  await part("botdle.com without i18n.js", { signedIn: false, locale: "zh-TW", reducedMotion: "reduce", fine: /Failed to load resource|ERR_FAILED|i18n\.js/ }, async (b) => {
    await b.page.route("**/i18n.js", (route) => route.abort());
    await b.page.goto(home, { waitUntil: "commit" }); await b.$("h1").waitFor({ state: "attached" });
    const first = await state(b);
    check("botdle.com: a Chinese device is not shown the English words while the Chinese ones are on their way", first.lang === "zh-Hant" && !first.sees, first);
    check("botdle.com: and is when they don't come", await until(async () => (await state(b)).sees));
  });
  await part("botdle.com without scripts", { signedIn: false, javaScriptEnabled: false }, async (b) => {
    for (const [lang, url] of [["en", home], ["zh-Hant", ZH]]) {
      await b.page.goto(url);
      const empty = await b.$("[data-i18n]").evaluateAll((all) => all.filter((n) => !n.textContent.trim()).length);
      check(`botdle.com: without scripts ${url.slice(origin.length)} has all its words, and no picker`, !empty && await b.$("h1").innerText().then((s) => s.replace(/\s/g, "")) === `${TEXT[lang]["about.hero.title1"]}${TEXT[lang]["about.hero.title2"]}`.replace(/\s/g, "") && await b.$(".ab-lead").isVisible() && await b.$(".lang").isHidden());
    }
  });
  await part("botdle.com, every width", { signedIn: false, locale: "en-US", reducedMotion: "reduce" }, async (b) => {
    for (const [lang, url] of [["en", home], ["zh-Hant", ZH]]) {
      const wide = [];
      for (const width of [360, 390, 701, 861, 1440]) {
        await b.page.setViewportSize({ width, height: 800 }); await go(b, url);
        if (width === 390 || width === 1440) await shot(b, `www-${lang}-${width}`);
        await b.page.evaluate(() => { for (const d of document.querySelectorAll("details")) d.open = true; });
        wide.push(...await b.page.evaluate(() => [...document.querySelectorAll("body *")].filter((n) => n.checkVisibility() && n.getBoundingClientRect().right > innerWidth + .5).map((n) => `${innerWidth}: ${n.localName} ${n.textContent.slice(0, 30)}`).concat(document.documentElement.scrollWidth > innerWidth ? [`${innerWidth}: the page`] : [])));
      }
      check(`botdle.com: ${lang}: from 360 to 1440 wide nothing is wider than the page`, !wide.length, wide.slice(0, 5));
      await b.$(".ab-phone").scrollIntoViewIfNeeded(); check(`botdle.com: ${lang}: its picture is there`, await until(() => b.$(".ab-phone").evaluate((n) => n.complete && n.naturalWidth > 0)));
    }
    await b.$('footer a[href="../licenses/"]').click(); await b.page.waitForURL(`${home}licenses/`);
    check("botdle.com: the links at the foot of /zh-Hant/ lead somewhere", await until(() => b.$("main details").count()));
  });
  // ---- the guides, made from docs/guides/ (scripts/guides.mjs), while there are any ----
  const anyGuides = existsSync(new URL("../../docs/guides", import.meta.url));
  const { GUIDES } = await import("../../scripts/guides.mjs"), guide = (name, lang) => `${lang === "en" ? home : ZH}guides/${name}/`;
  const seen = ({ page }) => page.evaluate(() => [...document.querySelectorAll(".ab-guides")].filter((n) => n.checkVisibility()).map((n) => n.lang).join());
  if (anyGuides) await part("guides", { signedIn: false, locale: "en-US", reducedMotion: "reduce" }, async (b) => {
    const { page, $ } = b;
    for (const lang of ["en", "zh-Hant"]) {
      const wide = [];
      for (const name of GUIDES) for (const width of [320, 390, 701, 1440]) {
        await page.setViewportSize({ width, height: 800 }); await page.goto(guide(name, lang));
        wide.push(...await page.evaluate(() => [...document.querySelectorAll("body *")].filter((n) => n.getBoundingClientRect().right > innerWidth + .5).map((n) => `${innerWidth}: ${n.localName} ${n.textContent.slice(0, 30)}`).concat(document.documentElement.scrollWidth > innerWidth ? [`${innerWidth}: the page`] : [])));
        if (width === 390 || width === 1440) await shot(b, `guide-${name}-${lang}-${width}`);
      }
      check(`guides: ${lang}: from 320 to 1440 wide nothing is wider than the page`, !wide.length, wide.slice(0, 5));
      check(`guides: ${lang}: a line of text is no longer than is easy to read`, await $("article p").first().evaluate((n) => n.getBoundingClientRect().width / parseFloat(getComputedStyle(n).fontSize)) <= 40);
    }
    const other = { en: "zh-Hant", "zh-Hant": "en" };
    for (const lang of ["en", "zh-Hant"]) {
      await page.goto(guide(GUIDES[0], lang)); await $(".ab-guides a").first().click(); await page.waitForURL(guide(GUIDES[1], lang));
      await $(".gu-lang").click(); await page.waitForURL(guide(GUIDES[1], other[lang]));
      check(`guides: from ${lang}, the other language is the same guide`, await page.evaluate(() => document.documentElement.lang) === other[lang] && await $("h1").isVisible());
    }
    await $(".ab-brand").click(); await page.waitForURL(home); await ready(b); // the last one was in English
    check("guides: the page about Botdle shows the links to them in its language", await seen(b) === "en", await seen(b));
    await $("[data-lang]").selectOption("zh-Hant");
    check("guides: another language picked there, they are in that one too", await seen(b) === "zh-Hant", await seen(b));
    await $(".ab-guides:visible a").nth(1).click(); await page.waitForURL(guide(GUIDES[1], "zh-Hant"));
    await $(".ab-guides a").last().click(); await page.waitForURL(ZH); await ready(b);
    check("guides: from a Chinese one back to the Chinese page, which has the Chinese links alone", await seen(b) === "zh-Hant" && await $(".ab-guides").count() === 1);
  });
  if (anyGuides) await part("touch, guides", { ...PHONE, signedIn: false }, async (b) => {
    for (const lang of ["en", "zh-Hant"]) { await b.page.goto(guide(GUIDES[1], lang)); await fits(b, `a guide, ${lang}`, "body", ".ab-brand", ".gu-lang", ".ab-signin", ".ab-guides a"); }
    await go(b, ZH); await fits(b, "the foot of the page about Botdle, with the guides", "footer", ".ab-guides a");
  });
  if (anyGuides) await part("contrast, guides", { signedIn: false, reducedMotion: "reduce", colorScheme: "light" }, async (b) => {
    for (const width of [1440, 390]) {
      await b.page.setViewportSize({ width, height: 900 }); await b.page.goto(guide(GUIDES[1], "en"));
      await sweeper(b, `${width} wide`, ["light", "dark"])("a guide", "body", ["h1", "h2", "article p", "article li", "article a", ".gu-lang", ".ab-guides a"], undefined, "a");
      await shot(b, `guide-dark-${width}`);
    }
    await go(b, ZH); await sweeper(b, "phone", ["light", "dark"])("the links to the guides", ".ab-guides", ["a"], undefined, "a");
  });
  // ---- the prices (scripts/pricing.mjs) ----
  const prices = (lang) => `${lang === "en" ? home : ZH}pricing/`;
  await part("pricing", { signedIn: false, locale: "en-US", reducedMotion: "reduce" }, async (b) => {
    const { page, $ } = b;
    for (const lang of ["en", "zh-Hant"]) {
      const wide = [], lies = {};
      for (const width of [320, 390, 701, 1440]) {
        await page.setViewportSize({ width, height: 800 }); await page.goto(prices(lang));
        await page.evaluate(() => { for (const d of document.querySelectorAll("details")) d.open = true; });
        wide.push(...await page.evaluate(() => [...document.querySelectorAll("body *")].filter((n) => n.getBoundingClientRect().right > innerWidth + .5).map((n) => `${innerWidth}: ${n.localName} ${n.textContent.slice(0, 30)}`).concat(document.documentElement.scrollWidth > innerWidth ? [`${innerWidth}: the page`] : [])));
        lies[width] = await page.evaluate(() => { const [a, b] = [...document.querySelectorAll(".pr-plan")].map((n) => ({ box: n.getBoundingClientRect(), rows: [...n.querySelectorAll("dt")].map((x) => x.getBoundingClientRect().top) })); return { beside: a.box.top === b.box.top && a.box.right < b.box.left && a.rows.every((y, i) => Math.abs(y - b.rows[i]) < 1), below: b.box.top > a.box.bottom && a.box.left === b.box.left, inside: [...document.querySelectorAll(".pr-plan dt")].every((n) => n.getBoundingClientRect().left - n.closest(".pr-plan").getBoundingClientRect().left >= 16) }; });
        if (width === 390 || width === 1440) await shot(b, `pricing-${lang}-${width}`);
      }
      check(`pricing: ${lang}: from 320 to 1440 wide nothing is wider than the page`, !wide.length, wide.slice(0, 5));
      check(`pricing: ${lang}: the plans lie side by side, row by row, and one below the other on a phone`, lies[1440].beside && lies[701].beside && lies[390].below && lies[320].below && Object.values(lies).every((x) => x.inside), JSON.stringify(lies));
    }
    await page.goto(prices("en"));
    for (let i = 0; i < 4; i++) await page.keyboard.press("Tab"); // the brand, the language, the sign-in, the first question
    await page.keyboard.press("Enter");
    check("pricing: a question opens with the keyboard, and it is seen where that is", await $("details").first().evaluate((d) => d.open && d.firstChild === document.activeElement && getComputedStyle(d.firstChild).outlineStyle === "solid"));
    await $(".gu-lang").click(); await page.waitForURL(prices("zh-Hant"));
    await $(".ab-guides a").click(); await page.waitForURL(ZH); await ready(b);
    await $(".ab-foot a:visible", { hasText: zhHant.text["pricing.title"] }).click(); await page.waitForURL(prices("zh-Hant"));
    await page.goto(home); await ready(b); // in English
    const links = () => page.evaluate(() => [...document.querySelectorAll(".ab-top a[lang], .ab-foot a[lang]")].filter((n) => n.checkVisibility()).map((n) => n.href).join());
    check("pricing: the page about Botdle links to it in its language, at the top and at the foot", await links() === `${prices("en")},${prices("en")}`, await links());
    await $("[data-lang]").selectOption("zh-Hant");
    check("pricing: and in another one that is picked there", await links() === `${prices("zh-Hant")},${prices("zh-Hant")}`, await links());
    for (const [lang, url] of [["en", home], ["zh-Hant", ZH]]) {
      await page.evaluate(() => localStorage.clear()); await page.goto(url); await ready(b);
      for (const width of [320, 355, 381, 390, 1280]) { // 381: the first without the rules for small phones
        await page.setViewportSize({ width, height: 800 });
        const at = await page.evaluate(() => {
          const row = document.querySelector(".ab-top .ab-in"), box = row.getBoundingClientRect(), all = [...row.querySelectorAll(".ab-brand, .lang, .ab-more a, .ab-signin")].filter((n) => n.checkVisibility()), r = all.map((n) => n.getBoundingClientRect());
          const lines = (n) => { const x = document.createRange(); x.selectNodeContents(n); return x.getClientRects().length; };
          return { n: all.length, apart: r.every((x, i) => !i || x.left >= r[i - 1].right), inside: r.every((x) => x.left >= box.left - .5 && x.right <= box.right + .5), lines: [all[2], all[3]].map(lines).join(), large: r.slice(1).every((x) => x.width >= 43.5 && x.height >= 43.5), still: document.documentElement.scrollWidth <= innerWidth };
        });
        check(`pricing: ${lang}, ${width} wide: the link at the top is on one line beside the sign-in, large enough, and nothing is pushed out`, at.n === 4 && at.apart && at.inside && at.lines === "1,1" && at.large && at.still, at);
      }
      await $(".ab-brand").focus(); await page.keyboard.press("Tab"); await page.keyboard.press("Tab");
      const seen = await page.evaluate(() => { const n = document.activeElement; return n.matches(".ab-top .ab-more a") && getComputedStyle(n).outlineStyle === "solid"; });
      await page.keyboard.press("Enter"); await page.waitForURL(prices(lang));
      check(`pricing: ${lang}: the keyboard gets to the link at the top, it is seen where that is, and it opens the prices`, seen);
    }
  });
  await part("touch, pricing", { ...PHONE, signedIn: false }, async (b) => {
    for (const lang of ["en", "zh-Hant"]) { await b.page.goto(prices(lang)); await fits(b, `the prices, ${lang}`, "body", ".ab-brand", ".gu-lang", ".ab-signin", "summary", ".ab-guides a"); }
  });
  await part("contrast, pricing", { signedIn: false, reducedMotion: "reduce", colorScheme: "light" }, async (b) => {
    for (const width of [1440, 390]) {
      await b.page.setViewportSize({ width, height: 900 }); await b.page.goto(prices("en"));
      await sweeper(b, `${width} wide`, ["light", "dark"])("the prices", "body", ["h1", "h2", ".pr-now", ".pr-price", ".pr-intro", "dt", "dd", ".ab-privacy p", "summary"], undefined, "a, summary");
    }
  });
  // ---- the short policies, made from docs/policies/short/ (scripts/short-policies.mjs) with everything filled in, and the long ones open ----
  const { SHORT, sampleShort } = await import("../../scripts/short-policies.mjs"), inShort = (name, lang) => `${lang === "en" ? home : ZH}${name}/`, filled = join(made, "values.json"), held = JSON.parse(readFileSync(new URL("../../docs/policies/values.json", import.meta.url), "utf8"));
  held.checks.open = { done: false, what: "still open" };
  writeFileSync(filled, sampleShort(JSON.stringify(held)));
  const copy = (kind) => { const to = join(made, `short-${kind}`); execFileSync(process.execPath, [fileURLToPath(new URL("../../scripts/publish-web.mjs", import.meta.url)), "build", to, "81", kind], { stdio: "inherit", env: { ...process.env, PUBLISH_SITES: sites, PUBLISH_POLICY_VALUES: filled } }); return to; };
  site.root = site.www = copy("www");
  const links = (b, at) => b.$(`${at} .policies`).evaluateAll((all) => all.filter((n) => n.checkVisibility()).flatMap((n) => [...n.children].filter((a) => !/licenses/.test(a.href)).map((a) => a.href)).join());
  const both = (lang) => SHORT.map((name) => inShort(name, lang)).join();
  await part("short policies", { signedIn: false, locale: "en-US", reducedMotion: "reduce" }, async (b) => {
    const { page, $ } = b;
    for (const lang of ["en", "zh-Hant"]) for (const name of SHORT) {
      const wide = [];
      for (const width of [320, 390, 701, 1440]) {
        await page.setViewportSize({ width, height: 800 }); await page.goto(inShort(name, lang));
        wide.push(...await page.evaluate(() => [...document.querySelectorAll("body *")].filter((n) => n.getBoundingClientRect().right > innerWidth + .5).map((n) => `${innerWidth}: ${n.localName} ${n.textContent.slice(0, 30)}`).concat(document.documentElement.scrollWidth > innerWidth ? [`${innerWidth}: the page`] : [])));
        if (width === 390 || width === 1440) await shot(b, `short-${name}-${lang}-${width}`);
      }
      check(`short policies: ${name}, ${lang}: from 320 to 1440 wide nothing is wider than the page`, !wide.length, wide.slice(0, 5));
      const order = await $("a[href]").evaluateAll((all) => all.map((a) => a.href)), reached = [];
      for (const _ of order) { await page.keyboard.press("Tab"); reached.push(await page.evaluate(() => (document.activeElement.matches(":focus-visible") && getComputedStyle(document.activeElement).outlineStyle !== "none" ? document.activeElement.href : "not seen"))); }
      check(`short policies: ${name}, ${lang}: the keyboard reaches every link in order, and it shows`, order.length > 5 && reached.join() === order.join(), reached);
    }
    await $(".gu-lang").click(); await page.waitForURL(inShort(SHORT.at(-1), "en"));
    await $(".ab-brand").click(); await page.waitForURL(home); await ready(b);
    check("short policies: the page about Botdle shows the links in its language", await links(b, "footer") === both("en"), await links(b, "footer"));
    await $("[data-lang]").selectOption("zh-Hant");
    check("short policies: and in another one picked there", await links(b, "footer") === both("zh-Hant"), await links(b, "footer"));
  });
  await part("touch, short policies", { ...PHONE, signedIn: false }, async (b) => {
    for (const lang of ["en", "zh-Hant"]) for (const name of SHORT) { await b.page.goto(inShort(name, lang)); await fits(b, `the short ${name}, ${lang}`, "body", ".ab-brand", ".gu-lang", ".ab-signin", ".ab-guides a"); }
  });
  await part("contrast, short policies", { signedIn: false, reducedMotion: "reduce", colorScheme: "light" }, async (b) => {
    for (const width of [1440, 390]) for (const name of SHORT) {
      await b.page.setViewportSize({ width, height: 900 }); await b.page.goto(inShort(name, "zh-Hant"));
      await sweeper(b, `${width} wide`, ["light", "dark"])(`the short ${name}`, "body", ["h1", "h2", "article p", "article li", "article a", ".gu-lang", ".ab-guides a"], undefined, "a");
      await shot(b, `short-${name}-dark-${width}`);
    }
  });
  site.root = site.www = copy("app");
  for (const [lang, locale] of [["zh-Hant", "zh-TW"], ["en", "en-US"]]) await part(`short policies at the sign-in, ${lang}`, { signedIn: false, locale }, async (b) => {
    await b.page.goto(home); await b.$("#login-card .policies:visible a").first().waitFor();
    check(`short policies: the sign-in page links to those in ${lang} alone`, await links(b, "#login-card") === both(lang), await links(b, "#login-card"));
    await fits(b, `signing in, with the short policies, ${lang}`, "#login", `.policies[lang="${lang}"] a`);
    await shot(b, `short-signin-${lang}`);
  });
  site.root = built;
  rmSync(made, { recursive: true, force: true });
}

// ---- pages that are already out, while a new version is published ----
// GitHub Pages does not look at the query: an old page gets whatever is at the path it asks for. The real
// publisher runs here, against a remote on disk. The new version is one that an old page can't run with.
const scratch = () => mkdtempSync(join(tmpdir(), "botdle-publish-"));
const sources = fileURLToPath(new URL("..", import.meta.url)), publisher = fileURLToPath(new URL("../../scripts/publish-web.mjs", import.meta.url));
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.com" };
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { env, stdio: "pipe" });
const copy = (from, to) => cpSync(from, to, { recursive: true, filter: (f) => f !== join(from, "tests") });
const edit = (file, f) => writeFileSync(file, f(readFileSync(file, "utf8")));
// A remote whose main has the new version and whose gh-pages is `old`.
function remote(old) {
  const bare = scratch(), main = scratch(), pages = scratch();
  git(bare, "init", "-q", "--bare");
  const push = (dir, branch) => { git(dir, "init", "-q"); git(dir, "add", "-A"); git(dir, "commit", "-qm", "x"); git(dir, "push", "-q", bare, `HEAD:refs/heads/${branch}`); };
  cpSync(old, pages, { recursive: true });
  push(pages, "gh-pages");
  copy(sources, join(main, "web"));
  cpSync(publisher, join(main, "scripts", "publish-web.mjs"));
  const web = (f) => join(main, "web", f);
  edit(web("index.html"), (s) => s.replace("</body>", '<i id="only-new" hidden></i>\n</body>'));
  edit(web("app.js"), (s) => `document.getElementById("only-new").id;\n${s}`);
  for (const f of ["home.js", "icon.js"]) edit(web(f), (s) => `if (!document.getElementById("only-new")) console.error("a file of the new version in an old page");\n${s}`);
  push(main, "main");
  git(main, "remote", "add", "origin", bare);
  return { bare, main };
}
const publish = (main, url, seconds) => new Promise((done) => {
  const p = spawn(process.execPath, [join(main, "scripts", "publish-web.mjs"), "publish", url], { env: { ...env, PUBLISH_WAIT_SECONDS: String(seconds) } });
  let text = ""; p.stdout.on("data", (d) => (text += d)); p.stderr.on("data", (d) => (text += d));
  p.on("close", (status) => done({ status, text }));
});
const checkouts = new Map(); // of gh-pages, by commit
const checkout = (bare) => {
  const sha = readFileSync(join(bare, "refs/heads/gh-pages"), "utf8").trim();
  if (!checkouts.has(sha)) { const dir = scratch(); git(dir, "clone", "-q", "--no-local", "-b", "gh-pages", bare, "."); checkouts.set(sha, dir); }
  return checkouts.get(sha);
};
// What is online before: web/ as it was put there by hand, or as the publisher left it.
const flat = scratch(); copy(sources, flat);
edit(join(flat, "index.html"), (s) => s.replace('src="app.js"', 'src="app.js?v=80"'));
const earlier = scratch();
execFileSync(process.execPath, [publisher, "build", earlier, "80"]);
for (const [name, old] of [["by hand", flat], ["by the publisher", earlier]]) {
  const what = `publishing over a page put up ${name}`;
  await part(what, { signedIn: false, app: true }, async ({ page, $, log }) => {
    const { bare, main } = remote(old);
    site.root = old;
    await page.goto(home);
    await $("#login").waitFor();
    // Half way, and so also after a publish that failed there.
    const half = await publish(main, `${origin}/nowhere/`, 1);
    check(`${what}: stopped between the two pushes`, half.status === 1 && /waiting for the folder/.test(half.text), half.text);
    site.root = checkout(bare);
    const fresh = await open({ signedIn: false });
    await fresh.page.goto(home);
    check(`${what}: half way, the old page still opens to the sign-in`, await until(() => fresh.$("#login").isVisible()));
    await fresh.close(`${what}, half way`);
    site.pushed = () => checkout(bare);
    const whole = await publish(main, `${origin}/pushed/`, 300);
    check(`${what}: the next run finishes`, whole.status === 0, whole.text);
    site.root = checkout(bare);
    const after = await open({ signedIn: false });
    await after.page.goto(home);
    check(`${what}: then the new page opens`, await until(() => after.$("#login").isVisible()) && await after.$("#only-new").count() === 1);
    await after.close(`${what}, the new page`);
    // The window from before is still there, and loads more as it goes.
    await $("#email").fill("demo@example.com"); await $("#login-send").click();
  await $("#login-digits").fill(`${SUPABASE_URL}/auth/v1/verify?token=abc123&type=magiclink&redirect_to=x`);
    await $("#login-code-go").click();
    await $("#messages .msg").first().waitFor();
    await $("#messages .file-main", { hasText: "paper.pdf" }).click();
    check(`${what}: the window from before still previews a PDF`, await $("#viewer-body iframe").contentFrame().locator("canvas").waitFor().then(() => true, () => false));
    await $("#viewer-close").click();
    await $("#bots li.bot").filter({ hasText: "Coder" }).click();
    if (await $("#bot-tab-set").count()) await $("#bot-tab-set").click(); // not on an old page
    await $("#bot-body .change-icon").click();
    await $("#icon-body input[type=file]").setInputFiles(pick("photo.png"));
    check(`${what}: and still crops a bot's picture`, await $("canvas.crop").waitFor().then(() => true, () => false));
    if (old !== earlier) return; // the files of a page put up by hand stay where they are
    // Many publishes later its folder is gone: it says so where the file was wanted, and reloads into the new one.
    rmSync(join(site.root, "v80", "pdf-view.html"));
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await $("#messages .file-main", { hasText: "paper.pdf" }).click();
    check(`${what}: a file that is gone says to reload`, await $("#viewer-body .link-btn").waitFor().then(() => true, () => false));
    await $("#viewer-body .link-btn").click();
    check(`${what}: which opens the new page`, await $("#only-new").waitFor({ state: "attached" }).then(() => true, () => false));
    // Those 404s are the point here; anything else still fails the part.
    for (let i = log.length; i--;) if (/status of 404/.test(log[i])) log.splice(i, 1);
    for (let i = site.missing.length; i--;) if (site.missing[i].includes("/v80/pdf-view.html")) site.missing.splice(i, 1);
  });
}
site.root = built;
// ---- the side bar of a phone fills the screen, whatever happened before ----
// Only its lists scroll. Something in them that hangs out of them, even unseen, would let the whole bar be pushed up.
await part("side bar, whole", { ...PHONE, viewport: { width: 360, height: 740 }, colorScheme: "dark" }, async (b) => {
  const { page, $, p } = b, say = (what, ok, detail) => check(`side bar, whole: ${what}`, ok, detail);
  const [bot] = p.tables.agents, [conn] = p.tables.connectors;
  p.tables.agents = Array.from({ length: 14 }, (_, i) => ({ ...bot, id: `w-${i}`, handle: `worker-${i}`, display_name: `Worker ${i}`, created_at: iso(9000 - i) }));
  p.tables.connectors = p.tables.agents.map((a) => ({ ...conn, id: `k-${a.id}`, agent_id: a.id }));
  p.tables.channels = Array.from({ length: 12 }, (_, i) => ({ ...p.tables.channels[0], id: i ? `c-${i}` : CH, name: i ? `room-${i}` : "general" }));
  await enter(b);
  const open = async () => { await $("#menu").click(); await until(() => $("#sidebar").evaluate((n) => n.getBoundingClientRect().x === 0)); };
  const place = () => page.evaluate(() => {
    const get = (id) => document.getElementById(id), rect = (id) => get(id).getBoundingClientRect(), bar = get("sidebar");
    return { head: rect("side-head").top, foot: rect("side-foot").bottom, high: innerHeight, pushed: [bar.scrollTop, get("side-scroll").scrollTop, get("app").scrollTop, document.body.scrollTop, scrollY], more: bar.scrollHeight - bar.clientHeight };
  });
  const whole = async (when) => {
    let at; const ok = await until(async () => { at = await place(); return Math.abs(at.head) < 1 && Math.abs(at.foot - at.high) < 1 && at.pushed.every((x) => !x) && at.more <= 0; }, 2000);
    say(`${when}: from the top to the bottom`, ok, at);
  };
  // As a finger does it: on a title, the account, and a list that is at its end already.
  const push = async () => {
    if (engine === "chromium") {
      const cdp = await page.context().newCDPSession(page), touch = (type, ...touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
      await page.evaluate(() => { for (const n of document.querySelectorAll(".side-rows")) n.scrollTop = 9999; });
      for (const id of ["bots-fold", "bots-rows", "me"]) {
        let y = await page.evaluate((id) => { const r = document.getElementById(id).getBoundingClientRect(); return Math.max(20, Math.min(innerHeight - 10, r.top + r.height / 2)); }, id);
        await touch("touchStart", { x: 110, y });
        for (let i = 0; i < 10; i++) { y -= 25; await touch("touchMove", { x: 110, y }); await page.waitForTimeout(16); }
        await touch("touchEnd");
      }
      await cdp.detach(); await page.waitForTimeout(300); // it goes on for a moment
      const { pushed, more } = await place(); say(`a finger pushes up, ${page.viewportSize().height} high: the bar stays`, !pushed[0], { pushed, more });
    }
    await page.evaluate(() => { document.getElementById("sidebar").scrollBy(0, 900); document.querySelector("#bots li:last-child button").scrollIntoView({ block: "center" }); document.querySelector("#bots li:last-child button").focus(); });
  };
  await open(); await whole("opened"); await push(); await whole("pushed up"); await shot(b, "side-whole-pushed");
  await page.keyboard.press("Escape");
  // The keyboard is there as the bar opens (interactive-widget=resizes-content: the page gets smaller), and then goes.
  await $("#body").tap(); await page.setViewportSize({ width: 360, height: 440 }); await open(); await whole("opened over the keyboard"); await push(); await whole("pushed up over the keyboard");
  await page.setViewportSize({ width: 360, height: 740 }); await whole("the keyboard went"); await shot(b, "side-whole-keyboard");
  // Turned and turned back, while it is open.
  await push(); await page.setViewportSize({ width: 740, height: 360 }); await push(); await page.setViewportSize({ width: 360, height: 740 }); await page.waitForTimeout(100);
  if (!(await $("#sidebar").isVisible())) await open();
  await whole("turned and turned back");
  // To another app and back: the page is hidden, and read anew.
  await push(); await page.evaluate(() => { for (const s of ["hidden", "visible"]) { Object.defineProperty(document, "visibilityState", { configurable: true, value: s }); document.dispatchEvent(new Event("visibilitychange")); } }); await page.waitForLoadState("networkidle");
  await whole("back from another app");
  // Another channel is opened with a finger, and the bar again.
  await $("#channels-rows").evaluate((n) => { n.scrollTop = 0; }); await $("#channels li").nth(1).locator("button").first().tap(); await until(() => $("#sidebar").evaluate((n) => getComputedStyle(n).visibility === "hidden")); await open(); await whole("opened again after a change of channel");
  // One list put away: the other has all the room, and still ends with a whole row. So it does with larger letters.
  const part = () => page.evaluate(() => { const out = {}; for (const id of ["channels", "bots"]) { const box = document.getElementById(`${id}-rows`); box.scrollTop = 0; const r = box.getBoundingClientRect(), end = Math.min(r.bottom, document.getElementById("side-foot").getBoundingClientRect().top);
    out[id] = [...box.querySelectorAll("li")].map((li) => li.getBoundingClientRect()).filter((x) => x.top < end - 1 && x.bottom > end + 1).map((x) => [Math.round(end - x.top), x.height]); } return out; });
  const cut = async (when) => { let at; say(`${when}: no row in part`, await until(async () => { at = await part(); return !at.channels.length && !at.bots.length; }, 2000), at); };
  for (const id of ["bots", "channels"]) for (const now of ["put away", "there again"]) { await $(`#${id}-fold`).click(); await cut(`the ${id} ${now}`); await whole(`the ${id} ${now}`); }
  await page.evaluate(() => { document.body.style.fontSize = "30px"; }); await cut("letters of 30px"); await page.evaluate(() => { document.body.style.fontSize = ""; });
  // On a computer it has no place of its own, and the whole page would go up.
  await page.setViewportSize({ width: 1280, height: 720 }); await until(() => $("body").evaluate((n) => !n.classList.contains("side-drawer")));
  await page.evaluate(() => { document.scrollingElement.scrollTop = 9999; document.body.scrollTop = 9999; });
  await whole("on a computer");
});

// ---- a laptop with a mouse and a screen that is touched ----
// Playwright has only the one or the other, so this is a browser told what there is: 4 is a mouse, 2 a finger.
if (engine === "chromium" && walks("side bar, rows of channels")) {
  const least = async (kinds) => {
    const own = await playwright.chromium.launch({ args: [`--blink-settings=availablePointerTypes=${kinds},primaryPointerType=4`] }), page = await own.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent(`<base href="${home}"><style>${readFileSync(new URL("../style.css", import.meta.url), "utf8")}</style><div id="side-scroll"><ul id="channels"><li><button>general</button></li></ul></div>`);
    const high = await page.locator("#channels button").evaluate((n) => n.offsetHeight); await own.close(); return high;
  };
  const got = [await least(4), await least(6)];
  check("side bar, rows of channels: 36px with a mouse, 44px where a finger may press them too", got[0] === 36 && got[1] === 44, got);
}
await browser.close(); server.close(); proxy.close();
check(`there are parts to walk${ONLY ? ` with "${ONLY}" in their name` : ""}${of > 1 ? `, in share ${PART}` : ""}`, walked > 0);
// Those of the check for robots: a request of it can get past context.route when its page is let go, and the proxy sees only
// the host. Any other address there is refused in context.route, and fails the test.
const strange = tried.filter((h) => ![`${new URL(SUPABASE_URL).host}:443`, ...CHECK_HOSTS].includes(h));
check("nothing else tried to leave this computer", !strange.length, strange);
site.root = built;
check("every file the pages ask for is there", !site.missing.length, site.missing);
// All of one version, and one address for each, so that no module is loaded twice. app.js?v=9001 to 9004 are the newer pages of "app window".
const code = asked.filter((u) => /\.(m?js|css)$/.test(new URL(u, origin).pathname));
const off = code.filter((u) => u !== "/Botdle/sw.js" && !u.startsWith("/Botdle/v81/") || (u.includes("?") && !/\/v81\/app\.js\?v=(81|900[0-4])$/.test(u)));
check("every script and style was asked for from v81/, only app.js with a ?v=, and sw.js at its fixed address", code.length > 50 && !off.length, off.length ? off : `only ${code.length} requests`);
console.log(`${results.filter(Boolean).length}/${results.length} passed (${engine}, ${Math.round((Date.now() - started) / 1000)} s)`);
process.exit(results.every(Boolean) ? 0 : 1);
