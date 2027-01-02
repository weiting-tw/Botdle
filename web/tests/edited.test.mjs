// Messages that were changed after they were sent, as others see them: the word beside the time, what it said before, which
// bots were given that, and what answers it. web/app.js with a mocked Supabase client. Where they stand, their colours and
// what a finger can press is in browser.mjs; that nothing moves while someone reads is in scroll.test.mjs.
//   cd web/tests && npm install jsdom@25 && node edited.test.mjs
import { checks, hub, loadPage, NO_WORK, opening, openWindow, supabase, wait } from "./page.mjs";
const { check, done } = checks();
process.on("unhandledRejection", (e) => { check("nothing goes wrong", false, String(e?.stack ?? e)); process.exit(1); });
const until = async (f, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end && !f(); ) await wait(20); return f(); };

const WS = "ws1", U = "u1", EVIL = `<img src=x onerror="boom()"><script>boom()</script>`;
const iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();
const live = ({ db }) => db.channels.find((c) => c.hears("messages"));
const noColumn = (c) => ({ data: null, error: { code: "42703", message: `column messages.${c} does not exist` } }), noFunction = { data: null, error: { code: "PGRST202", message: "Could not find the function" } };

const PLAN = { enforced: true, plan: "free", source: "default", expires_at: null, choice: { plan: "free", units: 3, bots: [] }, bot_messages: { used: 0 }, light_per_bot: 4, tasks: { used: 0, limit: 5 }, plans: [{ id: "free", name: "Free", currency: "USD", price_month: 0, bots: 3, bot_messages_per_month: 3000 }] };

