// Opening 🔒 channels with a passkey: web/secret.js, web/e2e/vault.js and web/app.js, with the real web/passkeys.js,
// web/e2e/prf.js and encryption. The server, the store and the device that keeps the passkeys are in memory.
//   cd web/tests && npm install jsdom@25 && node e2e-passkey.test.mjs
// The real database: tests/e2e/database.py. The real Auth and a virtual authenticator: ONLY=passkeys in flows.mjs.
import { JSDOM, VirtualConsole } from "jsdom";
import { createHmac } from "crypto";
import { inspect } from "util";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-keypass-"));
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end;) { const v = await f(); if (v) return v; await wait(20); } return null; };
const results = [], print = console.log.bind(console);
const check = (n, ok, info = "") => { results.push(!!ok); print((ok ? "PASS " : "FAIL ") + n + (ok ? "" : `  ${typeof info === "string" ? info : JSON.stringify(info)}`)); };
const said_ = []; // everything the page writes to the console
for (const k of ["log", "info", "warn", "error", "debug"]) console[k] = (...x) => { said_.push(x.map((y) => inspect(y, { depth: 9, showHidden: true })).join(" ")); };

// --- a page, with the files as they are except the store and supabase-js
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true, virtualConsole: new VirtualConsole() }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36" } });
w.HTMLElement.prototype.scrollIntoView = () => {};
w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
w.HTMLDialogElement.prototype.close = function () { if (this.open) { this.open = false; this.dispatchEvent(new w.Event("close")); } };
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "secret.js", "secret-rooms.js", "secret-share.js", "devices.js", "passkeys.js", "human.js", "config.js", "locales", "e2e", "vendor/hpke-1.1.10"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "supabase.js"), "export const createClient = () => ({ auth: {} });");
const kept = globalThis.__kept = { keys: new Map(), rooms: new Map(), left: new Map(), n: 0, saves: 0 };
fs.writeFileSync(path.join(tmp, "e2e/store.js"), `const k = globalThis.__kept, of = (u) => [...k.rooms].filter(([key]) => key.startsWith(u + "/"));
export class StaleError extends Error { constructor() { super("elsewhere"); this.name = "StaleError"; } }
export const loadIdentity = async (u) => k.keys.get(u) ?? null;
export const saveIdentity = async (i) => { if (k.full) throw new Error("the disk is full"); await k.saving; k.saves++; k.keys.set(i.contact.id, i); };
export const identityOwners = async () => [...k.keys.keys()];
export const loadChannels = async (u) => new Map(of(u).map(([key, v]) => [key.split("/")[1], structuredClone(v)]));
export const isCurrent = async (u, c, r) => k.rooms.get(u + "/" + c)?.revision === r;
export const saveChannel = async (u, c, saved, revision) => {
  if (!k.keys.has(u) || (k.rooms.get(u + "/" + c)?.revision ?? null) !== revision) throw new StaleError();
  const next = "r" + ++k.n; k.rooms.set(u + "/" + c, { saved: structuredClone(saved), revision: next }); return next; };
export const loadRemembered = async (u) => k.left.get(u) ?? null;
export const signOut = async (u, what) => { k.left.set(u, structuredClone(what)); k.keys.delete(u); for (const [key] of of(u)) k.rooms.delete(key); };`);
const e2e = await import(path.join(tmp, "e2e/e2e.js")), { Vault, numberOf } = await import(path.join(tmp, "e2e/vault.js"));

// --- the devices: each has passkeys, and what one gives for the PRF depends on both
const results_ = []; // every PRF result there ever was, to look for
const credential = (n) => Buffer.from(`credential-${n}`).toString("base64url"), bytes = new Uint8Array(4).buffer;
let device = { passkey: "a", prf: "a on the phone" }, says = null, asks = 0, holding = null;
navigator.credentials = { get: (o) => new Promise((done, no) => {
  if (o.mediation) return o.signal.addEventListener("abort", () => no(new DOMException("over", "AbortError")));
  asks++;
  o.signal.addEventListener("abort", () => no(new DOMException("over", "AbortError")));
  Promise.resolve(holding).then(() => {
    if (says) return no(new DOMException("from the browser", says));
    let first;
    if (device.prf) { first = new Uint8Array(createHmac("sha256", device.prf).update(o.publicKey.extensions.prf.eval.first).digest()); results_.push(Buffer.from(first)); }
    done({ id: credential(device.passkey), type: "public-key", response: { clientDataJSON: bytes, authenticatorData: bytes, signature: bytes, userHandle: null }, getClientExtensionResults: () => first ? { prf: { results: { first: first.buffer } } } : {} });
  });
}), create: async () => ({ id: credential("a"), rawId: bytes, type: "public-key", response: { clientDataJSON: bytes, attestationObject: bytes }, getClientExtensionResults: () => { made++; return adds; } }) };
let made = 0, adds = {}; // passkeys that were added, and what the browser says of the next one
globalThis.PublicKeyCredential = w.PublicKeyCredential = { isConditionalMediationAvailable: async () => false };

