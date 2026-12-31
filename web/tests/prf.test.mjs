// What a passkey gives for opening 🔒 channels stays on the device: web/e2e/prf.js and web/passkeys.js with the real
// supabase-js and encryption, a browser and a server made up here. Everything that is sent, written down or thrown is kept and looked through.
//   cd web/tests && npm install jsdom@25 && node prf.test.mjs
// What is said when something fails: passkeys.test.mjs. The same with a virtual authenticator: ONLY=passkeys in flows.mjs.
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
import { inspect } from "util";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-prf-"));
const results = [];
const say = console.log, check = (n, ok, info = "") => { results.push(!!ok); say((ok ? "PASS " : "FAIL ") + n + (ok ? "" : `  ${typeof info === "string" ? info : inspect(info, { depth: 5 })}`)); };
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end && !f(); await wait()); return f(); };

const page = fs.readFileSync(dir + "index.html", "utf8"), vendor = /<script defer src="(vendor\/supabase-js-[^"]+)"/.exec(page)[1];
const w = new JSDOM(page.replace(/<script[^>]*><\/script>/g, ""), { url: "http://localhost:3000/?lang=zh-Hant", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "localStorage", "sessionStorage", "Node"]) globalThis[k] = w[k];
globalThis.window = w; globalThis.addEventListener = w.addEventListener.bind(w);
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "devices.js", "passkeys.js", "config.js", "supabase.js", "locales", "e2e"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });

// ---- what must be nowhere ----
const seen = []; // [where, text]
const put = (where, x) => seen.push([where, typeof x === "string" ? x : inspect(x, { depth: 12, showHidden: true, maxArrayLength: null, maxStringLength: null, breakLength: Infinity })]);
for (const k of ["log", "info", "warn", "error", "debug"]) console[k] = (...x) => put(`console.${k}`, x);
// The same bytes as they could be written: base64 also from the middle of something longer, hex, and lists of numbers.
function traces(bytes) {
  const b = Buffer.from(bytes), n = [...b], out = [b.toString("latin1"), b.toString("hex"), b.toString("hex").toUpperCase(), n.map((x) => x.toString(16).padStart(2, "0")).join(" "), n.join(","), n.join(", "), n.join(" ")];
  out.push(n.map((x, i) => `"${i}":${x}`).join(","), n.map((x, i) => `'${i}': ${x}`).join(", "));
  for (const skip of [0, 1, 2]) { const part = b.subarray(skip, skip + 24); out.push(part.toString("base64"), part.toString("base64url")); }
  return out;
}
const leaks = (bytes, from = seen) => { const all = traces(bytes); return from.filter(([, text]) => all.some((x) => text.includes(x))).map(([where]) => where); };
const storage = () => [["localStorage", JSON.stringify({ ...localStorage })], ["sessionStorage", JSON.stringify({ ...sessionStorage })], ["cookie", document.cookie], ["address", location.href], ["page", document.documentElement.outerHTML]];
function errors(where, e, depth = 0) { // an error, all it carries, and what caused it
  if (!e || typeof e !== "object" || depth > 5) return;
  put(where, e); put(where, JSON.stringify(e) ?? "");
  for (const k of Object.getOwnPropertyNames(e)) { put(`${where}.${k}`, String(e[k])); errors(`${where}.${k}`, e[k], depth + 1); }
}

