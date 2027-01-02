// What the live connection tells while a channel or a thread is read, just before it is, and while something else is opened:
// nothing of it is lost, nothing is there twice, and nothing moves. As in reads.test.mjs both are checked with the same words,
// and where they differ, the check says which one it is about. What is put in place without a read is in incremental.test.mjs.
//   cd web/tests && npm install jsdom@25 && node reads-live.test.mjs
import { afterAWhile, both, check, done, id, LOBBY, NEXT, ONE, page, ROOT, ROW, sealed, settled, TWO, U, unsealing, waiting } from "./reads-page.mjs";
const row = (P) => P.$("messages").querySelector(`[data-id="${ROOT}"] .thread-row`)?.textContent ?? "";
const sorted = (P) => P.T.messages.filter((m) => m.channel_id === ONE && m.thread_root_id === (P.threaded ? ROOT : null)).sort((a, b) => (a.created_at + a.id < b.created_at + b.id ? -1 : 1)).map((m) => m.id).join();
const times = (list, x) => list.filter((y) => y === x).length;
// The first answer that is waited for is that with the messages, the second one that with the rest.
const POINTS = [["its messages", (P) => P.messages], ["the rest", (P) => P.rest]];

// ---------------------------------------------------------------------------
// while it is read
// ---------------------------------------------------------------------------
// By the page itself, as after every event that it can't put in place, or only this one, as when it is pressed again. How
// often the place is read once more: what comes while the page reads waits for the next read of everything. An answer in the
// open thread has the thread read at once besides, and a read of the thread alone holds up nothing.
const READS = { channel: { all: [1, 1, 1], one: [1, 1, 1] }, thread: { all: [2, 1, 1], one: [1, 1, 0] } };
await both(async (where) => {
  const P = await page(where, (P) => { P.most = P.many(40); }); await P.open(); await P.leave();
  const news = P.many(30, 100); await P.open(); await P.live();
  P.scroll(ROW * 20); const top = P.rows()[24].dataset.id, y = P.y(top), line = P.line();
  const still = () => P.y(top) === y && P.line() === line && line === news[0].id && !P.end();
  let n = 0;
  for (const [how, what] of [["all", "everything is read"], ["one", "only this is read"]]) for (const [point, which] of POINTS) {
    const say = `${where}: ${what}, and waits for ${point}`, reads = READS[where][how];
    const during = async (tell) => {
      const slow = P.hold(which(P)), one = how === "all" ? P.readNow() : P.again(); await slow.came(); slow.stop();
      const from = P.asked.length, sounds = P.sounds ?? 0, it = tell(); await settled();
      const inPlace = still(); slow.open(); await one; await settled(); P.redraw();
      return { it, again: P.readings(from), sounds: (P.sounds ?? 0) - sounds, inPlace: inPlace && still() };
    };
    n += 1;
    // At the time of one that is there, once before it and once after it.
    const a = await during(() => P.comes(120, `new ${n}.`, { id: id(n % 2 ? 50 + n : 900 + n) }));
    check(`${say}: a new message comes: it is there once, where it belongs`, P.ids().join() === sorted(P) && times(P.ids(), a.it.id) === 1 && P.li(a.it).textContent.includes(`new ${n}.`), P.ids());
    check(`${say}: it is told of once`, a.sounds === 1 && P.arrived().includes(`new ${n}.`), [a.sounds, P.arrived()]);
    const b = await during(() => P.step(news[n], "processing"));
    check(`${say}: how far one is: it is there once, in its turn`, times(P.pane().log.map((x) => x.id), b.it.id) === 1 && P.pane().log.at(-1).id === b.it.id && P.li(news[n]).querySelector(".eyes, .chain"), P.pane().log);
    const c = await during(() => P.waitsFor(news[n]));
    check(`${say}: what waits for a bot: it is there once`, times(P.S.deliveries.map((x) => x.id), c.it.id) === 1, P.S.deliveries);
    P.T.delivery_events = P.T.delivery_events.filter((x) => x !== c.it);
    const d = await during(() => P.tell("delivery_events", { ...c.it, state: "acked" }, "UPDATE"));
    check(`${say}: and it is gone when the bot has it`, !P.S.deliveries.some((x) => x.id === c.it.id), P.S.deliveries);
    check(`${say}: those two make no sound`, !b.sounds && !c.sounds && !d.sounds, [b.sounds, c.sounds, d.sounds]);
    check(`${say}: it is read again ${reads.join(", ")} times for them`, [a, b, c, d].map((x) => x.again).join() === [...reads, reads[2]].join(), [a, b, c, d].map((x) => x.again));
    check(`${say}: further up, what is read and the line over what was new stay where they are`, [a, b, c, d].every((x) => x.inPlace), [y, P.y(top), P.line(), line]);
  }
});

