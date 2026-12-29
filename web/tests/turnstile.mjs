// The page web/human-check/ at its own address, and Cloudflare Turnstile in it, both played here: no test asks for the real ones.
//   const human = await standIn(context, [origin]);   a check that passes unseen, until human.how says otherwise:
//   "pass"; "ask": a box to press; "block": Cloudflare refuses; "gone": the page doesn't load; "no script": Cloudflare's doesn't;
//   "silent": it never comes to an end
// human.asked: every address that was asked for. human.given: how many were given tokens. No token is like another, also not of another context.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { HUMAN_CHECK } from "../config.js";

// What there is to ask for. Anything else at these two hosts goes on to the test's own context.route, which refuses it.
const FILES = ["", "check.js", "check.css"].map((name) => HUMAN_CHECK + name), SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js", bare = (url) => url.origin + url.pathname;
export const CHECK_HOSTS = [HUMAN_CHECK, SCRIPT].map((x) => `${new URL(x).host}:443`);
const PARENTS = "const PARENTS = [];";
const file = (name) => readFileSync(new URL(`../human-check/${name || "index.html"}`, import.meta.url), "utf8");
// Runs in the page of the check.
function turnstile(how, first) {
  let o, el, n = 0;
  const pass = () => o.callback(`sample-${first}-${++n}`);
  function run() {
    el.replaceChildren();
    if (how === "pass") setTimeout(pass, 30);
    if (how === "block") setTimeout(() => o["error-callback"]("600010"), 30);
    if (how !== "ask") return;
    const label = document.createElement("label"), box = document.createElement("input");
    box.type = "checkbox"; label.append(box, o.language === "en" ? "Verify you are human" : "請驗證您是人類");
    Object.assign(label.style, { display: "flex", alignItems: "center", gap: "10px", boxSizing: "border-box", padding: "0 12px", font: "14px/1.3 sans-serif", border: "1px solid #888", width: o.size === "compact" ? "150px" : "300px", height: o.size === "compact" ? "140px" : "65px", background: o.theme === "dark" ? "#232323" : "#fafafa", color: o.theme === "dark" ? "#fff" : "#111" });
    box.addEventListener("change", () => { el.replaceChildren(); pass(); });
    el.append(label);
    setTimeout(() => o["before-interactive-callback"](), 30);
  }
  window.turnstile = { render(at, options) { el = document.querySelector(at); o = options; run(); return "w1"; }, reset: run };
}
// page.unroute() lets go of what is on its way through a page's own route, and that comes here once more: the answer to
// the first is then one too many, and nothing is wrong. Any other error still ends the test.
const once = (answer) => (route) => answer(route).catch((e) => { if (!/^route\.\w+: Route is already handled!/.test(e.message)) throw e; });
export async function standIn(context, parents, how = "pass") {
  const human = { how, asked: [], given: 0 }, id = randomUUID();
  const at = new URL(HUMAN_CHECK);
  await context.route((url) => FILES.includes(bare(url)), once((route) => {
    const url = new URL(route.request().url()), name = url.pathname.slice(at.pathname.length);
    human.asked.push(url.href);
    if (human.how === "gone") return route.abort();
    const body = file(name).replace(PARENTS, () => `const PARENTS = ${JSON.stringify(parents)};`);
    return route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html", headers: { "Content-Security-Policy": `frame-ancestors ${parents.join(" ")}` }, body });
  }));
  await context.route((url) => bare(url) === SCRIPT, once((route) => {
    human.asked.push(route.request().url());
    if (human.how === "gone" || human.how === "no script") return route.abort();
    return route.fulfill({ contentType: "text/javascript", body: `(${turnstile})(${JSON.stringify(human.how)}, ${JSON.stringify(`${id}-${++human.given}`)});` });
  }));
  return human;
}
