// Third-party files: web/vendor/ is what SHA256SUMS says, the page loads nothing from other hosts, and its CSP says so too.
//   cd web/tests && node vendor.test.mjs      (needs nothing installed)
import fs from "fs";
import path from "path";
import { createHash } from "crypto";
import { fileURLToPath } from "url";
const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const vendor = path.join(web, "vendor");
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };
// Every file under dir, as a relative path with /. tests/ (and its node_modules) is not part of the page.
const files = (dir, at = "") => fs.readdirSync(path.join(dir, at), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (dir === web && at + e.name === "tests" ? [] : files(dir, `${at}${e.name}/`)) : [at + e.name]);

// --- vendor/ and SHA256SUMS
const lines = fs.readFileSync(path.join(vendor, "SHA256SUMS"), "utf8").split("\n").filter(Boolean);
const sums = new Map(lines.map((l) => /^([0-9a-f]{64})  (.+)$/.exec(l)).filter(Boolean).map((m) => [m[2], m[1]]));
const there = files(vendor).filter((f) => f !== "README.md" && f !== "SHA256SUMS");
const hash = (f) => createHash("sha256").update(fs.readFileSync(path.join(vendor, f))).digest("hex");
const changed = there.filter((f) => sums.get(f) !== hash(f)), gone = [...sums.keys()].filter((f) => !there.includes(f));
check("every line of SHA256SUMS is a hash and a file, each file once", sums.size === lines.length && lines.length > 0);
check("every file in vendor/ is listed with its hash", !changed.length, changed.join(" "));
check("every listed file exists", !gone.length, gone.join(" "));

