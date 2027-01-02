// More than one workspace on the page: coming with an invite link, going from one
// workspace to another, the members and links sheet, what a member doesn't get,
// being removed, and whom a bot listens to. web/app.js with a mocked Supabase.
//   cd web/tests && npm install jsdom@25 && node workspaces.test.mjs
// As in signout.test.mjs each page is a new JSDOM, and location.reload() opens the
// next one with the storage of the browser and the tab.
import { aboutChannel, HUB_API, checks, newWindow, NO_WORK, opening, runPage, supabase, unforeseen } from "./page.mjs";
import { signsOut } from "./signs-out.mjs";
const { check, done } = checks();
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const until = async (ok) => { for (let i = 0; i < 100; i++) { if (ok()) return true; await wait(30); } return false; };

const SRC = "https://raw.githubusercontent.com/weiting-tw/Botdle/main/connector/botdle.py", SEEN = "https://x.supabase.co/rest/v1/rpc/workspace_seen"; // what the page asks beside the hub
process.on("unhandledRejection", () => {}); // a page that was left may fail as it likes

const login = (who) => ({ access_token: who, user: { id: `u-${who}`, email: `${who}@example.com` } });
const ANN = login("ann"), BEN = login("ben");
// Ann's workspace with two channels, and Ben's own.
function world({ benIn = null } = {}) {
  const now = new Date().toISOString();
  const said = (id, ws, ch, who, body) => ({ id, workspace_id: ws, channel_id: ch, sender_kind: "human", sender_user_id: `u-${who}`, type: "text", body, created_at: now, hop: 0, attachments: [], idempotency_key: null });
  const B = {
    workspaces: [{ id: "wa", name: "Ann's lab", owner_id: "u-ann" }, { id: "wb", name: "Ben's place", owner_id: "u-ben" }],
    workspace_members: [{ workspace_id: "wa", user_id: "u-ann", role: "owner", display_name: "Ann" }, { workspace_id: "wb", user_id: "u-ben", role: "owner", display_name: "Ben" }],
    channels: [{ id: "c1", workspace_id: "wa", name: "general", hop_limit: 10 }, { id: "c2", workspace_id: "wa", name: "secret", hop_limit: 10 }, { id: "cb", workspace_id: "wb", name: "home", hop_limit: 10 }],
    channel_members: [{ id: "m1", workspace_id: "wa", channel_id: "c1", kind: "agent", user_id: null, agent_id: "a1", permission: "post" }, { id: "mb", workspace_id: "wb", channel_id: "cb", kind: "agent", user_id: null, agent_id: "ab", permission: "post" }],
    agents: [{ id: "a1", workspace_id: "wa", handle: "helper", display_name: "Helper", created_by: "u-ann", audience: "owner" }, { id: "ab", workspace_id: "wb", handle: "bbot", display_name: "Bbot", created_by: "u-ben", audience: "owner" }],
    messages: [said("x1", "wa", "c1", "ann", "from the lab"), said("x2", "wa", "c2", "ann", "lab secret"), said("x3", "wb", "cb", "ben", "from my place")],
    connectors: [{ id: "k1", workspace_id: "wa", agent_id: "a1", status: "connected", capabilities: [], version: "botdle-py/0.12.0", last_poll_at: now, last_heartbeat_at: now, paired_at: now }],
    message_state_log: [], delivery_events: [], task_assignments: [], message_reactions: [], approvals: [], channel_briefs: [], bot_permission_blocks: [],
  };
  if (benIn) join(B, benIn);
  return B;
}
function join(B, { role = "member", channels = ["c1"] }) {
  B.workspace_members.push({ workspace_id: "wa", user_id: "u-ben", role, display_name: null });
  for (const c of channels) B.channel_members.push({ id: `h-${c}`, workspace_id: "wa", channel_id: c, kind: "human", user_id: "u-ben", agent_id: null, permission: "post" });
}
// What Row Level Security leaves of a table for someone.
function seen(B, me, t) {
  const role = (ws) => B.workspace_members.find((m) => m.workspace_id === ws && m.user_id === me)?.role;
  const channel = (id) => { const c = B.channels.find((x) => x.id === id), r = c && role(c.workspace_id); return !!r && (r !== "member" || B.channel_members.some((m) => m.channel_id === id && m.user_id === me)); };
  return B[t]?.filter((r) => t === "workspaces" ? role(r.id) : t === "channels" ? channel(r.id) : r.channel_id ? channel(r.channel_id) : role(r.workspace_id));
}

// Whose workspace the channel is in that is asked about.
const ownerOf = (B, { p_channel_id: id } = {}) => B.workspaces.find((w) => w.id === B.channels.find((c) => c.id === id)?.workspace_id)?.owner_id;
// The tables as they are for who is signed in.
const rowsFor = (B, T) => new Proxy({}, { get: (_, t) => seen(B, T.session?.user.id, t) });

function tab(B, { session = null, hash = "", local = {}, rpc = {} } = {}) {
  const T = { pages: 0, calls: [], updates: [], subs: [], inserts: [], rpcs: [], session, hub: {}, rpc };
  // As public.my_workspaces() answers; B.news: the ids with something new.
  const mine = () => { const me = T.session?.user.id, all = seen(B, me, "workspaces").map(({ id, name, owner_id }) => ({ id, name, owner_id, mine: owner_id === me, role: B.workspace_members.find((m) => m.workspace_id === id && m.user_id === me).role, created_at: "", news: !!B.news?.includes(id) })).sort((a, b) => b.mine - a.mine); return { max_owned: B.max ?? 5, owned: all.filter((w) => w.mine).length, workspaces: all }; };
  T.open = (address, kept, tabOnly) => {
    T.pages++; T.errors = [];
    const w = newWindow(address, { local: kept, tab: tabOnly }), d = w.document;
    const reload = () => { T.shownAtReload = !d.getElementById("app").hidden; setTimeout(() => { if (T.w === w) T.open(w.location.href, { ...w.localStorage }, { ...w.sessionStorage }); }, 20); };
    const usualRpc = (fn, args) => ({ ...opening(B.workspaces[0]), ...NO_WORK, my_workspaces: { data: mine() }, task_list: { error: { code: "PGRST202" } }, ...aboutChannel(B, ownerOf(B, args), args),
      audit_people: { data: B.workspace_members.map((m) => ({ user_id: m.user_id, name: m.display_name ?? m.user_id.slice(2), role: m.role })) }, search_messages: { data: [] } })[fn];
    const db = supabase(rowsFor(B, T), {
      read: ({ table, columns }) => T.refuse === `${table}:${columns}` ? { error: { message: "refused" } } : B.unreadable === table ? { error: { message: "unreadable" } } : null,
      write: ({ table, op, row, rows }) => {
        if (op === "insert") { T.inserts.push([table, row]); return T.insert?.(table, row); }
        T.updates.push([table, row]); for (const r of rows) Object.assign(r, row);
      },
      rpc: (fn, args) => { T.rpcs.push([fn, args]); return T.rpc[fn] ? T.rpc[fn](args) : usualRpc(fn, args); },
      auth: { signInWithOtp: async () => ({ error: T.otp ?? null }), ...signsOut(async () => (T.auth("SIGNED_OUT", null), { error: null })) },
      storage: { from: () => ({}) },
    }), { channel } = db;
    // What each live connection listens to, and a way to say that something came.
    db.channel = (name) => {
      const c = channel(name);
      T.subs.push({ get filters() { return c.heard.flatMap(([f]) => f.filter ?? []); }, get heard() { return Object.fromEntries(c.heard.map(([{ table, filter }, f]) => [table, { filter, f }])); } });
      return c;
    };
    const fetch = async (address, { body } = {}) => {
      if (T.seen && String(address).endsWith("/rpc/workspace_seen")) await T.seen();
      const p = String(address).replace(HUB_API, ""), b = body ? JSON.parse(body) : {}, me = T.session?.user.id;
      T.calls.push([p, b]);
      const usual = {
        "/owner/bootstrap": () => ({ workspace: seen(B, me, "workspaces").toSorted((x, y) => (y.owner_id === me) - (x.owner_id === me))[0] }),
        "/owner/plan": () => ({ enforced: false }), "/owner/invites/mine": () => ({ enabled: false }), [SEEN]: () => null, [SRC]: () => new Response("", { status: 404 }),
        "/owner/invites/redeem": () => ({ status: "none" }), "/owner/me/name": ({ name }) => ({ display_name: name }),
        "/owner/workspace-invites/list": () => ({ invites: B.links ?? [] }),
      };
      const got = await (T.hub[p] ?? usual[p])?.(b);
      if (got === undefined) throw unforeseen(`this test has no answer of the hub for ${p}`);
      return got instanceof Response ? got : Response.json(got instanceof Error ? { message: got.message } : got, { status: got instanceof Error ? 409 : 200 });
    };
    Object.assign(T, { w, d, $: (id) => d.getElementById(id), auth: (event, s) => { T.session = s; db.auth.tell(event, s); } });
    Object.assign(T, runPage(w, db, { reload, fetch, console: { ...console, error: (...x) => T.errors.push(x.map((y) => y?.stack ?? y).join(" ")), warn() {} } }));
    setTimeout(() => db.auth.tell("INITIAL_SESSION", T.session));
  };
  T.did = (p) => T.calls.filter(([x]) => x === p).map(([, b]) => b);
  T.press = (text, root = T.d) => { const b = [...root.querySelectorAll("button")].find((x) => x.textContent.trim() === text || x.getAttribute("aria-label") === text); if (!b) throw new Error(`no button "${text}" in ${root.textContent.slice(0, 300)}`); b.click(); };
  T.type = (n, v) => { n.value = v; n.dispatchEvent(new T.w.Event("input", { bubbles: true })); };
  T.submit = (n) => n.dispatchEvent(new T.w.Event("submit", { cancelable: true, bubbles: true }));
  T.at = (text) => until(() => !T.$("app").hidden && T.$("messages").textContent.includes(text));
  T.open("http://localhost:3000/" + hash, Object.fromEntries(Object.entries({ "botdle.lang": "en", "botdle.guide.u-ann": "off", "botdle.guide.u-ben": "off", ...local }).filter(([, v]) => v !== null)));
  return T;
}
const LOOK = "/owner/workspace-invites/look", ACCEPT = "/owner/workspace-invites/accept";
// Refused with the code for why. The sentence says nothing, unless a check gives one.
const because = (reason, message = "boom") => Response.json({ error: "refused", reason, message }, { status: 409 });
const invited = (B, T, x = {}) => Object.assign(T.hub, {
  [LOOK]: () => ({ status: "ok", role: "member", workspace: { id: "wa", name: "Ann's lab" }, invited_by: "Ann", channels: ["general"], ...x }),
  [ACCEPT]: () => { join(B, { role: x.role ?? "member" }); return { status: "ok", workspace_id: "wa", role: x.role ?? "member" }; } });