// Several that come during one read are one more read.
await both(async (where) => {
  const P = await page(where); P.say(10, "there"); await P.open(); await P.live();
  const slow = P.hold(P.rest), one = P.readNow(); await slow.came(); slow.stop();
  const from = P.asked.length, all = [P.comes(13, "third"), P.comes(11, "first"), P.comes(12, "second")]; P.step(all[1]); P.waitsFor(all[0]); await settled();
  slow.open(); await one; await settled(); P.redraw();
  check(`${where}: several come while it is read: all of them are there, in their order, and how far they are`, P.ids().join() === sorted(P) && P.S.deliveries.length === 1 && P.pane().log.length === 1 && P.li(all[1]).querySelector(".eyes, .chain"), P.ids());
  check(`${where}: together they cost no more than one`, P.readings(from) === READS[where].all[0], P.readings(from));
  const then = P.asked.length; await settled(); check(`${where}: and after that nothing is read`, P.asked.length === then);
});
// At the newest one, those that come meanwhile are followed.
await both(async (where) => {
  const P = await page(where, (P) => { P.many(40); }); await P.open(); await P.live(); const before = P.end();
  const slow = P.hold(P.messages), one = P.readNow(); await slow.came(); slow.stop(); const m = P.comes(100, "the newest"); await settled(); slow.open(); await one; await settled();
  check(`${where}: at the newest one, what comes while it is read is followed, and gets no line`, before && P.end() && P.ids().at(-1) === m.id && P.line() === null, [P.end(), P.line()]);
});
{ // The thread is opened in a channel whose live connection is there already. A channel gets its own only once it is read.
  for (const [point, which] of POINTS) {
    const P = await page("thread"), m = P.say(10, "there"); await P.live();
    const slow = P.hold(which(P)), opens = P.open(); await slow.came(); slow.stop();
    const late = P.comes(11, "just in"); P.step(late); await settled();
    const early = P.li(m) && P.li(late) && !P.pane().filling; slow.open(); await opens; await settled(); P.redraw();
    check(`thread: opened for the first time, and waits for ${point}: an answer comes: both are there without waiting longer, each once`, early && P.ids().join() === [m.id, late.id].join() && P.pane().log.length === 1, [!!early, P.ids()]);
    check(`thread: and waits for ${point}: that answer makes no sound, and the row in the channel counts it`, !P.sounds && row(P).startsWith("2 replies"), [P.sounds, row(P)]);
  }
}

// ---------------------------------------------------------------------------
// just before a read begins
// ---------------------------------------------------------------------------
// What came is being read when the read of everything begins: in the channel the text of that message, in a thread the thread.
await both(async (where) => {
  for (const during of [true, false]) {
    const P = await page(where, (P) => { P.many(5); }); await P.open(); await P.live();
    const text = P.hold(where === "channel" ? (a) => a.table === "messages" && a.by.id?.in : P.messages), m = P.comes(20, "just before"); await text.came(); text.stop();
    const from = P.asked.length, rest = P.hold(P.rest), one = P.readNow(); await rest.came(); rest.stop();
    const go = [rest, text]; if (during) go.reverse();
    go[0].open(); await settled(); go[1].open(); await one; await settled(); P.redraw();
    const say = `${where}: one came just before a read, and its answer comes ${during ? "during" : "after"} it`, reads = P.readings(from);
    check(`${say}: it is there once, at its place`, P.ids().join() === sorted(P) && P.li(m), P.ids());
    check(`${say}: it is told of once`, P.sounds === 1 && P.arrived().includes("just before"), [P.sounds, P.arrived()]);
    check(`${say}: ${where === "channel" && during ? "one more read, as that one may have begun before it" : "no other read"}`, reads === (where === "channel" && during ? 2 : 1), reads);
  }
});