// One page of its own, with a database of its own. lacks: the columns of messages that this database does not have.
async function page({ before = () => {}, lacks = [], rpc = {}, counts = false } = {}) {
  const say = (id, ago, body, more) => ({ id, workspace_id: WS, channel_id: "ch1", thread_root_id: null, reply_to_id: null, sender_kind: "human", sender_user_id: U, sender_agent_id: null, type: "text", body, mentioned_agent_ids: [], mentioned_people: [], attachments: [],
    meta: {}, hop: 0, created_at: iso(ago), version: 1, edited_at: null, task_listed: true, idempotency_key: null, ...more });
  const bot = (a, more) => ({ sender_kind: "agent", sender_user_id: null, sender_agent_id: a, hop: 1, ...more }), ben = { sender_user_id: "u2" };
  const T = {
    channels: [["ch1", "general"], ["ch2", "trips"], ["ch3", "sealed", true]].map(([id, name, e2e = false]) => ({ id, name, workspace_id: WS, hop_limit: 10, archived_at: null, paused_at: null, e2e })),
    agents: [["a1", "orca", "Orca"], ["a2", "muse", "Muse"]].map(([id, handle, display_name]) => ({ id, handle, display_name, workspace_id: WS, created_by: U, human_only: false })), connectors: [],
    channel_members: ["ch1", "ch2"].flatMap((ch) => ["a1", "a2"].map((agent_id) => ({ id: `${ch}-${agent_id}`, workspace_id: WS, kind: "agent", user_id: null, agent_id, channel_id: ch, permission: "post" }))),
    workspace_members: [{ user_id: U, workspace_id: WS, role: "owner", display_name: "Ann" }, { user_id: "u2", workspace_id: WS, role: "member", display_name: "Ben" }],
    messages: [
      say("plain", 900, "nothing changed here"),
      say("q1", 800, "@orca 週日九點半出發，@muse 也看", { mentioned_agent_ids: ["a1"], version: 3, edited_at: iso(300) }),
      say("x1", 700, "another one", ben),
      say("r1", 600, "早上九點出發", { ...bot("a1"), reply_to_id: "q1" }),
      say("b1", 500, "first of two", ben), say("b2", 490, "changed, and the second of two", { ...ben, version: 2, edited_at: iso(400) }),
      say("r2", 100, "我看到九點半", { ...bot("a2"), reply_to_id: "q1" }),
      say("d1", 90, "over there", { channel_id: "ch2" }),
    ],
    workspaces: [], message_state_log: [], delivery_events: [], approvals: [], task_assignments: [], message_reactions: [], bot_permission_blocks: [], channel_briefs: [],
  };
  const versions = { q1: [["@orca 週六九點出發", 800], ["@orca 週日九點出發", 500], ["@orca 週日九點半出發，@muse 也看", 300]], b2: [["as it was", 490], ["changed, and the second of two", 400]] };
  const D = { T, say, bot, ben, versions, bots: { q1: [{ agent_id: "a1", version: 1 }, { agent_id: "a1", version: 3 }, { agent_id: "a2", version: 3 }] }, rpcs: [], reads: [] };
  D.rpc = {
    message_edits: ({ p_message_ids: ids }) => ({ data: ids.map((id) => T.messages.find((m) => m.id === id)).filter(Boolean).map((m) => ({ message_id: m.id, version: m.version, edited_at: m.edited_at, blocked: "edit_off", until: null, bots: D.bots[m.id] ?? [] })) }),
    message_versions: ({ p_message_id: id }) => ({ data: D.versions[id].map(([body, ago, mentioned_people = []], i) => ({ version: i + 1, body, mentioned_people, written_at: iso(ago) })) }),
    channel_threads: ({ p_root_ids: roots }) => ({ data: roots.flatMap((root_id) => { const all = T.messages.filter((m) => m.thread_root_id === root_id); return all.length ? [{ root_id, replies: all.length, last_at: all.at(-1).created_at, people: [], seen_at: iso(), unread: 0 }] : []; }) }),
    thread_seen: () => ({ data: null }), ...rpc,
  };
  before(D);
  const w = openWindow();
  for (const k of ["getSelection", "getComputedStyle", "AbortController", "AbortSignal"]) globalThis[k] = w[k].bind?.(w) ?? w[k];
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { if (!this.open) return; this.open = false; setTimeout(() => this.dispatchEvent(new w.Event("close"))); };
  const workspace = { id: WS, name: "W", owner_id: U };
  const db = supabase(T, {
    read: ({ table, columns, by, rows }) => {
      if (table !== "messages") return;
      const no = lacks.find((c) => columns.split(",").includes(c));
      D.reads.push({ columns, by, refused: no });
      return no ? noColumn(no) : { data: rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k === "body" || columns.split(",").includes(k)))) };
    },
    rpc: (fn, args) => { D.rpcs.push([fn, args]); return D.rpc[fn] ? D.rpc[fn](args) : { ...opening(workspace), ...NO_WORK, task_quota: { data: null } }[fn]; },
  });
  globalThis.fetch = hub(workspace, (path) => counts && path === "/owner/plan" ? PLAN : undefined);
  const errors = []; console.error = (...x) => errors.push(x.map(String).join(" "));
  const app = await loadPage(db, { exports: ["S", "signedOut", "readEdits"] });
  db.auth.tell("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
  const $ = (id) => w.document.getElementById(id), rowIn = (box, id) => [...box.children].find((x) => x.dataset.id === id), li = (id) => rowIn($("messages"), id);
  await until(() => li("plain")); live({ db }).status("SUBSCRIBED"); await wait(500);
  const change = async (id, body, more = {}) => {
    const m = T.messages.find((x) => x.id === id);
    (D.versions[id] ??= [[m.body, 50]]).push([body, 0]);
    Object.assign(m, { body, version: m.version + 1, edited_at: iso() }, more);
    db.tell("messages", { eventType: "UPDATE", new: { id, channel_id: m.channel_id, version: m.version } }); await wait(400);
  };
  const key = (k, at = w.document.activeElement) => { const e = new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }); at.dispatchEvent(e); return e; };
  return { ...D, D, w, db, app, $, li, rowIn, change, key, errors, mark: (id) => li(id).querySelector(".edited-btn"), asked: (fn) => D.rpcs.filter(([x]) => x === fn).map(([, a]) => a),
    texts: () => [...$("versions-list").querySelectorAll(".text")].map((n) => n.textContent), escape: () => $("versions").close() /* what a browser does with Esc in a dialog */ };
}