// ---- the server ----
let rpId = "localhost", verdict = null, sent = [], atVerify = null;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-supabase-api-version": "2024-01-01" } });
const now = () => Math.floor(Date.now() / 1000), user = { id: "u1", email: "me@example.test", user_metadata: {} };
const jwt = () => ["e30", Buffer.from(JSON.stringify({ sub: "u1", role: "authenticated", exp: now() + 3600 })).toString("base64url"), "c2ln"].join(".");
const session = () => ({ access_token: jwt(), refresh_token: "r1", expires_at: now() + 3600, expires_in: 3600, token_type: "bearer", user });
const made = [];
globalThis.fetch = w.fetch = async (url, o = {}) => {
  const at = new URL(String(url)), body = o.body === undefined ? "" : String(o.body), headers = [...new Headers(o.headers)].flat().join("\n");
  put(`address of ${at.pathname}`, String(url)); put(`headers of ${at.pathname}`, headers); put(`body of ${at.pathname}`, body);
  if (at.pathname.includes("/passkeys")) sent.push({ what: at.pathname.split("/passkeys").pop(), body: body && JSON.parse(body) });
  if (at.pathname.endsWith("/authentication/options")) return json({ challenge_id: "ch1", options: { challenge: "Y2hhbGxlbmdl", rpId, timeout: 300000, userVerification: "discouraged", allowCredentials: [{ type: "public-key", id: "AQID", transports: ["internal"] }] }, expires_at: now() + 300 });
  if (at.pathname.endsWith("/registration/options")) return json({ challenge_id: "ch2", options: { challenge: "Y2hhbGxlbmdl", rp: { id: rpId, name: "Botdle" }, user: { id: "dTE", name: "me", displayName: "me" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }], excludeCredentials: [{ type: "public-key", id: "AQID" }], authenticatorSelection: { residentKey: "required", userVerification: "preferred" }, extensions: { credProps: true } }, expires_at: now() + 300 });
  if (at.pathname.endsWith("/authentication/verify")) { await atVerify?.(); return verdict ? json(...verdict) : json(session()); }
  if (at.pathname.endsWith("/registration/verify")) { if (verdict) return json(...verdict); made.push({ id: "k1", friendly_name: "Mine", created_at: new Date().toISOString() }); return json(made.at(-1)); }
  if (at.pathname.endsWith("/passkeys")) return json(made);
  if (at.pathname.endsWith("/must_confirm")) return json(false);
  return json({});
};
globalThis.WebSocket = class { close() {} send(x) { put("socket", String(x)); } };

// ---- the browser: it gives the result, and its own toJSON() gives it away ----
const bytesOf = (text) => new TextEncoder().encode(text).buffer, b64 = (x) => Buffer.from(x).toString("base64url");
let gives = null, asked = [], refuses = null; // gives: { value } of prf.results.first
function credential(kind) {
  const raw = Uint8Array.from([251, 255, 190, 4, 5, 6, 7, 8]), id = b64(raw), ext = gives ? { prf: { ...(kind === "create" && { enabled: true }), results: { first: gives.value } } } : {};
  const response = { clientDataJSON: bytesOf("client data"), ...(kind === "create" ? { attestationObject: bytesOf("attestation"), getTransports: () => ["internal", "hybrid"] } : { authenticatorData: bytesOf("authenticator data"), signature: bytesOf("signature"), userHandle: bytesOf("u1") }) };
  const leaking = gives && { prf: { results: { first: b64(gives.bytes) } }, list: [...gives.bytes] };
  return { id, rawId: raw.buffer, type: "public-key", authenticatorAttachment: "platform", response, getClientExtensionResults: () => ext, toJSON: () => ({ id, rawId: id, type: "public-key", response: { clientDataJSON: "x" }, clientExtensionResults: leaking ?? {} }) };
}
const ceremony = (kind) => (o) => {
  asked.push({ kind, ...o });
  return new Promise((done, no) => {
    o.signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError")));
    if (o.signal?.aborted) return no(new DOMException("aborted", "AbortError"));
    if (refuses) return no(refuses);
    done(credential(kind));
  });
};
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { languages: ["zh-TW"], userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0", credentials: { get: ceremony("get"), create: ceremony("create") }, sendBeacon: (...x) => put("beacon", x) } });
globalThis.PublicKeyCredential = { isConditionalMediationAvailable: async () => true };

(0, eval)(fs.readFileSync(dir + vendor, "utf8"));
globalThis.supabase ??= w.supabase;
const { createClient } = await import(path.join(tmp, "supabase.js"));
const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = await import(path.join(tmp, "config.js"));
const { PRF, take, ask } = await import(path.join(tmp, "e2e/prf.js"));
const { openLogin, openPasskeys, takeHeld } = await import(path.join(tmp, "passkeys.js"));
const names = () => [...Object.getOwnPropertyNames(globalThis), ...Object.getOwnPropertyNames(w)], had = new Set(names());
const { subtle } = globalThis.crypto, $ = (id) => document.getElementById(id);
const client = () => createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { db: { retry: false }, auth: { storage: w.localStorage, autoRefreshToken: false } });
const secret = (n = 32, seed = 7) => Uint8Array.from({ length: n }, (_, i) => (i * 73 + seed * 31 + 129) % 256);
const bits = async (key) => Buffer.from(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(16), info: new Uint8Array(3) }, key, 256)).toString("hex");
const same = async (held, bytes) => !!held && await bits(held.prf) === await bits(await subtle.importKey("raw", Uint8Array.from(bytes), "HKDF", false, ["deriveBits"]));
const ID = b64(Uint8Array.from([251, 255, 190, 4, 5, 6, 7, 8]));
// The result as browsers and the programs that keep passkeys hand it over.
const SHAPES = { "an ArrayBuffer": (b) => Uint8Array.from(b).buffer, "a view into something longer": (b) => { const long = new Uint8Array(b.length + 9).fill(9); long.set(b, 5); return long.subarray(5, 5 + b.length); }, "a DataView": (b) => new DataView(Uint8Array.from(b).buffer), "a plain Array": (b) => [...b], "an ArrayBuffer of another window": (b) => { const x = new w.ArrayBuffer(b.length); new w.Uint8Array(x).set(b); return x; } };
const give = (bytes, shape = "an ArrayBuffer") => { gives = bytes && { bytes, value: SHAPES[shape](bytes) }; };
const plain = (v) => Array.isArray(v) ? v : [...new Uint8Array(v.buffer ?? v, v.byteOffset ?? 0, v.byteLength)];

