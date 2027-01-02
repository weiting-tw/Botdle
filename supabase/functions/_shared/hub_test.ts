// deno test --no-lock --allow-env supabase/functions/_shared/hub_test.ts
// What the api and mcp functions both do with their key, with a token and with files, asked of each through its own requests.
function equal(got: unknown, want: unknown, what = "") {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

const BASE = "http://supabase.test", NOW = Date.parse("2027-01-01T00:00:00Z"), EXPIRES = "2027-01-01T01:00:00.000Z";
Date.now = () => NOW;
const KEYS = ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS"], R2 = ["R2_ENDPOINT", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"];
Deno.env.set("SUPABASE_URL", BASE);
Deno.env.set("SUPABASE_ANON_KEY", "public");
const r2 = (on: boolean) => R2.forEach((n) => on ? Deno.env.set(n, n === "R2_ENDPOINT" ? "https://r2.test" : "x") : Deno.env.delete(n));
r2(false);

type Ask = { to: string; body: any; key: string | null };
let answers: Record<string, unknown> = {}, asked: Ask[] = [], logged: unknown[][] = [];
// Where files are: each can be opened at once, but those in `lost`.
let lost: string[] = [];
const signed = (path: string, bucket = "attachments") => `${BASE}/storage/v1/object/sign/${bucket}/${path}?token=t`;
globalThis.fetch = async (input: any, init?: any) => {
  const req = new Request(input, init), url = new URL(req.url), to = url.pathname.replace("/rest/v1/rpc/", "").replace("/storage/v1/object/", "");
  if (url.origin !== BASE) throw new Error(`unexpected request: ${req.method} ${req.url}`);
  const text = await req.text(), body = text ? JSON.parse(text) : null;
  asked.push({ to, body, key: req.headers.get("apikey") });
  const a = answers[to];
  if (a !== undefined) return a instanceof Response ? a.clone() : Response.json(a);
  if (to.startsWith("sign/")) {
    return Response.json(body.paths.map((path: string) => lost.includes(path)
      ? { path, signedURL: null, error: "Either the object does not exist or you do not have access to it" }
      : { path, signedURL: `/object/${to}/${path}?token=t`, error: null }));
  }
  return Response.json({});
};
const fails = (code: string, message: string, status = 400) => Response.json({ code, message, details: null, hint: null }, { status });

type Handler = (req: Request) => Promise<Response>;
// The function as it starts with these keys in its environment.
async function start(load: () => Promise<unknown>, env: Record<string, string> = { SUPABASE_SERVICE_ROLE_KEY: "service-test" }): Promise<Handler> {
  for (const k of KEYS) env[k] === undefined ? Deno.env.delete(k) : Deno.env.set(k, env[k]);
  let handler!: Handler;
  (Deno as any).serve = (h: Handler) => void (handler = h);
  await load();
  return handler;
}
const api = await start(() => import("../api/index.ts")), mcp = await start(() => import("../mcp/index.ts"));

// What the hub and Storage are asked while it runs, without the check of the bot's token, and what goes to the log.
async function during<T>(says: Record<string, unknown>, run: () => Promise<T>): Promise<T> {
  const error = console.error;
  [answers, asked, logged] = [says, [], []];
  console.error = (...a: unknown[]) => void logged.push(a);
  try {
    return await run();
  } finally {
    console.error = error;
  }
}
const calls = (...not: string[]) => asked.filter((a) => !["hub_bot_check", "hub_poll", ...not].includes(a.to)).map((a) => [a.to, a.body]);

