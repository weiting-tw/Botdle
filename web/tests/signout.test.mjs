// What the next person in the same tab finds after someone signed out, or was
// signed out: web/app.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node signout.test.mjs
// The page starts over then, which jsdom can't do. So each page here is a new
// JSDOM with its own copy of the code, and location.reload() opens the next one,
// with the storage of the tab and, as some browsers do, with the text that was typed.
import { HUB_API, checks, newWindow, NO_WORK, opening, runPage, supabase, unforeseen } from "./page.mjs";
import { signsOut } from "./signs-out.mjs";
const { check, done } = checks();
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

const person = (who) => ({ access_token: who, user: { id: `u-${who}`, email: `${who}@example.com` } });
const ALICE = person("alice"), BOB = person("bob");
const more = []; // channels everyone has besides their own
const spaceOf = (who) => ({ id: `ws-${who}`, name: `${who} space`, owner_id: `u-${who}` });
const rowsOf = (who) => ({
  workspaces: [], channels: [{ id: `ch-${who}`, name: `${who}-plans`, hop_limit: 10 }, ...more].map((c) => ({ ...c, workspace_id: `ws-${who}` })),
  workspace_members: [{ workspace_id: `ws-${who}`, user_id: `u-${who}`, role: "owner", display_name: who }],
  agents: [{ id: `a-${who}`, workspace_id: `ws-${who}`, handle: `${who}bot`, display_name: `${who} bot` }],
  channel_members: [{ id: "m", workspace_id: `ws-${who}`, kind: "agent", user_id: null, agent_id: `a-${who}`, channel_id: `ch-${who}`, permission: "task" }],
  messages: [{ id: `msg-${who}`, workspace_id: `ws-${who}`, channel_id: `ch-${who}`, sender_kind: "human", sender_user_id: `u-${who}`, type: "text", body: `from ${who}`, created_at: new Date().toISOString(), hop: 0, attachments: [] }],
  connectors: [], message_state_log: [], delivery_events: [], task_assignments: [], message_reactions: [],
});