// ---- what shows ----
{
  const p = await page(), { $, li, mark, asked, texts } = p, old = (id) => li(id).querySelector(".saw-old")?.textContent ?? null, blue = (n) => [...n.querySelectorAll(".at-bot")].map((x) => x.textContent).join();
  check("a changed message says so beside its time, as a button that opens a window", mark("q1")?.textContent === "已編輯" && mark("q1").localName === "button" && mark("q1").getAttribute("aria-haspopup") === "dialog" && mark("q1").previousElementSibling.matches(".when"));
  check("one that was not changed doesn't", !mark("plain") && !mark("b1") && !li("plain").matches(".edited") && !li("plain").dataset.edit);
  check("so does the second of two by the same person, which has no name and no time", li("b2").matches(".cont.edited") && !!mark("b2"));
  check("which bot was given an earlier text is said in a line, and not of the one that has the newest", old("q1") === "Orca 看到的是改之前的內容", old("q1"));
  check("a message that no bot was given has no such line", old("b2") === null);
  check("only the changed ones are asked for, once", asked("message_edits").length === 1 && asked("message_edits")[0].p_message_ids.join() === "q1,b2", asked("message_edits"));
  check("only the bot that it called when it was sent has the colour of one that is called", blue(li("q1")) === "@orca", blue(li("q1")));
  const since = (id) => li(id).querySelector(".quote-since")?.textContent ?? null;
  check("an answer from before the change says that what it quotes was changed since", since("r1") === "之後改過", li("r1").textContent);
  check("one from after it doesn't", li("r2").querySelector(".quote") && since("r2") === null);

  mark("q1").focus(); mark("q1").click();
  check("the window opens at once, and says that it is loading", $("versions").open && $("versions-list").textContent === "載入中…" && p.w.document.activeElement === $("versions-title") && $("versions").getAttribute("aria-labelledby") === "versions-title");
  await wait(50);
  check("it has what the message said before, the latest first", texts().join("|") === "@orca 週日九點出發|@orca 週六九點出發", texts());
  const when = [...$("versions-list").querySelectorAll(".when")].map((n) => n.textContent);
  check("with when each was written, and which was the first", /^\d\d:\d\d$/.test(when[0]) && /^\d\d:\d\d · 最早送出的$/.test(when[1]), when);
  check("the focus stays on its title", p.w.document.activeElement === $("versions-title"));
  p.escape(); await wait(20);
  check("Esc closes it, with the keyboard on the button again and nothing left in it", !$("versions").open && p.w.document.activeElement === mark("q1") && !$("versions-list").childNodes.length);
  mark("q1").click(); await wait(50); $("versions").click(); check("a press beside it closes it", !$("versions").open);
  mark("q1").click(); await wait(50); $("versions-close").click(); check("so does the ✕", !$("versions").open);
  mark("q1").click(); await wait(50); $("versions-title").click(); check("a press in it doesn't", $("versions").open);
  [...$("channels").querySelectorAll("button")].find((b) => b.textContent.includes("trips")).click();
  check("it is not left open in another channel", !$("versions").open && !$("versions-list").childNodes.length);
  await until(() => li("d1")); [...$("channels").querySelectorAll("button")].find((b) => b.textContent.includes("general")).click(); await until(() => li("q1")); await wait(500);
  check("back in the channel the line is there, and was not asked for again", old("q1") === "Orca 看到的是改之前的內容" && asked("message_edits").length === 1, asked("message_edits").length);

  // Changed while the page is open.
  let sounds = 0; p.w.addEventListener("botdle:message", () => { sounds++; });
  const said = $("arrived").textContent;
  p.D.bots.plain = [{ agent_id: "a1", version: 1 }, { agent_id: "a2", version: 1 }];
  await p.change("plain", "something else");
  check("a change shows in place, with the word and who has the old one, in one sentence", li("plain").querySelector(".text").textContent === "something else" && !!mark("plain") && old("plain") === "Orca、Muse 看到的是改之前的內容", li("plain").textContent);
  check("no sound, nothing read out, nothing unread", !sounds && $("arrived").textContent === said && !$("messages").querySelector(".unread"), [sounds, $("arrived").textContent]);
  check("only that one is asked for", asked("message_edits").length === 2 && asked("message_edits")[1].p_message_ids.join() === "plain", asked("message_edits"));
  p.T.message_reactions.push({ message_id: "q1", channel_id: "ch1", emoji: "👍", user_id: "u2", agent_id: null, created_at: iso() });
  p.db.tell("messages", { eventType: "UPDATE", new: { id: "q1", channel_id: "ch1", version: 3 } }); await wait(400);
  check("an emoji on a changed message asks for nothing", li("q1").querySelector(".reaction") && asked("message_edits").length === 2);
  mark("q1").click(); await wait(50); await p.change("q1", "@orca @muse 週一");
  check("changed once more while the window is open: it has the one before too", $("versions").open && texts().length === 3 && texts()[0] === "@orca 週日九點半出發，@muse 也看", texts());
  check("and every bot that has an older one is named", old("q1") === "Orca、Muse 看到的是改之前的內容", old("q1"));
  check("an answer from after the first change, by a bot that was given the text before the last, says it too", since("r2") === "之後改過");
  p.app.signedOut();
  check("signed out, the window is gone with what was in it", !$("versions").open && !$("versions-list").childNodes.length && !p.app.S.edits.bots.size);
}