// ---- taking it out ----
check("what is asked for is the same for everyone, as the format says", Buffer.from(PRF.prf.eval.first).toString() === "botdle-e2e/v1/passkey-prf" && PRF.prf.eval.first instanceof Uint8Array && Object.keys(PRF.prf).join() === "eval", PRF);
for (const shape of Object.keys(SHAPES)) {
  const bytes = secret(); give(bytes, shape); const value = gives.value, got = await take(credential("get"));
  check(`${shape}: taken, as a key that can't be read out and only derives`, await same(got.held, bytes) && got.held.passkey === ID && got.held.prf.extractable === false && got.held.prf.algorithm.name === "HKDF" && got.held.prf.usages.join() === "deriveBits", got);
  check(`${shape}: the bytes are gone from where they were`, plain(value).every((x) => x === 0), plain(value));
  if (shape === "a view into something longer") check("and nothing beside them", new Uint8Array(value.buffer).filter((x) => x === 9).length === 9, new Uint8Array(value.buffer));
  check(`${shape}: not in what goes to the server`, !leaks(bytes, [["payload", JSON.stringify(got.payload)]]).length && JSON.stringify(got.payload.clientExtensionResults) === "{}", got.payload);
}
for (const [name, value] of [["31 bytes", secret(31).buffer], ["33 bytes", secret(33).buffer], ["none", new ArrayBuffer(0)], ["an Array of something else", [...secret(31), 300]], ["an Array of words", Array(32).fill("7")], ["a text", "7".repeat(32)], ["null", null]]) {
  gives = { bytes: secret(), value }; const got = await take(credential("get"));
  check(`${name} instead of 32 bytes: no key, and signing in goes on`, got.held === null && got.payload.id === ID, got.held);
}
{ const bytes = secret(); gives = { bytes, value: Object.freeze([...bytes]) }; check("a list that can't be written to: taken as well", await same((await take(credential("get"))).held, bytes)); }
gives = null;
check("no result: the same", (await take(credential("get"))).held === null);
const odd = credential("get"); odd.getClientExtensionResults = () => { throw new Error("not here"); };
check("a browser that knows no such thing: the same", (await take(odd).catch((e) => ({ held: e }))).held === null && (await take({ ...odd, getClientExtensionResults: undefined })).payload.id === ID);
give(secret());
const got = (await take(credential("get"))).payload, add = (await take(credential("create"))).payload;
check("signing in: the fields that Auth reads, and no others", JSON.stringify(got) === JSON.stringify({ id: ID, rawId: ID, type: "public-key", response: { clientDataJSON: b64("client data"), authenticatorData: b64("authenticator data"), signature: b64("signature"), userHandle: b64("u1") }, clientExtensionResults: {} }), got);
check("adding: the same", JSON.stringify(add) === JSON.stringify({ id: ID, rawId: ID, type: "public-key", response: { clientDataJSON: b64("client data"), attestationObject: b64("attestation"), transports: ["internal", "hybrid"] }, clientExtensionResults: {} }), add);