const SRC = "https://raw.githubusercontent.com/weiting-tw/Botdle/main/connector/botdle.py"; // what the page asks beside the hub
let leaving = false; // the page is on its way out
process.on("unhandledRejection", () => {}); // a page that was left may fail as it likes
// One tab: its storage and the page in it now.
function tab({ session = null, stored = {}, typed = {}, query = "", local = {}, set = {} } = {}) {
  const T = { pages: 0, sent: [], errors: [], hold: null, session, asked: 0, ...set };
  T.open = (address, local, tabOnly, values) => {
    T.pages++; leaving = false;
    const w = newWindow(address, { local, tab: tabOnly }), d = w.document;
    for (const [id, v] of values) if (d.getElementById(id)) d.getElementById(id).value = v;
    const reload = () => {
        T.stepAtReload = w.history.state; leaving = true;
        setTimeout(() => { // the browser keeps what is there when the page goes
          if (T.w !== w) return;
          T.open(w.location.href, { ...w.localStorage }, { ...w.sessionStorage }, [...d.querySelectorAll("input:not([type=file]):not([type=checkbox]), textarea")].filter((n) => n.id).map((n) => [n.id, n.value]));
        }, 20);
    };
    const db = supabase(new Proxy({}, { get: (_, t) => rowsOf(T.session?.access_token)[t] }), {
      read: async ({ table }) => { if (T.reads?.table !== table) return; const r = T.reads; r.asked = true; await r.until; if (r.cut) return { error: { message: "TypeError: Load failed" } }; },
      write: ({ table, row }) => { T.sent.push({ who: T.session?.access_token, t: table, ...row }); return { data: [] }; },
      rpc: (fn) => ({ ...opening(spaceOf(T.session?.access_token)), ...NO_WORK })[fn],
      storage: { from: () => ({ uploadToSignedUrl: async () => ({ error: null }) }) },
      auth: { initialize: async () => ({ error: null }), getUser: async (token) => { if (token) { T.asked++; T.token = token; await T.thinks; } if (T.gone) T.auth("SIGNED_OUT", null); return { data: { user: null }, error: T.gone || T.offline ? { name: "AuthError" } : null }; }, verifyOtp: async () => (T.badLink ? { error: { code: "otp_expired", message: "expired" } } : (T.auth("SIGNED_IN", BOB), { error: null })), ...signsOut(async () => (T.mark = w.localStorage.getItem("botdle.left"), T.failing ? { error: new Error("no network") } : (T.auth("SIGNED_OUT", null), { error: null }))) },
    });
    const createClient = (_url, _key, options) => { T.options = options; return db; };
    const fetch = async (address, { headers = {}, body } = {}) => {
      const who = headers.Authorization?.split(" ")[1], p = String(address);
      if (T.hold && p.includes(T.hold.path)) await T.hold.until;
      if (T.refuses && (p.includes("/rest/v1/") || p.startsWith(HUB_API))) return new Response(JSON.stringify(T.refuses), { status: 401 });
      const answer = p.endsWith("/bootstrap") ? { workspace: spaceOf(who) }
        : p.endsWith("/connect") ? { agent: { handle: "alicenew", display_name: "alice new" }, connect_code: "bdd_alice" }
        : p.endsWith("/lookup") ? { requested_name: `pair of ${JSON.parse(body).user_code}`, capabilities: [] }
        : p.endsWith("/attachments") ? { path: "p", token: "t", attachment: { name: "alice.png", mime: "image/png", size: 3, path: "p" } }
        : p.endsWith("/owner/plan") ? { enforced: false } : p.endsWith("/owner/invites/mine") ? { enabled: false } : p === "/auth/v1/user" ? T.session?.user ?? {} : p === SRC ? {} : null;
      if (!answer) throw unforeseen(`this test has no answer of the hub for ${p}`);
      return { ok: !T.hubFails, status: 400, json: async () => answer, text: async () => "" };
    };
    Object.assign(T, { w, d, $: (id) => d.getElementById(id), auth: (event, s) => { T.session = s; db.auth.tell(event, s); } });
    runPage(w, createClient, { reload, fetch, URL: Object.assign(class extends URL {}, { createObjectURL: () => "blob:alice", revokeObjectURL() {} }),
      console: { ...console, error: (...x) => { T.errors.push(x.map(String).join(" ")); if (T.w === w && !leaving) console.error(...x); } } });
    setTimeout(() => { T.atStart?.(); db.auth.tell("INITIAL_SESSION", T.session); });
  };
  T.open("http://localhost:3000/" + query, { "botdle.lang": "en", ...local }, stored, Object.entries(typed));
  return T;
}
// The page was loaded again and shows the sign-in page. On a busy computer that takes a while.
const signInPage = async (T) => { for (let i = 0; i < 250 && !(T.pages > 1 && !T.$("login").hidden); i++) await wait(20); };
// All of the page, shown or not, that is the first person's.
const left = (T) => [...[...T.d.querySelectorAll("body *")].filter((n) => !n.children.length && /alice/i.test(n.textContent)).map((n) => n.textContent),
  ...[...T.d.querySelectorAll("input, textarea")].filter((n) => /alice/i.test(n.value)).map((n) => `${n.id}=${n.value}`),
  ...[...T.d.querySelectorAll("[src^='blob:']")].map((n) => n.src), ...[...T.d.querySelectorAll("dialog[open]")].map((n) => `open ${n.id}`),
  ...Object.entries(T.w.sessionStorage).filter((x) => /alice/i.test(x)).map(String)].join(" | ");
const isBobs = (T) => !T.$("app").hidden && T.$("ws-name").textContent === "bob space" && T.$("messages").textContent.includes("from bob");
// Alice with something in every place a person can leave something.
async function busyAlice(options) {
  const T = tab({ session: ALICE, ...options }); await wait();
  const { $, w } = T, set = (id, v) => { $(id).value = v; $(id).dispatchEvent(new w.Event("input")); };
  T.d.querySelector(".reply-btn").click();
  set("body", "alice's draft");
  Object.defineProperty($("attach-input"), "files", { configurable: true, value: [new w.File(["abc"], "alice.png", { type: "image/png" })] });
  $("attach-input").dispatchEvent(new w.Event("change"));
  $("new-open").click(); set("new-channel-name", "alice-new"); $("new-sheet").close();
  $("pair-code").value = "ALICE-1"; $("pair-lookup").dispatchEvent(new w.Event("submit", { cancelable: true }));
  $("add-open").click(); $("pick-code").click(); set("connect-name", "alice new"); $("connect-form").dispatchEvent(new w.Event("submit", { cancelable: true }));
  $("email").value = "alice@example.com";
  await wait();
  return T;
}