// ---- what is in it is text ----
{
  const p = await page({ before: (D) => {
    D.versions.q1[0][0] = `${EVIL} **bold** @muse @orca`; D.versions.q1[1] = ["@Ben 看這個", 500, [{ id: "u2", at: 0, len: 4 }]]; D.versions.b2[0][0] = "";
    D.T.agents[0].display_name = EVIL;
  } }), { $, li, mark } = p;
  mark("q1").click(); await wait(50);
  const box = $("versions"), [person, evil] = box.querySelectorAll(".text");
  check("what it said before is drawn as any message, and never as HTML", evil.textContent.startsWith(EVIL) && evil.querySelector("b").textContent === "bold" && !box.querySelector("img, script"), evil?.innerHTML);
  check("the bots it called are marked, and the people too", [...evil.querySelectorAll(".at-bot")].map((n) => n.textContent).join() === "@orca" && person.querySelector(".at-person").textContent === "@Ben", person?.innerHTML);
  check("the name of a bot is text as well", li("q1").querySelector(".saw-old").textContent.startsWith(EVIL) && !li("q1").querySelector("img"));
  $("versions-close").click(); mark("b2").click(); await wait(50);
  check("one without words, which had only a file, says that there was no text", $("versions-list").textContent.endsWith("沒有文字"), $("versions-list").textContent);
}

// ---- it goes wrong ----
{
  let answer = () => ({ data: null, error: { code: "P0002", message: "message not found" } });
  const p = await page({ rpc: { message_versions: (a) => answer(a) } }), { $, mark } = p, retry = () => $("versions-list").querySelector("button");
  mark("q1").click(); await wait(50);
  check("refused: the window says so, with a way to try again", $("versions").open && $("versions-list").querySelector("[role=alert]")?.textContent.startsWith("載入失敗") && retry()?.textContent === "再試一次", $("versions-list").textContent);
  answer = p.D.rpc.message_edits && (() => ({ data: p.versions.q1.map(([body, ago], i) => ({ version: i + 1, body, mentioned_people: [], written_at: iso(ago) })) }));
  retry().focus(); retry().click(); await wait(50);
  check("and the second time it is there, with the keyboard still in the window", p.texts().length === 2 && p.w.document.activeElement === $("versions-title"));
  // Closed, and opened for another one, before the first answer.
  $("versions-close").click(); let give; answer = ({ p_message_id: id }) => id === "q1" ? new Promise((ok) => { give = () => ok({ data: [{ version: 1, body: "late", mentioned_people: [], written_at: iso() }, { version: 2, body: "x", mentioned_people: [], written_at: iso() }] }); }) : { data: p.versions.b2.map(([body, ago], i) => ({ version: i + 1, body, mentioned_people: [], written_at: iso(ago) })) };
  mark("q1").click(); p.escape(); mark("b2").click(); await wait(50); give(); await wait(50);
  check("an answer that comes after another message was opened changes nothing, and the window stays", $("versions").open && p.texts().join() === "as it was", p.texts());
}
for (const [what, error, times] of [["the database has no such function", noFunction, 1], ["it fails", { data: null, error: { code: "57014", message: "canceling statement" } }, 2], ["it is refused", { data: null, error: { code: "42501", message: "sign in again" } }, 2]]) {
  const p = await page({ rpc: { message_edits: () => error } });
  check(`who has an older text can't be told because ${what}: no line, and the word stays`, !p.$("messages").querySelector(".saw-old") && !!p.mark("q1") && !!p.mark("b2"));
  const before = p.asked("message_edits").length; p.db.tell("messages", { eventType: "UPDATE", new: { id: "plain", channel_id: "ch1", version: 1 } }); await wait(400);
  check(`${what}: ${times === 1 ? "it is not asked again" : "the next read asks again"}`, times === 1 ? p.asked("message_edits").length === 1 : p.asked("message_edits").length > before, p.asked("message_edits").length);
}
{
  const p = await page(); await p.app.readEdits(Array.from({ length: 450 }, (_, i) => ({ id: `n${i}`, version: 2 })));
  check("never more than 200 are asked for at once", p.asked("message_edits").slice(1).map((a) => a.p_message_ids.length).join() === "200,200,50", p.asked("message_edits").map((a) => a.p_message_ids.length));
}

