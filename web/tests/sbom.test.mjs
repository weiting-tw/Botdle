// What Botdle has from others (scripts/components.mjs): all of it is listed, the file /licenses/sbom.json is valid by the
// official schema of CycloneDX, and anything new or updated that is not written down is an error that names it.
//   cd web/tests && npm install --no-save --no-package-lock jsdom@25 ajv@8 && node sbom.test.mjs
import fs from "fs";
import os from "os";
import path from "path";
import { createHash } from "crypto";
import { fileURLToPath } from "url";
import { readComponents, sbom } from "../../scripts/components.mjs";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const files = (dir, at = "") => fs.readdirSync(path.join(root, dir, at), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(dir, `${at}${e.name}/`) : [at + e.name]);

// ---- the official schema ----
const SCHEMAS = "scripts/components/schema", names = files(SCHEMAS), sums = [...read("scripts/components/README.md").matchAll(/^\| \[(\S+)\]\(\S+\) \| `(\w{64})` \|$/gm)];
check("the schemas are the official ones, byte for byte", sums.length === names.length && names.length === 4 && sums.every(([, f, sum]) => createHash("sha256").update(fs.readFileSync(path.join(root, SCHEMAS, f))).digest("hex") === sum));
const { default: Ajv } = await import("ajv").catch(() => { console.log("FAIL ajv is missing: cd web/tests && npm install --no-save --no-package-lock jsdom@25 ajv@8"); process.exit(1); });
// The kinds of text the schema names. Ajv has none of its own, and one it doesn't know would be an error.
const day = /^\d{4}-\d\d-\d\d$/, time = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;
const formats = { date: day, "date-time": (s) => time.test(s) && !Number.isNaN(Date.parse(s)), uri: (s) => URL.canParse(s), "idn-email": /^[^\s@]+@[^\s@]+$/, "iri-reference": (s) => !/[\s<>"{}|\\^`]/.test(s) && URL.canParse(s, "http://x.test/") };
const ajv = new Ajv({ strict: false, allErrors: true, formats });
for (const f of names.filter((n) => !n.startsWith("bom-"))) ajv.addSchema(JSON.parse(read(`${SCHEMAS}/${f}`)));
const valid = ajv.compile(JSON.parse(read(`${SCHEMAS}/bom-1.7.schema.json`)));

// ---- the file ----
const all = readComponents(root), AT = "2026-12-26T00:00:00Z", text = sbom(all, { version: 81, at: AT }), bom = JSON.parse(text);
const wrong = (b) => (valid(b) ? "" : ajv.errorsText(valid.errors));
check("the file is valid by the schema", wrong(bom) === "", wrong(bom));
check("so it is without a version and a time", wrong(JSON.parse(sbom(all, {}))) === "", wrong(JSON.parse(sbom(all, {}))));
const broken = [(b) => { b.specVersion = "1.x"; delete b.bomFormat; }, (b) => { b.components[0].components[0].licenses[0].license.id = "Mine"; }, (b) => { b.metadata.timestamp = "today"; }, (b) => { b.components[0].components[0].externalReferences[0].hashes[0].content = "x"; }, (b) => { b.components[0].extra = 1; }];
check("the schema does catch what is wrong", broken.every((f) => { const b = structuredClone(bom); f(b); return wrong(b); }));
check("the same components give the same bytes, others another serial number", sbom(readComponents(root), { version: 81, at: AT }) === text && JSON.parse(sbom(all, { version: 82, at: AT })).serialNumber !== bom.serialNumber);
const flat = (c) => [c, ...(c.components ?? []).flatMap(flat)], listed = bom.components.flatMap(flat), refs = [bom.metadata.component, ...listed].map((c) => c["bom-ref"]);
check("each reference and package address is there once, and every dependency leads to one", new Set(refs).size === refs.length && listed.every((c, i) => !c.purl || listed.findIndex((x) => x.purl === c.purl && x["bom-ref"].split(":")[0] === c["bom-ref"].split(":")[0]) === i) && bom.dependencies.length === refs.length && bom.dependencies.every((d) => refs.includes(d.ref) && d.dependsOn.every((r) => refs.includes(r))));
const parts = listed.filter((c) => c.type !== "application"), full = (c) => (c.group ? `${c.group}/${c.name}` : c.name);
check("every one has its source and license, and a version unless it is what the person has", parts.length === Object.values(all).flat().length && parts.every((c) => c.purl && c.externalReferences[0].url.startsWith("https://") && c.licenses.length === 1 && (c.version || c.name === "keyring")));

// ---- all of it is there: read here once more, in another way ----
const under = (app) => flat(bom.components.find((c) => c["bom-ref"] === app)).slice(1), has = (app, name, version) => under(app).find((c) => full(c) === name && c.version === version);
const shasum = (integrity) => Buffer.from(integrity.slice(7), "base64").toString("hex"), told = (c) => c?.externalReferences[0].hashes?.map((h) => h.content) ?? [];
const vendor = read("web/vendor/README.md"), folders = fs.readdirSync(path.join(root, "web/vendor"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
check("every folder of web/vendor/", folders.length === 3 && folders.every((f) => under("web").some((c) => `${c.name}-${c.version}` === f)), folders.join(" "));
const tarballs = [...vendor.matchAll(/^\| (\S+) \| (\S+) \|.*`(sha512-\S+)`/gm)];
check("every npm package in its tables, with its hash", tarballs.length === 12 && tarballs.every(([, n, v, sum]) => told(has("web", n, v)).includes(shasum(sum))));
const bundled = files("web/vendor").filter((f) => f.endsWith("-bundled.txt")).flatMap((f) => [...read(`web/vendor/${f}`).matchAll(/^===== (.+)@(.+) =====$/gm)]);
check("every package in LICENSES-bundled.txt, inside supabase-js", bundled.length === 8 && bundled.every(([, n, v]) => has("web", "@supabase/supabase-js", "2.121.0").components.some((c) => full(c) === n && c.version === v)));
const legal = files("web/vendor").filter((f) => /LICENSE/.test(f) && !/bundled/.test(f)).map((f) => read(`web/vendor/${f}`));
check("the text of every license file, each for one component", legal.length === 11 && legal.every((t) => all.web.filter((c) => c.text === t).length === 1) && all.web.every((c) => c.text.length > 500));
check("what is built into PDF.js without a license file of its own", ["core-js", "qcms", "once_cell", "wasm-bindgen"].every((n) => has("web", "pdfjs-dist", "5.4.530").components.some((c) => c.name === n)));
const npm = files("supabase/functions").filter((f) => /\.ts$/.test(f) && !/_test\.ts$/.test(f)).flatMap((f) => [...read(`supabase/functions/${f}`).matchAll(/from "npm:(.+)@([\d.]+)"/g)]);
check("every npm: import of the edge functions, with a hash", npm.length >= 3 && npm.every(([, n, v]) => told(has("functions", n, v)).length === 1));
check("what those need is there too, and says so when nothing pins it", has("functions", "@supabase/realtime-js", "2.11.2") && all.functions.some((c) => c.name === "ws" && /^Not pinned: .*\^8\.18\.0/.test(c.note)) && all.functions.every((c) => c.needs.every((n) => all.functions.some((x) => x.name === n))));
check("a package.json that doesn't tell the whole license is corrected", has("functions", "@supabase/storage-js", "2.7.1").licenses[0].expression === "MIT AND Apache-2.0" && all.functions.some((c) => c.name === "@supabase/storage-js" && /package\.json says MIT/.test(c.note)));
const pins = read("connector/requirements-e2e.txt").split(/\n(?=\S)/).map((b) => [/^([\w.-]+)==(\S+)/.exec(b), [...b.matchAll(/sha256:(\w+)/g)].map((m) => m[1])]).filter(([m]) => m);
check("every pinned Python package, optional, with all its hashes", pins.length === 8 && pins.every(([[, n, v], sums]) => { const c = has("connector", n, v); return c?.scope === "optional" && c.isExternal && sums.length && sums.every((s) => told(c).includes(s)); }));
check("the connector itself needs only Python, and the file says so", /only Python's standard library/.test(bom.components[2].description) && has("connector", "keyring", undefined)?.isExternal);

// ---- something that is not written down ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-sbom-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
for (const dir of ["web/vendor", "supabase/functions", "connector", "proxy", "scripts/components"]) fs.cpSync(path.join(root, dir), path.join(tmp, dir), { recursive: true, filter: (f) => !/\/(tests|node_modules|__pycache__)$/.test(f) });
check("a copy with only the folders it reads gives the same file", sbom(readComponents(tmp), { version: 81, at: AT }) === text);
// Changes files of the copy, looks, and puts them back. change: text -> text, or a string for a new file.
function after(changes) {
  const before = Object.keys(changes).map((f) => { const at = path.join(tmp, f); return [at, fs.existsSync(at) ? fs.readFileSync(at) : null]; });
  const tops = Object.keys(changes).map((f) => path.join(tmp, path.dirname(f))).filter((d) => !fs.existsSync(d));
  for (const [f, change] of Object.entries(changes)) {
    const at = path.join(tmp, f), was = fs.existsSync(at) ? fs.readFileSync(at, "latin1") : "", now = typeof change === "function" ? change(was) : change;
    if (now === was) throw new Error(`${f}: the test changed nothing`);
    fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, now, "latin1");
  }
  let said = "";
  try { readComponents(tmp); } catch (e) { said = e.message; }
  for (const [at, was] of before) if (was) fs.writeFileSync(at, was); else fs.rmSync(at);
  for (const d of tops) fs.rmSync(d, { recursive: true, force: true });
  return said;
}
const add = (line) => (t) => `${line}\n${t}`, V = "web/vendor/", S = `${V}supabase-js-2.121.0/`, P = `${V}pdfjs-dist-5.4.530/`, T = `${V}README.md`, F = "supabase/functions/", API = `${F}api/index.ts`, MCP = `${F}mcp/index.ts`, BOT = "connector/botdle.py";
// The names in a font are there with one byte for a letter and with two. The new one has to be as long.
const wide = (x) => x.replace(/./g, "\0$&"), inFont = (a, b) => (t) => { if (a.length !== b.length) throw new Error(`"${b}" is not as long as "${a}"`); return t.replaceAll(a, b).replaceAll(wide(a), wide(b)); };
const LS = `${P}standard_fonts/LiberationSans-Bold.ttf`, noLicense = (t) => t.replace(/(\0\x01\0\0\0\0|\0\x03\0\x01\x04\x09)\0\x0d/g, "$1\0\x13"); // a name of another kind
const cases = [
  ["a new folder in web/vendor/", { [`${V}lib-1.0.0/index.js`]: "x" }, /lib-1\.0\.0/],
  ["a package updated in the table only", { [T]: (t) => t.replaceAll("hpke | 1.1.10", "hpke | 1.1.11") }, /hpke-1\.1\.10/],
  ["a row that is gone", { [T]: (t) => t.replace(/^\| hpke .*\n/m, "") }, /hpke-1\.1\.10/],
  ["a row without its hash", { [T]: (t) => t.replace(/`sha512-7jnc[^`]*`/, "") }, /hpke@1\.1\.10.*hash/],
  ["a license that is no SPDX name", { [T]: (t) => t.replace(/^(\| hpke .*)MIT \|$/m, "$1Mine |") }, /hpke@1\.1\.10.*Mine/],
  ["a new header in LICENSES-bundled.txt", { [`${S}LICENSES-bundled.txt`]: (t) => `${t}\n===== @supabase/new-js@1.0.0 =====\n\nMIT\n` }, /@supabase\/new-js@1\.0\.0/],
  ["an updated one there", { [`${S}LICENSES-bundled.txt`]: (t) => t.replace("auth-js@2.121.0", "auth-js@2.122.0") }, /auth-js@2\.12[12]\.0/],
  ["a new license file in PDF.js", { [`${P}wasm/LICENSE_JBIG2`]: "MIT" }, /LICENSE_JBIG2/],
  ["a license file that is gone", { [T]: (t) => t.replace("`iccs/LICENSE`", "`iccs/LICENSE_ICC`") }, /CGATS001Compat.*LICENSE_ICC/],
  ["a new font", { [`${P}standard_fonts/Other.ttf`]: "x" }, /Other\.ttf/],
  ["a font that names another license", { [LS]: inFont("SIL Open Font License, Version 1.1", "Liberation Fonts license, see http") }, /LiberationSans-Bold\.ttf.*itself says "Licensed under the Liberation Fonts license.*OFL-1\.1/],
  ["a font of another version", { [LS]: inFont("Version 2.1.5", "Version 2.1.4") }, /LiberationSans-Bold\.ttf.*"Version 2\.1\.4".*2\.1\.5/],
  ["another license in the table than in the fonts", { [T]: (t) => t.replace(/^(\| Liberation fonts .*)\| OFL-1\.1 \|/m, "$1| GPL-2.0-only |") }, /LiberationSans-\w+\.ttf.*SIL Open Font License.*GPL-2\.0-only/],
  ["a font that names no license", { [LS]: noLicense }, /LiberationSans-Bold\.ttf.*names no license/],
  ["a new file in a package", { [`${S}591.supabase.js`]: "x" }, /591\.supabase\.js/],
  ["another core-js built into PDF.js", { [`${P}legacy/build/pdf.min.mjs`]: (t) => t.replace('version:"3.47.0",mode', 'version:"3.48.0",mode') }, /core-js@3\.48\.0/],
  ["another crate built into a decoder", { [`${P}wasm/qcms_bg.wasm`]: (t) => t.replace("qcms-0.3.0/", "qcms-0.3.1/") }, /qcms@0\.3\.1/],
  ["another wasm-bindgen", { [`${P}wasm/qcms_bg.wasm`]: (t) => t.replace("0.2.100", "0.2.101") }, /wasm-bindgen@0\.2\.101/],
  ["a new npm: import", { [API]: add('import x from "npm:left-pad@1.3.0";') }, /left-pad@1\.3\.0.*api\/index\.ts/],
  ["an updated one", { [MCP]: (t) => t.replace("supabase-js@2.49.4", "supabase-js@2.50.0") }, /supabase-js@2\.50\.0.*mcp\/index\.ts/],
  ["one that nothing uses any more", { [`${F}_shared/files.ts`]: (t) => t.replace(/^import .*aws4fetch.*$/m, "") }, /aws4fetch@1\.0\.20/],
  ["one without a version", { [API]: add('import x from "npm:left-pad";') }, /npm:left-pad"/],
  ["one with a range", { [API]: add('import x from "npm:aws4fetch@^1.0.20";') }, /npm:aws4fetch@\^1/],
  ["an import from an address", { [API]: add('import {\n  x,\n} from "https://esm.sh/left-pad@1.3.0";') }, /esm\.sh\/left-pad/],
  ["one from JSR", { [`${F}new/index.ts`]: 'export * from "jsr:@std/path@1.0.0";' }, /jsr:@std\/path/],
  ["one in the middle of the code", { [API]: (t) => `${t}\nconst y = await import("npm:left-pad@1.3.0");\n` }, /left-pad@1\.3\.0/],
  ["one by a name of deno.json", { [`${F}api/deno.json`]: '{ "imports": { "pad": "npm:left-pad@1.3.0" } }' }, /left-pad@1\.3\.0/],
  ["an import in the Worker", { "proxy/mcp-worker.js": add('import { Hono } from "hono";') }, /"hono".*mcp-worker/],
  ["a new Python import", { [BOT]: (t) => t.replace("\nimport argparse\n", "\nimport argparse\nimport requests\n") }, /"requests".*botdle\.py/],
  ["one inside a function, with others", { [BOT]: (t) => `${t}\ndef f():\n    import os, yaml as y\n` }, /"yaml".*botdle\.py/],
  ["the module for 🔒 channels loaded by the connector", { [BOT]: (t) => `${t}\ndef f():\n    from botdle_e2e import x\n` }, /"botdle_e2e".*botdle\.py/],
  ["a new one in botdle_e2e.py", { "connector/botdle_e2e.py": (t) => t.replace("\nimport base64\n", "\nimport base64\nfrom nacl.public import Box\n") }, /"nacl".*botdle_e2e\.py/],
  ["an updated Python package", { "connector/requirements-e2e.txt": (t) => t.replace("cffi==2.1.1", "cffi==2.2.0") }, /cffi@2\.(1\.1|2\.0)/],
];
for (const [name, changes, says] of cases) { const said = after(changes); check(`${name} is an error that names it`, says.test(said), said || "nothing was said"); }
check("and the copy is as it was", sbom(readComponents(tmp), { version: 81, at: AT }) === text);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
