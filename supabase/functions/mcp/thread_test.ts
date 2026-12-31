// deno test --no-lock --allow-env supabase/functions/mcp/thread_test.ts
// Threads: what read_channel asks the hub for, and how a bot learns which thread a message is in.
function equal(got: unknown, want: unknown, what = "") {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

const BASE = "http://supabase.test";
let answers: Record<string, unknown> = {}, asked: [string, any][] = []; // of the hub's functions
globalThis.fetch = async (input: any, init?: any) => {
  const req = new Request(input, init), url = new URL(req.url), fn = url.pathname.replace("/rest/v1/rpc/", "");
  if (url.origin !== BASE || fn === url.pathname) throw new Error(`unexpected request: ${req.method} ${req.url}`);
  asked.push([fn, await req.json()]);
  const a = answers[fn] ?? {};
  return a instanceof Response ? a.clone() : Response.json(a);
};
Deno.env.set("SUPABASE_URL", BASE);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-test");
let handler!: (req: Request) => Promise<Response>;
(Deno as any).serve = (h: typeof handler) => void (handler = h);
await import("./index.ts");

async function call(name: string, args: Record<string, unknown> = {}) {
  const headers = { Authorization: "Bearer bdl_test", "Content-Type": "application/json", "MCP-Protocol-Version": "2025-06-18" };
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  const res = await handler(new Request(`${BASE}/functions/v1/mcp`, { method: "POST", headers, body }));
  return (await res.json()).result;
}
async function withHub(says: Record<string, unknown>, run: (asked: [string, any][]) => Promise<void>) {
  answers = { hub_bot_channels: { channels: [{ id: "c", name: "general" }] }, hub_bot_read: [], ...says };
  await run(asked = []);
}
const readArgs = (asked: [string, any][]) => asked.filter(([fn]) => fn === "hub_bot_read").map(([, body]) => body);
const ROOT = "11111111-2222-4333-8444-555555555555";
const fails = (code: string, message: string, status: number) => Response.json({ code, message, details: null, hint: null }, { status });

Deno.test("without thread the hub is asked as before", async () => {
  for (const [args, p_limit] of [[{}, 20], [{ limit: 5 }, 5], [{ thread: null }, 20]] as const) {
    await withHub({}, async (asked) => {
      await call("read_channel", { channel: "general", ...args });
      equal(readArgs(asked), [{ p_token: "bdl_test", p_channel_id: "c", p_limit }]);
    });
  }
});

Deno.test("with thread the hub is asked for that thread, with its own default limit", async () => {
  for (const [args, p_limit] of [[{}, null], [{ limit: 30 }, 30], [{ limit: 99 }, 50]] as const) {
    await withHub({}, async (asked) => {
      await call("read_channel", { channel: "general", thread: ROOT, ...args });
      equal(readArgs(asked), [{ p_token: "bdl_test", p_channel_id: "c", p_limit, p_thread_root_id: ROOT }]);
    });
  }
});

Deno.test("a thread that is not an id is refused before the channel is read", async () => {
  for (const thread of ["", "latest", `${ROOT}x`, 7]) {
    await withHub({}, async (asked) => {
      const r = await call("read_channel", { channel: "general", thread });
      equal([r.isError, r.content[0].text], [true, "thread must be the id of the message the thread hangs from"], String(thread));
      equal(asked.map(([fn]) => fn).filter((fn) => fn !== "hub_bot_check"), [], "nothing else asked");
    });
  }
});

Deno.test("no such thread: the refusal says only that it is not in that channel", async () => {
  await withHub({ hub_bot_read: fails("P0002", "no such thread in that channel", 400) }, async () => {
    const r = await call("read_channel", { channel: "general", thread: ROOT });
    equal([r.isError, r.content[0].text], [true, "not found: no such thread in that channel"]);
  });
});

Deno.test("a database from before threads: an error, not the whole channel", async () => {
  const error = console.error;
  console.error = () => {};
  try {
    await withHub({ hub_bot_read: fails("PGRST202", "Could not find the function public.hub_bot_read", 404) }, async (asked) => {
      const r = await call("read_channel", { channel: "general", thread: ROOT });
      equal([r.isError, /^internal error in Botdle/.test(r.content[0].text), /hub_bot_read/.test(r.content[0].text)], [true, true, false]);
      equal(readArgs(asked).length, 1, "not asked again without the thread");
    });
  } finally {
    console.error = error;
  }
});

Deno.test("get_new_messages says which thread a message is in, and only when it is in one", async () => {
  const event = (event_id: number, thread_root_id: string | null | undefined) => ({ event_id, channel: { id: "c", name: "general" }, message: { id: `m${event_id}`, body: "hi", thread_root_id } });
  await withHub({ hub_poll: { events: [event(1, ROOT), event(2, null), event(3, undefined)] } }, async () => {
    const { messages } = (await call("get_new_messages")).structuredContent;
    equal(messages.map((m: any) => ["thread_root_id" in m, m.thread_root_id]), [[true, ROOT], [false, undefined], [false, undefined]]);
  });
});
