// Tests web/office-view.html (docx, pptx, xlsx) with real files and hostile ones.
//   cd web/tests && npm install jsdom@25 && node office.test.mjs
// Prints an outline of a file instead with: node office.test.mjs FILE
import { JSDOM } from "jsdom";
import crypto from "crypto";
import fs from "fs";
import zlib from "zlib";
import path from "path";
import { fileURLToPath } from "url";
const here = path.dirname(fileURLToPath(import.meta.url));
const page = fs.readFileSync(path.join(here, "../office-view.html"), "utf8");
const js = page.match(/<script>([\s\S]*?)<\/script>/)[1];
const log = console.error;
// The words app.js sends with the file, in Chinese.
const words = fs.readFileSync(path.join(here, "../locales/zh-Hant.js"), "utf8");
const zh = (await import(`data:text/javascript;base64,${Buffer.from(words).toString("base64")}`)).default.text;
const text = Object.fromEntries(Object.entries(zh).filter(([k]) => k.startsWith("office.")).map(([k, v]) => [k.slice(7), v]));

// Runs the page's script on a file, in place of its sandboxed frame.
async function view(bytes, origin = "null") {
  const dom = new JSDOM('<!doctype html><html><body><div id="out"></div></body></html>', { url: "http://localhost/" });
  const said = [], blobs = [];
  let hear;
  const parent = { postMessage: (m) => said.push(m.type + (m.code ? `:${m.code}` : "")) };
  const win = { origin, parent, addEventListener: (_, f) => { hear = f; } };
  const doc = dom.window.document;
  console.error = () => {};
  new Function("window", "document", "DOMParser", "URL", js)(win, doc, dom.window.DOMParser,
    { createObjectURL: (b) => { blobs.push(b); return `blob:null/${blobs.length}`; } });
  if (hear) {
    hear({ source: {}, data: { bytes: new ArrayBuffer(4) } }); // not from the parent: ignored
    const b = Uint8Array.from(bytes);
    const peak = process.memoryUsage().rss;
    hear({ source: parent, data: { bytes: b.buffer, lang: "zh-Hant", text } });
    for (let i = 0; i < 1500 && said.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    // Pictures come after "shown": wait until every place for one is filled.
    const waiting = () => [...doc.querySelectorAll(".pic")].some((p) => !p.childNodes.length);
    for (let i = 0; i < 1000 && said[1] === "shown" && waiting(); i++) await new Promise((r) => setTimeout(r, 10));
    said.grew = process.memoryUsage().rss - peak;
  }
  console.error = log;
  const out = doc.getElementById("out");
  return { said, blobs, out, get text() { return out.textContent; }, $: (s) => out.querySelector(s), $$: (s) => [...out.querySelectorAll(s)] };
}

if (process.argv[2]) {
  const v = await view(fs.readFileSync(process.argv[2]));
  console.log(v.said.join(" "), `${v.blobs.length} pictures\n${v.out.innerHTML.replace(/<(p|h\d|tr|section|table|li|div)\b/g, "\n<$1").slice(0, 6000)}`);
  process.exit(0);
}

const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${String(extra ?? "").slice(0, 900)}`}`); };
const sample = (n) => fs.readFileSync(path.join(here, "fixtures", n));

