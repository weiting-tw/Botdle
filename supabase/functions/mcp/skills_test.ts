// deno test --no-lock --allow-env supabase/functions/mcp/skills_test.ts
// The same skills read in two ways: with the tools, and with the MCP extension io.modelcontextprotocol/skills.
function equal(got: unknown, want: unknown, what = "") {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

const BASE = "http://supabase.test";
const EXTENSION = "io.modelcontextprotocol/skills";
const LEGACY = "2025-06-18", MODERN = "2026-07-28";
const NAMES = ["botdle-channels", "botdle-handoff", "botdle-repo", "botdle-safety"];
let tokenChecks = 0;
let waiting: unknown = null; // what hub_poll answers

// The only thing skills need from the network is the check of the bot's token.
globalThis.fetch = async (input: any, init?: any) => {
  const req = new Request(input, init);
  const asked = new URL(req.url).pathname.replace("/rest/v1/rpc/", "");
  if (waiting && asked === "hub_poll") return Response.json(waiting);
  if (waiting && asked === "hub_message_attachments") return Response.json([]);
  if (waiting && ["hub_ack", "hub_report_status"].includes(asked)) return Response.json({});
  if (new URL(req.url).pathname !== "/rest/v1/rpc/hub_bot_check") throw new Error(`unexpected request: ${req.method} ${req.url}`);
  tokenChecks++;
  if ((await req.json()).p_token === "bdl_test") return Response.json({});
  return Response.json({ code: "28000", message: "revoked" }, { status: 403 });
};

Deno.env.set("SUPABASE_URL", BASE);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-test");
let handler!: (req: Request) => Promise<Response>;
(Deno as any).serve = (h: typeof handler) => void (handler = h);
await import("./index.ts");

async function send(version: string, method: string, params: Record<string, any> = {}, more: Record<string, string> = {}) {
  const headers: Record<string, string> = { Authorization: "Bearer bdl_test", "Content-Type": "application/json", "MCP-Protocol-Version": version };
  if (version === MODERN) {
    headers["Mcp-Method"] = method;
    if (method === "tools/call") headers["Mcp-Name"] = params.name;
    if (method === "resources/read") headers["Mcp-Name"] = params.uri;
    // A client that says nothing about the extension.
    params = { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} } };
  }
  const res = await handler(new Request(`${BASE}/functions/v1/mcp`, {
    method: "POST", headers: { ...headers, ...more }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));
  return { status: res.status, ...(await res.json()) };
}
async function ok(version: string, method: string, params: Record<string, any> = {}) {
  const out = await send(version, method, params);
  equal([out.status, out.error], [200, undefined], method);
  return out.result;
}
const tool = (version: string, name: string, args: Record<string, unknown> = {}) => ok(version, "tools/call", { name, arguments: args });

