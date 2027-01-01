// A bot asleep, busy or ready: each has a mark of its own besides the colour, in
// the list, the channel's title and the bot's sheet: web/app.js and style.css.
//   cd web/tests && npm install jsdom@25 && node asleep.test.mjs
import fs from "fs";
import { aboutChannel, checks, hub, loadPage, opening, openWindow, part, supabase, wait as waitFor, WEB } from "./page.mjs";
const w = openWindow(), d = w.document, { check, done } = checks();
const wait = (ms = 200) => waitFor(ms);
const U = "u1", WS = "ws1", CH = "ch1", now = new Date().toISOString(), old = new Date(Date.now() - 86400000).toISOString();
const bots = ["ready", "busy", "sleepy"];
const T = {
  channels: [{ id: CH, name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: bots.map((handle) => ({ id: handle, handle, display_name: handle, workspace_id: WS, created_by: U })),
  connectors: bots.map((a) => { const at = a === "sleepy" ? old : now; return { id: `c-${a}`, agent_id: a, workspace_id: WS, mode: "polling", status: "connected", version: "botdle-py/0.9.1", self_status: a === "busy" ? "busy" : "idle", last_poll_at: at, last_heartbeat_at: at, capabilities: [] }; }),
  workspace_members: [{ workspace_id: WS, user_id: U, role: "owner" }],
  channel_members: bots.map((a) => ({ id: `m-${a}`, kind: "agent", agent_id: a, channel_id: CH, workspace_id: WS, user_id: null, permission: "task" })),
  messages: [{ id: "m1", workspace_id: WS, channel_id: CH, sender_kind: "agent", sender_agent_id: "gone", type: "text", body: "hi", created_at: now, hop: 1, attachments: [], meta: {} }],
  workspaces: [], message_state_log: [], delivery_events: [], task_assignments: [], message_reactions: [], bot_permission_blocks: [], channel_briefs: [],
};
const db = supabase(T, { rpc: (fn, args) => ({ ...opening({ id: WS, name: "W", owner_id: U }), ...aboutChannel(T, U, args) }[fn]) });
globalThis.fetch = hub({ id: WS, name: "W", owner_id: U });
const realError = console.error; console.error = () => {};
const app = await loadPage(db, { exports: ["renderAll"] });
db.auth.tell("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.test" } });
await wait(400);

const $ = (id) => d.getElementById(id);
const row = (h) => [...$("bots").querySelectorAll("li")].find((li) => li.textContent.includes(`@${h}`));
// The marks that are no colour: the z's, the three small dots, a plain dot.
const mark = (f) => !f ? "none" : f.matches(".asleep") && f.querySelectorAll(".zzz span").length === 3 && !f.matches(".busy") ? "zzz"
  : f.matches(".busy") && f.querySelectorAll(".dot span").length === 3 && !f.querySelector(".zzz") ? "dots"
  : !f.matches(".asleep, .busy") && f.querySelector(".dot") && !f.querySelector(".dot span, .zzz") ? "plain" : f.outerHTML.slice(0, 80);
const want = { ready: "plain", busy: "dots", sleepy: "zzz" };

for (const h of bots) check(`list: ${h}`, mark(row(h).querySelector(".face")) === want[h], mark(row(h).querySelector(".face")));
const head = () => [...$("channel-faces").querySelectorAll(".face")];
for (const h of bots) check(`channel title: ${h}`, mark(head().find((f) => f.dataset.bot === h)) === want[h], mark(head().find((f) => f.dataset.bot === h)));
for (const h of bots) {
  row(h).click(); await wait(50);
  const f = $("bot-sheet").querySelector(".face");
  check(`bot's sheet: ${h}`, mark(f) === want[h], mark(f));
  $("bot-sheet").open = false;
}
check("only the sleeping row is marked off", bots.map((h) => row(h).classList.contains("off")).join() === "false,false,true");
check("asleep, in words and without red", row("sleepy").querySelector(".bot-sub").textContent === "離線" && row("sleepy").querySelector(".sr").textContent.includes("@sleepy") && row("sleepy").querySelector(".bot-sub").classList.contains("off") && !row("sleepy").querySelector(".bot-sub.bad, .dot.bad"), row("sleepy").textContent);
check("the z's add no text to the row", row("sleepy").textContent === "sleepy @sleepy sleepy離線", row("sleepy").textContent);
check("animations go on after a redraw: a delay of zero or less", ["busy", "sleepy"].every((h) => /^(-\d+|0)ms$/.test(row(h).querySelector(".face").style.getPropertyValue("--zz"))));
const gone = () => $("messages").querySelector('[data-id="m1"]'), was = gone();
await wait(20); app.renderAll();
check("a message of a bot that left stays the same row", !!was?.querySelector(".asleep .zzz") && gone() === was);
$("bots-fold").click();
check("folded, a sleeping bot is still trouble", $("bots-fold").querySelector(".fold-note .bad")?.textContent.includes("1"), $("bots-fold").textContent);
$("bots-fold").click();
const { setLang } = await part("i18n.js");
setLang("en"); await wait();
check("English: Offline", row("sleepy").querySelector(".bot-sub").textContent === "Offline", row("sleepy").textContent);

// --- style.css
const css = fs.readFileSync(WEB + "style.css", "utf8");
const rules = (sel) => css.split("\n").flatMap((l) => [...l.matchAll(/([^{}]+)\{([^{}]*)\}/g)]).filter((m) => m[1].trim() === sel).map((m) => m[2]).join(" ");
// How well a name can be read on its ground is measured for every token in theme.test.mjs.
for (const [what, sel] of [["name", "#bots .off .bot-head b"], ["line under it", ".bot .bot-sub"]]) {
  check(`a sleeping row's ${what} is in the quiet colour of the left side`, /color: var\(--on-sidebar-muted\)/.test(rules(sel)), rules(sel));
}
check("no dot asleep, where there are z's", /display: none/.test(rules(".face.asleep .dot")));
check("in the side bar it is the other way round: rows too close for z's have the dot, a moon asleep and a ring when not connected", /display: none/.test(rules("#sidebar .face .zzz")) && /display: block;.*closest-side/.test(rules("#sidebar .face.asleep .dot")) && /radial-gradient\(circle at/.test(rules("#sidebar .face.asleep .dot.off")));
check("the capsule shows beside the channel's title", /display: flex/.test(rules("#channel-faces .face.busy .dot")) && /width:/.test(rules(".face.busy .dot")));
check("three z's, the last one large", /content: "z"/.test(rules(".face .zzz span::before")) && /content: "Z"/.test(rules(".face .zzz span:nth-child(3)::before")));
check("without animation all of it is in sight", [".face .zzz", ".face .zzz span", ".face .dot span"].every((s) => rules(s) && !/opacity|visibility|display: none/.test(rules(s)))
  && /@media \(prefers-reduced-motion: reduce\) \{ \*, ::before, ::after \{ animation: none !important/.test(css));

console.error = realError;
done();
