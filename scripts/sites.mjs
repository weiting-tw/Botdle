// The addresses Botdle is online at, all from sites.json, and what differs between them. publish-web.mjs uses it.
//   old  GitHub Pages. While "moved" is false: web/ byte for byte, but for sw.js. After: its pages send people on to the new
//        address; install.sh, llms.txt and the version folders stay as they are.
//   app  the web app on Cloudflare
//   www  the page about Botdle, the policy pages (policies.mjs), the page of licenses (licenses.mjs), install.sh, llms.txt and the human check of the sign-in page on Cloudflare. Without it in sites.json, `app` has them too.
// Only the app has sw.js: notifications can be switched on at the new address alone, because they don't move along.
// "mcp" is the address of the MCP server that the pages show once "shown" is true (proxy/ serves it). The one at
// Supabase goes on working.
// "search" of www, off when it is not there: www is made for search engines (pages.mjs), and they are told to leave the app out.
// web/ is written for the old address (LIVE), and is changed only in the copy for a new one. Moving is
// described step by step in docs/domain-move.md.
import fs from "fs";
import path from "path";
const LIVE = "https://weiting-tw.github.io/Botdle/";
const CHECK = "human-check"; // the page with Cloudflare Turnstile, in a frame of the sign-in page: never at the origin of the app if there is another
const BESIDE = { licenses: ["sbom.json"] }; // files with an address of their own beside one of the added pages

export function readSites(text) {
  const sites = JSON.parse(text);
  for (const kind of ["old", "app", "www"]) {
    if (kind === "www" && !sites.www) continue;
    if (!/^https?:\/\/.+\/$/.test(sites[kind]?.url ?? "")) throw new Error(`sites.json: ${kind}.url must be an address that ends in /`);
  }
  if (!["undefined", "boolean"].includes(typeof sites.www?.search)) throw new Error("sites.json: www.search must be true or false");
  if (sites.mcp && (typeof sites.mcp.shown !== "boolean" || !/^https?:\/\/[^/]+\/mcp$/.test(sites.mcp.url ?? ""))) throw new Error("sites.json: mcp needs shown, true or false, and a url that ends in /mcp");
  if (typeof sites.moved !== "boolean") throw new Error("sites.json: moved must be true or false");
  return sites;
}
export function kindOf(sites, url) {
  const kind = ["old", "app", "www"].find((k) => sites[k]?.url === url);
  if (!kind) throw new Error(`${url} is none of the addresses in scripts/sites.json`);
  return kind;
}

// Where each thing is, seen from the site `kind`. The old one keeps naming itself: an agent that may only
// reach that host reads its llms.txt there.
function places(sites, kind) {
  const app = sites[kind === "old" ? "old" : "app"].url, www = (kind !== "old" && sites.www?.url) || app;
  return { app, www, about: www === app ? `${app}about/` : www };
}

const each = (dir, f) => {
  for (const file of fs.readdirSync(dir, { recursive: true })) if (fs.statSync(path.join(dir, file)).isFile()) f(file.split(path.sep).join("/"));
};
// latin1 keeps every byte as it is; what is looked for is ASCII.
function edit(file, change) {
  const before = fs.readFileSync(file, "latin1"), after = change(before);
  if (after !== before) fs.writeFileSync(file, after, "latin1");
}

// The origins with a sign-in page: they alone may show the human check, and ask it for something.
const signIns = (sites) => [...new Set([sites.app.url, sites.old.url].map((url) => new URL(url).origin))];

// Whether www is there for search engines, and the app is not.
export const searched = (sites) => !!sites.www?.search && sites.www.url !== sites.app.url;