// --- nothing from other hosts
const away = String.raw`(?:https?:)?\/\/[\w\[$]`; // http:, https: or //host
const quoted = String.raw`\s*["'\x60]` + away;
const patterns = [
  /esm\.sh|jsdelivr|unpkg|cdnjs|skypack|jspm|fonts\.googleapis|gstatic/gi,
  new RegExp(String.raw`\bfrom` + quoted, "g"), // import … from, export … from
  new RegExp(String.raw`\bimport\s*\(?` + quoted, "g"), // import "…", import("…")
  new RegExp(String.raw`\b(?:(?:Shared)?Worker\s*\(|importScripts\s*\([^)]*?)(?:\s*new URL\()?` + quoted, "g"),
  new RegExp(String.raw`@import\s*(?:url\(\s*)?["']?` + away, "gi"),
  new RegExp(String.raw`\burl\(\s*["']?` + away, "g"),
];
// The places in a file that load something from elsewhere.
function scan(name, text) {
  const found = patterns.flatMap((p) => [...text.matchAll(p)].map((m) => m[0]));
  for (const [all, tag, inside] of text.matchAll(/<(script|link|iframe)\b((?:"[^"]*"|'[^']*'|[^'"<>])*)>/gi)) {
    const attr = Object.fromEntries([...inside.matchAll(/([^\s"'=<>\/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/g)].map((m) => [m[1].toLowerCase(), m[2] ?? m[3] ?? m[4]]));
    if (tag.toLowerCase() === "link" && !/stylesheet|preload|icon|manifest/i.test(attr.rel ?? "")) continue;
    const to = attr[tag.toLowerCase() === "link" ? "href" : "src"];
    if (/^\s*(https?:)?\/\//i.test(to ?? "")) found.push(all);
  }
  return found.map((f) => `${name}: ${f.replace(/\s+/g, " ")}`);
}

const bad = [
  'import a from "https://x.test/a.js";', "import {\n  a,\n} from 'http://x.test/a.js';", 'import "//x.test/a.js";',
  'await import("https://x.test/a.js")', "import(`https://x.test/${v}/a.js`)", 'export * from "https://x.test/a.js";',
  '<script src="https://x.test/a.js"></script>', "<script type=module\n  defer\n  src=//x.test/a.js></script>",
  "<link href='http://x.test/a.css' rel='stylesheet'>", '<link rel="preload" as="font" href="https://x.test/a.woff2">',
  '<link rel=modulepreload href=https://x.test/a.js>', '<link\n href="//x.test/i.png"\n rel="apple-touch-icon">',
  '<link rel="manifest" href="https://x.test/m.json">', '<iframe title="a > b" src="https://x.test/"></iframe>',
  '@import "https://x.test/a.css";', "@import url(//x.test/a.css);", "a { background: url( 'http://x.test/a.png' ) }",
  'new Worker("https://x.test/w.js")', "new SharedWorker(new URL('//x.test/w.js'))", 'importScripts("a.js", "https://x.test/b.js")',
  'const LIB = "https://cdn.jsdelivr.net/npm/a/";', 'const host = "esm.sh";', "fonts.googleapis.com", "unpkg.com cdnjs.com cdn.skypack.dev ga.jspm.io fonts.gstatic.com",
];
const fine = [
  '<a href="https://x.test/">x</a>', '<meta property="og:image" content="https://x.test/a.png">', '<link rel="canonical" href="https://x.test/">',
  'export const SUPABASE_URL = "https://abc.supabase.co";', "connect-src https://abc.supabase.co wss://abc.supabase.co;",
  'document.createElementNS("http://www.w3.org/2000/svg", "svg")', '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
  '<script type="module" src="app.js?v=1"></script>', '<link rel="stylesheet" href="style.css">', 'import a from "./a.js";',
  "url(data:image/png;base64,AA//BB)", 'new URL("https://x.test/")', "// see https://x.test/ for why",
];
const missed = bad.filter((t) => !scan("bad", t).length), wrong = fine.flatMap((t) => scan("fine", t));
check("the scan catches each kind of load from another host", !missed.length, missed.join(" | "));
check("the scan lets links, addresses and local files through", !wrong.length, wrong.join(" | "));

const pages = files(web).filter((f) => /\.(html|js|mjs|css)$/.test(f) && !f.startsWith("vendor/"));
const loads = pages.flatMap((f) => scan(f, fs.readFileSync(path.join(web, f), "utf8")));
check("the page loads nothing from other hosts", pages.includes("app.js") && !loads.length, `\n  ${loads.join("\n  ")}`);

// Whatever the code does with it: every address written in the page is one of these. Add one only when no code comes from it.
const read = (f) => fs.readFileSync(path.join(web, f), "utf8");
const hub = /SUPABASE_URL = "([^"]+)"/.exec(read("config.js"))[1], connector = /CONNECTOR_SRC = "([^"]+)"/.exec(read("app.js"))[1],
  release = /RELEASE_URL = "([^"]+)"/.exec(read("app.js"))[1];
const r2 = /R2_FILES = "([^"]*)"/.exec(read("config.js"))[1]; // empty, or one bucket of ours: no address of R2 in general, where anyone can have one
check("the page knows one bucket of R2, or none", !r2 || /^https:\/\/[0-9a-f]{32}(\.\w+)?\.r2\.cloudflarestorage\.com\/[a-z0-9-]+\/$/.test(r2), r2);
const KNOWN = [hub, hub.replace("https:", "wss:"), connector, release, "https://weiting-tw.github.io/Botdle/", "https://github.com/", "http://www.w3.org/"];
const EXACT = ["https://", String.raw`https:\/\/\S+|bdd_\S+|--[a-z]+`, String.raw`https:\/\/[^/]+\/`]; // the start of an address to type (index.html), and what showCopyable looks for
// In these files alone. The human check runs Cloudflare Turnstile at an origin of its own, away from the page with the keys; that page only names it, for a frame.
const TURNSTILE = "https://challenges.cloudflare.com", CHECK = "https://botdle.com/human-check/";
const only = (f) => f.startsWith("human-check/") ? [TURNSTILE] : f === "config.js" ? [CHECK, "https://<account", ...(r2 ? [r2] : [])] : f === "index.html" ? [new URL(CHECK).origin, ...(r2 ? [r2] : [])] : [];
const strange = (text, more = []) => [...text.matchAll(/(?:(?:https?|wss?):[\\/]|["'\x60(=]\s*(?:\/\/|\\{2,})(?=[\w[]))[^\s"'\x60)<>;]*|<base\b|["']?importmap\b/gi)].map((m) => m[0]).filter((a) => !EXACT.includes(a) && ![...KNOWN, ...more].some((k) => a === k || a.startsWith(k.replace(/\/?$/, "/"))));
const hidden = ['s.src = "https://x.test/a.js"', 'import(/* c */ "https://x.test/a.js")', 'import("HTTPS://x.test/a.js")', 'const LIB = "https://x.test/pdfjs/";', 's.src = "//x.test/a.js"', 's.src = "https:/x.test/a.js"',
  String.raw`s.src = "\\\\x.test/a.js"`, `s.src = "${hub}.x.test/a.js"`, '<base href="/other/">', '<script type="importmap">{}</script>'].filter((t) => !strange(t, only("human-check/check.js")).length);
check("an address the page doesn't know is caught, however it is used", !hidden.length, hidden.join(" | "));
const unknown = pages.flatMap((f) => strange(read(f), only(f)).map((a) => `${f}: ${a}`));
check("every address in the page is a known one", !unknown.length, unknown.join(" | "));
const beside = pages.filter((f) => !f.startsWith("human-check/")).filter((f) => /challenges\.cloudflare|\bturnstile\b/i.test(read(f).replace(/^\s*\/\/.*$|<!--[\s\S]*?-->/gm, "")));
check("Cloudflare Turnstile is nowhere but in human-check/", !beside.length && ["app.js", "config.js", "index.html", "oauth/consent/index.html"].every((f) => strange(`"${TURNSTILE}/turnstile/v0/api.js"`, only(f)).length), beside.join(" "));

// --- the PDF frame narrows its CSP to the folder of PDF.js before it does anything else with the network
const frame = read("pdf-view.html"), rules = /Content-Security-Policy" content="([^"]*)"/.exec(frame)[1], script = /<script>([\s\S]*?)<\/script>/.exec(frame)[1];
const narrow = script.search(/\n  const LIB = new URL\("vendor\/pdfjs-dist-[\d.]+\/", document\.baseURI\)\.href;\n  const csp = document\.querySelector\("meta\[http-equiv\]"\);\n  document\.head\.append\(Object\.assign\(document\.createElement\("meta"\), \{ httpEquiv: csp\.httpEquiv, content: csp\.content\.replaceAll\("http: https:", LIB\) \}\)\);\n/);
check("pdf-view.html: the CSP has the hash of its script", rules.includes(`'sha256-${createHash("sha256").update(script).digest("base64")}'`));
check("pdf-view.html: only PDF.js's own folder is left before anything is loaded", narrow > 0 && narrow < script.search(/\bimport\(|\bfetch\(|new Worker/) && !/https?:/.test(rules.replaceAll("http: https:", "")) && !/'unsafe-eval'|script-src[^;]*'unsafe-inline'/.test(rules), rules);

// --- the CSP of the pages where someone is signed in
const sameEverywhere = { "default-src": "'none'", "script-src": "'self'", "style-src": "'self'", "manifest-src": "'self'", "object-src": "'none'", "base-uri": "'none'", "form-action": "'none'" };
const stored = `${hub}/storage/v1/ ${hub}/functions/v1/api/files/`;
for (const [page, own] of Object.entries({
  "index.html": { "img-src": `'self' data: blob: ${stored}`, "media-src": `'self' blob: ${stored}`, "connect-src": `'self' ${hub} ${hub.replace("https:", "wss:")} ${connector} ${release}${r2 && ` ${r2}`}`, "frame-src": `'self' ${new URL(CHECK).origin}` },
  "oauth/consent/index.html": { "img-src": "'self' data:", "connect-src": hub },
})) {
  const html = read(page), csp = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html);
  const want = Object.entries({ ...sameEverywhere, ...own }).map((d) => d.join(" ")).sort().join("; ");
  check(`${page}: the CSP allows this site, the hub of config.js and nothing else`, csp?.[1].split("; ").sort().join("; ") === want, `should have ${want}`);
  check(`${page}: the CSP comes before anything is loaded, and nothing in the page needs an exception`, csp?.index < html.search(/<(link|script|style)\b/) && !/<style\b|<script(?![^>]*\bsrc=)|<[^>]*\s(style|on\w+)=/.test(html.replace(/<!--[\s\S]*?-->/g, "")));
}

// --- the CSP of the human check, the one page with a program from elsewhere: Turnstile's host and nothing more
const human = read("human-check/index.html"), its = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(human);
check("human-check/index.html: the CSP allows this site, Turnstile and nothing else, before anything is loaded", its?.[1] === `default-src 'none'; script-src 'self' ${TURNSTILE}; frame-src ${TURNSTILE}; style-src 'self'; base-uri 'none'; form-action 'none'` && its.index < human.search(/<(link|script|style)\b/), its?.[1]);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