// As /owner/workspaces/create answers: the same request again is the same workspace.
const CREATE = "/owner/workspaces/create";
const makes = (B, T) => {
  const made = new Map(), me = T.session.user.id;
  T.hub[CREATE] = ({ name, request_id }) => {
    if (!made.has(request_id)) {
      const id = `wn${made.size}`; made.set(request_id, { id, name, owner_id: me });
      B.workspaces.push({ id, name, owner_id: me }); B.workspace_members.push({ workspace_id: id, user_id: me, role: "owner", display_name: null }); B.channels.push({ id: `cn${id}`, workspace_id: id, name: "general" });
    }
    return { workspace: made.get(request_id) };
  };
  return made;
};
const menu = (T) => ({ open: () => T.$("ws-name").click(), shown: () => !T.$("ws-menu").hidden, row: (key) => T.$("ws-menu").querySelector(`[data-key="${key}"]`), keys: () => [...T.$("ws-menu").querySelectorAll("[data-key]")].map((b) => b.dataset.key).join(), text: () => T.$("ws-menu").textContent });
// The workspaces in the menu, and going to one by its name. The hub's answer may still be on its way.
const spaces = (T) => [...T.$("ws-menu").querySelectorAll('[role="menuitemradio"]')];
const named = (T, name) => spaces(T).find((b) => b.querySelector("b").textContent === name);
const go = async (T, name) => { T.$("ws-name").click(); await until(() => named(T, name)); named(T, name).click(); };
// The one that is open, as the menu under the name has it: opened, read and closed again.
const current = (T) => { T.$("settings-sheet").close(); T.$("ws-name").click(); const says = spaces(T).find((b) => b.getAttribute("aria-checked") === "true").querySelector("b").textContent; T.$("ws-name").click(); return says; };

// ---- coming with a link ----
{
  const B = world(), T = tab(B, { hash: "#invite=tok-1" }); invited(B, T); await wait();
  check("signed out: the page says that an invite waits, in one sentence", !T.$("login").hidden && !T.$("login-invited").hidden && T.$("login-invited").textContent === "You're invited to a Botdle workspace", T.$("login-invited").textContent);
  check("the token is out of the address at once", !T.w.location.href.includes("tok-1") && !T.w.location.hash, T.w.location.href);
  check("... and nothing was asked yet", !T.calls.some(([p]) => p.startsWith("/owner")));
  const says = () => T.$("login-msg").textContent, speak = async (code) => { const n = T.d.querySelector("[data-lang]"); n.value = code; n.dispatchEvent(new T.w.Event("change")); await wait(); };
  check("invited, before anything is sent: nothing about an account", !says() && !/account/.test(T.$("login-card").textContent), T.$("login-card").textContent);
  T.otp = { message: "Signups not allowed for otp" }; T.type(T.$("email"), "new@example.com"); T.submit(T.$("login-form")); await wait();
  check("invited, without an account: it says so, and whom to ask for one", /no Botdle account/.test(says()) && /Ask the person who invited you to set up your account/.test(says()), says());
  await speak("zh-Hant");
  check("... in the other language too", /還沒有 Botdle 帳號/.test(says()) && /請聯絡邀請你的人，幫你開通帳號/.test(says()), says());
  await speak("en");
  T.otp = { message: "email rate limit exceeded" }; T.submit(T.$("login-form")); await wait();
  check("invited, another error: only that one", /too many|wait|later/i.test(says()) && !/invited you/.test(says()), says());
  // The link in the e-mail opens another tab: only localStorage goes with it.
  const local = Object.fromEntries(Object.entries(T.w.localStorage)), M = tab(B, { session: BEN, local }); invited(B, M);
  await until(() => M.$("join")?.querySelector("form"));
  const text = M.$("loading").textContent;
  check("signed in, in another tab: who invites, where to, which channels, that earlier messages show, and as whom", ["Ann", "Ann's lab", "# general", "earlier messages", "ben@example.com"].every((x) => text.includes(x)), text);
  check("asked before a workspace is made or anything is joined", M.did(LOOK)[0]?.token === "tok-1" && !M.did("/owner/bootstrap").length && !M.did(ACCEPT).length && M.$("app").hidden, JSON.stringify(M.calls));
  M.type(M.$("join-name"), "Benny"); M.submit(M.$("join").querySelector("form"));
  check("joined: that workspace opens", await M.at("from the lab") && M.$("ws-name").textContent === "Ann's lab", M.$("ws-name").textContent);
  check("... with one accept, the name given, and no workspace of their own made", M.did(ACCEPT).length === 1 && M.did("/owner/me/name")[0]?.name === "Benny" && !M.did("/owner/bootstrap").length);
  check("... and the token is kept nowhere", !JSON.stringify([...Object.entries(M.w.localStorage), ...Object.entries(M.w.sessionStorage)]).includes("tok-1"));
  check("... only the channels they were given", M.$("channels").textContent.includes("general") && !M.$("channels").textContent.includes("secret"));
}
{
  const T = tab(world()); await wait();
  T.otp = { message: "Signups not allowed for otp" }; T.type(T.$("email"), "new@example.com"); T.submit(T.$("login-form")); await wait();
  check("no invite, without an account: the words are as they were", T.$("login-invited").hidden && T.$("login-msg").textContent === "Not sent: There is no Botdle account for this email. For now, someone has to invite you. If you were invited, ask that person to set up your account", T.$("login-msg").textContent);
}
{
  const B = world(), T = tab(B, { hash: "#invite=tok-2", session: BEN }); invited(B, T);
  await until(() => T.$("join")?.querySelector("form"));
  T.press("Not now", T.$("join"));
  check("not now: their usual workspace opens and nothing is joined", await T.at("from my place") && !T.did(ACCEPT).length && !T.w.localStorage.getItem("botdle.invite"));
}
{
  const B = world(), T = tab(B, { hash: "#invite=tok-3", session: BEN }); invited(B, T, { role: "admin", channels: [] });
  await until(() => T.$("join")?.querySelector("form"));
  check("an admin link says that every channel shows", /every channel/.test(T.$("join").textContent) && /admin/.test(T.$("join").textContent) && !T.$("join").querySelector("ul"));
}
for (const [status, says] of [["invalid", /not found/], ["revoked", /taken back/], ["expired", /has expired/], ["used_up", /already been used/], ["left", /You left/]]) {
  const T = tab(world(), { hash: "#invite=tok-4", session: BEN }); T.hub[LOOK] = () => new Error(`join_${status}: refused`);
  await until(() => T.$("join"));
  const said = T.$("join")?.textContent ?? "";
  T.press("Go on to Botdle");
  check(`a link that is ${status}: says so, and the page goes on`, says.test(said) && await T.at("from my place") && !T.w.localStorage.getItem("botdle.invite"), said);
}
{
  let slow = true;
  const B = world(), T = tab(B, { hash: "#invite=tok-5", session: BEN }); invited(B, T); const look = T.hub[LOOK];
  T.hub[LOOK] = () => slow ? new Error("join_rate_limited: wait") : look();
  await until(() => T.$("join"));
  const said = T.$("join").textContent; slow = false; T.press("Try again");
  check("too many tries: it can be tried again, the link stays", /10 minutes/.test(said) && await until(() => T.$("join")?.querySelector("form")), said);
  T.hub[ACCEPT] = () => new Error("join_used_up: gone"); T.submit(T.$("join").querySelector("form"));
  check("used up between looking and joining: says so", await until(() => /already been used/.test(T.$("join")?.textContent)), T.$("join").textContent);
}
for (const [reason, says, message] of [["join_invalid", /not found/], ["join_revoked", /taken back/], ["join_expired", /has expired/], ["join_used_up", /already been used/], ["join_left", /You left/], ["nobody_knows", /has expired/, "join_expired: refused"]]) {
  const T = tab(world(), { hash: "#invite=tok-4", session: BEN }); T.hub[LOOK] = () => because(reason, message);
  await until(() => T.$("join"));
  const said = T.$("join")?.textContent ?? "", over = !/Try again/.test(said);
  if (over) T.press("Go on to Botdle");
  check(`the code is ${reason}, the sentence “${message ?? "boom"}”: the link is over, and the page goes on`, over && says.test(said) && await T.at("from my place") && !T.w.localStorage.getItem("botdle.invite"), said);
}
{
  let slow = true;
  const B = world(), T = tab(B, { hash: "#invite=tok-5", session: BEN }); invited(B, T); const look = T.hub[LOOK];
  T.hub[LOOK] = () => slow ? because("join_rate_limited") : look();
  await until(() => T.$("join"));
  const said = T.$("join").textContent, kept = !!T.w.localStorage.getItem("botdle.invite"), retry = /Try again/.test(said); slow = false; if (retry) T.press("Try again");
  check("only the code says that it was too many tries: it can be tried again, the link stays", retry && kept && /10 minutes/.test(said) && await until(() => T.$("join")?.querySelector("form")), said);
}
{
  const T = tab(world(), { hash: "#invite=tok-5", session: BEN }); T.hub[LOOK] = () => because("join_rate_limited", "join_expired: refused");
  await until(() => T.$("join"));
  const said = T.$("join")?.textContent ?? "";
  check("the code says too many tries, the sentence that the link is over: the code counts, and the link stays", /Try again/.test(said) && /10 minutes/.test(said) && !!T.w.localStorage.getItem("botdle.invite"), said);
}
for (const reason of [["bot_gone"], { toString: "bot_gone" }, "constructor", 7, null, true]) {
  const T = tab(world(), { hash: "#invite=tok-4", session: BEN }); T.hub[LOOK] = () => because(reason, "join_expired: refused");
  await until(() => T.$("join"));
  const said = T.$("join")?.textContent ?? "";
  check(`a code that ${typeof reason === "string" ? "the page doesn't know" : "is no text"}, ${JSON.stringify(reason)}: the sentence decides that the link is over`, /has expired/.test(said) && !/Try again/.test(said) && !T.w.localStorage.getItem("botdle.invite"), said);
}
{
  const T = tab(world({ benIn: {} }), { hash: "#invite=tok-6", session: BEN }); T.hub[LOOK] = () => ({ status: "already_member", workspace_id: "wa" });
  check("already a member: that workspace opens and it says so", await T.at("from the lab") && /already in/.test(T.$("toast").textContent) && !T.did(ACCEPT).length, T.$("toast").textContent);
}
{
  const B = world(), T = tab(B, { session: BEN }); invited(B, T); await T.at("from my place");
  T.w.location.hash = "#invite=tok-7";
  check("a link pasted into a page that is open: it is asked there too", await until(() => T.pages === 2 && T.$("join")?.querySelector("form")) && !T.w.location.hash);
}