// ---- every way out ----
for (const [way, go] of [
  ["signing out, found by the search", async (T) => { T.$("signout").click(); await wait(); T.auth("SIGNED_IN", BOB); }],
  ["signing out from the account menu", async (T) => { T.$("me").click(); T.$("signout").click(); await wait(); if (!T.session) T.auth("SIGNED_IN", BOB); }],
  ["signed out in another tab, or the session ran out", async (T) => { T.auth("SIGNED_OUT", null); await wait(); T.auth("SIGNED_IN", BOB); }],
  ["someone else's session takes its place", async (T) => T.auth("SIGNED_IN", BOB)],
  ["or comes as a refreshed one", async (T) => T.auth("TOKEN_REFRESHED", BOB)],
]) {
  const T = await busyAlice({ stored: { "botdle.pair": "ALICE-1" } });
  const before = left(T);
  check(`${way}: there was something to leave`, ["alice's draft", "blob:alice", "alice-new", "bdd_alice", "pair of ALICE-1", "alice@example.com", "botdle.pair"].every((x) => before.includes(x)), before);
  await go(T); for (let i = 0; i < 50 && !(T.pages > 1 && isBobs(T)); i++) await wait();
  check(`${way}: the next person finds their own page and nothing else`, isBobs(T) && !left(T), left(T) || T.$("ws-name").textContent);
  check(`${way}: what was set for this device stays`, T.w.localStorage.getItem("botdle.lang") === "en");
}

// ---- what must not be lost ----
{
  const T = await busyAlice(), before = left(T), page = T.w;
  T.auth("TOKEN_REFRESHED", ALICE); T.auth("SIGNED_IN", ALICE); await wait();
  check("the same person's session is refreshed: nothing changes", T.w === page && left(T) === before, left(T));
  T.failing = true; T.$("signout").click(); await wait();
  check("signing out fails: nothing changes", T.w === page && left(T) === before && !T.$("app").hidden, left(T));
}
{
  const T = tab({ query: "?pair=BOB-1", stored: { "botdle.user": "u-alice" } }); await wait();
  T.auth("SIGNED_IN", BOB); await wait();
  check("a pairing link opened before signing in still works after it", T.$("add-sheet").open && T.$("pair-info").textContent.includes("BOB-1"), T.$("pair-info").textContent);
}

{
  const T = await busyAlice(); T.$("signout").click(); await wait();
  const pages = T.pages, paste = async () => { T.$("login-digits").value = "https://x.supabase.co/auth/v1/verify?token=abc"; T.$("login-code").dispatchEvent(new T.w.Event("submit", { cancelable: true })); await wait(); };
  T.badLink = true; await paste();
  check("a pasted sign-in link that was used: it says so, and the page stays", T.pages === pages && /no longer works/.test(T.$("login-code-msg").textContent), `${T.pages} ${T.$("login-code-msg").textContent}`);
  T.w.localStorage.setItem("botdle.mailed", JSON.stringify({ email: "bob@example.com", at: Date.now() }));
  T.badLink = false; await paste();
  check("one that works signs the next person in, without loading the page again", T.pages === pages && isBobs(T) && !left(T), `${T.pages} ${left(T)}`);
  check("and the address the mail went to is no longer kept", T.w.localStorage.getItem("botdle.mailed") === null, T.w.localStorage.getItem("botdle.mailed"));
}

{
  const T = tab({ session: ALICE, query: "?lang=en#token_hash=bobs" }); await wait();
  check("the button in a mail, by someone who is signed in already: they stay, are told, and the link is not used", !T.$("app").hidden && !/bobs/.test(T.w.location.href) && /already signed in/.test(T.$("toast").textContent), T.$("toast")?.textContent);
  T.$("toast").textContent = ""; T.w.location.hash = "token_hash=bobs"; await wait(20);
  check("the same in the tab they have open", !T.$("app").hidden && !/bobs/.test(T.w.location.href) && /already signed in/.test(T.$("toast").textContent), T.$("toast").textContent);
}

