// Small things a person sees: the last step of a message that was only read,
// answering an approval request, how many bots the header counts, the send
// button, and the handle fields. web/app.js with a mocked Supabase client.
// Colours and places are not checked here: jsdom has no layout.
//   cd web/tests && npm install jsdom@25 && node display.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-display-"));
const html = fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const w = new JSDOM(html, { url: "http://localhost:3000/", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const WS = "ws1", U = "u1";
const ask = (id, agent, ago) => ({ id, workspace_id: WS, channel_id: "ch1", sender_kind: "agent", sender_agent_id: agent, type: "approval_request", body: id, created_at: iso(ago), hop: 1, attachments: [], meta: {} });
const approval = (id, x = {}) => ({ request_message_id: id, action_summary: `do ${id}`, payload: {}, status: "pending", expires_at: iso(-3600), ...x });
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }, { id: "ch2", name: "small", workspace_id: WS, hop_limit: 10 }, { id: "ch3", name: "quiet", workspace_id: WS, hop_limit: 10 }],
  agents: ["scout", "coder", "editor", "muse", "away"].map((handle, i) => ({ id: `a${i + 1}`, handle, display_name: handle, workspace_id: WS })),
  connectors: [],
  channel_members: [["a1", "ch1"], ["a2", "ch1"], ["a3", "ch1"], ["a4", "ch1"], ["a1", "ch2"], ["a2", "ch2"], ["a1", "ch3"]].map(([agent_id, channel_id], i) => ({ id: `m${i}`, kind: "agent", agent_id, channel_id })),
  messages: [
    { id: "said", workspace_id: WS, channel_id: "ch1", sender_kind: "human", sender_user_id: U, type: "text", body: "@scout @coder thanks", created_at: iso(900), hop: 0, attachments: [], meta: {} },
    ask("open", "a1", 800), ask("late", "a1", 700), ask("done", "a1", 600), ask("not-here", "a5", 500)],
  message_state_log: [
    { id: 1, message_id: "said", channel_id: "ch1", connector_id: "c1", state: "dispatched", at: iso(900), detail: { agent_id: "a1" } },
    { id: 2, message_id: "said", channel_id: "ch1", connector_id: "c1", state: "replied", at: iso(890), detail: { agent_id: "a1", no_reply: true } },
    { id: 3, message_id: "said", channel_id: "ch1", connector_id: "c2", state: "dispatched", at: iso(900), detail: { agent_id: "a2" } },
    { id: 4, message_id: "said", channel_id: "ch1", connector_id: "c2", state: "replied", at: iso(880), detail: { agent_id: "a2" } }],
  delivery_events: [], task_assignments: [],
  approvals: [approval("open"), approval("late", { expires_at: iso(60) }), approval("done", { status: "approved", decided_by: U, decided_at: iso(1) }), approval("not-here")],
  workspace_members: [{ workspace_id: WS, user_id: U, role: "member" }],
};
const inserts = [];
let failing = null; // a table that can't be read
function from(t) {
  const test = [], q = { then: (ok, no) => Promise.resolve(t === failing ? { data: null, error: new Error("no") } : { data: structuredClone(T[t]).filter((r) => test.every((f) => f(r))).sort((a, b) => (t === "messages" ? (a.created_at < b.created_at ? 1 : -1) : 0)), error: null }).then(ok, no) };
  for (const k of ["select", "gte", "gt", "lte", "order", "limit"]) q[k] = () => q;
  q.eq = (k, v) => { test.push((r) => !(k in r) || r[k] === v); return q; };
  q.in = (k, v) => { test.push((r) => !(k in r) || v.includes(r[k])); return q; };
  q.insert = (row) => { q.then = async (ok, no) => { await wait(30); inserts.push(row); return Promise.resolve({ data: null, error: null }).then(ok, no); }; return q; };
  return q;
}
let authCb, owner = U;
const hubCalls = [];
globalThis.__mock = { createClient: () => ({
  from,
  auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => {} },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
  removeChannel: () => {},
}) };
globalThis.fetch = async (url) => {
  hubCalls.push(url);
  return { ok: true, json: async () => url.endsWith("/lookup") ? { requested_name: "Echo", requested_mode: "polling", expires_at: iso(-600) } : url.endsWith("/approve") ? { agent: { handle: "echo" } } : { workspace: { id: WS, name: "W", owner_id: owner } } };
};
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "(() => {})(");
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), src);
await import(path.join(tmp, "app.mjs"));
// Sign in again as someone with this role.
const signIn = async (who) => { owner = who === "owner" ? U : "u9"; T.workspace_members[0].role = who; authCb("SIGNED_OUT", null); authCb("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.com" } }); await wait(400); };
await signIn("owner");

const $ = (id) => w.document.getElementById(id);
const results = [];
const check = (n, ok, info) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info ?? ""}`}`); };
const li = (id) => $("messages").querySelector(`[data-id="${id}"]`);
const type = (text) => { $("body").value = text; $("body").dispatchEvent(new w.Event("input", { bubbles: true })); };
const submit = async () => { $("composer").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(90); };
const open = async (name) => { [...$("channels").children].find((x) => x.textContent.includes(name)).click(); await wait(); };

