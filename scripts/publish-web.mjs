// The copy of web/ that goes to gh-pages. Every publish puts web/ in a folder of
// its own, v<N>/, and only then points the pages there. GitHub Pages does not
// look at a query, so nothing a page that is already out asks for is ever
// changed: old and new pages work at every moment, also when a publish stops.
//   node scripts/publish-web.mjs publish <site-url> [remote]   main of the remote -> its gh-pages
//   node scripts/publish-web.mjs build <dir> <version> [site]  only the copy, of this checkout
// The addresses are in sites.json; <site-url> is one of them, and [site] is old, app or www.
// licenses.mjs adds the page of third-party licenses, licenses/sbom.json and the links to it, and policies.mjs the
// policy pages and theirs, once docs/policies/ is filled in. pages.mjs writes the words into the page about Botdle, for
// search engines, guides.mjs adds the guides of docs/guides/ there, pricing.mjs the prices, and short-policies.mjs the
// short privacy policy and terms, while the policy pages are not ready.
// At the top of the copy are the index.html pages, the files that are no
// code and keep their address (icons, install.sh, llms.txt, pictures), and sw.js.
import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
// Version folders left on gh-pages, for pages opened before that still load more. About 8 MB each, and
// Pages puts up the whole site each time. A page older than that says to reload (gone() in app.js).
const KEEP = 30;
const LICENSES = "licenses"; // the folder of the page of licenses.mjs, which is loaded only where it is needed

// Shows notifications. A browser that has it asks for a newer one at the address it got it from, and it works only for
// pages beside it or below. So it is at the top, never in a version folder. Only the app has it (sites.mjs).
const WORKER = "sw.js";

const ROBOTS = "robots.txt"; // Cloudflare may put lines of its own before ours, as it is set there
// The names search engines go by there. Those that only collect texts for AI, which Cloudflare can keep away, are none of them.
const ENGINES = /^(\*|googlebot(-\w+)?|storebot-google|bingbot|msnbot|slurp|duckduckbot|baiduspider|yandex(bot)?|applebot|naverbot|yeti|seznambot|petalbot|sogou.*|coccocbot.*|qwantbot|qwantify|oai-searchbot|claude-searchbot|perplexitybot)$/;