// ---- signed out from another device, or run out ----
{
  const says = (T) => T.$("login-msg").textContent, KEY = "sb-x-auth-token", why = /^This device is signed out\. Sign in again\.$/;
  const T = await busyAlice();
  check("the page asks once, when it opens, whether its sign-in is still there, with its token", T.asked === 1 && T.token === "alice", `${T.asked} ${T.token}`);
  T.w.dispatchEvent(new T.w.Event("focus")); await wait();
  check("coming right back doesn't ask again", T.asked === 1, T.asked);
  const real = Date.now; Date.now = () => real() + 61000;
  T.offline = true; T.w.dispatchEvent(new T.w.Event("focus")); await wait();
  check("a minute later it does; no answer changes nothing", T.asked === 2 && T.pages === 1 && !T.$("app").hidden, `${T.asked} ${T.pages}`);
  Date.now = () => real() + 130000;
  T.gone = true; T.w.dispatchEvent(new T.w.Event("focus")); Date.now = real; await signInPage(T);
  check("signed out from another device while it was open: the sign-in page, and why", T.pages === 2 && !T.$("login").hidden && T.$("app").hidden && why.test(says(T)), `${T.pages} ${says(T)}`);
  check("nothing they had typed is left", !left(T), left(T));
  T.gone = false; const again = T.pages; T.w.location.hash = ""; T.auth("SIGNED_OUT", null); await wait();
  check("said once, and still there when supabase-js says it twice", T.pages === again && why.test(says(T)) && !T.w.sessionStorage.getItem("botdle.out"), says(T));

  const Q = await busyAlice();
  Q.w.localStorage.removeItem(KEY); Q.auth("SIGNED_OUT", null); Q.auth("SIGNED_OUT", null); await signInPage(Q);
  check("told twice while the page is being loaded again, as when two requests were refused: the new page still says why", Q.pages === 2 && !Q.$("login").hidden && why.test(says(Q)), `${Q.pages} ${says(Q)}`);
  check("and nothing they had typed is left", !left(Q), left(Q));
  const B = await busyAlice();
  B.auth("SIGNED_OUT", null); B.auth("SIGNED_IN", BOB); for (let i = 0; i < 250 && !isBobs(B); i++) await wait(20);
  check("someone signs in while it is being loaded again: they get in, and find their own page", isBobs(B) && !left(B), `${B.pages} ${left(B)}`);

  const drop = (t) => t.w.localStorage.removeItem(KEY);
  const D = tab({ local: { [KEY]: "{}" }, set: { atStart: () => drop(D) } }); await wait();
  check("opened later, when it was over already: why, as well", !D.$("login").hidden && why.test(says(D)), says(D));
  const O = tab({ local: { [KEY]: "{}" } }); await wait();
  check("it could not be checked and is still kept: nothing is claimed", !says(O), says(O));
  const N = tab(); await wait();
  check("nobody was signed in: nothing is said", !says(N), says(N));
  const L = tab({ local: { [KEY]: "{}" }, query: "#token_hash=abc", set: { atStart: () => drop(L) } }); await wait();
  check("opened with the button of a mail: that is what the page is about", !says(L) && !L.$("login-link").hidden, says(L));

  const P = await busyAlice(); P.$("signout").click(); await signInPage(P);
  check("their own press: no reason", P.pages === 2 && P.mark && !P.$("login").hidden && !says(P), says(P));
  const A = tab({ session: ALICE }); await wait();
  A.w.localStorage.setItem("botdle.left", Date.now()); A.auth("SIGNED_OUT", null); await signInPage(A);
  check("nor in the other tabs of this browser", A.pages === 2 && !A.$("login").hidden && !says(A), says(A));
  const F = tab({ session: ALICE }); await wait(); F.failing = true; F.$("signout").click(); await wait();
  check("signing out failed: it doesn't count as their press", F.mark && !F.w.localStorage.getItem("botdle.left"));
}

