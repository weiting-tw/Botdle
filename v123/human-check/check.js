// Runs Cloudflare Turnstile and hands its tokens to the sign-in page around this one.
//   in   { botdle: "human-check", do: "start" | "again" }    again: the last token was used
//   out  { botdle: "human-check", state: "working" | "token" | "ask" | "blocked" | "failed", token? }
//        ask: the person has to click; blocked: Cloudflare said no; failed: anything else
const PARENTS = ["https://app.botdle.com","https://weiting-tw.github.io"]; // who may ask, filled in at publishing (scripts/sites.mjs). Empty: nobody
const SITEKEY = "0x4AAAAAAHC88Q5CsVAEN2kd"; // public
const API = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const LOAD_MS = 10000;

const asked = new URLSearchParams(location.search);
const pick = (name, ...known) => known.find((v) => v === asked.get(name)) ?? known[0];
const theme = pick("theme", "light", "dark"), size = pick("size", "normal", "compact"), lang = pick("lang", "zh-Hant", "en");
document.documentElement.dataset.mode = theme;
document.documentElement.lang = lang;

let to = null; // the origin that said start
let script, timer, widget, retried;
const say = (state, more) => parent.postMessage({ botdle: "human-check", state, ...more }, to);

function run() {
  retried = false;
  if (widget !== undefined) window.turnstile.reset(widget);
  else if (window.turnstile?.render) render();
  else load();
}

function load() {
  script?.remove();
  clearTimeout(timer);
  const mine = script = document.createElement("script");
  mine.src = API;
  const over = (then) => () => { if (script !== mine) return; clearTimeout(timer); then(); };
  mine.onload = over(render); // also after "failed": a slow network still gets its token
  mine.onerror = over(() => say("failed"));
  timer = setTimeout(() => say("failed"), LOAD_MS);
  document.head.append(mine);
}

function render() {
  try {
    // An extension may have put something empty in the place of Cloudflare's program: then this throws.
    widget = window.turnstile.render("#widget", {
      sitekey: SITEKEY, theme, size, language: lang === "en" ? "en" : "zh-tw", appearance: "interaction-only", "response-field": false,
      retry: "never", "refresh-expired": "never", "refresh-timeout": "never", // all of it is up to this page and the one around it
      callback: (token) => say("token", { token }),
      "before-interactive-callback": () => say("ask"),
      "timeout-callback": () => window.turnstile.reset(widget), // nobody clicked in time
      "unsupported-callback": () => say("blocked"),
      "error-callback": (code) => { stopped(String(code)); return true; },
    }) ?? undefined;
  } catch { widget = undefined; }
  if (widget === undefined) say("failed");
}

// The codes: "Error codes" in Cloudflare's documentation of Turnstile. 300 and 600: it takes the visitor for a bot.
function stopped(code) {
  if (code === "110620") return window.turnstile.reset(widget); // nobody clicked in time
  const refused = /^[36]00/.test(code);
  if ((refused || code === "110600") && !retried) { retried = true; return window.turnstile.reset(widget); }
  say(refused ? "blocked" : "failed");
}

if (parent !== window) addEventListener("message", (e) => {
  if (e.source !== parent || !PARENTS.includes(e.origin) || e.data?.botdle !== "human-check") return;
  if (e.data.do === "start" && !to) { to = e.origin; say("working"); run(); }
  else if (e.data.do === "again" && to) run();
});
