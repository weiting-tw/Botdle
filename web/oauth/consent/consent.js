// Consent page for MCP agents that sign in with Supabase Auth's OAuth 2.1
// server. Supabase sends the user here with ?authorization_id=…
import { createClient } from "../../supabase.js";
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, HUB_API } from "../../config.js";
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

async function ask(url, session, body) {
  try {
    const r = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${session.access_token}`, ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
    const data = await r.json().catch(() => null);
    return r.ok ? { data } : { error: { status: r.status, message: data?.msg || data?.message || data?.error_description || data?.error || "" } };
  } catch { return { error: { status: 0 } }; } // offline
}
// supabase-js has auth.oauth for this by now. These are the same two
// requests (https://github.com/supabase/auth/blob/master/openapi.yaml).
const authorization = (session, action) => ask(`${SUPABASE_URL}/auth/v1/oauth/authorizations/${encodeURIComponent(id)}${action ? "/consent" : ""}`, session, action && { action });

const line = (tag, textContent, more) => Object.assign(document.createElement(tag), { textContent, ...more });
// Where its bot goes, as POST /owner/mcp/workspaces tells it: a name, or a choice between several.
// Nothing is picked for the person but what they picked for this agent before.
let place;
const several = () => !place.connected && place.workspaces.length > 1;
function showPlace(facts) {
  const { workspaces, chosen, connected, problem } = place, one = workspaces[0];
  const words = connected ? () => connected.workspace_name : problem || several() ? null : () => one?.name ?? t("oauth.place.new");
  say($("info"), () => [...facts, ...(words ? [["oauth.place", words()]] : [])].flatMap(([key, value]) => [line("dt", t(key)), line("dd", value)]));
  $("place").hidden = !several();
  $("places").replaceChildren(...(several() ? workspaces : []).map((w) => {
    const row = line("label", "", { className: "kind" }), text = line("span", "");
    text.append(line("b", w.name));
    if (!w.mine) { const from = line("span", "", { className: "help" }); say(from, () => t("ws.others")); text.append(from); }
    row.append(line("input", "", { type: "radio", name: "place", value: w.id, checked: w.id === chosen }), text);
    return row;
  }));
  const note = connected ? () => t("oauth.place.here", { handle: connected.handle }) : problem ? () => t(problem === "invite_required" ? "oauth.place.code" : "oauth.place.member") : () => "";
  say($("place-note"), note);
  $("place-note").hidden = !note();
  $("starts").hidden = !!connected; // it is in the channels it is in
  $("lead").hidden = $("points").hidden = !connected && !!problem;
  busy(false);
}
// Without a place for the bot there is nothing to allow.
function busy(on) {
  for (const n of [$("deny"), ...$("places").querySelectorAll("input")]) n.disabled = on;
  $("approve").disabled = on || !place.connected && !!place.problem;
}
$("places").addEventListener("change", () => say($("place-msg"), () => ""));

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
  // Allowed before: Auth has gone on already, and says neither whom nor where to. That is enough for a bot that is
  // connected, and where the only place is the one they chose; else a new bot needs a place, and until then the answer stays here.
  const back = "authorization_id" in data ? "" : data.redirect_url;
  const where = (now) => ask(`${HUB_API}/owner/mcp/workspaces`, now, back ? { authorization_id: id } : { client_id: data.client?.id });
  const first = await where(session);
  if (first.error) return refused(first.error);
  place = first.data;
  if (back && !place.problem && !several() && (place.connected || place.chosen)) { location.href = back; return; }
  const name = data.client?.name || data.client?.client_name || place.client?.name || "";
  say($("title"), () => t("oauth.ask", { name: name || t("oauth.someone") }));
  const show = () => showPlace([["oauth.agent", name || t("oauth.someone")], ["oauth.account", session.user.email || ""], ["oauth.return", data.redirect_uri || back.split("?")[0]]]);
  show();
  $("details").hidden = false;
  const decide = async (ok) => {
    const to = place.connected ? null : several() ? $("places").querySelector("input:checked")?.value : place.workspaces[0]?.id;
    if (ok && several() && !to) {
      say($("place-msg"), () => t("oauth.place.none"));
      return $("places").querySelector("input").focus();
    }
    busy(true);
    const now = (await sb.auth.getSession()).data.session ?? session; // it may have been renewed since
    // First where to, then the yes: the agent may call at once, and its bot is made then.
    if (ok && to) {
      const { error: no } = await ask(`${HUB_API}/owner/mcp/workspace`, now, { client_id: data.client?.id ?? place.client.id, workspace_id: to });
      if (no) {
        busy(false);
        if (![403, 404, 409].includes(no.status) || /jwt|session/i.test(no.message)) return refused(no);
        const next = await where(now); // no admin there any more, or its bot was made meanwhile
        if (next.error) return refused(next.error);
        place = next.data;
        show();
        return say($("msg"), () => t("oauth.place.changed"));
      }
    }
    const r = back ? { data: { redirect_url: ok ? back : refusal(back) } } : await authorization(now, ok ? "approve" : "deny");
    if (r.error || !r.data?.redirect_url) {
      busy(false);
      return r.error ? refused(r.error) : fail("oauth.notdone", "oauth.nourl");
    }
    say($("msg"), () => t(ok ? "oauth.allowed" : "oauth.denied"));
    location.href = r.data.redirect_url;
  };
  $("approve").addEventListener("click", () => decide(true));
  $("deny").addEventListener("click", () => decide(false));
}
// What Auth would send back for a no: the same address without the code.
function refusal(back) {
  const url = new URL(back);
  url.searchParams.delete("code");
  url.searchParams.set("error", "access_denied");
  return url.href;
}
main().catch((e) => { console.error(e); fail("oauth.notdone", "err.unknown"); });
