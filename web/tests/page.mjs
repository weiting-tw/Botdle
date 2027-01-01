// web/app.js in jsdom, with a stand-in for Supabase and for the hub: what the tests of the page have in common. A test
// gives the rows and says what is special about its server; how the page is loaded is only written here.
//   const w = openWindow();
//   const db = supabase(T);                 // T: { messages: [...], channels: [...] }, read anew at every request
//   globalThis.fetch = hub(workspace);
//   const app = await loadPage(db, { exports: ["S"] });
//   db.auth.tell("INITIAL_SESSION", session);
// What only a browser can show (layout, real dialogs, where Tab goes) is in browser.mjs.
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

export const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
export const SUPABASE_URL = "https://x.supabase.co", HUB_API = `${SUPABASE_URL}/functions/v1/api`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-page-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

export const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

// What the stand-ins were asked that the test didn't provide for. The page may catch the error, so done() fails for it too.
const unexpected = new Set();
const unforeseen = (what) => { unexpected.add(what); return new Error(what); };

// check(name, ok, info): info is shown when it fails. done() says how many passed and ends the test.
export function checks() {
  const results = [];
  return {
    check: (name, ok, info = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${typeof info === "string" ? info : JSON.stringify(info)}`}`); },
    done: () => {
      for (const what of unexpected) { results.push(false); console.log(`FAIL ${what}`); }
      console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
      process.exit(results.length && results.every(Boolean) ? 0 : 1);
    },
  };
}

// A window with index.html in it, which is then the one that app.js sees. The page is in Chinese, on Windows.
// quiet: what jsdom can't do, such as loading the page again, is not printed.
export function openWindow({ url = "http://localhost:3000/", quiet = false } = {}) {
  const w = new JSDOM(fs.readFileSync(WEB + "index.html", "utf8"), { url, pretendToBeVisual: true, ...(quiet && { virtualConsole: new VirtualConsole() }) }).window;
  for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
  globalThis.window = w;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.localStorage.setItem("botdle.lang", "zh-Hant");
  return w;
}

// In place of supabase-js. T has the rows by table; filters, order and limit work on them as in the database, except
// that a row without the column is kept by a filter (only `is` and `not` take it for null). A table that T doesn't have, or
// a column that none of its rows has, is an error.
//   read({ table, columns, by }): called before a read is answered; by: what eq and in ask for, by column. An answer
//     from it, { data, error }, is given instead. It may take its time: the rows are those of when it was asked.
//   write({ table, op, row, rows }): what comes of an insert, update or delete; rows: the ones it reaches. Without an
//     answer from it there was no error. It changes T itself if the change is to be seen.
//     A test without write() fails when the page writes.
//   rpc(name, args): { data, error }; without an answer the test fails. What the page asks by itself is in opening(),
//     NO_WORK and aboutChannel() below: a test names the ones it needs, with its own answers after them, such as
//     rpc: (name) => ({ ...opening(workspace), ...NO_WORK, thread_seen: { data: null } })[name]
//   auth, more: put over what is here.
// auth.tell(event, session) is what supabase-js says about signing in. tell(table, payload) is a change that every live
// connection hears of; channels has the connections, each with its name, status(state) for what happens to it, and heard:
// what it listens to, as [filter, f].
export function supabase(T, { read, write, rpc, auth, ...more } = {}) {
  const channels = [];
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  function from(table) {
    const filters = [], keys = [], by = {};
    let columns = null, most = Infinity, job = null;
    async function answer() {
      const reached = () => (T[table] ?? []).filter((r) => filters.every((f) => f(r)));
      if (job) {
        if (!write) throw unforeseen(`this test has no write() for ${job.op} on ${table}`);
        return { data: null, error: null, ...await write({ table, ...job, rows: reached() }) };
      }
      if (!T[table]) throw unforeseen(`this test has no table ${table}`);
      const rows = reached().sort((a, b) => keys.reduce((so, [k, way]) => so || way * compare(a[k], b[k]), 0));
      const data = structuredClone(rows.slice(0, most)), said = await read?.({ table, columns, by });
      return said ? { data: null, error: null, ...said } : { data, error: null };
    }
    const q = { then: (ok, no) => answer().then(ok, no) };
    const keep = (f) => { filters.push(f); return q; };
    const where = (k, f) => {
      if (T[table]?.length && !T[table].some((r) => k in r)) throw unforeseen(`no row of ${table} in this test has ${k}`);
      return keep((r) => !(k in r) || f(r[k]));
    };
    return Object.assign(q, {
      select: (what) => { columns = what; return q; },
      eq: (k, v) => { by[k] = v; return where(k, (x) => x === v); }, neq: (k, v) => where(k, (x) => x !== v), in: (k, vs) => { by[k] = vs; return where(k, (x) => vs.includes(x)); },
      gt: (k, v) => where(k, (x) => x > v), gte: (k, v) => where(k, (x) => x >= v), lt: (k, v) => where(k, (x) => x < v), lte: (k, v) => where(k, (x) => x <= v),
      is: (k, v) => keep((r) => (r[k] ?? null) === v), not: (k, _is, v) => keep((r) => (r[k] ?? null) !== v),
      order: (k, { ascending = true } = {}) => { keys.push([k, ascending ? 1 : -1]); return q; },
      limit: (n) => { most = n; return q; },
      insert: (row) => { job = { op: "insert", row }; return q; },
      update: (row) => { job = { op: "update", row }; return q; },
      delete: () => { job = { op: "delete" }; return q; },
    });
  }
  function channel(name) {
    const heard = [];
    const c = {
      name, heard, status: () => {},
      on: (_event, filter, f) => { heard.push([filter, f]); return c; },
      subscribe: (f) => { if (f) c.status = f; return c; },
      hears: (table) => heard.some(([filter]) => filter.table === table),
      tell: (table, payload = {}) => { for (const [filter, f] of heard) if (filter.table === table) f(payload); },
    };
    channels.push(c);
    return c;
  }
  let listening;
  return {
    from, channel, channels, removeChannel: (c) => { if (channels.includes(c)) channels.splice(channels.indexOf(c), 1); },
    tell: (table, payload) => {
      const live = channels.filter((c) => c.hears(table));
      if (!live.length) throw new Error(`no live connection listens to ${table}`);
      for (const c of live) c.tell(table, payload);
    },
    rpc: async (name, args) => {
      const said = await rpc?.(name, args);
      if (!said) throw unforeseen(`this test has no answer for the rpc ${name}`);
      return { data: null, error: null, ...said };
    },
    auth: { onAuthStateChange: (f) => { listening = f; }, tell: (event, session) => listening(event, session), signOut: async () => ({ error: null }), ...auth },
    realtime: { setAuth: async () => {} },
    ...more,
  };
}

