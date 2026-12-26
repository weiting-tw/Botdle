// What the page needs of supabase-js beyond its documented calls, and what app.js does itself because the library does
// it in another way: web/app.js with the real file from web/vendor, over a server made up here.
//   cd web/tests && npm install jsdom@25 && node supabase-js.test.mjs
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-supabase-js-"));
const page = fs.readFileSync(dir + "index.html", "utf8"), file = /<script defer src="(vendor\/supabase-js-[^"]+)"/.exec(page)[1];
const w = new JSDOM(page.replace(/<script[^>]*><\/script>/g, ""), { url: "http://localhost:3000/", pretendToBeVisual: true, virtualConsole: new VirtualConsole() }).window; // it can't load a page again, and says so
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
let hidden = false;
Object.defineProperty(w.document, "hidden", { configurable: true, get: () => hidden });
Object.defineProperty(w.document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
w.HTMLElement.prototype.scrollIntoView = () => {};
URL.createObjectURL = () => "blob:x"; URL.revokeObjectURL = () => {};
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end && !f(); await wait(20)); return f(); };

const WS = "ws1", U = "u1", KEY = "sb_publishable_page", STORE = "sb-x-auth-token", now = () => Math.floor(Date.now() / 1000);
const jwt = (n) => ["h", Buffer.from(JSON.stringify({ role: "authenticated", sub: U, n, exp: now() + 3600 })).toString("base64url"), "s"].join(".");
const user = { id: U, email: "me@example.com", user_metadata: { guide: "off" } };
const session = (n) => ({ access_token: jwt(n), refresh_token: `r${n}`, expires_at: now() + 3600, expires_in: 3600, token_type: "bearer", user });
const kept = () => JSON.parse(localStorage.getItem(STORE));
const rowsOf = { channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }] };

// ---- the server ----
const asked = []; // { what, bearer } of every request, as it comes
let answers = {}; // by the end of a path: what to do instead of the usual
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = w.fetch = async (url, init = {}) => {
  const u = new URL(String(url), "http://localhost:3000"), what = `${init.method ?? "GET"} ${u.pathname}`;
  asked.push({ what, bearer: new Headers(init.headers).get("authorization")?.slice(7) });
  const other = Object.keys(answers).find((k) => what.endsWith(k));
  if (other) return answers[other]();
  if (what.endsWith("/auth/v1/logout")) return new Response(null, { status: 204 });
  if (u.pathname.endsWith("/auth/v1/user")) return json(user);
  if (u.pathname.endsWith("/auth/v1/token")) return json(session(2));
  const t = /rest\/v1\/(\w+)/.exec(u.pathname)?.[1];
  return json(t ? rowsOf[t] ?? [] : { workspace: { id: WS, name: "W", owner_id: U } });
};
const offline = () => { throw new TypeError("Failed to fetch"); };
const reads = () => asked.filter((a) => a.what.includes("/rest/v1/"));
const sockets = [], joins = []; // joins: with which token each channel was joined
globalThis.WebSocket = class {
  readyState = 0;
  constructor() { sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 5); }
  send(text) {
    const [join, ref, topic, event, payload] = JSON.parse(text); // version 2.0.0 of the protocol
    if (event === "phx_join") joins.push(payload.access_token);
    if (event === "phx_join") setTimeout(() => this.onmessage?.({ data: JSON.stringify([join, ref, topic, "phx_reply", { status: "ok", response: { postgres_changes: payload.config.postgres_changes.map((p, id) => ({ id, ...p })) } }]) }), 5);
  }
  close() { this.readyState = 3; }
  drop() { this.readyState = 3; this.onclose?.({ code: 1006, reason: "", wasClean: false }); }
};

const lib = new Function(`${fs.readFileSync(dir + file, "utf8")}\nreturn supabase;`)();
localStorage.setItem(STORE, JSON.stringify(session(1)));
localStorage.setItem("botdle.lang", "zh-Hant");
const events = [];
globalThis.__mock = { createClient: (...x) => { const c = lib.createClient(...x); c.auth.onAuthStateChange((e) => { events.push(e); if (e === "SIGNED_OUT") asked.push({ what: e }); }); return c; } };
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, `const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "${KEY}", HUB_API = "/api";`)
  .replace("setInterval(", "(() => {})(") + "\nexport { S, sb, tick, markGuide, signOut };");
const { S, sb, tick, markGuide, signOut } = await import(path.join(tmp, "app.mjs"));
const results = [], check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${JSON.stringify(info) ?? ""}`}`); };
const $ = (id) => w.document.getElementById(id);

check("the page opens with the login that was kept", await until(() => S.channelId === "ch1" && !$("app").hidden && !S.downSince), events);
await wait(300);

// ---- a read that fails ----
answers = { "/rest/v1/agents": offline };
asked.length = 0;
const began = Date.now(), { error } = await sb.from("agents").select("id");
check("a read without a network says so at once, after one request", error && Date.now() - began < 900 && reads().length === 1, [reads().length, Date.now() - began]);
answers = {};

