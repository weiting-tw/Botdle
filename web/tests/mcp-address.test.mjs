// The MCP server's own address: proxy/mcp-worker.js as it is but for where it passes calls on, in front of a server
// here, and what the pages show. With a real sign-in and Cloudflare's own runtime: move.mjs.
//   cd web/tests && node mcp-address.test.mjs        (needs nothing installed)
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../.."), read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-mcp-address-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

const SITES = JSON.parse(read("scripts/sites.json")), URL_ = SITES.mcp.url, OLD = "https://rccnjvmhmorgtmeymwti.supabase.co/functions/v1/mcp";
const config = JSON.parse(read("proxy/wrangler.jsonc").replace(/(^|\s)\/\/.*$/gm, ""));
check("the Worker is put at the address in sites.json, and at no other", config.routes.length === 1 && config.routes[0].pattern === new URL(URL_).host && config.routes[0].custom_domain && config.workers_dev === false && config.preview_urls === false, JSON.stringify(config));

// --- what the pages show
let n = 0;
function build(kind, shown) {
  const out = path.join(tmp, `out${++n}`), json = path.join(tmp, `sites${n}.json`);
  fs.writeFileSync(json, JSON.stringify({ ...SITES, moved: false, mcp: { ...SITES.mcp, shown } }));
  const r = spawnSync(process.execPath, [path.join(root, "scripts/publish-web.mjs"), "build", out, "81", kind], { encoding: "utf8", env: { ...process.env, PUBLISH_SITES: json } });
  if (r.status !== 0) throw new Error(r.stderr);
  return (f) => fs.readFileSync(path.join(out, f), "utf8");
}
for (const kind of ["old", "app"]) {
  const before = build(kind, false), after = build(kind, true);
  check(`${kind}: until the switch it shows the address at Supabase`, before("v81/app.js").includes('const MCP_URL = SUPABASE_URL + "/functions/v1/mcp";') && before("llms.txt").includes(`\`${OLD}\``) && !before("llms.txt").includes(URL_));
  check(`${kind}: after it, its own, and nothing else is different`, after("v81/app.js") === before("v81/app.js").replace('SUPABASE_URL + "/functions/v1/mcp"', `"${URL_}"`) && after("llms.txt") === before("llms.txt").replace(OLD, URL_));
}
check("the steps to deploy it say the same name, date and address as wrangler.jsonc", [`"$API/scripts/${config.name}"`, `"compatibility_date":"${config.compatibility_date}"`, `"hostname":"${config.routes[0].pattern}"`].every((s) => read("docs/domain-move.md").includes(s)));
check("README.md gives the address that the pages show", read("README.md").includes(`\n\`\`\`\n${SITES.mcp.shown ? URL_ : OLD}\n\`\`\`\n`));
// The pictures that the server names (SERVER_INFO) are files of web/, at www, of the type it says.
const named = [...read("supabase/functions/mcp/index.ts").matchAll(/src: `\$\{WEBSITE\}([^`]+)`, mimeType: "([^"]+)"/g)].map(([, file, type]) => {
  const at = path.join(root, "web", file), bytes = fs.existsSync(at) && fs.readFileSync(at);
  return `${file} ${bytes && (type === "image/png" ? bytes.toString("latin1", 1, 4) === "PNG" : type === "image/svg+xml" && bytes.includes("<svg"))}`;
});
check("the pictures that the MCP server names are online at www, and as it says", read("supabase/functions/mcp/index.ts").includes(`const WEBSITE = "${SITES.www.url}";`) && named.join() === "icons/icon-192.png true,icons/icon-512.png true,icons/icon.svg true", named.join());

// --- the Worker. Behind it a server that keeps what it gets.
let got = null, next = null, siteDown = false;
const server = http.createServer(async (req, res) => {
  got = { method: req.method, url: req.url, headers: req.headers, parts: [] };
  if (req.url.startsWith("/site/")) { // botdle.com, with the pictures of web/
    const file = path.join(root, "web", req.url.slice(6));
    return void (siteDown || !fs.existsSync(file) ? res.writeHead(503).end("down") : res.writeHead(200, { "Content-Type": file.endsWith(".ico") ? "image/vnd.microsoft.icon" : "image/png", "Set-Cookie": "a=b" }).end(fs.readFileSync(file)));
  }
  if (req.url === "/.well-known/oauth-authorization-server/auth/v1") return void res.end('{"issuer":"x"}');
  if (req.headers["x-test"] === "stream") {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (let i = 1; i <= 3; i++) { res.write(`data: ${i}\n\n`); if (i < 3) await new Promise((ok) => { next = ok; }); }
    return void res.end();
  }
  for await (const part of req) { got.parts.push(part); }
  got.body = Buffer.concat(got.parts).toString();
  const revoked = req.headers.authorization === "Bearer bdl_revoked";
  res.writeHead(revoked ? 401 : 200, { "Content-Type": "application/json", "Mcp-Session-Id": "s1", ...(revoked && { "WWW-Authenticate": `Bearer resource_metadata="${OLD}/.well-known/oauth-protected-resource"` }) });
  res.end(revoked ? '{"error":"unauthorized"}' : '{"jsonrpc":"2.0","id":1,"result":{}}');
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const behind = `http://127.0.0.1:${server.address().port}`, source = read("proxy/mcp-worker.js");
const logged = [];
for (const k of ["log", "info", "warn", "error", "debug"]) { const was = console[k]; console[k] = (...a) => { if (!/^(PASS|FAIL) /.test(a[0])) logged.push(a.map(String).join(" ")); was.apply(console, a); }; }
check("the Worker passes calls on to the server at Supabase, and to no other", source.includes(`\nconst SUPABASE = "${new URL(OLD).origin}";\nconst UPSTREAM = \`\${SUPABASE}${new URL(OLD).pathname}\`;\n`) && [...source.replace(/^\s*\/\/.*$/gm, "").matchAll(/https?:\/\/[^"`\s]*/g)].map((m) => m[0]).join() === `${new URL(OLD).origin},${SITES.www.url}`);
const { default: worker } = await import(`data:text/javascript,${encodeURIComponent(source.replace(/^const SUPABASE = ".*";$/m, `const SUPABASE = "${behind}";`).replace(/^const SITE = ".*";$/m, `const SITE = "${behind}/site/";`))}`);
const ask = (where, init = {}, env) => worker.fetch(new Request(new URL(where, URL_), { ...(init.body && { method: "POST", duplex: "half" }), ...init }), env);
const WITH = { Authorization: "Bearer bdl_x", "Content-Type": "application/json" }, HINT = `Bearer resource_metadata="${new URL(URL_).origin}/.well-known/oauth-protected-resource/mcp"`;
const untouched = async (f) => { got = null; const r = await f(); return got === null && r; };

for (const where of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
  const about = await (await ask(where)).json();
  check(`${where}: names this address, and signs in at Supabase`, about.resource === URL_ && about.authorization_servers.join() === `${behind}/auth/v1`, JSON.stringify(about));
}
check("older clients find the sign-in server at the root", (await (await ask("/.well-known/oauth-authorization-server")).json()).issuer === "x");
for (const method of ["GET", "POST", "DELETE"]) {
  const r = await untouched(() => ask("/mcp", { method }));
  check(`${method} without a token: 401 with the way to sign in here, and nothing is asked behind it`, r && r.status === 401 && r.headers.get("www-authenticate") === HINT);
}
let r = await ask("/mcp", { body: "{}", headers: { ...WITH, Authorization: "Bearer bdl_revoked" } });
check("a revoked token: 401, and the way to sign in is the one here", r.status === 401 && r.headers.get("www-authenticate") === HINT, `${r.status} ${r.headers.get("www-authenticate")}`);
r = await ask("/mcp", { body: '{"id":1}', headers: { ...WITH, "Mcp-Session-Id": "s0", "MCP-Protocol-Version": "2025-06-18" } });
check("a call goes through with its token, headers and body, and so does the answer", got.method === "POST" && got.url === "/functions/v1/mcp" && got.body === '{"id":1}' && got.headers.authorization === "Bearer bdl_x" && got.headers["mcp-session-id"] === "s0" && got.headers["mcp-protocol-version"] === "2025-06-18"
  && r.status === 200 && (await r.json()).id === 1 && r.headers.get("mcp-session-id") === "s1" && r.headers.get("www-authenticate") === null, JSON.stringify(got));
check("nothing else of the function can be reached here", await untouched(() => ask("/mcp/internal/webhooks/send", { body: "{}", headers: WITH })).then((x) => x?.status === 404) && await untouched(() => ask("/health", { headers: WITH })).then((x) => x?.status === 404));
check("every call runs beside the database, whatever the caller asks for", await (async () => {
  const seen = [];
  for (const [where, headers] of [["/mcp", {}], ["/mcp", { "X-Region": "us-east-1" }], ["/mcp?forceFunctionRegion=us-west-1&x=1", { "x-region": "eu-west-1" }]]) {
    await ask(where, { body: "{}", headers: { ...WITH, ...headers } });
    seen.push(`${got.url} ${got.headers["x-region"]}`);
  }
  return seen.every((s) => s === "/functions/v1/mcp ap-northeast-1"); // the parameter would win over the header
})(), JSON.stringify(got));

// What a browser, or a service that looks for the picture of a site, finds here. /favicon.ico is the three bots, not the
// favicon.ico of botdle.com: that one is for the tabs of the pages, and stays at one bot.
for (const [where, file, type] of [["/favicon.ico", "icons/icon-192.png", /^image\/png$/], ["/icons/icon-192.png", "icons/icon-192.png", /^image\/png$/], ["/apple-touch-icon.png", "icons/apple-touch-icon.png", /^image\/png$/]]) {
  r = await ask(where, { headers: { ...WITH, Cookie: "c=1" } });
  check(`${where} is the picture of botdle.com, kept for a day, and nothing of the caller goes there`, r.status === 200 && type.test(r.headers.get("content-type")) && Buffer.from(await r.arrayBuffer()).equals(fs.readFileSync(path.join(root, "web", file)))
    && r.headers.get("cache-control") === "public, max-age=86400" && !r.headers.has("set-cookie") && got.url === `/site/${file}` && !got.headers.authorization && !got.headers.cookie, `${r.status} ${JSON.stringify(got)}`);
}
r = await ask("/favicon.ico", { method: "HEAD" });
check("HEAD finds the picture too", r.status === 200 && r.headers.get("content-type") === "image/png" && await r.text() === "", r.status);
siteDown = true;
r = await ask("/favicon.ico");
check("when botdle.com does not give it, the caller is sent there, and that is not kept", r.status === 302 && r.headers.get("location") === `${behind}/site/icons/icon-192.png` && !r.headers.has("cache-control"), r.status);
siteDown = false;
r = await untouched(() => ask("/", { headers: WITH }));
const front = await r.text();
check("/ is a small page that says what this is, with the picture and the way to botdle.com", r.status === 200 && /^text\/html\b/.test(r.headers.get("content-type")) && front.length < 1500 && front.includes('<link rel="icon" href="/favicon.ico"') && front.includes('type="image/png" sizes="192x192" href="/icons/icon-192.png"') && front.includes(`href="${behind}/site/"`) && front.includes(URL_)
  && /[\u4e00-\u9fff]/.test(front) && /lang="en"/.test(front) && !/<script/i.test(front), front);
check("HEAD / too, and a POST there is no call", (await ask("/", { method: "HEAD" })).status === 200 && (await untouched(() => ask("/", { body: "{}", headers: WITH }))).status === 404 && (await untouched(() => ask("/favicon.ico", { body: "{}", headers: WITH }))).status === 404);

// The text OpenAI gives to show that the address is ours. It is a variable of the Worker, never in this repository.
const PROOF = "/.well-known/openai-apps-challenge", proof = `test-${Math.random()}`;
r = await untouched(() => ask(PROOF, {}, { OPENAI_APPS_CHALLENGE: proof }));
check("with the variable set, the proof for OpenAI is exactly it, as plain text, and nothing is asked behind it", r && r.status === 200 && /^text\/plain\b/.test(r.headers.get("content-type")) && r.headers.get("cache-control") === "no-store" && await r.text() === proof, r?.status);
r = await untouched(() => ask(PROOF, { method: "HEAD" }, { OPENAI_APPS_CHALLENGE: proof }));
check("HEAD finds it too", r && r.status === 200 && await r.text() === "", r?.status);
const nowhere = await (await ask("/nowhere")).text();
for (const [what, env] of [["no variables at all", undefined], ["the variable not set", {}], ["an empty one", { OPENAI_APPS_CHALLENGE: "" }], ["one of spaces", { OPENAI_APPS_CHALLENGE: " \n" }]]) {
  r = await untouched(() => ask(PROOF, {}, env));
  check(`${what}: 404, as for every address that is not there`, r && r.status === 404 && await r.text() === nowhere, r?.status);
}
for (const [where, init, status] of [["/", {}, 200], [`${PROOF}/x`, {}, 404], [PROOF, { method: "POST" }, 404], ["/mcp", {}, 401], ["/.well-known/oauth-protected-resource", {}, 200]]) {
  r = await untouched(() => ask(where, init, { OPENAI_APPS_CHALLENGE: proof }));
  check(`${init.method ?? "GET"} ${where} is the same with the variable set`, r && r.status === status && !(await r.text()).includes(proof), r?.status);
}
check("the proof is written nowhere here, and a deploy leaves the one that is set", source.split("OPENAI_APPS_CHALLENGE").length === 2 && source.includes("env?.OPENAI_APPS_CHALLENGE;") && !("vars" in config) && config.keep_vars === true
  && read("docs/domain-move.md").includes(`"compatibility_date":"${config.compatibility_date}","keep_bindings":["plain_text"]}`));

const lie = "203.0.113.9", said = Object.fromEntries(["X-Forwarded-For", "X-Real-IP", "CF-Connecting-IP", "True-Client-IP", "Forwarded"].map((k) => [k, lie]));
await ask("/mcp", { body: "{}", headers: { ...WITH, ...said } });
check("an address that a caller makes up is not passed on", got.body === "{}" && !JSON.stringify(got.headers).includes(lie), JSON.stringify(got.headers));
const code = fs.readdirSync(path.join(root, "supabase/functions/mcp")).filter((f) => f.endsWith(".ts") && !f.endsWith("_test.ts")).filter((f) => /forwarded|connecting-ip|real-ip|client-ip|remoteAddr/i.test(read(`supabase/functions/mcp/${f}`)));
check("the function counts nothing by address: through the Worker everyone would have the same one", !code.length, `${code.join()} looks at the caller's address. Let the Worker pass the real one on in a way that no caller can (docs/domain-move.md).`);

// Each part is only sent once the one before has arrived, so a side that waits for the whole never ends.
r = await ask("/mcp", { body: "{}", headers: { ...WITH, "X-Test": "stream" } });
const parts = [];
for await (const part of r.body) { parts.push(Buffer.from(part).toString().trim()); next?.(); next = null; }
check("a stream comes through part by part", parts.join() === "data: 1,data: 2,data: 3" && r.headers.get("content-type") === "text/event-stream", parts.join());
const arrived = new Promise((ok) => { next = ok; });
const up = new ReadableStream({ async start(c) { c.enqueue(Buffer.from('{"a":')); const wait = setInterval(() => { if (got?.parts?.length) { clearInterval(wait); next(); } }, 5); await arrived; c.enqueue(Buffer.from("1}")); c.close(); } });
got = null; await ask("/mcp", { body: up, headers: WITH });
check("and so does a long upload", got.body === '{"a":1}' && got.parts.length === 2, `${got.body} ${got.parts.length}`);
check("the Worker writes nothing to its log: tokens and messages go through it", !logged.length, logged.join(" | "));
server.close();

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
