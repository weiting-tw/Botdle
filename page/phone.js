// Botdle as an app on the home screen: how to install it, and what is different
// once it runs in its own window. <body> gets the class "in-app" there, and
// "ios-app" on an iPhone or iPad, where the app and Safari don't share a sign-in.
const $ = (id) => document.getElementById(id);
const inApp = !!(navigator.standalone || globalThis.matchMedia?.("(display-mode: standalone)").matches);
// An iPad says it is a Mac, but no Mac has a touch screen.
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
document.body.classList.toggle("in-app", inApp);
document.body.classList.toggle("ios-app", inApp && ios);

// ---- installing ----
const DONE = "botdle.installed"; // "yes": Safari can't tell that it is installed, so the person did
let prompt = null; // Chrome's own install window, once Chrome says it may be opened
let done = false;
try { done = localStorage.getItem(DONE) === "yes"; } catch { /* storage may be blocked */ }
function showInstall() {
  for (const b of document.querySelectorAll(".install")) b.hidden = inApp || !(prompt || (ios && !done));
}
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); prompt = e; showInstall(); });
window.addEventListener("appinstalled", () => { prompt = null; showInstall(); });
for (const b of document.querySelectorAll(".install")) {
  b.addEventListener("click", () => {
    if (!prompt) { $("install-sheet").showModal(); return; }
    prompt.prompt(); // works once; Chrome sends a new event when it may be asked again
    prompt = null; showInstall();
  });
}
$("install-done").addEventListener("click", () => {
  done = true;
  try { localStorage.setItem(DONE, "yes"); } catch { /* kept until the page closes */ }
  $("install-sheet").close(); showInstall();
});
showInstall();

// ---- a new version ----
// An app has no reload button, and a phone can keep it open for days, or open it
// again from what it kept. So it looks for a newer page by itself: when it is
// opened, when it comes back to the front, and now and then in between. app.js
// says whether a new load would lose something; if not, the app moves by itself
// as it is opened or comes back, and otherwise #update-note offers it.
// Works without a service worker. One that is added later (for push) must not
// answer requests for the page from a cache of its own, or this finds nothing.
const version = (html) => Number(html.match(/app\.js\?v=(\d+)/)?.[1]);
const mine = version(document.documentElement.outerHTML);
const mayReload = (asked) => document.dispatchEvent(Object.assign(new Event("botdle:reload", { cancelable: true }), { asked }));
// By itself only once for each version: if the old page comes back anyway, the
// person decides, and the app doesn't load again and again.
const MOVED = "botdle.moved";
function firstTime(to) {
  try {
    if (sessionStorage.getItem(MOVED) === String(to)) return false;
    sessionStorage.setItem(MOVED, String(to));
    return true;
  } catch { return false; } // storage may be blocked
}
// What the new page says is new in it: the publish script's <meta>, percent-encoded. Only ever shown as text.
function news(page) {
  try { return decodeURIComponent(page.match(/<meta name="botdle-news" content="([^"]*)">/)?.[1] ?? ""); } catch { return ""; }
}
// Written only when it differs: role=status would be read out again.
const write = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
let looking = false, quietUntil = 0; // "later" was pressed
async function lookForNew(atStart, tries = 3) {
  if (looking || document.hidden) return;
  looking = true;
  let now = null, page = "";
  try {
    const r = await fetch("./", { cache: "no-cache", signal: globalThis.AbortSignal?.timeout?.(10000) });
    page = r.ok ? await r.text() : "";
    now = version(page);
  } catch { /* a phone that just woke up may have no connection yet */ }
  looking = false;
  if (now === null) { if (tries > 1) setTimeout(() => lookForNew(atStart, tries - 1), 4000); return; }
  if (!(now > mine) || Date.now() < quietUntil) return; // only forward: a server that is behind may still have an older page
  if (atStart && mayReload(false) && firstTime(now)) return location.reload();
  const said = news(page);
  write("update-version", `v${now}`); write("update-news", said);
  $("update-news").hidden = !said;
  $("update-note").hidden = false;
}
if (inApp) {
  // Not while a sign-in link is being used: it works only once.
  lookForNew(!/[?#&](code|token_hash|access_token|error|authorization_id)=/.test(location.href));
  document.addEventListener("visibilitychange", () => lookForNew(true));
  window.addEventListener("online", () => lookForNew(false));
  setInterval(() => lookForNew(false), 600000);
}
$("update-now").addEventListener("click", () => { if (mayReload(true)) location.reload(); });
$("update-later").addEventListener("click", (e) => {
  quietUntil = Date.now() + 600000;
  $("update-note").hidden = true;
  if (!e.detail) $("channel-gear").focus(); // pressed with a key: the button is gone, so on from the one before it
  setTimeout(() => lookForNew(false), 601000); // a little after: a timer may fire a moment early
});