// ---- a database from before ----
for (const lacks of [["version", "edited_at"], ["edited_at"], ["version"], ["task_listed"], ["task_listed", "version", "edited_at"]]) {
  const p = await page({ lacks, counts: true }), no = p.reads.filter((r) => r.refused).length, has = (c) => p.reads.at(-1).columns.split(",").includes(c);
  check(`without ${lacks.join(" and ")} all messages show`, ["plain", "q1", "b2", "r2"].every(p.li) && p.li("q1").textContent.includes("九點半"));
  check(`without ${lacks.join(" and ")} the page asks for what there is, and not again for what there isn't`, ["task_listed", "version", "edited_at"].every((c) => has(c) !== lacks.includes(c)) && p.reads.slice(-1)[0].refused === undefined, p.reads.map((r) => r.refused ?? "ok").join());
  check(`without ${lacks.join(" and ")} ${lacks.length > 1 && lacks.includes("version") ? "nothing" : "what can be known"} is said to be changed`, !!p.mark("q1") === !(lacks.includes("version") && lacks.includes("edited_at")) && !p.mark("plain"));
  const n = p.reads.length; p.db.tell("messages", { eventType: "UPDATE", new: { id: "plain", channel_id: "ch1" } }); await wait(400);
  check(`without ${lacks.join(" and ")} the next read is not refused`, p.reads.length > n && p.reads.slice(n).every((r) => !r.refused), no);
}
{ // Anything else that is wrong with the read is no reason to ask for less.
  const p = await page({ lacks: ["hop"] });
  check("another column that is not there is an error, and not asked for over and over", p.reads.length < 12 && p.reads.every((r) => r.columns.includes("edited_at")), p.reads.length);
}

// ---- a quoted message that is not loaded itself ----
{
  const p = await page({ before: (D) => {
    D.T.messages.unshift(D.say("far", 99999, "how it was"));
    D.T.messages.push(...Array.from({ length: 100 }, (_, i) => D.say(`f${i}`, 80 - i / 2, `f${i}`, i === 99 ? { ...D.bot("a1"), reply_to_id: "far" } : {})));
  } }), { li, reads } = p, quote = () => li("f99").querySelector(".quote"), far = () => reads.filter((r) => r.by.id?.in?.includes("far")).length;
  check("it is quoted", !li("far") && quote().textContent.includes("how it was") && !quote().querySelector(".quote-since"));
  const before = far(); p.db.tell("messages", { eventType: "UPDATE", new: { id: "f5", channel_id: "ch1", version: 1 } }); await wait(400);
  check("another read of the channel doesn't ask for it again", far() === before, [before, far()]);
  await p.change("far", "how it is now");
  check("once it is changed the quote has the new text, and says so", far() === before + 1 && quote().textContent.includes("how it is now") && quote().querySelector(".quote-since")?.textContent === "之後改過", quote().textContent);
  // Changed while the live connection was down: nothing told of it.
  live(p).status("CHANNEL_ERROR"); Object.assign(p.T.messages.find((m) => m.id === "far"), { body: "changed unheard", version: 3, edited_at: iso() });
  live(p).status("SUBSCRIBED"); await wait(500);
  check("so it has after the live connection was down", quote().textContent.includes("changed unheard"), quote().textContent);
}