// --- the page itself
const csp = page.match(/Content-Security-Policy" content="([^"]*)"/)[1];
const want = `'sha256-${crypto.createHash("sha256").update(js).digest("base64")}'`;
check("the CSP allows this script, inline styles and blob pictures, and no address at all",
  csp === `default-src 'none'; script-src ${want}; style-src 'unsafe-inline'; img-src blob:`, `should have ${want}: ${csp}`);
check("the script never writes HTML", !/innerHTML|outerHTML|insertAdjacent|document\.write|\beval\b/.test(js));
check("it does not run outside a sandboxed frame", (await view(sample("sample.docx"), "https://weiting-tw.github.io")).said.length === 0);

// --- Word
let v = await view(sample("sample.docx"));
check("docx: shown", v.said.join() === "ready,shown", v.said);
check("docx: title and headings", v.$("h1.title")?.textContent === "企劃書" && v.$$("h1").some((h) => h.textContent === "第一章 目標"), v.out.innerHTML);
check("docx: bold text", v.$(".b")?.textContent === "粗體");
check("docx: markup in the text stays text", v.text.includes("<script>alert(1)</script>") && !v.$("script"));
check("docx: alignment", v.$$("p").find((p) => p.textContent === "靠右")?.style.textAlign === "right");
const li = v.$$(".li").map((x) => x.textContent);
check("docx: bullets and numbers", li.join() === "•項目甲,1.步驟一,2.步驟二", li);
const cells = v.$$("td");
check("docx: merged cells", cells.find((c) => c.textContent === "橫向合併")?.colSpan === 2 && cells.find((c) => c.textContent === "直向合併")?.rowSpan === 2 && v.$$("tr").length === 3, v.$("table")?.outerHTML);
check("docx: the picture inside is shown at its size", v.blobs.length === 1 && v.blobs[0].type === "image/png" && v.$("img")?.style.width === "96px", v.$(".pic")?.outerHTML);

// --- PowerPoint
v = await view(sample("sample.pptx"));
const slides = v.$$(".slide");
check("pptx: one card per slide, numbered", v.said.join() === "ready,shown" && slides.length === 3 && slides[1].textContent.startsWith("第 2 頁，共 3 頁"), v.said + v.text);
check("pptx: title and subtitle", slides[0].querySelector("h2")?.textContent === "季度報告" && slides[0].querySelector("h3")?.textContent === "2026 第四季", slides[0].innerHTML);
check("pptx: read from top to bottom", /重點.*第一點.*細項.*最下面的字/.test(slides[1].textContent), slides[1].textContent);
check("pptx: bullets", slides[1].querySelectorAll(".li").length === 2);
check("pptx: table and picture", slides[2].querySelector("td")?.colSpan === 2 && slides[2].querySelectorAll("td").length === 3 && !!slides[2].querySelector("img"), slides[2].innerHTML);

// --- Excel
v = await view(sample("sample.xlsx"));
const tabs = v.$$("button");
check("xlsx: a tab per visible sheet", v.said.join() === "ready,shown" && tabs.map((t) => t.textContent).join() === "銷售,第二張,很長", v.said + tabs.map((t) => t.textContent));
const row = (n) => [...v.$$("tr")].find((r) => r.querySelector("th")?.textContent === String(n));
const vals = (n) => [...row(n).querySelectorAll("td")].map((t) => t.textContent);
check("xlsx: numbers, money, dates and percent as Excel shows them", vals(2).join("|") === "=危險<img src=x>|1234|NT$1,234.50|2026/12/22|25.6%", vals(2).join("|"));
check("xlsx: date with time, and time alone", vals(3).slice(1, 3).join("|") === "2026/01/02 03:04|09:05:00", vals(3).join("|"));
check("xlsx: markup in a cell stays text", !v.$("img"));
check("xlsx: merged cells", row(5).querySelector("td").colSpan === 3, row(5).outerHTML);
check("xlsx: a formula without a saved result shows the formula", vals(7).includes("=SUM(B2:B3)"), vals(7));
tabs[1].click(); await new Promise((r) => setTimeout(r, 100));
check("xlsx: another sheet opens", v.text.includes("第二張的內容") && tabs[1].getAttribute("aria-pressed") === "true" && !v.text.includes("NT$"), v.text);
tabs[2].click(); await new Promise((r) => setTimeout(r, 200));
check("xlsx: a long sheet stops at 500 rows and says so", v.$$("tr").length === 501 && v.text.includes("只顯示前 500 列"), v.$$("tr").length);

// --- hostile and broken files
function zip(parts, tweak = () => {}) {
  const locals = [], central = [];
  let at = 0;
  for (const [name, body] of Object.entries(parts)) {
    const n = Buffer.from(name), raw = Buffer.isBuffer(body?.deflated) ? body.deflated : zlib.deflateRawSync(Buffer.from(body));
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50); h.writeUInt16LE(8, 8); h.writeUInt32LE(raw.length, 18); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50); c.writeUInt16LE(8, 10); c.writeUInt32LE(raw.length, 20); c.writeUInt32LE(100, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    tweak(name, h, c);
    locals.push(h, n, raw); central.push(c, n); at += 30 + n.length + raw.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22), k = Object.keys(parts).length;
  e.writeUInt32LE(0x06054b50); e.writeUInt16LE(k, 8); e.writeUInt16LE(k, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, cd, e]);
}
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const rel = (id, type, target, more = "") => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}" ${more}/>`;
const rels = (...r) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${r.join("")}</Relationships>`;
const doc = (body, more = {}, pre = "") => ({ "_rels/.rels": rels(rel("r1", "officeDocument", "word/document.xml")),
  "word/document.xml": `${pre}<w:document xmlns:w="${W}" xmlns:a="${A}" xmlns:r="${REL}"><w:body>${body}</w:body></w:document>`, ...more });
const para = (t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`, blip = (a) => `<w:p><w:r><w:drawing><a:blip ${a}/></w:drawing></w:r></w:p>`;

