// Which parts of Botdle others wrote: in the web page, the edge functions and the connector. The page /licenses/ and the
// file /licenses/sbom.json are made from it (licenses.mjs). Nothing is listed here: it is read from the tables in
// web/vendor/README.md, the import lines, connector/requirements-e2e.txt and what `update` fetched into scripts/components/.
// Anything third-party that is not in there, or is there in another version, is an error, so nothing is published without it.
//   node scripts/components.mjs           what there is
//   node scripts/components.mjs update    fetches again what npm, PyPI and crates.io say (needs the network and python3)
import fs from "fs";
import path from "path";
import { createHash } from "crypto";
import { execFileSync } from "child_process";
import { gunzipSync } from "zlib";
import { fileURLToPath } from "url";

const VENDOR = "web/vendor", DATA = "scripts/components", PINS = "connector/requirements-e2e.txt";
const UPDATE = "run node scripts/components.mjs update";
const IF_THERE = ["keyring"]; // what botdle.py uses only when the person has installed it
// Where someone read the files of a package of the functions, and its package.json is not the whole truth: [license, note].
const READ = { "@supabase/storage-js@2.7.1": ["MIT AND Apache-2.0", "Its package.json says MIT, and the license file in the package is Apache-2.0."] };
const no = (what, how) => { throw new Error(`${what}: ${how}`); };
const read = (root, file) => fs.readFileSync(path.join(root, file), "utf8");
const data = (root, file) => { try { return JSON.parse(read(root, `${DATA}/${file}`)); } catch (e) { return no(`${DATA}/${file}`, `can't be read (${e.message}); ${UPDATE}`); } };
const files = (dir, at = "") => fs.readdirSync(path.join(dir, at), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(dir, `${at}${e.name}/`) : [at + e.name]).sort();
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0); // not with localeCompare: its order depends on the machine
const id = (c) => `${c.name}@${c.version}`;

// "sha512-…" as npm writes it, or SHA-256 in hex -> { alg, hex }
function hash(text, where) {
  if (/^[0-9a-f]{64}$/.test(text)) return { alg: "SHA-256", hex: text };
  const hex = /^sha512-[A-Za-z0-9+/]{86}==$/.test(text) ? Buffer.from(text.slice(7), "base64").toString("hex") : "";
  return hex ? { alg: "SHA-512", hex } : no(where, `"${text}" is not a hash; it is sha512-… as npm has it, or SHA-256 in hex`);
}
// The address of a component for tools: https://github.com/package-url/purl-spec
function purl(url, name, version, where = name) {
  const at = (type, n = name) => `pkg:${type}/${n.replace("@", "%40")}@${version}`;
  if (url === `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-${version}.tgz`) return at("npm");
  if (url === `https://static.crates.io/crates/${name}/${name}-${version}.crate`) return at("cargo");
  const [, own, file] = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/files\/\d+\/([\w.-]+)$/.exec(url) ?? []; // a file of a release
  if (file?.includes(version)) return `pkg:github/${own.toLowerCase()}@${version}`;
  const [, repo, ref, sub] = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:tree|blob)\/([\w.-]+)(?:\/(.+))?$/.exec(url) ?? no(where, `${url} is not the npm tarball or crate of ${name} ${version}, nor a place on GitHub`);
  // A place that has it in some version of its own, such as the fonts in the repository of PDF.js.
  if (!ref.includes(version)) return at("generic", name.toLowerCase().replace(/[^a-z0-9.]+/g, "-"));
  return `pkg:github/${repo.toLowerCase()}@${ref}${sub ? `#${sub}` : ""}`;
}
function license(root, text, where) {
  const known = new Set(data(root, "schema/spdx.schema.json").enum), bad = text.split(/ (?:AND|OR) /).filter((x) => !known.has(x));
  if (bad.length) no(where, `"${bad[0]}" is not the SPDX name of a license, see https://spdx.org/licenses/`);
  return text;
}

