// Consent page for MCP agents that sign in with Supabase Auth's OAuth 2.1
// server. Supabase sends the user here with ?authorization_id=…
import { createClient } from "../../supabase.js";
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from "../../config.js";
import { t, say } from "../../i18n.js";

const sb = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
const $ = (id) => document.getElementById(id);
const id = new URL(location.href).searchParams.get("authorization_id");
// `why`: the key of the reason, for a text that has room for one.
const fail = (key, why) => { say($("title"), () => t("oauth.failed")); say($("msg"), () => t(key, { why: why && t(why) })); };
// The server's own words are in English and for whoever helps, so they only go to the console.
function refused({ status, message }) {
  if (status === 0) return fail("oauth.notdone", "err.network");
  if (status >= 500 || status === 429) return fail("oauth.notdone", "err.server");
  console.error("the server refused:", status, message);
  return status === 401 || /jwt|session/i.test(message) ? fail("oauth.notdone", "err.session") : fail("oauth.invalid");
}

// The version of supabase-js here has no auth.oauth yet, so these are its two
// requests (https://github.com/supabase/auth/blob/master/openapi.yaml).
async function authorization(session, action) {
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/oauth/authorizations/${encodeURIComponent(id)}${action ? "/consent" : ""}`, {
      method: action ? "POST" : "GET",
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${session.access_token}`, ...(action && { "Content-Type": "application/json" }) },
      body: action && JSON.stringify({ action }),
    });
    const data = await r.json().catch(() => null);
    return r.ok ? { data } : { error: { status: r.status, message: data?.msg || data?.message || data?.error_description || data?.error || "" } };
  } catch { return { error: { status: 0 } }; } // offline
}

async function main() {
  if (!id) return fail("oauth.noid");
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    localStorage.setItem("botdle.oauth", id);
    // docs/reviewer-account.md: the one other way to sign in, for an address that asks for it.
    const href = new URL(location.href).searchParams.get("signin") === "password" ? "../../?signin=password" : "../../";
    say($("title"), () => t("oauth.signin"));
    say($("msg"), () => [t("oauth.signin.help"), Object.assign(document.createElement("a"), { href, textContent: t("oauth.signin.go") })]);
    return;
  }
  const { data, error } = await authorization(session);
  if (error) return refused(error);
  if (!data) return fail("oauth.invalid");
  if (!("authorization_id" in data)) { location.href = data.redirect_url; return; }
  const name = data.client?.name || data.client?.client_name || "";
  say($("title"), () => t("oauth.ask", { name: name || t("oauth.someone") }));
  const line = (tag, textContent) => Object.assign(document.createElement(tag), { textContent });
  say($("info"), () => [["oauth.agent", name || t("oauth.someone")], ["oauth.account", session.user.email || ""], ["oauth.return", data.redirect_uri || ""]]
    .flatMap(([key, value]) => [line("dt", t(key)), line("dd", value)]));
  $("details").hidden = false;
  const decide = async (ok) => {
    $("approve").disabled = $("deny").disabled = true;
    const now = (await sb.auth.getSession()).data.session ?? session; // it may have been renewed since
    const r = await authorization(now, ok ? "approve" : "deny");
    if (r.error || !r.data?.redirect_url) {
      $("approve").disabled = $("deny").disabled = false;
      return r.error ? refused(r.error) : fail("oauth.notdone", "oauth.nourl");
    }
    say($("msg"), () => t(ok ? "oauth.allowed" : "oauth.denied"));
    location.href = r.data.redirect_url;
  };
  $("approve").addEventListener("click", () => decide(true));
  $("deny").addEventListener("click", () => decide(false));
}
main().catch((e) => { console.error(e); fail("oauth.notdone", "err.unknown"); });
