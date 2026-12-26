// The public page /licenses/ and /licenses/sbom.json: what the web page brings along that others wrote, each with its
// license, and the links to it. publish-web.mjs adds them to the copy of web/ it publishes. All of it comes from
// components.mjs, which reads what is in the repository, so there is no list to keep here.
// To look at the page:
//   node scripts/publish-web.mjs build /tmp/site 1 && python3 -m http.server -d /tmp/site
import fs from "fs";
import path from "path";
import { readComponents, sbom } from "./components.mjs";

export const NAME = "licenses"; // the folder of the page
const HERE = "<!-- licenses -->"; // where a page gets the link
const TITLE = "第三方授權 · Third-party licenses"; // for whoever runs no script. The words of each language are in web/locales/

const escape = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export const linkTo = (up, more = "") => `<a${more} href="${up}${NAME}/" data-i18n="licenses.title">${TITLE}</a>`;
// On a line of its own, below the links to the policy pages if there are any (.policies in style.css).
export const lineTo = (up, more) => `<p class="policies">${linkTo(up, more)}</p>`;

// One component: its name, version and license, and the text when it is opened. Below it what is built into it.
function item(c, all) {
  for (const k of ["name", "version", "license", "text"]) if (!String(c[k] ?? "").trim()) throw new Error(`${c.name ?? "a component"}: it has no ${k} for the page of licenses`);
  const inside = all.filter((x) => x.inside === c.name);
  // The first line break after <pre> is not part of the text.
  return `<li>
<details><summary><span><b>${escape(c.name)}</b> ${escape(c.version)}</span> <span class="kind">${escape(c.license)}</span></summary>
${c.note ? `<p lang="en">${escape(c.note)}</p>\n` : ""}<pre lang="en">\n${escape(c.text)}</pre>
</details>${inside.length ? `\n<p data-i18n="licenses.inside">其中包含 · Includes</p>\n${list(inside, all)}` : ""}
</li>`;
}
const list = (some, all) => `<ul>\n${some.map((c) => item(c, all)).join("\n")}\n</ul>`;
export function page(template, web) {
  const lost = web.find((c) => c.inside && !web.some((x) => x.name === c.inside));
  if (lost) throw new Error(`${lost.name}: it is inside ${lost.inside}, which is not there`);
  const html = list(web.filter((c) => !c.inside), web), left = web.filter((c) => !html.includes(`<b>${escape(c.name)}</b>`));
  if (left.length) throw new Error(`${left.map((c) => c.name).join(", ")}: not on the page, they are only inside each other`);
  return template.replace("{{list}}", () => html);
}

// Adds the page, the file and the links to `web`, a copy of web/. root: the repository they are about, as components.mjs
// reads it, with the templates in scripts/licenses/. at: when that was made, or undefined.
// addPolicies() comes after this: the page has a place for the links to the policy pages, and they link to it.
export function addLicenses(web, root, { version, at } = {}) {
  const all = readComponents(root), templates = path.join(root, "scripts/licenses"), dir = path.join(web, NAME);
  const html = page(fs.readFileSync(path.join(templates, "page.html"), "utf8"), all.web), json = sbom(all, { version, at });
  const linked = [["index.html", lineTo("", ' target="_blank" rel="noopener"')], ["about/index.html", linkTo("../")]].map(([file, link]) => { // in the settings beside the app, which may have something half written in it
    const text = fs.readFileSync(path.join(web, file), "utf8").split(HERE);
    if (text.length !== 2) throw new Error(`${file}: ${HERE} must be there once, not ${text.length - 1} times`);
    return [file, text.join(link)];
  });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), html);
  fs.writeFileSync(path.join(dir, "sbom.json"), json);
  for (const ext of ["css", "js"]) fs.copyFileSync(path.join(templates, `page.${ext}`), path.join(web, `licenses.${ext}`));
  for (const [file, text] of linked) fs.writeFileSync(path.join(web, file), text);
}