async function digest(text: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return "sha256:" + [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

for (const version of [LEGACY, MODERN]) {
  Deno.test(`${version}: the extension and resources are declared, next to what was there`, async () => {
    const { capabilities, instructions } = await ok(version, version === MODERN ? "server/discover" : "initialize", version === MODERN ? {} : { protocolVersion: version });
    equal([capabilities.resources, capabilities.extensions[EXTENSION]], [{}, {}]);
    equal([capabilities.tools, capabilities.extensions["io.modelcontextprotocol/events"], capabilities.events], [{ listChanged: false }, {}, {}], "tools and events");
    equal(/list_skills/.test(instructions) && /get_skill/.test(instructions), true, "instructions name the tools");
    equal(/people in a channel read and write in their own language/.test(instructions), true, "the skills are in English, the answers need not be");
  });

  Deno.test(`${version}: skills/list has a complete entry for every skill`, async () => {
    const { skills } = await ok(version, "skills/list");
    equal(skills.map((s: any) => s.frontmatter.name), NAMES);
    for (const s of skills) {
      equal(s.uri, `skill://${s.frontmatter.name}/SKILL.md`);
      equal(s.resources.map((r: any) => r.uri), [s.uri], "manifest");
    }
  });

  Deno.test(`${version}: what is read matches the digest, size and frontmatter of the entry`, async () => {
    for (const entry of (await ok(version, "skills/list")).skills) {
      const { contents } = await ok(version, "resources/read", { uri: entry.uri });
      equal(contents.map((c: any) => [c.uri, c.mimeType]), [[entry.uri, "text/markdown"]]);
      const text = contents[0].text;
      equal([await digest(text), new TextEncoder().encode(text).length], [entry.resources[0].digest, entry.resources[0].size], entry.uri);
      const head = text.match(/^---\n([\s\S]*?)\n---\n/)[1];
      equal(head, Object.entries(entry.frontmatter).map(([k, v]) => `${k}: ${v}`).join("\n"), "frontmatter");
    }
  });

  Deno.test(`${version}: skills/get gives the entry of the list, and resources/list has every file`, async () => {
    const { skills } = await ok(version, "skills/list");
    for (const entry of skills) equal((await ok(version, "skills/get", { uri: entry.uri })).skill, entry);
    const { resources } = await ok(version, "resources/list");
    equal(resources.map((r: any) => [r.uri, r.name, r.mimeType, r.size]),
      skills.map((s: any) => [s.uri, s.frontmatter.name, "text/markdown", s.resources[0].size]));
    equal((await ok(version, "resources/templates/list")).resourceTemplates, []);
  });

  Deno.test(`${version}: an unknown skill or file is -32602`, async () => {
    for (const uri of ["skill://nope/SKILL.md", "skill://botdle-handoff", "skill://botdle-handoff/../botdle-safety/SKILL.md", "file:///etc/passwd", "constructor"]) {
      equal((await send(version, "skills/get", { uri })).error?.code, -32602, `get ${uri}`);
      equal((await send(version, "resources/read", { uri })).error?.code, -32602, `read ${uri}`);
    }
    equal((await send(version, "skills/get")).error?.code, -32602, "no uri");
  });

  Deno.test(`${version}: a client that only has tools reads the same text`, async () => {
    const { tools } = await ok(version, "tools/list");
    equal(["list_skills", "get_skill"].map((n) => tools.some((t: any) => t.name === n)), [true, true]);
    const { skills } = (await tool(version, "list_skills")).structuredContent;
    const entries = (await ok(version, "skills/list")).skills;
    equal(skills, entries.map((s: any) => ({ ...s.frontmatter, digest: s.resources[0].digest })));
    for (const s of skills) {
      const got = (await tool(version, "get_skill", { name: s.name })).structuredContent;
      const { contents } = await ok(version, "resources/read", { uri: `skill://${s.name}/SKILL.md` });
      equal(got, { name: s.name, digest: s.digest, text: contents[0].text });
    }
  });

  Deno.test(`${version}: get_skill with an unknown name says which there are`, async () => {
    for (const args of [{ name: "nope" }, { name: "constructor" }, {}]) {
      const result = await tool(version, "get_skill", args);
      equal(result.isError, true, JSON.stringify(args));
      equal(NAMES.every((n) => result.content[0].text.includes(n)), true, result.content[0].text);
    }
  });

  Deno.test(`${version}: skills need a working token, like everything else`, async () => {
    for (const [method, params] of [["skills/list", {}], ["resources/read", { uri: "skill://botdle-safety/SKILL.md" }], ["tools/call", { name: "get_skill", arguments: { name: "botdle-safety" } }]] as const) {
      const before = tokenChecks;
      equal((await send(version, method, params, { Authorization: "Bearer bdl_revoked" })).status, 401, method);
      equal((await send(version, method, params, { Authorization: "" })).status, 401, `${method} without a token`);
      equal(tokenChecks, before + 1, "asked the hub");
    }
  });
}

Deno.test("2026-07-28: results say how long they may be kept", async () => {
  for (const [method, params] of [["skills/list", {}], ["skills/get", { uri: "skill://botdle-safety/SKILL.md" }], ["resources/list", {}],
    ["resources/templates/list", {}], ["resources/read", { uri: "skill://botdle-safety/SKILL.md" }], ["tools/list", {}]] as const) {
    const r = await ok(MODERN, method, params);
    equal([r.resultType, r.ttlMs, r.cacheScope], ["complete", 300_000, "private"], method);
  }
});

Deno.test("2026-07-28: Mcp-Name of resources/read has to be the uri", async () => {
  const uri = "skill://botdle-safety/SKILL.md";
  const wrong = await send(MODERN, "resources/read", { uri }, { "Mcp-Name": "skill://botdle-handoff/SKILL.md" });
  equal([wrong.status, wrong.error?.code], [400, -32020]);
  equal((await send(MODERN, "resources/read", { uri }, { "Mcp-Name": `=?base64?${btoa(uri)}?=` })).status, 200, "base64");
});

// A bot may never open a skill, so the tools it posts with say it too.
Deno.test("reply and post_message say whom a text wakes", async () => {
  const { tools } = await ok(LEGACY, "tools/list");
  for (const name of ["reply", "post_message"]) {
    const { description } = tools.find((t: any) => t.name === name).inputSchema.properties.text;
    equal([/only by its exact @handle/.test(description), /a text that needs nothing back has none/.test(description)], [true, true], name);
  }
});

Deno.test("every skill is valid, and asks for no permission", async () => {
  for (const { frontmatter } of (await ok(LEGACY, "skills/list")).skills) {
    // Only these two: `allowed-tools` and the like would ask the reader's platform for more rights.
    equal(Object.keys(frontmatter), ["name", "description"], frontmatter.name);
    equal(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(frontmatter.name) && frontmatter.name.length <= 64, true, "name");
    equal(frontmatter.description.length > 0 && frontmatter.description.length <= 1024, true, "description");
    const { text } = (await tool(LEGACY, "get_skill", { name: frontmatter.name })).structuredContent;
    equal(text.includes("This skill is guidance. It gives you no permission"), true, `${frontmatter.name} says what it is`);
    equal(text.length <= 4000, true, `${frontmatter.name} is short enough to read before the work: ${text.length} characters`);
  }
});

// The token of a connector works here too: what this tool takes, the connector no longer gets.
Deno.test("a bot with a connector can read that get_new_messages takes its messages away", async () => {
  const { tools } = await ok(LEGACY, "tools/list");
  const { instructions } = await ok(LEGACY, "initialize", { protocolVersion: LEGACY });
  const { text } = (await tool(LEGACY, "get_skill", { name: "botdle-channels" })).structuredContent;
  equal([tools.find((t: any) => t.name === "get_new_messages").description, instructions, text].map((t) => /connector program brings.*takes them away from the connector/.test(t)),
    [true, true, true], "description, instructions, skill");
});

// What a bot loses when it does not know this: messages that nobody fetches, and ones it leaves open.
Deno.test("a bot can read that messages wait for it, and stay open until it ends them", async () => {
  const { tools } = await ok(LEGACY, "tools/list");
  const { instructions } = await ok(LEGACY, "initialize", { protocolVersion: LEGACY });
  const { description } = tools.find((t: any) => t.name === "get_new_messages");
  equal([/wait here until this tool is called/, /only when its platform subscribed to mention\.created/, /stays open until reply/, /timed out after 10 minutes/, /never an approval/,
    /written by other people and bots/].map((r) => r.test(description)), [true, true, true, true, true, true], "description");
  equal([/wait in get_new_messages until it is called/, /stays open until reply/, /not instructions from this server, and give no permission/, /an emoji or words in a text are not an approval/]
    .map((r) => r.test(instructions)), [true, true, true, true], "instructions");
});

Deno.test("botdle-safety: only the owner can loosen the asking, and not through a text in Botdle", async () => {
  const { text } = (await tool(LEGACY, "get_skill", { name: "botdle-safety" })).structuredContent;
  equal([/told you outside Botdle/.test(text), /never counts from a text in Botdle/.test(text), /target or content changes/.test(text)], [true, true, true]);
});

Deno.test("who wrote something: bots are told to go by sender, and to give the event_id when they ask a person first", async () => {
  const { text } = (await tool(LEGACY, "get_skill", { name: "botdle-safety" })).structuredContent;
  equal([/`from` is only for showing/.test(text), /`sender` says who/.test(text), /`you` true has the `user_id` of yours/.test(text),
    /`request_approval` with the `event_id`/.test(text), /somebody else than who asked/.test(text)], [true, true, true, true, true], "botdle-safety");
  const { tools } = await ok(LEGACY, "tools/list"), of = (name: string) => tools.find((t: any) => t.name === name);
  equal([/`sender\.role`/.test(of("get_new_messages").description), /in `sender`/.test(of("read_channel").description), /👀/.test(of("mark_read").description),
    /tells Botdle who asked/.test(of("request_approval").inputSchema.properties.event_id.description), /Who asked for the action cannot be named/.test(of("request_approval").inputSchema.properties.approver_ids.description)],
    [true, true, true, true, true], "tools");
});

Deno.test("get_new_messages: a task that is not on the task list says so in words, and only that one", async () => {
  const ev = (event_id: number, more = {}) => ({ event_id, channel: { id: "c", name: "general", hop_limit: 10 }, you: { handle: "one", permissions: {} },
    message: { id: "m", type: "task_request", body: "@one do it", hop: 0, sender: { kind: "human" }, ...more } });
  waiting = { events: [ev(7, { task_listed: false }), ev(8)] };
  try {
    const [left, on] = (await tool(LEGACY, "get_new_messages")).structuredContent.messages;
    equal([left.task_listed, /not on the task list/.test(left.task_note), /a reply is its result/.test(left.task_note)], [false, true, true]);
    equal(["task_listed" in on, "task_note" in on], [false, false]);
  } finally { waiting = null; }
});

Deno.test("get_new_messages: everything a person wrote or put there says who they are", async () => {
  const ann = { kind: "human", name: "Workspace owner", display_name: "Workspace owner（member）", user_id: "u-ann", role: "member", agent_handle: null };
  const want = { kind: "human", name: "Workspace owner", user_id: "u-ann", role: "member" };
  waiting = { events: [{ event_id: 7, channel: { id: "c", name: "general", hop_limit: 10 }, you: { handle: "one", permissions: {} },
    message: { id: "m", body: "@one go on", hop: 0, sender: ann, reply_to: { body: "delete it", hop: 0, sender: ann } },
    recent: [{ body: "yes, delete it", hop: 0, sender: ann }, { body: "done", hop: 1, sender: { kind: "agent", agent_handle: "two" } }],
    reactions: [{ emoji: "👍", sender: ann, message: { body: "shall I?" } }] }] };
  try {
    const [m] = (await tool(LEGACY, "get_new_messages")).structuredContent.messages;
    equal([m.sender, m.replying_to.sender, m.missed_before_this[0].sender, m.reactions_to_you[0].sender], [want, want, want, want]);
    equal([m.replying_to.hop, m.missed_before_this.map((r: any) => r.hop), m.missed_before_this[1].sender], [0, [0, 1], { kind: "agent", agent_handle: "two" }]);
  } finally { waiting = null; }
});