// ---- whether the one that is added can open anything ----
const says = async (ext) => { const bytes = secret(32, 90), got = await take({ ...credential("create"), getClientExtensionResults: () => ext(bytes) }); return [got.opens, got, bytes]; };
for (const [name, ext, want] of [["it says yes, and gives nothing yet", () => ({ prf: { enabled: true } }), true], ["it gives a result, and says nothing", (b) => ({ prf: { results: { first: b.buffer } } }), true], ["it gives a result, and says no", (b) => ({ prf: { enabled: false, results: { first: b.buffer } } }), true],
  ["it says no", () => ({ prf: { enabled: false } }), false], ["it says no, with an empty list of results", () => ({ prf: { enabled: false, results: {} } }), false],
  ["it says nothing", () => ({}), null], ["an empty answer", () => ({ prf: {} }), null], ["something else than yes or no", () => ({ prf: { enabled: "false" } }), null], ["no, and something that is no result", () => ({ prf: { enabled: false, results: { first: secret(31).buffer } } }), null], ["it can't be asked", () => { throw new Error("no"); }, null]]) {
  const [opens, got, bytes] = await says(ext);
  check(`added, ${name}: ${want === null ? "not known" : want}`, opens === want && !leaks(secret(32, 90), [["all of it", inspect(got, { depth: 9, showHidden: true, maxArrayLength: null, maxStringLength: null })]]).length && (!got.held || bytes.every((x) => x === 0)), [opens, got]);
}
{ let asks = 0; await says((b) => { asks++; return { prf: { enabled: true, results: { first: b.buffer } } }; }); check("the browser is asked for it once: another time could be another copy, which nobody overwrites", asks === 1, asks); }

