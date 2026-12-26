// deno test --no-lock --allow-env supabase/functions/mcp/people_test.ts
// Calling a person with <@USER_ID> in a text: what the tools pass on, and what they say about it.
function equal(got: unknown, want: unknown, what = "") {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

const BASE = "http://supabase.test";
let answers: Record<string, unknown> = {}, asked: [string, any][] = []; // of the hub's functions
globalThis.fetch = async (input: any, init?: any) => {
  const req = new Request(input, init), url = new URL(req.url), fn = url.pathname.replace("/rest/v1/rpc/", "");
  if (url.origin !== BASE || fn === url.pathname) throw new Error(`unexpected request: ${req.method} ${req.url}`);
  asked.push([fn, await req.json()]);
  return Response.json(answers[fn] ?? {});
};
Deno.env.set("SUPABASE_URL", BASE);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-test");
let handler!: (req: Request) => Promise<Response>;
(Deno as any).serve = (h: typeof handler) => void (handler = h);
await import("./index.ts");

async function ask(method: string, params: Record<string, unknown> = {}) {
  const headers = { Authorization: "Bearer bdl_test", "Content-Type": "application/json", "MCP-Protocol-Version": "2025-06-18" };
  const res = await handler(new Request(`${BASE}/functions/v1/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }));
  return (await res.json()).result;
}
async function withHub(says: Record<string, unknown>, run: (asked: [string, any][]) => Promise<void>) {
  answers = says;
  await run(asked = []);
}
const use = async (name: string, args: Record<string, unknown> = {}) => (await ask("tools/call", { name, arguments: args })).structuredContent;
const ANN = { user_id: "11111111-2222-4333-8444-555555555555", name: "Ann", role: "member", display_name: "Ann（member）" };

Deno.test("reply and post_message pass on whom the text called, and only when the hub says it", async () => {
  const sent = { message_id: "m", hop: 1, duplicate: false, attachments: [] };
  const people = [{ user_id: ANN.user_id, display_name: ANN.display_name, notified: false }];
  const text = `<@${ANN.user_id}> <@nobody> look`;
  for (const [name, args] of [["reply", { event_id: 7 }], ["post_message", { channel: "general" }]] as const) {
    const channels = { hub_bot_channels: { channels: [{ id: "c", name: "general" }] } };
    await withHub({ ...channels, hub_send_message: { ...sent, people, people_not_called: ["nobody"] } }, async (asked) => {
      const r = await use(name, { ...args, text });
      equal([r.posted, r.people, r.people_not_called], [true, people, ["nobody"]], name);
      equal(asked.some(([fn]) => fn === "hub_bot_people"), false, `${name}: finding the channel does not ask for the people`);
      equal(asked.find(([fn]) => fn === "hub_send_message")![1].p_body, text, `${name}: the text goes to the hub as written`);
    });
    await withHub({ ...channels, hub_send_message: { ...sent, people: [], people_not_called: ["nobody"] } }, async () => {
      const r = await use(name, { ...args, text });
      equal([r.people, r.people_not_called], [[], ["nobody"]], `${name}: nobody was called`);
    });
    await withHub({ ...channels, hub_send_message: sent }, async () => {
      const r = await use(name, { ...args, text: "done" });
      equal(["people" in r, "people_not_called" in r], [false, false], `${name}: a text that calls nobody`);
    });
  }
});

Deno.test("list_channels says who can be called in each channel", async () => {
  await withHub({ hub_bot_channels: { you: { handle: "one" }, channels: [{ id: "g", name: "general", bots: ["two"] }, { id: "l", name: "locked", bots: [] }] }, hub_bot_people: { g: [ANN], l: [] } }, async () => {
    equal((await use("list_channels")).channels.map((c: any) => [c.name, c.other_bots, c.people]), [["general", ["two"], [ANN]], ["locked", [], []]]);
  });
});

// A bot may never open a skill, so the tools say it too.
Deno.test("a bot can read how to call a person, when, and how often", async () => {
  const { tools } = await ask("tools/list"), of = (name: string) => tools.find((t: any) => t.name === name);
  for (const name of ["reply", "post_message"]) {
    const { description } = of(name).inputSchema.properties.text;
    equal([/<@USER_ID> calls a person/, /`people` of list_channels/, /`sender\.user_id`/, /<@owner>/, /has to do or decide something/, /any other way notifies nobody/, /10 people a message/, /6 messages an hour/, /`people_not_called`/]
      .filter((r) => !r.test(description)).map(String), [], name);
  }
  equal([/`people` are those who can read the channel/.test(of("list_channels").description), /<@USER_ID> in it stays plain text/.test(of("request_approval").inputSchema.properties.text.description)], [true, true]);
});