// ---- in a thread, and in a 🔒 channel ----
{
  const p = await page({ before: (D) => {
    D.T.messages.push(D.say("t1", 80, "an answer", { ...D.ben, thread_root_id: "q1" }), D.say("t2", 70, "@orca one that was changed", { ...D.ben, thread_root_id: "q1", mentioned_agent_ids: ["a1"], version: 2, edited_at: iso(20) }), D.say("t3", 30, "of a bot", { ...D.bot("a1"), thread_root_id: "q1", reply_to_id: "t2" }), D.say("t4", 25, "again", { ...D.bot("a1"), thread_root_id: "q1", reply_to_id: "t2" }));
    D.versions.t2 = [["before", 70], ["@orca one that was changed", 20]]; D.bots.t2 = [{ agent_id: "a1", version: 1 }];
  } }), { $, w } = p;
  p.li("q1").querySelector(".thread-row").click();
  const list = () => w.document.querySelector("#thread [data-part=messages]"), row = (id) => p.rowIn(list(), id);
  await until(() => list() && row("t4") && row("t2")?.querySelector(".saw-old"));
  check("in a thread too: the word, the line and the quote", row("t2").querySelector(".edited-btn") && row("t2").querySelector(".saw-old").textContent.startsWith("Orca") && row("q1").querySelector(".edited-btn") && row("t4").querySelector(".quote-since")?.textContent === "之後改過", list().textContent);
  check("its message, which the channel has asked for, is not asked for again", p.asked("message_edits").flatMap((a) => a.p_message_ids).filter((x) => x === "q1").length === 1);
  row("t2").querySelector(".edited-btn").click(); await wait(50);
  check("the window opens from there", $("versions").open && p.texts().join() === "before", p.texts());
  p.key("Escape", $("versions-title"));
  check("Esc in it doesn't close the thread", !$("thread").hidden && !!list());
  p.escape(); await wait(20);
  check("and goes back to the button in the thread", !$("versions").open && !$("thread").hidden && w.document.activeElement === row("t2").querySelector(".edited-btn"));
  await p.change("t2", "@orca changed again");
  check("a change in a thread shows there", row("t2").querySelector(".text").textContent === "@orca changed again");
  row("t2").querySelector(".edited-btn").click(); await wait(50); $("thread-close").click(); await wait(20);
  check("closing the thread closes the window", $("thread").hidden && !$("versions").open);
}

// ---- not while someone has hold of it ----
{
  const p = await page(), { w, li, $ } = p, text = () => li("x1").querySelector(".text").textContent, d = w.document;
  const range = d.createRange(); range.selectNodeContents(li("x1").querySelector(".text")); w.getSelection().addRange(range);
  const was = li("x1"); await p.change("x1", "another text");
  check("words of it are selected: the message stays as it is", li("x1") === was && text() === "another one");
  await p.change("plain", "this one shows"); check("and others don't wait", li("plain").textContent.includes("this one shows") && text() === "another one");
  w.getSelection().removeAllRanges(); d.dispatchEvent(new w.Event("selectionchange")); await wait(30);
  check("let go, it has the new text", text() === "another text" && !!p.mark("x1"), text());
  li("x1").querySelector(".more-btn").click(); await p.change("x1", "a third");
  check("its menu is open: it waits", !$("msg-menu").hidden && text() === "another text");
  p.key("Escape"); await wait(30);
  check("closed, it has the new text, and the keyboard is on its button", $("msg-menu").hidden && text() === "a third" && d.activeElement === li("x1").querySelector(".more-btn"), text());
  li("x1").querySelector(".react-btn").click(); await p.change("x1", "a fourth"); const open = text(); p.key("Escape"); await wait(30);
  check("the same with the emoji to pick from", open === "a third" && text() === "a fourth", [open, text()]);
  const on = li("x1").querySelector(".text"); on.dispatchEvent(new w.Event("pointerdown", { bubbles: true })); await p.change("x1", "a fifth"); const down = text();
  on.dispatchEvent(new w.Event("pointerup", { bubbles: true })); await wait(30);
  check("and while it is pressed", down === "a fourth" && text() === "a fifth", [down, text()]);
}
done();
