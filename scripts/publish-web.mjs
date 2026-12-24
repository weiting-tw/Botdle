// The copy of web/ that goes to gh-pages. The sources carry no version numbers;
// this adds ?v=N to every local script, style and import, so that a browser
// never mixes files of two versions.
//   node scripts/publish-web.mjs publish <site-url> [remote]   main of the remote -> its gh-pages
//   node scripts/publish-web.mjs build <dir> <version>         only the copy, of this checkout
import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// A relative name of a script or style in a string, as the imports have it.
const IN_CODE = /(["'`])(\.\.?\/[^"'`\s]*?\.(?:m?js|css)(?:[?#][^"'`\s]*)?)\1/g;
// In a page: comments (left alone), <script> with what is inside, and <link>.
const ATTRS = `(?:"[^"]*"|'[^']*'|[^"'>])*>`;
const IN_PAGE = new RegExp(`<!--[\\s\\S]*?-->|(<script\\b${ATTRS})([\\s\\S]*?)(?=</script)|<link\\b${ATTRS}`, "gi");
const isLocal = (ref) => /^[^?#]*\.(m?js|css)([?#]|$)/.test(ref) && !/^([a-z][\w+.-]*:|\/\/)/i.test(ref);

// web/ from `src` into `out`, with ?v=`version` on the references.
function build(src, out, version) {
  if (!/^[1-9]\d*$/.test(version)) throw new Error(`the version must be a positive integer, not "${version}"`);
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`${out} is not empty`);
  const skip = (from) => path.relative(src, from) === "tests" || path.basename(from).startsWith(".");
  fs.cpSync(src, out, { recursive: true, filter: (from) => from === src || !skip(from) });
  const files = new Set(fs.readdirSync(out, { recursive: true }).filter((f) => fs.statSync(path.join(out, f)).isFile()));
  for (const file of files) {
    if (!/\.(html|js)$/.test(file) || file.startsWith("vendor/")) continue;
    // A number written by hand would be stale sooner or later, and a missing file breaks the page.
    const stamp = (ref) => {
      if (/[?#]/.test(ref)) throw new Error(`${file}: "${ref}" must have no ?v= or other query, publishing adds it`);
      if (!files.has(path.join(ref.startsWith("/") ? "." : path.dirname(file), ref))) throw new Error(`${file}: "${ref}" is not in the copy`);
      return `${ref}?v=${version}`;
    };
    const code = (text) => text.replace(IN_CODE, (all, q, ref) => q + stamp(ref) + q);
    const tag = (text, name) => text.replace(new RegExp(`(\\s${name}\\s*=\\s*)(["'])(.*?)\\2`, "i"),
      (all, before, q, ref) => isLocal(ref) ? before + q + stamp(ref) + q : all);
    // latin1 keeps every byte as it is; the names we look for are ASCII.
    const text = fs.readFileSync(path.join(out, file), "latin1");
    fs.writeFileSync(path.join(out, file), file.endsWith(".js") ? code(text) : text.replace(IN_PAGE, (all, script, body) =>
      script ? tag(script, "src") + code(body) : all.startsWith("<!--") ? all : tag(all, "href")), "latin1");
  }
  fs.writeFileSync(path.join(out, ".nojekyll"), "");
}

// No line-ending setting of this computer may change what is published.
const git = (args, { env, cwd = root } = {}) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "core.eol=lf", "-c", "core.safecrlf=false", ...args],
  { cwd, env: { ...process.env, ...env }, encoding: "utf8", stdio: "pipe", maxBuffer: 1 << 26 }).trim();

// One more than any number on gh-pages, also from a publish that stopped half way.
// 80 is the last one written by hand.
function nextVersion(pages) {
  let found = "";
  try {
    if (pages) found = git(["grep", "-hoE", "\\.(js|mjs|css)\\?v=[0-9]+", pages, "--", "*.html", "*.js", ":(exclude)vendor"]);
  } catch (e) {
    if (e.status !== 1) throw e; // 1: nothing matches
  }
  return String(1 + Math.max(80, ...[...found.matchAll(/=(\d+)/g)].map((m) => Number(m[1]))));
}

// Until the site has every one of these files exactly as in `dir`.
async function served(site, dir, files, seconds) {
  const deadline = Date.now() + seconds * 1000;
  for (let left = files; ;) {
    const queue = [...left], missing = [];
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let file; (file = queue.pop());) {
        const url = new URL(file.split("/").map(encodeURIComponent).join("/"), site);
        url.search = `chk=${Math.random().toString(36).slice(2)}`; // past any cache
        try {
          const r = await fetch(url, { signal: AbortSignal.timeout(Math.max(1000, Math.min(30000, deadline - Date.now()))) });
          const body = Buffer.from(await r.arrayBuffer()); // read it also when not ok, to free the connection
          if (r.ok && body.equals(fs.readFileSync(path.join(dir, file)))) continue;
        } catch {} // not there yet
        missing.push(file);
      }
    }));
    if (!(left = missing).length) return;
    if (!(Date.now() < deadline)) throw new Error(`after ${seconds} s the site does not show ${left.length} files, such as ${left.slice(0, 3).join(", ")}`);
    await new Promise((done) => setTimeout(done, 2000));
  }
}