// What the database answers to what the page asks when it opens, for someone with nothing special: no 🔒 (which Pro has),
// no notifications, this one workspace, and nobody answered in a thread. me: who that is, if not the owner; workspace may
// say their role.
export const opening = (workspace, me = workspace.owner_id) => {
  const mine = workspace.owner_id === me;
  return {
    e2e_access: { data: { open: false, keys: false, plan: "Pro" } },
    push_state: { data: { offered: false } },
    my_workspaces: { data: { max_owned: 5, owned: +mine, workspaces: [{ role: mine ? "owner" : "member", created_at: "2026-12-01T00:00:00+00:00", ...workspace, mine, news: false }] } },
    workspace_seen: { data: null },
    channel_threads: { data: [] },
  };
};
// The list of work, which is read after the next look at everything: no task, and nothing that waits for this person.
export const NO_WORK = { task_list: { data: [] }, waiting_on_me: { data: [] } };
// What is asked about a channel once its settings or the window of a bot are open: its bots, none of which has a task or
// gets its mentions by webhook, and how much bots wrote today. From T as it is now; owner: whose workspace it is.
export const aboutChannel = (T, owner, { p_channel_id: id } = {}) => {
  const day = new Date().setUTCHours(0, 0, 0, 0), role = (who) => who === owner ? "owner" : T.workspace_members.find((m) => m.user_id === who).role;
  const bot = ({ agent_id, duty }) => {
    const a = T.agents.find((x) => x.id === agent_id), all = T.connectors.filter((c) => c.agent_id === agent_id), by = T.workspace_members.some((m) => m.user_id === a.created_by) ? a.created_by : owner;
    const c = all.filter((x) => x.status !== "revoked").sort((x, y) => ((x.paired_at ?? "") < (y.paired_at ?? "") ? 1 : -1))[0], can = (x) => !!c.capabilities?.includes(x);
    const seen = [c?.last_heartbeat_at, c?.last_poll_at].filter(Boolean).sort().at(-1) ?? null, every = c?.observed_poll_interval_seconds ?? null;
    const kind = !c ? "none" : can("hosted") ? "hosted" : can("mcp") ? "mcp" : !c.version || /^(botdle-py\/|web-connect$)/.test(c.version) ? "connector" : "schedule";
    const replies = !seen || c.away_since ? "not_connected" : kind === "mcp" ? "when_it_runs" : kind === "schedule" || (kind === "connector" && every > 60) ? "when_it_checks" : "at_once";
    return { agent_id, handle: a.handle, display_name: a.display_name, you: false, online: all.some((x) => ["connected", "degraded"].includes(x.status)),
      owner: { user_id: by, role: role(by), display_name: role(by) }, connection: { kind, replies, checks_every_seconds: every }, last_seen_at: seen,
      human_only: !!a.human_only, audience: a.audience ?? "owner", open_task_count: 0, open_tasks: [],
      duty: duty ?? a.duty ? { text: duty ?? a.duty, is_verified: false, set_by: duty ? "workspace" : "bot_owner" } : null };
  };
  return {
    channel_roster: { data: T.channel_members.filter((m) => m.channel_id === id && m.kind === "agent" && T.agents.some((a) => a.id === m.agent_id)).map(bot).sort((a, b) => (a.handle < b.handle ? -1 : 1)) },
    channel_usage: { data: { bot_messages_today: T.messages.filter((m) => m.channel_id === id && m.sender_kind === "agent" && Date.parse(m.created_at) >= day).length, starts_over_at: new Date(day + 864e5).toISOString() } },
  };
};