// ---- refused by the server, because it was signed out from another device ----
{
  const says = (T) => T.$("login-msg").textContent, why = /^This device is signed out\. Sign in again\.$/, soon = Symbol("still waiting");
  const OUT = { code: "PT401", message: "signed_out: this device is signed out" }, OLD = { code: "PGRST301", message: "JWT expired" };
  const read = (T) => T.options.global.fetch("https://x.supabase.co/rest/v1/messages?select=*"), settled = (p, ms = 150) => Promise.race([p.then((r) => r, (e) => e), wait(ms).then(() => soon)]);
  const T = await busyAlice(); T.asked = 0; T.errors.length = 0;
  let answer; T.thinks = new Promise((r) => { answer = r; }); T.gone = true; T.refuses = OUT;
  const reads = [read(T), read(T), read(T)]; await wait(20);
  check("several refused at once: Auth is asked once, with this sign-in, and nothing is claimed before it answers", T.asked === 1 && T.token === "alice" && T.pages === 1, `${T.asked} ${T.token} ${T.pages}`);
  answer();
  const got = await Promise.all(reads.map((r) => settled(r))); await signInPage(T);
  check("the next request of one that was signed out leads to the sign-in page at once, and why", T.pages === 2 && !T.$("login").hidden && T.$("app").hidden && why.test(says(T)), `${T.pages} ${says(T)}`);
  check("the refused answers reach nobody: no error is shown or written", got.every((r) => r === soon) && !T.errors.length && !T.$("toast").textContent, `${got.map(String)} ${T.errors} ${T.$("toast").textContent}`);
  check("and nothing they had typed is left", !left(T), left(T));

  for (const [how, set] of [["Auth still knows it", {}], ["Auth can't be reached", { offline: true }]]) {
    const K = await busyAlice(); K.asked = 0; Object.assign(K, { refuses: OUT, ...set });
    const r = await settled(read(K));
    check(`refused, but ${how}: the answer goes on, whole, and the page stays`, r !== soon && r.status === 401 && (await r.json()).message === OUT.message && K.asked === 1 && K.pages === 1 && !K.$("app").hidden, `${String(r)} ${K.asked} ${K.pages}`);
  }
  const X = await busyAlice(); X.asked = 0; X.refuses = OLD; X.gone = true;
  const r = await settled(read(X));
  check("refused for another reason, a token that ran out: as before, nobody is asked", r.status === 401 && !X.asked && X.pages === 1, `${r.status} ${X.asked} ${X.pages}`);

  // What the hub refuses: pressing "save" in the account.
  const save = async (T) => { T.asked = 0; T.errors.length = 0; T.refuses = { message: "Unauthorized" }; T.$("me-form").dispatchEvent(new T.w.Event("submit", { cancelable: true })); const msg = T.$("me-msg"); await wait(150); return msg.textContent; };
  const H = await busyAlice(); H.gone = true; const said = await save(H); await signInPage(H);
  check("the hub refuses it: the sign-in page and why, and no error first", H.asked === 1 && H.pages === 2 && why.test(says(H)) && !said && !H.errors.length, `${H.asked} ${H.pages} ${says(H)} ${said} ${H.errors}`);
  const J = await busyAlice(), told = await save(J);
  check("the hub refuses it while Auth still knows it: said as any other error", J.asked === 1 && J.pages === 1 && !!told, `${J.asked} ${J.pages} ${told}`);
}

// ---- answers that come late ----
for (const [when, fails] of [["", false], [", which then fails", true], [", which fails while the page is loading again", true]]) {
  const T = await busyAlice(); let go;
  T.hold = { path: "/attachments", until: new Promise((r) => { go = r; }) };
  T.$("composer").dispatchEvent(new T.w.Event("submit", { cancelable: true })); await wait();
  T.auth("SIGNED_OUT", null);
  if (when.includes("again")) { T.hubFails = true; go(); await wait(5); T.hubFails = false; }
  await wait(); T.auth("SIGNED_IN", BOB); await wait();
  T.hubFails = fails; go(); await wait(); T.hubFails = false;
  check(`leaving while a file goes up${when}: not sent as the next person, not put back in their box`, isBobs(T) && !T.sent.length && !left(T), JSON.stringify(T.sent) + left(T));
}

{
  const T = await busyAlice(); let go;
  T.reads = { table: "channels", until: new Promise((r) => { go = r; }) };
  T.w.document.dispatchEvent(new T.w.Event("visibilitychange"));
  for (let i = 0; i < 50 && !T.reads.asked; i++) await wait(20);
  const asked = T.reads.asked; T.reads = null; T.errors.length = 0;
  T.auth("SIGNED_OUT", null); go(); await wait();
  check("leaving while the page reads its channels again: no error from that", asked && !T.errors.length, `${asked} ${T.errors.join(" | ")}`);
}

