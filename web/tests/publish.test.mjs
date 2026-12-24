// The copy of web/ that is published, and how it gets to gh-pages: scripts/publish-web.mjs.
//   cd web/tests && node publish.test.mjs        (needs nothing installed but git)
import fs from "fs";
import os from "os";
import http from "http";
import { execFileSync, spawn, spawnSync } from "child_process";
import path from "path";
import { fileURLToPath } from "url";
const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(web, "..", "scripts", "publish-web.mjs");
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-publish-"));

// Every file under a folder, without tests/ and dot files.
const files = (dir) => fs.readdirSync(dir, { recursive: true })
  .filter((f) => !/^tests(\/|$)|(^|\/)\./.test(f) && fs.statSync(path.join(dir, f)).isFile()).sort();
const ours = (f) => /\.(html|js)$/.test(f) && !f.startsWith("vendor/");

// --- no version numbers in the sources
const numbered = files(web).filter((f) => ours(f) && /\.(m?js|css)\?v=/.test(fs.readFileSync(path.join(web, f), "utf8")));
check("no source in web/ has a ?v= on a script or style (publishing adds it)", !numbered.length, numbered.join(" "));

// --- the copy of the real web/
const node = (prog, ...args) => spawnSync(process.execPath, [prog, ...args], { encoding: "utf8" });
const out = path.join(tmp, "out");
const built = node(script, "build", out, "81");
check("build of web/ succeeds", built.status === 0, built.stderr);
if (built.status === 0) {
  const sources = files(web), copies = files(out), want = [...sources, ".nojekyll"].sort();
  const all = fs.readdirSync(out, { recursive: true }).filter((f) => fs.statSync(path.join(out, f)).isFile()).sort();
  check("it holds web/ without tests/, and an empty .nojekyll", all.join() === want.join() && !fs.readFileSync(path.join(out, ".nojekyll")).length,
    [...all.filter((f) => !want.includes(f)), ...want.filter((f) => !all.includes(f))].join(" "));
  const bytes = (dir, f) => fs.readFileSync(path.join(dir, f), "latin1");
  const changed = sources.filter((f) => copies.includes(f) && (ours(f) ? bytes(out, f).replaceAll("?v=81", "") : bytes(out, f)) !== bytes(web, f));
  check("apart from ?v=81 every byte is the same, and vendor/ and other files are untouched", !changed.length, changed.join(" "));
  // Found on its own, more loosely than the program does: whatever follows import or from, and every script and link tag.
  const refs = copies.filter(ours).flatMap((f) => [
    ...bytes(out, f).matchAll(/\b(?:from|import)\s*\(?\s*["'`]([^"'`\n]*)["'`]/g),
    ...(f.endsWith(".html") ? bytes(out, f).matchAll(/<(?:script|link)\b[^>]*?\s(?:src|href)\s*=\s*["']?([^"'\s>]*)/gi) : []),
  ].map((m) => [f, m[1]])).filter(([, to]) => /\.(m?js|css)($|[?#])/.test(to) && !/^([a-z]+:|\/\/)/i.test(to));
  const bare = refs.filter(([, to]) => !to.endsWith("?v=81"));
  check("every local script, style and import carries ?v=81", refs.length > 20 && !bare.length, bare.join(" "));
  const stamps = copies.filter(ours).reduce((n, f) => n + bytes(out, f).split("?v=81").length - 1, 0);
  check("and nothing else does", stamps === refs.length, `${stamps} stamps, ${refs.length} references`);
  for (const [f, to] of [["app.js", "./config.js"], ["oauth/consent/consent.js", "../../config.js"],
    ["supabase.js", "./vendor/supabase-js-2.49.4/supabase.js"], ["e2e/e2e.js", "../vendor/hpke-1.1.10/index.js"]]) {
    check(`${f} imports ${to}?v=81`, bytes(out, f).includes(`"${to}?v=81"`));
  }
  check("pdf-view.html, whose script is pinned by a hash, is unchanged", bytes(out, "pdf-view.html") === bytes(web, "pdf-view.html"));
}

// --- every form of reference, and what it refuses: a small repo of its own
const put = (dir, all) => { for (const [f, text] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); } };
const fixture = (name, all) => {
  const repo = path.join(tmp, name);
  put(path.join(repo, "web"), all);
  put(repo, { "scripts/publish-web.mjs": fs.readFileSync(script) });
  return (dir = path.join(repo, "out"), version = "7") => ({ ...node(path.join(repo, "scripts/publish-web.mjs"), "build", dir, version), dir });
};
const PAGE = `<!doctype html>
<!-- <script src="gone.js"></script> -->
<link rel=stylesheet href="s.css"><link href='sub/t.css' rel="stylesheet">
<link rel="icon" href="i.svg"><link rel="manifest" href="m.webmanifest">
<link rel="stylesheet" href="https://example.com/x.css"><script src="//example.com/x.js"></script>
<a href="a.js">a</a><iframe src="v.html?v=4"></iframe>
<script type="module" src="a.js"></script>
<script type="module">import "./a.js"; const f = "v.html?v=3";</script>
`;
const CODE = `import a from "./a.js";
import './a.js';
export { b } from "../a.js";
const c = await import("../s.css");
const d = LIB + "legacy/x.js", e = "./";
`;
const good = { "p.html": PAGE, "a.js": "", "s.css": "", "sub/t.css": "", "sub/c.js": CODE, "sub/a.js": "", "vendor/v.js": `import "./w.js";\n`, "vendor/w.js": "" };
const all = fixture("good", good)();
const read = (f) => fs.existsSync(path.join(all.dir, f)) ? fs.readFileSync(path.join(all.dir, f), "utf8") : "";
check("tags: local scripts and styles only, not icons, links, iframes or other sites", read("p.html") === PAGE
  .replace('"s.css"', '"s.css?v=7"').replace("'sub/t.css'", "'sub/t.css?v=7'").replace('src="a.js"', 'src="a.js?v=7"').replace('"./a.js"', '"./a.js?v=7"'), all.stderr + read("p.html"));
check("code: import, export from and import(), not other strings", read("sub/c.js") === CODE
  .replaceAll('a.js"', 'a.js?v=7"').replace("a.js'", "a.js?v=7'").replace('s.css"', 's.css?v=7"'), read("sub/c.js"));
check("files in vendor/ stay as they are", read("vendor/v.js") === good["vendor/v.js"], read("vendor/v.js"));

let n = 0;
const refuses = (what, extra, says, dir, version) => {
  const r = fixture(`bad${++n}`, { ...good, ...extra })(dir, version);
  check(`build stops: ${what}`, r.status > 0 && says.test(r.stderr) && !/\n {4}at /.test(r.stderr), `${r.status} ${r.stderr}`);
};
const full = path.join(tmp, "full");
put(full, { "keep": "me" });
refuses("the folder has something in it", {}, /not empty/, full);
check("and leaves it alone", fs.readdirSync(full).join() === "keep");
for (const v of ["0", "1.5", "x", ""]) refuses(`version "${v}"`, {}, /version/, undefined, v);
refuses("an import already has a number", { "b.js": `import "./a.js?v=3";` }, /b\.js.*a\.js\?v=3.*query/);
refuses("an import has any query", { "b.js": `import "./a.js?x";` }, /b\.js.*a\.js\?x.*query/);
refuses("a tag already has a number", { "q.html": `<script src="a.js?v=3"></script>` }, /q\.html.*a\.js\?v=3.*query/);
refuses("an imported file is not there", { "b.js": `import "./no.js";` }, /b\.js.*no\.js/);
refuses("a tag's file is not there", { "q.html": `<link href="no.css">` }, /q\.html.*no\.css/);
refuses("an import points into tests/", { "b.js": `import "./tests/x.js";`, "tests/x.js": "" }, /b\.js.*tests\/x\.js/);

// --- publishing, to a bare repo on disk that a small server here serves, as Pages would
const bare = path.join(tmp, "remote.git"), clone = path.join(tmp, "clone"), other = path.join(tmp, "other");
// Nothing from this computer's git settings; its own name, so that CI can commit.
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "test", GIT_COMMITTER_EMAIL: "test@example.com" };
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { env, encoding: "utf8", stdio: "pipe", maxBuffer: 1 << 28 }).trim();
// A repo with these files, committed and pushed to `branch` of the bare one.
const push = (dir, branch, all) => {
  if (!fs.existsSync(path.join(dir, ".git"))) { fs.mkdirSync(dir, { recursive: true }); git(dir, "init", "-q"); git(dir, "remote", "add", "origin", bare); }
  put(dir, all);
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "x"); git(dir, "push", "-q", "origin", `HEAD:refs/heads/${branch}`);
};
git(tmp, "init", "-q", "--bare", bare);
git(bare, "config", "receive.autogc", "false");
push(clone, "main", { "scripts/publish-web.mjs": fs.readFileSync(script), ...Object.fromEntries(files(web).map((f) => [`web/${f}`, fs.readFileSync(path.join(web, f))])) });
// The page as it was left by hand. The number in vendor/ is not one of ours.
push(path.join(tmp, "seed"), "gh-pages", { "index.html": `<script type="module" src="app.js?v=80"></script>`, "app.js": "old", "old.js": "old", "vendor/x.js": `"./y.js?v=999"` });
// Someone else moves main on; this clone has not fetched that, and has work of its own that is not on main.
git(tmp, "clone", "-q", "-b", "main", bare, other);
push(other, "main", { "web/llms.txt": "newer than the clone\n" });
push(clone, "topic", { "web/local.js": "// committed, but not on main\n" });
fs.appendFileSync(path.join(clone, "web/app.js"), "// not committed\n");
put(clone, { "web/untracked.js": "// not even added\n" });
const state = () => [git(clone, "status", "--porcelain"), git(clone, "for-each-ref", "refs/heads"), git(clone, "symbolic-ref", "HEAD")].join("\n");
const before = state();

const head = () => { try { return fs.readFileSync(path.join(bare, "refs/heads/gh-pages"), "utf8").trim(); } catch { return ""; } };
const trees = new Map();
const tree = (sha) => {
  if (!trees.has(sha)) {
    const list = git(bare, "ls-tree", "-r", sha).split("\n").map((l) => l.split(/\s+/));
    const all = execFileSync("git", ["-C", bare, "cat-file", "--batch"], { env, input: list.map((l) => `${l[2]}\n`).join(""), maxBuffer: 1 << 28 });
    let at = 0;
    trees.set(sha, new Map(list.map((l) => {
      const from = all.indexOf("\n", at) + 1, size = Number(all.toString("latin1", at, from).split(" ")[2]);
      at = from + size + 1;
      return [l[3], all.subarray(from, from + size)];
    })));
  }
  return trees.get(sha);
};
let stale = () => false, seen = [];
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost"), sha = head(), file = decodeURIComponent(url.pathname.replace("/site/", ""));
  const old = stale(file), body = old ? "old" : sha && url.pathname.startsWith("/site/") ? tree(sha).get(file) : undefined;
  seen.push({ file, sha, right: !old && !!body, busted: url.search.length > 1 });
  res.statusCode = body ? 200 : 404;
  res.end(body);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
// Settings that would change or leave out files, if the program let them.
put(tmp, { "gitconfig": `[core]\n\tautocrlf = true\n\texcludesFile = ${path.join(tmp, "ignore")}\n`, "ignore": "*.js\n*.png\n" });
const publish = ({ wait = 120, remote } = {}) => new Promise((done) => {
  seen = [];
  const p = spawn(process.execPath, [path.join(clone, "scripts/publish-web.mjs"), "publish", `http://127.0.0.1:${server.address().port}/site`, ...(remote ? [remote] : [])],
    { cwd: tmp, env: { ...env, GIT_CONFIG_GLOBAL: path.join(tmp, "gitconfig"), PUBLISH_WAIT_SECONDS: String(wait) } });
  let text = "";
  p.stdout.on("data", (d) => { text += d; });
  p.stderr.on("data", (d) => { text += d; });
  p.on("close", (status) => done({ status, text }));
});
const changes = (a, b) => git(bare, "diff", "--no-renames", "--name-status", a, b).split("\n").filter(Boolean).map((l) => l.split("\t"));
const shown = (f, sha = head()) => tree(sha).get(f)?.toString() ?? "";
const versionOf = (f, sha) => shown(f, sha).match(/app\.js\?v=(\d+)/)?.[1];

const seed = head();
let once = true;
stale = (f) => f === "app.js" && once && !(once = false); // the site is a moment behind
let r = await publish();
check("the first publish succeeds and says the version", r.status === 0 && /\b81\b/.test(r.text), r.text);
const second = head(), first = git(bare, "rev-parse", `${second}^`);
check("in two commits on top of gh-pages", git(bare, "rev-parse", `${first}^`) === seed);
const early = changes(seed, first), late = changes(first, second);
check("the first one adds the files: no index.html, nothing removed", early.length > 200 && !early.some(([what, f]) => what === "D" || path.basename(f) === "index.html"),
  early.filter(([what, f]) => what === "D" || path.basename(f) === "index.html").join(" "));
check("the second one has the index.html pages, and removes what web/ no longer has",
  late.every(([what, f]) => what === "D" || path.basename(f) === "index.html") && late.filter(([what]) => what === "D").map(([, f]) => f).sort().join() === "old.js,vendor/x.js", late.join(" "));
const unseen = [...tree(first).keys()].filter((f) => f !== ".nojekyll" && path.basename(f) !== "index.html" && !["old.js", "vendor/x.js"].includes(f)
  && !seen.some((s) => s.file === f && s.sha === first && s.right));
check("the pages are pushed only after the site showed every other file as it is now", !unseen.length, unseen.slice(0, 5).join(" "));
check("every request asks past the cache", seen.length > 200 && seen.every((s) => s.busted));
const expect = path.join(tmp, "expect");
git(other, "pull", "-q", "origin", "main");
node(path.join(other, "scripts/publish-web.mjs"), "build", expect, "81");
const same = (sha) => {
  const want = [...files(expect), ".nojekyll"].sort(), got = [...tree(sha).keys()].sort();
  return got.join() === want.join() && want.every((f) => fs.readFileSync(path.join(expect, f)).equals(tree(sha).get(f)));
};
check("gh-pages is now the build of the remote's main, version 81", same(second));
check("nothing from this checkout that is not on main", !shown("app.js").includes("not committed") && !tree(second).has("local.js") && !tree(second).has("untracked.js"));
check("and the checkout is as it was", state() === before, state());

stale = () => false;
r = await publish();
check("publishing again gives 82", r.status === 0 && versionOf("index.html") === "82" && versionOf("app.js") === undefined && shown("app.js").includes(`i18n.js?v=82`), r.text);

const at82 = head();
stale = (f) => f === "locales/en.js";
r = await publish({ wait: 5 });
check("a site that never shows a file stops it", r.status > 0 && /waiting for the files/.test(r.text) && /index\.html.*old.*again/s.test(r.text), r.text);
check("with no index.html changed", git(bare, "rev-parse", `${head()}^`) === at82 && !changes(at82, head()).some(([, f]) => path.basename(f) === "index.html") && versionOf("index.html") === "82");
stale = () => false;
r = await publish();
check("the next run takes a larger number than the half publish", r.status === 0 && versionOf("index.html") === "84" && shown("app.js").includes("i18n.js?v=84"), `${versionOf("index.html")} ${r.text}`);

stale = (f) => f === "index.html";
r = await publish({ wait: 5 });
check("a site that does not show the new pages in time: everything is pushed, and it says so", r.status > 0 && /Everything is pushed/.test(r.text) && versionOf("index.html") === "85", r.text);
stale = () => false;

const hook = path.join(bare, "hooks/pre-receive"), held = head();
fs.mkdirSync(path.dirname(hook), { recursive: true });
fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
r = await publish();
check("a rejected push stops it, and nothing changed", r.status > 0 && /pushing the files/.test(r.text) && /Nothing changed/.test(r.text) && head() === held && !seen.length, r.text);
fs.writeFileSync(hook, "#!/bin/sh\n[ -e once ] && exit 1\ntouch once\n", { mode: 0o755 });
r = await publish();
check("a rejected second push leaves the old pages, and says to run it again",
  r.status > 0 && /pushing the pages/.test(r.text) && /index\.html.*old.*again/s.test(r.text) && git(bare, "rev-parse", `${head()}^`) === held && versionOf("index.html") === "85", r.text);
fs.rmSync(hook);

r = await publish({ remote: "nowhere" });
check("a remote that can't be read is an error, not an empty site", r.status > 0 && /Nothing changed/.test(r.text), r.text);
git(bare, "update-ref", "-d", "refs/heads/gh-pages");
r = await publish({ remote: "origin" });
check("the very first publish, with no gh-pages branch yet", r.status === 0 && versionOf("index.html") === "81" && git(bare, "rev-list", "--count", "gh-pages") === "2", r.text);
server.close();
server.closeAllConnections();

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