// ---------------------------------------------------------------------------
// left before it is put in place
// ---------------------------------------------------------------------------
await both(async (where) => {
  for (const late of [false, true]) {
    const P = await page(where), old = P.say(10, "there"); await P.open(); await P.live();
    const own = (a) => a.table === "messages" && a.by.id?.in, gate = late && P.hold(where === "channel" ? own : P.messages);
    const from = P.asked.length, rpcs = P.rpcs.length, m = P.comes(11, "behind", { mentioned_people: [{ id: U }] }); P.step(old); P.waitsFor(m);
    if (late) { await gate.came(); gate.stop(); }
    await P.openChannel(TWO); gate?.open?.(); await settled(); P.redraw();
    const say = `${where}: another channel is opened ${late ? "while what came is read" : "before what came is read"}`;
    check(`${say}: none of it is there`, P.S.shown === TWO && P.$("messages").querySelectorAll("li[data-id]").length === 1 && !P.$("messages").textContent.includes("behind") && P.S.messages.every((x) => x.channel_id === TWO) && !P.S.log.length && !P.S.quoted.size && !P.S.threads.size, P.$("messages").textContent);
    check(`${say}: nothing is told of it`, !P.sounds && !P.$("arrived").textContent, [P.sounds, P.$("arrived").textContent]);
    if (!late) check(`${say}: and it is not read`, !P.asked.slice(from).some((a) => own(a) || P.messages(a)) && !P.rpcs.slice(rpcs).some(([, x]) => x?.p_root_ids?.join() === ROOT), [P.asked.slice(from).map((a) => a.table), P.rpcs.slice(rpcs)]);
    await P.openChannel(ONE); if (P.threaded) await P.open(); P.redraw();
    check(`${say}: back there, it is there once`, P.ids().join() === sorted(P) && P.pane().log.length === 1, P.ids());
  }
});
for (const [what, go] of [["it is closed", (P) => P.closeThread()], ["another one is opened", (P) => P.openThread(NEXT)]]) {
  const open = (P) => [...P.panes].find((p) => p.thread), P = await page("thread"); P.say(10, "there"); await P.open(); await P.live();
  let from = P.asked.length; P.comes(11, "behind", { mentioned_people: [{ id: U }] }); await go(P); await settled(); P.redraw();
  const all = () => `${open(P)?.$("messages").textContent ?? ""}${P.$("messages").textContent}`;
  check(`thread: an answer comes, and ${what} at once: only the number under its message changes`, row(P).startsWith("2 replies") && !all().includes("behind") && P.readings(from) === 0, [row(P), P.readings(from)]);
  check(`thread: ${what} at once: it called them, and is told of once as in one that is not open`, P.sounds === 1 && (open(P) ?? P.S).$("arrived").textContent === "New reply in a thread", P.sounds);
  if (open(P)) P.closeThread(); await P.open();
  check(`thread: ${what} at once: opened again, it is there once`, P.ids().join() === sorted(P) && P.list().textContent.split("behind").length === 2, P.ids());
  for (const [point, which] of POINTS) {
    const slow = P.hold(which(P)), m = P.comes(12, `late ${point}`); await slow.came(); slow.stop(); await go(P);
    const is = [open(P)?.messages.length, open(P)?.log.length, P.S.messages.length].join(); slow.open(); await settled(); P.redraw();
    check(`thread: an answer comes, and ${what} while it is read, at ${point}: none of it is there`, [open(P)?.messages.length, open(P)?.log.length, P.S.messages.length].join() === is && !all().includes(m.body) && P.$("stale-note").hidden, all());
    await P.readNow(); await settled();
    check(`thread: ${what} while it is read, at ${point}: the next read has the number`, row(P).startsWith(`${P.T.messages.filter((x) => x.thread_root_id === ROOT).length} replies`), row(P));
    if (open(P)) P.closeThread(); await P.open();
  }
}

