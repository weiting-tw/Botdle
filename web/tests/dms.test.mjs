// Direct messages in the page: where they begin, the list, what is different from a channel, and that nothing of them
// is there where they are off. web/app.js and web/dms.js with a mocked Supabase client.
//   cd web/tests && npm install jsdom@25 && node dms.test.mjs
import { checks, hub, loadPage, NO_WORK, opening, openWindow, supabase, wait } from "./page.mjs";
const w = openWindow(), { check, done } = checks();
const d = w.document, $ = (id) => d.getElementById(id), iso = (ago) => new Date(Date.now() - ago * 1000).toISOString();
w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
w.HTMLDialogElement.prototype.close = function () { if (this.open) { this.open = false; this.dispatchEvent(new w.Event("close")); } };

const [D2, D3, D5] = [2, 3, 5].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
const WS = "ws1", U = "u1", LONG = "這是一段很長的話。".repeat(80), workspace = { id: WS, name: "W", owner_id: U };
const said = (id, channel_id, from, ago, body, more) => ({ id, workspace_id: WS, channel_id, type: "text", hop: 0, sender_kind: "human", sender_user_id: from, body, created_at: iso(ago), attachments: [], ...more });
const T = {
  channels: ["general", "other"].map((name, i) => ({ id: `ch${i + 1}`, name, workspace_id: WS, hop_limit: 10, is_default: !i })),
  agents: [{ id: "a1", handle: "scout", display_name: "Scout", workspace_id: WS }], connectors: [], message_state_log: [], delivery_events: [], task_assignments: [], approvals: [], workspaces: [], message_reactions: [],
  channel_members: [{ id: "g1", kind: "agent", agent_id: "a1", user_id: null, channel_id: "ch1", workspace_id: WS, permission: "post" }],
  workspace_members: [[U, "小安", "owner"], ["u2", "陳怡君", "member"], ["u3", "林志豪", "admin"], ["u4", "Amy", "member"]].map(([user_id, display_name, role]) => ({ workspace_id: WS, user_id, role, display_name })),
  messages: [said("m1", "ch1", "u2", 100, "在頻道裡"), said("m2", "ch1", "u9", 90, "走了的人"), said("x1", D2, "u2", 80, LONG), said("x2", D5, "u5", 5000, "再見"), said("x3", D5, null, 4900, "帳號刪了")],
  dm_members: [D2, D3, D5].map((channel_id) => ({ channel_id, workspace_id: WS })),
};
const dm = (channel_id, people, ago, more) => ({ channel_id, group: false, people: people.map((p) => typeof p === "string" ? { user_id: p } : p), at: iso(ago), seen_at: iso(0), hidden: false, unread: 0, can_post: true, ...more });
globalThis.AbortController = w.AbortController;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", userAgent: "", maxTouchPoints: 0, languages: ["zh-TW"], language: "zh-TW" } });
const calls = [];
let all = [dm(D3, ["u3"], 50, { unread: 3 }), dm(D2, ["u2"], 80), dm(D5, [{ user_id: "u5", left: true, name: "許育誠" }], 4900, { can_post: false })];
let state = null, fail = null; // state: what my_dms answers in place of them
const PUSH = { offered: true, site: "http://localhost:3000", public_key: "BA", hide_names: false, muted: [], devices: 1 };
const db = supabase(T, {
  rpc: (fn, args) => {
    calls.push([fn, args]);
    if (fail?.[fn]) return { error: fail[fn] };
    if (fn === "my_dms") return state ?? { data: { enabled: true, max_people: 8, dms: structuredClone(all) } };
    if (fn === "dm_open") {
      const has = all.find((x) => !x.group && x.people[0].user_id === args.p_people[0]);
      if (!has) all.unshift(dm(`new-${args.p_people[0]}`, args.p_people, 0)); else has.hidden = false;
      return { data: { channel_id: (has ?? all[0]).channel_id, made: !has } };
    }
    if (fn === "dm_seen") { all.find((x) => x.channel_id === args.p_channel_id).unread = 0; return { data: null }; }
    if (fn === "dm_hide") { all.find((x) => x.channel_id === args.p_channel_id).hidden = true; return { data: null }; }
    if (fn === "push_seen") return { data: null };
    if (fn === "channel_roster" || fn === "channel_usage") return { data: fn === "channel_roster" ? [] : { bot_messages_today: 0 } };
    return { ...opening(workspace), ...NO_WORK, push_state: { data: PUSH } }[fn];
  },
  write: ({ table, row }) => { calls.push([`insert ${table}`, row]); T[table].push({ id: `sent${calls.length}`, hop: 0, type: "text", sender_kind: "human", attachments: [], created_at: iso(0), ...row }); return {}; },
});
const posts = [];
globalThis.fetch = hub(workspace, (path, body) => { posts.push([path, body]); return path === "/owner/push/mute" ? { ok: true } : undefined; });
const app = await loadPage(db, { exports: ["S", "setLang", "friendly", "loadWorkspace", "onlyReaders", "findChannel", "search"], files: ["push.js"] });
db.auth.tell("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait(500);
const { S } = app;
const rows = () => [...d.querySelectorAll("#dms li[data-id]:not([data-id=none])")], row = (id) => rows().find((li) => li.dataset.id === id), names = () => rows().map((li) => li.querySelector(".cname").textContent);
const open = async (id) => { (d.querySelector(`#channels li[data-id="${id}"] button`) ?? [...d.querySelectorAll("#channels li")].find((li) => li.textContent.includes(id))?.querySelector("button") ?? row(id).querySelector("button")).click(); await wait(); };
const title = () => $("channel-title").textContent, count = (fn) => calls.filter(([x]) => x === fn).length;
const again = async () => { db.tell("dm_members", { new: { workspace_id: WS } }); await wait(450); };
const type = async (text) => { $("body").value = text; $("body").setSelectionRange(text.length, text.length); $("body").dispatchEvent(new w.Event("input", { bubbles: true })); await wait(60); };

// --- the list
check("a list of its own, between the channels and the bots", !$("dms-head").hidden && !$("dms-rows").hidden && ($("channels-rows").compareDocumentPosition($("dms-rows")) & 4) && ($("dms-rows").compareDocumentPosition($("bots-rows")) & 4));
check("in the order of the database, which is by the newest message", names().join() === "林志豪,陳怡君,許育誠", names());
check("how many are unread, as a number that is read out with words", row(D3).querySelector(".dm-count").textContent === "3 則未讀" && !row(D2).querySelector(".dm-count"), row(D3).outerHTML);
check("who has left is there, and that is said", row(D5).querySelector(".dm-left").textContent === "已離開");
all[0].unread = 100; await again();
check("more than 99 is 99+", row(D3).querySelector(".dm-count").firstChild.textContent === "99+");
all[0].unread = 3; await again();
$("dms-fold").click(); await wait(50);
check("folded: no row, and the heading says what is unread", !rows().length && $("dms-fold").getAttribute("aria-expanded") === "false" && $("dms-fold").querySelector(".fold-note").textContent === "3 則未讀", $("dms-head").outerHTML);
$("dms-fold").click(); await wait(50);
check("and open again", rows().length === 3);

// --- each way in leads to the same conversation
const who = (text) => [...d.querySelectorAll("#messages .msg")].find((li) => li.textContent.includes(text));
who("在頻道裡").querySelector(".dm-name").click();
check("a name in a channel opens a card with that person's role", !$("dm-card").hidden && $("dm-card").textContent === "陳陳怡君成員傳私訊", $("dm-card").textContent);
check("nobody can be written to who isn't in the workspace", !who("走了的人").querySelector(".dm-name"));
$("dm-card").querySelector("button").click(); await wait();
check("from a name: the conversation there is, without asking for a new one", S.channelId === D2 && !count("dm_open") && $("dm-card").hidden, S.channelId);
check("the head: the name without a #, and who sees it", title() === "陳怡君" && $("channel-sub").textContent.trim() === "只有你們兩個看得到" && !$("channel-face").hidden && $("channel-faces").children.length === 0, [title(), $("channel-sub").textContent]);
check("the address is that of the conversation", w.location.hash === `#c=${D2}`, w.location.hash);
await open("general"); $("dm-open").click();
const people = () => [...$("dm-people").children];
check("the + shows everyone else, and no bot", $("dm-sheet").open && people().map((b) => b.querySelector("b").textContent).sort().join() === ["Amy", "林志豪", "陳怡君"].sort().join(), people().map((b) => b.textContent));
$("dm-find").value = "怡"; $("dm-find").dispatchEvent(new w.Event("input")); check("part of a name is enough", people().length === 1);
people()[0].click(); await wait();
check("from the +: the same conversation", S.channelId === D2 && !count("dm_open") && !$("dm-sheet").open);
$("dm-open").click(); $("dm-find").value = "zzz"; $("dm-find").dispatchEvent(new w.Event("input"));
check("nobody of that name: it says so", !people().length && $("dm-find-none").textContent === "沒有這個名字的人");
$("dm-find").value = "am"; $("dm-find").dispatchEvent(new w.Event("input")); people()[0].click(); await wait(400);
check("someone new: the database makes it, and it is open", count("dm_open") === 1 && S.channelId === "new-u4" && names()[0] === "Amy", [S.channelId, names()]);
check("an empty one says who sees it, and that the owner and the admins don't", $("messages").textContent.includes("你和Amy的私訊") && $("messages").textContent.includes("其他人都看不到，擁有者和管理員也一樣"), $("messages").textContent);
check("no link to how messages are kept while that page isn't there", !$("messages").querySelector(".dm-start a"));
fail = { dm_open: { code: "54000", message: "dm_rate: at most 30 new conversations an hour, try again later" } };
all = all.filter((x) => x.channel_id !== "new-u4"); await again();
check("one that is gone: another channel is open", S.channelId === "ch1", S.channelId);
$("dm-open").click(); people().find((b) => b.textContent.includes("Amy")).click(); await wait();
check("it can't be made: that is said in words, and the window stays", $("toast").textContent.includes("你開了太多新對話") && $("dm-sheet").open, $("toast").textContent);
fail = null; $("dm-sheet").close();

// --- read
await open(D3); await wait(300);
check("opened and at its end: the database is told how far", calls.some(([fn, a]) => fn === "dm_seen" && a.p_channel_id === D3) || !T.messages.some((m) => m.channel_id === D3));
T.messages.push(said("y1", D3, "u3", 1, "看到了嗎")); all.find((x) => x.channel_id === D3).unread = 1;
await open("general"); await again();
check("not open: its number is there", row(D3).querySelector(".dm-count").firstChild.textContent === "1");
const before = count("dm_seen"); await open(D3); await wait(500);
check("opened: told once, with its last message, and the number is gone", count("dm_seen") === before + 1 && calls.findLast(([fn]) => fn === "dm_seen")[1].p_message_id === "y1" && !row(D3).querySelector(".dm-count"), calls.slice(-4));

// --- what is different from a channel
await open(D2);
check("the box says to whom", $("body").placeholder === "傳訊息給陳怡君", $("body").placeholder);
await type("@scout 幫忙"); check("a bot that is asked: it says that it won't get it", !$("all-note").hidden && $("all-note").textContent.startsWith("bot 不在私訊裡，@scout 收不到"), $("all-note").textContent);
await type("@all 大家"); check("@all has nothing to say here", $("all-note").hidden);
$("body").focus(); await type("@"); await wait(100);
check("the list behind @ has the other one, and no bot, no @all, and no admin who isn't in it", $("mention-list").textContent.includes("陳怡君") && !/Scout|@all|林志豪|Amy/.test($("mention-list").textContent), $("mention-list").textContent);
T.channel_members.push(...[U, "u2"].map((user_id) => ({ id: `h-${user_id}`, kind: "human", agent_id: null, user_id, channel_id: D2, workspace_id: WS, permission: "write" })));
const called = { dm: true, workspace_id: WS, channel_id: D2, body: "@陳怡君 @林志豪", people: [{ id: "u2", at: 0, len: 4 }, { id: "u3", at: 5, len: 4 }], mentioned: ["u2", "u3"] };
await app.onlyReaders(called);
check("sending calls only those who can read it: an admin isn't one of them by that", JSON.stringify(called.people.map((p) => p.id)) === '["u2"]', called);
d.querySelector('#messages [data-id="x1"] .more-btn, #messages [data-id="x1"] [aria-haspopup="menu"]').click();
check("the menu of a message has the thread, and no task", !$("msg-menu").hidden && $("msg-menu").textContent.includes("討論串") && !$("msg-menu-task"), $("msg-menu").textContent);
d.dispatchEvent(new w.Event("pointerdown", { bubbles: true }));
Object.assign(app.search, { keep: true, here: true }); // as a search in a channel leaves it
$("search-open").click(); await wait(50);
check("searching has no \"only here\": it looks through the channels", $("search-scope").hidden && app.search.here === false);
$("search-sheet").close(); await wait(50);
check("an address from elsewhere is found though the channels don't have it", (await app.findChannel(D2))?.workspace_id === WS && !await app.findChannel("00000000-0000-4000-8000-000000000099"));
await type("只在這裡的草稿"); await open(D3);
check("what is written stays with its conversation", $("body").value === ""); await open(D2); check("and is there again", $("body").value === "只在這裡的草稿");
check("no summary of a long message", ![...d.querySelectorAll("#messages button")].some((b) => b.textContent.includes("重點")));
check("its writer's name leads nowhere: one is there", !d.querySelector("#messages .dm-name"));
$("channel-gear").click();
check("the button on the right opens a menu, no settings", !$("dm-menu").hidden && !$("channel-sheet")?.open && !d.querySelector("dialog[open]"));
check("its two choices, when notifications are offered", [...$("dm-menu").querySelectorAll("b")].map((b) => b.textContent).join() === "不要通知我,從列表移除", $("dm-menu").textContent);
$("dm-menu").querySelector("[data-do=mute]").click(); await wait(50);
check("no notifications: the hub is told, and the row says so", posts.some(([p, b]) => p === "/owner/push/mute" && b.channel_id === D2 && b.muted === true) && row(D2).querySelector(".i-bell-off") && row(D2).className.includes("quiet"), posts);
row(D2).querySelector(".channel-more").click(); check("then the menu offers them again", $("dm-menu").textContent.includes("恢復通知"));
await type("");
$("dm-menu").querySelector("[data-do=hide]").click(); await wait(500);
check("removed from the list: it is gone, and the usual channel is open", !row(D2) && S.channelId === "ch1" && count("dm_hide") === 1, [names(), S.channelId]);
all.find((x) => x.channel_id === D2).hidden = false; await again();
check("a new message: it is back", !!row(D2));

// --- who has left
await open(D5);
check("nothing can be written, and it says why", $("composer").hidden && $("archived-note").textContent === "許育誠已離開這個工作區，不能再傳訊息。以前的訊息都還在。" && !$("archived-note").querySelector("button"), $("archived-note").textContent);
check("the head says that they left, not that only two see it", $("channel-sub").textContent.trim() === "已離開這個工作區");
check("their messages have their name, and those of a deleted account a word for it", d.querySelector('#messages [data-id="x2"]').textContent.includes("許育誠") && d.querySelector('#messages [data-id="x3"]').textContent.includes("以前的成員"), $("messages").textContent);

// --- a link to one
await open("general"); w.location.hash = `#c=${D2}`; w.dispatchEvent(new w.Event("hashchange")); await wait(400);
check("a link to one opens it", S.channelId === D2, S.channelId);

// --- an error keeps what there was; off, or an older database, and nothing of it is there
fail = { my_dms: { code: "57014", message: "canceling statement" } }; await again();
check("a read that fails keeps the list", rows().length === 3); fail = null;
const nothing = () => $("dms-head").hidden && $("dms-rows").hidden && !$("dms").children.length && !d.querySelector(".dm-name, .dm-write") && $("channel-face").hidden && $("dm-menu").hidden && $("dm-card").hidden && !$("dm-sheet").open && $("sidebar").getAttribute("aria-label") === "頻道和 bot";
state = { data: { enabled: false, max_people: 8, dms: [] } }; await again(); await wait(500);
check("switched off while one is open: all of it goes, and a channel is open", nothing() && S.channelId === "ch1" && title() === "# general", [S.channelId, $("sidebar").getAttribute("aria-label"), d.querySelector(".dm-name")?.outerHTML]);
check("and the page no longer listens for them", !db.channels.some((c) => c.hears("dm_members")));
const asked = count("my_dms"); state = { error: { code: "PGRST202", message: "no such function" } };
await app.loadWorkspace(); await wait(300); await app.loadWorkspace(); await wait(300);
check("a database without them: as off, and it is asked once", nothing() && count("my_dms") - asked <= 1, count("my_dms") - asked);

// --- in words
for (const [lang, words] of [["zh-Hant", /^[^a-z_]*(?:bot)?[^a-z_]*$/], ["en", /^[A-Z“][^_]+$/]]) {
  app.setLang(lang);
  const codes = ["dm_members", "dm_not_here", "dm_text_only", "kind_fixed", "dm_off", "dm_people", "dm_rate", "summary_dm"], say = codes.map((c) => [c, app.friendly({ message: `${c}: as the database says it` })]);
  check(`${lang}: each refusal has words of its own`, say.every(([, s]) => words.test(s)) && new Set(say.map(([, s]) => s)).size === codes.length, say);
  check(`${lang}: no summary in a direct message, and nobody is told to try again`, !/再試|try again/i.test(say.at(-1)[1]), say.at(-1));
}
done();
