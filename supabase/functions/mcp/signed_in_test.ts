// deno test --no-lock --allow-env supabase/functions/mcp/signed_in_test.ts
// What an assistant that signed in with OAuth is told when the hub has no bot for that sign-in any more.
function equal(got: unknown, want: unknown, what = "") {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

const BASE = "http://supabase.test", JWT = `e30.${btoa(JSON.stringify({ client_id: "c", session_id: "s" }))}.x`;
let refusal = "";
globalThis.fetch = async (input: any, init?: any) => {
  const req = new Request(input, init), path = new URL(req.url).pathname;
  await req.body?.cancel();
  if (path === "/auth/v1/user") return Response.json({ id: "u" });
  if (path === "/rest/v1/rpc/hub_mcp_token_for") return Response.json({ code: "28000", message: refusal }, { status: 403 });
  throw new Error(`unexpected request: ${req.method} ${req.url}`);
};
Deno.env.set("SUPABASE_URL", BASE);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-test");
let handler!: (req: Request) => Promise<Response>;
(Deno as any).serve = (h: typeof handler) => void (handler = h);
await import("./index.ts");

async function ask(message: string) {
  refusal = message;
  const res = await handler(new Request(`${BASE}/functions/v1/mcp`, { method: "POST", headers: { Authorization: `Bearer ${JWT}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }));
  return { status: res.status, signIn: res.headers.get("WWW-Authenticate"), message: (await res.json()).message as string };
}

Deno.test("a sign-in from before its person picked another workspace: 401, and why, without the workspace's name", async () => {
  const moved = await ask('mcp_moved: now in "Secret Lab"'), revoked = await ask("connector revoked");
  equal([moved.status, moved.signIn], [401, revoked.signIn], "a client starts the sign-in as for any other 401");
  equal(moved.signIn, `Bearer resource_metadata="${BASE}/functions/v1/mcp/.well-known/oauth-protected-resource"`);
  equal([/another workspace/, /sign in to Botdle again/].map((r) => r.test(moved.message)), [true, true], moved.message);
  equal(/Secret Lab|mcp_moved/.test(moved.message), false, "nothing the database wrote");
});

Deno.test("any other refusal says what it always said", async () => {
  for (const message of ["connector revoked", "it was mcp_moved: once"]) {
    const r = await ask(message);
    equal([r.status, r.message], [401, "this bot's credential is revoked or unknown; sign in again or ask the owner to reconnect it"], message);
  }
});
