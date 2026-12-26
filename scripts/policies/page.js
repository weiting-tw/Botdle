// The pages of docs/policies/ (scripts/policies.mjs makes them): each has both languages, and policies.css shows one.
import { lang, onLang } from "./i18n.js";

function name() {
  const title = document.querySelector(`article[lang="${lang}"] h1`).textContent;
  document.title = title.includes("Botdle") ? title : `${title} · Botdle`;
}
name(); onLang(name);

// An address with # may name a heading of the language that is not shown: then to the same one in the other.
function toHeading() {
  const id = location.hash.slice(1), its = document.getElementById(id)?.closest("article")?.lang;
  if (its && its !== lang) document.getElementById(id.endsWith("-en") ? id.slice(0, -3) : `${id}-en`)?.scrollIntoView();
}
toHeading(); addEventListener("hashchange", toHeading);

// A link that asks for a language keeps it on the way to the other pages.
const asked = new URL(location.href).searchParams.get("lang");
if (asked) {
  const links = [...document.querySelectorAll("a[data-keep]")].map((a) => [a, a.getAttribute("href")]);
  for (const [a] of links) { const to = new URL(a.href); to.searchParams.set("lang", asked); a.href = to; }
  onLang(() => { for (const [a, was] of links) a.setAttribute("href", was); });
}