// ---- from one workspace to another ----
{
  const T = tab(world({ benIn: {} }), { session: BEN }); await T.at("from my place");
  T.type(T.$("body"), "half a thought"); T.$("ws-name").click(); await until(() => spaces(T).length === 2);
  check("the menu lists both, which one is open, and whose they are", spaces(T).map((b) => `${b.querySelector("b").textContent}|${b.getAttribute("aria-checked")}|${b.querySelector("small").textContent}`).join() === "Ben's place|true|Yours,Ann's lab|false|You were invited", T.$("ws-menu").textContent);
  named(T, "Ann's lab").click();
  check("switched: only the other one's content", await T.at("from the lab") && T.pages === 2 && !/my place|Bbot|half a thought/.test(T.d.body.textContent) && !T.$("body").value);
  check("... and nothing of the old one showed while it loaded", T.shownAtReload === false);
  check("a member sees no other workspace's rows live either", T.subs.at(-1).filters.every((f) => /c1|wa/.test(f)), T.subs.at(-1).filters.join());
  T.type(T.$("body"), "for the lab"); await go(T, "Ben's place");
  check("back: the draft is where it was written", await T.at("from my place") && T.$("body").value === "half a thought", T.$("body").value);
  await go(T, "Ann's lab"); await T.at("from the lab");
  check("... in the other one too", T.$("body").value === "for the lab", T.$("body").value);
  const again = tab(world({ benIn: {} }), { session: BEN, local: Object.fromEntries(Object.entries(T.w.localStorage)) });
  check("opened another day: the workspace they were in last", await again.at("from the lab"));
  const other = tab(world({ benIn: {} }), { session: ANN, local: Object.fromEntries(Object.entries(T.w.localStorage)) });
  check("... which says nothing about the next person", await other.at("from the lab") && other.did("/owner/bootstrap").length === 1);
  check("... and the hub is told the page's language, for a workspace it may make", other.did("/owner/bootstrap")[0].lang === "en", JSON.stringify(other.did("/owner/bootstrap")));
  const zh = tab(world({ benIn: {} }), { session: BEN, local: { "botdle.lang": "zh-Hant" } });
  check("... also in Chinese", await zh.at("from my place") && zh.did("/owner/bootstrap")[0]?.lang === "zh-Hant", JSON.stringify(zh.did("/owner/bootstrap")));
}
{ // how much of the plan the tasks take is asked anew: here of the owner of the other workspace
  const PLAN = { enforced: true, plan: "free", source: "default", expires_at: null, choice: { plan: "free", units: 3, bots: [] }, bot_messages: { used: 0 }, light_per_bot: 4, tasks: { used: 2, limit: 2 }, plans: [{ id: "free", name: "Free", currency: "USD", price_month: 0, bots: 3, bot_messages_per_month: 3000, tasks: 2 }] };
  const T = tab(world({ benIn: {} }), { session: BEN, rpc: { task_list: () => ({ data: [], error: null }), waiting_on_me: () => ({ data: [], error: null }),
    task_quota: ({ p_workspace_id: id }) => ({ data: id === "wb" ? { used: 2, limit: 2, plan: "Free" } : { full: true }, error: null }) } });
  T.hub["/owner/plan"] = () => PLAN;
  const shown = (id) => T.$(id).hidden ? "" : T.$(id).textContent, OWN = "The Free plan has room for 2 tasks at a time. Finish one to add another", OTHERS = "The task list is full. You can add another once tasks are finished";
  const work = async () => { await until(() => shown("work-full") || (T.$("work").hidden && !T.$("work-open").hidden && (T.$("work-open").click(), false))); return [shown("work-quota").includes("2 / 2"), shown("work-full"), !!shown("work-unlisted")].join("|"); };
  const add = async () => { [...T.d.querySelectorAll("#channels li > :first-child")][0].click(); await until(() => T.d.querySelector(".more-btn")); T.d.querySelector(".more-btn").click(); T.$("msg-menu").querySelector("button:last-child").click(); const says = shown("task-add-full"); T.$("task-add-sheet").close(); return says; };
  await T.at("from my place"); let list = await work(), window = await add();
  check("tasks, in one's own workspace: how many of how many", list === `true|${OWN}|true` && window === OWN, [list, window]);
  await go(T, "Ann's lab"); await T.at("from the lab");
  const first = [shown("work-quota"), shown("work-full"), shown("work-unlisted")].join(""); list = await work(); window = await add();
  check("... in someone else's: only that it is full, on the page and in the window, and nothing of before", !first.includes("Free") && list === `false|${OTHERS}|false` && window === OTHERS && !T.$("work-quota").textContent, [first, list, window]);
  await go(T, "Ben's place"); await T.at("from my place"); list = await work();
  check("... and back: the numbers of one's own", list === `true|${OWN}|true`, list);
  T.$("ws-name").click(); T.$("ws-menu").querySelector('[data-key="add"]').click(); await wait();
  check("... a new one counts toward the same plan, its bots and its tasks", !T.$("ws-new-plan").hidden && T.$("ws-new-plan").textContent === "The bots and tasks in all your workspaces count toward one plan.", T.$("ws-new-plan").outerHTML);
  T.$("ws-new-sheet").close(); await add(); // and what the window says is there still
  const d = T.d, left = () => ["work-quota", "work-full", "work-unlisted", "task-add-full"].map((id) => d.getElementById(id).textContent).join(""), was = left();
  T.auth("SIGNED_OUT", null);
  check("... signed out: not a word of it is left in the page", was.includes("2 / 2") && !left(), left());
}
{
  const B = world({ benIn: {} }); B.workspaces.pop(); B.workspace_members.splice(1, 1); B.channels.pop();
  const T = tab(B, { session: BEN }); await T.at("from the lab");
  makes(B, T);
  T.$("ws-open").click(); await until(() => T.$("ws-body").querySelector(".to-spaces")); T.press("Open the workspace menu", T.$("ws-body"));
  check("the settings have no list of workspaces, but a button that opens the menu, with the focus in it", !T.$("settings-sheet").open && !T.$("ws-menu").hidden && T.$("ws-menu").contains(T.d.activeElement) && !T.$("ws-mine") && !T.$("ws-add"), T.d.activeElement?.outerHTML);
  menu(T).row("add").click();
  T.type(T.$("ws-new-name"), "My Botdle"); T.submit(T.$("ws-new"));
  check("someone with no workspace of their own can make one from the settings, and it opens", await until(() => T.pages === 2 && T.$("ws-name").textContent === "My Botdle") && !T.did("/owner/workspaces/own").length, T.$("ws-name").textContent);
}