// --- the server
const uuid = (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`, ME = uuid(1), ANN = uuid(2), WS = uuid(5), session = { access_token: "jwt", user: { id: ME, email: "me@example.com" } };
const ann = (await e2e.createIdentity({ id: ANN, kind: "person", device: null })).identity.contact;
const mineToo = { a: "pk-a", b: "pk-b" }; // the passkeys of this account, by name
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10, e2e: false }],
  workspace_members: [{ workspace_id: WS, user_id: ME, role: "owner", display_name: "weiting" }, { workspace_id: WS, user_id: ANN, role: "member", display_name: "Ann" }],
  e2e_identities: [], e2e_backups: [], e2e_passkey_backups: [], e2e_states: [], e2e_history: [], e2e_channels: [], e2e_grants: [], e2e_roster: [], channel_members: [], messages: [],
};
const everything = [], wire = [], server = { allowed: true, missing: false, refuse: null, verify: null, hold: {} };
let clock = Date.parse("2026-12-01T00:00:00Z");
const at = () => new Date(clock += 86400000).toISOString();
function from(t) {
  let rows = T[t] ?? []; const by = [];
  const q = { then: (ok, no) => Promise.resolve(server.hold[t]).then(() => server.missing && t === "e2e_passkey_backups" ? { data: null, error: { code: "PGRST205", message: "Could not find the table 'public.e2e_passkey_backups' in the schema cache" } }
    : server.down === t ? { data: null, error: { message: "Failed to fetch" } } : { data: structuredClone(rows), error: null }).then(ok, no) };
  Object.assign(q, { select: () => q, gt: () => q, or: () => q, not: () => q,
    gte: (k, v) => { rows = rows.filter((r) => !(k in r) || r[k] >= v); return q; }, lte: (k, v) => { rows = rows.filter((r) => !(k in r) || r[k] <= v); return q; },
    eq: (k, v) => { if (rows.some((r) => k in r)) rows = rows.filter((r) => r[k] === v); return q; },
    is: (k, v) => { rows = rows.filter((r) => (r[k] ?? null) === v); return q; }, in: (k, vs) => { rows = rows.filter((r) => vs.includes(r[k])); return q; },
    order: (k, o) => { by.push([k, o?.ascending === false ? -1 : 1]); rows = rows.toSorted((a, b) => { for (const [k, way] of by) if (a[k] !== b[k]) return (a[k] < b[k] ? -1 : 1) * way; return 0; }); return q; }, limit: (n) => { rows = rows.slice(0, n); return q; },
    insert: (row) => { wire.push([t, structuredClone(row)]); return q; } });
  return q;
}
const wirePush = wire.push.bind(wire); wire.push = (...x) => { everything.push(...x); return wirePush(...x); };
const refuse = (message, code = "55000") => ({ data: null, error: { message, code } });
const sha = async (h) => Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(h, "base64url"))).toString("base64url");
async function put(id, { h, s, wraps }) {
  const { epoch, issuer, roster } = JSON.parse(Buffer.from(h, "base64url")), hash = await sha(h);
  T.e2e_channels = [...T.e2e_channels.filter((c) => c.channel_id !== id), { channel_id: id, epoch, grant_hash: hash }];
  T.e2e_grants.push({ channel_id: id, epoch, h, s, hash, issuer });
  for (const m of roster) T.e2e_roster.push({ channel_id: id, epoch, ref: e2e.refOf(m), w: wraps[e2e.refOf(m)] });
  T.channel_members = [...T.channel_members.filter((m) => m.channel_id !== id), ...roster.map((m) => ({ id: `${id}${m.id}`, channel_id: id, kind: "human", agent_id: null, user_id: m.id }))];
  return { data: { epoch, grant: hash, duplicate: false }, error: null };
}
async function rpc(name, a) {
  wire.push([name, structuredClone(a)]);
  if (name === "e2e_access") await server.hold.e2e_access;
  if (name === "e2e_access") return server.down === name ? { data: null, error: { message: "Failed to fetch" } } : { data: { open: server.allowed && !server.over, keys: server.allowed, plan: "Pro" }, error: null };
  if (name === "must_confirm") return { data: false, error: null };
  if (name === "my_sign_ins") return { data: { devices: [], assistants: [] }, error: null };
  if (name === "e2e_set_identity") {
    const now = T.e2e_identities.find((i) => !i.retired_at), id = `i${T.e2e_identities.length + 1}`;
    if ((now?.id ?? null) !== a.p_replaces) return refuse("e2e_identity_changed: other keys");
    if (now) { now.retired_at = at(); T.e2e_passkey_backups = T.e2e_passkey_backups.filter((c) => c.identity_id !== now.id); }
    T.e2e_identities.push({ id, user_id: ME, enc: a.p_enc, sig: a.p_sig, created_at: at(), retired_at: null }); T.e2e_backups.push({ identity_id: id, backup: a.p_backup, created_at: at() });
    return server.lose ? { data: null, error: { message: "Failed to fetch" } } : { data: id, error: null };
  }
  if (name === "e2e_add_passkey_backup") {
    if (server.missing) return refuse("Could not find the function public.e2e_add_passkey_backup in the schema cache", "PGRST202");
    if (server.refuse) return server.refuse;
    const pk = Object.entries(mineToo).find(([n]) => credential(n) === a.p_backup.passkey)?.[1];
    if (!pk) return refuse("e2e_passkey_gone: not one of yours");
    const all = T.e2e_passkey_backups.filter((c) => c.identity_id === a.p_identity_id && c.passkey_id === pk);
    if (all.length >= 5 ? a.p_replaces !== all[0].id : a.p_replaces !== null) return all.length >= 5 ? refuse("e2e_limit: 5 already", "54000") : refuse("e2e_malformed: there is room", "22023");
    const id = `c${wire.length}`;
    T.e2e_passkey_backups = [...T.e2e_passkey_backups.filter((c) => c.id !== a.p_replaces), { id, identity_id: a.p_identity_id, passkey_id: pk, backup: a.p_backup, created_at: at() }];
    return { data: id, error: null };
  }
  if (name === "e2e_create_channel") { T.channels.push({ id: a.p_channel_id, name: a.p_name, workspace_id: WS, hop_limit: 10, e2e: true }); return put(a.p_channel_id, a.p_upload); }
  if (name === "e2e_grant") return put(a.p_channel_id, a.p_upload);
  if (name === "e2e_save_state") T.e2e_states.push({ version: a.p_version, state: a.p_state });
  return { data: name === "e2e_outdated" || name === "search_messages" ? [] : null, error: null };
}
let authCb;
const tokens = []; // of the check for robots, as Auth got them
const passkey = {
  startAuthentication: async (x) => { tokens.push(x?.options?.captchaToken); return server.robots && x?.options?.captchaToken !== "a person" ? { data: null, error: Object.assign(new Error("captcha protection"), { code: "captcha_failed", status: 400 }) } : server.off ? { data: null, error: Object.assign(new Error("off"), { code: "passkey_disabled", status: 404 }) } : ({ data: { challenge_id: "ch", options: { challenge: "AAAA", rpId: "localhost" } }, error: null }); },
  verifyAuthentication: async (x) => { wire.push(["verify", structuredClone(x)]); if (server.verify) return { data: null, error: server.verify }; authCb("SIGNED_IN", session); authCb("INITIAL_SESSION", structuredClone(session)); return { data: {}, error: null }; }, // as supabase-js does: first it tells
  list: async () => ({ data: Object.entries(mineToo).map(([n, id]) => ({ id, friendly_name: `the ${n} one`, created_at: at() })), error: null }),
  startRegistration: async () => ({ data: { challenge_id: "ch", options: { challenge: "AAAA", rp: { id: "localhost", name: "Botdle" }, user: { id: "AAAA", name: "me", displayName: "me" }, pubKeyCredParams: [] } }, error: null }),
  verifyRegistration: async () => { mineToo.a = "pk-a"; return { data: { id: "pk-a", friendly_name: "the a one", created_at: at() }, error: null }; },
  delete: async ({ passkeyId }) => { for (const [n, id] of Object.entries(mineToo)) if (id === passkeyId) delete mineToo[n]; T.e2e_passkey_backups = T.e2e_passkey_backups.filter((c) => c.passkey_id !== passkeyId); return { data: null, error: null }; },
};
const sb = { from, rpc, removeChannel: () => {}, realtime: { setAuth: async () => {} },
  auth: { passkey, updateUser: async (x) => { wire.push(["updateUser", x]); return { data: {}, error: null }; }, onAuthStateChange: (cb) => { authCb = cb; }, getSession: async () => ({ data: { session }, error: null }), admin: { signOut: async () => { await server.hold.out; return { error: null }; } }, signOut: async () => { authCb("SIGNED_OUT", null); return { error: null }; } },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; } };
globalThis.indexedDB = { databases: async () => kept.keys.size || kept.left.size ? [{ name: "botdle-e2e" }] : [] };
globalThis.__mock = { createClient: () => sb };
globalThis.fetch = async (url, o) => { wire.push([String(url), o?.body]); return new Response(JSON.stringify(/auth\/v1\/settings$/.test(url) ? { passkeys_enabled: true } : { workspace: { id: WS, name: "W", owner_id: ME } })); };
fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "(() => {})(") + "\nglobalThis.__page = { S, waits: () => withPasskey };");
await import(path.join(tmp, "app.mjs"));
const { S, waits } = globalThis.__page, { takeHeld } = await import(path.join(tmp, "passkeys.js"));
const d = w.document, $ = (id) => d.getElementById(id), body = () => $("e2e-body"), row = () => $("me-e2e").textContent, toast = () => $("toast").textContent;
const button = (text, box = body()) => [...box.querySelectorAll("button")].find((x) => x.textContent.includes(text) && !x.hidden);
const press = async (text, box) => { const b = await until(() => { const x = button(text, box); return x && !x.disabled ? x : null; }); b?.click(); await wait(80); return b; };
const enter = async (text, box = null) => { const f = body().querySelector("form"); if (box !== null) f.querySelector("input[type=checkbox]").checked = box; f.querySelector("input").value = text; f.dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true })); await until(() => !body().querySelector("form button[disabled]")); await wait(80); };
// The same while Auth wants to know that a person is here: the check (human.js) is loaded for it, and gone afterwards.
for (const k of ["getComputedStyle", "addEventListener", "removeEventListener"]) globalThis[k] = w[k].bind(w);
const pressChecked = async (text) => {
  const frame = () => body().querySelector(".human-check iframe"), before = !!d.querySelector("#e2e-body iframe");
  server.robots = true; tokens.length = 0; await press(text); const there = await until(frame);
  const asked = tokens.join();
  w.dispatchEvent(new w.MessageEvent("message", { origin: "https://botdle.com", source: there?.contentWindow, data: { botdle: "human-check", state: "token", token: "a person" } }));
  await until(() => !frame()); await wait(80); server.robots = false;
  check(`「${text}」 with the check for robots on: loaded once Auth asks, the passkey goes with its token, and nothing of it stays`, !before && !!there && asked === "" && tokens.join() === ",a person" && !frame(), [before, !!there, tokens]);
};
const errors = () => [...body().querySelectorAll(".error")].map((n) => n.textContent).filter(Boolean).join(" ");
const none = () => body().querySelector(".e2e-none")?.textContent ?? "";
const added = () => wire.filter(([n]) => n === "e2e_add_passkey_backup").map(([, a]) => a);
const marks = () => wire.filter(([n, x]) => n === "updateUser" && "passkey_tip" in x.data).map(([, x]) => x.data.passkey_tip);
const close = () => $("e2e-sheet").querySelector(".sheet-close").click();
const settled = async () => { await until(() => !$("app").hidden && !!S.secretReady); await S.secretReady; await wait(120); };
const byMail = async () => { authCb("SIGNED_IN", session); authCb("INITIAL_SESSION", structuredClone(session)); await settled(); };
const byPasskey = async () => { await until(() => !$("login-passkey").hidden); $("login-passkey").click(); await until(() => !!S.session); await settled(); };
// Another device of the same person: nothing is left of the last one. `left`: what that one remembered when it signed out.
const elsewhere = async (left = null) => { authCb("SIGNED_OUT", null); await wait(); kept.keys.clear(); kept.rooms.clear(); kept.left.clear(); if (left) kept.left.set(ME, structuredClone(left)); w.localStorage.clear(); $("toast").textContent = ""; wire.length = 0; says = null; };
const snap = () => structuredClone(T), back = (was) => Object.assign(T, structuredClone(was));

// --- made for the first time by someone who signed in with a passkey: both at once
authCb("INITIAL_SESSION", null); await byPasskey();
check("signed in with a passkey, no keys yet: as before", S.secret?.vault.state === "new" && row().includes("還沒有鑰匙"), row());
await press("開始設定", $("me-e2e")); await press("產生我的救援碼"); const CODE = (await until(() => body().querySelector(".e2e-code code"))).textContent;
const tick = body().querySelector("form input[type=checkbox]");
check("the page of the code offers to let this passkey open them, ticked, and says who can read then", tick?.checked && body().textContent.includes("能用這支 passkey 的人，也讀得到你的 🔒 頻道") && body().querySelectorAll(".primary").length === 1, body().textContent);
await enter("A".repeat(32));
check("a wrong code: nothing is made, and nothing is locked for the passkey", errors().includes("打不開") && !added().length && !T.e2e_identities.length && !kept.keys.size, errors());
await enter(CODE);
check("made, and the passkey opens them too: it says so", kept.keys.size === 1 && added().length === 1 && T.e2e_passkey_backups.length === 1 && toast().includes("下次用這支 passkey 登入就能打開"), toast());
check("the copy is for this passkey, and names no other to go", added()[0].p_identity_id === "i1" && added()[0].p_replaces === null && added()[0].p_backup.passkey === credential("a") && added()[0].p_backup.user === ME, added()[0]);
check("what the passkey gave is let go of", S.secret.held === null && S.secret.asked === null && waits() === null && takeHeld() === null);

// A 🔒 channel with two in it, so that there are two lists of members, an old and a new one.
const ROOM = await S.secret.rooms.create(WS, "plans"), first = snap();
await S.secret.rooms.add(ROOM, { id: ANN, kind: "person", device: null, enc: ann.enc, sig: ann.sig }, false, await numberOf(ann));
check("(a channel with two lists of members)", S.secret.rooms.epoch(ROOM) === 2 && T.e2e_grants.length === 2);
const whole = snap();

// --- a new device
await elsewhere(); const askedBefore = asks; await byPasskey();
check("a new device: one press signs in and opens them", asks === askedBefore + 1 && S.secret.vault.state === "ready" && row().includes("可以讀") && toast() === "打開了，這台裝置可以讀 🔒 頻道", `${asks - askedBefore} ${row()} ${toast()}`);
check("... the private keys can be used and not read out", kept.keys.size === 1 && !kept.keys.get(ME).encPrivate.extractable && !kept.keys.get(ME).sigPrivate.extractable && await crypto.subtle.exportKey("jwk", kept.keys.get(ME).encPrivate).then(() => false, () => true));
check("... nothing was written to the server for it", !added().length && !wire.some(([n]) => n === "e2e_set_identity"));
check("... what the passkey gave is let go of", S.secret.held === null && waits() === null && takeHeld() === null);
check("... and the channel still has to be checked before writing", S.secret.status(ROOM).state === "confirm" && S.secret.banner(ROOM)[0].textContent.includes("先確認成員名單，才能在這裡發言"), S.secret.status(ROOM).state);

// The same checks as after the recovery code, whatever the server makes up: both ways next to each other.
const stoppedLeft = { channels: [{ channel: ROOM, stopped: true }], state: null };
const newest = whole.e2e_states.at(-1).state, forgedStates = async () => { // the server hands out another list for the same time
  const st = await e2e.openState(kept.keys.get(ME), newest); return e2e.sealState(kept.keys.get(ME), { ...st, version: st.version + 1, channels: st.channels.map((c) => ({ ...c, grant: Buffer.alloc(32, 7).toString("base64url") })) }); };
const forked = await forgedStates(), oldList = () => { T.e2e_channels = structuredClone(first.e2e_channels); T.e2e_grants = structuredClone(first.e2e_grants); T.e2e_roster = structuredClone(first.e2e_roster); };
const book = () => JSON.parse(w.localStorage.getItem("botdle.e2e") ?? "{}")[ROOM]?.[ME] ?? null;
const seen = () => ({ keys: S.secret.vault.state, status: S.secret.status(ROOM), epoch: S.secret.rooms?.epoch(ROOM), holds: book()?.holds ?? null, ok: book()?.ok ?? null, bar: S.secret.banner(ROOM)?.[0].textContent });
for (const [what, left, change, want] of [
  ["nothing wrong", null, () => {}, (x) => x.status.state === "confirm" && x.epoch === 2],
  ["a channel that had stopped here", stoppedLeft, () => {}, (x) => x.status.state === "stopped"],
  ["an older list of members", null, oldList, (x) => x.status.state !== "ready" && x.status.state !== "confirm"],
  ["an older list, and an older state too, where this device remembers a newer one", { channels: [], state: newest }, () => { oldList(); T.e2e_states = structuredClone(first.e2e_states); }, (x) => x.status.state !== "ready" && x.status.state !== "confirm"],
  ["two different lists for the same time", { channels: [], state: forked }, () => {}, (x) => x.status.state === "stopped" && x.holds?.some((h) => h.code === "fork")],
]) {
  const two = [];
  for (const way of ["code", "passkey"]) {
    back(whole); change(); await elsewhere(left);
    if (way === "passkey") await byPasskey(); else { await byMail(); await press("打開", $("me-e2e")); await enter(CODE); await until(() => S.secret.vault.state === "ready"); await wait(150); close(); }
    two.push(seen());
  }
  check(`${what}: opened with the passkey it is as after the recovery code`, JSON.stringify(two[0]) === JSON.stringify(two[1]) && two[1].keys === "ready" && want(two[1]), two);
}
back(whole);

// --- copies that must not open
const other = await e2e.createIdentity({ id: ME, kind: "person", device: null }), prfOf = (secret) => crypto.subtle.importKey("raw", createHmac("sha256", secret).update("botdle-e2e/v1/passkey-prf").digest(), "HKDF", false, ["deriveBits"]);
const [copy] = T.e2e_passkey_backups, aPhone = await prfOf("a on the phone");
const theirs = await e2e.createIdentity({ id: ANN, kind: "person", device: null });
const lies = {
  "a copy of keys that are over": { ...copy, backup: await e2e.createPasskeyBackup(ME, credential("a"), aPhone, other.secret) },
  "a copy of someone else": { ...copy, backup: await e2e.createPasskeyBackup(ANN, credential("a"), aPhone, theirs.secret) },
  "a copy of another passkey under the name of this one": { ...copy, backup: { ...await e2e.createPasskeyBackup(ME, credential("b"), aPhone, other.secret), passkey: credential("a") } },
  "a broken copy": { ...copy, backup: { ...copy.backup, ct: "AAAA" } },
  "a copy that is none": { ...copy, backup: null },
};
for (const [what, row_] of Object.entries(lies)) {
  await elsewhere(); T.e2e_passkey_backups = [row_]; await byPasskey();
  check(`${what}: signed in, and nothing is opened, kept or written`, !$("app").hidden && S.secret.vault.state === "locked" && !kept.keys.size && !added().length && T.e2e_passkey_backups[0] === row_, S.secret.vault.state);
}
for (const [what, bad] of Object.entries(lies)) if (what !== "a copy that is none") {
  await elsewhere(); T.e2e_passkey_backups = [copy, { ...bad, id: "c-bad", created_at: at() }]; await byPasskey();
  check(`${what} beside the right one: the right one opens`, S.secret.vault.state === "ready" && kept.keys.get(ME)?.contact.enc === whole.e2e_identities[0].enc);
}

// --- after new keys were made, the old passkey backups are no longer used
const leaveHere = async () => { $("signout").click(); await until(() => $("ask").open); $("ask-yes").click(); await until(() => $("app").hidden); await wait(); $("toast").textContent = ""; };
const encHere = () => kept.keys.get(ME)?.contact.enc, ENC = whole.e2e_identities[0].enc;
back(whole); await elsewhere(); await byPasskey();
check("signed in with the passkey: it opens them as always", S.secret.vault.state === "ready" && encHere() === ENC && !kept.left.size);
await leaveHere(); const leftBefore = structuredClone(kept.left.get(ME));
check("(signed out)", !kept.keys.size && !!leftBefore?.state);
await byPasskey();
check("never any new keys, signed out and in again: the passkey opens them as always", S.secret.vault.state === "ready" && encHere() === ENC && toast() === "打開了，這台裝置可以讀 🔒 頻道", toast());
const codeAnew = await S.secret.vault.begin(); await S.secret.vault.finish(codeAnew, { passkey: credential("a"), prf: aPhone }); await S.secret.reload();
const anew = snap(), ENC2 = anew.e2e_identities.at(-1).enc;
check("(new keys, and a new copy of them)", S.secret.vault.state === "ready" && encHere() === ENC2 && ENC2 !== ENC && anew.e2e_passkey_backups.length === 1 && anew.e2e_passkey_backups[0].identity_id === "i2");
await leaveHere(); const leftAnew = structuredClone(kept.left.get(ME));
await byPasskey();
check("new keys, and signed out and in again: the passkey opens the new ones", S.secret.vault.state === "ready" && encHere() === ENC2);
back(whole); await elsewhere(leftAnew); await byPasskey();
check("after new keys were made, an old passkey backup: signed in, and it is not used", !$("app").hidden && S.secret.vault.state === "locked" && !kept.keys.size, S.secret.vault.state);
check("... it doesn't say that they are open", !toast().includes("打開了"), toast());
check("... everything else stays as it is", JSON.stringify(kept.left.get(ME)) === JSON.stringify(leftAnew) && !added().length && JSON.stringify(T.e2e_passkey_backups) === JSON.stringify(whole.e2e_passkey_backups));
await press("輸入救援碼", $("me-e2e"));
check("... the recovery code is asked for", row().includes("輸入當時存下的救援碼") && body().textContent.includes("請輸入救援碼") && !!body().querySelector("form input"), body().textContent); close();
back(whole); await elsewhere(); await byPasskey(); kept.full = true; const codeFull = await S.secret.vault.begin(); await S.secret.vault.finish(codeFull).catch(() => {}); kept.full = false;
authCb("SIGNED_OUT", null); await wait(); back(whole); await byPasskey();
check("... nor when the new ones couldn't be stored here", S.secret.vault.state === "locked" && !kept.keys.size, S.secret.vault.state);
back(anew); await elsewhere(); await byPasskey(); authCb("SIGNED_OUT", null); await wait(); back(whole); await byPasskey(); const stood = S.secret.vault.state, passed = await S.secret.vault.openWith({ passkey: credential("a"), prf: aPhone });
$("me-e2e").querySelector("button").click(); await wait(80);
check("other keys are here: a passkey doesn't take their place, only the recovery code does", stood === "replaced" && !passed && encHere() === ENC2 && !button("用 passkey 打開") && !!body().querySelector("form input"), `${stood} ${passed}`); close();
back(anew); await elsewhere(leftBefore); await byPasskey();
check("new keys made on another device: the passkey alone doesn't open them here", S.secret.vault.state === "locked" && !kept.keys.size && !toast().includes("打開了"), toast());
await press("輸入救援碼", $("me-e2e")); if (body().querySelector("form")) await enter(codeAnew, false);
check("... the new recovery code does", S.secret.vault.state === "ready" && encHere() === ENC2, errors());
await leaveHere(); await byPasskey();
check("... and after the next signing out the passkey does again", S.secret.vault.state === "ready" && encHere() === ENC2 && toast() === "打開了，這台裝置可以讀 🔒 頻道", toast());

// --- a passkey whose copy doesn't open, as on a second device: words, the code, and nothing overwritten
back(whole); await elsewhere(); device = { passkey: "a", prf: "a on the laptop" }; await byPasskey();
check("a copy that doesn't open here: signed in, and the recovery code is asked for as before", !$("app").hidden && row().includes("輸入當時存下的救援碼"), row());
await press("輸入救援碼", $("me-e2e"));
check("... it says that this passkey couldn't open them, in words", body().textContent.includes("這支 passkey 這次打不開") && body().querySelector("form input[type=checkbox]")?.checked && body().textContent.includes("能用這支 passkey 的人"), body().textContent);
check("... and the copy that is there stays as it is", !added().length && JSON.stringify(T.e2e_passkey_backups) === JSON.stringify(whole.e2e_passkey_backups));
close(); await press("輸入救援碼", $("me-e2e")); await enter("B".repeat(32));
check("... a wrong code: nothing kept, nothing added", errors().includes("打不開你的鑰匙") && !kept.keys.size && !added().length, errors());
await enter(CODE);
check("... the right one: opened, and one more copy, beside the old one", S.secret.vault.state === "ready" && T.e2e_passkey_backups.length === 2 && added()[0].p_replaces === null && JSON.stringify(T.e2e_passkey_backups[0]) === JSON.stringify(whole.e2e_passkey_backups[0]) && toast().includes("不用救援碼"), toast());
check("... what the passkey gave is let go of", S.secret.held === null && S.secret.asked === null);
const laptop = snap(); await elsewhere(); await byPasskey();
const laptopOpens = S.secret.vault.state; await elsewhere(); device = { passkey: "a", prf: "a on the phone" }; await byPasskey();
check("... from then on it opens on both devices", laptopOpens === "ready" && S.secret.vault.state === "ready");

// --- not ticked
back(whole); T.e2e_passkey_backups = []; await elsewhere(); await byPasskey(); await press("輸入救援碼", $("me-e2e"));
check("a passkey without a copy: it says that this time the code is needed", body().textContent.includes("這支 passkey 還不能打開 🔒 頻道"), body().textContent);
await enter(CODE, false);
check("not ticked: opened, nothing added, and what the passkey gave is let go of", S.secret.vault.state === "ready" && !added().length && S.secret.held === null && toast() === "打開了，這台裝置可以讀 🔒 頻道", toast());

back(whole); T.e2e_passkey_backups = []; await elsewhere(); await byPasskey(); await press("輸入救援碼", $("me-e2e")); server.down = "e2e_states"; await enter(CODE, false); server.down = null;
check("... also when the channels can't be read after that", kept.keys.size === 1 && toast().includes("現在讀不到") && S.secret.held === null && S.secret.asked === null, toast());

// --- five copies: the oldest one goes, and it says so first
const five = async () => { back(laptop); while (T.e2e_passkey_backups.length < 5) T.e2e_passkey_backups.push({ ...copy, id: `more${T.e2e_passkey_backups.length}`, created_at: at() }); T.e2e_passkey_backups.push({ ...copy, id: "of-b", passkey_id: "pk-b", backup: { ...copy.backup, passkey: credential("b") }, created_at: "2020-01-01T00:00:00Z" }); };
await five(); await elsewhere(); device = { passkey: "a", prf: "a on a sixth device" }; await byPasskey(); await press("打開", $("me-e2e"));
const boxIn = body().querySelector("form input[type=checkbox]"), heard = boxIn.getAttribute("aria-describedby").split(" ").map((x) => $(x)?.textContent ?? "").join("|");
check("... and a screen reader says with the box who can read then, and what goes", heard.includes("也讀得到你的 🔒 頻道") && heard.includes("最舊的那份"), heard);
check("five copies already: it says that the oldest one goes, and since when it is there", /備份滿了，設定時會換掉最舊的那份（2026年12月\d+日存的）/.test(body().textContent), body().textContent);
await enter(CODE);
check("... the oldest one of this passkey is named, and only that one goes", added().length === 1 && added()[0].p_replaces === copy.id && T.e2e_passkey_backups.length === 6 && !T.e2e_passkey_backups.some((c) => c.id === copy.id) && T.e2e_passkey_backups.some((c) => c.id === "of-b"), added());

// --- the keys are restored, and only the passkey can't be added
for (const [what, set, text] of [["the passkey was deleted", refuse("e2e_passkey_gone: x"), "不在這個帳號裡"], ["not for this account", refuse("e2e_off: x", "42501"), "現在還不能用"], ["the network is gone", refuse("Failed to fetch"), "連不到伺服器"], ["five by now", refuse("e2e_limit: x", "54000"), "再試一次"]]) {
  back(whole); T.e2e_passkey_backups = []; await elsewhere(); await byPasskey(); server.refuse = set; await press("輸入救援碼", $("me-e2e")); await enter(CODE); server.refuse = null;
  check(`not added, ${what}: the keys stay, and it says why`, S.secret.vault.state === "ready" && kept.keys.size === 1 && toast().includes("鑰匙已經在這台裝置了") && toast().includes(text) && S.secret.held === null && !$("e2e-sheet").open, toast());
}

// --- a server that knows nothing of it yet: everything as it was
back(whole); await elsewhere(); server.missing = true; await byPasskey();
check("no such table yet: as before, without a word of passkeys", S.secret.vault.state === "locked" && row().includes("輸入當時存下的救援碼") && !toast(), `${row()} ${toast()}`);
await press("輸入救援碼", $("me-e2e"));
check("... the page of the code is the one from before", body().querySelector("p").textContent === "你設定過 🔒 頻道了。輸入當時存下的救援碼，就能在這台裝置用。" && !/passkey/i.test(body().textContent) && !body().querySelector("input[type=checkbox]"), body().textContent);
await enter(CODE);
check("... and opens as before, with nothing tried", S.secret.vault.state === "ready" && !added().length && toast() === "打開了，這台裝置可以讀 🔒 頻道", toast());
await press("查看鑰匙", $("me-e2e")); await wait(100);
check("... no button for passkeys on the page of the keys", !button("讓 passkey")); close();
server.missing = false; back(whole); T.e2e_passkey_backups = []; await elsewhere(); await byPasskey(); server.missing = true; await press("輸入救援碼", $("me-e2e")); await enter(CODE);
check("the table is there and the function isn't: the keys are restored, and one sentence", S.secret.vault.state === "ready" && toast().includes("現在還不能用"), toast()); server.missing = false;

// --- signed in in another way: a button
back(whole); await elsewhere(); device = { passkey: "a", prf: "a on the phone" }; await byMail();
check("signed in by mail, with a passkey that opens them: the row says so", row().includes("用 passkey 或救援碼") && S.secret.vault.state === "locked", row());
check("... and so does the bar over the message box", S.secret.banner(ROOM)[0].textContent.includes("用 passkey 或救援碼") && S.secret.banner(ROOM)[1].textContent === "打開");
await press("打開", $("me-e2e"));
check("... the passkey comes first, the code below it, and one of the two buttons stands out", body().querySelectorAll(".primary").length === 1 && body().querySelector(".primary").textContent === "用 passkey 打開" && !!body().querySelector("form input"), body().textContent);
for (const [what, name, text] of [["cancelled, too late, or none here", "NotAllowedError", "沒有完成"], ["an address passkeys aren't for", "SecurityError", "現在不能用 passkey"]]) {
  says = name; await press("用 passkey 打開"); const b = button("用 passkey 打開");
  check(`... ${what}: words, and the page can be used on`, errors().includes(text) && b && !b.disabled && !kept.keys.size, errors());
}
says = null; server.off = true; await press("用 passkey 打開");
check("... switched off at the server: words", errors().includes("現在不能用 passkey"), errors()); server.off = false;
device = { passkey: "a", prf: null }; await press("用 passkey 打開");
check("... a passkey that can't do it: words, not a silent nothing", none().startsWith("「the a one」在這個瀏覽器打不開 🔒 頻道，登入不受影響") && !errors() && !button("用 passkey 打開").disabled, `${none()} / ${errors()}`);
check("... it opens them in another browser: that one or the code, no word of adding one, no button", none().endsWith("請用原本的瀏覽器，或輸入救援碼。") && !button("新增 passkey") && !!body().querySelector("form input"), none());
let go; holding = new Promise((r) => { go = r; }); device = { passkey: "a", prf: "a on the phone" }; const n0 = asks; button("用 passkey 打開").click(); button("用 passkey 打開").click(); await wait();
check("... pressed twice: asked once", asks === n0 + 1); close(); await wait(); go(); holding = null; await wait(150);
check("... closed while the browser waits: nothing opens and nothing is left", S.secret.vault.state === "locked" && !kept.keys.size && S.secret.asked === null && !$("e2e-sheet").open);
device = { passkey: "b", prf: "b" }; await press("打開", $("me-e2e")); await press("用 passkey 打開");
check("... one that has no copy: it says so, and offers another one, or to let it with the code", body().textContent.includes("這支 passkey 還沒設定好。輸入救援碼就能用它，或換你設定過的那支。") && !body().textContent.includes("打不開") && body().querySelector("form input[type=checkbox]")?.checked && !added().length, body().textContent);
close(); check("... closed there: what it gave is let go of", S.secret.asked === null);
device = { passkey: "a", prf: "a on the phone" }; await press("打開", $("me-e2e")); await pressChecked("用 passkey 打開"); await until(() => S.secret.vault.state === "ready"); await wait(100);
check("... the right one opens them, and says so", kept.keys.size === 1 && toast() === "打開了，這台裝置可以讀 🔒 頻道" && !kept.keys.get(ME).encPrivate.extractable && S.secret.asked === null, toast());
check("... it was not a sign-in", !wire.some(([n]) => n === "verify"));

// --- a passkey that gives nothing for 🔒: which one it is, only when that is certain
{ const locked = async () => { await elsewhere(); await byMail(); await press("打開", $("me-e2e")); await press("用 passkey 打開"); await until(none); await wait(30); };
  const list = passkey.list;
  for (const [what, id, set, name] of [["it has a copy", "a", () => {}, "the a one"], ["it has none, also when it is the only such one in the list", "b", () => {}, null], ["it isn't in the list at all", "stranger", () => {}, null],
    ["it has a copy and no name", "a", () => { passkey.list = async () => ({ data: [{ id: "pk-a" }, { id: "pk-b", friendly_name: "the b one" }], error: null }); }, null], ["it has a copy and the list can't be read", "a", () => { passkey.list = async () => ({ data: null, error: new Error("no") }); }, null]]) {
    back(whole); set(); device = { passkey: id, prf: null }; await locked();
    check(`gives nothing, ${what}: ${name ? "named" : "said without a name"}`, none().includes("打不開 🔒 頻道，登入不受影響") && (name ? none().startsWith(`「${name}」在這個瀏覽器`) : none().startsWith("這支 passkey 在這個瀏覽器")), none());
    check(`... ${id === "a" ? "to use it where it was set up, and no button" : "to add another one, and the button for it"}`, id === "a" ? none().includes("原本的瀏覽器") && !button("新增 passkey") : none().includes("Google 密碼管理工具或 Apple 的「密碼」，再輸入一次救援碼") && !none().includes("原本的") && !!button("新增 passkey"), none());
    passkey.list = list; close();
  }
  let answer; passkey.list = () => new Promise((ok) => { answer = async () => ok(await list()); }); device = { passkey: "a", prf: null }; await locked();
  check("the list takes its time: the words are there before", none().startsWith("這支 passkey"), none()); await answer(); await wait(30); check("... and the name comes when it does", none().startsWith("「the a one」"), none()); passkey.list = list; close();
  device = { passkey: "b", prf: null }; await locked();
  const box = body().querySelector(".e2e-none"); check("a screen reader hears it, and it doesn't look like an error", box.getAttribute("role") === "status" && !box.querySelector(".error") && !errors());
  let into = 0; const hold = []; w.HTMLElement.prototype.scrollIntoView = function () { if (this.id === "passkeys") into++; }; const before = made; passkey.list = () => new Promise((ok) => { hold.push(async () => ok(await list())); });
  const register = passkey.verifyRegistration; passkey.verifyRegistration = async () => { mineToo.n = "pk-n"; return { data: { id: "pk-n", friendly_name: "a new one", created_at: at() }, error: null }; };
  await press("新增 passkey"); await until(() => made > before, 1000);
  check("the button: the settings, and the browser is asked at once, without the list", made === before + 1 && !$("e2e-sheet").open && $("settings-sheet").open && !$("set-me").hidden, `${made - before}`);
  passkey.list = list; await Promise.all(hold.map((f) => f())); await until(() => into); check("... with the list of passkeys in sight", !!into && $("passkeys").querySelectorAll("li").length === 3 && toast().includes("加好了"), `${into} ${toast()}`);
  check("... and this account has keys: whether it opens 🔒 is said", $("passkeys-note")?.textContent.includes("試一次就知道") && !toast().includes("🔒"), `${$("passkeys-note")?.textContent} ${toast()}`);
  passkey.verifyRegistration = register; delete mineToo.n; $("settings-sheet").close(); w.HTMLElement.prototype.scrollIntoView = () => {};
  device = { passkey: "b", prf: "b" }; await press("打開", $("me-e2e")); device.prf = null; await press("用 passkey 打開"); await until(none); device.prf = "b"; await press("用 passkey 打開"); check("tried again with one that gives something: the words are gone", !none(), none()); close();
  back(whole); device = { passkey: "a", prf: "a on the phone" }; }

// --- one was added that can open them: the step that is left, on a device that is locked and on one that has the keys
{ const register = passkey.verifyRegistration, note = () => $("passkeys-note")?.textContent ?? "", LEFT = "還差一步：到「🔒 頻道的鑰匙」選這支 passkey，再輸入一次救援碼。";
  passkey.verifyRegistration = async () => { mineToo.c = "pk-c"; return { data: { id: "pk-c", friendly_name: "the c one", created_at: at() }, error: null }; }; adds = { prf: { enabled: true } };
  const add = async () => { delete mineToo.c; $("set-open").click(); await until(() => $("passkeys-add") && !$("passkeys-add").disabled); await wait(50); $("passkeys-add").click(); await until(() => mineToo.c && note()); $("settings-sheet").close(); };
  back(whole); await elsewhere(); await byMail(); await add();
  check("added one that can, on a locked device: one step is left", S.secret.vault.state === "locked" && note() === LEFT && !toast().includes("🔒"), `${note()} ${toast()}`);
  device = { passkey: "c", prf: "c" }; await press("打開", $("me-e2e")); await press("用 passkey 打開");
  check("... picked there: not set up yet, not that it can't", body().querySelector("p").textContent === "這支 passkey 還沒設定好。輸入救援碼就能用它，或換你設定過的那支。", body().textContent);
  await enter(CODE);
  check("... the recovery code once: they are open, this one opens them too, and nothing is left to do", S.secret.vault.state === "ready" && T.e2e_passkey_backups.some((c) => c.passkey_id === "pk-c") && !note(), note());
  await elsewhere(); await byPasskey(); check("... and on the next device it does", S.secret.vault.state === "ready" && !note(), S.secret.vault.state);
  back(whole); await elsewhere(); await byMail(); await add(); await press("打開", $("me-e2e")); await enter(CODE);
  check("... the code alone, without picking it: the keys are here, and the step is still left", S.secret.vault.state === "ready" && !added().length && note() === LEFT, note());
  back(whole); device = { passkey: "a", prf: "a on the phone" }; await elsewhere(); await byPasskey(); await add();
  check("added one that can, on a device that has the keys: the same step is left", S.secret.vault.state === "ready" && note() === LEFT, note());
  device = { passkey: "c", prf: "c" }; await press("查看鑰匙", $("me-e2e")); await until(() => button("讓 passkey")); await press("讓 passkey"); await press("選 passkey"); await until(() => body().querySelector("form")); await enter(CODE);
  check("... picked, and the recovery code once: it opens them", T.e2e_passkey_backups.some((c) => c.passkey_id === "pk-c") && !note(), `${note()} ${errors()}`); close();
  // One whose copy doesn't open here, while another one has one too: that is not one that was never set up.
  mineToo.b = "pk-b"; T.e2e_passkey_backups.push({ ...T.e2e_passkey_backups[0], id: "c-b", passkey_id: "pk-b", backup: { ...T.e2e_passkey_backups[0].backup, passkey: credential("b") } }); device = { passkey: "a", prf: "a on another device" }; await elsewhere(); await byPasskey(); await press("打開", $("me-e2e"));
  check("one whose copy doesn't open: that it can't, as before", body().querySelector("p").textContent.includes("這支 passkey 打不開 🔒 頻道，但你設定過別支"), body().textContent); close();
  passkey.verifyRegistration = register; adds = {}; delete mineToo.c; back(whole); }

// --- signed in with one that has no copy, and another one has
await elsewhere(); device = { passkey: "b", prf: "b" }; await byPasskey();
check("signed in with a passkey that doesn't open them, and another one does: the row says so", S.secret.vault.state === "locked" && row().includes("用 passkey 或救援碼"), row());
await press("打開", $("me-e2e"));
check("... another passkey comes first, then the code, and this one can still be let", body().querySelector(".primary")?.textContent === "換一支 passkey 打開" && body().textContent.includes("換你設定過的那支") && body().querySelector("form input[type=checkbox]")?.checked, body().textContent);
await press("救援碼不見了"); check("... and before making new keys it says to try the others", body().querySelector("p").textContent.includes("先試試你的每一支 passkey"), body().textContent);
await press("返回"); device = { passkey: "a", prf: "a on the phone" }; await pressChecked("換一支 passkey 打開"); await until(() => S.secret.vault.state === "ready"); await wait(100);
check("... the other one opens them, and nothing was added", kept.keys.size === 1 && !added().length && S.secret.held === null && S.secret.asked === null, toast());

// --- the recovery code of keys that are over, and the server hands out their backup as that of the ones now
{ const old = await e2e.createBackup(ME, other.secret), was = T.e2e_backups; T.e2e_backups = [{ ...was[0], backup: old.backup }]; const before = kept.saves;
  for (const [what, f] of [["restoring", () => S.secret.vault.restore(old.code)], ["checking the code", () => S.secret.vault.tryCode(old.code)], ["letting a passkey", () => S.secret.vault.addPasskey(old.code, { passkey: credential("a"), prf: aPhone })]])
    check(`a backup of other keys, and the code that opens it: ${what} is refused`, await f().then(() => false, (e) => e.code === "recovery_failed") && kept.saves === before && !added().length);
  T.e2e_backups = was; }

// --- a device that has the keys: letting a passkey open them
{ const was = passkey.list; passkey.list = async () => ({ data: [], error: null }); await press("查看鑰匙", $("me-e2e")); await until(() => body().textContent.includes("新增一支") && ![...body().querySelectorAll(".help")].find((n) => n.textContent.includes("新增一支")).hidden);
  const says_ = [...body().querySelectorAll(".help")].find((n) => n.textContent.includes("新增一支"));
  check("no passkey yet: no button that could only fail, it says to add one first", says_ && !says_.hidden && !button("讓 passkey"), body().textContent); close(); passkey.list = was; }
T.e2e_passkey_backups = []; await S.secret.lookCopies(); close();
const toPick = async () => { await press("查看鑰匙", $("me-e2e")); await until(() => button("讓 passkey")); await press("讓 passkey"); };
wire.length = 0; await toPick();
check("the page before says what it does, who can read then, and that the code is needed", ["不用輸入救援碼", "能用這支 passkey 的人", "再輸入一次救援碼"].every((x) => body().textContent.includes(x)) && body().querySelectorAll(".primary").length === 1, body().textContent);
await pressChecked("選 passkey"); await until(() => body().querySelector("form"));
check("the passkey alone adds nothing: the recovery code is asked for", !!body().querySelector("form input") && !added().length && !T.e2e_passkey_backups.length);
await enter("C".repeat(32));
check("a wrong code: words, and nothing was even sent", errors().includes("打不開你的鑰匙") && !added().length, errors());
const held = { passkey: credential("a"), prf: aPhone };
for (const typed of ["C".repeat(32), "", undefined, null]) check(`without the recovery code (${typed}) nothing can be added, not even by a device that has the keys`, await S.secret.vault.addPasskey(typed, held).then(() => false, (e) => ["recovery_failed", "bad_recovery_code"].includes(e.code)) && !added().length);
const signedInOnly = new Vault(sb, ME); kept.hidden = kept.keys.get(ME); kept.keys.clear(); await signedInOnly.load(); // someone with only the sign-in
for (const [what, f] of [["adding", () => signedInOnly.addPasskey("D".repeat(32), held)], ["restoring", () => signedInOnly.restore("D".repeat(32), held)]]) check(`only signed in, no code and no keys: ${what} is refused before anything is sent`, await f().then(() => false, () => true) && !added().length && !kept.keys.size);
check("the private keys of the device are of no use for it: they can't be read out", await e2e.createPasskeyBackup(ME, credential("a"), aPhone, { enc: kept.hidden.encPrivate, sig: kept.hidden.sigPrivate }).then(() => false, () => true));
kept.keys.set(ME, kept.hidden); await enter(CODE);
check("the right code: added, it says so, and it is the page of the keys again", T.e2e_passkey_backups.length === 1 && toast().includes("也能打開 🔒 頻道") && S.secret.page === "ready" && S.secret.asked === null, toast());
await until(() => button("讓 passkey")); await press("讓 passkey"); wire.length = 0; await press("選 passkey"); await wait(80);
check("the same one again: it says that it opens them already, and adds nothing", errors().includes("已經能打開") && !body().querySelector("form") && !added().length && S.secret.asked === null, errors());
device = { passkey: "stranger", prf: "x" }; await press("選 passkey"); await until(() => body().querySelector("form")); await enter(CODE);
check("a passkey of another account: words", errors().includes("不在這個帳號裡") && T.e2e_passkey_backups.length === 1, errors()); close();
check("closed half way: nothing is left of it", S.secret.asked === null && !body().childElementCount);
await five(); await S.secret.lookCopies(); device = { passkey: "a", prf: "a on a sixth device" }; await toPick(); await press("選 passkey"); await until(() => body().querySelector("form"));
check("five already: said before the button, which says it too", body().textContent.includes("換掉最舊的那份") && body().querySelector("form .primary").textContent.includes("換掉最舊的"), body().textContent);
T.e2e_passkey_backups = T.e2e_passkey_backups.filter((c) => c.id !== copy.id); T.e2e_passkey_backups.push({ ...copy, id: "newer", created_at: at() }); wire.length = 0; await enter(CODE);
check("changed elsewhere meanwhile: nothing goes that wasn't named, it says so and names the other one", added().length === 1 && toast().includes("再試一次") && S.secret.page === "passkey_code" && T.e2e_passkey_backups.length === 6 && S.secret.asked !== null, `${toast()} ${S.secret.page}`);
await enter(CODE);
check("... again: now that one goes", T.e2e_passkey_backups.length === 6 && added()[1]?.p_replaces === laptop.e2e_passkey_backups[1].id && toast().includes("設定好了"), toast()); close();

await five(); T.e2e_passkey_backups = T.e2e_passkey_backups.map((c, i) => ({ ...c, id: `id${9 - i}`, created_at: c.passkey_id === "pk-b" ? c.created_at : "2026-12-01T00:00:00Z" })); await S.secret.lookCopies();
check("made at the same moment: the lowest id counts as the oldest, as in the database", S.secret.vault.oldestOf(held)?.id === "id5", S.secret.vault.oldestOf(held)?.id);

// --- the list of passkeys knows which ones open them
back(whole); await S.secret.lookCopies(); $("set-open").click(); await until(() => $("passkeys").querySelectorAll("li").length === 2); await wait(100);
const marked = () => [...$("passkeys").querySelectorAll("li")].filter((n) => n.textContent.includes("也能打開 🔒 頻道")).map((n) => n.dataset.id).join();
check("the list of passkeys marks the one that opens them", marked() === "pk-a", marked());
[...$("passkeys").querySelectorAll('[data-id="pk-a"] button')].at(-1).click(); await wait(); $("ask-yes").click(); await until(() => S.secret.vault.copies.length === 0);
check("deleted there: it is not counted any more here", S.secret.opens().size === 0 && !marked()); mineToo.a = "pk-a"; $("settings-sheet").close();

// --- new keys: the copies of the old ones are over
back(whole); device = { passkey: "a", prf: "a on the phone" }; await S.secret.lookCopies(); await press("查看鑰匙", $("me-e2e")); await press("換一組新的鑰匙");
check("new keys: it says that the passkeys have to be set up again", body().textContent.includes("passkey 要刪掉，再加新的"), body().textContent); close();
$("signout").click(); await wait();
check("signing out: it says that such a passkey opens them again, and that the code is needed otherwise", $("ask-text").textContent.includes("用設定過的 passkey 登入") && $("ask-text").textContent.includes("救援碼"), $("ask-text").textContent);
$("ask-yes").click(); await until(() => $("app").hidden);
check("... and takes the keys off the device as before", !kept.keys.size && kept.left.has(ME));
await byPasskey(); check("... signing in with the passkey opens them again", S.secret.vault.state === "ready" && kept.keys.size === 1);

// --- keys here already, or changed elsewhere: what the passkey gave is of no use
authCb("SIGNED_OUT", null); await wait(); const saves = kept.saves; await byPasskey();
check("the keys are here already: nothing is opened anew, and what the passkey gave is let go of", S.secret.vault.state === "ready" && kept.saves === saves && S.secret.held === null);
authCb("SIGNED_OUT", null); await wait(); T.e2e_identities[0].retired_at = at(); T.e2e_identities.push({ id: "i9", user_id: ME, enc: other.identity.contact.enc, sig: other.identity.contact.sig, created_at: at(), retired_at: null });
T.e2e_passkey_backups = [{ ...copy, identity_id: "i9", backup: await e2e.createPasskeyBackup(ME, credential("a"), await prfOf("a on the phone"), other.secret) }]; device = { passkey: "a", prf: "a on the phone" }; await byPasskey();
check("changed elsewhere: the warning, and the keys here are not replaced by themselves", S.secret.vault.state === "replaced" && kept.keys.get(ME).contact.enc === whole.e2e_identities[0].enc && S.secret.held === null && row().includes("在別的地方換過"), row());

// --- an account that may not use 🔒, a sign-in that failed, an error, and someone who leaves
back(whole); await elsewhere(); server.allowed = false; await byPasskey();
check("an account that may have no keys: signed in, and what the passkey gave is let go of", !S.secret && !$("me-e2e") && waits() === null && takeHeld() === null && !wire.some(([n]) => n.includes("backup"))); server.allowed = true;
// Whether it may could not be asked: that is no "no". What the passkey gave waits for the answer, and not longer.
const asked = () => wire.filter(([n]) => n === "e2e_access").length, settingsAsk = async () => { const n = asked(); $("set-open").click(); await until(() => asked() > n); await wait(150); $("settings-sheet").close(); };
await elsewhere(); server.down = "e2e_access"; await byPasskey(); const unasked = !S.secret && !$("me-e2e") && !!await waits(); let touches = asks;
await settingsAsk(); const still = !!await waits(); server.down = null; await settingsAsk(); await until(() => S.secret?.vault.state === "ready");
check("no answer whether it may: asked again later, the passkey opens them without being touched again", unasked && still && S.secret?.vault.state === "ready" && asks === touches && toast().includes("打開了"), [unasked, still, S.secret?.vault.state, asks - touches]);
check("... and then nothing of it waits any more", waits() === null && S.secret.held === null);
await elsewhere(); server.down = "e2e_access"; await byPasskey(); server.down = null; server.allowed = false; const before = !!await waits(); await settingsAsk();
check("no answer at first, and then no: let go of", before && !S.secret && waits() === null); server.allowed = true;
await elsewhere(); server.down = "e2e_access"; await byPasskey(); const kept_ = !!await waits(); authCb("SIGNED_OUT", null); await wait();
check("no answer, and they sign out: let go of", kept_ && waits() === null && takeHeld() === null); await byMail();
check("... and who signs in by mail next opens nothing by it", !S.secret && await waits() === null); server.down = null;
// Their plan is over, or they are off the list, but they have keys: a passkey works for them as before.
await elsewhere(); server.over = true; await byPasskey();
check("may open no new channel, with keys: the passkey opens them", S.secret?.vault.state === "ready" && S.lock.open === false && toast().includes("打開了"), S.secret?.vault.state);
mineToo.b = "pk-b"; device = { passkey: "b", prf: "b on the phone" }; T.e2e_passkey_backups = T.e2e_passkey_backups.filter((c) => c.passkey_id !== "pk-b"); await S.secret.lookCopies(); wire.length = 0;
await press("查看鑰匙", $("me-e2e")); await press("讓 passkey 打開"); await press("選 passkey"); await until(() => body().querySelector("form input")); await enter(CODE);
check("... another passkey is let open them", added().length === 1 && S.secret.opens().has("pk-b"), added().length); close();
$("set-open").click(); await until(() => $("passkeys").querySelector('[data-id="pk-b"] button')); [...$("passkeys").querySelectorAll('[data-id="pk-b"] button')].at(-1).click(); await wait(); $("ask-yes").click(); await until(() => !S.secret.opens().has("pk-b"));
check("... and taken away again, the other one stays", !S.secret.opens().has("pk-b") && S.secret.opens().has("pk-a")); $("settings-sheet").close();
mineToo.b = "pk-b"; server.over = false; device = { passkey: "a", prf: "a on the phone" }; back(whole);
await elsewhere(); server.verify = Object.assign(new Error("no"), { code: "webauthn_verification_failed", status: 400 }); await until(() => !$("login-passkey").hidden); $("login-passkey").click(); await wait(200);
check("a sign-in that Auth refuses leaves nothing for the next one", takeHeld() === null && !S.session); server.verify = null; await byMail();
check("... who signs in by mail then opens nothing by it", S.secret.vault.state === "locked" && S.secret.held === null);
await elsewhere(); kept.full = true; await byPasskey(); kept.full = false;
check("the keys can't be stored: signed in all the same, with the recovery code to go on", S.secret.vault.state === "locked" && !$("app").hidden && row().includes("救援碼"), row());
await elsewhere(); server.down = "e2e_identities"; await byPasskey(); const downRow = row(); server.down = null; await press("再試一次", $("me-e2e")); await until(() => S.secret.vault.state === "ready");
check("the keys can't be asked for at first: tried again, the passkey opens them", downRow.includes("讀不到") && S.secret.vault.state === "ready" && S.secret.held === null, downRow);
await elsewhere(); let free; server.hold.e2e_passkey_backups = new Promise((r) => { free = r; }); await until(() => !$("login-passkey").hidden); $("login-passkey").click(); await until(() => !!S.session); await wait(200); authCb("SIGNED_OUT", null); await wait(); server.hold = {}; free(); await wait(200);
check("signed out before they were open: no keys come onto the device afterwards", !kept.keys.size && !S.secret && waits() === null, String(kept.keys.size));

await elsewhere(); server.down = "channels"; await until(() => !$("login-passkey").hidden); $("login-passkey").click(); const retry = await until(() => [...d.querySelectorAll("button")].find((x) => x.textContent === "再試一次" && !x.closest("[hidden]"))); server.down = null; retry?.click(); await settled();
check("the page couldn't be loaded at first: tried again, the passkey still opens them", !!retry && S.secret.vault.state === "ready" && toast().includes("打開了"), `${!!retry} ${S.secret?.vault.state}`);

// --- signing out always takes the keys away, also those that are only just coming
const pressOut = async () => { $("signout").click(); await wait(); };
const outYes = async () => { await until(() => $("ask").open); $("ask-yes").click(); await until(() => $("app").hidden); await wait(200); };
await elsewhere(); server.hold.e2e_passkey_backups = new Promise((r) => { free = r; }); await until(() => !$("login-passkey").hidden); $("login-passkey").click(); await until(() => !$("app").hidden && !!S.secretReady); await wait(100);
await pressOut(); const during = [$("signout").disabled, $("ask").open, $("app").hidden]; $("signout").click(); server.hold = {}; free(); await until(() => $("ask").open || $("app").hidden);
check("signing out while the passkey opens them: it waits, and then asks as always", during.join() === "true,false,false" && $("ask").open && kept.keys.size === 1 && !$("signout").disabled, [during, $("ask").open]);
let shut = 0; $("ask").addEventListener("close", () => shut++); $("signout").click(); await wait();
check("... pressed again meanwhile: the question that is there stays the one", shut === 0 && $("ask").open, String(shut));
if ($("ask").open) await outYes(); check("... and the keys are gone", $("app").hidden && !kept.keys.size && !S.secret);
// A server that never answers, before and after the keys are there. Five seconds are not waited for here.
const slowly = globalThis.setTimeout, soon = () => { globalThis.setTimeout = (f, ms, ...x) => slowly(f, ms === 5000 ? 150 : ms, ...x); };
await elsewhere(); server.hold.e2e_passkey_backups = new Promise((r) => { free = r; }); await until(() => !$("login-passkey").hidden); $("login-passkey").click(); await until(() => !$("app").hidden && !!S.secretReady); await wait(100);
soon(); await pressOut(); globalThis.setTimeout = slowly; await until(() => $("app").hidden, 1500);
check("a server that never answers doesn't keep them signed in", $("app").hidden && !kept.keys.size); server.hold = {}; free(); await wait(300);
check("... and when it does after all, no keys come onto the device", !kept.keys.size && !S.secret && waits() === null, String(kept.keys.size));
await elsewhere(); let letOut; server.hold = { e2e_passkey_backups: new Promise((r) => { free = r; }), out: new Promise((r) => { letOut = r; }) }; await until(() => !$("login-passkey").hidden); $("login-passkey").click(); await until(() => !$("app").hidden && !!S.secretReady); await wait(100);
soon(); await pressOut(); globalThis.setTimeout = slowly; await wait(300); free(); await wait(200); const meanwhile = kept.keys.size; letOut(); await until(() => $("app").hidden); server.hold = {};
check("... nor while the signing out is still on its way", meanwhile === 0 && !kept.keys.size, String(meanwhile));
await elsewhere(); let write; kept.saving = new Promise((r) => { write = r; }); await until(() => !$("login-passkey").hidden); $("login-passkey").click(); await until(() => !$("app").hidden && !!S.secretReady); await wait(200);
authCb("SIGNED_OUT", null); await wait(); write(); kept.saving = null; await wait(200);
check("signed out in the moment they are written: they are taken away again", !kept.keys.size);
await byPasskey(); authCb("SIGNED_OUT", null); await wait(); server.hold.e2e_states = new Promise((r) => { free = r; }); $("login-passkey").click(); await until(() => !$("app").hidden && !!S.secretReady); await wait(100);
soon(); await pressOut(); globalThis.setTimeout = slowly; await until(() => $("ask").open || $("app").hidden, 1500); const asksThen = $("ask").open;
if (asksThen) { $("ask-no").click(); await wait(100); }
const stays = !$("app").hidden && kept.keys.size === 1 && !$("signout").disabled; server.hold = {}; free(); await until(() => S.secret, 1500); await wait(200);
check("keys that are here, and no answer: it asks all the same, and staying loads them again", asksThen && stays && S.secret?.vault.state === "ready", [asksThen, stays, S.secret?.vault.state]);
authCb("SIGNED_OUT", null); await wait(); server.hold.e2e_access = new Promise(() => {}); await until(() => !$("login-passkey").hidden); $("login-passkey").click(); await until(() => !$("app").hidden && !!S.secretReady); await wait(100);
soon(); await pressOut(); globalThis.setTimeout = slowly; if (await until(() => $("ask").open, 1500)) await outYes();
check("... and going takes them away, without the server", $("app").hidden && !kept.keys.size, String(kept.keys.size)); server.hold = {};
await byPasskey(); authCb("SIGNED_OUT", null); await wait(); server.down = "e2e_identities"; await until(() => !$("login-passkey").hidden); await byPasskey(); await pressOut(); const saidThen = $("ask").open; if (saidThen) await outYes(); server.down = null;
check("keys that are here while the server can't say so: signing out asks and takes them away too", saidThen && !kept.keys.size);

// --- signed in by mail: the passkey is asked for on the same page, and what is on it stays
const both = () => button("也讓 passkey 打開");
T.e2e_identities = []; T.e2e_backups = []; T.e2e_passkey_backups = []; T.e2e_states = []; await elsewhere(); device = { passkey: "a", prf: "a on the phone" }; await byMail();
await press("開始設定", $("me-e2e")); await press("產生我的救援碼"); await until(both); const code2 = body().querySelector(".e2e-code code").textContent, codeBox = body().querySelector("form input"); codeBox.value = "half typed";
check("keys for the first time, signed in by mail: a second button for the passkey, no box to tick yet", !!both() && !both().classList.contains("primary") && body().querySelectorAll(".primary").length === 1 && !body().querySelector("input[type=checkbox]"));
says = "NotAllowedError"; await press("也讓 passkey 打開"); device = { passkey: "a", prf: null }; const saw = made; check("... cancelled: words, and the button is still there", body().textContent.includes("沒有完成") && !both()?.disabled); says = null;
await press("也讓 passkey 打開"); await until(none);
check("... one that gives nothing: finish here first, add one afterwards, and no button that would lose the code", none().includes("先完成這一頁") && none().includes("Google 密碼管理工具或 Apple 的「密碼」") && !button("新增 passkey") && made === saw && body().querySelector(".e2e-code code").textContent === code2, none()); device = { passkey: "a", prf: "a on the phone" };
await pressChecked("也讓 passkey 打開"); await until(() => body().querySelector("input[type=checkbox]"));
check("... pressed: the ticked box is there instead, the code and what was typed stay", body().querySelector("input[type=checkbox]")?.checked && !both() && body().textContent.includes("能用這支 passkey 的人") && body().querySelector(".e2e-code code").textContent === code2 && body().querySelector("form input") === codeBox && codeBox.value === "half typed" && !added().length);
await enter(code2); check("... finished in one go: the keys and the passkey", kept.keys.size === 1 && added().length === 1 && T.e2e_passkey_backups.length === 1 && toast().includes("下次用這支 passkey 登入") && S.secret.asked === null, toast());
T.e2e_passkey_backups = []; await elsewhere(); await byMail(); await press("輸入救援碼", $("me-e2e")); await until(both); await press("也讓 passkey 打開"); await until(() => body().querySelector("input[type=checkbox]")); await enter(code2);
check("a locked device, signed in by mail: the same with the code", S.secret.vault.state === "ready" && added().length === 1 && T.e2e_passkey_backups.length === 1, toast());
await elsewhere(); await byMail(); await press("打開", $("me-e2e")); await wait(150);
check("not beside the button that opens them with a passkey", !!button("用 passkey 打開") && !both()); close();
T.e2e_passkey_backups = []; for (const [what, list] of [["no passkey", async () => ({ data: [], error: null })], ["a list that can't be read", async () => { throw new Error("no"); }]]) {
  const was = passkey.list; passkey.list = list; await elsewhere(); await byMail(); await press("輸入救援碼", $("me-e2e")); await wait(150);
  check(`${what}: not offered, and nothing said`, !both() && !errors() && !/passkey/i.test(body().textContent.replace("設定過的 passkey", "")), body().textContent); passkey.list = was; close(); }

// --- a passkey was added: the line that offers one is gone, and the account knows
{ const plain = session.access_token, was = { ...mineToo }; session.user.user_metadata = { guide: "off" }; // the first steps come before that line
  session.access_token = `h.${btoa(JSON.stringify({ amr: [{ method: "otp", timestamp: Math.floor(Date.now() / 1000) }] }))}.s`;
  for (const [where, go] of [["in the settings", async () => { $("set-open").click(); (await until(() => $("passkeys-add"))).click(); }], ["by that line", () => $("passkey-tip-go").click()]]) {
    delete mineToo.a; delete mineToo.b; await elsewhere(); await byMail(); await until(() => !$("passkey-tip").hidden);
    check(`(no passkey, signed in by mail: the line is there, to add one ${where})`, !$("passkey-tip").hidden && !marks().length, marks());
    await go(); await until(() => mineToo.a && toast().includes("加好了"));
    check(`added ${where}: the line is gone`, !!mineToo.a && $("passkey-tip").hidden, toast());
    check(`added ${where}: the account is marked, once`, marks().join() === "off", marks()); $("settings-sheet").close();
  }
  session.access_token = plain; delete session.user.user_metadata; Object.assign(mineToo, was); }

// --- signed in where the keys are not open yet: a line says so, until it is answered, for each sign-in
{ const plain = session.access_token, tip = $("locked-tip"), now = () => Math.floor(Date.now() / 1000);
  const by = (method, timestamp) => { session.access_token = `h.${btoa(JSON.stringify({ amr: [{ method, timestamp }] }))}.s`; };
  const lineAt = () => `${ME} ${JSON.parse(atob(session.access_token.split(".")[1])).amr[0].timestamp}`; // how this sign-in is written down
  session.user.user_metadata = { guide: "off", passkey_tip: "off" }; device = { passkey: "a", prf: null };
  await elsewhere(); by("otp", now()); await byMail();
  check("signed in by mail, set up elsewhere: the line says that 🔒 isn't open here", S.secret.vault.state === "locked" && !tip.hidden && tip.textContent.includes("還沒打開 🔒 頻道"), tip.textContent);
  const again = async () => { authCb("SIGNED_OUT", null); await wait(); const gone = tip.hidden; await byMail(); return gone; };
  const kept_ = () => w.localStorage.getItem("botdle.locked-tip");
  check("... the page loaded again and nobody answered: still said, and nothing is written down", await again() && S.secret.vault.state === "locked" && !tip.hidden && !kept_(), kept_());
  $("locked-tip-no").click(); check("... not now: gone", tip.hidden);
  check("... the page loaded again: not said again", await again() && S.secret.vault.state === "locked" && tip.hidden);
  by("otp", now() - 60); await again(); check("... another sign-in: said again", !tip.hidden);
  $("locked-tip-go").click(); await wait(); close(); await wait(); check("... opened the window by it, and closed that: the line stays here", !tip.hidden);
  check("... the page loaded again: that counts as answered", await again() && S.secret.vault.state === "locked" && tip.hidden);
  by("otp", now() - 90); await again(); await S.secret.reload(); check("... read anew and still locked: no answer", !tip.hidden && lineAt() !== kept_(), kept_());
  await elsewhere(); by("otp", now() - 3600); await byMail(); check("signed in an hour ago: not said", S.secret.vault.state === "locked" && tip.hidden);
  await elsewhere(); by("passkey", now()); await byPasskey(); check("signed in with a passkey that doesn't open them: said", S.secret.vault.state === "locked" && !tip.hidden);

  const plans = [...d.querySelectorAll("#channels li")].find((x) => x.textContent.includes("plans")); plans.click(); await until(() => $("messages").querySelector(".empty-lock"));
  const empty = $("messages").textContent;
  check("an empty 🔒 channel there: it says that 🔒 isn't open here, and nothing of adding members", empty.includes("還沒打開 🔒 頻道") && !empty.includes("加入成員"), empty);
  button("打開", $("messages"))?.click(); await wait(); check("... and its button opens the window for that", $("e2e-sheet").open && !!body().querySelector("form")); close(); await wait();
  check("... the line stays until they are open", !tip.hidden); $("locked-tip-go").click(); await wait(); check("the line's button opens the same window", $("e2e-sheet").open);
  close(); by("passkey", now() - 30); await again(); await press("輸入救援碼", $("me-e2e")); check("(another sign-in, not answered yet)", !tip.hidden && kept_() !== lineAt());
  device = { passkey: "a", prf: "a on the phone" }; await until(both); await press("也讓 passkey 打開"); await until(() => body().querySelector("input[type=checkbox]")); await enter(code2);
  check("opened: that counts as answered", kept_() === lineAt(), kept_());
  check("opened: the line is gone", S.secret.vault.state === "ready" && tip.hidden, S.secret.vault.state);
  await elsewhere(); by("passkey", now()); await byPasskey(); check("signed in with a passkey that opens them: not said", S.secret.vault.state === "ready" && tip.hidden, S.secret.vault.state);
  const were = T.e2e_identities; T.e2e_identities = []; await elsewhere(); by("otp", now()); await byMail(); check("no keys anywhere yet: not said", S.secret.vault.state === "new" && tip.hidden); T.e2e_identities = were;
  session.access_token = plain; delete session.user.user_metadata; }

// --- nowhere is there anything of what the passkeys gave
const forms = results_.flatMap((r) => [r.toString("hex"), r.toString("base64"), r.toString("base64url"), [...r].join(","), [...r].join(", ")]);
const places = { requests: JSON.stringify(everything), console: said_.join("\n"), page: d.documentElement.outerHTML, address: w.location.href, history: JSON.stringify(w.history.state), local: JSON.stringify({ ...w.localStorage }), session: JSON.stringify({ ...w.sessionStorage }), store: inspect([...kept.keys, ...kept.rooms, ...kept.left], { depth: 9, maxStringLength: null, maxArrayLength: null }) };
check("what the passkeys gave is in no request, storage, address or error, in any form", results_.length > 20 && everything.length > 100 && !Object.entries(places).some(([, text]) => forms.some((f) => text.includes(f))), Object.entries(places).filter(([, text]) => forms.some((f) => text.includes(f))).map(([n]) => n));
check("... nor the recovery code in a request", !JSON.stringify(everything).replaceAll("-", "").includes(CODE.replaceAll("-", "")));
check("... and no key made of it is kept: only the two private keys", [...kept.keys.values()].every((i) => Object.values(i).filter((x) => x instanceof CryptoKey).every((x) => x.algorithm.name !== "HKDF")));

print(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
