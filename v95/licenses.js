// The page of third-party licenses (scripts/licenses.mjs makes it). i18n.js puts the words in.
import { onLang, t } from "./i18n.js";

const name = () => { document.title = `${t("licenses.title")} · Botdle`; };
name(); onLang(name);

// A link that asks for a language keeps it on the way to the other pages.
const asked = new URL(location.href).searchParams.get("lang");
if (asked) {
  const links = [...document.querySelectorAll("a[data-keep]")].map((a) => [a, a.getAttribute("href")]);
  for (const [a] of links) { const to = new URL(a.href); to.searchParams.set("lang", asked); a.href = to; }
  onLang(() => { for (const [a, was] of links) a.setAttribute("href", was); });
}
