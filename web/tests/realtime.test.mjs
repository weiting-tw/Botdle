// The live connection is made as the person who is signed in, and a refusal is heard:
// web/app.js with the real supabase-js from web/vendor, over a WebSocket and a hub made up here.
//   cd web/tests && npm install jsdom@25 && node realtime.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-realtime-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
w.HTMLElement.prototype.scrollIntoView = () => {};
URL.createObjectURL = () => "blob:x"; URL.revokeObjectURL = () => {};
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", U = "u1", now = Math.floor(Date.now() / 1000);
const jwt = (n) => ["h", Buffer.from(JSON.stringify({ role: "authenticated", sub: U, n, exp: now + 3600 })).toString("base64url"), "s"].join(".");
const session = (n) => ({ access_token: jwt(n), refresh_token: `r${n}`, expires_at: now + 3600, expires_in: 3600, token_type: "bearer", user: { id: U, email: "me@example.com" } });
const PAGE = "https://x.supabase.co", KEY = "sb_publishable_page";
const rowsOf = {
  channels: ["general", "dev"].map((name, i) => ({ id: `ch${i + 1}`, name, workspace_id: WS, hop_limit: 10 })),
};
let reads = 0;
globalThis.fetch = w.fetch = async (url) => {
  const u = String(url?.url ?? url), t = u.match(/rest\/v1\/(\w+)/)?.[1];
  if (t === "messages") reads++;
  if (/rpc\/(task_list|waiting_on_me)/.test(u)) return new Response('{"code":"PGRST202"}', { status: 404 }); // the list of work has a connection of its own: work.test.mjs
  const body = JSON.stringify(t ? rowsOf[t] ?? [] : { workspace: { id: WS, name: "W", owner_id: U } });
  return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
};
// The server's side: who joins with what. It speaks version 2.0.0 of the protocol: [join_ref, ref, topic, event, payload].
const joins = []; let socket;
globalThis.WebSocket = class {
  readyState = 0;
  constructor() { socket = this; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 5); }
  send(text) {
    const [join, ref, topic, event, payload] = JSON.parse(text), m = { topic, event, payload };
    if (m.event !== "phx_join") return;
    joins.push({ topic: m.topic, token: m.payload.access_token, changes: m.payload.config.postgres_changes });
    setTimeout(() => this.say(m.topic, "phx_reply", { status: "ok", response: { postgres_changes: m.payload.config.postgres_changes.map((p, id) => ({ id, ...p })) } }, ref, join), 5);
  }
  say(topic, event, payload, ref = null, join = null) { this.onmessage?.({ data: JSON.stringify([join, ref, topic, event, payload]) }); }
  close() {}
};
Object.assign(globalThis, { self: globalThis, importScripts() {} });
const lib = new Function(`${fs.readFileSync(dir + "vendor/supabase-js-2.121.0/supabase.js", "utf8")}\nreturn supabase;`)();
localStorage.setItem("sb-x-auth-token", JSON.stringify(session(1)));
localStorage.setItem("botdle.lang", "zh-Hant");
const clients = [];
globalThis.__mock = { createClient: (...x) => { clients.push(lib.createClient(...x)); return clients[0]; } };
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, `const SUPABASE_URL = "${PAGE}", SUPABASE_PUBLISHABLE_KEY = "${KEY}", HUB_API = "/api";`)
  .replace("setInterval(", "(() => {})(") + "\nexport { S, tick };");
const { S, tick } = await import(path.join(tmp, "app.mjs"));

const results = [], check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const until = async (f) => { for (let i = 0; i < 60 && !f(); i++) await wait(50); return f(); };
const who = (token) => token === jwt(1) ? "signed in" : token === jwt(2) ? "signed in, renewed" : token === KEY ? "the key of the page" : String(token);
const system = (status, topic = joins.at(-1).topic) => { socket.say(topic, "system", { extension: "postgres_changes", status, message: status === "ok" ? "Subscribed to PostgreSQL" : "invalid column for filter workspace_id" }); };

await until(() => joins.length && !S.downSince);
check("the first subscription after opening the page joins as the person, not with the key of the page", joins.length === 1 && who(joins[0].token) === "signed in", joins.map((j) => who(j.token)).join());
check("and is up", !S.downSince);
// The session was renewed meanwhile, as after a sleep.
await clients[0].auth._saveSession(session(2));
[...w.document.querySelectorAll("#channels button")].find((n) => n.textContent.includes("dev")).click();
await until(() => joins.length > 1 && !S.downSince);
check("a later one joins with the session of now", joins.length === 2 && who(joins[1].token) === "signed in, renewed", joins.map((j) => who(j.token)).join());

// ---- refused after joining ----
system("error");
check("refused: it counts as down, though the channel itself is open", S.downSince > 0);
S.downSince = Date.now() - 31000; S.subscribedAt = Date.now() - 31000; tick();
await until(() => joins.length > 2);
check("so it is tried again after a while", joins.length === 3, joins.length);
await until(() => !S.downSince); system("error"); await wait(400);
const before = reads; system("ok"); await wait(500);
check("the server takes it after all: up, and what was missed is read", !S.downSince && reads > before, `${S.downSince} ${reads - before}`);
const calm = reads; system("ok"); await wait(400);
check("said again while it is up: nothing is read", reads === calm, reads - calm);
const at = joins.at(-1).changes.findIndex((c) => c.table === "workspaces");
check("the workspace's own row is listened to", joins.at(-1).changes[at]?.filter === `id=eq.${WS}`, JSON.stringify(joins.at(-1).changes));
socket.say(joins.at(-1).topic, "postgres_changes", { ids: [at], data: { type: "UPDATE", schema: "public", table: "workspaces", commit_timestamp: new Date().toISOString(), columns: [], record: { id: WS, name: "Renamed" }, old_record: { id: WS }, errors: null } });
await wait(100);
check("a new name shows as the library hands it over", w.document.getElementById("ws-name").textContent === "Renamed", w.document.getElementById("ws-name").textContent);
system("error", joins[0].topic);
check("a word about a channel that was left changes nothing", !S.downSince);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
