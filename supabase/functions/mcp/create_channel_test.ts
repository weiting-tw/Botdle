// deno test --no-lock --allow-env supabase/functions/mcp/create_channel_test.ts
// create_channel: what it asks the hub, and what a bot gets back. The rules are in the database
// (supabase/tests/bots_ask_for_channels.sql), the whole way is in supabase/tests/http_mcp_create_channel.py.
function equal(got: unknown, want: unknown, what = "") {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

const BASE = "http://supabase.test";
type Channel = { id: string; name: string; paused?: boolean };
let channels: Channel[] = [];
let answer: () => Response = () => Response.json({});
let asked: any[] = [];

globalThis.fetch = async (input: any, init?: any) => {
  const req = new Request(input, init), fn = new URL(req.url).pathname.replace("/rest/v1/rpc/", ""), args = await req.json();
  if (fn === "hub_bot_check") return Response.json({});
  if (fn === "hub_bot_channels") return Response.json({ you: { handle: "one", create_channels: "ask" }, channels });
  if (fn !== "hub_create_channel") throw new Error(`unexpected request: ${req.method} ${req.url}`);
  delete args.p_token;
  asked.push(args);
  return answer();
};
Deno.env.set("SUPABASE_URL", BASE);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-test");
let handler!: (req: Request) => Promise<Response>;
(Deno as any).serve = (h: typeof handler) => void (handler = h);
await import("./index.ts");

async function create(args: Record<string, unknown>) {
  asked = [];
  const res = await handler(new Request(`${BASE}/functions/v1/mcp`, {
    method: "POST", headers: { Authorization: "Bearer bdl_test", "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_channel", arguments: args } }),
  }));
  const { result } = await res.json();
  return result.isError ? { error: result.content[0].text as string } : result.structuredContent;
}
const made = { name: "launch", purpose: null, bots: ["one"], channel_id: null };
const pending = () => Response.json({ approval_id: "a1", status: "pending", create_channel: made, duplicate: false });
const GENERAL = { id: "c1", name: "general" }, IDEAS = { id: "c2", name: "ideas" };

Deno.test("where the card shows: the only channel, the one given, or the one of the message", async () => {
  answer = pending;
  const want = (at: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    [{ p_channel_id: null, p_event_id: null, ...at, p_name: "launch", p_purpose: null, p_bots: [], ...more }];
  channels = [GENERAL];
  await create({ name: "launch" });
  equal(asked, want({ p_channel_id: "c1" }), "only one");
  channels = [GENERAL, { ...IDEAS, paused: true }];
  await create({ name: "launch", purpose: "The launch", bots: ["@two"] });
  equal(asked, want({ p_channel_id: "c1" }, { p_purpose: "The launch", p_bots: ["@two"] }), "only one that is not paused");
  channels = [GENERAL, IDEAS];
  await create({ name: "launch", channel: "#ideas" });
  equal(asked, want({ p_channel_id: "c2" }), "given");
  await create({ name: "launch", event_id: 7 });
  equal(asked, want({ p_event_id: 7 }), "of a message");
  await create({ name: "launch", channel: "#ideas", event_id: 7 });
  equal(asked, want({ p_event_id: 7 }), "both: the message counts");
  await create({ name: "launch", channel: "#nowhere", event_id: 7 });
  equal(asked, want({ p_event_id: 7 }), "both: the channel is not even looked up");
  const listed = await handler(new Request(`${BASE}/functions/v1/mcp`, {
    method: "POST", headers: { Authorization: "Bearer bdl_test", "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }));
  const { channel, event_id } = (await listed.json()).result.tools.find((t: any) => t.name === "create_channel").inputSchema.properties;
  equal([/Ignored when event_id is given/.test(channel.description), /event_id counts and channel is ignored/.test(event_id.description)], [true, true], "and the tool says so");
});

Deno.test("a bot in several channels, in paused ones or in none hears what to do, and nobody is asked", async () => {
  for (const [there, says] of [[[GENERAL, IDEAS], /several channels: #general, #ideas; give `channel` or `event_id`/], [[{ ...GENERAL, paused: true }], /every channel of this bot is paused/], [[], /in no channel/]] as const) {
    channels = [...there];
    const { error } = await create({ name: "launch" });
    equal([says.test(error), asked], [true, []], error);
  }
});

Deno.test("what is plainly wrong never reaches the hub", async () => {
  channels = [GENERAL];
  for (const [args, says] of [[{}, /name is empty/], [{ name: " " }, /name is empty/], [{ name: "x", purpose: 5 }, /purpose/], [{ name: "x", bots: "two" }, /list of handles/], [{ name: "x", bots: [null] }, /list of handles/],
    [{ name: "x", event_id: "7" }, /event_id/], [{ name: "x", channel: "nope" }, /you are not in #nope/]] as const) {
    const { error } = await create(args);
    equal([says.test(error), asked], [true, []], `${JSON.stringify(args)}: ${error}`);
  }
});

Deno.test("pending: no channel yet, and no other way to one; created: it is there", async () => {
  channels = [GENERAL];
  answer = pending;
  let r = await create({ name: "launch" });
  equal([r.approval_id, r.status, r.create_channel, r.duplicate], ["a1", "pending", made, false]);
  equal([/does not exist yet/, /get_new_messages/, /get_approval/, /do not make the channel in any other way \(other connected tools, a database, the web page\)/, /do not ask again/, /no channel/].map((x) => x.test(r.next)), Array(6).fill(true), r.next);
  answer = () => Response.json({ status: "created", create_channel: { ...made, channel_id: "c9" } });
  r = await create({ name: "launch" });
  equal([r.status, r.create_channel.channel_id, /exists/.test(r.next), /not/.test(r.next)], ["created", "c9", true, false]);
});

Deno.test("an error of the hub says what is left to do", async () => {
  channels = [GENERAL];
  for (const [code, message, says] of [
    ["42501", "bot_permission: this bot may not create channels; its owner turned it off. Nothing was made, and nobody was asked.", /nobody was asked; only they can change that/],
    ["55000", "channel_exists: there is already a channel #launch; this bot is in it", /; post_message works there$/],
    ["55000", "channel_exists: there is already a channel #launch; this bot is not in it, or it is archived: people of the workspace can change that", /; or another name is free$/],
    ["55000", "channel_asked: this bot already asks for #launch with another purpose or other bots, in approval a1; that one has to be cancelled or decided first", /cancel_approval/],
    ["54000", "channel_requests: 3 channels that this bot asked for still wait for a person", /decided first, or taken back with cancel_approval/],
    ["54000", "channel_requests: this bot made 10 channels within a day, which is the most", /a person can make the channel/],
    ["P0002", "there is no bot @nope in the channels of this bot", /`other_bots`/],
    ["55000", "channel_paused: this channel is paused", /another channel for the card/],
  ] as const) {
    answer = () => Response.json({ code, message }, { status: 400 });
    const { error } = await create({ name: "launch" });
    equal([error.includes(message.replace(/\.$/, "")), says.test(error)], [true, true], error);
  }
});
