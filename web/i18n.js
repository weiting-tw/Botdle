// The words on the page, in the language of the person looking at it.
//
// Every text lives in locales/<language>.js under a key; this file picks the
// language and puts the text in place:
//   t("key", { n: 3 })     a string
//   parts("key", { x })    the same as nodes, for **bold**, `code` and nodes as values
//   say(node, () => t(…))  text set by code that must follow a later change of language
//   data-i18n="key"        in HTML: the element's text (also -label, -title, -placeholder)
//
// To add a language: copy locales/en.js, translate it, and list it in LOCALES.
// web/tests/i18n.test.mjs says which keys are missing.
// No ?v= in the sources: scripts/publish-web.mjs adds it at publish time. Don't write it by hand.
import zhHant from "./locales/zh-Hant.js";
import en from "./locales/en.js";

export const LOCALES = { "zh-Hant": zhHant, en };
const FALLBACK = "en"; // for a device in any other language
const STORE = "botdle.lang"; // what the person picked, on this device
const known = (code) => (code && Object.hasOwn(LOCALES, code) ? code : "");

function stored() {
  try { return localStorage.getItem(STORE); } catch { return null; } // storage may be blocked
}
// The first of the device's languages that the page speaks.
export function deviceLang(wanted = navigator.languages ?? [navigator.language]) {
  for (const tag of wanted) {
    const code = Object.keys(LOCALES).find((c) => LOCALES[c].matches.test(tag ?? ""));
    if (code) return code;
  }
  return FALLBACK;
}
// A page that is always in one language, as its address says (scripts/pages.mjs), names where the one is that follows the choice.
const root = document.documentElement, home = root.dataset?.home, fixed = home ? known(root.lang) : "";
// "" follows the device. ?lang=en in the address wins, for links and pictures.
let choice = fixed || known(new URL(location.href).searchParams.get("lang")) || known(stored());
export let lang = choice || deviceLang();

// ---- text ----
function raw(key, params) {
  const s = LOCALES[lang].text[key] ?? LOCALES[FALLBACK].text[key] ?? key;
  // { one, other }: which form the number n takes in this language.
  return fit(typeof s === "string" ? s : s[new Intl.PluralRules(lang).select(params.n)] ?? s.other, params);
}
// In Chinese a name stands between spaces, but "3 members who left" in its place doesn't. A value says so with
// this character at that end of it, which has no width and is never shown.
const TIGHT = "\u2060", bare = (v) => (typeof v === "string" ? v.replaceAll(TIGHT, "") : v);
const fit = (s, params) => s.replace(/( ?)((?:\*\*)?\{(\w+)\}(?:\*\*)?)( ?)/g, (_, before, it, k, after) => {
  const v = typeof params[k] === "string" ? params[k] : "";
  return (v.startsWith(TIGHT) ? "" : before) + it + (v.endsWith(TIGHT) ? "" : after);
});
export function t(key, params = {}) {
  return raw(key, params).replace(/\{(\w+)\}/g, (all, k) => bare(params[k]) ?? all);
}
export function parts(key, params = {}) {
  const fill = (s) => s.split(/\{(\w+)\}/).map((p, i) => (i % 2 ? bare(params[p]) ?? "" : p)).filter((p) => p !== "");
  const wrap = (tag, s) => { const n = document.createElement(tag); n.append(...fill(s)); return n; };
  return raw(key, params).split(/(\*\*.+?\*\*|`[^`]+`)/).flatMap((s) =>
    s.startsWith("**") ? wrap("b", s.slice(2, -2)) : s.startsWith("`") ? wrap("code", s.slice(1, -1)) : fill(s));
}
// All texts whose key starts with `prefix`, for the sandboxed preview frames.
export const textFor = (prefix) => Object.fromEntries(Object.keys(LOCALES[FALLBACK].text)
  .filter((k) => k.startsWith(prefix)).map((k) => [k.slice(prefix.length), t(k)]));

// ---- times and lists ----
const dates = () => LOCALES[lang].dates(navigator.languages ?? []);
// Every time on the page is written here, so that they all look alike.
export const date = (at, options) => new Date(at).toLocaleString(dates(), options);
export const time = (at, seconds = false) => date(at, { timeStyle: seconds ? "medium" : "short" });

// ---- the page ----
const said = new Map(); // node -> the function that words it
export function say(node, words) {
  said.set(node, words);
  node.replaceChildren(...[words()].flat());
}
const listeners = [];
export const onLang = (f) => listeners.push(f);

// What is written in the page itself. A part that is put in later is worded by who puts it in.
export function word(root) {
  for (const n of root.querySelectorAll("[data-i18n]")) n.replaceChildren(...parts(n.getAttribute("data-i18n")));
  for (const [data, attr] of [["data-i18n-label", "aria-label"], ["data-i18n-title", "title"], ["data-i18n-placeholder", "placeholder"]]) {
    for (const n of root.querySelectorAll(`[${data}]`)) n.setAttribute(attr, t(n.getAttribute(data)));
  }
}
function draw() {
  root.lang = lang;
  if (root.dataset?.words) root.dataset.words = lang; // the language of the words in the HTML: about.css waits for the right ones
  word(document);
  for (const [n, words] of said) {
    if (n.isConnected) n.replaceChildren(...[words()].flat()); else said.delete(n);
  }
  for (const s of document.querySelectorAll("[data-lang]")) {
    s.replaceChildren(...["", ...Object.keys(LOCALES)].map((code) => {
      const o = document.createElement("option");
      o.value = code;
      o.append(code ? LOCALES[code].name : t("lang.auto"));
      return o;
    }));
    s.value = choice;
  }
  for (const n of document.querySelectorAll("[data-lang-name]")) n.textContent = LOCALES[lang].name; // the one in use, also when it follows the device
}
export function setLang(code) {
  choice = known(code);
  let kept = true;
  try { if (choice) localStorage.setItem(STORE, choice); else localStorage.removeItem(STORE); } catch { kept = false; } // until the page closes
  const url = new URL(location.href);
  if (fixed && choice !== fixed) {
    const to = new URL(home, url);
    to.hash = url.hash;
    if (choice && !kept) to.searchParams.set("lang", choice);
    choice = fixed; draw(); // for who comes back to this page
    location.assign(to.href);
    return;
  }
  if (url.searchParams.has("lang")) { url.searchParams.delete("lang"); history.replaceState(null, "", url.toString()); }
  lang = choice || deviceLang();
  draw();
  for (const f of listeners) f();
}
for (const s of document.querySelectorAll("[data-lang]")) s.addEventListener("change", () => setLang(s.value));
draw();