// ---- what a member gets ----
{
  const B = world({ benIn: {} }), T = tab(B, { session: BEN, local: { "botdle.workspace.u-ben": "wa", "botdle.guide.u-ben": null } }); await T.at("from the lab");
  check("a member isn't offered to connect a bot; the guide is about calling one", await until(() => !T.$("guide").hidden) && T.$("add-open").hidden && !T.$("guide-open").hidden && /Welcome to “Ann's lab”/.test(T.$("guide").textContent) && !/connect/i.test(T.$("guide").textContent), T.$("guide").textContent);
  [...T.$("bots").querySelectorAll("button")][0].click(); await until(() => T.$("bot-body").textContent);
  check("a bot's sheet: no revoking or deleting; it says whom the bot listens to", !T.$("bot-body").querySelector(".manage") && /listens only to Ann/.test(T.$("bot-body").textContent) && !T.$("bot-body").querySelector("input.audience"), T.$("bot-body").textContent);
  T.$("bot-sheet").close(); T.$("channel-gear").click(); await wait(); T.$("channel-bots").querySelector("button[data-row]").click();
  await until(() => T.$("bot-body").textContent);
  check("a channel's settings, and the window of a bot in it: nothing to press that the database refuses", T.$("bot-sheet").open && T.$("bot-body").textContent && ![T.$("channel-panel"), T.$("bot-body")].some((x) => x.querySelector(".remove-bot, .add-bot, .add-seat, .duty-form, .stepper")), T.$("bot-body").textContent); T.$("bot-sheet").close();
  T.$("channel-sheet").close(); T.$("ws-open").click(); await until(() => T.$("ws-people"));
  T.$("ws-open").click();
  check("a member's page of the name is not empty: the name to read, and where to switch", T.$("ws-shown")?.textContent === "Ann's lab" && /Workspace name/.test(T.$("ws-body").textContent) && /use the workspace menu/.test(T.$("ws-body").textContent) && !!T.$("ws-body").querySelector("button.to-spaces") && !T.$("ws-body").querySelector("input, form"), T.$("ws-body").textContent);
  check("the members, but no links and no managing", /Ann/.test(T.$("ws-people").textContent) && !T.$("ws-links") && !T.$("ws-rename") && T.$("ws-people").querySelectorAll("details").length === 1 && !T.did("/owner/workspace-invites/list").length, T.$("ws-people").textContent);
  T.hub["/owner/members/u-ben/remove"] = () => { B.workspace_members = B.workspace_members.filter((m) => !(m.workspace_id === "wa" && m.user_id === "u-ben")); return {}; };
  T.press("Leave this workspace"); await wait(); T.$("ask-yes").click();
  check("leaving: their own opens, and it says what happened", await T.at("from my place") && /no longer in the workspace “Ann's lab”/.test(T.$("toast").textContent), T.$("toast").textContent);
}
{
  const B = world({ benIn: {} }), T = tab(B, { session: BEN, local: { "botdle.workspace.u-ben": "wa" } }); await T.at("from the lab");
  B.workspace_members = B.workspace_members.filter((m) => !(m.workspace_id === "wa" && m.user_id === "u-ben"));
  T.w.dispatchEvent(new T.w.Event("focus"));
  check("removed by someone else: gone from the page at the next read, and it says so", await T.at("from my place") && !/from the lab/.test(T.d.body.textContent) && /no longer in/.test(T.$("toast").textContent), T.$("messages").textContent);
}
{
  const B = world({ benIn: { channels: [] } }), T = tab(B, { session: BEN, local: { "botdle.workspace.u-ben": "wa" } });
  check("in no channel: says so, with no box to write in", await T.at("no channel for you yet") && T.$("composer").hidden, T.$("messages").textContent);
  check("... and doesn't listen to a channel that isn't there", T.subs.every((s) => s.filters.every((f) => !/undefined|null/.test(f))), T.subs.map((s) => s.filters).join());
  B.channel_members.push({ id: "h", workspace_id: "wa", channel_id: "c1", kind: "human", user_id: "u-ben", agent_id: null, permission: "post" });
  T.w.dispatchEvent(new T.w.Event("focus"));
  check("... added to one: it shows by itself, and live", await T.at("from the lab") && !T.$("composer").hidden && T.subs.at(-1).filters.includes("channel_id=eq.c1"), T.subs.at(-1).filters.join());
}

// ---- members and links, for who manages them ----
{
  const B = world({ benIn: {} }), T = tab(B, { session: ANN }); await T.at("from the lab");
  B.links = [{ id: "i1", role: "member", max_uses: 1, uses: 1, created_by: "u-ann", expires_at: new Date().toISOString(), status: "used_up", channels: [{ id: "c1", name: "general" }] }];
  T.$("ws-open").click(); await until(() => T.$("link-form"));
  check("someone who gave no name yet is told apart by the start of their e-mail, for an admin", /ben/.test(T.$("ws-people").textContent), T.$("ws-people").textContent);
  check("a used link can't be taken back anymore", /Used up/.test(T.$("ws-links").textContent) && ![...T.$("ws-links").querySelectorAll("button")].some((b) => b.textContent === "Take back"));
  const picks = [...T.$("link-form").querySelectorAll(".picks input")];
  check("a new link: one use, seven days, the open channel", T.$("link-uses").value === "1" && T.$("link-days").value === "7" && picks.filter((i) => i.checked).map((i) => i.value).join() === "c1");
  picks[0].checked = false; T.submit(T.$("link-form")); await wait();
  check("without a channel nothing is made, and it says why", !T.did("/owner/workspace-invites/create").length && /at least one channel/.test(T.$("link-form").textContent));
  picks[1].checked = true;
  T.hub["/owner/workspace-invites/create"] = (b) => { B.links.unshift({ id: "i2", role: b.role, max_uses: b.max_uses, uses: 0, created_by: "u-ann", expires_at: new Date().toISOString(), status: "open", channels: [{ id: "c2", name: "secret" }] }); return { id: "i2", token: "new-tok", ...b }; };
  T.submit(T.$("link-form")); await until(() => T.$("link-url"));
  check("made: the hub gets what was picked", JSON.stringify(T.did("/owner/workspace-invites/create")[0]) === JSON.stringify({ workspace_id: "wa", role: "member", channel_ids: ["c2"], max_uses: 1, valid_days: 7 }), JSON.stringify(T.did("/owner/workspace-invites/create")));
  check("... and the link is shown, with the token after #", T.$("link-url").textContent === "http://localhost:3000/#invite=new-tok", T.$("link-url").textContent);
  T.hub["/owner/workspace-invites/i2/revoke"] = () => { B.links[0].status = "revoked"; return { id: "i2", changed: true }; };
  T.press("Take back", T.$("ws-links")); await until(() => /Taken back/.test(T.$("ws-links").textContent));
  check("taken back: the list says so and the link is gone from the page", /Taken back/.test(T.$("ws-links").textContent) && !T.$("link-url"));

  const ben = () => T.d.querySelector('#ws-people details[data-user="u-ben"]');
  ben().open = true;
  T.hub["/owner/members/u-ben/channels"] = (b) => { B.channel_members = B.channel_members.filter((m) => m.user_id !== "u-ben"); for (const c of b.channel_ids) B.channel_members.push({ id: `h-${c}`, workspace_id: "wa", channel_id: c, kind: "human", user_id: "u-ben", agent_id: null, permission: "post" }); return {}; };
  const box = T.$("see-u-ben-c2"); box.focus(); box.checked = true; box.dispatchEvent(new T.w.Event("change")); await until(() => T.did("/owner/members/u-ben/channels").length && T.$("see-u-ben-c2") !== box);
  check("a member's channels: all that are ticked go to the hub, and the row stays open under the keyboard", T.did("/owner/members/u-ben/channels")[0].channel_ids.join() === "c1,c2" && T.$("see-u-ben-c2").checked && ben().open && T.d.activeElement.id === "see-u-ben-c2");
  T.hub["/owner/members/u-ben/role"] = ({ role }) => { B.workspace_members.find((m) => m.user_id === "u-ben" && m.workspace_id === "wa").role = role; return {}; };
  T.press("Make admin", ben()); await wait();
  check("making an admin is asked first", T.$("ask").open && !T.did("/owner/members/u-ben/role").length);
  T.$("ask-yes").click(); await until(() => /Every|every channel/.test(ben().textContent));
  check("... then done", T.did("/owner/members/u-ben/role")[0]?.role === "admin" && /admin/.test(ben().textContent), ben().textContent);
  T.hub["/owner/members/u-ben/remove"] = () => { B.workspace_members = B.workspace_members.filter((m) => !(m.workspace_id === "wa" && m.user_id === "u-ben")); return {}; };
  T.press("Remove from workspace", ben()); await wait(); T.$("ask-yes").click(); await until(() => !ben());
  check("removed: gone from the list", !ben() && T.did("/owner/members/u-ben/remove")[0]?.workspace_id === "wa");
}
{
  const B = world({ benIn: { role: "admin" } }), T = tab(B, { session: BEN, local: { "botdle.workspace.u-ben": "wa" } }); await T.at("from the lab");
  B.workspace_members.push({ workspace_id: "wa", user_id: "u-cat", role: "member", display_name: "Cat" });
  T.$("ws-open").click(); await until(() => T.$("link-form"));
  const text = T.$("ws-people").textContent;
  check("an admin: invites members, not admins; removes members; makes nobody an admin", !T.$("link-role") && /Remove from workspace/.test(text) && !/Make admin/.test(text), text);
}

// ---- the workspace's name: only its owner changes it, and everyone sees it at once ----
const inWa = () => ({ "botdle.workspace.u-ben": "wa" });
const RENAME = "/owner/workspaces/rename";
const renames = (B, T) => { T.hub[RENAME] = ({ workspace_id, name }) => { B.workspaces.find((w) => w.id === workspace_id).name = name; return { workspace_id, name }; }; };
const said = (T, name) => T.subs.at(-1).heard.workspaces?.f({ eventType: "UPDATE", new: { id: "wa", name, owner_id: "u-ann" }, old: {} });
const minuteLater = (T) => { const now = Date.now; Date.now = () => now() + 61000; try { T.tick(); } finally { Date.now = now; } };
const ready = (T) => until(() => T.$("ws-rename") && T.d.activeElement === T.$("ws-rename"));
const allSelected = (n) => !!n && n.selectionStart === 0 && n.selectionEnd === n.value.length;
{
  const B = world({ benIn: {} }), T = tab(B, { session: ANN }); await T.at("from the lab"); renames(B, T);
  const head = () => T.$("ws-name");
  check("owner: the name in the side bar is a button, named by the workspace, that says it opens a menu", head().tagName === "BUTTON" && head().type === "button" && head().textContent === "Ann's lab" && head().title === "Switch workspace" && head().getAttribute("aria-haspopup") === "menu" && head().getAttribute("aria-expanded") === "false" && !head().hasAttribute("aria-label"), head().outerHTML);
  head().click();
  check("... pressed, no settings yet, but a line that says it renames", !T.$("settings-sheet").open && menu(T).row("settings").textContent === "Rename workspace", menu(T).text());
  menu(T).row("settings").click();
  check("... that one pressed, the sheet opens with the name focused and selected", await ready(T) && T.$("settings-sheet").open && allSelected(T.$("ws-rename")), T.d.activeElement?.outerHTML);
  T.$("settings-sheet").close(); await wait();
  T.$("settings-sheet").close(); await wait(); T.$("ws-open").click(); await until(() => T.$("ws-rename"));
  check("opened the usual way, nothing is focused by itself", T.d.activeElement !== T.$("ws-rename"));
  const inp = () => T.$("ws-rename"), save = () => T.submit(inp().closest("form"));
  T.type(inp(), "   "); save(); await wait();
  check("a blank name is refused where it can be seen, and nothing is asked", !T.did(RENAME).length && !T.updates.length && !!inp().validationMessage && head().textContent === "Ann's lab", inp().validationMessage);
  T.type(inp(), "  The lab  ");
  check("... typing again takes the refusal away", !inp().validationMessage);
  save(); await until(() => head().textContent === "The lab");
  check("saved through the hub with the trimmed name, and not in the table", JSON.stringify(T.did(RENAME)) === JSON.stringify([{ workspace_id: "wa", name: "The lab" }]) && !T.updates.length, JSON.stringify([T.did(RENAME), T.updates]));
  check("... the side bar and the field show it", head().textContent === "The lab" && inp().value === "The lab", head().textContent);
  T.hub[RENAME] = () => new Error("only the owner");
  T.type(inp(), "Mine now"); save();
  check("refused by the hub: it says so and the name stays", await until(() => /Not saved/.test(T.$("toast").textContent)) && head().textContent === "The lab", T.$("toast").textContent);

  // Someone else renames it while this person is typing.
  await until(() => T.$("link-form"));
  const at = inp(); T.type(at, "half a na"); at.focus(); T.type(T.$("link-uses"), "7");
  const uses = T.$("link-uses");
  check("live: the page listens to its own workspace", T.subs.at(-1).heard.workspaces?.filter === "id=eq.wa", T.subs.at(-1).heard.workspaces?.filter);
  B.workspaces[0].name = "Elsewhere"; said(T, "Elsewhere");
  check("renamed by someone else: side bar and field change at once, with no reload", head().textContent === "Elsewhere" && at.defaultValue === "Elsewhere" && T.pages === 1, head().textContent);
  check("... and what is half typed and the focus stay", inp() === at && at.value === "half a na" && T.d.activeElement === at && T.$("link-uses") === uses && uses.value === "7", `${at.value} ${T.d.activeElement?.id}`);
  T.hub["/owner/workspace-invites/create"] = () => ({ id: "i2", token: "tok" }); T.submit(T.$("link-form")); await until(() => T.$("link-url"));
  check("... also when the sheet is drawn again", inp().value === "half a na", inp().value);
  T.type(inp(), "Elsewhere"); said(T, "Once more");
  check("a field nobody changed follows", inp().value === "Once more" && head().textContent === "Once more", inp().value);
  check("... and the menu has the new name", current(T) === "Once more", current(T));
}
{
  const B = world({ benIn: {} }), T = tab(B, { session: ANN }); await T.at("from the lab"); renames(B, T);
  const inp = () => T.$("ws-rename"), gate = () => { let open; const held = new Promise((ok) => { open = ok; }); return { held, open }; };
  // The names are read at once, the links later; a rename comes in between.
  const links = gate(); T.hub["/owner/workspace-invites/list"] = async () => { await links.held; return { invites: [] }; };
  T.$("ws-open").click(); await until(() => T.did("/owner/workspace-invites/list").length); await wait();
  B.workspaces[0].name = "Newer"; said(T, "Newer");
  links.open(); await until(inp);
  check("renamed while the sheet is still being read: the new name stays, in it too", T.$("ws-name").textContent === "Newer" && inp().value === "Newer", [T.$("ws-name").textContent, inp().value].join(" | "));
  const saving = gate(), save = T.hub[RENAME]; T.hub[RENAME] = async (b) => { await saving.held; return save(b); };
  const old = inp(); T.type(old, "First"); T.submit(old.closest("form")); await until(() => T.did(RENAME).length);
  T.type(old, "First and more"); old.focus(); old.setSelectionRange(2, 4);
  saving.open(); await until(() => inp() !== old && inp());
  check("typed on while it was being saved: the text and the place in it stay", T.$("ws-name").textContent === "First" && inp().value === "First and more" && T.d.activeElement === inp() && inp().selectionStart === 2 && inp().selectionEnd === 4, [T.$("ws-name").textContent, inp().value, inp().selectionStart, inp().selectionEnd].join(" | "));
}
for (const role of ["member", "admin"]) {
  const B = world({ benIn: { role } }), T = tab(B, { session: BEN, local: inWa() }); await T.at("from the lab");
  const head = T.$("ws-name");
  check(`${role}: the name is a button with no word of renaming`, head.tagName === "BUTTON" && head.textContent === "Ann's lab" && !/rename/i.test(head.title + (head.getAttribute("aria-label") ?? "")), head.outerHTML);
  head.click();
  check(`${role}: nor in its menu, which has the settings`, menu(T).row("settings").textContent === "Workspace settings" && !/rename/i.test(menu(T).text()), menu(T).text());
  menu(T).row("settings").click(); await until(() => T.$("ws-people"));
  check(`${role}: that line opens the sheet, with no form to rename`, T.$("settings-sheet").open && !T.$("ws-rename") && !T.$("ws-body").querySelector("input, form") && T.$("ws-shown").textContent === "Ann's lab", T.$("ws-body").textContent);
  B.workspaces[0].name = "Renamed"; said(T, "Renamed");
  check(`${role}: a rename shows live, also in the open sheet`, T.$("ws-name").textContent === "Renamed" && T.$("ws-shown").textContent === "Renamed" && T.pages === 1, `${T.$("ws-name").textContent} | ${T.$("ws-shown").textContent}`);
  check(`${role}: and in the menu`, current(T) === "Renamed", current(T));
  B.workspaces[0].name = "Missed"; minuteLater(T);
  check(`${role}: an event that was missed is made up by the read once a minute`, await until(() => T.$("ws-name").textContent === "Missed"), T.$("ws-name").textContent);
  T.refuse = "workspaces:name"; B.workspaces[0].name = "Unread";
  B.channels[0].name = "still-read"; minuteLater(T);
  check(`${role}: a name that can't be read leaves the rest of the page working`, await until(() => T.$("channels").textContent.includes("still-read")) && T.$("ws-name").textContent === "Missed", T.$("ws-name").textContent);
}

{
  const B = world(), T = tab(B, { hash: "?pair=ABCD", session: ANN });
  T.hub["/owner/pair/lookup"] = () => ({ requested_name: "Mine", capabilities: [], expires_at: new Date().toISOString() });
  await until(() => !T.$("pair-review").hidden);
  said(T, "New lab");
  check("a bot waiting to be approved: the form says the new name", /New lab/.test(T.$("pair-info").textContent) && !/Ann's lab/.test(T.$("pair-info").textContent), T.$("pair-info").textContent);
}
// Where a new bot goes: said while it is named, and beside its code.
{
  const B = world(), T = tab(B, { session: ANN }), says = () => T.$("add-place").textContent; await T.at("from the lab");
  T.hub["/owner/connect"] = ({ handle }) => ({ connect_code: "bdd_1", agent: { id: "a9", handle, display_name: handle, workspace_id: "wa" }, expires_at: new Date(Date.now() + 1800000).toISOString() });
  T.$("add-open").click(); T.$("pick-code").click();
  check("a new bot: the form says which workspace it goes to", !T.$("connect-form").hidden && !T.$("add-code").hidden && says() === "This bot will be added to Ann's lab", says());
  T.type(T.$("connect-name"), "Orca"); T.type(T.$("connect-handle"), "orca"); T.submit(T.$("connect-form")); await until(() => !T.$("connect-result").hidden);
  check("... and so does its code, which is for that one", !T.$("connect-result").hidden && !T.$("add-code").hidden && says().endsWith("Ann's lab") && T.did("/owner/connect")[0].workspace_id === "wa", says());
  said(T, "<i>New</i> lab");
  check("... renamed meanwhile: the new name, as text", says() === "This bot will be added to <i>New</i> lab" && !T.$("add-place").querySelector("i"), T.$("add-place").innerHTML);
}

// ---- whom a bot listens to ----
{
  const B = world({ benIn: {} }), T = tab(B, { session: ANN });
  B.message_state_log = [{ id: 1, message_id: "x1", channel_id: "c1", state: "failed", reason_code: "bot_audience", detail: { agent_id: "a1", owner_id: "u-ann" }, at: new Date().toISOString() }];
  await T.at("from the lab");
  check("a bot that wasn't woken: the message says why, and who can help", /listens only to its owner/.test(T.$("messages").textContent), T.$("messages").textContent);
  T.$("bots").querySelector("button").click(); await until(() => T.$("bot-body").querySelector("input.audience"));
  const box = T.$("bot-body").querySelector("input.audience");
  T.hub["/owner/agents/a1/audience"] = ({ audience }) => { B.agents[0].audience = audience; return { audience, failed_events: 2 }; };
  check("off by default", !box.checked);
  box.checked = true; box.dispatchEvent(new T.w.Event("change")); await until(() => /Everyone/.test(T.$("toast").textContent));
  check("its owner opens it to the workspace", T.did("/owner/agents/a1/audience")[0].audience === "members" && /Everyone/.test(T.$("toast").textContent));
  await wait(300);
  const now = T.$("bot-body").querySelector("input.audience"); now.checked = false; now.dispatchEvent(new T.w.Event("change")); await until(() => /only to you/.test(T.$("toast").textContent));
  check("... and closes it: what waited from others is said", T.did("/owner/agents/a1/audience")[1]?.audience === "owner" && /2 messages/.test(T.$("toast").textContent), T.$("toast").textContent);
}
{
  const T = tab(world(), { session: ANN }); await T.at("from the lab"); T.$("bots").querySelector("button").click(); await until(() => T.$("bot-body").textContent);
  check("alone in the workspace: nothing about it", !T.$("bot-body").querySelector(".audience") && !T.$("bot-body").querySelector("input.audience"));
}

// ---- the menu under the workspace's name ----
const key = (T, k) => { const e = new T.w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }); T.d.activeElement.dispatchEvent(e); return e.defaultPrevented; };
const down = (T, n) => n.dispatchEvent(new T.w.MouseEvent("pointerdown", { bubbles: true }));
const reads = (T) => T.rpcs.filter(([fn]) => fn === "my_workspaces").length, looks = (T) => [...T.rpcs, ...T.calls].filter(([fn]) => /(^|\/rpc\/)workspace_seen$/.test(fn)).map(([, a]) => a.p_workspace_id).join();
const slow = () => { let open; const held = new Promise((ok) => { open = ok; }); return { held, open }; };
{
  const B = world({ benIn: {} }); B.workspaces[0].name = `<img src=x onerror="alert(1)"> lab`; B.news = ["wa", "wb"];
  const T = tab(B, { session: BEN, local: inWa() }), M = menu(T); await T.at("from the lab"); await until(() => reads(T));
  M.open();
  const [a, b] = ["wa", "wb"].map(M.row);
  check("the menu: their own, the one they were invited to, the settings, and a new one last", M.keys() === "wb,wa,settings,add" && /You were invited/.test(a.textContent) && /Yours/.test(b.textContent) && M.row("add").textContent === "New workspace", M.keys() + M.text());
  check("... said to be a menu that is open, with one of the workspaces checked", T.$("ws-menu").getAttribute("role") === "menu" && !!T.$("ws-menu").getAttribute("aria-label") && T.$("ws-name").getAttribute("aria-expanded") === "true" && a.getAttribute("role") === "menuitemradio" && a.getAttribute("aria-checked") === "true" && b.getAttribute("aria-checked") === "false" && T.d.activeElement === a, T.$("ws-menu").outerHTML);
  check("... the other one has news, in words; the open one never", /New messages/.test(b.textContent) && !/New messages/.test(a.textContent), M.text());
  check("... a name is text, whatever is in it", !T.$("ws-menu").querySelector("img") && a.querySelector("b").textContent === B.workspaces[0].name, a.innerHTML);
  const at = () => T.d.activeElement.dataset.key ?? T.d.activeElement.id;
  key(T, "ArrowDown"); const next = at(); key(T, "End"); const last = at(); key(T, "ArrowDown"); const round = at(); key(T, "Home"); key(T, "ArrowUp");
  check("... the arrows, Home and End go through it", [next, last, round, at()].join() === "settings,add,wb,add", [next, last, round, at()].join());
  const taken = key(T, "Escape");
  check("... Esc closes it, and the focus is on the name again", taken && !M.shown() && at() === "ws-name" && T.$("ws-name").getAttribute("aria-expanded") === "false", at());
  M.open(); down(T, T.$("messages"));
  check("... so does a press beside it", !M.shown());
  M.open(); T.$("ws-name").click();
  check("... and a second press on the name", !M.shown());
  M.open(); T.$("me").click();
  check("... and the account's menu, which opens instead", !M.shown() && !T.$("account-menu").hidden); T.$("me").click();
  M.open(); M.row("wa").click(); await wait();
  check("the one that is open, pressed: only the menu goes", !M.shown() && T.pages === 1);
  M.open(); said(T, "New name");
  check("renamed by someone else while it is open: it says so, and the focus stays", M.row("wa").querySelector("b").textContent === "New name" && at() === "wa", M.text());
  M.row("wb").click();
  check("another one pressed: that one opens", await T.at("from my place") && T.pages === 2 && T.$("ws-name").textContent === "Ben's place", T.$("ws-name").textContent);
}
{
  const B = world({ benIn: {} }), T = tab(B, { session: BEN }), M = menu(T); await T.at("from my place"); await until(() => reads(T)); await wait();
  const gate = slow(), said = { max_owned: 5, owned: 1, workspaces: [{ id: "wb", name: "Ben's place", mine: true }, { id: "wa", name: "Ann's lab", mine: false, news: true }] };
  T.rpc.my_workspaces = async () => { await gate.held; return { data: said, error: null }; };
  M.open(); const kept = M.row("wa");
  check("opened: the last answer is there at once, while the hub is asked again", M.keys() === "wb,wa,settings,add" && !/New messages/.test(M.text()) && reads(T) === 2, M.keys());
  kept.focus(); gate.open(); await until(() => /New messages/.test(M.text()));
  check("... then the news shows, and the focus stays on its line", /New messages/.test(M.row("wa").textContent) && T.d.activeElement === M.row("wa"), M.text());
}
{
  // What the page says as it goes can be cut off by its going: so it waits, but not for a hub that doesn't answer.
  const B = world({ benIn: {} }), T = tab(B, { session: BEN }), M = menu(T); await T.at("from my place"); await until(() => reads(T));
  const gate = slow(), said = []; let done = false;
  T.seen = async () => { said.push(T.pages); await gate.held; done = true; };
  M.open(); M.row("wa").click(); await until(() => said.length); await wait(100);
  check("gone to another one: the hub is told first that this one was looked at", said[0] === 1 && T.pages === 1 && !done, `${said} ${T.pages}`);
  gate.open(); check("... and with its answer the other one opens", await T.at("from the lab") && T.pages === 2, T.pages);
  T.seen = () => new Promise(() => {}); await until(() => reads(T)); M.open(); const from = Date.now(); M.row("wb").click();
  check("no answer: it opens all the same, after a second", await T.at("from my place") && T.pages === 3 && Date.now() - from >= 900, `${T.pages} ${Date.now() - from}`);
}
const missing = async () => ({ data: null, error: { message: "Could not find the function public.my_workspaces without parameters in the schema cache" } });
{
  const B = world({ benIn: {} }), T = tab(B, { session: BEN, rpc: { my_workspaces: missing } }), M = menu(T); await T.at("from my place"); M.open();
  check("a database without my_workspaces: the table says which there are, with nothing about news", await until(() => M.keys().includes("wa")) && [...M.keys().split(",")].sort().join() === "add,settings,wa,wb" && !/New messages/.test(M.text()) && /You were invited/.test(M.row("wa").textContent) && !M.row("add").getAttribute("aria-disabled"), M.keys());
}
{
  const B = world({ benIn: {} }), T = tab(B, { session: BEN, rpc: { my_workspaces: missing } }), M = menu(T);
  T.refuse = "workspaces:id,name,owner_id"; await T.at("from my place"); M.open(); await until(() => /could not be read/.test(M.text()));
  check("nothing can be read: the open one, the settings and a new one are there, and it says what is missing", M.keys() === "wb,settings,add" && /Ben's place/.test(M.row("wb").textContent) && /could not be read/.test(M.text()), M.text());
}
{ // asked twice, and the first answer comes last
  const gate = slow(); let asked = 0;
  const T = tab(world(), { session: BEN, rpc: { my_workspaces: async () => { const late = !asked++; if (late) await gate.held; return { data: { max_owned: 5, owned: 1, workspaces: [{ id: "wb", name: "Ben's place", mine: true }, { id: "wz", name: "Zoo", news: !late }] }, error: null }; } } }), M = menu(T); await T.at("from my place"); await until(() => asked);
  M.open(); await until(() => M.row("wz")); gate.open(); await wait();
  check("a late answer to an earlier question changes nothing", asked === 2 && /New messages/.test(M.row("wz").textContent), M.text());
}
{ // the answer comes when the person is gone
  const B = world({ benIn: {} }), gate = slow();
  const T = tab(B, { session: BEN, rpc: { my_workspaces: async () => { await gate.held; return { data: { max_owned: 5, owned: 1, workspaces: [{ id: "wa", name: "Ann's lab" }, { id: "wb", name: "Ben's place" }] }, error: null }; } } }), M = menu(T); await T.at("from my place");
  M.open(); const box = T.$("ws-menu"), had = box.textContent; T.auth("SIGNED_OUT", null); gate.open(); await wait(10);
  check("signed out: the menu goes with what it said, and a late answer doesn't bring it back", /Ben's place/.test(had) && box.hidden && !box.textContent, box.textContent);
}
{ // signed out and in again as someone else, in the page that was not loaded again
  const B = world({ benIn: {} }), gate = slow(); let asked = 0;
  const T = tab(B, { session: BEN, rpc: { my_workspaces: async () => { if (asked++) return missing(); await gate.held; return { data: { max_owned: 1, owned: 1, workspaces: [{ id: "wb", name: "Ben's place", news: true }] }, error: null }; } } }); await T.at("from my place");
  await until(() => asked); T.auth("SIGNED_OUT", null); T.auth("SIGNED_IN", ANN); gate.open(); await T.at("from the lab"); await wait();
  const M = menu(T); M.open(); await wait();
  check("the next person gets nothing of what the one before was answered", !/Ben's place/.test(M.text()) && /Ann's lab/.test(M.text()) && !M.row("add").getAttribute("aria-disabled"), M.text());
}

// ---- another workspace of one's own ----
{
  const B = world(), T = tab(B, { session: BEN }), M = menu(T), made = makes(B, T), make = T.hub[CREATE]; await T.at("from my place");
  const form = () => { M.open(); M.row("add").click(); }, send = () => T.submit(T.$("ws-new")), msg = () => T.$("ws-new-msg").textContent;
  form();
  check("New workspace: a small form, with the name focused", T.$("ws-new-sheet").open && T.d.activeElement === T.$("ws-new-name") && !M.shown() && T.$("ws-new-name").maxLength === 80 && T.$("ws-new-plan").hidden, T.d.activeElement.outerHTML);
  T.type(T.$("ws-new-name"), "   "); send(); await wait();
  check("... no name: it says so, and nothing is asked", msg() === "Type a name" && !T.did(CREATE).length, msg());
  const gate = slow(); let lost = true;
  T.hub[CREATE] = async (b) => { const got = make(b); if (!lost) return got; await gate.held; return new Error("Failed to fetch"); };
  T.type(T.$("ws-new-name"), "  Trips  "); send(); send(); T.$("ws-new-go").click(); await wait();
  check("... pressed twice: one request, with the name trimmed, and the button waits", T.did(CREATE).length === 1 && T.did(CREATE)[0].name === "Trips" && T.$("ws-new-go").disabled, JSON.stringify(T.did(CREATE)));
  T.$("ws-new-sheet").close(); await wait(); form(); send(); await wait();
  check("... closed and opened again meanwhile: still that one", T.did(CREATE).length === 1 && T.$("ws-new-name").value === "  Trips  " && T.$("ws-new-go").disabled, T.did(CREATE).length);
  gate.open(); await until(msg);
  check("... the answer got lost: it says so, and it can be pressed again", /Not created/.test(msg()) && !T.$("ws-new-go").disabled && T.$("ws-new-name").value === "  Trips  " && T.pages === 1, msg());
  lost = false; send();
  check("... the same request goes again, so there is one new workspace, and it opens", await until(() => T.pages === 2 && T.$("ws-name").textContent === "Trips") && made.size === 1 && new Set(T.did(CREATE).map((b) => b.request_id)).size === 1, `${made.size} ${JSON.stringify(T.did(CREATE))}`);
  await until(() => !T.$("app").hidden);
  check("... with #general in it, and it says that it was made", /general/.test(T.$("channels").textContent) && /Trips.* is ready/.test(T.$("toast").textContent), T.$("toast").textContent);
  form(); T.type(T.$("ws-new-name"), "Trips"); send();
  check("a form opened later is another request: a second one, with the same name if they like", await until(() => T.pages === 3) && made.size === 2, made.size);
}
{ // no answer said whether it was made
  const B = world(), T = tab(B, { session: BEN }), M = menu(T), made = makes(B, T), make = T.hub[CREATE]; await T.at("from my place");
  const form = () => { M.open(); M.row("add").click(); }, field = () => T.$("ws-new-name"), msg = () => T.$("ws-new-msg").textContent, send = () => T.submit(T.$("ws-new"));
  const again = async () => { T.$("ws-new-sheet").close(); await wait(); form(); }, ids = () => T.did(CREATE).map((b) => b.request_id);
  T.hub[CREATE] = () => new Error("not today"); form(); T.type(field(), "Trips"); send(); await until(msg); const no = msg(); await again();
  check("refused, closed and opened again: an empty form", /^Not created/.test(no) && !field().value && !msg(), `${no} | ${field().value} | ${msg()}`);
  T.hub[CREATE] = (b) => { make(b); throw new TypeError("Failed to fetch"); }; T.type(field(), "Trips"); send(); await until(msg); await again();
  check("no answer, closed and opened again: the name is still there, and it says that this is not certain", field().value === "Trips" && /can’t tell yet/.test(msg()), `${field().value} | ${msg()}`);
  send(); await until(() => T.did(CREATE).length === 3 && !T.$("ws-new-go").disabled);
  check("... sent again it is the same request, but not that of the one refused", ids()[1] === ids()[2] && ids()[0] !== ids()[1] && made.size === 1, ids().join());
  T.type(field(), "Books"); send(); await until(() => T.did(CREATE).length === 4 && !T.$("ws-new-go").disabled);
  check("... with another name it is another one, so nobody gets the old name", ids()[3] !== ids()[2] && [...made.values()].map((w) => w.name).join() === "Trips,Books", [...made.values()].map((w) => w.name).join());
  T.type(field(), "Trips"); send(); await until(() => T.did(CREATE).length === 5 && !T.$("ws-new-go").disabled);
  check("... and back to the first name: the first request", ids()[4] === ids()[1] && made.size === 2, ids().join());
}
{ // made, but they stay because of a file
  const B = world(), T = tab(B, { session: BEN }), M = menu(T); makes(B, T); await T.at("from my place"); await until(() => reads(T)); await wait();
  Object.defineProperty(T.$("attach-input"), "files", { configurable: true, value: [new T.w.File(["abc"], "a.txt", { type: "text/plain" })] }); T.$("attach-input").dispatchEvent(new T.w.Event("change"));
  M.open(); M.row("add").click(); await wait(); const before = reads(T); T.type(T.$("ws-new-name"), "Trips"); T.submit(T.$("ws-new")); await until(() => T.$("ask").open); T.$("ask-no").click();
  check("made, and they stay for a file that was not sent: it says that it was made, and the list is read again", await until(() => /Trips.* is ready/.test(T.$("toast").textContent)) && T.pages === 1 && reads(T) === before + 1, `${T.$("toast").textContent} ${T.pages} ${reads(T)} ${before}`);
}
{
  const B = world(); B.max = 3; for (const id of ["w3", "w4"]) { B.workspaces.push({ id, name: id, owner_id: "u-ben" }); B.workspace_members.push({ workspace_id: id, user_id: "u-ben", role: "owner" }); }
  const T = tab(B, { session: BEN }), M = menu(T); await T.at("from my place"); await until(() => reads(T)); await wait(); M.open();
  const add = M.row("add"); add.click(); await wait();
  check("at the limit: the last line says why, with the number of the server, and does nothing", M.keys().endsWith(",add") && add.getAttribute("aria-disabled") === "true" && /at most 3 workspaces/.test(add.textContent) && M.shown() && !T.$("ws-new-sheet").open, add.outerHTML);
  M.row("settings").click(); await until(() => T.$("ws-body").querySelector(".to-spaces")); T.press("Open the workspace menu", T.$("ws-body"));
  check("... also in the menu as the settings open it", M.shown() && M.row("add").getAttribute("aria-disabled") === "true" && /at most 3 workspaces/.test(M.row("add").textContent), M.text());
}
for (const [what, rpc, says, error = "workspace_limit: at most 5 workspaces of your own"] of [["with the number, where it is known", {}, /at most 5 workspaces/], ["in plain words without it", { my_workspaces: missing }, /as many workspaces of your own as you can have/, "workspace_limit"]]) {
  const T = tab(world(), { session: BEN, rpc }), M = menu(T); await T.at("from my place"); await until(() => reads(T)); await wait();
  T.hub[CREATE] = () => new Error(error); M.open(); M.row("add").click(); T.type(T.$("ws-new-name"), "One more"); T.submit(T.$("ws-new"));
  await until(() => T.$("ws-new-msg").textContent);
  check(`refused by the hub because of the limit: it says so ${what}`, says.test(T.$("ws-new-msg").textContent) && !/workspace_limit/.test(T.$("ws-new-msg").textContent) && T.pages === 1, T.$("ws-new-msg").textContent);
}
for (const [reason, message, max, says] of [["workspace_limit", "boom", 4, /at most 4 workspaces/], ["workspace_limit", "workspace_limit: at most 7 workspaces of your own", 4, /at most 7 workspaces/], ["nobody_knows", "workspace_limit", 4, /at most 4 workspaces/]]) {
  const B = world(); B.max = max;
  const T = tab(B, { session: BEN }), M = menu(T); await T.at("from my place"); await until(() => reads(T)); await wait();
  T.hub[CREATE] = () => because(reason, message); M.open(); M.row("add").click(); T.type(T.$("ws-new-name"), "One more"); T.submit(T.$("ws-new"));
  await until(() => T.$("ws-new-msg").textContent);
  check(`refused, the code is ${reason}, the sentence “${message}”: the number of the ${/\d/.test(message) ? "sentence" : "menu"}`, says.test(T.$("ws-new-msg").textContent) && !/Not created/.test(T.$("ws-new-msg").textContent) && T.pages === 1, T.$("ws-new-msg").textContent);
}
for (const message of ["workspace_limit: at most 7 workspaces of your own", "invite_required: enter an invite code"]) {
  const T = tab(world(), { session: BEN }), M = menu(T); await T.at("from my place"); await until(() => reads(T)); await wait();
  T.hub[CREATE] = () => because("name_length", message); M.open(); M.row("add").click(); T.type(T.$("ws-new-name"), "One more"); T.submit(T.$("ws-new"));
  await until(() => T.$("ws-new-msg").textContent || T.$("invite-form"));
  check(`refused, the code is name_length, the sentence “${message}”: the code counts`, /^Not created/.test(T.$("ws-new-msg").textContent) && !/at most 7/.test(T.$("ws-new-msg").textContent) && !T.$("invite-form") && T.$("ws-new-sheet").open, T.$("ws-new-msg").textContent);
}
{ // how many depends on the plan, while limits are on
  const plans = (own, free, pro) => ({ enforced: true, plan: own, source: "default", expires_at: null, choice: { plan: own, units: 3, bots: [] }, bot_messages: { used: 0 }, light_per_bot: 4,
    plans: [["free", "Free", free], ["pro", "Pro", pro]].map(([id, name, workspaces]) => ({ id, name, workspaces, currency: "USD", price_month: id === "pro" ? 5 : 0, bots: 3, bot_messages_per_month: 3000 })) });
  const owns = (n, max) => { const B = world(); B.max = max; for (let i = 1; i < n; i++) { B.workspaces.push({ id: `o${i}`, name: `o${i}`, owner_id: "u-ben" }); B.workspace_members.push({ workspace_id: `o${i}`, user_id: "u-ben", role: "owner" }); } return B; };
  const opened = async (n, max, plan, lang = "en") => {
    const T = tab(owns(n, max), { session: BEN, local: { "botdle.lang": lang } }), M = menu(T); T.hub["/owner/plan"] = () => plan;
    await T.at("from my place"); await until(() => reads(T) && T.did("/owner/plan").length); await wait(); M.open(); await wait();
    return { T, M, says: () => M.row("add").querySelector("small")?.textContent ?? "" };
  };
  const FREE = "Free lets you have 1 workspace of your own, Pro up to 5", FIVE = "You can have at most 5 workspaces of your own", ONE = "You can have at most 1 workspace of your own";
  for (const [what, n, max, plan, says, lang] of [
    ["Free", 1, 1, plans("free", 1, 5), FREE], ["Free, in Chinese", 1, 1, plans("free", 1, 5), "Free 可以開 1 個，Pro 最多 5 個", "zh-Hant"],
    ["Free with room for two", 2, 2, plans("free", 2, 4), "Free lets you have 2 workspaces of your own, Pro up to 4"],
    ["more than Free has room for", 3, 1, plans("free", 1, 5), FREE],
    ["Pro, which has the most", 5, 5, plans("pro", 1, 5), FIVE], ["limits are off", 5, 5, { ...plans("free", 1, 5), enforced: false }, FIVE],
    ["a database that doesn't say it of the plans", 5, 5, plans("free"), FIVE], ["the plan is not the one that the number is of", 5, 5, plans("free", 1, 5), FIVE],
    ["one, and nothing of a plan", 1, 1, { enforced: false }, ONE], ["... in Chinese", 1, 1, { enforced: false }, "自己的工作區最多 1 個", "zh-Hant"]]) {
    const { M, says: said } = await opened(n, max, plan, lang);
    check(`full, ${what}: the menu says ${says}`, said() === says && M.row("add").getAttribute("aria-disabled") === "true" && !M.row("add").querySelector("a, button"), said());
  }
  const plan = plans("pro", 1, 5), { T, M, says } = await opened(1, 1, plan), before = says();
  T.hub["/owner/plan"] = () => plans("free", 1, 5); const now = Date.now; Date.now = () => now() + 300000; try { T.tick(); } finally { Date.now = now; }
  check("the plan is read again while the menu is open: the words follow", before === ONE && await until(() => says() === FREE) && M.shown(), `${before} -> ${says()}`);
  for (const [what, n, answer, want] of [["the number is the hub's, not the older one of the menu", 1, 1, FREE], ["the plan's words only for the plan's number", 1, 5, FIVE]]) {
    const { T, M } = await opened(n, 3, plans("free", 1, 5)), msg = () => T.$("ws-new-msg").textContent;
    T.hub[CREATE] = () => new Error(`workspace_limit: at most ${answer} workspaces of your own`); M.row("add").click(); T.type(T.$("ws-new-name"), "One more"); T.submit(T.$("ws-new")); await until(msg);
    check(`refused, ${what}`, msg() === want && T.pages === 1, msg());
  }
}

// ---- what was looked at is no news elsewhere ----
{
  const B = world({ benIn: {} }), T = tab(B, { session: BEN, local: inWa(), rpc: { workspace_seen: async () => ({ data: null, error: { message: "nothing here" } }) } }); await T.at("from the lab"); await wait();
  check("opened: the hub is told that this workspace was looked at, once", looks(T) === "wa", looks(T));
  let hidden = false; Object.defineProperty(T.d, "hidden", { get: () => hidden });
  const comes = (id) => T.subs.at(-1).heard.messages.f({ eventType: "INSERT", new: { id, workspace_id: "wa", channel_id: "c1", sender_kind: "human", sender_user_id: "u-ann", type: "text", body: id, created_at: new Date().toISOString() }, old: {} });
  const turn = (away) => { hidden = away; T.d.dispatchEvent(new T.w.Event("visibilitychange")); };
  comes("n1"); comes("n2"); await wait();
  check("... messages that come in the same minute don't say it again", looks(T) === "wa", looks(T));
  const now = Date.now; Date.now = () => now() + 61000; try { comes("n3"); comes("n4"); } finally { Date.now = now; } await wait();
  check("... a minute later one does", looks(T) === "wa,wa", looks(T));
  Date.now = () => now() + 130000; try { T.tick(); T.tick(); } finally { Date.now = now; } await wait();
  check("... and so does a page that stays open with nothing new in its channel, once a minute", looks(T) === "wa,wa,wa", looks(T));
  turn(true); await wait();
  check("... and leaving the page does at once", looks(T) === "wa,wa,wa,wa", looks(T));
  Date.now = () => now() + 200000; try { comes("n5"); } finally { Date.now = now; } await wait();
  check("... what comes while nobody looks is news", looks(T) === "wa,wa,wa,wa", looks(T));
  check("... and when the hub refuses it, the page says nothing", T.$("toast").hidden && !T.errors.length, T.errors.join());
}

// ---- what can go wrong on the way ----
const gone = (B, who) => { B.workspace_members = B.workspace_members.filter((m) => !(m.workspace_id === "wa" && m.user_id === who)); };
const onlyIn = (B) => { B.workspaces.pop(); B.workspace_members.splice(1, 1); B.channels.pop(); return B; }; // Ben has none of his own
const inLab = { "botdle.workspace.u-ben": "wa" };
const needsCode = () => new Error("invite_required: enter an invite code to start using Botdle");
{
  const B = world({ benIn: {} }), T = tab(B, { session: BEN, local: inLab }); await T.at("from the lab");
  gone(B, "u-ben"); T.$("ws-open").click();
  check("removed, and the members sheet is what finds out: the page goes too", await T.at("from my place") && /no longer in/.test(T.$("toast").textContent), T.d.body.textContent.slice(0, 200));
}
{
  const B = onlyIn(world({ benIn: {} })), T = tab(B, { session: BEN, local: inLab }); await T.at("from the lab");
  T.hub["/owner/bootstrap"] = needsCode; gone(B, "u-ben"); T.w.dispatchEvent(new T.w.Event("focus"));
  check("removed from the only one: it says so above the question for a code", await until(() => T.$("invite-form")) && /no longer in the workspace “Ann's lab”/.test(T.$("toast").textContent), T.$("toast").textContent);
}
{
  const B = onlyIn(world({ benIn: {} })), T = tab(B, { session: BEN, local: inLab }); await T.at("from the lab");
  let codes = 0, state = "code"; const made = makes(B, T), make = T.hub[CREATE];
  T.hub[CREATE] = (b) => state === "code" ? needsCode() : state === "fails" ? new Error("internal") : make(b);
  menu(T).open(); menu(T).row("add").click(); T.type(T.$("ws-new-name"), "My Botdle"); T.submit(T.$("ws-new"));
  await until(() => T.$("invite-form")); T.press("Back", T.$("invite-form"));
  check("a workspace of one's own needs a code: there is a way back, to the name that was typed, and none was made", !T.$("app").hidden && T.$("loading").hidden && T.$("ws-new-sheet").open && T.$("ws-new-name").value === "My Botdle" && !made.size && T.pages === 1, T.$("ws-new-name").value);
  T.submit(T.$("ws-new")); await until(() => T.$("invite-form") && !T.$("loading").hidden);
  T.hub["/owner/invites/redeem"] = () => ++codes > 1 ? new Error("invite_already_redeemed: once") : (state = "fails", { status: "ok" });
  T.type(T.$("invite-code"), "AAAA"); T.submit(T.$("invite-form")); await until(() => T.$("invite-form").querySelector("[role=status]").textContent);
  state = "works"; T.submit(T.$("invite-form"));
  check("... and when the code was taken but the rest failed, trying again doesn't use the code twice", await until(() => T.$("ws-name").textContent === "My Botdle") && codes === 1, codes);
  const sent = T.did(CREATE);
  check("... with the same name and the same request each time, also after the code", sent.length === 4 && new Set(sent.map((b) => `${b.request_id} ${b.name}`)).size === 1 && !!sent[0].request_id, JSON.stringify(sent));
}
{
  const B = onlyIn(world({ benIn: {} })), T = tab(B, { session: BEN, local: inLab }); await T.at("from the lab");
  let code = false; makes(B, T); const make = T.hub[CREATE];
  T.hub[CREATE] = (b) => code ? make(b) : because("invite_required");
  T.hub["/owner/invites/redeem"] = (b) => b.code ? (code = true, { status: "ok" }) : { status: "none" };
  menu(T).open(); menu(T).row("add").click(); T.type(T.$("ws-new-name"), "My Botdle"); T.submit(T.$("ws-new"));
  const asks = await until(() => T.$("invite-form") || T.$("ws-new-msg").textContent) && !!T.$("invite-form");
  if (asks) { T.type(T.$("invite-code"), "AAAA"); T.submit(T.$("invite-form")); }
  check("one more workspace, and only the code says that it needs an invite: asked for one, and then it opens", asks && await until(() => T.$("ws-name").textContent === "My Botdle"), T.$("ws-new-msg").textContent);
}
for (const [reason, message] of [["invite_required", "boom"], ["nobody_knows", "invite_required: enter an invite code"]]) {
  const B = world({ benIn: {} }), T = tab(B, { hash: "?pair=ABCD", session: BEN, local: inLab });
  let code = false;
  T.hub["/owner/pair/lookup"] = () => ({ requested_name: "Mine", capabilities: [], expires_at: new Date().toISOString() });
  T.hub["/owner/workspaces/own"] = () => code ? { workspace: { id: "wb" } } : because(reason, message);
  T.hub["/owner/invites/redeem"] = (b) => b.code ? (code = true, { status: "ok" }) : { status: "none" };
  await until(() => T.$("ask").open); T.$("ask-yes").click();
  const asks = await until(() => T.$("invite-form") || !T.$("toast").hidden) && !!T.$("invite-form");
  if (asks) { T.type(T.$("invite-code"), "AAAA"); T.submit(T.$("invite-form")); }
  check(`their own workspace, the code is ${reason}, the sentence “${message}”: asked for an invite, and then it opens`, asks && await until(() => T.pages === 2 && T.$("ws-name").textContent === "Ben's place"), T.$("toast").textContent);
}
{
  const B = world({ benIn: { role: "admin" } }), T = tab(B, { session: BEN }); await T.at("from my place");
  T.hub["/owner/connect"] = (b) => ({ agent: { handle: b.handle, display_name: b.display_name }, connect_code: "CODE-1", expires_at: new Date(Date.now() + 1700000).toISOString() });
  T.$("add-open").click(); T.type(T.$("connect-name"), "Helper"); T.type(T.$("connect-handle"), "helper");
  for (const i of T.d.querySelectorAll("#connect-channels input")) i.checked = true;
  T.submit(T.$("connect-form")); await until(() => !T.$("connect-result").hidden);
  T.$("add-sheet").close(); await go(T, "Ann's lab"); await T.at("from the lab");
  check("a code to connect a bot stays in the workspace it is for", T.$("connect-result").hidden && !T.$("connect-cmd").textContent.includes("CODE-1"), T.$("connect-cmd").textContent);
  await go(T, "Ben's place"); await T.at("from my place");
  check("... and is there again on the way back", !T.$("connect-result").hidden && T.$("connect-cmd").textContent.includes("CODE-1"), T.$("connect-cmd").textContent);
}
{
  const B = world({ benIn: {} }), T = tab(B, { hash: "?pair=ABCD", session: BEN, local: inLab });
  T.hub["/owner/pair/lookup"] = () => ({ requested_name: "Mine", capabilities: [], expires_at: new Date().toISOString() }); T.hub["/owner/workspaces/own"] = () => ({ workspace: { id: "wb" } });
  check("a link to approve a bot, where one is only a member: it offers their own workspace", await until(() => T.$("ask").open) && /Ann's lab/.test(T.$("ask").textContent) && !T.$("add-sheet").open, T.$("ask").textContent);
  T.$("ask-yes").click();
  check("... the code comes along, and the form says which workspace", await until(() => T.pages === 2 && !T.$("pair-review").hidden) && /Ben's place/.test(T.$("pair-info").textContent), T.$("pair-info").textContent);
  check("... asked for in the page's language", T.did("/owner/workspaces/own").length === 1 && T.did("/owner/workspaces/own")[0].lang === "en", JSON.stringify(T.did("/owner/workspaces/own")));
}
{
  const B = world({ benIn: { channels: ["c1", "c2"] } }), at = new Date().toISOString();
  B.channels[1].archived_at = at; B.channels.push({ id: "c3", workspace_id: "wa", name: "attic", archived_at: at });
  const T = tab(B, { session: ANN }); await T.at("from the lab"); T.$("ws-open").click(); await until(() => T.$("link-form"));
  check("an archived channel a member is in: shown as archived, so that it can be taken away; no other one, and none for a link",
    T.$("see-u-ben-c2")?.checked && /Archived/.test(T.$("see-u-ben-c2").closest("label").textContent) && !T.$("see-u-ben-c3") && !T.$("see-link-c2"), T.$("ws-people").textContent);
  let sets; T.hub["/owner/members/u-ben/channels"] = (b) => { sets = b.channel_ids; return {}; };
  const box = T.$("see-u-ben-c2"); if (box) { box.checked = false; box.dispatchEvent(new T.w.Event("change")); }
  check("... unticked, it is taken from them", await until(() => sets) && sets.join() === "c1", sets);
}
{
  const B = world({ benIn: {} }), T = tab(B, { session: ANN }); await T.at("from the lab");
  B.links = [{ id: "i1", role: "member", max_uses: 1, uses: 0, created_by: "u-ann", expires_at: new Date().toISOString(), status: "open", channels: [{ id: "c1", name: "general" }] }];
  T.$("ws-open").click(); await until(() => T.$("link-form"));
  check("the button says what the link is for: joining this workspace", T.$("link-form").querySelector("button.primary").textContent === "Create a link to join this workspace", T.$("link-form").querySelector("button.primary").textContent);
  let sets; T.hub["/owner/members/u-ben/channels"] = (b) => { sets = b.channel_ids; return {}; };
  B.channels.push({ id: "c3", workspace_id: "wa", name: "bens" }); B.channel_members.push({ id: "h3", workspace_id: "wa", channel_id: "c3", kind: "human", user_id: "u-ben", agent_id: null, permission: "admin" });
  const box = T.$("see-u-ben-c2"); box.checked = true; box.dispatchEvent(new T.w.Event("change"));
  check("while it is saved, no other box can be pressed", T.$("see-u-ben-c1").closest("fieldset").disabled);
  await until(() => sets);
  check("a channel that came after the sheet was opened is not taken from the member", sets.toSorted().join() === "c1,c2,c3", sets.join());
  await until(() => T.$("see-u-ben-c2") !== box);
  T.type(T.$("link-uses"), "5"); T.$("link-form").querySelector(".picks input[value=c2]").checked = true;
  T.hub["/owner/workspace-invites/i1/revoke"] = () => { B.links[0].status = "revoked"; return {}; };
  T.press("Take back", T.$("ws-links")); await until(() => /Taken back/.test(T.$("ws-links").textContent));
  check("a link that is being filled in stays as it is when the sheet is drawn again", T.$("link-uses").value === "5" && T.$("link-form").querySelector(".picks input[value=c2]").checked);
  T.hub["/owner/workspace-invites/create"] = () => new Error("too many open invite links; take some back first"); T.submit(T.$("link-form")); await until(() => T.$("link-form").textContent.includes("Not"));
  check("too many open links: it says so in the reader's language", T.$("link-form").textContent.includes("There are too many open invite links. Take some back first"), T.$("link-form").textContent);
  let done; T.hub["/owner/workspace-invites/create"] = () => new Promise((go) => { done = () => go({ id: "i2", token: "late-tok" }); }); T.submit(T.$("link-form")); await until(() => done);
  B.links[0].status = "open"; await wait(100); renames(B, T); T.$("ws-rename").value = "Lab"; T.submit(T.$("ws-rename").closest("form")); await wait(100); done();
  check("a new link shows, also when the sheet was read again meanwhile", await until(() => T.$("link-url")?.textContent.includes("late-tok")), T.$("ws-links").textContent);
  check("... and the button to copy it says the same kind", T.$("link-copy").textContent === "Copy join link", T.$("link-copy")?.textContent);
}
{
  const B = world(), T = tab(B, { hash: "#invite=tok-8", session: BEN }); invited(B, T); await until(() => T.$("join")?.querySelector("form"));
  T.press("Use another account");
  check("the wrong account: sign out, and the invite waits", await until(() => T.pages === 2 && !T.$("login").hidden) && !T.$("login-invited").hidden && !T.did(ACCEPT).length);
  T.w.localStorage.removeItem("botdle.invite"); // answered in the tab that the e-mail opened
  T.auth("SIGNED_IN", BEN);
  check("answered in another tab: not asked again", await T.at("from my place") && !T.$("join"));
}
{
  const T = tab(world({ benIn: {} }), { session: BEN }); await T.at("from my place");
  let arrive; T.insert = (t) => t === "messages" ? new Promise((go) => { arrive = (error) => go({ data: [], error }); }) : null;
  T.type(T.$("body"), "on its way"); T.submit(T.$("composer")); await until(() => arrive);
  await go(T, "Ann's lab"); await wait(300);
  check("a message is on its way: it is waited for", T.pages === 1 && /still being sent/.test(T.$("toast").textContent), T.$("toast").textContent);
  arrive({ code: "X", message: "refused" });
  check("... then the page switches", await T.at("from the lab") && T.pages === 2);
  await go(T, "Ben's place"); await T.at("from my place");
  check("... and one that did not go is in its box", T.$("body").value === "on its way", T.$("body").value);
}

// ---- from the search panel ----
{
  const T = tab(world(), { session: BEN }); await T.at("from my place");
  const find = async (word) => { T.$("search-open").click(); await wait(); T.type(T.$("search-text"), word); await wait(450); return ["switch", "ws"].filter((id) => T.$(`hit-f-${id}`)).join(); };
  const found = await find("switch");
  check("searching for switching finds the menu, not the page of the name", found === "switch" && T.$("hit-f-switch").textContent === "Switch workspace", found);
  T.$("hit-f-switch").click(); await wait();
  check("... which opens, with the focus in it", !T.$("ws-menu").hidden && T.$("ws-menu").contains(T.d.activeElement) && !T.$("settings-sheet").open, T.d.activeElement?.outerHTML);
  T.$("ws-name").click();
  const fresh = await find("new workspace");
  check("... and so does searching for a new one, which is made there", fresh === "switch", fresh);
  const named_ = await find("rename");
  T.$("hit-f-ws")?.click(); await wait();
  check("... and searching for renaming leads to the page of the name", named_ === "ws" && T.$("settings-sheet").open && T.$("set-heading").textContent === "Workspace name", `${named_} ${T.$("set-heading").textContent}`);
}

// ---- the kinds of settings follow the role, without loading the page again ----
{
  const under = (T) => ["audit-open", "help-open", "look-open"].filter((id) => !T.$(id).hidden).join();
  const searched = async (T) => {
    T.$("search-open").click(); await wait();
    const found = [];
    for (const [word, id] of [["audit", "audit"], ["guide", "guide"], ["appearance", "look"]]) {
      T.type(T.$("search-text"), word); await wait(450);
      if (T.$(`hit-f-${id}`)) found.push(`${id === "guide" ? "help" : id}-open`);
    }
    T.$("search-sheet").close();
    return found.join();
  };
  const ALL = "audit-open,help-open,look-open", MEMBER = "help-open,look-open";
  const B = world({ benIn: {} }), T = tab(B, { session: BEN, local: { "botdle.workspace.u-ben": "wa" } }); await T.at("from the lab");
  const ben = B.workspace_members.find((m) => m.workspace_id === "wa" && m.user_id === "u-ben");
  check("Settings, a member: the first steps and how the page looks, also in the search panel", under(T) === MEMBER && await searched(T) === MEMBER, under(T));
  const become = async (role, want) => { ben.role = role; T.w.dispatchEvent(new T.w.Event("focus")); await until(() => under(T) === want); };
  await become("admin", ALL);
  check("... made an admin: the audit log is there at the next read, and found", under(T) === ALL && await searched(T) === ALL && T.pages === 1, `${under(T)} | ${await searched(T)}`);
  await become("member", MEMBER);
  check("... and a member again: it is gone", under(T) === MEMBER && await searched(T) === MEMBER, `${under(T)} | ${await searched(T)}`);
  await go(T, "Ben's place"); await T.at("from my place");
  check("... in their own workspace they are the owner: all three", under(T) === ALL && T.pages === 2, under(T));
  await go(T, "Ann's lab"); await T.at("from the lab");
  check("... and back in the other one, all but the audit log", under(T) === MEMBER, under(T));
}
{
  const B = world({ benIn: { role: "admin" } }), T = tab(B, { session: BEN, local: { "botdle.workspace.u-ben": "wa" } }); await T.at("from the lab");
  check("Settings, an admin of someone else's workspace: all three", !T.$("audit-open").hidden && !T.$("guide-open").hidden && !T.$("look-open").hidden);
  B.workspace_members.find((m) => m.workspace_id === "wa" && m.user_id === "u-ben").role = "member";
  T.w.dispatchEvent(new T.w.Event("focus"));
  check("... who is made a member loses the audit log", await until(() => T.$("audit-open").hidden) && !T.$("guide-open").hidden, T.$("audit-open").hidden);
}
{
  const B = world({ benIn: {} }); B.unreadable = "workspace_members";
  const T = tab(B, { session: BEN, local: { "botdle.workspace.u-ben": "wa" } }); await T.at("from the lab");
  check("Settings, the role can't be read: no audit log", T.$("audit-open").hidden && !T.$("look-open").hidden);
}

done();