async function http(h: Handler, method: string, path: string, token = "bdl_test", body?: unknown) {
  const res = await h(new Request(`${BASE}/functions/v1${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() };
}
const tool = (h: Handler, name: string, args: unknown = {}, token?: string) =>
  http(h, "POST", "/mcp", token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });

// ---- the key ----
const started: [Record<string, string>, string, () => Promise<unknown>, () => Promise<unknown>][] = [
  [{ SUPABASE_SERVICE_ROLE_KEY: "old", SUPABASE_SECRET_KEYS: '{"default":"new"}' }, "old", () => import("../api/index.ts?1"), () => import("../mcp/index.ts?1")],
  [{ SUPABASE_SERVICE_ROLE_KEY: "", SUPABASE_SECRET_KEYS: '{"first":"a","default":"new"}' }, "new", () => import("../api/index.ts?2"), () => import("../mcp/index.ts?2")],
  [{ SUPABASE_SECRET_KEYS: '{"first":"a","second":"b"}' }, "a", () => import("../api/index.ts?3"), () => import("../mcp/index.ts?3")],
];
Deno.test("the key: the older variable first, then the one called default, then the first", async () => {
  for (const [env, key, loadApi, loadMcp] of started) {
    const a = await start(loadApi, env), m = await start(loadMcp, env);
    await during({ hub_poll: { events: [] } }, async () => {
      equal((await http(a, "GET", "/api/v1/events")).status, 200, "api");
      equal((await tool(m, "get_new_messages")).status, 200, "mcp");
      equal(asked.map((x) => [x.to, x.key]), [["hub_poll", key], ["hub_bot_check", key], ["hub_poll", key]]);
    });
  }
});

Deno.test("without a key, or with one that can't be read, neither function starts", async () => {
  const why = async (load: () => Promise<unknown>, env: Record<string, string>) => await start(load, env).then(() => "started", (e) => `${e.name}: ${e.message}`);
  for (const load of [() => import("../api/index.ts?4"), () => import("../mcp/index.ts?4")]) equal(await why(load, {}), "Error: no service key in environment");
  for (const load of [() => import("../api/index.ts?5"), () => import("../mcp/index.ts?5")]) equal((await why(load, { SUPABASE_SECRET_KEYS: "{" })).split(":")[0], "SyntaxError");
});

// ---- what a token says ----
// As a JWT has it: UTF-8, - and _ for + and /, and no = at the end.
const jwt = (claims: unknown) => `e30.${btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(claims)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.x`;
const user = { "/auth/v1/user": { id: "u" } };

Deno.test("api: a token with a client_id is an assistant's, not a person's; one that can't be read has none", async () => {
  // Every length of padding, and both letters that differ from plain base64.
  const clients = ["c", "cc", "ccc", "cccc", "~~~???>>>"];
  equal([/-/, /_/].map((r) => clients.some((c) => r.test(jwt({ client_id: c, x: "ÿ?~" })))), [true, true], "the tokens have - and _");
  await during({ ...user, hub_mcp_workspaces: { ok: 1 } }, async () => {
    for (const client_id of clients) {
      equal(await http(api, "POST", "/api/owner/mcp/workspaces", jwt({ client_id, x: "ÿ?~" }), {}),
        { status: 403, body: { error: "forbidden", message: "OAuth clients cannot use owner actions", reason: "person_only" } }, client_id);
    }
    for (const token of [jwt({ session_id: "s" }), jwt({ client_id: "" }), "no-dots", "a.!!!.c", `e30.${btoa("{")}.x`]) {
      equal(await http(api, "POST", "/api/owner/mcp/workspaces", token, {}), { status: 200, body: { ok: 1 } }, token);
    }
  });
});

Deno.test("mcp: client_id and session_id of the token go to the hub; without a client_id it is no assistant's", async () => {
  await during({ ...user, hub_mcp_token_for: { token: "bdl_x" }, hub_poll: { events: [] } }, async () => {
    for (const [claims, p_client_id, p_session_id] of [
      [{ client_id: "c", session_id: "s" }, "c", "s"], [{ client_id: "~~~???>>>", session_id: "ss" }, "~~~???>>>", "ss"], [{ client_id: "cc" }, "cc", null], [{ client_id: "ccc", session_id: 7 }, "ccc", null],
    ] as const) {
      asked = [];
      equal((await tool(mcp, "get_new_messages", {}, jwt(claims))).status, 200);
      equal(asked.filter((a) => a.to === "hub_mcp_token_for").map((a) => a.body), [{ p_user_id: "u", p_client_id, p_session_id }]);
    }
    for (const token of [jwt({ session_id: "s" }), jwt({ client_id: "" }), jwt({ client_id: 7 }), "no-dots", "a.!!!.c", `e30.${btoa("{")}.x`]) {
      equal(await tool(mcp, "get_new_messages", {}, token),
        { status: 401, body: { error: "unauthorized", message: "use an OAuth sign-in from your MCP client, or a bot token" } }, token);
    }
  });
});

// ---- files of messages ----
const file = (path: unknown) => ({ path, name: "a.png", mime: "image/png", size: 3 });
const withUrl = (path: string, url = signed(path)) => ({ ...file(path), url, url_expires_at: EXPIRES });
// One message that answers another, with two before it; the first of them is also the one it answers.
const poll = () => ({ events: [{
  event_id: 1, channel: { id: "c", name: "general" },
  message: { id: "m1", body: "hi", attachments: "old", reply_to: { id: "m2", body: "before" } },
  recent: [{ id: "m2", body: "before" }, { id: "m3", body: "earlier" }, { body: "no id" }],
}] });
// The files of m1, of what it answers, and of the ones before it, as either function says them.
const ways: [string, () => Promise<{ status: number; body: any }>, (body: any) => unknown[]][] = [
  ["api", () => http(api, "GET", "/api/v1/events"), ({ events: [e] }) => [e.message.attachments, e.message.reply_to.attachments, ...e.recent.slice(0, 2).map((r: any) => r.attachments)]],
  ["mcp", () => tool(mcp, "get_new_messages"), (b) => {
    const m = b.result.structuredContent.messages[0]; // what has no files has no list here, but the message itself
    return [m.attachments, m.replying_to.attachments ?? [], ...m.missed_before_this.slice(0, 2).map((r: any) => r.attachments ?? [])];
  }],
];
const ofMessages = ["hub_message_attachments", { p_message_ids: ["m1", "m2", "m3"] }];

for (const [who, get, lists] of ways) {
  const files = { m1: [file("ch/a.png"), file("ch/b.png")], m2: [file("ch/a.png")] };
  const ok = async (says: Record<string, unknown>, want: unknown[]) => {
    const r = await get();
    equal([r.status, lists(r.body)], [200, want], JSON.stringify(says));
  };

  Deno.test(`${who}: messages get their files with links, each message and each file asked for once`, async () => {
    const says = { hub_poll: poll(), hub_message_attachments: files };
    await during(says, async () => {
      await ok(says, [[withUrl("ch/a.png"), withUrl("ch/b.png")], [withUrl("ch/a.png")], [withUrl("ch/a.png")], []]);
      equal(calls("hub_ack", "hub_report_status"), [ofMessages, ["sign/attachments", { expiresIn: 3600, paths: ["ch/a.png", "ch/b.png"] }]]);
      equal(logged, []);
    });
  });

  Deno.test(`${who}: with no files, or no messages, nothing more is asked`, async () => {
    for (const found of [{}, { m1: [] }, null]) {
      const says = { hub_poll: poll(), hub_message_attachments: found };
      await during(says, async () => {
        await ok(says, [[], [], [], []]);
        equal(calls("hub_ack", "hub_report_status"), [ofMessages]);
      });
    }
    for (const events of [[], [{ event_id: 1, channel: { id: "c", name: "general" } }]]) {
      await during({ hub_poll: { events } }, async () => {
        equal((await get()).status, 200);
        equal(calls("hub_ack", "hub_report_status"), []);
      });
    }
  });

  Deno.test(`${who}: an entry without a path, and files that are not a list, stay as they are`, async () => {
    const odd = [file(7), null, file("ch/a.png")], says = { hub_poll: poll(), hub_message_attachments: { m1: odd, m3: [file(null)] } };
    await during(says, async () => {
      await ok(says, [[file(7), null, withUrl("ch/a.png")], [], [], [file(null)]]);
      equal(calls("hub_ack", "hub_report_status")[1], ["sign/attachments", { expiresIn: 3600, paths: ["ch/a.png"] }]);
    });
  });

  Deno.test(`${who}: a file that Storage doesn't have comes without a link, the others with one`, async () => {
    lost = ["ch/b.png"];
    try {
      const says = { hub_poll: poll(), hub_message_attachments: files };
      await during(says, async () => {
        await ok(says, [[withUrl("ch/a.png"), file("ch/b.png")], [withUrl("ch/a.png")], [withUrl("ch/a.png")], []]);
        equal(logged, []);
      });
    } finally {
      lost = [];
    }
  });

  Deno.test(`${who}: when Storage fails, files come without links and it is logged`, async () => {
    const says = { hub_poll: poll(), hub_message_attachments: files, "sign/attachments": Response.json({ message: "down" }, { status: 500 }) };
    await during(says, async () => {
      await ok(says, [files.m1, files.m2, files.m2, []]);
      equal(logged.map(([what, e]: any[]) => [what, e.message]), [["createSignedUrls", "down"]]);
    });
  });

  Deno.test(`${who}: files in R2 get a link of the hub, only the others one of Storage`, async () => {
    r2(true);
    try {
      const end = NOW / 1000 + 3600, place = "attachments/ch/a.png";
      const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("service-test"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const s = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`botdle file link\nGET\n${place}\n${end}`)))))
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const a = withUrl("ch/a.png", `${BASE}/functions/v1/api/files/${place}?e=${end}&s=${s}`);
      const inR2 = ["hub_files_in_r2", { p_bucket: "attachments", p_paths: ["ch/a.png", "ch/b.png"] }];
      let says: Record<string, unknown> = { hub_poll: poll(), hub_message_attachments: files, hub_files_in_r2: ["ch/a.png"] };
      await during(says, async () => {
        await ok(says, [[a, withUrl("ch/b.png")], [a], [a], []]);
        equal(calls("hub_ack", "hub_report_status"), [ofMessages, inR2, ["sign/attachments", { expiresIn: 3600, paths: ["ch/b.png"] }]]);
      });
      says = { hub_poll: poll(), hub_message_attachments: { m2: files.m2 }, hub_files_in_r2: ["ch/a.png"] };
      await during(says, async () => {
        await ok(says, [[], [a], [a], []]);
        equal(calls("hub_ack", "hub_report_status").map(([to]) => to), ["hub_message_attachments", "hub_files_in_r2"], "Storage is not asked");
      });
    } finally {
      r2(false);
    }
  });
}