// ---- signing in and adding, and all that leaves the page meanwhile ----
let told = [], friendlyGot = [];
const friendly = (e) => { friendlyGot.push(e); errors("error", e); return e.message; };
const nothing = (name, bytes) => { seen.push(...storage()); const where = leaks(bytes); check(`${name}: what the passkey gave is in nothing that was sent, written down, thrown or stored`, seen.length > 5 && !where.length, where); seen.length = 0; };
let sb, login;
const fresh = () => { login?.stop(); localStorage.clear(); sb = client(); $("login").hidden = false; sent = []; asked = []; told = []; takeHeld(); login = openLogin({ sb, friendly, tell: (words) => told.push(words()) }); };
const ways = { "the button": () => $("login-passkey").click(), "what the browser suggests": () => login.show() };
let sees; // what takeHeld() has at the moment supabase-js says that somebody is signed in
for (const [name, start] of Object.entries(ways)) for (const [size, domain] of [[32, "localhost"], [32, "app.example.test"]]) {
  // Every openLogin() listens to the same button: a new page for each.
  $("login-passkey").replaceWith($("login-passkey").cloneNode(true)); fresh();
  rpId = domain; const bytes = secret(size, domain.length); give(bytes); sees = undefined;
  sb.auth.onAuthStateChange((event) => { if (event === "SIGNED_IN") sees ??= takeHeld(); });
  start(); await until(() => sees !== undefined);
  const o = asked[0]?.publicKey;
  check(`${name}, ${domain}: signed in, and the key is there when the page hears of it`, !!(await sb.auth.getSession()).data.session && await same(sees, bytes) && sees.passkey === ID, sees);
  check(`${name}, ${domain}: it is handed out once`, takeHeld() === null);
  check(`${name}, ${domain}: a finger, a face or a PIN, whatever the server says; for the address the server says`, o.userVerification === "required" && o.rpId === domain && !("mediation" in asked[0] && asked[0].mediation && name === "the button"), o);
  check(`${name}, ${domain}: the server's other wishes stay, and what is asked for is ours`, Buffer.from(o.challenge).toString() === "challenge" && o.timeout === 300000 && [...new Uint8Array(o.allowCredentials[0].id)].join() === "1,2,3" && Buffer.from(o.extensions.prf?.eval.first ?? []).toString() === "botdle-e2e/v1/passkey-prf", o);
  const v = sent.find((x) => x.what === "/authentication/verify")?.body;
  check(`${name}, ${domain}: sent once, with nothing of the extensions`, sent.length === 2 && v.challenge_id === "ch1" && JSON.stringify(v.credential.clientExtensionResults) === "{}" && !JSON.stringify(sent).includes("prf"), sent);
  nothing(`${name}, ${domain}`, bytes);
}
rpId = "localhost";
const renewed = () => { $("login-passkey").replaceWith($("login-passkey").cloneNode(true)); fresh(); };
for (const [name, bytes] of [["31 bytes", secret(31, 3)], ["64 bytes", secret(64, 4)], ["no result", null]]) {
  renewed(); give(bytes); $("login-passkey").click(); await until(() => sent.length === 2); await wait(30);
  check(`${name}: signed in all the same, without a key`, !!(await sb.auth.getSession()).data.session && takeHeld() === null && told.every((x) => !x), told);
  if (bytes) nothing(name, bytes);
}
// Refused by the server, or not reached.
for (const [name, start] of Object.entries(ways)) for (const [what, answer] of [["refused", [{ code: "webauthn_verification_failed", message: "no" }, 400]], ["the server is ill", [{ code: "unexpected_failure", message: "ill" }, 500]], ["no network", null]]) {
  renewed(); const bytes = secret(32, 11); give(bytes); let kept = "never asked";
  verdict = answer; atVerify = () => { kept = asked.length; if (!answer) { navigator.credentials.get = () => new Promise(() => {}); throw new TypeError("Failed to fetch"); } navigator.credentials.get = () => new Promise(() => {}); };
  login.picked?.(); start(); await until(() => kept !== "never asked"); await wait(40);
  check(`${name}, ${what}: nobody is signed in, and the key is forgotten`, kept === 1 && takeHeld() === null && !(await sb.auth.getSession()).data.session, kept);
  verdict = atVerify = null; navigator.credentials.get = ceremony("get");
  nothing(`${name}, ${what}`, bytes);
}
login.stop(); $("login").hidden = true;
check("nothing new is on the window, where any other script could take it", !names().some((k) => !had.has(k)), names().filter((k) => !had.has(k)));

// Adding, in the settings.
const el = (tag, attrs = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else if (v != null && v !== false) n.setAttribute(k, v === true ? "" : v); n.append(...kids.flat().filter((k) => k != null && k !== false)); return n; };
localStorage.clear(); sb = client(); await sb.auth.setSession(session()); await wait(20); seen.length = 0;
$("settings-sheet").open = true; $("set-me").hidden = false;
const part = openPasskeys({ sb, el, ago: () => "", friendly, toast: (x) => put("toast", x), ask: async () => true, openSheet() {}, closeSheet() {}, linkToken: () => "", email: () => "me@example.test", me: () => "u1", stillIn() {}, added() {} });
await part.load();
for (const domain of ["localhost", "app.example.test"]) {
  rpId = domain; const bytes = secret(32, 20 + domain.length), had = made.length; give(bytes); asked = []; sent = [];
  $("passkeys-add").click(); await until(() => made.length > had && !$("passkeys-add").disabled);
  const o = asked[0]?.publicKey, v = sent.find((x) => x.what === "/registration/verify")?.body;
  check(`adding, ${domain}: asked for there too, with a finger, a face or a PIN, for the address the server says`, made.length === had + 1 && asked[0].kind === "create" && o.rp.id === domain && o.authenticatorSelection.userVerification === "required" && o.authenticatorSelection.residentKey === "required" && Buffer.from(o.extensions.prf?.eval.first ?? []).toString() === "botdle-e2e/v1/passkey-prf" && o.extensions.credProps === true, o);
  check(`adding, ${domain}: the rest as the server says`, Buffer.from(o.user.id).toString() === "u1" && Buffer.from(o.challenge).toString() === "challenge" && [...new Uint8Array(o.excludeCredentials[0].id)].join() === "1,2,3", o);
  check(`adding, ${domain}: sent with nothing of the extensions, and no key is kept`, v.challenge_id === "ch2" && JSON.stringify(v.credential.clientExtensionResults) === "{}" && takeHeld() === null, v);
  nothing(`adding, ${domain}`, bytes);
}
verdict = [{ code: "webauthn_verification_failed", message: "no" }, 400]; { const bytes = secret(32, 40); give(bytes); sent = []; $("passkeys-add").click(); await until(() => sent.some((x) => x.what === "/registration/verify")); await wait(30); nothing("adding, refused", bytes); } verdict = null;

