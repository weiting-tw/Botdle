// The page web/human-check/ at its own address, and Cloudflare Turnstile in it, both played here: no test asks for the real ones.
//   const human = await standIn(context, [origin]);   a check that passes unseen, until human.how says otherwise:
//   "pass"; "ask": a box to press; "block": Cloudflare refuses; "gone": the page doesn't load; "no script": Cloudflare's doesn't;
//   "silent": it never comes to an end
// human.asked: every address that was asked for. human.given: how many were given tokens. No token is like another, also not of another context.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { HUMAN_CHECK } from "../config.js";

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
export async function standIn(context, parents, how = "pass") {
  const human = { how, asked: [], given: 0 }, id = randomUUID();
  const at = new URL(HUMAN_CHECK);
  // The sign-in page asks for the check a moment after it is there. When it is let go right then, a frame that is added
  // while the next page is on its way gets past context.route, out to the real address. So a page that is leaving starts
  // no check any more. Only this one address: a frame from anywhere else still goes out, for the test to see.
  await context.addInitScript((check) => {
    const src = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "src");
    let leaving = false;
    addEventListener("beforeunload", () => { leaving = true; });
    Object.defineProperty(HTMLIFrameElement.prototype, "src", { ...src, set(to) {
      if (!leaving || !String(to).startsWith(check)) return src.set.call(this, to);
      this.addEventListener("load", (e) => e.stopImmediatePropagation()); // it stays empty: there is nobody in it for the page to talk to
    } });
  }, HUMAN_CHECK);
  await context.route((url) => url.href.startsWith(HUMAN_CHECK), (route) => {
    const url = new URL(route.request().url()), name = url.pathname.slice(at.pathname.length);
    human.asked.push(url.href);
    if (human.how === "gone") return route.abort();
    const body = file(name).replace(PARENTS, () => `const PARENTS = ${JSON.stringify(parents)};`);
    return route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html", headers: { "Content-Security-Policy": `frame-ancestors ${parents.join(" ")}` }, body });
  });
  await context.route("https://challenges.cloudflare.com/**", (route) => {
    human.asked.push(route.request().url());
    if (human.how === "gone" || human.how === "no script") return route.abort();
    return route.fulfill({ contentType: "text/javascript", body: `(${turnstile})(${JSON.stringify(human.how)}, ${JSON.stringify(`${id}-${++human.given}`)});` });
  });
  return human;
}
