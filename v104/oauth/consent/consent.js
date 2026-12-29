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
// Where its bot goes, as POST /owner/mcp/workspaces tells it: a name, or a choice between several. It moves only
// when the person picks another place: the current one is picked for them, else only what they picked before.
let place;
// What there is to pick from. Where the bot is now counts, though they may no longer add one there.
const choices = () => {
  const { workspaces, connected: c } = place;
  return !c || workspaces.some((w) => w.id === c.workspace_id) ? workspaces : [{ id: c.workspace_id, name: c.workspace_name, mine: false, handle: c.handle }, ...workspaces];
};
const several = () => choices().length > 1;
const picked = () => $("places").querySelector("input:checked")?.value;
function showPlace(facts) {
  const { workspaces, chosen, connected, problem } = place, one = workspaces[0];
  const words = several() ? null : connected ? () => connected.workspace_name : problem ? null : () => one?.name ?? t("oauth.place.new");
  say($("info"), () => [...facts, ...(words ? [[connected ? "oauth.place.now" : "oauth.place.to", words()]] : [])].flatMap(([key, value]) => [line("dt", t(key)), line("dd", value)]));
  $("place").hidden = !several();
  say($("place").querySelector("legend"), () => t(connected ? "oauth.place.use" : "oauth.place.pick"));
  $("places").replaceChildren(...(several() ? choices() : []).map((w) => {
    const row = line("label", "", { className: "kind" }), text = line("span", "");
    text.append(line("b", w.name));
    for (const key of [w.id === connected?.workspace_id && "oauth.place.current", !w.mine && "ws.others"].filter(Boolean)) {
      const help = line("span", "", { className: "help" }); say(help, () => t(key)); text.append(help);
    }
    row.append(line("input", "", { type: "radio", name: "place", value: w.id, checked: w.id === (connected?.workspace_id ?? chosen) }), text);
    return row;
  }));
  const note = !connected && problem ? () => t(problem === "invite_required" ? "oauth.place.code" : "oauth.place.member") : () => "";
  say($("place-note"), note);
  $("place-note").hidden = !note();
  say($("lead"), () => t(connected ? "oauth.lead.again" : "oauth.lead"));
  $("lead").hidden = $("points").hidden = !connected && !!problem;
  showMove();
  busy(false);
}
// What picking it would do to a bot that is connected, said before Allow is pressed.
function showMove() {
  const c = place.connected, to = c && several() ? choices().find((w) => w.id === picked()) : null;
  const moving = !!to && to.id !== c.workspace_id;
  // Which channels it starts in: of a new bot only.
  $("starts").hidden = !!c && !(moving && !to.handle);
  say($("moves"), () => {
    if (!to) return [];
    if (!moving) return line("p", t("oauth.move.none"), { className: "help" });
    const box = line("div", "", { className: "status-box warn" }), list = line("ul", ""), both = line("details", "", { className: "learn-more" });
    const from = c.workspace_name, handle = c.handle;
    list.append(...[t("oauth.move.stops", { from, handle }), t("oauth.move.waiting"), t("oauth.move.signin")].map((x) => line("li", x)));
    both.append(line("summary", t("oauth.move.both")), line("p", t("oauth.move.both.help")));
    box.append(line("b", to.handle ? t("oauth.move.back", { to: to.name, handle: to.handle }) : t("oauth.move.new", { to: to.name })), list);
    if (!place.workspaces.some((w) => w.id === c.workspace_id)) box.append(line("p", t("oauth.move.admin", { from })));
    box.append(both);
    return box;
  });
}
// Without a place for the bot there is nothing to allow.
function busy(on) {
  for (const n of [$("deny"), ...$("places").querySelectorAll("input")]) n.disabled = on;
  $("approve").disabled = on || !place.connected && !!place.problem;
}
$("places").addEventListener("change", () => { say($("place-msg"), () => ""); showMove(); });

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
  // Allowed before: Auth has gone on already, and says neither whom nor where to. With several places they are asked
  // again. With one, that is enough for a bot that is connected or where they chose it; else a new bot needs a place,
  // and until then the answer stays here.
  const back = "authorization_id" in data ? "" : data.redirect_url;
  const where = (now) => ask(`${HUB_API}/owner/mcp/workspaces`, now, back ? { authorization_id: id } : { client_id: data.client?.id });
  const first = await where(session);
  if (first.error) return refused(first.error);
  place = first.data;
  const write = (now, client, to) => ask(`${HUB_API}/owner/mcp/workspace`, now, { client_id: client, workspace_id: to });
  const at = place.connected?.workspace_id;
  if (back && !several() && (at || !place.problem && place.chosen)) {
    // Another place picked before and never finished would still count: written back first.
    if (at && place.chosen !== at) {
      const { error: no } = await write(session, data.client?.id ?? place.client.id, at);
      if (no) return refused(no);
    }
    location.href = back;
    return;
  }
  const name = data.client?.name || data.client?.client_name || place.client?.name || "";
  say($("title"), () => t("oauth.ask", { name: name || t("oauth.someone") }));
  const show = () => showPlace([["oauth.agent", name || t("oauth.someone")], ["oauth.account", session.user.email || ""], ["oauth.return", data.redirect_uri || back.split("?")[0]]]);
  show();
  $("details").hidden = false;
  const decide = async (ok) => {
    // Also where it is now: that takes back another pick that was never finished.
    const to = several() ? picked() : place.connected?.workspace_id ?? place.workspaces[0]?.id;
    if (ok && several() && !to) {
      say($("place-msg"), () => t("oauth.place.none"));
      return $("places").querySelector("input").focus();
    }
    busy(true);
    const now = (await sb.auth.getSession()).data.session ?? session; // it may have been renewed since
    // First where to, then the yes: the agent may call at once, and its bot is made then.
    if (ok && to) {
      const { error: no } = await write(now, data.client?.id ?? place.client.id, to);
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