// A relative name of a script or style in a string, as the imports have it.
const IN_CODE = /(["'`])(\.\.?\/[^"'`\s]*?\.(?:m?js|css)(?:[?#][^"'`\s]*)?)\1/g;
// In a page: comments (left alone), <script> with what is inside, and <link>.
const ATTRS = `(?:"[^"]*"|'[^']*'|[^"'>])*>`;
const IN_PAGE = new RegExp(`<!--[\\s\\S]*?-->|(<script\\b${ATTRS})([\\s\\S]*?)(?=</script)|<link\\b${ATTRS}`, "gi");
const isLocal = (ref) => /^[^?#]*\.(m?js|css)([?#]|$)/.test(ref) && !/^([a-z][\w+.-]*:|\/\/)/i.test(ref);
const list = (dir) => fs.readdirSync(dir, { recursive: true }).map((f) => f.split(path.sep).join("/"))
  .filter((f) => fs.statSync(path.join(dir, f)).isFile());

// A page at its own address, `file` of web/, with its scripts and styles taken from `folder`.
function pointed(text, file, web, folder) {
  const dir = path.posix.dirname(file);
  const to = (ref) => {
    if (/[?#]/.test(ref)) throw new Error(`${file}: "${ref}" must have no ?v= or other query, publishing adds it`);
    const name = path.posix.join(dir, ref);
    if (!fs.existsSync(path.join(web, name))) throw new Error(`${file}: "${ref}" is not in web/`);
    // Open pages look for app.js?v=N in the page that is online, to say there is a new one.
    return path.posix.relative(dir, `${folder}/${name}`) + (name === "app.js" ? `?v=${folder.slice(1)}` : "");
  };
  const code = (js) => js.replace(IN_CODE, (all, q, ref) => q + to(ref).replace(/^(?!\.)/, "./") + q);
  const tag = (html, name) => html.replace(new RegExp(`(\\s${name}\\s*=\\s*)(["'])(.*?)\\2`, "i"),
    (all, before, q, ref) => isLocal(ref) ? before + q + to(ref) + q : all);
  return text.replace(IN_PAGE, (all, script, body) => script ? tag(script, "src") + code(body) : all.startsWith("<!--") ? all : tag(all, "href"));
}

// web/ from `src` into `out`: all of it under v<version>/, and at the top what keeps its address.
function build(src, out, version) {
  if (!/^[1-9]\d*$/.test(version)) throw new Error(`the version must be a positive integer, not "${version}"`);
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`${out} is not empty`);
  const folder = `v${version}`, web = path.join(out, folder);
  const skip = (from) => path.relative(src, from) === "tests" || path.basename(from).startsWith(".");
  fs.cpSync(src, web, { recursive: true, filter: (from) => from === src || !skip(from) });
  // What is new, for the "new version" banner of open pages. Encoded: ASCII for latin1, no quotes,
  // and "app.js?v=5" in it can't be taken for the version number.
  const news = (process.env.PUBLISH_NEWS ?? "").replace(/\s+/g, " ").trim();
  const meta = news && `<meta name="botdle-news" content="${encodeURIComponent(news)}">`;
  const pages = [];
  for (const file of list(web)) {
    if (file.startsWith("vendor/")) continue; // only in the folder, as it is
    const code = /\.(html|m?js|css)$/.test(file);
    // latin1 keeps every byte as it is; the names we look for are ASCII.
    const text = code ? fs.readFileSync(path.join(web, file), "latin1") : "";
    // A number written by hand would give one module two addresses.
    if (/\.(m?js|css)\?v=/.test(text)) throw new Error(`${file}: take the ?v= off, the folder carries the version`);
    fs.mkdirSync(path.join(out, path.dirname(file)), { recursive: true });
    if (path.basename(file) === "index.html") {
      pages.push(file);
      let page = pointed(text, file, web, folder);
      if (meta && file === "index.html") {
        if (!page.includes("</head>")) throw new Error(`${file}: there is no </head> to put PUBLISH_NEWS before`);
        page = page.replace("</head>", `${meta}</head>`);
      }
      fs.writeFileSync(path.join(out, file), page, "latin1");
    } else if (file === WORKER) fs.renameSync(path.join(web, file), path.join(out, file));
    else if (!code) fs.copyFileSync(path.join(web, file), path.join(out, file));
  }
  for (const file of pages) fs.rmSync(path.join(web, file)); // one address for each page
  fs.writeFileSync(path.join(out, ".nojekyll"), "");
}

// The copy for one of the addresses in sites.json, from `web`, which is changed. sites.mjs has what differs.
// from: the folder with scripts/moved/, docs/guides/, docs/policies/, scripts/pricing/ and what makes pages of them. values: the text of values.json.
async function buildFor(web, out, version, sites, kind, from, added, values) {
  const { prepare, finish, searched } = await import("./sites.mjs"), forSearch = kind === "www" && sites.www.search ? await import("./pages.mjs") : null;
  const { readShort, linkShort, addShort } = await import("./short-policies.mjs");
  const short = searched(sites) && !added.includes("privacy") ? readShort(from, values) : null; // never both: they have the same addresses
  if (short && kind !== "www") await linkShort(web, sites);
  prepare(web, sites, kind, added);
  const more = [];
  if (forSearch) {
    const { readGuides, addGuides } = await import("./guides.mjs"), { readPricing, addPricing } = await import("./pricing.mjs");
    const guides = readGuides(from), pricing = readPricing(from);
    more.push(...[guides, pricing, short].filter(Boolean));
    await forSearch.addPages(web, sites, more);
    if (guides) await addGuides(web, sites, guides, from);
    if (pricing) await addPricing(web, sites, pricing, from);
    if (short) await addShort(web, sites, short, from);
  }
  build(web, out, version);
  finish(out, sites, kind, version, path.join(from, "scripts/moved"), added);
  forSearch?.addFiles(out, sites, added, more);
}

// No line-ending setting of this computer may change what is published.
const git = (args, { env, cwd = root } = {}) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "core.eol=lf", "-c", "core.safecrlf=false", ...args],
  { cwd, env: { ...process.env, ...env }, encoding: "utf8", stdio: "pipe", maxBuffer: 1 << 26 }).trim();

// What gh-pages has: its version folders, the page online, and the number it says.
function published(pages) {
  if (!pages) return { folders: [], live: 0 };
  const top = git(["ls-tree", "--name-only", pages]).split("\n");
  const page = top.includes("index.html") ? execFileSync("git", ["cat-file", "blob", `${pages}:index.html`], { cwd: root }) : null; // every byte
  return { folders: top.flatMap((n) => /^v(\d+)$/.exec(n)?.[1] ?? []).map(Number), live: Number(/app\.js\?v=(\d+)/.exec(page ?? "")?.[1] ?? 0), page };
}

// What stands before ours in the robots.txt of the site, or null where ours is not there as whole lines down to the end.
function beforeOurs(body, ours) {
  const at = body.length - ours.length;
  return at >= 0 && body.subarray(at).equals(ours) && (!at || body[at - 1] === 10) ? body.subarray(0, at).toString() : null;
}
// Whether those lines keep a search engine away from the whole site.
function keepsAway(lines) {
  let names = [], ruled = false; // who the rules are for, and whether one has come: after it a name begins anew
  for (const line of lines.replace(/^\ufeff/, "").split(/\r\n?|\n/)) {
    const [, key, value] = /^\s*([\w-]+)\s*:\s*(.*?)\s*$/.exec(line.replace(/#.*/, "")) ?? [], what = key?.toLowerCase();
    if (what === "user-agent") { if (ruled) { names = []; ruled = false; } names.push(value.toLowerCase().replace(/\/.*/, "")); }
    else if (what === "allow" || what === "disallow") {
      ruled = true;
      if (what === "disallow" && /^(\/?\*+|\/)\$?$/.test(value) && value !== "/$" && names.some((name) => ENGINES.test(name))) return true;
    }
  }
  return false;
}

// Until the site has every one of these files exactly as in `dir`. It asks for one
// file until that is there, and only then for the others: GitHub Pages takes minutes,
// and answers 429 to everything for a while when it is asked for all of them again and again.
async function served(site, dir, files, seconds) {
  const deadline = Date.now() + seconds * 1000;
  for (let left = files; ;) {
    let limited = 0, kept = null; // seconds to leave the site alone; lines in robots.txt that keep search engines away
    const there = async (file) => {
      const url = new URL(file.split("/").map(encodeURIComponent).join("/"), site);
      url.search = `chk=${Math.random().toString(36).slice(2)}`; // past any cache
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(Math.max(1000, Math.min(30000, deadline - Date.now()))) });
        const body = Buffer.from(await r.arrayBuffer()); // read it also when not ok, to free the connection
        if (r.status === 429) { // as long as it says, within reason; it may say nothing, or a date
          const after = Number(r.headers.get("retry-after"));
          limited = Math.max(limited, after > 0 ? Math.min(after, 120) : 30);
        }
        const ours = fs.readFileSync(path.join(dir, file));
        if (file !== ROBOTS) return r.ok && body.equals(ours);
        const more = r.ok ? beforeOurs(body, ours) : null;
        if (more && keepsAway(more)) kept = more;
        return more !== null;
      } catch {
        return false; // not there yet
      }
    };
    const [first, ...queue] = left, missing = [];
    if (await there(first)) {
      await Promise.all(Array.from({ length: 8 }, async () => {
        for (let file; !limited && (file = queue.pop());) if (!await there(file)) missing.push(file);
      }));
    } else missing.push(first);
    missing.push(...queue);
    if (kept) throw new Error(`robots.txt of ${site} keeps search engines away. These lines before ours are not from here; on Cloudflare, look at its settings for robots.txt and AI crawlers:\n${kept}`);
    if (!(left = missing).length) return;
    if (!(Date.now() < deadline)) throw new Error(`after ${seconds} s the site does not show ${left.length} files, such as ${left.slice(0, 3).join(", ")}`);
    await new Promise((done) => setTimeout(done, Math.max(limited, 2) * 1000));
  }
}

// The front page as a browser gets it. Cloudflare can put its own scripts in a page, and does so only when the
// request looks like one from a browser: served() doesn't see them. Now and then a browser still gets the page from
// before, `earlier`, when served() has seen the new one. Exactly that page is waited for; any other is an error at once.
async function untouched(site, dir, earlier, seconds) {
  for (const deadline = Date.now() + seconds * 1000; !await asPublished(site, dir, earlier);) {
    if (!(Date.now() < deadline)) throw new Error(`after ${seconds} s a browser still gets the page from before at ${site}\nLook again in a while: open it in a browser, or publish again.`);
    await new Promise((done) => setTimeout(done, 2000));
  }
}
// Whether a browser gets the page as published: false when it gets the one from before.
async function asPublished(site, dir, earlier) {
  const url = new URL(`?chk=${Math.random().toString(36).slice(2)}`, site), page = fs.readFileSync(path.join(dir, "index.html"));
  let r, body;
  try {
    r = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { Accept: "text/html,application/xhtml+xml,*/*;q=0.8", "Accept-Language": "en", "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36" } });
    body = Buffer.from(await r.arrayBuffer());
  } catch (e) { // "fetch failed" says nothing: why is in the cause
    const why = e.cause?.code ?? e.cause?.message;
    throw new Error(`could not look at ${site}: ${e.message}${why ? ` (${why})` : ""}\nNobody knows yet whether a browser gets the page as published. Open it in a browser, or publish again.`);
  }
  if (!r.ok) throw new Error(`a browser gets ${r.status} for ${site}`);
  if (body.equals(page)) return true;
  if (earlier && body.equals(earlier)) return false;
  if (!body.length) throw new Error(`a browser gets an empty page at ${site}`);
  if (r.redirected) throw new Error(`a browser is sent on from ${site} to ${r.url}, which is not the page published`);
  const ours = new Set(`${page}${earlier ?? ""}`.match(/<script\b[^>]*>/gi)), added = (body.toString().match(/<script\b[^>]*>/gi) ?? []).filter((tag) => !ours.has(tag));
  throw new Error(`a browser gets another page than the one published at ${site}${added.length ? `, with this added: ${added.join(" ").slice(0, 500)}` : ""}\nSomething on the way changes it. On Cloudflare, see step 1 of docs/domain-move.md.`);
}