// ---- the live connection while the page is hidden ----
hidden = true; w.document.dispatchEvent(new w.Event("visibilitychange", { bubbles: true }));
const had = sockets.length;
// Meanwhile the token ran out, and renewing it failed ten seconds ago.
localStorage.setItem(STORE, JSON.stringify({ ...kept(), expires_at: now() - 10 }));
sb.auth.lastRefreshFailure = { refreshToken: "r1", result: { data: null, error: Object.assign(new Error("Failed to fetch"), { name: "AuthRetryableFetchError", __isAuthError: true, status: 0 }) }, expiresAt: Date.now() + 50000 };
joins.length = 0;
sockets.at(-1).drop();
await until(() => S.downSince);
const clock = setInterval(tick, 200); // the page's own, only faster
check("hidden, a live connection that broke is made again", await until(() => sockets.length > had && !S.downSince), [had, sockets.length, S.downSince]);
check("and joined as the person, not with the key of the page", await until(() => joins.length) && joins.every((x) => x === kept().access_token), joins.map((x) => x === KEY ? "the key of the page" : "a token"));
clearInterval(clock);
hidden = false; w.document.dispatchEvent(new w.Event("visibilitychange", { bubbles: true }));
await wait(500);

// ---- no network when the token has to be renewed ----
localStorage.setItem(STORE, JSON.stringify({ ...session(1), expires_at: now() - 10 }));
// Not `offline`: that is tried for up to 30 s before it counts as failed. A minute without trying follows either.
sb.auth.lastRefreshFailure = { refreshToken: "r1", result: { data: null, error: Object.assign(new Error("Failed to fetch"), { name: "AuthRetryableFetchError", __isAuthError: true, status: 0 }) }, expiresAt: Date.now() + 50000 }; // ten seconds ago
asked.length = 0;
await sb.from("agents").select("id");
check("the first read after that goes out as the person, with a new token", reads().length > 0 && reads().every((a) => a.bearer === kept().access_token) && kept().refresh_token === "r2", reads().map((a) => a.bearer === KEY ? "the key of the page" : "a token"));
const failed = sb.auth.lastRefreshFailure;
localStorage.setItem(STORE, JSON.stringify({ ...kept(), expires_at: now() - 10 }));
sb.auth.lastRefreshFailure = { refreshToken: "r2", result: { data: null, error: Object.assign(new Error("Failed to fetch"), { name: "AuthRetryableFetchError", __isAuthError: true, status: 0 }) }, expiresAt: Date.now() + 60000 };
asked.length = 0;
await sb.from("agents").select("id");
check("a renewal that failed just now is not tried a second time for the same read", reads().length === 1 && !asked.some((a) => a.what.endsWith("/token")), asked.map((a) => a.what));
sb.auth.lastRefreshFailure = failed; localStorage.setItem(STORE, JSON.stringify({ ...kept(), expires_at: now() + 3600 }));
check("and they are signed in all the while", !!S.session && !events.includes("SIGNED_OUT"), events);

// ---- someone signed in in another tab, and what it stored can't be read here yet ----
const stored = localStorage.getItem(STORE); localStorage.removeItem(STORE);
asked.length = 0;
await sb.from("agents").select("id");
check("a read before the login can be read from the storage goes out as the person", reads().length === 1 && reads()[0].bearer === S.session.access_token, reads().map((a) => a.bearer === KEY ? "the key of the page" : "a token"));
const { expires_at } = S.session; S.session.expires_at = now() - 1;
asked.length = 0;
await sb.from("agents").select("id");
check("but not with a token that is over", reads().length === 1 && reads()[0].bearer === KEY, reads().map((a) => a.bearer === KEY ? "the key of the page" : "a token"));
S.session.expires_at = expires_at; localStorage.setItem(STORE, stored);

// ---- signing out ----
const toast = () => $("toast").hidden ? "" : $("toast").textContent;
answers = { "/auth/v1/logout": () => json({ message: "down" }, 500) };
await signOut();
check("the server can't be told: still signed in, and it says so", S.session && kept()?.refresh_token === "r2" && !events.includes("SIGNED_OUT") && /^登出失敗：.*伺服器/.test(toast()), [!!S.session, !!kept(), events, toast()]);
let saved; // an update of the person's own data is on its way
answers = { "PUT /auth/v1/user": () => new Promise((ok) => { saved = () => ok(json(user)); }), "/auth/v1/logout": async () => { await wait(150); asked.push({ what: "answered" }); return new Response(null, { status: 204 }); } };
asked.length = 0;
const marked = markGuide("off"); await until(() => saved);
const out = signOut(); await wait(500); saved(); // later than the server's answer would come if signing out didn't wait for it
await Promise.all([marked, out]); await wait(300);
const order = asked.map((a) => a.what.replace(/^.*\//, "")).filter((x) => ["logout", "answered", "SIGNED_OUT"].includes(x)).join();
check("the server has ended the sign-in before the page forgets it, and is asked once", order === "logout,answered,SIGNED_OUT", order);
check("nothing puts the login back", !kept() && !S.session, kept());

// Ended from another device a moment ago: the server knows no such session, and that is as good as signed out.
$("toast").hidden = true; events.length = 0;
localStorage.setItem(STORE, JSON.stringify(session(3))); S.session = session(3);
answers = { "/auth/v1/logout": () => json({ code: 403, error_code: "session_not_found", msg: "Session from session_id claim in JWT does not exist" }, 403) };
await signOut(); await wait(100);
check("already ended on the server: signed out here too, with no word of a failure", !kept() && events.includes("SIGNED_OUT") && !/登出失敗/.test(toast()), [!!kept(), events, toast()]);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