// ---- the web page ----
const PACKAGES = ["Package", "Version", "npm tarball", "npm integrity", "Files", "License"];
const PARTS = ["Component", "Version", "Inside", "In these files", "Where it comes from", "Hash of that", "License", "License text", "Note"];
// The rows of the table with these columns, as objects.
function table(text, columns, file) {
  const lines = text.split("\n"), cells = (l) => l.replace(/^\|\s*|\s*\|\s*$/g, "").split(/\s*\|\s*/), at = lines.findIndex((l) => l.startsWith("|") && cells(l).join() === columns.join());
  if (at < 0) no(file, `there is no table with the columns ${columns.join(", ")}`);
  const rows = [];
  for (let i = at + 2; lines[i]?.startsWith("|"); i++) {
    const row = cells(lines[i]);
    if (row.length !== columns.length) no(file, `the row of ${row[0]} has ${row.length} cells, not ${columns.length}`);
    rows.push(Object.fromEntries(columns.map((c, n) => [c, row[n]])));
  }
  return rows;
}
const quoted = (cell) => [...cell.matchAll(/`([^`]+)`(?: \(as `([^`]+)`\))?/g)].map((m) => m[2] ?? m[1]);
const LICENSE = /(^|\/)(licen[sc]e|copying|notice)[^/]*$/i, BUNDLED = "LICENSES-bundled.txt";
// What some packages leave of themselves in the files they are built into: the pattern -> [name, version].
const SIGNS = [
  [/\bversion:"(\d[\w.-]*)",mode:[^}]{0,80}?copyright:"[^"]*(?:Pushkarev|CoreJS)/g, (m) => ["core-js", m[1]]],
  [/\/registry\/src\/[^/\s]+\/([\w-]+?)-(\d+\.\d+\.\d+[\w.+-]*)\//g, (m) => [m[1], m[2]]],
  [/\x0cwasm-bindgen[\x01-\x1f](\d+\.\d+\.\d+)/g, (m) => ["wasm-bindgen", m[1]]],
];
// What a font says about itself, in its table "name": https://learn.microsoft.com/typography/opentype/spec/name
// -> { 5: the versions, 13: the licenses }, as the texts of all its languages
function fontNames(font, where) {
  const tables = font.length > 12 ? font.readUInt16BE(4) : 0, at = Array.from({ length: tables }, (_, i) => 12 + 16 * i).find((i) => font.toString("latin1", i, i + 4) === "name"), found = { 5: new Set(), 13: new Set() };
  if (!at) no(where, "it is no font with names in it");
  const start = font.readUInt32BE(at + 8), texts = start + font.readUInt16BE(start + 4);
  for (let i = start + 6, end = i + 12 * font.readUInt16BE(start + 2); i < end; i += 12) {
    const from = texts + font.readUInt16BE(i + 10), bytes = font.subarray(from, from + font.readUInt16BE(i + 8));
    found[font.readUInt16BE(i + 6)]?.add(font.readUInt16BE(i) === 1 ? bytes.toString("latin1") : Buffer.from(bytes).swap16().toString("utf16le")); // 1: from old Macs, one byte for a letter
  }
  return found;
}
// How the licenses are called in there. Another one has to be read by someone, and then added here.
const IN_FONTS = [[/^Licensed under the SIL Open Font License, Version 1\.1$/, "OFL-1.1"]];
function sameInFont(c, font, file) {
  const { 5: versions, 13: licenses } = fontNames(font, file);
  if (!licenses.size) no(file, `the font names no license, and the table says ${c.license}`);
  for (const l of licenses) if (IN_FONTS.find(([says]) => says.test(l))?.[1] !== c.license) no(file, `the font itself says "${l}", and the table says ${c.license}`);
  if (![...versions].some((v) => v === `Version ${c.version}`)) no(file, `the font itself says "${[...versions].join('", "')}", and the table says ${c.version}`);
}
function rowsOf(root) {
  const file = `${VENDOR}/README.md`, text = read(root, file);
  const packages = table(text, PACKAGES, file).map((r) => ({ name: r.Package, version: r.Version, license: r.License, url: r["npm tarball"], hash: quoted(r["npm integrity"])[0] ?? "", inside: null, listed: quoted(r.Files), dir: `${r.Package.split("/").at(-1)}-${r.Version}` }));
  const parts = table(text, PARTS, file).map((r) => {
    const box = packages.find((p) => id(p) === r.Inside) ?? no(`${r.Component} in ${file}`, `it is inside ${r.Inside}, which is not in the table of packages. After an update of that, look again at the version of ${r.Component}`);
    return { name: r.Component, version: r.Version, license: r.License, url: r["Where it comes from"], hash: quoted(r["Hash of that"])[0] ?? "", inside: box.name, listed: quoted(r["In these files"]), dir: box.dir, text: quoted(r["License text"])[0], note: r.Note, box };
  });
  const names = [...packages, ...parts].map((c) => c.name), twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) no(`${twice} in ${file}`, "it is there twice");
  return { packages, parts };
}
function readWeb(root) {
  const table = `the tables in ${VENDOR}/README.md`, { packages, parts } = rowsOf(root), all = [...packages, ...parts], texts = data(root, "licenses.json").texts;
  const there = files(path.join(root, VENDOR)).filter((f) => f !== "README.md" && f !== "SHA256SUMS"), lost = there.find((f) => !packages.some((p) => f.startsWith(`${p.dir}/`)));
  if (lost) no(`${VENDOR}/${lost}`, `there is no package for ${lost.split("/")[0]} in ${table}`);
  const claimed = new Set(), read1 = new Map(); // license files: which components they are for
  for (const c of all) {
    const where = `${id(c)} in ${VENDOR}/README.md`, own = there.filter((f) => f.startsWith(`${c.dir}/`)).map((f) => f.slice(c.dir.length + 1));
    if (!own.length) no(where, `there is no folder ${VENDOR}/${c.dir}`);
    c.files = c.listed.flatMap((p) => {
      const like = new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}${p.endsWith("/") ? "" : "$"}`), some = own.filter((f) => like.test(f));
      if (!some.length) no(where, `there is no file ${p} in ${c.dir}`);
      return c.inside || !p.endsWith("/") ? some : []; // what is in a folder belongs to the parts
    });
    if (!c.files.length) no(where, "it names no files");
    const legal = c.inside ? [c.text] : c.files.filter((f) => LICENSE.test(f) && f !== BUNDLED);
    if (legal.length !== 1 || !legal[0]) no(where, "it needs one license file");
    if (legal[0] === "licenses.json") c.text = texts[id(c)] ?? no(where, `${DATA}/licenses.json has no license text for it; ${UPDATE}`);
    else {
      if (!own.includes(legal[0])) no(where, `there is no license file ${legal[0]} in ${c.dir}`);
      c.text = read(root, `${VENDOR}/${c.dir}/${legal[0]}`);
      if (legal[0] === BUNDLED) {
        const [, ...found] = c.text.split(/^===== (.+) =====\n/m), i = found.indexOf(id(c));
        c.text = i < 0 || i % 2 ? no(where, `${c.dir}/${BUNDLED} has no part for it`) : found[i + 1].trim();
        for (const other of found.filter((_, n) => n % 2 === 0)) if (!parts.some((p) => id(p) === other && p.box === c.box)) no(`${other} in ${c.dir}/${BUNDLED}`, `it is not in ${table}`);
      } else if (read1.has(`${c.dir}/${legal[0]}`)) no(where, `${legal[0]} is already the license of ${read1.get(`${c.dir}/${legal[0]}`)}`);
      read1.set(`${c.dir}/${legal[0]}`, c.name);
    }
    if (!c.text.trim()) no(where, "its license text is empty");
    for (const f of c.files) claimed.add(`${c.dir}/${f}`);
    c.files = c.files.map((f) => `${c.dir}/${f}`);
  }
  for (const f of there) {
    if (LICENSE.test(f) && !read1.has(f)) no(`${VENDOR}/${f}`, `no component in ${table} has it as its license`);
    if (!LICENSE.test(f) && !claimed.has(f)) no(`${VENDOR}/${f}`, `it belongs to no component in ${table}`);
    if (/\.(ttf|otf)$/.test(f)) for (const c of all) if (c.files.includes(f)) sameInFont(c, fs.readFileSync(path.join(root, VENDOR, f)), `${VENDOR}/${f}`);
    if (!/\.(m?js|wasm)$/.test(f)) continue;
    const text = fs.readFileSync(path.join(root, VENDOR, f), "latin1");
    for (const [sign, what] of SIGNS) for (const m of text.matchAll(sign)) {
      const [name, version] = what(m);
      if (!parts.some((p) => p.name === name && p.version === version && p.files.includes(f))) no(`${name}@${version}`, `it is built into ${VENDOR}/${f}, and ${table} don't say so`);
    }
  }
  return all.map((c) => {
    const where = `${id(c)} in ${VENDOR}/README.md`;
    if (![c.version, c.box?.version].some((v) => v && c.url.includes(v))) no(where, `${c.url} is of another version`);
    return { name: c.name, version: c.version, license: license(root, c.license, where), url: c.url, purl: purl(c.url, c.name, c.version, where), hashes: c.hash || !c.inside ? [hash(c.hash, where)] : [], files: c.files, text: c.text, inside: c.inside, ...(c.note && { note: c.note }), scope: "required", needs: [] };
  });
}