// Each says an error of the hub in its own way, also one that comes while it looks for files.
const REFUSALS: [string, number, string, string, string][] = [ // what the database says; the api's status, code and text; the text of mcp
  ["42501", 403, "forbidden", "no", "not allowed: no"],
  ["P0002", 404, "not_found", "no", "not found: no"],
  ["XX000", 500, "internal_error", "internal error", "internal error in Botdle, not in the arguments; the call may not have taken effect"],
];
Deno.test("an error while files are looked up is said as each function says errors", async () => {
  r2(true);
  try {
    for (const fn of ["hub_message_attachments", "hub_files_in_r2"]) {
      for (const [code, status, error, message, text] of REFUSALS) {
        const says = () => ({ hub_poll: poll(), hub_message_attachments: { m1: [file("ch/a.png")] }, [fn]: fails(code, "no") });
        const logs = code === "XX000" ? [fn] : [];
        await during(says(), async () => {
          equal(await ways[0][1](), { status, body: { error, message, ...(code === "XX000" && { reason: "server_error" }) } }, `api, ${fn}`);
          equal(logged.map(([what]) => what), logs, "the api's log");
        });
        await during(says(), async () => {
          const r = await ways[1][1]();
          equal([r.status, r.body.result.isError, r.body.result.content[0].text], [200, true, text], `mcp, ${fn}`);
          equal(logged.map(([what]) => what), logs, "the log of mcp");
        });
      }
    }
    await during({ hub_poll: poll(), hub_message_attachments: fails("28000", "revoked") }, async () => {
      equal(await ways[0][1](), { status: 401, body: { error: "unauthorized", message: "revoked" } });
      equal(await ways[1][1](), { status: 401, body: { error: "unauthorized", message: "this bot's credential is revoked or unknown; sign in again or ask the owner to reconnect it" } });
    });
  } finally {
    r2(false);
  }
});