// Whether search engines are told to leave the front page out, as `_headers` in `dir` says: the app, and nobody else.
// Without that file, as on GitHub Pages, there is nothing to look at.
async function forSearch(site, dir, seconds) {
  const file = path.join(dir, "_headers");
  if (!fs.existsSync(file)) return;
  const wanted = /^\/\*\n(?: .*\n)*? +X-Robots-Tag: noindex$/m.test(fs.readFileSync(file, "utf8"));
  for (const deadline = Date.now() + seconds * 1000; ;) {
    let said;
    try {
      const url = new URL(`?chk=${Math.random().toString(36).slice(2)}`, site), r = await fetch(url, { signal: AbortSignal.timeout(30000) });
      await r.arrayBuffer(); // to free the connection
      said = r.ok ? r.headers.get("x-robots-tag") ?? "" : `it answers ${r.status}`;
      if (r.ok && /\b(noindex|none)\b/i.test(said) === wanted) return;
    } catch (e) { said = e.message; }
    if (!(Date.now() < deadline)) throw new Error(`${site} ${wanted ? "must tell search engines to leave it out (X-Robots-Tag: noindex), and doesn't" : "must not tell search engines to leave it out, and does"}: "${said}"`);
    await new Promise((done) => setTimeout(done, 2000));
  }
}

