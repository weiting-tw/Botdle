// How far a bot is with a message, read from the log of that message (message_state_log). Every place of the page that
// tells it reads the log here. rows: what the log has, in its order; a row without a computer is a note of the hub itself.
//
// progress() is the one reading. Three places ask for something else than its `state`, each on purpose, and have a
// function of their own below that says what is different: atWork, taskStep and lastState.
export const STEPS = ["dispatched", "delivered", "accepted", "processing", "replied"];
const TAKEN = ["delivered", "accepted", "processing"];

// Whose row it is: the bot of the computer, or the one it names. noted: the other way round.
const ofComputer = (l, connectors) => connectors.find((c) => c.id === l.connector_id)?.agent_id;
export const botOf = (l, connectors) => ofComputer(l, connectors) ?? l.detail?.agent_id;
export const notedBot = (l, connectors) => l.detail?.agent_id ?? ofComputer(l, connectors);

// One message on one computer.
//   state     "replied", "failed", "timeout", "work" (it has the message) or "wait" (it hasn't got it yet).
//             Once it is "failed" or "timeout", only an answer takes that back; work that begins again does not.
//             A failure or a time-out after the answer counts as well.
//   step      the furthest of STEPS, whatever went wrong; null without any
//   reached   each state but a failure, with the first row that says so
//   ended     the failure or time-out that counts, or null
//   failed, timeout: whether there ever was one
//   took      the latest row that says it has the message
//   resent    how often the message went out again because nothing came back
export function progress(rows) {
  const reached = new Map(), had = new Set();
  let ended = null, took = null, resent = 0;
  for (const l of rows) {
    had.add(l.state);
    if (l.state === "failed" || l.state === "timeout") ended = l;
    else {
      if (l.state === "replied") ended = null; // it came after the time-out
      if (!reached.has(l.state)) reached.set(l.state, l);
    }
    if (TAKEN.includes(l.state)) took = l;
    if (l.reason_code === "lease_expired") resent++;
  }
  const step = STEPS.findLast((s) => reached.has(s)) ?? null;
  const state = ended ? ended.state : step === "replied" ? "replied" : TAKEN.includes(step) ? "work" : "wait";
  return { state, step, reached, ended, failed: had.has("failed"), timeout: had.has("timeout"), took, resent };
}
function groups(rows, keyOf) {
  const by = new Map();
  for (const l of rows) { const key = keyOf(l); by.set(key, [...by.get(key) ?? [], l]); }
  return [...by.values()];
}

// The moving dots: the latest row of each message that a computer is at work on, the one that took its message first at
// the front. rows: of several messages. What waits is no row here, or the order would be that of asking.
export const atWork = (rows) => groups(rows.filter((l) => TAKEN.includes(l.state) || ["replied", "failed", "timeout"].includes(l.state)), (l) => `${l.message_id}|${l.connector_id}`)
  .map(progress).filter((p) => p.state === "work").map((p) => p.took);

// The pill of a task, for one bot on all its computers: the one that got furthest counts. Different from `state`:
// an answer stays one whatever fails after it, a failure goes before a time-out whichever came last, and a message
// that only arrived at the computer still waits: for a task, work begins when the bot accepts it.
export function taskStep(rows) {
  const each = groups(rows, (l) => l.connector_id).map(progress).map(({ step, failed, timeout }) => step === "replied" ? "replied" : failed ? "failed" : timeout ? "timeout"
    : step === "processing" || step === "accepted" ? "working" : "waiting");
  return ["replied", "working", "waiting", "failed", "timeout"].find((s) => each.includes(s)) ?? "waiting";
}

// The steps for a new member: what was noted last, on whichever computer. So a failure is over once anything comes after it.
export const lastState = (rows) => rows.at(-1)?.state;