Deno.test("api: links for the files of one event, and of others it names", async () => {
  const id = "11111111-2222-4333-8444-555555555555";
  await during({ hub_event_attachments: { attachments: [file("ch/a.png")] }, hub_event_files: { [id]: [file("ch/b.png")] } }, async () => {
    equal(await http(api, "POST", "/api/v1/events/5/attachments", undefined, { message_ids: [id] }),
      { status: 200, body: { attachments: [withUrl("ch/a.png")], files: { [id]: [withUrl("ch/b.png")] } } });
    equal(calls().at(-1), ["sign/attachments", { expiresIn: 3600, paths: ["ch/a.png", "ch/b.png"] }]);
  });
});

Deno.test("api: a person gets links for the files of messages and for bots' pictures, each from its bucket", async () => {
  const rows = [{ id: "m", workspace_id: "w", channel_id: "c", attachments: [file("w/c/a.png"), file("w/other/b.png")] }];
  await during({ ...user, "/rest/v1/messages": rows, icon_files_for_me: ["b/i.png", "b/gone.png"] }, async () => {
    lost = ["b/gone.png"];
    try {
      equal(await http(api, "POST", "/api/owner/attachments/urls", jwt({}), { message_ids: ["11111111-2222-4333-8444-555555555555"] }),
        { status: 200, body: { urls: { "w/c/a.png": signed("w/c/a.png") }, expires_in: 3600, direct: false } });
      equal(await http(api, "POST", "/api/owner/icons/urls", jwt({}), { paths: ["b/i.png", "b/gone.png"] }),
        { status: 200, body: { urls: { "b/i.png": signed("b/i.png", "bot-icons") }, expires_in: 3600 } });
    } finally {
      lost = [];
    }
  });
});

Deno.test("mcp: read_channel and get_attachment give files with links", async () => {
  await during({ hub_bot_channels: { channels: [{ id: "c", name: "general" }] }, hub_bot_read: [{ id: "m1", body: "hi" }], hub_message_attachments: { m1: [file("ch/a.pdf")] },
    hub_bot_attachment: { ...file("ch/a.pdf"), mime: "application/pdf" } }, async () => {
    equal((await tool(mcp, "read_channel", { channel: "general" })).body.result.structuredContent.messages[0].attachments, [withUrl("ch/a.pdf")]);
    equal((await tool(mcp, "get_attachment", { path: "ch/a.pdf" })).body.result.structuredContent.attachment, { ...withUrl("ch/a.pdf"), mime: "application/pdf" });
  });
});