// ---- asking without signing in, and errors ----
{ const bytes = secret(32, 50); give(bytes); sent = []; asked = []; const r = await ask(sb);
  check("asked for alone, as the 🔒 window does: a key, and nothing goes back to the server", await same(r.held, bytes) && r.challengeId === "ch1" && sent.length === 1 && takeHeld() === null, sent); nothing("asked for alone", bytes); }
sent = []; give(secret(32, 51)); await ask(sb, { captchaToken: "a-token" });
check("asked for with a token of the human check: it goes along, and only there", sent.length === 1 && JSON.stringify(sent[0].body) === JSON.stringify({ gotrue_meta_security: { captcha_token: "a-token" } }), sent);
const caught = async (p) => { try { await p; } catch (e) { errors("error", e); return e; } };
// The worst a browser or a program that keeps passkeys could throw: an error that carries the result.
for (const name of ["NotAllowedError", "SecurityError", "UnknownError", "AbortError", "TypeError"]) {
  const bytes = secret(32, 60); refuses = Object.assign(new Error(b64(bytes)), { name, credential: { prf: [...bytes] }, cause: new Error(Buffer.from(bytes).toString("hex")) });
  const e = await caught(ask(sb));
  check(`${name}: a new error with a code and the name of the old one, nothing else of it`, e instanceof Error && e !== refuses && /^ERROR_/.test(e.code) && JSON.stringify(e.cause) === JSON.stringify({ name }) && Object.getOwnPropertyNames(e).sort().join() === "cause,code,message,stack", e && Object.getOwnPropertyNames(e));
  nothing(name, bytes);
}
refuses = null;
{ const bytes = secret(32, 61); give(bytes); const get = navigator.credentials.get;
  navigator.credentials.get = async () => { const c = credential("get"); Object.defineProperty(c, "response", { get() { throw new Error(b64(bytes)); } }); return c; };
  const e = await caught(ask(sb)); navigator.credentials.get = async () => null; const none = await caught(ask(sb)); navigator.credentials.get = get;
  check("an answer that can't be read, or none: an error of its own", e?.code === "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY" && none?.code === "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY", [e, none]); nothing("an answer that can't be read", bytes); }
{ const was = globalThis.fetch; globalThis.fetch = async () => json({ code: "passkey_disabled", message: "off" }, 404); const off = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { global: { fetch: globalThis.fetch }, auth: { persistSession: false, storageKey: "other" } }); asked = [];
  const e = await caught(ask(off)); globalThis.fetch = was; check("Auth's own errors come as they are, and the device isn't asked", e?.code === "passkey_disabled" && e.status === 404 && !asked.length, e); }
{ asked = []; const over = new AbortController(); over.abort(); const e = await caught(ask(sb, { signal: over.signal }));
  check("called off before the device was asked: it is not asked", e?.code === "ERROR_CEREMONY_ABORTED" && !asked.length, [e, asked]); }
{ let first; navigator.credentials.get = (o) => { asked.push(o); return new Promise((_, no) => o.signal.addEventListener("abort", () => no(new DOMException("x", "AbortError")))); };
  first = caught(ask(sb)); await wait(20); navigator.credentials.get = ceremony("get"); give(secret(32, 70)); const second = await ask(sb);
  check("asked again while one is open: the first is let go, the second goes on", (await Promise.race([first, wait(500)]))?.code === "ERROR_CEREMONY_ABORTED" && !!second.held); }

say(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