// In place of fetch: the hub knows the workspace, and answer(path, body) says the rest: what it sends back, or
// [status, what]. Nothing from it, and any address that is not the hub's: 404.
export const hub = (workspace, answer) => async (url, { body } = {}) => {
  const at = String(url), of = at.startsWith(HUB_API) ? at.slice(HUB_API.length) : null;
  const said = of === null ? undefined : await answer?.(of, body && JSON.parse(body)) ?? (of === "/owner/bootstrap" ? { workspace } : undefined);
  const [status, what] = Array.isArray(said) ? said : said === undefined ? [404, { message: "not found" }] : [200, said];
  return new Response(JSON.stringify(what), { status, headers: { "content-type": "application/json" } });
};

// Runs app.js as it is, next to a supabase.js that gives `client` and a config.js with the addresses above. What it
// imports at its start is there by itself. tick() of the page is not called every 5 s: the test does it, with app.tick.
//   client: or a function, called in place of createClient with what that gets.
//   exports: names in app.js that the test wants to have.
//   files: parts that app.js only loads when they are needed, such as "push.js", with what they import. One that is not
//     named can't be loaded, as without a network.
let pages = 0, at;
export async function loadPage(client, { exports = [], files = [] } = {}) {
  at = path.join(tmp, String(++pages));
  const write = (name, text) => fs.writeFileSync(path.join(at, name), text);
  const ours = new Set(["app.js", "supabase.js", "config.js"]);
  const copy = (name) => {
    if (ours.has(name)) return;
    ours.add(name);
    fs.cpSync(WEB + name, path.join(at, name), { recursive: true });
    if (name.endsWith(".js")) copyImports(name);
  };
  const copyImports = (name) => { for (const [, from] of fs.readFileSync(WEB + name, "utf8").matchAll(/^(?:import|export) .*from "(\..+?)";/gm)) copy(path.join(path.dirname(name), from)); };
  fs.mkdirSync(at);
  copyImports("app.js"); files.forEach(copy);
  write("package.json", '{"type":"module"}');
  globalThis.__supabase = client;
  write("supabase.js", "const client = globalThis.__supabase;\nexport const createClient = (...x) => typeof client === \"function\" ? client(...x) : client;\n");
  fs.copyFileSync(WEB + "config.js", path.join(at, "config-real.js"));
  write("config.js", `export * from "./config-real.js";\nexport const SUPABASE_URL = "${SUPABASE_URL}", SUPABASE_PUBLISHABLE_KEY = "sb_publishable_page", HUB_API = "${HUB_API}", R2_FILES = "";\n`);
  const src = fs.readFileSync(WEB + "app.js", "utf8"), timer = "setInterval(tick, 5000);";
  if (src.split(timer).length !== 2) throw new Error(`app.js no longer has "${timer}" once: change it in page.mjs too`);
  write("app.js", `${src.replace(timer, "")}\nexport { ${["tick", ...exports].join(", ")} };\n`);
  return import(path.join(at, "app.js"));
}
// A file beside app.js, the same one that the page has: const { setLang } = await part("i18n.js").
export const part = (name) => import(path.join(at, name));
