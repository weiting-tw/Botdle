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
// An app has no reload button, and a phone can keep it open for days. When it
// comes back to the front, look whether the page has changed since it was loaded.
const version = (html) => html.match(/app\.js\?v=(\d+)/)?.[1];
const mine = version(document.documentElement.outerHTML);
async function lookForNew() {
  if (document.hidden || !$("update-note").hidden) return;
  try {
    const r = await fetch("./", { cache: "no-cache" });
    const now = r.ok && version(await r.text());
    if (now && now !== mine) $("update-note").hidden = false;
  } catch { /* no connection: next time */ }
}
if (inApp) document.addEventListener("visibilitychange", lookForNew);
$("update-now").addEventListener("click", () => location.reload());