// Changes `dir`, a copy of web/, into the sources of the site `kind`. added: the names of the pages that
// policies.mjs and licenses.mjs put in it; they are on the same site as the page about Botdle.
export function prepare(dir, sites, kind, added = []) {
  const { app, www, about } = places(sites, kind);
  if (sites.mcp?.shown) { // once, or the page would go on showing the other one
    for (const [file, from, to] of [["app.js", 'const MCP_URL = SUPABASE_URL + "/functions/v1/mcp";', `const MCP_URL = "${sites.mcp.url}";`], ["llms.txt", /`https:\/\/\w+\.supabase\.co\/functions\/v1\/mcp`/, `\`${sites.mcp.url}\``]]) {
      edit(path.join(dir, file), (text) => { if (text.split(from).length !== 2) throw new Error(`${file}: the MCP address is not there once`); return text.replace(from, () => to); });
    }
  }
  const theirs = added.map((name) => [`${LIVE}${name}/`, `${www}${name}/`]);
  each(dir, (file) => {
    if (/^(vendor|tests)\//.test(file) || !/\.(html|m?js|css|txt|sh|webmanifest)$/.test(file)) return;
    edit(path.join(dir, file), (text) => theirs.reduce((all, [from, to]) => all.replaceAll(from, to), text)
      .replaceAll(`const SITE = "${LIVE}"`, `const SITE = "${www}"`) // app.js: for install.sh and llms.txt
      .replaceAll(`${LIVE}about/shots/`, `${www}about/shots/`).replaceAll(`${LIVE}about/`, about)
      .replaceAll(`${LIVE}install.sh`, `${www}install.sh`).replaceAll(`${LIVE}llms.txt`, `${www}llms.txt`)
      .replaceAll(LIVE, app).replaceAll(new URL(LIVE).host, new URL(www).host));
  });
  if (kind === "old" || (kind === "app" && www !== app)) fs.rmSync(path.join(dir, CHECK), { recursive: true, force: true });
  else if (fs.existsSync(path.join(dir, CHECK))) edit(path.join(dir, CHECK, "check.js"), (text) => { // after the addresses above: it names the old one too
    const none = "const PARENTS = [];";
    if (text.split(none).length !== 2) throw new Error(`${CHECK}/check.js: "${none}" is not there once`);
    return text.replace(none, () => `const PARENTS = ${JSON.stringify(signIns(sites))};`);
  });
  if (kind === "old") return;
  edit(path.join(dir, "icons/site.webmanifest"), (text) => text.replace(`"id": "${new URL(LIVE).pathname}"`, `"id": "${new URL(app).pathname}"`));
  if (www === app) return;
  if (kind === "app") {
    fs.rmSync(path.join(dir, "about/index.html"));
    for (const name of added) fs.rmSync(path.join(dir, name), { recursive: true });
    return;
  }
  const MANIFEST = /^<link rel="manifest".*\n/m; // it is no app to install there
  for (const name of added) edit(path.join(dir, name, "index.html"), (text) => text.replace(MANIFEST, "").replaceAll('href="../"', `href="${app}"`).replaceAll('href="../about/"', 'href="../"'));
  // The page about Botdle is the front page there, one folder up.
  const page = path.join(dir, "about/index.html");
  edit(page, (text) => text.replace(MANIFEST, "")
    .replaceAll('"../"', `"${app}"`).replaceAll("`../?", `\`${app}?`).replaceAll("../", "./")
    .replaceAll('"about.css"', '"./about/about.css"').replaceAll("`shots/", "`about/shots/"));
  fs.renameSync(page, path.join(dir, "index.html"));
  fs.rmSync(path.join(dir, "oauth"), { recursive: true });
}

// Adds to `out`, the build of version `version`, what only this site has, and takes out what it must not have.
export function finish(out, sites, kind, version, templates, added = []) {
  if (kind !== "app") fs.rmSync(path.join(out, "sw.js"), { force: true });
  if (kind === "old") { if (sites.moved) sendOn(out, sites, version, templates, added); return; }
  const { app, www } = places(sites, kind), here = sites[kind];
  const put = (name, text) => fs.writeFileSync(path.join(out, name), text);
  put("wrangler.jsonc", `${JSON.stringify({ name: here.worker, compatibility_date: "2026-12-01", workers_dev: false, preview_urls: false,
    assets: { directory: "." }, routes: [{ pattern: new URL(here.url).host, custom_domain: true }] }, null, 2)}\n`);
  put(".assetsignore", `${["wrangler.jsonc", ".nojekyll", ".git", ".wrangler"].join("\n")}\n`);
  // A search engine has to read the noindex, so no robots.txt may keep it away from the app.
  const noindex = searched(sites) ? "  X-Robots-Tag: noindex\n" : "";
  // Any origin may read the files, as on GitHub Pages: the PDF preview runs without an origin and loads PDF.js.
  // Nobody else may show these pages in a frame, which a <meta> can't say.
  // The human check is for the sign-in pages only. All rules that fit count, /* first, and one header given twice is
  // joined: so it is taken off before it is set again. No address fits both of the last two.
  const framed = !fs.existsSync(path.join(out, CHECK)) ? "" : [CHECK, `${CHECK}/*`].map((at) => `/${at}\n  ! Content-Security-Policy\n  Content-Security-Policy: frame-ancestors ${signIns(sites).join(" ")}\n${kind === "www" ? noindex : ""}`).join("");
  put("_headers", `/*\n  Access-Control-Allow-Origin: *\n  Content-Security-Policy: frame-ancestors 'self'\n  X-Content-Type-Options: nosniff\n${kind === "app" ? noindex : ""}${framed}`);
  // Cloudflare looks at _redirects before the files, so none may be where it sends people away.
  if (www !== app && kind === "app") fs.rmSync(path.join(out, "about"), { recursive: true });
  // Lines with a * come last: Cloudflare takes every line after the first of them for a pattern too, and which pattern
  // wins is not up to their order here. A plain line above them always wins, so a file is not sent to its folder.
  const away = [["about", www], ...added.map((name) => [name, `${www}${name}/`])].flatMap(([from, to]) => [...(BESIDE[from] ?? []).map((f) => [`${from}/${f}`, `${to}${f}`]), [from, to], [`${from}/*`, to]])
    .sort(([a], [b]) => a.endsWith("*") - b.endsWith("*"));
  if (www !== app) put("_redirects", kind === "app" ? away.map(([from, to]) => `/${from} ${to} 302\n`).join("") : "/about / 302\n/about/ / 302\n");
}

// The old site after the move: each page becomes one that sends people to the same place at the new address.
// The app itself stays at old.html, for whoever has keys in this browser and still needs them there.
function sendOn(out, sites, version, templates, added) {
  const { app, www, about } = places(sites, "app"), folder = `v${version}`;
  const template = fs.readFileSync(path.join(templates, "index.html"), "utf8");
  for (const name of ["moved.js", "moved.css"]) fs.copyFileSync(path.join(templates, name), path.join(out, folder, name));
  const pages = [];
  each(out, (file) => { if (path.basename(file) === "index.html" && !/^v\d+\//.test(file)) pages.push(file); });
  for (const file of pages) {
    const dir = path.posix.dirname(file), text = fs.readFileSync(path.join(out, file), "utf8");
    const to = dir === "." ? app : dir === "about" ? about : `${added.includes(dir) ? www : app}${dir}/`;
    // What link previews read, and the news for open pages.
    const head = (text.match(/^<meta (name="(description|twitter:card)"|property="og:).*$/gm) ?? []).concat(text.match(/<meta name="botdle-news"[^>]*>/) ?? []);
    if (dir === ".") fs.renameSync(path.join(out, file), path.join(out, "old.html"));
    if (dir === "." && searched(sites)) edit(path.join(out, "old.html"), (html) => html.replace("</head>", '<meta name="robots" content="noindex">\n</head>'));
    // The app is not for search engines: what they know of the main page here goes to the page about Botdle.
    const canonical = dir === "." && searched(sites) ? www : to;
    const values = { to, canonical, up: "../".repeat(dir === "." ? 0 : dir.split("/").length), folder, version, head: head.join("\n"), old: dir === "." ? "old.html" : "" };
    fs.writeFileSync(path.join(out, file), template.replace(/\{\{(\w+)\}\}/g, (all, k) => values[k]));
  }
}
