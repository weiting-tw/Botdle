// Errors come from the servers in English. On the page they are said in the language it
// is in, and one it doesn't know never shows as it came. The words are taken from the edge
// function and the migrations, so a new one is tried here too.
//   cd web/tests && npm install jsdom@25 && node errors.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/", hubDir = dir + "../supabase/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-errors-"));
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const until = async (f) => { for (let i = 0; i < 200; i++) { if (f()) return true; await wait(5); } return false; };
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const list = (name, bad) => check(name, !bad.length, `${bad.length}:\n    ${bad.join("\n    ")}`);

// ---------------------------------------------------------------------------
// what the servers say
// ---------------------------------------------------------------------------
// What a % or ${} stands for: any word will do, a number where one is read.
const filled = (s) => s.replace(/over the (?:%|\$\{[^}]+\}) MB/, "over the 25 MB").replace(/%|\$\{[^}]+\}/g, "7");
// SQL: the last definition of each function counts. Constraints and policies have words of Postgres.
const sql = fs.readdirSync(hubDir + "migrations").sort().map((f) => fs.readFileSync(`${hubDir}migrations/${f}`, "utf8"));
const functions = new Map();
for (const s of sql) for (const m of s.matchAll(/create (?:or replace )?function\s+(?:public\.)?([\w.]+)\s*\([\s\S]*?\bas\s+(\$\w*\$)([\s\S]*?)\2/gi)) functions.set(m[1], m[3]);
const quoted = (s) => filled(s.replaceAll("''", "'"));
const raisedIn = (body) => [...body.matchAll(/raise exception\s+'((?:[^']|'')+)'|hub_pair_error\(\d+, '\w+', '((?:[^']|'')+)'\)/gi)].map((m) => quoted(m[1] ?? m[2])).filter((s) => s !== "7");
// The functions only connectors, MCP agents and jobs of the database call.
const NOT_THE_PAGE = /^(hub_(register|heartbeat|poll|ack|report_status|send_message|send_task|upsert_session|disconnect|event_\w+|bot_\w+|e2e_\w+|mcp_\w+|icon_orphans|attachment_orphans|attachment_slot|pair_start|pair_token|request_approval|cancel_approval|approval|invite_(create|list|mine|revoke)|reassign_task|task_(list|claim|report))|connector_\w+|private\.(mcp_\w+|hub_connector|test_\w+|message_key_\w+|messages_channel_open|messages_unseal|message_seal|message_open_strict|attachment_sweep|bot_require|forbid_log_mutation|invite_admin|task_due_at|messages_seal_task))$/;
const fromSql = [...functions].filter(([name]) => !NOT_THE_PAGE.test(name)).flatMap(([, body]) => raisedIn(body));
// The edge function: from the owner routes on, and what they use.
const api = fs.readFileSync(hubDir + "functions/api/index.ts", "utf8");
const thrown = (s) => [...s.matchAll(/new (?:HttpError\(\d+, "\w+"|BadIcon\()(?:, )?\s*(?:"([^"]+)"|`([^`]+)`)/g)].map((m) => m[1] ?? m[2]).filter((s) => !s.includes("no[2]"));
const table = (name, prefix) => [...api.split(`const ${name}:`)[1].split("\n};")[0].matchAll(/^ {2}(\w+): \[\d+, "\w+", "([^"]+)"\]/gm)].map((m) => `${prefix}_${m[1]}: ${m[2]}`);
const owner = api.indexOf("// ---- owner routes ----"), connector = api.indexOf("// ---- pairing (connector side");
const fromApi = [...thrown(api.slice(0, connector)), ...thrown(api.slice(owner)), ...thrown(fs.readFileSync(hubDir + "functions/api/icon.ts", "utf8")),
  ...table("INVITE_REFUSED", "invite"), ...table("JOIN_REFUSED", "join"), "internal error"].map(filled);
// Supabase itself: Auth, PostgREST and Postgres, Storage, and a browser without a connection.
const LOGIN = ["Signups not allowed for otp", "email rate limit exceeded", "For security purposes, you can only request this after 30 seconds.", "Unable to validate email address: invalid format",
  'Email address "a@b" is invalid', "Error sending magic link email", "Error sending confirmation email", "Database error finding user", "Request rate limit reached", "{}", "Failed to fetch"];
const SUPABASE = [...LOGIN, "JWT expired", "Invalid Refresh Token: Refresh Token Not Found", "Auth session missing!", "Session from session_id claim in JWT does not exist",
  'new row violates row-level security policy for table "messages"', 'new row violates row-level security policy for table "channels"', 'new row violates row-level security policy for table "channel_members"', "permission denied for table workspaces",
  'duplicate key value violates unique constraint "channels_workspace_id_name_key"', 'insert or update on table "channel_members" violates foreign key constraint "channel_members_agent_id_fkey"',
  'new row for relation "messages" violates check constraint "messages_body_check"', "canceling statement due to statement timeout", "Could not find the table 'public.message_reactions' in the schema cache",
  "mime type application/x-foo is not supported", "TypeError: Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource.", "The network connection was lost.", "The Internet connection appears to be offline.", "no answer in time", "HTTP 500", "HTTP 502", "Internal Server Error", "Service Unavailable"];
// Only a broken page gets these: it sends what is asked for, or doesn't offer the action.
// A brief that was changed meanwhile has words of its own, see brief.changed. So has a main point that didn't come, see askPoint.
// The page has no threads yet. With them, answering a message that has just been deleted needs words: take thread_root out then.
// push_thread is not for the page to say: what push_seen answers is dropped, see push.js.
const NO_PERSON = /\bmust (be|have(?! 1 to)|say)\b|required$|^missing bearer|^OAuth clients|^unknown field|must be text|^no route|^no such workspace|^sign in on the web page|^this device signs out by itself|^the bot's owner sets it|^channel_id or|^give either|^say why|^bad message|^each attachment needs|^choose at least|^pick at least|^first select|message key|^e2e takes|^the goal of|^this bot is not in that|^the brief was changed|^summary_|^push_thread|^this address had a trial|^an address or an id|^no such account|^account_(busy|left|gone)|^not_theirs|^workspace_(shared|owned)|^this account is not being deleted|^files_left|^invalid key|^the function was stopped|^say r2|^no file key|^moving files is|^file key .* still needed|^add the Vault secret|^again$|^task_events is append-only|^a deadline needs|^a goal or none|^thread_root: |^at most 500 messages at once|^no such message in a thread/;
const known = [...new Set([...fromApi, ...fromSql, ...SUPABASE])];
check("the words of the servers are found", fromSql.length > 80 && fromApi.length > 30 && ["bot not found", "code not found or expired", "too many open invite links; take some back first"].every((x) => known.includes(x)), `${fromSql.length} ${fromApi.length}`);
const UNKNOWN = ["boom", "something nobody has seen: \"x\" {why} $&", "HTTP 418", ""];

// ---------------------------------------------------------------------------
// the page
// ---------------------------------------------------------------------------
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
const GLOBALS = ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"];
for (const k of GLOBALS) globalThis[k] = w[k];
globalThis.window = w;
w.HTMLElement.prototype.scrollIntoView = () => {};
w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
w.HTMLDialogElement.prototype.close = function () { if (this.open) { this.open = false; this.dispatchEvent(new w.Event("close")); } };
const WS = "ws1", U = "u1";
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }], agents: [{ id: "a1", workspace_id: WS, handle: "orca", display_name: "Orca", created_by: U, capabilities: [] }],
  channel_members: [{ id: "m1", workspace_id: WS, channel_id: "ch1", kind: "agent", agent_id: "a1", permission: "post" }], workspace_members: [{ workspace_id: WS, user_id: U, role: "owner", display_name: "weiting" }],
  messages: [{ id: "x1", workspace_id: WS, channel_id: "ch1", sender_kind: "agent", sender_agent_id: "a1", type: "text", body: "hi", hop: 0, attachments: [], created_at: new Date().toISOString() }],
};
let guardError = null, rosterError = null, otpError = "", hubError = null, authCb;
function from(t) {
  const q = { then: (ok, no) => Promise.resolve(guardError && t === "bot_permission_blocks" ? { data: null, error: guardError } : { data: structuredClone(T[t] ?? []), error: null }).then(ok, no) };
  for (const k of ["select", "gte", "gt", "lt", "lte", "order", "limit", "eq", "in", "is", "not"]) q[k] = () => q;
  q.update = () => { q.then = (ok, no) => Promise.resolve({ data: [], error: null }).then(ok, no); return q; }; // it reaches no row
  return q;
}
globalThis.__mock = { createClient: () => ({
  from, rpc: async (name) => name === "task_list" ? { data: null, error: { code: "PGRST202" } } : name === "channel_roster" && rosterError ? { data: null, error: rosterError } : { data: name === "e2e_access" ? { open: false, keys: false, plan: "Pro" } : [], error: null },
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => ({ error: null }), signInWithOtp: async () => ({ error: new Error(otpError) }) },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; }, removeChannel: () => {}, realtime: { setAuth: async () => {} },
}) };
globalThis.fetch = async (url) => String(url).endsWith("/owner/me/name") && hubError !== null
  ? { ok: false, status: 418, json: async () => ({ message: hubError }) } : { ok: true, status: 200, json: async () => ({ workspace: { id: WS, name: "W", owner_id: U } }) };