// ---------------------------------------------------------------------------
// in a thread that isn't open
// ---------------------------------------------------------------------------
for (const other of [false, true]) { // other: another thread is open meanwhile
  const P = await page("channel", (P) => { P.many(30); P.say(50, "an answer", { thread_root_id: ROOT }); }); await P.open(); if (other) await P.openThread(NEXT); await P.live();
  P.scroll(ROW * 3);
  const say = `channel: an answer comes in a thread that isn't open${other ? ", and another one is" : ""}`, inside = [...P.panes].find((p) => p.thread), rows = P.rows(), y = P.y(rows[9].dataset.id), before = row(P), { messages, log } = P.S, asked = P.asked.length, rpcs = P.rpcs.length, had = inside?.$("messages").textContent;
  const m = P.comes(60, "further on", { thread_root_id: ROOT }); await settled();
  check(`${say}: the number under its message changes, and nothing else`, before.startsWith("1 reply") && row(P).startsWith("2 replies") && P.S.messages === messages && P.S.log === log && P.rows().every((li, i) => li === rows[i] || li.dataset.id === ROOT) && P.y(rows[9].dataset.id) === y && inside?.$("messages").textContent === had, [before, row(P)]);
  check(`${say}: only that number is asked for, and whether it calls them`, P.rpcs.slice(rpcs).map(([fn, x]) => `${fn} ${x.p_root_ids}`).join() === `channel_threads ${ROOT}` && P.asked.slice(asked).every((a) => a.table === "messages" && (a.by.id || a.by.thread_root_id).in.join() === ROOT && a.by.sender_user_id.eq === U), [P.rpcs.slice(rpcs), P.asked.slice(asked).map((a) => [a.table, a.by])]);
  check(`${say}: it calls nobody, so nothing is told`, !P.sounds && !P.S.$("arrived").textContent, P.sounds);
  const now = P.asked.length, calls = P.rpcs.length; P.step(m); await settled();
  check(`${say}: how far that one is: nothing is read, and nothing shows`, P.asked.length === now && P.rpcs.length === calls && P.S.log === log, P.asked.slice(now).map((a) => a.table));
  P.waitsFor(m); await settled();
  check(`${say}: what waits for a bot there is known without a read`, P.asked.length === now && P.S.deliveries.length === 1, P.S.deliveries);
}
{ // While what it is about is asked for, another channel is opened.
  for (const [what, which] of [["its number", (a) => a.table === "channel_threads"], ["whom it calls", (a) => a.table === "messages" && a.columns === "thread_root_id"]]) {
    const P = await page("channel"); await P.open(); await P.live();
    const gate = P.hold(which); P.comes(60, "behind", { thread_root_id: ROOT, mentioned_people: [{ id: U }] }); await gate.came(); gate.stop();
    await P.openChannel(TWO); const is = await P.all(); gate.open(); await settled();
    check(`channel: an answer comes in a thread that isn't open, and another channel is opened while ${what} is asked for: nothing changes there, and nothing is told`, await P.all() === is && !P.S.threads.size && !P.sounds && !P.$("arrived").textContent, [P.sounds, [...P.S.threads]]);
  }
}