// Two pushes: the new folder first, which no page asks for yet, and the pages
// that point there only when the site has all of it.
async function publish(siteUrl, remote) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-publish-"));
  const built = path.join(tmp, "built"), index = (name) => ({ GIT_INDEX_FILE: path.join(tmp, name) });
  let step = "reading the remote", branch = "gh-pages", now = `Nothing changed on ${remote}.`;
  try {
    const site = new URL(siteUrl.replace(/\/?$/, "/")), wait = Number(process.env.PUBLISH_WAIT_SECONDS || 300);
    // ls-remote tells "there is no such branch yet" apart from "could not read".
    const refs = Object.fromEntries(git(["ls-remote", remote, "refs/heads/*"]).split("\n").map((l) => l.split("\t").reverse()));
    const main = refs["refs/heads/main"];
    if (!main) throw new Error(`${remote} has no main branch`);
    git(["fetch", "--quiet", "--no-tags", remote, "refs/heads/main"]);
    // What main says about the addresses, as for web/. Without the file there is only GitHub Pages.
    let sites = null, kind = null;
    if (git(["ls-tree", "--name-only", main, "scripts/sites.json"])) {
      const { readSites, kindOf } = await import("./sites.mjs");
      sites = readSites(git(["show", `${main}:scripts/sites.json`]));
      kind = kindOf(sites, site.href);
      branch = sites[kind].branch;
    }
    const pages = refs[`refs/heads/${branch}`];
    if (pages) git(["fetch", "--quiet", "--no-tags", remote, `refs/heads/${branch}`]);

    step = "building";
    // Larger than any before, also after a publish that stopped half way. Numbers from 80 on were written by hand.
    const { folders, live, page: earlier } = published(pages);
    const version = 1 + Math.max(80, live, ...folders), folder = `v${version}`;
    const isOnMain = (what) => !!git(["ls-tree", "--name-only", main, what]);
    const take = (dir) => { // a folder of main, into tmp
      const env = index(`${dir.replaceAll("/", "-")}.index`);
      git(["read-tree", `${main}:${dir}`], { env });
      git(["checkout-index", "-a", `--prefix=${tmp}/${dir}/`], { env });
    };
    take("web");
    // The page of licenses and the policy pages too are as main has them, never as this checkout does.
    const names = [LICENSES], added = []; // the pages that there can be, and that there are
    if (isOnMain("scripts/components")) {
      const { addLicenses } = await import("./licenses.mjs");
      for (const dir of ["scripts/components", "scripts/licenses", "supabase/functions", "connector", "proxy"]) if (isOnMain(dir)) take(dir);
      addLicenses(path.join(tmp, "web"), tmp, { version: String(version), at: new Date(git(["show", "-s", "--format=%ct", main]) * 1000).toISOString() });
      added.push(LICENSES);
    }
    if (isOnMain("docs/policies/values.json")) {
      const { addPolicies, NAMES } = await import("./policies.mjs");
      for (const dir of ["docs/policies", "scripts/policies"]) take(dir);
      const left = addPolicies(path.join(tmp, "web"), path.join(tmp, "docs/policies"), path.join(tmp, "scripts/policies"));
      names.push(...NAMES);
      if (!left.length) added.push(...NAMES);
      else console.log(`Without the policy pages: ${left.length} things are still to be filled in or done (node scripts/policies.mjs lists them).`);
    }
    const loose = ["old.html"]; // files that go when a build doesn't have them, such as after a move that was taken back: the folder it needs goes one day
    const anew = []; // folders that a build has as a whole or not at all: no page of before stays in them
    if (sites) {
      const { FOLDERS, FILES } = await import("./pages.mjs");
      anew.push(...FOLDERS); loose.push(...FILES);
      take("scripts/moved");
      for (const its of ["docs/guides", "docs/policies", "scripts/pricing"]) if (isOnMain(its)) for (const dir of [its, "scripts/guides", "scripts/policies"]) if (!fs.existsSync(path.join(tmp, dir)) && isOnMain(dir)) take(dir); // the last two: they look alike
      const values = path.join(tmp, "docs/policies/values.json");
      await buildFor(path.join(tmp, "web"), built, String(version), sites, kind, tmp, added, fs.existsSync(values) ? fs.readFileSync(values, "utf8") : undefined);
    } else build(path.join(tmp, "web"), built, String(version));
    const files = list(built).filter((f) => !["_headers", "_redirects", "wrangler.jsonc", ".assetsignore", ".nojekyll"].includes(f));

    // A commit on top of `parent`, made in an index of its own from the files in `built`; nothing is checked out.
    const gitDir = git(["rev-parse", "--absolute-git-dir"]);
    const commit = (name, parent, what, ...changes) => {
      const env = index(name);
      if (parent) git(["read-tree", parent], { env });
      for (const args of changes) git([`--git-dir=${gitDir}`, `--work-tree=${built}`, ...args], { env, cwd: built });
      return git(["commit-tree", git(["write-tree"], { env }), ...(parent ? ["-p", parent] : []), "-m", `Publish web/ from main ${main.slice(0, 7)} (v${version}): ${what}`]);
    };
    // Not forced: if gh-pages moved meanwhile, the push is rejected.
    const push = (sha) => git(["push", "--quiet", remote, `${sha}:refs/heads/${branch}`]);

    step = "pushing the new folder";
    const first = commit("first", pages, "the folder", ["add", "-f", folder, ".nojekyll"]); // -f: no ignore rule applies
    // A site on Cloudflare can only be connected once its branch is there, so nothing can show it yet.
    if (!pages && sites?.[kind].worker) {
      push(commit("last", first, "the pages", ["add", "-f", "--ignore-removal", "."]));
      console.log(`version ${version} is on the new branch ${branch}. Connect it in Cloudflare (docs/domain-move.md), then run publish again: that also checks the site.`);
      return;
    }
    push(first);
    now = `The new version is on ${remote} ${branch} in ${folder}/, but no page points there yet: what is online works as before. Run publish again.`;
    step = "waiting for the folder";
    console.log(`version ${version}: ${folder}/ pushed, waiting for ${site}`);
    await served(site, built, files.filter((f) => f.startsWith(`${folder}/`)), wait);

    step = "pushing the pages";
    now = `No page points to ${folder}/ unless ${remote} took this push after all; what is online works either way. Run publish again.`;
    // The oldest folders go. The one the pages used until now stays.
    const old = folders.filter((v) => v !== live).sort((a, b) => b - a).slice(KEEP - 2).map((v) => `v${v}`);
    const gone = names.filter((name) => !files.includes(`${name}/index.html`)); // pages that are not online any more, or on another site now
    push(commit("last", first, "the pages", ...(anew.length ? [["rm", "-r", "-f", "-q", "--cached", "--ignore-unmatch", "--", ...anew]] : []), ["add", "-f", "--ignore-removal", "."], ...(old.length ? [["rm", "-r", "-f", "-q", "--cached", ...old]] : []),
      ["rm", "-f", "-q", "--cached", "--ignore-unmatch", "--", ...loose.filter((name) => !files.includes(name))],
      ...(gone.length ? [["rm", "-r", "-f", "-q", "--cached", "--ignore-unmatch", ...gone]] : [])));
    now = `Everything is pushed to ${remote} ${branch}, but the site has not shown all of it yet.`;
    step = "waiting for the site";
    console.log("pages pushed, waiting again");
    await served(site, built, files.filter((f) => !f.startsWith(`${folder}/`)), wait);
    now = `Version ${version} is online.`;
    step = "looking at the front page as a browser does";
    await untouched(site, built, earlier, wait);
    step = "looking at what search engines are told";
    await forSearch(site, built, wait);
    console.log(`Published version ${version}.`);
  } catch (e) {
    throw new Error(`Stopped while ${step}. ${now}\n${e.message}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === "build" && (args.length === 2 || args.length === 3)) {
    const [out, version, kind] = args, tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-build-")), web = path.join(tmp, "web"), docs = path.join(root, "docs/policies");
    try {
      fs.cpSync(path.join(root, "web"), web, { recursive: true, filter: (from) => path.relative(path.join(root, "web"), from) !== "tests" });
      const added = [];
      let values;
      if (fs.existsSync(path.join(root, "scripts/components"))) {
        const { addLicenses } = await import("./licenses.mjs");
        addLicenses(web, root, { version }); // without a time: this checkout may be like no commit
        added.push(LICENSES);
      }
      if (fs.existsSync(path.join(docs, "values.json"))) {
        const { addPolicies, NAMES } = await import("./policies.mjs"), other = process.env.PUBLISH_POLICY_VALUES; // another values.json, for the tests and to look at the pages
        values = fs.readFileSync(other || path.join(docs, "values.json"), "utf8");
        if (!addPolicies(web, docs, path.join(root, "scripts/policies"), values).length) added.push(...NAMES);
      }
      if (!kind) build(web, path.resolve(out), version);
      else {
        const { readSites } = await import("./sites.mjs"), sites = readSites(fs.readFileSync(process.env.PUBLISH_SITES || path.join(root, "scripts/sites.json"), "utf8")); // PUBLISH_SITES: other addresses, for the tests
        if (!sites[kind]?.url) throw new Error(`"${kind}" is no site in sites.json`);
        await buildFor(web, path.resolve(out), version, sites, kind, root, added, values);
      }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  else if (command === "publish" && (args.length === 1 || args.length === 2)) await publish(args[0], args[1] ?? "origin");
  else throw new Error("usage: publish-web.mjs publish <site-url> [remote] | build <dir> <version> [old|app|www]");
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