const plain = (s) => s.replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";');
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "app.mjs"), plain(fs.readFileSync(dir + "app.js", "utf8")).replace("setInterval(", "(() => {})("));
const log = [], realError = console.error;
console.error = (...x) => { log.push(x.map(String).join(" ")); };
localStorage.setItem("botdle.lang", "zh-Hant");
await import(path.join(tmp, "app.mjs"));
const { LOCALES, setLang } = await import(path.join(tmp, "i18n.js"));
const $ = (id) => w.document.getElementById(id);
const session = { access_token: "jwt", user: { id: U, email: "me@example.com" } };
const submit = (id) => $(id).dispatchEvent(new w.Event("submit", { cancelable: true, bubbles: true }));

const LANGS = ["zh-Hant", "en"], CJK = /[\u3000-\u9fff\uff00-\uffef]/;
// An English sentence: three words in a row that are no names of ours. "MB", "bot" or "email" alone are fine.
const ENGLISH = /[A-Za-z']+[ ,:;]+[A-Za-z']+[ ,:;]+[A-Za-z']+/;
const why = (lang, key, said) => { const [a, b] = LOCALES[lang].text[key].split("{why}"); return said.startsWith(a) && said.endsWith(b) ? said.slice(a.length, said.length - b.length) : null; };
const general = (lang) => LOCALES[lang].text["err.unknown"];
// What is wrong with a reason as it is shown, or "".
const wrong = (lang, shown, raw) => shown === null || !shown ? "nothing is said" : shown === raw || (raw.length > 15 && shown.includes(raw)) ? "as it came"
  : lang === "en" ? (CJK.test(shown) ? "Chinese" : "") : !CJK.test(shown) || ENGLISH.test(shown) ? "English" : "";

// --- signing in
for (const lang of LANGS) {
  setLang(lang);
  const bad = [];
  for (const raw of [...LOGIN, ...UNKNOWN.filter(Boolean)]) {
    otpError = raw; $("login-msg").textContent = ""; $("email").value = "me@example.com"; submit("login-form");
    await until(() => $("login-msg").textContent);
    const x = wrong(lang, why(lang, "login.failed", $("login-msg").textContent), raw);
    if (x) bad.push(`${x}: ${raw} -> ${$("login-msg").textContent}`);
  }
  list(`${lang}: signing in: every refusal in the language of the page`, bad);
}

// --- everything the servers say, where a name is saved: the text there follows the language
setLang("zh-Hant");
authCb("SIGNED_IN", session);
await until(() => !$("app").hidden); await wait(100);
const bad = { "zh-Hant": [], en: [] }, vague = [];
for (const raw of [...known, ...UNKNOWN]) {
  hubError = raw; $("me-input").value = "x"; submit("me-form");
  await until(() => $("me-msg").textContent && !$("me-save").disabled);
  for (const lang of LANGS) {
    setLang(lang);
    const shown = why(lang, "save.failed", $("me-msg").textContent), x = wrong(lang, shown, raw);
    if (x) bad[lang].push(`${x}: ${raw} -> ${$("me-msg").textContent}`);
    if (lang === "en" && known.includes(raw) && !NO_PERSON.test(raw) && shown === general(lang)) vague.push(raw);
  }
  setLang("zh-Hant");
}
for (const lang of LANGS) list(`${lang}: ${known.length} errors of the servers and ${UNKNOWN.length} nobody knows, all in the language of the page`, bad[lang]);
list("those a person can meet say more than that something went wrong", vague);

// --- a task that can't be taken or given says who has it, and why
for (const lang of LANGS) {
  const text = LOCALES[lang].text, said = async (raw) => {
    hubError = raw; $("me-input").value = "x"; submit("me-form"); await until(() => $("me-msg").textContent && !$("me-save").disabled);
    setLang(lang); return why(lang, "save.failed", $("me-msg").textContent);
  };
  let x = await said("task_taken: @orca has this task already");
  check(`${lang}: a task somebody has: who`, x === text["err.task.taken"].replace("{who}", "@orca"), x);
  x = await said("task_limit: at most 5 unfinished tasks at a time, on the plan Small team");
  check(`${lang}: a task list that is full: how many, on which plan`, x === (lang === "en" ? "The Small team plan has room for 5 tasks at a time. Once there are fewer than 5, you can add another" : "Small team 方案同時最多 5 個任務，少於 5 個就能再加"), x);
  for (const [raw, key] of [["the title must have 1 to 200 characters", "err.task.title"], ["the name must have 1 to 80 characters", "err.goal.name"]]) {
    x = await said(raw);
    check(`${lang}: ${raw}: says so`, !!text[key] && x === text[key], x);
  }
  for (const [raw, key] of [["channel_paused", "why.channel_paused"], ["bot_audience", "why.bot_audience"], ["not_in_channel", "why.not_in_channel"], ["nobody_knows", "err.task.cant"]]) {
    x = await said(`${raw}: this bot can't be given the task now`);
    check(`${lang}: a bot that can't be given a task, ${raw}: why`, !!text[key] && x === text[key], x);
  }
}

// --- one that nobody knows
hubError = "boom"; log.length = 0;
submit("me-form"); await until(() => $("me-msg").textContent && !$("me-save").disabled);
for (const lang of ["en", "zh-Hant", "en", "zh-Hant"]) setLang(lang);
check("an unknown error is said in general words", why("zh-Hant", "save.failed", $("me-msg").textContent) === general("zh-Hant"), $("me-msg").textContent);
check("and is in the console, once however often it is drawn", log.filter((x) => x.includes("boom")).length === 1, JSON.stringify(log));
hubError = "bot not found"; log.length = 0;
submit("me-form"); await until(() => $("me-msg").textContent && !$("me-save").disabled);
check("one that is known is not", !log.length, JSON.stringify(log));
hubError = null;

// --- reasons that stay on the page and are drawn again
guardError = new Error("bot not found"); $("channel-gear").click(); await wait(100);
check("the list of the bots says that what they may do can't be read", $("channel-bots").textContent.includes(LOCALES["zh-Hant"].text["guard.failed"].split("{why}")[0]), $("channel-bots").textContent);
$("channel-bots").querySelector("[data-row]:not(.rows)").click();
for (const lang of LANGS) {
  setLang(lang); await wait(20);
  const text = LOCALES[lang].text, said = $("channel-bot").textContent;
  check(`${lang}: why the settings of bots can't be read, also after a change of language`, said.includes(text["guard.failed"].replace("{why}", text["err.botgone"] ?? "?")), said);
}
guardError = null; rosterError = new Error("bot not found");
setLang("zh-Hant"); $("messages").querySelector("[aria-haspopup=dialog][title*=Orca]")?.click(); await wait(100);
check("a refusal of the roster is said in the bot's window", $("bot-sheet").open, "not open");
for (const lang of LANGS) {
  setLang(lang); await wait(20);
  const text = LOCALES[lang].text, said = $("bot-page-state").textContent;
  check(`${lang}: why a bot's state can't be read, also after a change of language`, said.includes(text["botcard.failed"].replace("{why}", text["err.botgone"] ?? "?")), said);
}
rosterError = null;

// --- a limit that reaches no row, and what goes wrong while the page opens
for (const lang of LANGS) {
  setLang(lang); await wait(20);
  const box = [...w.document.querySelectorAll("#channel-sheet input[type=number]")].find((x) => x.max === "20");
  $("toast").textContent = ""; box.value = "7"; box.dispatchEvent(new w.Event("change", { bubbles: true })); await until(() => $("toast").textContent);
  check(`${lang}: a change that reaches no row says who may not`, why(lang, "save.failed", $("toast").textContent) === LOCALES[lang].text["hops.denied"], $("toast").textContent);
}
const getItem = w.Storage.prototype.getItem;
for (const lang of LANGS) {
  setLang(lang);
  authCb("SIGNED_OUT", null); await wait(50); $("toast").textContent = "";
  w.Storage.prototype.getItem = function (k) { if (k === "botdle.oauth") throw new Error("The operation is insecure."); return getItem.call(this, k); };
  authCb("SIGNED_IN", session); await until(() => $("toast").textContent);
  w.Storage.prototype.getItem = getItem;
  check(`${lang}: an error while the page opens is not shown as it came`, why(lang, "load.failed", $("toast").textContent) === general(lang), $("toast").textContent);
}

// ---------------------------------------------------------------------------
// the consent page
// ---------------------------------------------------------------------------
fs.mkdirSync(path.join(tmp, "consent"));
fs.writeFileSync(path.join(tmp, "consent/consent.mjs"), plain(fs.readFileSync(dir + "oauth/consent/consent.js", "utf8")).replace("../../i18n.js", "./i18n.js"));
for (const f of ["i18n.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, "consent", f), { recursive: true });
const consentHtml = fs.readFileSync(dir + "oauth/consent/index.html", "utf8").replace(/<script[^>]*><\/script>/g, "");
const OPEN = [200, { authorization_id: "auth1", client: { name: "Sample" }, redirect_uri: "https://agent.example/cb" }];
const answered = ([status, data]) => { if (!status) throw new TypeError("Failed to fetch"); return { ok: status < 300, status, json: async () => data }; };
let run = 0;
// What the page says to these answers, in each language: to the request, or to Allow.
async function consent(first, then, getSession = async () => ({ data: { session } })) {
  const page = new JSDOM(consentHtml, { url: "http://localhost:3000/oauth/consent/?authorization_id=auth1&lang=zh-Hant" }).window, at = (id) => page.document.getElementById(id);
  for (const k of GLOBALS) globalThis[k] = page[k];
  globalThis.window = page;
  globalThis.__mock = { createClient: () => ({ auth: { getSession } }) };
  globalThis.fetch = async (url, o) => url.includes("/owner/mcp/") ? { ok: true, status: 200, json: async () => ({ client: { id: "c1", name: "Sample" }, workspaces: [{ id: "w1", name: "Home", mine: true }], chosen: null, connected: null, problem: null }) }
    : answered(o.method === "POST" ? then : first);
  // i18n.js takes the page as it is when it is loaded, so each gets its own.
  const name = `i18n${++run}.js`, own = path.join(tmp, "consent");
  fs.copyFileSync(path.join(own, "i18n.js"), path.join(own, name));
  fs.writeFileSync(path.join(own, `consent${run}.mjs`), fs.readFileSync(path.join(own, "consent.mjs"), "utf8").replace("./i18n.js", `./${name}`));
  await import(path.join(own, `consent${run}.mjs`));
  const speak = (await import(path.join(own, name))).setLang;
  if (then) { await until(() => !at("details").hidden); await wait(5); at("approve").click(); }
  await until(() => at("msg").textContent);
  const said = {};
  for (const lang of ["en", "zh-Hant"]) { speak(lang); said[lang] = at("msg").textContent; }
  return said;
}
const refusals = [[400, "authorization request has expired"], [404, "OAuth authorization not found"], [400, "authorization request cannot be processed"], [403, "invalid JWT: unable to parse or verify signature, token is expired by 1h"],
  [401, "This endpoint requires a valid Bearer token"], [403, "Session from session_id claim in JWT does not exist"], [429, "Request rate limit reached"], [500, "Internal Server Error"], [502, null], [0, "Failed to fetch"]];
const consentBad = { "zh-Hant": [], en: [] };
log.length = 0;
for (const [status, msg] of refusals) {
  const answer = [status, msg && { msg }];
  for (const [when, said] of [["asking", await consent(answer)], ["allowing", await consent(OPEN, answer)]]) for (const lang of LANGS) {
    const x = wrong(lang, said[lang], msg ?? "HTTP 502") || (said[lang].includes("undefined") || /[{}]/.test(said[lang]) ? "a gap" : "");
    if (x) consentBad[lang].push(`${x}: ${when}, ${status} ${msg} -> ${said[lang]}`);
  }
}
for (const lang of LANGS) list(`consent, ${lang}: no refusal is shown as it came`, consentBad[lang]);
check("consent: the server's own words are in the console", log.some((x) => x.includes("OAuth authorization not found")), log.join("\n"));
const expired = await consent([400, { msg: "authorization request has expired" }]), offline = await consent([0]);
for (const lang of LANGS) {
  const text = LOCALES[lang].text;
  check(`consent, ${lang}: a request that ran out says to start again, no connection doesn't`, expired[lang] === text["oauth.invalid"] && offline[lang] === text["oauth.notdone"].replace("{why}", text["err.network"]), JSON.stringify([expired[lang], offline[lang]]));
}
const broken = await consent(OPEN, null, async () => { throw new Error("The operation is insecure."); });
for (const lang of LANGS) check(`consent, ${lang}: an error nobody knows is said in general words`, broken[lang] === LOCALES[lang].text["oauth.notdone"].replace("{why}", general(lang)), broken[lang]);

console.error = realError;
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