// ---------------------------------------------------------------------------
// in the open thread, while nothing is read
// ---------------------------------------------------------------------------
{
  const P = await page("thread"); await P.open(); await P.live();
  const all = () => P.asked.filter((a) => a.table === "channel_members").length, from = P.asked.length, reads = all();
  const m = P.comes(10, "an answer"); await settled();
  check("thread: an answer comes in the open one: it is there, told of once, and only the thread is read, once", P.ids().join() === m.id && P.sounds === 1 && P.arrived().includes("an answer") && P.readings(from) === 1 && all() === reads && row(P).startsWith("1 reply"), [P.readings(from), P.sounds, row(P)]);
  const step = P.step(m); await settled();
  check("thread: how far it is: the thread is read once more, and nothing else", P.pane().log.map((x) => x.id).join() === String(step.id) && P.li(m).querySelector(".eyes, .chain") && !P.S.log.length && P.readings(from) === 2 && all() === reads, [P.readings(from), all() - reads]);
  P.waitsFor(m); await settled();
  check("thread: what waits for a bot is known without a read", P.pane().deliveries.length === 1 && P.readings(from) === 2 && all() === reads, [P.pane().deliveries, P.readings(from)]);
  // It can't be read: the page reads everything at once, and the thread with it.
  let fails = 1; P.fails((a) => P.messages(a) && fails-- > 0);
  const late = P.comes(11, "the first read fails"); await settled(); P.redraw();
  check("thread: an answer that can't be read at once comes with the read of everything right after it, and is told of once", P.ids().join() === [m.id, late.id].join() && P.sounds === 2 && all() === reads + 1 && !P.pane().stale, [P.ids(), P.sounds, all() - reads]);
  const then = P.asked.length, held = waiting(); await afterAWhile();
  check("thread: 15 seconds later nothing of it is read or told again", held === 1 && P.sounds === 2 && P.asked.length === then && !waiting(), [held, P.sounds, P.asked.length - then]);
}

// ---------------------------------------------------------------------------
// in a 🔒 channel
// ---------------------------------------------------------------------------
{
  const P = await sealed(), old = P.say(10, "there"); await P.open(); await P.live();
  let texts = P.hold(unsealing), from = P.asked.length; const m = P.comes(11, "the words"); await texts.came(); P.redraw();
  const early = P.li(m) || P.sounds; texts.open(); await settled();
  check("🔒 channel: a new message is there and told of once its text is open, not before", !early && P.li(m)?.textContent.includes("the words") && P.arrived().includes("the words") && P.sounds === 1 && P.readings(from) === 0, [P.li(m)?.textContent, P.arrived(), P.sounds, P.readings(from)]);
  P.step(m); P.waitsFor(m); await settled();
  check("🔒 channel: how far it is, and what waits for a bot, need no read", P.S.log.length === 1 && P.S.deliveries.length === 1 && P.readings(from) === 0, P.readings(from));
  let fails = 1; P.fails((a) => unsealing(a) && fails-- > 0); const late = P.comes(12, "the first try fails"); await settled();
  check("🔒 channel: its text can't be opened at once: everything is read, and it is there and told of once", P.li(late)?.textContent.includes("the first try fails") && P.ids().join() === sorted(P) && P.sounds === 2 && P.readings(from) === 1, [P.ids(), P.sounds, P.readings(from)]);
  P.fails(null); from = P.asked.length; const rpcs = P.rpcs.length; P.comes(13, "in a thread", { thread_root_id: old.id }); await settled();
  check("🔒 channel: an answer in a thread, which there are none of here: everything is read, and nothing is asked or told of it", P.readings(from) === 1 && !P.rpcs.slice(rpcs).some(([fn]) => fn === "channel_threads") && P.sounds === 2 && !P.list().textContent.includes("in a thread"), [P.readings(from), P.rpcs.slice(rpcs), P.sounds]);
  // While everything is read, at its texts.
  texts = P.hold(unsealing); const one = P.readNow(); await texts.came(); texts.stop(); from = P.asked.length;
  const next = P.comes(14, "meanwhile"); await settled(); const before = P.li(next); texts.open(); await one; await settled();
  check("🔒 channel: one that comes while the texts of a read are opened: it is there once, told of once, and it is read once more", !before && P.ids().join() === sorted(P) && P.li(next).textContent.includes("meanwhile") && P.sounds === 3 && P.readings(from) === 1, [P.ids(), P.sounds, P.readings(from)]);
  texts = P.hold(unsealing); P.comes(15, "behind"); await texts.came(); await P.openChannel(LOBBY); const is = await P.all(); texts.open(); await settled();
  check("🔒 channel: another channel is opened while a new text is opened: none of it is there, and nothing is told", await P.all() === is && !P.$("messages").textContent.includes("behind") && P.sounds === 3, [P.$("messages").textContent, P.sounds]);
}
done();
