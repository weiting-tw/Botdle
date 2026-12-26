// deno test --no-lock --allow-env supabase/functions/mcp/tasks_test.ts
// The task tools: what they ask the hub, and what a bot gets back. The rules are in the database (supabase/tests/tasks.sql),
// the whole way is in supabase/tests/http_mcp_tasks.py.
function equal(got: unknown, want: unknown, what = "") {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

const BASE = "http://supabase.test";
const ID = "11111111-1111-4111-8111-111111111111", GIVEN = "22222222-2222-4222-8222-222222222222", SOURCE = "33333333-3333-4333-8333-333333333333";
const ME = "44444444-4444-4444-8444-444444444444", OTHER = "55555555-5555-4555-8555-555555555555", ANN = "66666666-6666-4666-8666-666666666666";
type Answer = (args: any) => unknown;
let hub: Record<string, Answer> = {};
let asked: [string, any][] = [];
let deliveries: { id: number; state: string; reply_message_id?: string | null }[] | Response = [];
const refuse = (code: string, message: string) => Response.json({ code, message }, { status: 400 });

globalThis.fetch = async (input: any, init?: any) => {
  const req = new Request(input, init), url = new URL(req.url);
  if (url.pathname === "/rest/v1/delivery_events") {
    asked.push(["delivery_events", Object.fromEntries(url.searchParams)]);
    return deliveries instanceof Response ? deliveries.clone() : Response.json(deliveries);
  }
  const fn = url.pathname.replace("/rest/v1/rpc/", ""), args = await req.json();
  if (fn === "hub_bot_check") return Response.json({});
  delete args.p_token;
  asked.push([fn, args]);
  if (!hub[fn]) throw new Error(`unexpected request: ${req.method} ${req.url}`);
  const answer = hub[fn](args);
  return answer instanceof Response ? answer : Response.json(answer);
};
Deno.env.set("SUPABASE_URL", BASE);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-test");
let handler!: (req: Request) => Promise<Response>;
(Deno as any).serve = (h: typeof handler) => void (handler = h);
await import("./index.ts");

async function tool(name: string, args: Record<string, unknown> = {}) {
  asked = [];
  const res = await handler(new Request(`${BASE}/functions/v1/mcp`, {
    method: "POST", headers: { Authorization: "Bearer bdl_test", "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }));
  const { result } = await res.json();
  return result.isError ? { error: result.content[0].text as string } : result.structuredContent;
}

const task = (more: Record<string, unknown> = {}) => ({
  task_id: ID, channel_id: "c1", source_message_id: SOURCE, message_id: GIVEN, title: "Write the page", goal_id: null, state: "doing",
  agent_id: ME, agent_handle: "one", claimed_until: "2026-12-27T00:00:00Z", handed_in: null, reason: null, waiting_user_id: null, waiting_agent_id: null,
  confirm_user_id: ANN, added_by_user_id: ANN, added_by_agent_id: null, created_at: "2026-12-26T00:00:00Z", state_at: "2026-12-26T00:00:00Z", also: [], ...more,
});
const CHANNELS = { you: { handle: "one" }, channels: [{ id: "c1", name: "general", roster: [{ handle: "one", agent_id: ME }, { handle: "two", agent_id: OTHER }] }] };

Deno.test("list_tasks: names in place of ids, and why one can't be taken", async () => {
  hub = {
    hub_bot_channels: () => CHANNELS,
    hub_task_list: () => [
      task({ state: "blocked", claimed_until: null, reason: "needs the logo", waiting_agent_id: OTHER }),
      task({ state: "open", agent_id: null, agent_handle: null, claimed_until: null, claim_blocked: "bot_audience" }),
      task({ state: "open", agent_id: null, agent_handle: null, claimed_until: null, claim_blocked: null, added_by_user_id: null, added_by_agent_id: OTHER }),
    ],
  };
  const { tasks } = await tool("list_tasks");
  equal(tasks.map((t: any) => [t.task_id, t.channel, t.title, t.state, t.source_message_id]), ["blocked", "open", "open"].map((s) => [ID, "general", "Write the page", s, SOURCE]));
  equal([tasks[0].reason, tasks[0].waiting_on], ["needs the logo", { kind: "agent", agent_handle: "two" }]);
  equal([tasks[1].claim_blocked, tasks[1].added_by], ["bot_audience", { kind: "human", user_id: ANN }]);
  equal(["claim_blocked" in tasks[2], tasks[2].added_by], [false, { kind: "agent", agent_handle: "two" }]);
  await tool("list_tasks", { channel: "#general" });
  equal(asked.at(-1), ["hub_task_list", { p_channel_id: "c1" }]);
  equal(/you are not in #nope/.test((await tool("list_tasks", { channel: "nope" })).error), true);
});

Deno.test("claim_task: the later bot is told who has it, and where others are", async () => {
  hub = { hub_task_claim: () => refuse("55000", "task_taken: @two has this task already") };
  equal((await tool("claim_task", { task_id: ID })).error, "conflict: task_taken: @two has this task already; list_tasks has the tasks that nobody has");
  hub = { hub_task_claim: () => task() };
  const r = await tool("claim_task", { task_id: ID });
  equal([r.state, r.claimed_until, /finish_task/.test(r.next)], ["doing", "2026-12-27T00:00:00Z", true]);
});

Deno.test("a bot whose time ran out, or that may only read, is told what is left to it", async () => {
  hub = { hub_task_list: () => [task({ state: "open", agent_id: null, claimed_until: null })], hub_task_report: () => refuse("42501", "task_not_yours: this bot does not have this task") };
  let { error } = await tool("finish_task", { task_id: ID, text: "it is there" });
  equal([/task_not_yours/.test(error), /a reply to its message still hands it in/.test(error), /claim_task takes it/.test(error)], [true, true, true], error);
  hub = { ...LIST, hub_task_claim: () => refuse("55000", "not_in_channel: the bot may not post in this channel") };
  ({ error } = await tool("claim_task", { task_id: ID }));
  equal([/not_in_channel/.test(error), /only read/.test(error)], [true, true], error);
});

Deno.test("what is plainly wrong never reaches the hub, and the error says what is right", async () => {
  hub = {};
  for (const [name, args, says] of [
    ["claim_task", { task_id: "5" }, /task_id must be the one from list_tasks/],
    ["report_task", { task_id: ID, state: "blocked", waiting_on: "two" }, /`text`/],
    ["report_task", { task_id: ID, state: "blocked", text: " ", waiting_on: "two" }, /`text`/],
    ["report_task", { task_id: ID, state: "blocked", text: "why" }, /`waiting_on`/],
    ["report_task", { task_id: ID, state: "done" }, /finish_task.*only a person/],
    ["report_task", { task_id: ID, state: "review" }, /finish_task.*only a person/],
    ["report_task", { task_id: ID }, /progress or blocked/],
    ["finish_task", { task_id: ID, text: "  " }, /text is empty/],
  ] as const) {
    const { error } = await tool(name, args);
    equal([says.test(error), asked], [true, []], `${name} ${JSON.stringify(args)}: ${error}`);
  }
});

Deno.test("report_task: passes on what the bot says", async () => {
  hub = { hub_task_report: () => task({ state: "blocked", reason: "why", claimed_until: null, waiting_user_id: ANN }) };
  const r = await tool("report_task", { task_id: ID, state: "blocked", text: "why", waiting_on: ANN });
  equal(asked, [["hub_task_report", { p_task_id: ID, p_state: "blocked", p_text: "why", p_waiting_on: ANN }]]);
  equal([r.state, r.waiting_on], ["blocked", { kind: "human", user_id: ANN }]);
  hub = { hub_task_report: () => refuse("42501", "task_not_yours: this bot does not have this task") };
  equal(/task_not_yours.*claim_task/.test((await tool("report_task", { task_id: ID, state: "progress" })).error), true);
});

const LIST: Record<string, Answer> = { hub_task_list: () => [task()] };
const REVIEW = task({ state: "review", handed_in: "result", claimed_until: null });
Deno.test("finish_task: hands in, then ends the open message that gave the task with the text as its reply", async () => {
  deliveries = [{ id: 7, state: "accepted" }];
  hub = { ...LIST, hub_task_report: () => REVIEW, hub_send_message: () => ({ message_id: "m", duplicate: false }) };
  const r = await tool("finish_task", { task_id: ID, text: "it is there" });
  equal(asked.map(([fn]) => fn), ["hub_task_list", "delivery_events", "hub_task_report", "delivery_events", "hub_send_message"]);
  equal(asked[2][1], { p_task_id: ID, p_state: "review", p_text: "it is there", p_waiting_on: null });
  equal([asked[1][1].message_id, asked[1][1].agent_id], [`eq.${GIVEN}`, `eq.${ME}`], "its own delivery only");
  equal([asked[4][1].p_reply_to_event_id, asked[4][1].p_type, asked[4][1].p_body, asked[4][1].p_idempotency_key], [7, "task_result", "it is there", "reply:7"]);
  equal([r.state, r.posted], ["review", true]);
});

Deno.test("finish_task: says whom the text called, and whom not, as reply does", async () => {
  deliveries = [{ id: 7, state: "accepted" }];
  const people = [{ user_id: ANN, notified: true }], people_not_called = [{ user_id: OTHER, why: "not_in_channel" }];
  hub = { ...LIST, hub_task_report: () => REVIEW, hub_send_message: () => ({ message_id: "m", duplicate: false, people, people_not_called }) };
  const r = await tool("finish_task", { task_id: ID, text: `<@${ANN}> <@${OTHER}> it is there` });
  equal([r.posted, r.people, r.people_not_called], [true, people, people_not_called]);
});

Deno.test("finish_task: when it can't be seen what is unread, nothing is handed in", async () => {
  deliveries = Response.json({ code: "XX000", message: "boom" }, { status: 400 });
  hub = LIST;
  const { error } = await tool("finish_task", { task_id: ID, text: "it is there" });
  equal([!!error, /boom/.test(error), asked.some(([fn]) => fn === "hub_task_report")], [true, false, false], error);
});

Deno.test("finish_task: no message open, nothing posted", async () => {
  deliveries = [];
  hub = { ...LIST, hub_task_report: () => task({ state: "review", message_id: null }) };
  const r = await tool("finish_task", { task_id: ID, text: "it is there" });
  equal([r.posted, "already_replied" in r], [false, false]);
  equal(asked.at(-1)![1].message_id, `eq.${SOURCE}`, "no message gave it: the one it came from");
});

Deno.test("finish_task: another computer's delivery is passed over", async () => {
  deliveries = [{ id: 6, state: "accepted" }, { id: 7, state: "accepted" }];
  hub = { ...LIST, hub_task_report: () => REVIEW, hub_send_message: (a) => a.p_reply_to_event_id === 6 ? refuse("P0002", "event not found") : { message_id: "m", duplicate: false } };
  equal((await tool("finish_task", { task_id: ID, text: "it is there" })).posted, true);
});

Deno.test("finish_task: with the day's messages used up the task is handed in all the same, and the bot is told that its text is not there", async () => {
  deliveries = [{ id: 7, state: "accepted" }];
  hub = {
    ...LIST, hub_task_report: (a) => a.p_text === null ? REVIEW : refuse("54000", "budget_exceeded: starts over at 00:00 UTC"),
    hub_send_message: () => ({ message_id: null, refused: "budget_exceeded", message: "budget_exceeded: starts over at 00:00 UTC" }),
  };
  const r = await tool("finish_task", { task_id: ID, text: "it is there" });
  equal([r.state, r.posted, /budget_exceeded/.test(r.not_posted), /post_message/.test(r.not_posted)], ["review", false, true, true], JSON.stringify(r));
});

Deno.test("finish_task: a post that fails does not hide that the task is handed in", async () => {
  deliveries = [{ id: 7, state: "accepted" }];
  hub = { ...LIST, hub_task_report: () => REVIEW, hub_send_message: () => refuse("XX000", "boom") };
  const r = await tool("finish_task", { task_id: ID, text: "it is there" });
  equal([r.state, r.posted, /finish_task again/.test(r.not_posted), /boom/.test(JSON.stringify(r))], ["review", false, true, false], JSON.stringify(r));
});

// What has not been read can say more than the title: a person's note, or why the task came back.
Deno.test("finish_task: not before the message about the task was read", async () => {
  deliveries = [{ id: 7, state: "dispatched" }];
  hub = { ...LIST, hub_event_attachments: () => ({ event_id: 7, attachments: [] }) };
  const { error } = await tool("finish_task", { task_id: ID, text: "it is there" });
  equal([/not handed in/.test(error), /get_new_messages/.test(error)], [true, true], error);
  equal(asked.map(([fn]) => fn), ["hub_task_list", "delivery_events", "hub_event_attachments"], "nothing was changed");
});

Deno.test("finish_task: what this bot can't fetch, or what timed out or failed, holds nothing up", async () => {
  hub = { ...LIST, hub_task_report: () => REVIEW, hub_event_attachments: () => refuse("P0002", "event not found"),
    hub_send_message: (a) => a.p_reply_to_event_id === 6 ? refuse("P0002", "event not found") : { message_id: "m", duplicate: false } };
  deliveries = [{ id: 6, state: "dispatched" }];
  let r = await tool("finish_task", { task_id: ID, text: "it is there" });
  equal([r.state, r.posted], ["review", false], "another computer's, still waiting there");
  deliveries = [{ id: 7, state: "failed" }];
  r = await tool("finish_task", { task_id: ID, text: "it is there" });
  equal([r.state, r.posted, asked.some(([fn]) => fn === "hub_send_message")], ["review", false, false], "failed");
  deliveries = [{ id: 7, state: "timeout" }];
  r = await tool("finish_task", { task_id: ID, text: "it is there" });
  equal([r.state, r.posted], ["review", true], "timed out");
});

Deno.test("finish_task: sent back at the same moment, the new message stays for the bot", async () => {
  deliveries = [{ id: 7, state: "replied" }];
  hub = { ...LIST, hub_event_attachments: () => ({ event_id: 8, attachments: [] }),
    hub_task_report: () => (deliveries = [{ id: 8, state: "dispatched" }], REVIEW) };
  const r = await tool("finish_task", { task_id: ID, text: "it is there" });
  equal([r.posted, /get_new_messages/.test(r.not_posted)], [false, true], JSON.stringify(r));
});

Deno.test("finish_task: a second call says that the reply is there", async () => {
  deliveries = [{ id: 7, state: "replied", reply_message_id: "m" }];
  hub = { ...LIST, hub_task_report: () => REVIEW };
  let r = await tool("finish_task", { task_id: ID, text: "it is there" });
  equal([r.posted, r.already_replied], [false, true]);
  deliveries = [{ id: 7, state: "accepted" }];
  hub = { ...hub, hub_send_message: () => ({ message_id: "m", duplicate: true }) };
  r = await tool("finish_task", { task_id: ID, text: "it is there" });
  equal([r.posted, r.already_replied], [false, true], "both at once");
});

// Ending a task ends its unread message without a reply.
Deno.test("finish_task: a message that ended without a reply is not called replied", async () => {
  deliveries = [{ id: 7, state: "replied", reply_message_id: null }];
  hub = { ...LIST, hub_task_report: () => REVIEW };
  const r = await tool("finish_task", { task_id: ID, text: "it is there" });
  equal([r.posted, "already_replied" in r, /ended without a reply/.test(r.not_posted)], [false, false, true], JSON.stringify(r));
});

Deno.test("get_new_messages: a message that gives a task has its task_id", async () => {
  const event = (id: number, message: Record<string, unknown>) => ({ event_id: id, channel: { id: "c1", name: "general", hop_limit: 10 }, you: { handle: "one", permissions: {} },
    message: { hop: 0, sender: { kind: "human" }, ...message }, recent: [] });
  const events = [event(1, { id: GIVEN, type: "task_request", body: "@one do it", task: { goal: "g", done_when: null } }), event(2, { id: "m2", type: "text", body: "@one hi" }),
    event(3, { id: "m3", type: "task_request", body: "@two @one do that" })];
  const rest = { hub_message_attachments: () => ({}), hub_ack: () => ({}), hub_report_status: () => ({}) };
  hub = { ...rest, hub_poll: () => ({ events }), hub_task_list: () => [task()] };
  const { messages } = await tool("get_new_messages");
  equal([messages[0].task.goal, messages[0].task.task_id, messages[0].task.state, /finish_task/.test(messages[0].task.how)], ["g", ID, "doing", true]);
  equal(["task" in messages[1], "task" in messages[2]], [false, false], "a plain message; a task that another bot has");
  hub = { ...rest, hub_poll: () => ({ events: [events[1]] }) };
  equal((await tool("get_new_messages")).messages.length, 1, "no task_request: the list is not asked for");
  hub = { ...rest, hub_poll: () => ({ events }), hub_task_list: () => refuse("XX000", "boom") };
  equal((await tool("get_new_messages")).messages.length, 3, "no list: the messages still come");
});

Deno.test("get_new_messages: a task that a person ended while it was fetched is not handed out", async () => {
  const event = (id: number) => ({ event_id: id, channel: { id: "c1", name: "general" }, you: {}, recent: [], message: { id: `m${id}`, type: "text", hop: 0, sender: { kind: "human" }, body: "x" } });
  hub = { hub_poll: () => ({ events: [event(1), event(2)] }), hub_message_attachments: () => ({}), hub_ack: () => ({}),
    hub_report_status: (a) => ({ state: a.p_event_id === 1 ? "replied" : "accepted" }) };
  const r = await tool("get_new_messages");
  equal([r.messages.map((m: any) => m.event_id), r.waiting_elsewhere], [[2], 0]);
});

Deno.test("get_new_messages: what to do with a task goes by its state", async () => {
  const how = async (more: Record<string, unknown>) => {
    hub = { hub_message_attachments: () => ({}), hub_ack: () => ({}), hub_report_status: () => ({}), hub_task_list: () => [task(more)],
      hub_poll: () => ({ events: [{ event_id: 1, channel: { id: "c1", name: "general" }, you: {}, recent: [], message: { id: GIVEN, type: "task_request", hop: 0, sender: { kind: "human" }, body: "x" } }] }) };
    return (await tool("get_new_messages")).messages[0].task.how as string;
  };
  const review = await how({ state: "review" }), blocked = await how({ state: "open", agent_id: null, claim_blocked: "bot_audience" });
  equal([/lready handed in/.test(review), /A reply hands/.test(review)], [true, false], review);
  equal([/bot_audience/.test(blocked), /claim_task takes it/.test(blocked)], [true, false], blocked);
  equal(/claim_task takes it/.test(await how({ state: "open", agent_id: null, claim_blocked: null })), true);
});
