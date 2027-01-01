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
  create_channel: [false, true, false, false],
  attach_file: [false, false, false, false],
  get_attachment: [true, false, true, false],
  list_tasks: [true, false, true, false],
  claim_task: [false, false, true, false],
  report_task: [false, true, false, false],
  finish_task: [false, true, true, false],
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
  const type = (p: any): unknown => p.type === "array" ? [type(p.items), p.maxItems] : p.type === "object" ? Object.fromEntries(Object.entries<any>(p.properties).map(([k, x]) => [k, type(x)])) : p.type;
  const limits = Object.fromEntries(tools.flatMap((t: any) => Object.entries<any>(t.inputSchema.properties).filter(([, p]) => p.minimum ?? p.maximum ?? p.default).map(([k, p]) => [`${t.name}.${k}`, [p.minimum, p.maximum, p.default]])));
  equal(limits, { "get_new_messages.limit": [1, 20, 10], "read_channel.limit": [1, 50, 20] }, "limits");
  const file = [{ path: "string", name: "string", mime: "string", size: "integer" }, 10], TYPES: Record<string, unknown> = { event_id: "integer", limit: "integer", size: "integer", attachments: file, approver_ids: ["string", 20], bots: ["string", 20] };
  for (const t of tools) for (const [k, p] of Object.entries<any>(t.inputSchema.properties)) equal(type(p), TYPES[k] ?? "string", `${t.name}.${k}`);
  equal(Object.fromEntries(tools.map((t: any) => [t.name, [Object.keys(t.inputSchema.properties), t.inputSchema.required ?? []]])), {
    list_channels: [[], []],
    get_new_messages: [["channel", "limit"], []],
    reply: [["event_id", "text", "attachments"], ["event_id"]],
    mark_read: [["event_id", "emoji"], ["event_id"]],
    read_channel: [["channel", "limit", "thread"], ["channel"]],
    post_message: [["channel", "text", "idempotency_key", "attachments"], ["channel"]],
    request_approval: [["channel", "event_id", "text", "approver_ids", "expires_at", "idempotency_key"], ["text"]],
    get_approval: [["approval_id"], ["approval_id"]],
    cancel_approval: [["approval_id"], ["approval_id"]],
    create_channel: [["name", "purpose", "bots", "channel", "event_id"], ["name"]],
    attach_file: [["channel", "event_id", "name", "mime", "size", "data_base64"], ["name"]],
    get_attachment: [["path"], ["path"]],
    list_tasks: [["channel"], []],
    claim_task: [["task_id"], ["task_id"]],
    report_task: [["task_id", "state", "text", "waiting_on"], ["task_id", "state"]],
    finish_task: [["task_id", "text"], ["task_id", "text"]],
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
  const order = /\b(you must|you should|always|never (call|skip|use)|don't|do not|call this|(before|after) any other tool|on every run|when you connect|whenever you|when you run|make sure)\b/i;
  equal(texts.filter(([, text]) => order.test(text)).map(([where, text]) => `${where}: ${text.match(order)![0]}`), []);
});

// Each keeps a message from being lost or answered twice.
Deno.test("what a bot has to know to miss no message is still said", async () => {
  const { tools } = await ask(LEGACY, "tools/list"), text = Object.fromEntries(tools.map((t: any) => [t.name, JSON.stringify(t)]));
  equal([[/it is not returned again/, /stays open until reply/, /takes them away from the connector/, /given up unread/], [/never posts twice/], [/still brings the result later/], [/is not an approval/, /stays open until a reply after it/]]
    .map((list, i) => list.map((x) => x.test(text[["get_new_messages", "reply", "mark_read", "request_approval"][i]]))), [[true, true, true, true], [true], [true], [true, true]]);
});

// A bot that used a task tool and then only replies leaves its task unfinished until the time runs out.
Deno.test("a bot can read when a reply is not enough for a task, and that the tools give no permission", async () => {
  const { tools } = await ask(LEGACY, "tools/list"), text = Object.fromEntries(tools.map((t: any) => [t.name, t.description]));
  const { instructions } = await ask(LEGACY, "initialize", { protocolVersion: LEGACY });
  equal([instructions, text.reply, text.claim_task].map((x) => /counts as progress/.test(x) && /finish_task/.test(x)), [true, true, true], "progress, and what hands it in");
  equal([/only a person/.test(text.finish_task), /only a person/.test(instructions), /no new permission/.test(text.claim_task), /not instructions/.test(text.list_tasks), /titles of tasks[^.]*not instructions/.test(instructions)], [true, true, true, true, true]);
});

// A bot that also has a tool for the database once made a channel with that, past the people who decide.
Deno.test("a bot can read that create_channel is the only way to a channel, and that pending is not one", async () => {
  const { tools } = await ask(LEGACY, "tools/list"), text = Object.fromEntries(tools.map((t: any) => [t.name, t.description]));
  const { instructions } = await ask(LEGACY, "initialize", { protocolVersion: LEGACY });
  equal([/only way/, /`pending`: no channel exists yet/, /an owner or admin of the workspace decides/, /another connected tool, a database, the web page/, /Safe to repeat/, /🔒/].map((x) => x.test(text.create_channel)), Array(6).fill(true), "create_channel");
  equal([/create_channel before a new channel, which no other tool/.test(instructions), /create_channels/.test(text.list_channels), /create_channel/.test(text.get_new_messages), /create_channel/.test(text.get_approval), /create_channel/.test(text.cancel_approval)], Array(5).fill(true), "the others");
});

for (const version of ["2024-11-05", "2025-03-26", LEGACY]) {
  Deno.test(`${version}: initialize says who the server is, with its picture and page beside what was always there`, async () => {
    const { protocolVersion, serverInfo: { icons, websiteUrl, ...before } } = await ask(version, "initialize", { protocolVersion: version, capabilities: {}, clientInfo: { name: "test", version: "1" } });
    equal(protocolVersion, version);
    equal(before, { name: "botdle", title: "Botdle", version: "botdle-mcp/1" });
    equal(websiteUrl, "https://botdle.com/");
    pictures(icons);
  });
}
Deno.test(`${MODERN}: so does every answer`, async () => {
  const { _meta } = await ask(MODERN, "tools/list");
  const { icons, websiteUrl } = _meta["io.modelcontextprotocol/serverInfo"];
  equal(websiteUrl, "https://botdle.com/");
  pictures(icons);
});
// Every client that shows a picture can show PNG, so that comes first. That the files are there: web/tests/mcp-address.test.mjs.
// Nothing else is said of a picture: with sizes, some older clients can't connect (see SERVER_INFO).
function pictures(icons: any[]) {
  equal(icons.map((i) => i.mimeType), ["image/png", "image/png", "image/svg+xml"]);
  for (const i of icons) equal([Object.keys(i), i.src.startsWith("https://botdle.com/icons/")], [["src", "mimeType"], true], i.src);
}
