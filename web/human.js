// The check for robots at the sign-in: Cloudflare Turnstile. Its script never runs in this page, which has the keys of
// 🔒 channels, but in a frame from another address (config.js; web/human-check/ is what is in it). The two only send
// messages, and each looks at who sent one.
// Whether a check is needed is for the server to say (docs/human-check.md). On the sign-in page it runs unseen from the
// start, elsewhere only once the server has refused. What it has given goes along; nobody waits for it, and nothing is
// shown, unless the server refuses: while it is switched off there, a check that is slow or doesn't load is in nobody's way.
import { HUMAN_CHECK } from "./config.js";
import { t, say, lang, onLang } from "./i18n.js";

const ORIGIN = new URL(HUMAN_CHECK).origin, BOTDLE = "human-check";
const LOADS = 8000, ANSWERS = 2000; // for the frame to be there, and then to say its first word: one that was blocked is there too, and says nothing
const RUNS = 20000; // for the check to end, one way or the other
const LIVES = 280000; // what it gives works for 5 minutes, and once
const ENDS = ["token", "ask", "blocked", "failed", "off"];
const refused = (error) => error?.code === "captcha_failed";

// slot: the element for it, as #login-check in index.html
export function openCheck(slot) {
  const [words, place, retry] = slot.children;
  let frame = null, state = "off", token = "", since = 0, timer = 0, asking = null, listeners = [];

  function turn(next, ms) {
    state = next; clearTimeout(timer);
    if (ms) timer = setTimeout(() => turn("failed"), ms);
    draw();
    for (const f of listeners.splice(0)) f();
  }
  const change = (signal, first) => new Promise((done) => { listeners[first ? "unshift" : "push"](done); signal?.addEventListener("abort", done, { once: true }); });
  const tell = (what) => frame?.contentWindow?.postMessage({ botdle: BOTDLE, do: what }, ORIGIN);
  function hear(e) {
    if (e.origin !== ORIGIN || !frame || e.source !== frame.contentWindow) return;
    const said = e.data;
    if (said?.botdle !== BOTDLE) return;
    if (said.state === "token" && typeof said.token === "string" && said.token) { token = said.token; since = Date.now(); turn("token"); }
    else if (said.state === "working") turn("working", RUNS);
    else if (["ask", "blocked", "failed"].includes(said.state)) turn(said.state);
  }

  function start() {
    if (frame) return;
    const box = getComputedStyle(slot.parentElement), room = slot.parentElement.clientWidth - parseFloat(box.paddingLeft) - parseFloat(box.paddingRight);
    const size = room > 0 && room < 300 ? "compact" : "normal"; // Cloudflare's own two sizes
    frame = document.createElement("iframe");
    frame.className = size; frame.title = t("human.title");
    frame.src = `${HUMAN_CHECK}?${new URLSearchParams({ theme: document.documentElement.dataset.mode === "dark" ? "dark" : "light", lang, size })}`;
    frame.addEventListener("load", () => { tell("start"); if (state === "loading") turn("loading", ANSWERS); });
    addEventListener("message", hear);
    token = ""; place.replaceChildren(frame);
    turn("loading", LOADS);
  }
  function stop() {
    cancel();
    removeEventListener("message", hear);
    frame?.remove(); frame = null; token = "";
    turn("off"); tidy();
  }
  const restart = () => { frame?.remove(); frame = null; start(); };
  function again() { token = ""; tell("again"); turn("working", RUNS); }

  // What goes along with one request, "" when there is nothing in time. It is good for one: the next is on its way then.
  // first: somebody waits at a button for it, so it goes ahead of who asked behind their back.
  async function take(signal, first = false) {
    if (state === "token" && Date.now() - since > LIVES) again();
    while (!ENDS.includes(state) && !signal?.aborted) await change(signal, first);
    if (state !== "token" || signal?.aborted) return "";
    const mine = token;
    again();
    return mine;
  }

  // The person is asked, or told why it doesn't work, until there is something to send. Null when they went on to something else.
  async function person(signal) {
    draw(true);
    while (state !== "token" && !signal.aborted) await change(signal);
    return signal.aborted ? null : take();
  }
  function draw(first = false) {
    const on = !!asking?.shown;
    if (on) slot.classList.remove("shut");
    slot.classList.toggle("asks", on && state === "ask"); // otherwise the frame is there, and unseen: one that is moved or not drawn would start over
    retry.hidden = !on || state !== "blocked" && state !== "failed";
    const key = !on ? "" : { ask: "human.ask", blocked: "human.blocked", failed: "human.failed" }[state] ?? "human.working";
    words.className = retry.hidden ? "" : "error";
    say(words, () => key && t(key));
    if (!on) return;
    // It takes no less room again until the next step (tidy): a shorter page could move the button above, under a finger.
    slot.style.minHeight = `${Math.max(parseFloat(slot.style.minHeight) || 0, slot.offsetHeight)}px`;
    if (state === "ask") frame.focus({ preventScroll: true }); else if (!retry.hidden) retry.focus({ preventScroll: true });
    if (first || state === "ask" || !retry.hidden) slot.scrollIntoView?.({ block: "nearest" });
  }
  function tidy() { if (!asking?.shown) { slot.classList.add("shut"); slot.style.minHeight = ""; } }
  // They went on to something else. over: a button was pressed: the same one if it was
  // their turn, and what follows sees to it; otherwise another, and that of this one can be pressed again.
  function cancel(over = false) {
    if (!asking) return;
    const was = asking; asking = null;
    was.over.abort();
    if (!over || !was.shown) was.waits?.(true);
    draw();
  }

  // run(token) makes the request and gives back its { error, … }. waits(yes): it is up to the person now, or not any more.
  // Gives back what run() did in the end, or { stopped: true } when they went on to something else instead.
  async function pass(run, waits) {
    cancel(true);
    if (state === "blocked" || state === "failed") restart(); // it didn't work a moment ago: tried again beside
    if (state === "token" && Date.now() - since > LIVES) again();
    const mine = asking = { over: new AbortController(), waits, shown: false }, { signal } = mine.over;
    let got, spare = state === "token"; // it may have lain here for a while
    for (let sent = spare ? await take(signal) : ""; ; ) {
      if (signal.aborted) return { stopped: true };
      got = await run(sent || undefined);
      if (!refused(got?.error)) break;
      if (signal.aborted) return { stopped: true };
      if (state === "off") start();
      let next = "";
      if (!sent || spare) { spare = false; next = await take(signal, true); if (signal.aborted) return { stopped: true }; } // none yet, or too old by its clock, perhaps: the next one, once
      else { frame?.remove(); frame = null; turn("blocked"); } // not again by itself, or it would never end
      if (!next) {
        mine.shown = true; waits?.(true);
        next = await person(signal);
        if (next === null) return { stopped: true };
        mine.shown = false; waits?.(false);
        draw();
      }
      sent = next;
    }
    if (asking === mine) { asking = null; draw(); }
    return got;
  }

  retry.addEventListener("click", restart);
  onLang(() => { if (frame) restart(); });
  return { start, stop, take, pass, cancel, tidy };
}
