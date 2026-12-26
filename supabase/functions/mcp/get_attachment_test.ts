// deno test --no-lock --allow-env supabase/functions/mcp/get_attachment_test.ts
function equal(got: unknown, want: unknown, what = "") {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

const BASE = "http://supabase.test";
const file = (name: string, mime: string, body: string) => ({
  att: { path: `ch/${name}`, name, mime, size: new TextEncoder().encode(body).length }, body,
});
const image = file("a.png", "image/png", "\x01\x02png-bytes");
const note = file("a.txt", "text/plain", "hello\n第二行\n");
const pdf = file("a.pdf", "application/pdf", "%PDF-1.7");
const files = [image, note, pdf];
const signedUrl = (path: string) => `${BASE}/storage/v1/object/sign/attachments/${path}?token=t`;
let downloads: string[] = [];
let signing = true;

// Everything index.ts would reach over the network; an unknown URL throws.
globalThis.fetch = async (input: any, init?: any) => {
  const req = new Request(input, init);
  const path = req.url.startsWith(BASE) ? new URL(req.url).pathname : req.url;
  const body = req.method === "POST" ? await req.json() : null;
  if (path === "/rest/v1/rpc/hub_bot_check") return Response.json({});
  if (path === "/rest/v1/rpc/hub_bot_channels") return Response.json({ you: { handle: "test" }, channels: [{ name: "general" }] });
  if (path === "/rest/v1/rpc/hub_bot_people") return Response.json({});
  if (path === "/rest/v1/rpc/hub_bot_attachment") return Response.json(files.find((f) => f.att.path === body.p_path)!.att);
  if (path === "/storage/v1/object/sign/attachments") {
    if (!signing) return Response.json({ message: "down" }, { status: 500 });
    return Response.json(body.paths.map((p: string) => ({ path: p, signedURL: `/object/sign/attachments/${p}?token=t`, error: null })));
  }
  const found = files.find((f) => path === `/storage/v1/object/attachments/${f.att.path}`);
  if (found && req.method === "GET") {
    downloads.push(found.att.path);
    return new Response(found.body, { headers: { "Content-Type": found.att.mime } });
  }
  throw new Error(`unexpected request: ${req.method} ${req.url}`);
};

Deno.env.set("SUPABASE_URL", BASE);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-test");
let handler!: (req: Request) => Promise<Response>;
(Deno as any).serve = (h: typeof handler) => void (handler = h);
await import("./index.ts");

async function rpc(version: string, method: string, params: Record<string, unknown> = {}): Promise<any> {
  const headers: Record<string, string> = { Authorization: "Bearer bdl_test", "Content-Type": "application/json", "MCP-Protocol-Version": version };
  const modern = version === "2026-07-28";
  if (modern) {
    headers["Mcp-Method"] = method;
    if (typeof params.name === "string") headers["Mcp-Name"] = params.name;
    params = { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} } };
  }
  const res = await handler(new Request(`${BASE}/functions/v1/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }));
  const out = await res.json();
  equal([res.status, out.error], [200, undefined], method);
  if (modern) equal(out.result.resultType, "complete", "resultType");
  return out.result;
}

async function call(version: string, name: string, args: Record<string, unknown> = {}) {
  const result = await rpc(version, "tools/call", { name, arguments: args });
  equal(result.isError, undefined, JSON.stringify(result.content));
  return result;
}

async function view(version: string, f: typeof image) {
  downloads = [];
  return await call(version, "get_attachment", { path: f.att.path });
}

for (const version of ["2025-06-18", "2026-07-28"]) {
  // Clients that see structuredContent may show only that and drop the image block.
  Deno.test(`${version}: an image comes back as content only, without structuredContent`, async () => {
    const result = await view(version, image);
    equal("structuredContent" in result, false, "has structuredContent");
    equal(result.content.map((c: any) => c.type), ["image", "text"], "content types");
    equal([result.content[0].mimeType, result.content[0].data], ["image/png", btoa(image.body)], "image");
    equal(JSON.parse(result.content[1].text).attachment.url, signedUrl(image.att.path), "url");
  });

  Deno.test(`${version}: the text beside an image points to attachment.url`, async () => {
    const result = await view(version, image);
    const text = JSON.parse(result.content.find((c: any) => c.type === "text").text);
    equal([/attachment\.url/.test(text.note), /one hour/.test(text.note)], [true, true], "note");
  });

  Deno.test(`${version}: without a signed url the image comes without the hint`, async () => {
    signing = false;
    try {
      const result = await view(version, image);
      equal(result.content.map((c: any) => c.type), ["image", "text"], "content types");
      equal(JSON.parse(result.content[1].text), { attachment: image.att }, "text");
    } finally {
      signing = true;
    }
  });

  Deno.test(`${version}: a text file comes back as text and matching structuredContent`, async () => {
    const result = await view(version, note);
    const s = result.structuredContent;
    equal(result.content.map((c: any) => c.type), ["text"], "content types");
    equal([s.text, s.truncated, s.attachment.url], [note.body, false, signedUrl(note.att.path)]);
    equal(JSON.parse(result.content[0].text), s, "text block");
  });

  Deno.test(`${version}: a PDF comes back as a url and note, without a download`, async () => {
    const result = await view(version, pdf);
    const s = result.structuredContent;
    equal(result.content.map((c: any) => c.type), ["text"], "content types");
    equal([s.attachment.url, typeof s.note, "text" in s], [signedUrl(pdf.att.path), "string", false]);
    equal(JSON.parse(result.content[0].text), s, "text block");
    equal(downloads, [], "downloads");
  });

  Deno.test(`${version}: list_channels has structuredContent equal to its text block`, async () => {
    const result = await call(version, "list_channels");
    equal(result.structuredContent.channels[0].name, "general");
    equal(JSON.parse(result.content[0].text), result.structuredContent);
  });

  Deno.test(`${version}: the description of get_attachment warns about sharing the link`, async () => {
    const { tools } = await rpc(version, "tools/list");
    const { description } = tools.find((t: any) => t.name === "get_attachment");
    equal(description.includes("The link works for anyone who has it, without signing in: posting it or passing it to another service gives them the file."), true, description);
  });

  // A tool that declares outputSchema must return structuredContent, which an image result does not.
  Deno.test(`${version}: no tool declares outputSchema`, async () => {
    const { tools } = await rpc(version, "tools/list");
    equal(tools.some((t: any) => t.name === "get_attachment"), true, "get_attachment listed");
    equal(tools.filter((t: any) => "outputSchema" in t).map((t: any) => t.name), []);
  });
}
