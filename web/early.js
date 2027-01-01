// The first thing the page does, long before app.js is there: it picks the language, and back from the sign-in
// mail it already asks who this is and for their workspace. No module, and before style.css, so that nothing has to
// arrive first. The page about Botdle has it only for the language (scripts/pages.mjs). boot.js says what is going on, and app.js takes the answers (askedEarly() there).
(() => {
  const kept = (key) => { try { return localStorage.getItem(key); } catch { return null; } }; // storage may be blocked
  const inTab = (key) => { try { return sessionStorage.getItem(key); } catch { return null; } };
  // As i18n.js picks it; web/tests/loading.test.mjs compares the two.
  const LANGS = { "zh-Hant": /^(zh|yue|cmn)\b/i, en: /^en\b/i };
  const known = (code) => code && Object.hasOwn(LANGS, code) ? code : "";
  const device = () => { for (const tag of navigator.languages ?? [navigator.language]) for (const code in LANGS) if (LANGS[code].test(tag ?? "")) return code; return "en"; };
  const lang = document.documentElement.lang = known(new URLSearchParams(location.search).get("lang")) || known(kept("botdle.lang")) || device();

  if (document.documentElement.dataset.words) return; // the page about Botdle: nobody signs in there
  const token = new URLSearchParams(location.hash.slice(1)).get("access_token");
  if (!token) return;
  const early = globalThis.botdleEarly = new Map(); // address -> { bearer, answer }
  import("./config.js").then(({ SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, HUB_API }) => {
    const bearer = `Bearer ${token}`, headers = { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: bearer };
    const ask = (url, init) => early.set(url, { bearer, answer: fetch(url, init).catch(() => null) }); // null: app.js asks again, and says what is wrong
    const read = (table, query) => ask(`${SUPABASE_URL}/rest/v1/${table}?${new URLSearchParams(query)}`, { headers }); // the address as supabase-js writes it
    ask(`${SUPABASE_URL}/auth/v1/user`, { headers });
    // Someone with an invite is asked about that first: see answerInvite().
    try { if (JSON.parse(kept("botdle.invite"))?.until > Date.now()) return; } catch { /* not ours: app.js drops it */ }
    // As pickWorkspace() asks, for the one lastWorkspace() gives.
    const me = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub, here = `botdle.workspace.${me}`, last = inTab(here) || kept(here);
    const whole = "*,channels(*),agents(*,icon,connectors(id,agent_id,mode,status,self_status,last_heartbeat_at,last_poll_at,observed_poll_interval_seconds,last_error_code,version,can_wake_session,capabilities,paired_at,revoked_at,away_since)),people:workspace_members(user_id,role,display_name,created_at)";
    read("channel_members", { select: "channel_id", kind: "eq.human", user_id: `eq.${me}`, permission: "eq.admin" });
    if (last) { read("workspaces", { select: whole, id: `eq.${last}`, "channels.order": "name.asc", "agents.order": "handle.asc" }); return; }
    read("workspace_members", { select: `role,workspace:workspaces(${whole})`, user_id: `eq.${me}`, "workspace.channels.order": "name.asc", "workspace.agents.order": "handle.asc" });
    ask(`${HUB_API}/owner/bootstrap`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: bearer }, body: JSON.stringify({ lang }) }); // for who is new
  }).catch(() => { /* no config.js, or no token of ours: app.js will say so */ });
})();
