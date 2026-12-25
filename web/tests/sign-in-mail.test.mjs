// The template of the sign-in mail and its place in supabase/config.toml, without a stack: node web/tests/sign-in-mail.test.mjs
// flows.mjs sends the real mails.
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const results = [];
const check = (name, ok, detail) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${JSON.stringify(detail) ?? ""}`}`); };

const config = read("supabase/config.toml");
const entries = ["confirmation", "magic_link"].map((name) => config.split(`[auth.email.template.${name}]\n`)[1]?.split("\n[")[0]);
const value = (entry, key) => new RegExp(`^${key} = (['"])(.*)\\1$`, "m").exec(entry ?? "")?.[2];
const paths = entries.map((e) => value(e, "content_path")), subjects = entries.map((e) => value(e, "subject"));
check("the first mail and the later ones use one file", paths[0] && paths[0] === paths[1], paths);
check("and one subject, in both languages", subjects[0] === subjects[1] && /登入 Botdle.*Sign in to Botdle/.test(subjects[0]), subjects);

const html = read(paths[0]);
const mark = "?mail=zh-Hant";
check("the page asks for the language with the mark the mail looks for", read("web/app.js").includes("?mail=${lang}") && read("web/i18n.js").includes('"zh-Hant":'));
for (const [name, text] of [["the subject", subjects[0]], ["the mail", html]])
  check(`${name} compares as many characters as the mark has`, text.includes(`"${mark}"`) && text.includes(`(ge (len .RedirectTo) ${mark.length})`) && text.includes(`(slice .RedirectTo ${mark.length})`), text.slice(0, 200));

// What mail programs take out, or fetch from elsewhere. supabase/README.md, "Sign-in mail", says where the list is from.
check("no picture, style sheet, script, form or class", !/<(img|style|link|script|form|svg|video)\b|\bclass=|url\(/i.test(html));
check("no address but the sign-in link", !/https?:/.test(html) && [...html.matchAll(/href="([^"]*)"/g)].every((m) => m[1] === "{{ .RedirectTo }}#token_hash={{ .TokenHash }}"));
// ConfirmationURL signs in as soon as it is opened, also by a program that only checks links, and that ends the code too.
check("the link opens the page and does not sign in by itself", !html.includes("ConfirmationURL"));
check("the code is there once", html.split("{{ .Token }}").length === 2);
const ALLOWED = ["border-radius", "color", "display", "font-family", "font-size", "font-weight", "letter-spacing", "line-height", "max-width", "padding", "padding-left", "text-decoration", "width", "word-break", "word-wrap"];
const used = [...new Set([...html.matchAll(/style="([^"]*)"/g)].flatMap((m) => m[1].split(";").map((d) => d.split(":")[0].trim())))].sort();
check("only CSS the main mail programs keep", used.length && used.every((p) => ALLOWED.includes(p)), used.filter((p) => !ALLOWED.includes(p)));
// A colour of ours stands on a ground of ours: a mail program in dark mode changes the rest.
check("the button is the only text with a colour of its own", (html.match(/[^-]color:/g) ?? []).length === 1);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
