// Botdle MCP front door (Cloudflare Worker, free plan).
//
// Why: Supabase's domain can't serve files at its root, so MCP clients that
// look for sign-in information only at the standard root addresses
// (/.well-known/oauth-protected-resource, /.well-known/oauth-authorization-server)
// can't find it, and some (Gemini) then refuse the server. This Worker gives
// the MCP its own address where those files exist, and passes every MCP call
// through to the Supabase Edge Function unchanged.
//
// Deploy: Cloudflare dashboard → Workers & Pages → Create → "Hello World"
// Worker → Edit code → paste this file → Deploy. The MCP address is then
// https://<worker-name>.<your-subdomain>.workers.dev/mcp
const SUPABASE = "https://rccnjvmhmorgtmeymwti.supabase.co";
const UPSTREAM = `${SUPABASE}/functions/v1/mcp`;
const AUTH_SERVER = `${SUPABASE}/auth/v1`;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, mcp-protocol-version, mcp-method, mcp-name, mcp-session-id",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
};
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

export default {
  async fetch(req) {
    const url = new URL(req.url);
    const origin = url.origin;
    const resource = `${origin}/mcp`;
    const metadataUrl = `${origin}/.well-known/oauth-protected-resource/mcp`;
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    // RFC 9728: protected resource metadata, at the root and path-inserted forms.
    if (url.pathname === "/.well-known/oauth-protected-resource" ||
        url.pathname === "/.well-known/oauth-protected-resource/mcp") {
      return json({
        resource,
        authorization_servers: [AUTH_SERVER],
        bearer_methods_supported: ["header"],
        scopes_supported: ["email", "profile"],
        resource_name: "Botdle",
      });
    }
    // Older MCP clients look for the authorization server at the MCP origin.
    if (url.pathname === "/.well-known/oauth-authorization-server" ||
        url.pathname === "/.well-known/openid-configuration") {
      const r = await fetch(`${SUPABASE}/.well-known/oauth-authorization-server/auth/v1`);
      return new Response(r.body, { status: r.status, headers: { ...cors, "Content-Type": "application/json" } });
    }
    if (url.pathname !== "/mcp") return json({ error: "not_found", mcp: resource }, 404);

    // No token yet: ask for sign-in here, whatever the method, so clients that
    // probe with GET also find the OAuth details.
    if (!(req.headers.get("authorization") || "").trim()) {
      return new Response(JSON.stringify({ error: "unauthorized", message: "sign in to use Botdle" }), {
        status: 401,
        headers: { ...cors, "Content-Type": "application/json", "WWW-Authenticate": `Bearer resource_metadata="${metadataUrl}"` },
      });
    }

    // Pass the MCP call through; point the sign-in hint at this origin.
    const headers = new Headers(req.headers);
    headers.delete("host");
    const up = await fetch(UPSTREAM, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
    });
    const out = new Headers(up.headers);
    for (const [k, v] of Object.entries(cors)) out.set(k, v);
    if (out.has("WWW-Authenticate") || up.status === 401) {
      out.set("WWW-Authenticate", `Bearer resource_metadata="${metadataUrl}"`);
    }
    return new Response(up.body, { status: up.status, headers: out });
  },
};