// ---- the last step ----
const steps = [...li("said").querySelectorAll(".steps")].map((x) => x.textContent);
check("read without a reply: the last step says so", steps[0].includes("看過了，沒有回覆") && !steps[0].includes("已回覆"), steps[0]);
check("a real reply is still called one", steps[1].includes("已回覆") && !steps[1].includes("看過了"), steps[1]);

// ---- approval requests ----
const buttons = (id = "open") => [...li(id).querySelectorAll(".card-decide button")];
const note = (id = "open") => li(id).querySelector(".card-note")?.textContent ?? "";
check("the owner gets two buttons", buttons().map((b) => b.textContent).join() === "回覆同意,回覆拒絕", li("open").textContent);
check("and the note that the card's status doesn't change", note().includes("這張卡的狀態不會變") && note().includes("@scout"), note());
check("the buttons are named after what is asked", li("open").querySelector('.card-decide[role="group"]')?.getAttribute("aria-label") === "do open");
check("none once it is decided or its time has passed", !buttons("done").length && !buttons("late").length && !note("done") && !note("late"));
check("none for a bot that is not in this channel: an @ would not reach it", !buttons("not-here").length && note("not-here").includes("先用訊息回覆"), note("not-here"));
buttons()[0].click();
check("agree starts a reply to that card", $("body").value === "@scout 同意" && $("reply-to").textContent.includes("@scout") && w.document.activeElement === $("body"), $("body").value);
check("nothing is sent by itself", (await wait(60), inserts.length === 0));
buttons()[1].click();
check("reject takes its place", $("body").value === "@scout 拒絕", $("body").value);
await submit();
check("the person sends it, as an answer to the card", inserts.length === 1 && inserts[0].body === "@scout 拒絕" && inserts[0].reply_to_id === "open", JSON.stringify(inserts));
type("寫到一半");
buttons()[0].click();
check("what was typed stays, below", $("body").value === "@scout 同意\n寫到一半", $("body").value);
buttons()[1].click();
check("also when changing one's mind", $("body").value === "@scout 拒絕\n寫到一半", $("body").value);
$("reply-to").querySelector("button").click();
check("and when cancelling", $("body").value === "寫到一半", $("body").value);
await signIn("admin");
check("an admin gets the buttons", buttons().length === 2);
await signIn("member");
check("a member keeps the note only", !buttons().length && note().includes("現在還不能在這裡核准或拒絕"), note());
failing = "workspace_members";
await signIn("admin");
check("if the role can't be read, the page still opens, without buttons", $("loading").hidden && !buttons().length && note().includes("先用訊息回覆"), $("loading").textContent);
failing = null;
await signIn("owner");

// ---- the header ----
const more = () => $("channel-faces").querySelector(".more")?.textContent;
check("four bots, room for two faces on a phone: +2", more() === "+2", more());
await open("small");
check("two bots: no number", more() === undefined, more());

// ---- the send button ----
const pale = () => $("send-btn").getAttribute("aria-disabled") === "true";
type("");
check("nothing to send: pale, but named and within reach", pale() && !$("send-btn").disabled && $("send-btn").textContent === "送出");
type("  \n");
check("spaces are nothing", pale());
type("嗨");
check("normal with text", !pale());
const sending = submit();
check("not pale while it is being sent", !pale() && $("send-btn").disabled);
await sending;
check("pale again after sending", pale() && !$("send-btn").disabled);
const pick = (files) => { Object.defineProperty($("attach-input"), "files", { value: files, configurable: true }); $("attach-input").dispatchEvent(new w.Event("change")); };
pick([new File(["hi"], "a.txt", { type: "text/plain" })]);
check("normal with only an attachment", !pale());
$("attach-list").querySelector(".x").click();
check("pale when it is taken out", pale());
await open("quiet");
$("messages").querySelector(".empty button").click();
check("normal when the page writes the first hello", $("body").value.startsWith("@scout") && !pale(), $("body").value);

// ---- handles ----
for (const id of ["connect-handle", "pair-handle"]) {
  // Browsers read a pattern with the v flag, and skip one that is not valid.
  let re = null;
  try { re = new RegExp(`^(?:${$(id).getAttribute("pattern")})$`, "v"); } catch { /* not valid */ }
  check(`${id}: a pattern browsers accept, with the hub's rule`, re && ["a", "good-name_1", "a".repeat(40)].every((x) => re.test(x)) && ["Wrong", "a b", "-x", "_x", "", "a".repeat(41)].every((x) => !re.test(x)), $(id).getAttribute("pattern"));
}
$("pair-code").value = "BCDF-GHJK";
$("pair-lookup").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(50);
$("pair-handle").value = "Wrong Name"; $("pair-approve").click(); await wait(50);
check("pairing with a wrong handle is stopped before it is sent", !hubCalls.some((u) => u.endsWith("/pair/approve")));
$("pair-handle").value = "echo"; $("pair-approve").click(); await wait(50);
check("and goes through with a right one", hubCalls.some((u) => u.endsWith("/pair/approve")));

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