// ---- the edge functions, and the Worker in proxy/ ----
// What a file imports: import … from "x", export … from "x", import "x", import("x"), require("x"), and any "npm:…" or "jsr:…".
const IMPORTS = /(?:^|[;}\n])\s*(?:import|export)\b(?:[^;'"`]*?\bfrom)?\s*(["'])([^"'\n]+)\1|\b(?:import|require|import\.meta\.resolve)\s*\(\s*(["'`])([^"'`\n]+)\3|(["'`])((?:npm|jsr):[^"'`\n]+)\5/g;
function imports(root, dir) {
  if (!fs.existsSync(path.join(root, dir))) return [];
  return files(path.join(root, dir)).filter((f) => /\.([cm]?[jt]sx?|jsonc?)$/.test(f) && !/(_test|\.test)\.\w+$|(^|\/)(tests|node_modules)\//.test(f)).flatMap((f) =>
    [...new Set([...read(root, `${dir}/${f}`).matchAll(IMPORTS)].map((m) => m[2] ?? m[4] ?? m[6]))].filter((x) => !/^(\.\.?\/|node:)/.test(x)).map((x) => ({ from: `${dir}/${f}`, what: x })));
}
const SPEC = /^npm:\/?((?:@[^/@]+\/)?[^/@]+)@(\d+\.\d+\.\d+(?:-[\w.]+)?)(?:\/.*)?$/;
function asked(root) {
  for (const { from, what } of imports(root, "proxy")) if (!what.startsWith("cloudflare:")) no(`"${what}" in ${from}`, "the Worker in proxy/ has used nothing from others so far. scripts/components.mjs has to learn to list this first");
  const found = new Map();
  for (const { from, what } of imports(root, "supabase/functions")) {
    const [, name, version] = SPEC.exec(what) ?? no(`"${what}" in ${from}`, "a package is imported as npm:name@1.2.3, with its exact version, so that it can be listed");
    found.set(`${name}@${version}`, { name, version, from });
  }
  return [...found.values()].sort((a, b) => compare(id(a), id(b)));
}
// Whether a version is in a range. Only what the packages here use: 1.2.3, ^1.2.3, ~1.2.3 and *.
const numbers = (v) => v.split(".").map(Number), RELEASE = /^\d+\.\d+\.\d+$/;
function fits(range, version) {
  if (range === "*" || range === version) return true;
  if (RELEASE.test(range)) return false;
  const [, sign, low] = /^([\^~])(\d+\.\d+\.\d+)$/.exec(range) ?? no(`"${range}"`, "scripts/components.mjs doesn't know this kind of version range");
  if (!RELEASE.test(version)) return false;
  // The first number that differs may only be higher, and must come after those that have to stay.
  const [a, b] = [numbers(low), numbers(version)], first = a.findIndex((n) => n > 0), stay = sign === "~" ? 1 : first < 0 ? 2 : first, at = b.findIndex((n, i) => n !== a[i]);
  return at < 0 || (at > stay && b[at] > a[at]);
}
// web: the parts of the web page. For a package that is there too, the license is the one written there, where someone read its files.
function readFunctions(root, web) {
  const { taken, packages } = data(root, "npm.json"), direct = asked(root), used = new Map(), file = `${DATA}/npm.json`;
  const take = (name, range, by) => {
    const p = packages.find((x) => x.name === name && fits(range, x.version)) ?? no(`${name}@${range}, which ${by} uses`, `it is not in ${file}; ${UPDATE}`);
    const seen = used.get(p);
    used.set(p, [...(seen ?? []), range]);
    if (!seen) for (const [n, r] of Object.entries(p.needs)) take(n, r, id(p));
  };
  for (const d of direct) take(d.name, d.version, d.from);
  const extra = packages.find((p) => !used.has(p));
  if (extra) no(`${id(extra)} in ${file}`, `nothing uses it any more; ${UPDATE}`);
  const old = Object.keys(READ).find((x) => !packages.some((p) => id(p) === x));
  if (old) no(old, "nothing uses it any more; take it out of READ in scripts/components.mjs");
  return packages.map((p) => {
    const where = `${id(p)} in ${file}`, ranges = [...new Set(used.get(p))], same = web.find((c) => c.purl === `pkg:npm/${p.name.replace("@", "%40")}@${p.version}`), [seen, why] = READ[id(p)] ?? [], notes = seen ? [why] : same && same.license !== p.license ? [same.note] : [];
    if (!p.code) notes.push("Only type declarations: nothing of it runs.");
    if (!ranges.includes(p.version)) notes.push(`Not pinned: it is asked for as ${ranges.join(" and ")}, and ${p.version} is what npm had for that on ${taken}. The version in use is the one npm had when the functions were deployed.`);
    return { name: p.name, version: p.version, license: license(root, seen ?? same?.license ?? p.license, where), url: p.url, purl: purl(p.url, p.name, p.version, where), hashes: [hash(p.integrity, where)], inside: null, ...(notes.length && { note: notes.join(" ") }), scope: p.code ? "required" : "optional", needs: Object.keys(p.needs).sort(compare) };
  }).sort((a, b) => compare(id(a), id(b)));
}

// ---- the connector ----
// connector/requirements-e2e.txt -> [{ name, version, hashes, when }], each version once
function pins(root) {
  const found = new Map();
  let now;
  for (const line of read(root, PINS).split("\n")) {
    if (/^\s*(#|$)/.test(line)) continue;
    const pin = /^([\w.-]+)==([\w.]+)(?:\s*;\s*(.*?))?\s*\\$/.exec(line), sum = /^\s+--hash=sha256:([0-9a-f]{64})(?:\s*\\)?$/.exec(line);
    if (pin) {
      const [, name, version, when] = pin;
      if (!found.has(`${name}@${version}`)) found.set(`${name}@${version}`, { name, version, hashes: new Set(), when: [] });
      now = found.get(`${name}@${version}`);
      now.when.push(when ?? "always");
    } else if (sum && now) now.hashes.add(sum[1]);
    else no(PINS, `"${line.trim()}" is not a pinned version with its hashes`);
  }
  for (const p of found.values()) if (!p.hashes.size) no(`${id(p)} in ${PINS}`, "it has no hash");
  return [...found.values()];
}
// The modules a Python file imports. A line in a comment block that reads like an import counts too: better one too many.
const modules = (text) => [...text.matchAll(/(?:^|[;:])[ \t]*(?:from[ \t]+([\w.]+)[ \t]+import\b|import[ \t]+([\w.]+(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*[\w.]+(?:[ \t]+as[ \t]+\w+)?)*)[ \t]*(?:$|[;#]))|\b(?:__import__|import_module)\([ \t]*["']([\w.]+)["']/gm)]
  .flatMap((m) => (m[1] ?? m[2] ?? m[3]).split(",").map((x) => x.trim().split(/[.\s]/)[0])).filter(Boolean);
function readConnector(root) {
  const { stdlib, packages, others } = data(root, "pypi.json"), pinned = pins(root), known = new Set(stdlib), file = `${DATA}/pypi.json`;
  const scripts = files(path.join(root, "connector")).filter((f) => f.endsWith(".py") && !/(^|\/)(tests|__pycache__|\.\w+)\//.test(f));
  for (const f of scripts) for (const m of modules(read(root, `connector/${f}`))) {
    if (known.has(m)) continue;
    const main = f !== "botdle_e2e.py", ok = main ? IF_THERE.includes(m) : pinned.some((p) => p.name.replaceAll("-", "_") === m);
    if (!ok) no(`"${m}" in connector/${f}`, main ? "the connector uses only Python's standard library. If that is to change, scripts/components.mjs has to say so" : `it is not in ${PINS}`);
  }
  const extra = packages.find((p) => !pinned.some((x) => id(x) === id(p)));
  if (extra) no(`${id(extra)} in ${file}`, `it is not in ${PINS} any more; ${UPDATE}`);
  const e2e = pinned.map((p) => {
    const where = `${id(p)} in ${PINS}`, said = packages.find((x) => id(x) === id(p)) ?? no(where, `${file} doesn't have it; ${UPDATE}`);
    return { name: p.name, version: p.version, license: license(root, said.license, where), url: `https://pypi.org/project/${p.name}/${p.version}/`, purl: `pkg:pypi/${p.name}@${p.version}`, hashes: [...p.hashes].sort(compare).map((hex) => ({ alg: "SHA-256", hex })), inside: null,
      note: `Only for 🔒 channels (connector/botdle_e2e.py, which is packed into botdle.py). Not shipped with it: "botdle key" installs it on the computer of the bot, after asking. ${p.when.length ? `Pinned for: ${p.when.join(", or ")}. ` : ""}One hash for each file that may be installed.`, scope: "optional", needs: said.needs.filter((n) => pinned.some((x) => x.name === n)) };
  });
  // Without a version: it is whatever the person has.
  const own = IF_THERE.map((name) => {
    const said = others.find((x) => x.name === name) ?? no(name, `${file} doesn't have it; ${UPDATE}`);
    return { name, version: "", license: license(root, said.license, name), url: `https://pypi.org/project/${name}/`, purl: `pkg:pypi/${name}`, hashes: [], inside: null, note: "Not shipped and never installed by Botdle. The connector keeps its credential with it when the person has it already, in whatever version.", scope: "optional", needs: [] };
  });
  return [...own, ...e2e].sort((a, b) => compare(id(a), id(b)));
}

// root: a folder with web/vendor/, supabase/functions/, connector/ and scripts/components/ as here.
export function readComponents(root) {
  const web = readWeb(root);
  return { web, functions: readFunctions(root, web), connector: readConnector(root) };
}

// ---- the file ----
// CycloneDX 1.7, https://cyclonedx.org/docs/1.7/json/. The same components give the same bytes: its serial number is made
// from what is in it. at: when it was made, as ISO time, or undefined.
const APPS = {
  web: ["Botdle web page", "Runs in the browser. Every file from others is in web/vendor/, as published."],
  functions: ["Botdle edge functions", "Run at Supabase. The npm packages they import, and what those need."],
  connector: ["Botdle connector", "Runs on the computer of a bot. connector/botdle.py uses only Python's standard library and ships nothing from others. What is listed is optional and not part of it."],
};
export function sbom(all, { version, at } = {}) {
  const ref = (app, c) => `${app}:${c.purl}`, dependencies = [];
  const entry = (app, c) => {
    const [, group, name] = /^(@[^/]+)\/(.+)$/.exec(c.name) ?? [null, null, c.name], file = c.hashes.length || app === "connector", inner = all[app].filter((x) => x.inside === c.name);
    dependencies.push({ ref: ref(app, c), dependsOn: all[app].filter((x) => c.needs.includes(x.name)).map((x) => ref(app, x)) });
    return {
      type: "library", "bom-ref": ref(app, c), ...(group && { group }), name, ...(c.version && { version: c.version }), ...(app === "connector" && { isExternal: true }), scope: c.scope,
      licenses: [/ (AND|OR) /.test(c.license) ? { expression: c.license } : { license: { id: c.license } }], purl: c.purl,
      externalReferences: [{ type: file ? "distribution" : "vcs", url: c.url, ...(c.hashes.length && { hashes: c.hashes.map(({ alg, hex }) => ({ alg, content: hex })) }) }],
      ...(inner.length && { components: inner.map((x) => entry(app, x)) }),
      ...((c.note || c.files) && { properties: [...(c.note ? [{ name: "botdle:note", value: c.note }] : []), ...(c.files ?? []).filter((f) => !f.endsWith(".bcmap")).map((f) => ({ name: "botdle:file", value: `vendor/${f}` }))] }),
    };
  };
  const components = Object.entries(APPS).map(([app, [name, description]]) => {
    const needed = new Set(all[app].flatMap((c) => c.needs)), top = all[app].filter((c) => !c.inside);
    dependencies.push({ ref: app, dependsOn: top.filter((c) => !needed.has(c.name)).map((c) => ref(app, c)) });
    return { type: "application", "bom-ref": app, name, description, ...(top.length && { components: top.map((c) => entry(app, c)) }) };
  });
  dependencies.push({ ref: "botdle", dependsOn: Object.keys(APPS) });
  const body = { version: 1, metadata: { ...(at && { timestamp: at }), component: { type: "application", "bom-ref": "botdle", name: "Botdle", ...(version && { version: String(version) }) } }, components, dependencies };
  const h = createHash("sha256").update(JSON.stringify(body)).digest("hex"); // as a UUID of version 8, which is for this
  const serialNumber = `urn:uuid:${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${"89ab"[Number.parseInt(h[16], 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
  return `${JSON.stringify({ $schema: "http://cyclonedx.org/schema/bom-1.7.schema.json", bomFormat: "CycloneDX", specVersion: "1.7", serialNumber, ...body }, null, 2)}\n`;
}

// ---- update ----
async function get(url) {
  const r = await fetch(url).catch((e) => no(url, `${e.cause?.message ?? e.message}. Behind a proxy, set NODE_USE_ENV_PROXY=1`));
  return r.ok ? Buffer.from(await r.arrayBuffer()) : no(url, `HTTP ${r.status}`);
}
const json = async (url) => JSON.parse(await get(url));
// The files of a .tgz or .crate: [[path, bytes]]
function untar(bytes) {
  const all = gunzipSync(bytes), out = [];
  for (let at = 0; all[at];) {
    const word = (from, to) => all.toString("utf8", at + from, at + to).replace(/\0[\s\S]*$/, ""), size = Number.parseInt(word(124, 136), 8);
    if (/^[0\0]?$/.test(word(156, 157))) out.push([[word(345, 500), word(0, 100)].filter(Boolean).join("/"), all.subarray(at + 512, at + 512 + size)]);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}
// Its files, once its hash is what we have for it.
async function fetched(c, sum) {
  const bytes = await get(c.url), { alg, hex } = hash(sum, id(c)), is = createHash(alg.replace("-", "").toLowerCase()).update(bytes).digest("hex");
  return is === hex ? untar(bytes) : no(id(c), `${c.url} has another ${alg} than written down: ${is}`);
}
async function update(root) {
  const taken = new Date().toISOString().slice(0, 10), about = `Written by node scripts/components.mjs update. Don't change it by hand.`;
  const write = (file, what) => fs.writeFileSync(path.join(root, DATA, file), `${JSON.stringify({ about, taken, ...what }, null, 2)}\n`);
  // The license texts that web/vendor/ doesn't have. All that comes from npm or crates.io is compared with its hash there.
  const { packages, parts } = rowsOf(root), texts = {};
  for (const c of [...packages, ...parts].filter((x) => /registry\.npmjs\.org|static\.crates\.io/.test(x.url))) {
    if (c.url.includes("npmjs") && (await json(`https://registry.npmjs.org/${c.name}/${c.version}`)).dist.integrity !== c.hash) no(id(c), "npm has another integrity for it");
    const own = (await fetched(c, c.hash)).filter(([f]) => LICENSE.test(f) && f.split("/").length === 2);
    if (c.text === "licenses.json") texts[id(c)] = own.length ? own.map(([, b]) => b.toString("utf8").trim()).join(`\n\n${"-".repeat(72)}\n\n`) : no(id(c), "it has no license file");
  }
  write("licenses.json", { texts });
  // npm: the highest version that fits, as Deno does it, unless one that is there already fits.
  const found = [], want = asked(root).map((d) => [d.name, d.version]);
  for (const [name, range] of want) { // it grows on the way: the exact ones of a package come before the ranges of what it needs
    if (found.some((p) => p.name === name && fits(range, p.version))) continue;
    const all = await json(`https://registry.npmjs.org/${name}`), top = Object.keys(all.versions).filter((v) => RELEASE.test(v) && fits(range, v)).sort((a, b) => { const [x, y] = [numbers(a), numbers(b)], i = x.findIndex((n, k) => n !== y[k]); return i < 0 ? 0 : x[i] - y[i]; });
    const latest = all["dist-tags"].latest, version = top.includes(latest) ? latest : top.at(-1) ?? no(`${name}@${range}`, "npm has no such version"), m = all.versions[version];
    const p = { name, version, license: m.license, url: m.dist.tarball, integrity: m.dist.integrity, code: false, needs: { ...m.dependencies } };
    p.code = (await fetched(p, p.integrity)).some(([f]) => /\.([cm]?jsx?|wasm|node)$|(?<!\.d)\.[cm]?tsx?$/.test(f));
    found.push(p);
    want.push(...Object.entries(p.needs));
  }
  write("npm.json", { packages: found.sort((a, b) => compare(id(a), id(b))) });
  const known = new Set(data(root, "schema/spdx.schema.json").enum);
  const pypi = async (name, version) => {
    const { info } = await json(`https://pypi.org/pypi/${name}${version ? `/${version}` : ""}/json`), said = info.license_expression ?? (known.has(info.license) ? info.license : no(name, `PyPI has no SPDX name for its license, but "${info.license}"`));
    return { name, ...(version && { version }), license: said, needs: (info.requires_dist ?? []).filter((r) => !/\bextra\b/.test(r)).map((r) => /^[\w.-]+/.exec(r)[0].toLowerCase()).sort(compare) };
  };
  const python = JSON.parse(execFileSync("python3", ["-I", "-c", "import json,sys; print(json.dumps([sys.version.split()[0], sorted(m for m in sys.stdlib_module_names if m[0] != '_' or m == '__future__')]))"], { encoding: "utf8" }));
  write("pypi.json", { packages: await Promise.all(pins(root).map((p) => pypi(p.name, p.version))), others: await Promise.all(IF_THERE.map((n) => pypi(n).then(({ name, license: l }) => ({ name, license: l })))), python: python[0], stdlib: python[1] });
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
  try {
    if (process.argv[2] === "update") await update(root);
    for (const [app, some] of Object.entries(readComponents(root))) console.log(`${app}\n${some.map((c) => `  ${c.name} ${c.version || "(any version)"}  ${c.license}${c.inside ? `  in ${c.inside}` : ""}${c.scope === "optional" ? "  optional" : ""}`).join("\n")}`);
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