// Two pushes: every file first, and the index.html pages, which name the new
// version, only when the site has all they ask for.
async function publish(siteUrl, remote) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-publish-"));
  const built = path.join(tmp, "built"), index = (name) => ({ GIT_INDEX_FILE: path.join(tmp, name) });
  let step = "reading the remote", now = `Nothing changed on ${remote} gh-pages.`;
  try {
    const site = new URL(siteUrl.replace(/\/?$/, "/")), wait = Number(process.env.PUBLISH_WAIT_SECONDS || 300);
    // ls-remote tells "there is no gh-pages yet" apart from "could not read".
    const refs = Object.fromEntries(git(["ls-remote", remote, "refs/heads/main", "refs/heads/gh-pages"]).split("\n").map((l) => l.split("\t").reverse()));
    const main = refs["refs/heads/main"], pages = refs["refs/heads/gh-pages"];
    if (!main) throw new Error(`${remote} has no main branch`);
    git(["fetch", "--quiet", "--no-tags", remote, "refs/heads/main", ...(pages ? ["refs/heads/gh-pages"] : [])]);

    step = "building";
    const version = nextVersion(pages);
    git(["read-tree", `${main}:web`], { env: index("main") });
    git(["checkout-index", "-a", `--prefix=${tmp}/web/`], { env: index("main") });
    build(path.join(tmp, "web"), built, version);
    const files = fs.readdirSync(built, { recursive: true }).filter((f) => f !== ".nojekyll" && fs.statSync(path.join(built, f)).isFile());

    // A commit of files in `built`, on top of `parent`; nothing is checked out.
    const gitDir = git(["rev-parse", "--absolute-git-dir"]);
    const commit = (name, parent, keep, add, what) => {
      const env = index(name);
      if (keep) git(["read-tree", keep], { env });
      git([`--git-dir=${gitDir}`, `--work-tree=${built}`, "add", "-f", ...add], { env, cwd: built }); // -f: no ignore rule applies
      return git(["commit-tree", git(["write-tree"], { env }), ...(parent ? ["-p", parent] : []), "-m", `Publish web/ from main ${main.slice(0, 7)} (?v=${version}): ${what}`]);
    };
    // Not forced: if gh-pages moved meanwhile, the push is rejected.
    const push = (sha) => git(["push", "--quiet", remote, `${sha}:refs/heads/gh-pages`]);

    step = "pushing the files";
    const first = commit("first", pages, pages, ["--ignore-removal", ".", ":(exclude,glob)**/index.html"], "files first");
    push(first);
    now = `The new files are on ${remote} gh-pages, but the index.html pages are still the old ones: run publish again.`;
    step = "waiting for the files";
    console.log(`version ${version}: files pushed, waiting for ${site}`);
    await served(site, built, files.filter((f) => path.basename(f) !== "index.html"), wait);

    step = "pushing the pages";
    push(commit("last", first, null, ["."], "pages last"));
    now = `Everything is pushed to ${remote} gh-pages, but the site has not shown all of it yet.`;
    step = "waiting for the site";
    console.log("pages pushed, waiting again");
    await served(site, built, files, wait);
    console.log(`Published version ${version}.`);
  } catch (e) {
    throw new Error(`Stopped while ${step}. ${now}\n${e.message}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === "build" && args.length === 2) build(path.join(root, "web"), path.resolve(args[0]), args[1]);
  else if (command === "publish" && (args.length === 1 || args.length === 2)) await publish(args[0], args[1] ?? "origin");
  else throw new Error("usage: publish-web.mjs publish <site-url> [remote] | build <dir> <version>");
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