v = await view(zip(doc(para("好") + blip('r:link="p1"') + blip('r:embed="p2"') + blip('r:embed="p3"') + blip('r:embed="p4"'), {
  "word/_rels/document.xml.rels": rels(rel("p1", "image", "https://tracker.example/a.png", 'TargetMode="External"'), rel("p2", "image", "https://tracker.example/b.png", 'TargetMode="External"'),
    rel("p3", "image", "media/x.svg"), rel("p4", "image", "media/huge.png")),
  "word/media/x.svg": '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
  "word/media/huge.png": Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1"), Buffer.from([0, 1, 0, 0, 0, 1, 0, 0, 8, 2, 0, 0, 0])]) })));
check("a linked picture is not loaded, and says so", v.said.join() === "ready,shown" && !v.$("img") && (v.text.match(/外部連結的圖片/g) ?? []).length === 2 && !v.out.innerHTML.includes("tracker"), v.said + v.out.innerHTML);
check("an SVG or a picture of 65536 x 65536 is not drawn", v.blobs.length === 0 && (v.text.match(/格式不能預覽/g) ?? []).length === 2, v.text);

v = await view(zip(doc(para("留下") + `<w:p><w:del><w:r><w:t>刪掉</w:t></w:r></w:del><w:ins><w:r><w:t>新增</w:t></w:r></w:ins><w:r><w:rPr><w:vanish/></w:rPr><w:t>隱藏</w:t></w:r></w:p>`)));
check("deleted and hidden text stays out, added text is in", v.text.includes("新增") && !/刪掉|隱藏/.test(v.text), v.text);

// 1 GB of spaces in about 1 MB: must stop early.
const spaces = Buffer.alloc(64 << 20, 32), def = zlib.createDeflateRaw(), out = [];
def.on("data", (c) => out.push(c));
for (let i = 0; i < 16; i++) await new Promise((r) => def.write(spaces, r));
await new Promise((r) => { def.on("end", r); def.end(); });
const bomb = { deflated: Buffer.concat(out) };
let t0 = Date.now();
v = await view(zip({ ...doc(""), "word/document.xml": bomb }));
check("a zip bomb is stopped early", v.said.join() === "ready,error:big" && Date.now() - t0 < 3000 && v.said.grew < 250e6, `${v.said} ${Date.now() - t0} ms, +${v.said.grew >> 20} MB`);
v = await view(zip(doc(para("字") + blip('r:embed="p1"'), { "word/_rels/document.xml.rels": rels(rel("p1", "image", "media/a.png")), "word/media/a.png": bomb })));
check("a picture that is a bomb is left out, the text still shows", v.said.join() === "ready,shown" && v.text.includes("字") && v.text.includes("這張圖太大"), v.said + v.text);
v = await view(zip(doc(para("x"), {}, '<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa">]>')));
check("XML that brings its own entities is refused", v.said.join() === "ready,error:invalid", v.said);
v = await view(zip(doc(para("行").repeat(40000))));
check("a very long document shows its start and says so", v.said.join() === "ready,shown" && v.text.includes("只顯示前面一部分") && v.$$("p").length < 31000, `${v.said} ${v.$$("p").length}`);
v = await view(zip(doc(`${"<w:sdt><w:sdtContent>".repeat(20000)}${"</w:sdtContent></w:sdt>".repeat(20000)}`)));
check("absurdly nested XML ends in an error or an empty page, not a hang", v.said.length === 2, v.said);
v = await view(Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(600)]));
check("a file with a password (or an old .doc) is named as such", v.said.join() === "ready,error:old", v.said);
for (const [what, b] of [["random bytes", crypto.randomBytes(5000)], ["an empty file", Buffer.alloc(0)], ["a plain zip", zip({ "a.txt": "x" })],
  ["a cut file", sample("sample.docx").subarray(0, 9000)], ["a part outside the file", zip(doc(para("x")), (n, h, c) => c.writeUInt32LE(0x7fffffff, 42))]]) {
  v = await view(b);
  check(`${what}: an error, nothing shown`, v.said.join() === "ready,error:invalid" && !v.text, `${v.said} ${v.text}`);
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
