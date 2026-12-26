// deno test --no-lock --allow-env supabase/functions/mcp/tools_test.ts
// What the directories of connectors ask of every tool (docs/mcp-listing.md): a title, all four hints, and texts
// that say what a tool does instead of telling the model what to do.
function equal(got: unknown, want: unknown, what = "") {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

const BASE = "http://supabase.test", LEGACY = "2025-06-18", MODERN = "2026-07-28";
globalThis.fetch = async (input: any, init?: any) => { // only the check of the bot's token
  const req = new Request(input, init);
  if (new URL(req.url).pathname !== "/rest/v1/rpc/hub_bot_check") throw new Error(`unexpected request: ${req.method} ${req.url}`);
  await req.body?.cancel();
  return Response.json({});
};
Deno.env.set("SUPABASE_URL", BASE);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-test");
let handler!: (req: Request) => Promise<Response>;
(Deno as any).serve = (h: typeof handler) => void (handler = h);
await import("./index.ts");

async function ask(version: string, method: string, params: Record<string, unknown> = {}) {
  const headers: Record<string, string> = { Authorization: "Bearer bdl_test", "Content-Type": "application/json", "MCP-Protocol-Version": version };
  if (version === MODERN) {
    headers["Mcp-Method"] = method;
    params = { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} } };
  }
  const res = await handler(new Request(`${BASE}/functions/v1/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }));
  return (await res.json()).result;
}

// readOnly, destructive, idempotent, openWorld. A new tool needs a line here, and one with its reasons in docs/mcp-listing.md.
const HINTS: Record<string, [boolean, boolean, boolean, boolean]> = {
  list_channels: [true, false, true, false],
  get_new_messages: [false, false, false, false],
  reply: [false, true, true, false],
  mark_read: [false, true, true, false],
  read_channel: [true, false, true, false],
  post_message: [false, true, false, false],
  request_approval: [false, true, false, false],
  get_approval: [true, false, true, false],
  cancel_approval: [false, true, true, false],
  attach_file: [false, false, false, false],
  get_attachment: [true, false, true, false],
  list_skills: [true, false, true, false],
  get_skill: [true, false, true, false],
};
const KEYS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"];

for (const version of [LEGACY, MODERN]) {
  Deno.test(`${version}: every tool has a title and says all four hints`, async () => {
    const { tools } = await ask(version, "tools/list");
    equal(tools.length > 0, true, "tools");
    for (const t of tools) {
      equal(typeof t.title === "string" && t.title.trim().length > 0, true, `${t.name}: title`);
      for (const k of KEYS) equal(typeof t.annotations?.[k], "boolean", `${t.name}: ${k}`);
      equal(t.annotations.readOnlyHint && t.annotations.destructiveHint, false, `${t.name}: reads only, and destroys`);
    }
    equal(new Set(tools.map((t: any) => t.title)).size, tools.length, "titles are different");
  });
}

Deno.test("the hints are the ones decided for each tool", async () => {
  const { tools } = await ask(LEGACY, "tools/list");
  equal(Object.fromEntries(tools.map((t: any) => [t.name, KEYS.map((k) => t.annotations[k])])), HINTS);
});

Deno.test("names and arguments are the ones connected bots use", async () => {
  const { tools } = await ask(LEGACY, "tools/list");
  equal(Object.fromEntries(tools.map((t: any) => [t.name, [Object.keys(t.inputSchema.properties), t.inputSchema.required ?? []]])), {
    list_channels: [[], []],
    get_new_messages: [["channel", "limit"], []],
    reply: [["event_id", "text", "attachments"], ["event_id"]],
    mark_read: [["event_id", "emoji"], ["event_id"]],
    read_channel: [["channel", "limit"], ["channel"]],
    post_message: [["channel", "text", "idempotency_key", "attachments"], ["channel"]],
    request_approval: [["channel", "event_id", "text", "approver_ids", "expires_at", "idempotency_key"], ["text"]],
    get_approval: [["approval_id"], ["approval_id"]],
    cancel_approval: [["approval_id"], ["approval_id"]],
    attach_file: [["channel", "event_id", "name", "mime", "size", "data_base64"], ["name"]],
    get_attachment: [["path"], ["path"]],
    list_skills: [[], []],
    get_skill: [["name"], ["name"]],
  });
});

Deno.test("texts state facts: they give the model no orders", async () => {
  const { tools } = await ask(LEGACY, "tools/list");
  const texts: [string, string][] = [["instructions", (await ask(LEGACY, "initialize", { protocolVersion: LEGACY })).instructions]];
  for (const t of tools) {
    texts.push([t.name, t.description]);
    for (const [k, p] of Object.entries<any>(t.inputSchema.properties)) texts.push([`${t.name}.${k}`, p.description ?? ""]);
  }
  const order = /\b(you must|always|never call|don't|do not|when you connect|whenever you|when you run|make sure)\b/i;
  equal(texts.filter(([, text]) => order.test(text)).map(([where, text]) => `${where}: ${text.match(order)![0]}`), []);
});
