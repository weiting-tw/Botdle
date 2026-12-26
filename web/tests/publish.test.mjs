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
delete process.env.PUBLISH_NEWS; // only the checks that are about it set it
fs.writeFileSync(path.join(tmp, "values.json"), '{ "values": { "x": { "value": null } }, "checks": {} }'); // without the policy pages, also once they are online: policies.test.mjs
process.env.PUBLISH_POLICY_VALUES = path.join(tmp, "values.json");

// Every file under a folder, without tests/ and dot files.
const files = (dir) => fs.readdirSync(dir, { recursive: true })
  .filter((f) => !/^tests(\/|$)|(^|\/)\./.test(f) && fs.statSync(path.join(dir, f)).isFile()).sort();
const ours = (f) => /\.(html|m?js|css)$/.test(f) && !f.startsWith("vendor/");
const isPage = (f) => path.basename(f) === "index.html";

// --- no version numbers in the sources
const numbered = files(web).filter((f) => ours(f) && /\.(m?js|css)\?v=/.test(fs.readFileSync(path.join(web, f), "utf8")));
check("no source in web/ has a ?v= on a script or style (publishing adds it)", !numbered.length, numbered.join(" "));

// --- the copy of the real web/, without the page of licenses: licenses.test.mjs has what that adds
const node = (prog, ...args) => spawnSync(process.execPath, [prog, ...args], { encoding: "utf8" });
const real = path.join(tmp, "real/scripts/publish-web.mjs");
fs.cpSync(web, path.join(tmp, "real/web"), { recursive: true, filter: (f) => f !== path.join(web, "tests") });
fs.mkdirSync(path.dirname(real)); fs.copyFileSync(script, real);
const out = path.join(tmp, "out");
const built = node(real, "build", out, "81");
check("build of web/ succeeds", built.status === 0, built.stderr);
if (built.status === 0) {
  // sw.js is code, and still only at the top: a browser asks for it at that one address.
  const everyFile = files(web), sources = everyFile.filter((f) => f !== "sw.js"), pages = sources.filter(isPage), bytes = (dir, f) => fs.readFileSync(path.join(dir, f), "latin1");
  // At the top: the pages, and what is no code and keeps its address. Under v81/: all of web/ but the pages.
  const top = [...pages, "sw.js", ...sources.filter((f) => !/\.(m?js|css|html)$/.test(f) && !f.startsWith("vendor/"))];
  const want = [...top, ...sources.filter((f) => !isPage(f)).map((f) => `v81/${f}`), ".nojekyll"].sort();
  const all = fs.readdirSync(out, { recursive: true }).filter((f) => fs.statSync(path.join(out, f)).isFile()).sort();
  check("it holds web/ under v81/, the pages, sw.js and the other files that are no code at the top, and no tests/", all.join() === want.join() && !bytes(out, ".nojekyll"),
    [...all.filter((f) => !want.includes(f)), ...want.filter((f) => !all.includes(f))].join(" "));
  const changed = [...sources.filter((f) => !isPage(f)).filter((f) => bytes(out, `v81/${f}`) !== bytes(web, f)), ...top.filter((f) => !isPage(f) && bytes(out, f) !== bytes(web, f))];
  check("but for the pages, every byte is the same", !changed.length, changed.join(" "));
  // Found on its own, not with the program's patterns: every src, href, from and import of a page.
  const REF = /(\s(?:src|href)\s*=\s*["']?|\b(?:from|import)\s*\(?\s*["'`])([^"'`\s>]*)/gi;
  const wrong = [];
  let moved = 0;
  for (const page of pages) {
    const before = [...bytes(web, page).matchAll(REF)].map((m) => m[2]), after = [...bytes(out, page).matchAll(REF)].map((m) => m[2]);
    if (bytes(web, page).replace(REF, "$1") !== bytes(out, page).replace(REF, "$1") || before.length !== after.length) wrong.push(`${page}: more than the references changed`);
    before.forEach((from, i) => {
      const to = after[i], code = /\.(m?js|css)$/.test(from) && !/^([a-z]+:|\/\/)/i.test(from);
      if (!code) return void (from !== to && wrong.push(`${page}: ${from} -> ${to}`));
      const name = path.posix.join(path.posix.dirname(page), from), [there, query] = path.posix.join(path.posix.dirname(page), to).split("?");
      moved++;
      if (there !== `v81/${name}` || query !== (name === "app.js" ? "v=81" : undefined) || !fs.existsSync(path.join(out, there))) wrong.push(`${page}: ${from} -> ${to}`);
    });
  }
  check("every script, style and import of the pages is the one in v81/, and only app.js has a ?v=", moved > 10 && !wrong.length, `${moved} ${wrong.join(" | ")}`);
  check("index.html asks for app.js?v=81, which is what an open page looks for", bytes(out, "index.html").includes('src="v81/app.js?v=81"'));
}

// --- sw.js stays where it is while the version folders come and go, so it can't use anything of them
const worker = fs.readFileSync(path.join(web, "sw.js"), "utf8");
check("sw.js imports nothing and names no script", !/\bimport\b\s*[("'{*\w]|importScripts|\.m?js\b(?!\)|:)/.test(worker.replace(/^\s*\/\/.*$/gm, "")), worker.match(/import.*/g)?.join(" | "));
check("and what it shows is at a fixed address too", [...worker.matchAll(/"(icons\/[^"]+)"/g)].length === 2 && [...worker.matchAll(/"(icons\/[^"]+)"/g)].every(([, f]) => fs.existsSync(path.join(out, f))), worker.match(/"icons[^"]*"/g)?.join());

// --- PUBLISH_NEWS: one sentence about what is new, in the top index.html
const withNews = (name, news) => {
  const dir = path.join(tmp, name);
  process.env.PUBLISH_NEWS = news;
  const r = node(real, "build", dir, "81");
  delete process.env.PUBLISH_NEWS;
  check(`build with ${name} succeeds`, r.status === 0, r.stderr);
  return dir;
};
const everything = (dir) => fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort() : [];
const unlike = (dir) => [...new Set([...everything(out), ...everything(dir)])].filter((f) =>
  !fs.existsSync(path.join(out, f)) || !fs.existsSync(path.join(dir, f)) || !fs.readFileSync(path.join(out, f)).equals(fs.readFileSync(path.join(dir, f))));
const META = /<meta name="botdle-news" content="([^"]*)">/g;
const told = withNews("news", ` 修好 "引號" 和 '單引號'，$& app.js?v=5\n\t下一行 `);
const page = fs.existsSync(path.join(told, "index.html")) ? fs.readFileSync(path.join(told, "index.html"), "latin1") : "";
const metas = [...page.matchAll(META)];
check("the page has one meta with the news, right before </head>", metas.length === 1 && page.includes(`${metas[0][0]}</head>`), page.slice(0, 2000));
check("it decodes to the text with its whitespace collapsed", metas.length === 1 && decodeURIComponent(metas[0][1]) === `修好 "引號" 和 '單引號'，$& app.js?v=5 下一行`, metas[0]?.[1]);
check("the first app.js?v= in the page is still the version", /app\.js\?v=(\d+)/.exec(page)?.[1] === "81");
check("only the top index.html differs, and only by the meta", unlike(told).join() === "index.html" && page.replace(META, "") === fs.readFileSync(path.join(out, "index.html"), "latin1"), unlike(told).join(" "));
const blank = withNews("blank news", " \n\t ");
check("blank news: every byte as without", !unlike(blank).length, unlike(blank).join(" "));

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
<script type="module" src="app.js"></script><script type="module" src="a.js"></script>
<script type="module">import "./a.js"; const f = "v.html?v=3";</script>
`;
const DEEP = `<link rel="stylesheet" href="d.css"><script type="module">
import a from "../../a.js";
export { b } from './e.js';
const c = await import("../../s.css");
const g = LIB + "legacy/x.js", h = "./";
</script>
`;
const good = { "index.html": PAGE, "sub/deep/index.html": DEEP, "a.js": "", "app.js": `import "./a.js";`, "s.css": "", "sub/t.css": "", "sub/deep/d.css": "", "sub/deep/e.js": "",
  "v.html": "v", "i.svg": "i", "m.webmanifest": "m", "vendor/v.js": `import "./w.js";\n`, "vendor/w.js": "", "vendor/LICENSE": "l" };
const all = fixture("good", good)();
const read = (f) => fs.existsSync(path.join(all.dir, f)) ? fs.readFileSync(path.join(all.dir, f), "utf8") : "";
check("a page: its local scripts, styles and imports come from the folder, not icons, links, iframes or other sites", read("index.html") === PAGE
  .replace('"s.css"', '"v7/s.css"').replace("'sub/t.css'", "'v7/sub/t.css'").replace('src="app.js"', 'src="v7/app.js?v=7"').replace('src="a.js"', 'src="v7/a.js"').replace('"./a.js"', '"./v7/a.js"'), all.stderr + read("index.html"));
check("a page further down: the way back up is right, and other strings stay", read("sub/deep/index.html") === DEEP
  .replace('"d.css"', '"../../v7/sub/deep/d.css"').replace("../../a.js", "../../v7/a.js").replace("./e.js", "../../v7/sub/deep/e.js").replace("../../s.css", "../../v7/s.css"), read("sub/deep/index.html"));
check("the folder has the code as it is, without the pages", read("v7/app.js") === good["app.js"] && read("v7/vendor/v.js") === good["vendor/v.js"] && !fs.existsSync(path.join(all.dir, "v7/index.html")));
check("at the top: files that are no code, but none of vendor/", read("i.svg") === "i" && read("m.webmanifest") === "m" && !["a.js", "s.css", "v.html", "vendor"].some((f) => fs.existsSync(path.join(all.dir, f))));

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
refuses("an import already has a number", { "b.js": `import "./a.js?v=3";` }, /b\.js.*\?v=/);
refuses("a page already has a number", { "q/index.html": `<script src="../a.js?v=3"></script>` }, /q\/index\.html.*\?v=/);
refuses("a page's reference has any query", { "q/index.html": `<script src="../a.js?x"></script>` }, /q\/index\.html.*a\.js\?x.*query/);
refuses("a page's file is not there", { "q/index.html": `<link href="no.css">` }, /q\/index\.html.*no\.css/);
process.env.PUBLISH_NEWS = "x";
refuses("there is news and index.html has no </head>", {}, /index\.html.*<\/head>/);
delete process.env.PUBLISH_NEWS;
refuses("a page imports from tests/", { "q/index.html": `<script type="module">import "../tests/x.js";</script>`, "tests/x.js": "" }, /tests\/x\.js/);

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
// The site as it was left by hand, and folders of earlier publishes.
const by = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const folders = (from, to) => Object.fromEntries(by(from, to).map((v) => [`v${v}/a.js`, `${v}`]));
push(path.join(tmp, "seed"), "gh-pages", { "index.html": `<script type="module" src="app.js?v=80"></script>`, "about/index.html": "old", "install.sh": "old", ".nojekyll": "",
  "app.js": "old", "home.js": "old", "style.css": "old", "pdf-view.html": "old", "vendor/x.js": "old", ...folders(48, 79) });
// Someone else moves main on; this clone has not fetched that, and has work of its own that is not on main.
git(tmp, "clone", "-q", "--no-local", "-b", "main", bare, other);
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
let stale = () => false, forced = () => 0, retry = "", seen = [];
let addIn = (page) => page; // what something on the way does to a page, only for a browser
let fault = null; // what a browser gets instead; true when it has answered, or never will
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost"), sha = head(), file = decodeURIComponent(url.pathname.replace("/site/", "")) || "index.html";
  const no = forced(); // a status to answer with instead, or 0
  const old = stale(file), body = no ? undefined : old ? "old" : sha && url.pathname.startsWith("/site/") ? tree(sha).get(file) : undefined;
  res.statusCode = no || (body ? 200 : 404);
  if (no === 429 && retry) res.setHeader("Retry-After", retry);
  seen.push({ file, sha, right: !old && !!body, busted: url.search.length > 1, status: res.statusCode, at: Date.now() });
  const browser = /^Mozilla\//.test(req.headers["user-agent"] ?? "") && /text\/html/.test(req.headers.accept ?? "");
  if (browser && fault?.(res)) return;
  res.end(browser && body ? addIn(String(body)) : body);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
// Settings that would change or leave out files, if the program let them.
put(tmp, { "gitconfig": `[core]\n\tautocrlf = true\n\texcludesFile = ${path.join(tmp, "ignore")}\n`, "ignore": "*.js\n*.png\n" });
const publish = ({ wait = 120, remote, news, preload } = {}) => new Promise((done) => {
  seen = [];
  const p = spawn(process.execPath, [path.join(clone, "scripts/publish-web.mjs"), "publish", `http://127.0.0.1:${server.address().port}/site`, ...(remote ? [remote] : [])],
    { cwd: tmp, env: { ...env, GIT_CONFIG_GLOBAL: path.join(tmp, "gitconfig"), PUBLISH_WAIT_SECONDS: String(wait), ...(news && { PUBLISH_NEWS: news }),
      ...(preload && { NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} --import=data:text/javascript,${encodeURIComponent(preload)}` }) } });
  let text = "";
  p.stdout.on("data", (d) => { text += d; });
  p.stderr.on("data", (d) => { text += d; });
  p.on("close", (status) => done({ status, text }));
});
const changes = (a, b) => git(bare, "diff", "--no-renames", "--name-status", a, b).split("\n").filter(Boolean).map((l) => l.split("\t"));
const shown = (f, sha = head()) => tree(sha).get(f)?.toString() ?? "";
const online = () => Number(/app\.js\?v=(\d+)/.exec(shown("index.html"))?.[1]);
const kept = () => [...new Set([...tree(head()).keys()].flatMap((f) => /^v(\d+)\//.exec(f)?.[1] ?? []).map(Number))].sort((a, b) => a - b);
const inFolder = (sha, v) => [...tree(sha)].filter(([f]) => f.startsWith(`v${v}/`)).map(([f, body]) => `${f} ${body.toString("base64")}`).join();

const seed = head();
let once = true;
stale = (f) => f === "v81/app.js" && once && !(once = false); // the site is a moment behind
let r = await publish();
check("the first publish succeeds and says the version", r.status === 0 && /\b81\b/.test(r.text), r.text);
const second = head(), first = git(bare, "rev-parse", `${second}^`);
check("in two commits on top of gh-pages", git(bare, "rev-parse", `${first}^`) === seed);
const early = changes(seed, first), late = changes(first, second);
check("the first one only adds v81/: nothing that is online changes", early.length > 200 && early.every(([what, f]) => what === "A" && f.startsWith("v81/")),
  early.filter(([what, f]) => what !== "A" || !f.startsWith("v81/")).join(" "));
const unseen = [...tree(first).keys()].filter((f) => f.startsWith("v81/") && !seen.some((s) => s.file === f && s.sha === first && s.right));
check("the pages are pushed only after the site showed every file of v81/", !unseen.length, unseen.slice(0, 5).join(" "));
check("every request asks past the cache", seen.length > 200 && seen.every((s) => s.busted));
// What a page from before asks for, now or later, is what it was.
const moved = [...tree(seed)].filter(([f, body]) => !isPage(f) && f !== "install.sh" && !/^v(48|49|50|51)\//.test(f) && !tree(second).get(f)?.equals(body)).map(([f]) => f);
check("every file a page from before can ask for is as it was", !moved.length, moved.join(" "));
const off = late.filter(([what, f]) => what === "D" ? !/^v(48|49|50|51)\//.test(f) : /\.(m?js|css|html)$/.test(f) && !isPage(f) && f !== "sw.js"); // sw.js: always the newest one
check("the second one changes only the pages, sw.js and files that are no code, and removes only the oldest folders", !off.length, off.join(" "));
check("30 folders less the one there never was for the page by hand: v52 to v79 and v81", kept().join() === [...by(52, 79), 81].join(), kept().join(" "));
const expect = path.join(tmp, "expect");
git(other, "pull", "-q", "origin", "main");
node(path.join(other, "scripts/publish-web.mjs"), "build", expect, "81");
const differs = fs.readdirSync(expect, { recursive: true }).filter((f) => fs.statSync(path.join(expect, f)).isFile() && !tree(second).get(f)?.equals(fs.readFileSync(path.join(expect, f))));
check("gh-pages has the build of the remote's main, version 81", !differs.length && online() === 81, differs.slice(0, 5).join(" "));
check("nothing from this checkout that is not on main", !shown("v81/app.js").includes("not committed") && !tree(second).has("v81/local.js") && !tree(second).has("v81/untracked.js"));
check("and the checkout is as it was", state() === before, state());

stale = () => false;
r = await publish({ news: "新的" });
check("publish puts the news in the page", shown("index.html").includes(`<meta name="botdle-news" content="${encodeURIComponent("新的")}"></head>`), r.text);
check("publishing again gives 82", r.status === 0 && online() === 82 && shown("index.html").includes("v82/app.js?v=82") && !shown("index.html").includes("v81/"), r.text);
check("and v81/ stays as it was, for pages opened before", inFolder(head(), 81) === inFolder(second, 81) && kept().join() === [...by(52, 79), 81, 82].join(), kept().join(" "));

const at82 = head();
stale = (f) => f === "v83/locales/en.js";
r = await publish({ wait: 5 });
check("a site that never shows a file stops it, and says that what is online works", r.status > 0 && /waiting for the folder/.test(r.text) && /works as before.*again/s.test(r.text), r.text);
check("with only v83/ added", git(bare, "rev-parse", `${head()}^`) === at82 && changes(at82, head()).every(([what, f]) => what === "A" && f.startsWith("v83/")) && online() === 82);
stale = () => false;
r = await publish();
check("the next run takes a larger number than the half publish", r.status === 0 && online() === 84, `${online()} ${r.text}`);
check("and the folder that goes is the oldest", kept().join() === [...by(54, 79), 81, 82, 83, 84].join(), kept().join(" "));

stale = (f) => f === "index.html";
r = await publish({ wait: 5 });
check("a site that does not show the new pages in time: everything is pushed, and it says so", r.status > 0 && /Everything is pushed/.test(r.text) && online() === 85, r.text);
stale = () => false;

const hook = path.join(bare, "hooks/pre-receive"), held = head();
fs.mkdirSync(path.dirname(hook), { recursive: true });
fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
r = await publish();
check("a rejected push stops it, and nothing changed", r.status > 0 && /pushing the new folder/.test(r.text) && /Nothing changed/.test(r.text) && head() === held && !seen.length, r.text);
fs.writeFileSync(hook, "#!/bin/sh\n[ -e once ] && exit 1\ntouch once\n", { mode: 0o755 });
r = await publish();
check("a rejected second push leaves the old pages, and says to run it again",
  r.status > 0 && /pushing the pages/.test(r.text) && /works either way.*again/s.test(r.text) && git(bare, "rev-parse", `${head()}^`) === held && online() === 85, r.text);
fs.rmSync(hook);

// Someone else publishes while this run waits for its folder: their commit is not pushed over.
let theirs;
stale = () => {
  if (!theirs) {
    const dir = path.join(tmp, "rival");
    git(tmp, "clone", "-q", "--no-local", "-b", "gh-pages", bare, dir);
    push(dir, "gh-pages", { "theirs.txt": "x" });
    theirs = head();
  }
  return false;
};
r = await publish();
check("a publish that someone else got ahead of stops, and theirs stays", r.status > 0 && /pushing the pages/.test(r.text) && head() === theirs, r.text);
stale = () => false;

// The pages still use an old folder after many publishes that stopped: it stays.
const late2 = path.join(tmp, "late");
git(tmp, "clone", "-q", "--no-local", "-b", "gh-pages", bare, late2);
push(late2, "gh-pages", { ...folders(90, 130), "index.html": `<script type="module" src="v60/app.js?v=60"></script>` });
r = await publish();
check("the folder the pages use is never removed", r.status === 0 && online() === 131 && kept()[0] === 60 && kept().length === 30, `${kept().join(" ")} ${r.text}`);

// A page put up by hand, with a number larger than every folder.
git(late2, "pull", "-q");
push(late2, "gh-pages", { "index.html": `<script type="module" src="app.js?v=500"></script>` });
r = await publish();
check("the number is larger than the one of the page online", r.status === 0 && online() === 501, `${online()} ${r.text}`);

r = await publish({ remote: "nowhere" });
check("a remote that can't be read is an error, not an empty site", r.status > 0 && /Nothing changed/.test(r.text), r.text);
git(bare, "update-ref", "-d", "refs/heads/gh-pages");
r = await publish({ remote: "origin" });
check("the very first publish, with no gh-pages branch yet", r.status === 0 && online() === 81 && git(bare, "rev-list", "--count", "gh-pages") === "2", r.text);

// A site that is behind at first and later, like GitHub Pages, answers 429 to everything
// until it has been left alone for a while: longer than 2 s, shorter than the wait after a 429.
let asked = 0, last = 0, over = false;
forced = () => {
  const quiet = Date.now() - last >= 2500;
  last = Date.now();
  if (++asked <= 2) return 404;
  if (asked <= 22 || over) return 0;
  return (over = asked > 23 && quiet) ? 0 : 429;
};
// The program's 30 s are 3 s here.
r = await publish({ wait: 30, preload: "const wait = setTimeout; globalThis.setTimeout = (f, ms, ...a) => wait(f, ms === 30000 ? 3000 : ms, ...a);" });
const start = seen.slice(0, 3);
check("while the site has nothing yet, it asks for one file at a time", start.length === 3 && start.every((s) => s.file === start[0].file) && start[1].at - start[0].at >= 1500 && start[2].at - start[1].at >= 1500,
  start.map((s) => `${s.file} +${s.at - start[0].at}ms`).join(", "));
const limited = seen.filter((s) => s.status === 429).length;
check("after a 429 it slows down", limited >= 1 && limited <= 8, `${limited} requests answered 429`);
check("and the publish still completes", r.status === 0 && online() === 82, `${r.status} ${online()} ${r.text}`);

// It says how long to wait: a time, one that is far too long, and one that is no number of seconds.
// Then it shows the first file, and the next eight, asked for at once, get two different times.
asked = 0;
forced = () => {
  retry = ["7", "9999", "Wed, 21 Oct 2026 07:28:00 GMT", "", "5", "5", "5", "9", "5", "5", "5", "5"][asked++];
  return retry ? 429 : 0;
};
// Every wait of the program itself, not those inside fetch, is written down and cut short.
r = await publish({ wait: 30, preload: "const wait = setTimeout; globalThis.setTimeout = (f, ms, ...a) => { if (!new Error().stack.split('\\n')[2].includes('publish-web.mjs')) return wait(f, ms, ...a); console.log(`[wait ${ms}]`); return wait(f, 20, ...a); };" });
const waits = [...r.text.matchAll(/\[wait (\d+)\]/g)].map((m) => Number(m[1]));
check("after a 429 it waits as long as Retry-After says, the longest of several, but two minutes at most, and 30 s when it says no number",
  r.status === 0 && online() === 83 && waits.slice(0, 4).join() === "7000,120000,30000,9000", `${waits.join()} ${r.status} ${online()} ${r.text}`);
forced = () => 0; retry = "";

// Something on the way that changes the page, and only for a browser: Cloudflare's Web Analytics does so.
const BEACON = `<script defer src="https://static.example/beacon.min.js" data-token="x"></script>`;
addIn = (page) => page.replace(/<\/body>|$/, (end) => BEACON + end);
r = await publish();
check("a script that only a browser gets in the page fails the publish, and it says which one, and that the version is online", r.status > 0 && online() === 84 && r.text.includes(BEACON.slice(0, -9)) && /Version 84 is online/.test(r.text) && !/Published version/.test(r.text), r.text);
addIn = (page) => page.replace("<title>", "<title> ");
r = await publish();
check("and so does any other change", r.status > 0 && online() === 85 && /another page than the one published/.test(r.text) && !/with this added/.test(r.text), r.text);
addIn = (page) => page;
r = await publish();
check("without it the next one succeeds", r.status === 0 && /Published version 86/.test(r.text), r.text);

// The outside does not answer a browser, or with something else: that is never taken for a page that is all right.
const QUICK = "const limit = AbortSignal.timeout.bind(AbortSignal); AbortSignal.timeout = (ms) => limit(ms === 30000 ? 3000 : ms);";
let at = 86;
for (const [name, what, said] of [
  ["drops the connection", (res) => { res.destroy(); return true; }, /could not look at .*\((ECONNRESET|UND_ERR_SOCKET)\)/],
  ["breaks off in the middle", (res) => { res.writeHead(200, { "Content-Length": 9999 }); res.write("<!doctype html>"); setTimeout(() => res.destroy(), 50); return true; }, /could not look at .*\((ECONNRESET|UND_ERR_SOCKET)\)/],
  ["never answers", () => true, /could not look at .*timeout/],
  ["says 403, with the right page", (res) => { res.statusCode = 403; }, /a browser gets 403/],
  ["says 503, with the right page", (res) => { res.statusCode = 503; }, /a browser gets 503/],
  ["gives an empty page", (res) => { res.end(); return true; }, /an empty page/],
  ["sends it on to another page", (res) => !/llms/.test(res.req.url) && !!res.writeHead(302, { Location: "/site/llms.txt" }).end(), /sent on from .*llms\.txt/],
]) {
  fault = what;
  r = await publish({ preload: QUICK });
  check(`a site that ${name}, to a browser, fails the publish, and it says so`, r.status > 0 && online() === ++at && said.test(r.text) && new RegExp(`Version ${at} is online`).test(r.text) && !/Published version/.test(r.text), r.text);
}

// Cloudflare may still give a browser the page from before for a moment, after the check of the files saw the new one.
let looks = 0, earlier = tree(head()).get("index.html");
fault = (res) => ++looks <= 2 && !!res.end(earlier);
at++;
r = await publish();
check("a browser that still gets the page from before is asked again, until it has the new one", r.status === 0 && looks === 3 && new RegExp(`Published version ${at}\\b`).test(r.text), `${looks} ${r.text}`);
looks = 0; earlier = tree(head()).get("index.html");
fault = (res) => ++looks && !!res.end(earlier);
at++;
r = await publish({ wait: 5 });
check("but not for ever: then it fails, and says it is the page from before", r.status > 0 && looks > 1 && online() === at && /after 5 s a browser still gets the page from before/.test(r.text) && !/Something on the way|Published version/.test(r.text), `${looks} ${r.text}`);
looks = 0; earlier = String(tree(head()).get("index.html")).replace(/<\/body>|$/, (end) => BEACON + end);
at++;
r = await publish();
check("the page from before with a script added stops it at once", r.status > 0 && looks === 1 && online() === at && r.text.includes(`with this added: ${BEACON.slice(0, -9)}\n`), `${looks} ${r.text}`);
looks = 0;
fault = () => { looks++; };
addIn = (page) => page.replace(/<\/body>|$/, (end) => BEACON + end);
at++;
r = await publish();
check("and so does the new page with one", r.status > 0 && looks === 1 && online() === at && r.text.includes(BEACON.slice(0, -9)), `${looks} ${r.text}`);
fault = null;
server.close();
server.closeAllConnections();

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