// WebKit ends what is being read at once when the page is loaded again; elsewhere an answer can still come in between.
for (const [how, table, cut] of [["cut off", "workspace_members", true], ["answered late", "channels", false]]) {
  let go;
  const T = tab({ session: ALICE, set: { reads: { table, cut, until: new Promise((r) => { go = r; }) } } });
  for (let i = 0; i < 50 && !T.reads.asked; i++) await wait(20);
  const asked = T.reads.asked, { d } = T; T.reads = null; T.errors.length = 0;
  T.auth("SIGNED_OUT", null); go(); await wait(5);
  const drawn = !d.getElementById("loading").hidden; await signInPage(T);
  check(`leaving while the page is still opening, its read ${how}: no error from that, and none on the page`, asked && !T.errors.length && !drawn && !T.$("login").hidden, `${asked} ${drawn} ${T.errors.join(" | ")}`);
}

// ---- a page the browser opens again with the text that was in it ----
for (const [who, session, last] of [["someone else", BOB, "u-alice"], ["nobody", null, "u-alice"], ["someone else who was here since", BOB, "u-bob"]]) {
  const T = tab({ session, stored: { "botdle.user": last }, typed: { body: "alice's draft" } }); await wait();
  check(`opened again by ${who}: the text is gone`, T.$("body").value === "" && T.pages === 1, T.$("body").value);
}

// ---- the history ----
{
  const T = await busyAlice();
  T.d.querySelector("#attach-list .open").click(); await wait();
  check("an open file is a step in the history", T.w.history.state?.viewer);
  T.auth("SIGNED_OUT", null); await wait();
  check("which is nobody's when the page starts over", T.stepAtReload === null, JSON.stringify(T.stepAtReload));
}
{
  const T = tab({ query: "?lang=en#access_token=alice&type=magiclink" }), steps = T.w.history.length;
  T.hubFails = true; await T.options?.global?.fetch("/auth/v1/user");
  check("a sign-in link that could not be checked can be tried again", T.w.location.hash.includes("access_token"));
  T.hubFails = false; await T.options?.global?.fetch("/auth/v1/user");
  check("one that worked is taken out of the address, without a new step", T.w.location.href === "http://localhost:3000/?lang=en" && T.w.history.length === steps, T.w.location.href);
}

// ---- moving to a new version (phone.js asks, app.js answers) ----
{
  more.push({ id: "ch-2", name: "second", hop_limit: 10 });
  const ask = (T, asked) => T.d.dispatchEvent(Object.assign(new T.w.Event("botdle:reload", { cancelable: true }), { asked }));
  const again = (T, stored = Object.entries(T.w.sessionStorage), session = T.session) => tab({ session, stored: Object.fromEntries(stored) });
  const title = (T) => T.$("channel-title").textContent, kept = (T) => T.w.sessionStorage.getItem("botdle.resume");
  const T = tab({ session: ALICE }); await wait();
  [...T.d.querySelectorAll("#channels button")].find((b) => b.textContent.includes("second")).click(); await wait();
  check("nothing at stake: it may load again", title(T).includes("second") && ask(T, false), title(T));
  const N = again(T); await wait();
  check("and opens in the same channel", title(N).includes("second") && !kept(N), title(N));
  N.$("body").value = "alice's draft\nline two"; N.$("body").dispatchEvent(new N.w.Event("input"));
  check("half-typed: not by itself", !ask(N, false) && !kept(N));
  check("but on their own press", ask(N, true));
  const M = again(N); await wait();
  check("and what was typed is there again, in its channel, and kept nowhere else", M.$("body").value === "alice's draft\nline two" && title(M).includes("second") && !kept(M), M.$("body").value);
  const B = again(N, Object.entries(N.w.sessionStorage).filter(([k]) => k !== "botdle.user"), BOB); await wait();
  check("someone else doesn't get it", !B.$("body").value && !kept(B) && !left(B), left(B));
  Object.defineProperty(M.$("attach-input"), "files", { configurable: true, value: [new M.w.File(["abc"], "alice.png", { type: "image/png" })] });
  M.$("attach-input").dispatchEvent(new M.w.Event("change")); await wait();
  check("a file can't come along: not even on their press, and it says why", !ask(M, true) && !kept(M) && M.$("toast").textContent.includes("hasn't been sent"), M.$("toast").textContent);
  let go; M.hold = { path: "/attachments", until: new Promise((r) => { go = r; }) };
  M.$("composer").dispatchEvent(new M.w.Event("submit", { cancelable: true })); await wait();
  check("nor while it is on its way", !M.$("body").value && !ask(M, true) && !ask(M, false));
  go(); await wait(200);
  check("once it is sent, it may", ask(M, false));
  more.length = 0;
}

done();
