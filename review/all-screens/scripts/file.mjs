// Files (attaching, on messages, the viewer) and searching.
import { deflateRawSync } from "node:zlib";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { x, scene, snap, phone, desk, done, count, OUT } from "./base.mjs";
const { FILES, pick, enter, until } = x, WS = "ws1", CH = "c-general", iso = (ago = 0) => new Date(Date.now() - ago * 1000).toISOString();

const T = x.zhHant.text;
// ---- the files ----
const add = (name, mime, body) => { FILES[name] = { name, mime, body: Buffer.from(body) }; };
const OFFICE = "application/octet-stream";
function zip(parts) {
  const locals = [], central = []; let at = 0;
  for (const [name, body] of Object.entries(parts)) {
    const n = Buffer.from(name), raw = deflateRawSync(Buffer.from(body)), h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50); h.writeUInt16LE(8, 8); h.writeUInt32LE(raw.length, 18); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50); c.writeUInt16LE(8, 10); c.writeUInt32LE(raw.length, 20); c.writeUInt32LE(100, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    locals.push(h, n, raw); central.push(c, n); at += 30 + n.length + raw.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22), k = Object.keys(parts).length;
  e.writeUInt32LE(0x06054b50); e.writeUInt16LE(k, 8); e.writeUInt16LE(k, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, cd, e]);
}
const NS = "http://schemas.openxmlformats.org/", REL = `${NS}officeDocument/2006/relationships`, R = `xmlns:r="${REL}"`, A = `xmlns:a="${NS}drawingml/2006/main"`;
const rel = (id, type, target, more = "") => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}" ${more}/>`;
const rels = (...r) => `<Relationships xmlns="${NS}package/2006/relationships">${r.join("")}</Relationships>`;
const main = (path) => ({ "_rels/.rels": rels(rel("r1", "officeDocument", path)) });
const para = (t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`, drawn = (inside) => `<w:p><w:r><w:drawing>${inside}</w:drawing></w:r></w:p>`;
const docx = (body, more = {}) => zip({ ...main("word/document.xml"), "word/document.xml": `<w:document xmlns:w="${NS}wordprocessingml/2006/main" xmlns:c="${NS}drawingml/2006/chart" xmlns:dgm="${NS}drawingml/2006/diagram" ${A} ${R}><w:body>${body}</w:body></w:document>`, ...more });
add("parts.docx", OFFICE, docx(para("下面這些不會顯示：") + drawn('<a:blip r:link="p1"/>') + drawn('<a:blip r:embed="p2"/>') + drawn('<a:blip r:embed="p3"/>') + drawn('<a:blip r:embed="p4"/>') + drawn("<c:chart/>") + drawn("<dgm:relIds/>") + "<w:p><w:r><w:object/></w:r></w:p><w:altChunk/>", {
  "word/_rels/document.xml.rels": rels(rel("p1", "image", "https://example.com/a.png", 'TargetMode="External"'), rel("p2", "image", "media/x.svg"), rel("p3", "image", "media/none.png"), rel("p4", "image", "media/bad.png")),
  "word/media/x.svg": "<svg/>", "word/media/bad.png": Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1"), Buffer.from([0, 0, 0, 9, 0, 0, 0, 9, 8, 2, 0, 0, 0])]) }));
const slide = (words, more = "", tree = "") => `<p:sld xmlns:p="${NS}presentationml/2006/main" xmlns:c="${NS}drawingml/2006/chart" ${A} ${R} ${more}><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${words}</a:t></a:r></a:p></p:txBody></p:sp>${tree}</p:spTree></p:cSld></p:sld>`;
const frame = (inside) => `<p:graphicFrame><a:graphic><a:graphicData>${inside}</a:graphicData></a:graphic></p:graphicFrame>`;
const pptx = (...slides) => zip({ ...main("ppt/presentation.xml"), "ppt/presentation.xml": `<p:presentation xmlns:p="${NS}presentationml/2006/main" ${R}><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="s${i}"/>`).join("")}</p:sldIdLst></p:presentation>`,
  "ppt/_rels/presentation.xml.rels": rels(...slides.map((_, i) => rel(`s${i}`, "slide", `slides/slide${i}.xml`))), ...Object.fromEntries(slides.map((s, i) => [`ppt/slides/slide${i}.xml`, s]).filter(([, s]) => s)) });
add("parts.pptx", OFFICE, pptx(slide("開場"), slide("備用的一頁", 'show="0"'), slide("數字", "", frame("<c:chart/>") + frame("<p:oleObj/>")), null)); add("none.pptx", OFFICE, pptx());
const col = (n) => (n > 26 ? String.fromCharCode(64 + Math.floor((n - 1) / 26)) : "") + String.fromCharCode(65 + (n - 1) % 26);
const sheet = (rows, cols, more = "") => `<worksheet xmlns="${NS}spreadsheetml/2006/main" ${R}><sheetData>${Array.from({ length: rows }, (_, r) => `<row r="${r + 1}">${Array.from({ length: cols }, (_, c) => `<c r="${col(c + 1)}${r + 1}"><v>${r + c}</v></c>`).join("")}</row>`).join("")}</sheetData>${more}</worksheet>`;
const sheets = { 小表: sheet(3, 3, '<drawing r:id="d1"/>'), 空的: sheet(0, 0), 圖表: null, 壞的: "<oops", 很寬: sheet(3, 70), 很長: sheet(600, 3), 又寬又長: sheet(600, 70) };
add("parts.xlsx", OFFICE, zip({ ...main("xl/workbook.xml"), "xl/workbook.xml": `<workbook xmlns="${NS}spreadsheetml/2006/main" ${R}><sheets>${Object.keys(sheets).map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="s${i}"/>`).join("")}</sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": rels(...Object.values(sheets).map((s, i) => rel(`s${i}`, s === null ? "chartsheet" : "worksheet", `sheets/s${i}.xml`))), ...Object.fromEntries(Object.values(sheets).map((s, i) => [`xl/sheets/s${i}.xml`, s ?? "<chartsheet/>"])) }));
add("old.docx", OFFICE, Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(600)])); add("broken.docx", OFFICE, "x".repeat(900)); add("huge.docx", OFFICE, docx(para("行").repeat(40000)));
add("big.docx", OFFICE, zip({ ...main("word/document.xml"), "word/document.xml": Buffer.alloc(14 << 20, 32) }));
add("locked.pdf", "application/pdf", Buffer.from(x.pdf().toString("latin1").replace(/trailer\s*<</, (s) => `${s}/ID[<${"ab".repeat(16)}><${"ab".repeat(16)}>]/Encrypt<</Filter/Standard/V 1/R 2/P -4/O<${"11".repeat(32)}>/U<${"22".repeat(32)}>>>`), "latin1")); add("broken.pdf", "application/pdf", "not a pdf");
add("long.txt", "text/plain", "這一行會重複很多次。\n".repeat(20000)); add("strange.txt", "text/plain", Buffer.from([65, 0, 1, 2, 0, 66]));
add("trip.heic", "image/heic", "heic"); add("clip.mov", "video/quicktime", "nothing a browser plays"); add("song.flac", "audio/flac", "nothing a browser plays"); add("photos.zip", OFFICE, "PK"); add("hall.png", "image/png", x.png(640, 400)); add("empty.txt", "text/plain", "");

const said = (id, body, files, more = {}) => ({ id, workspace_id: WS, channel_id: CH, type: "text", hop: 1, sender_kind: "agent", sender_agent_id: "a1", body, created_at: iso(300 - Number(id.slice(1))),
  attachments: files.map((name) => ({ path: `ws1/c/${name}`, name, mime: FILES[name]?.mime ?? "x/y", size: FILES[name]?.body.length ?? 2048 })), ...more });
const only = (b, ...messages) => { b.p.tables.messages = messages; };
/** The words inside a preview are in a frame of their own, where snap() does not look: added to the notes of the picture. */
async function framed(b, name, how) {
  await snap(b, name, how);
  const file = join(OUT, "meta", `${name}.json`), meta = JSON.parse(readFileSync(file)), f = await (await b.$("#viewer-body iframe").elementHandle()).contentFrame();
  const words = (await f.locator("body").innerText()).split("\n").map((s) => s.trim()).filter(Boolean).filter((_, i, all) => i < 60 || i > all.length - 10).filter((s) => s.length < 400 && !/^[\d\sA-Z]+$/.test(s)), text = words.join("\n");
  const keys = Object.entries(x.zhHant.text).filter(([k, v]) => /^(office|pdf)\./.test(k) && typeof v === "string" && k !== "office.missing" && new RegExp(v.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\w+\}/g, ".{0,40}")).test(text)).map(([k]) => k);
  meta.words.push(...words); meta.keys = [...new Set([...meta.keys, ...keys])]; meta.chars += count(text); writeFileSync(file, `${JSON.stringify(meta, null, 1)}\n`);
}
const show = async (b, name) => { await b.$("#messages .file-main", { hasText: name }).click(); await b.$("#viewer").waitFor(); };
const inFrame = async (b, name) => { await show(b, name); await b.$("#viewer-body .center-note").waitFor({ state: "detached" }); return (await b.$("#viewer-body iframe").elementHandle()).contentFrame(); };
const noted = (b, text) => b.$("#viewer-body .center-note", { hasText: text }).waitFor();

// ---- attaching ----
const PLUS = "點訊息框左邊的迴紋針", program = { name: "setup.exe", mimeType: OFFICE, buffer: Buffer.from("MZ") };
const attached = async (b, ...files) => { await enter(b); await b.$("#attach-input").setInputFiles(files); };
const toast = (b, text) => b.$("#toast", { hasText: text }).waitFor();
await scene("attach list", phone(), async (b) => {
  await attached(b, ...pick("photo.png", "film.webm", "tone.wav", "paper.pdf", "a.docx", "notes.txt")); await b.$("#attach-list .tile").nth(5).waitFor(); await x.loaded(b.$("#attach-list img"));
  await snap(b, "file-01-attached", { title: "選好的附件排在訊息框上面", how: `${PLUS} › 選幾個檔案` });
  await x.holdUndo(b.page); await b.$("#attach-list .x").first().click(); await b.$("#undo").waitFor();
  await snap(b, "file-02-removed-undo", { title: "移除附件後可以復原", how: "附件的右上角點 ×" });
  await b.$("#attach-list .x").first().click(); await b.$("#undo-said", { hasText: "2" }).waitFor();
  await snap(b, "file-03-removed-many", { title: "移除了好幾個附件", how: "連續點幾個附件的 ×" });
  await b.$("#attach-input").setInputFiles(Array.from({ length: 6 }, (_, i) => ({ ...pick("notes.txt")[0], name: `notes-${i}.txt` }))); await b.$("#attach-list .tile").nth(9).waitFor();
  await b.$("#undo-btn").click(); await toast(b, "沒放回");
  await snap(b, "file-04-undo-too-many", { title: "復原時附件已滿 10 個", how: "移除附件 › 再加到 10 個 › 點「復原」" });
});
const refused = (name, files, text, title, how) => scene(`refused ${name}`, phone(), async (b) => { await attached(b, ...files); await toast(b, text); await snap(b, name, { title, how }); });
await refused("file-05-program", [program], "執行檔", "不能傳執行檔", `${PLUS} › 選一個 .exe 檔`);
await refused("file-06-refused-together", [program, { name: "photo-big.png", mimeType: "image/png", buffer: Buffer.alloc((10 << 20) + 1) }, { name: "empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) }, ...Array.from({ length: 11 }, (_, i) => ({ ...pick("notes.txt")[0], name: `notes-${i}.txt` }))], "太大", "一次選的檔案裡有幾個不能傳：執行檔、太大、空的、超過 10 個", `${PLUS} › 一次選很多檔案`);
await scene("folder", desk(), async (b) => {
  await enter(b);
  await b.page.evaluate(() => {
    window.files = new DataTransfer(); window.files.items.add(new File(["a"], "plan.txt", { type: "text/plain" }));
    const at = document.getElementById("messages"); for (const kind of ["dragenter", "dragover"]) at.dispatchEvent(new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer: window.files }));
  });
  await b.$("#drop-note").waitFor(); await snap(b, "file-07-drop-desk", { title: "把檔案拖進來", how: "電腦上，把檔案從資料夾拖到對話上面（先不放開）" });
});
await scene("dropped folder", phone(), async (b) => { // a folder has no File of its own in a script: what the browser says of one is played
  await enter(b);
  await b.page.evaluate(() => { const e = new Event("paste", { bubbles: true, cancelable: true }); Object.defineProperty(e, "clipboardData", { value: { items: [{ kind: "file", webkitGetAsEntry: () => ({ isDirectory: true, name: "旅行照片" }), getAsFile: () => null }], files: [], getData: () => "" } }); document.getElementById("body").dispatchEvent(e); });
  await toast(b, "資料夾"); await snap(b, "file-08-folder", { title: "不能附加資料夾", how: "把一個資料夾貼上或拖進訊息框" });
});
await scene("paste", phone(), async (b) => { 
  await b.page.addInitScript(() => { window.clip = async () => []; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { read: () => window.clip() } }); });
  await enter(b);
  await b.$("#paste-btn").click(); await toast(b, "沒有圖片"); await snap(b, "file-09-paste-none", { title: "剪貼簿裡沒有圖片", how: "手機上，點訊息框旁邊的貼上圖示" });
  await b.page.evaluate(() => { window.clip = async () => { throw new Error("denied"); }; });
  await b.$("#paste-btn").click(); await toast(b, "讀不到"); await snap(b, "file-10-paste-failed", { title: "讀不到剪貼簿", how: "手機上，點貼上圖示 › 不允許貼上" });
});
const down = (p, req) => req.method() === "PUT" && req.url().includes("/storage/") ? [500, { message: "upload did not finish" }] : x.answer(p, req);
await scene("upload failed", phone({ answers: down }), async (b) => {
  only(b, said("m1", "把照片傳上來吧", [])); await enter(b);
  await b.$("#attach-input").setInputFiles(pick("photo.png")); await b.$("#body").fill("這是昨天的照片"); await b.$("#send-btn").click();
  await b.$("#messages", { hasText: "附件沒有上傳完成" }).waitFor(); await b.$("#toast").waitFor({ state: "hidden" }); await snap(b, "file-12-upload-failed", { title: "附件沒有上傳完成", how: "送出附件時網路斷了", tall: true });
});
await scene("uploading", phone(), async (b) => {
  only(b, said("m1", "把照片傳上來吧", [])); await enter(b); await b.page.route(/\/upload\/sign\//, () => {});
  await b.$("#attach-input").setInputFiles(pick("photo.png", "paper.pdf")); await b.$("#body").fill("昨天的照片和行程"); await b.$("#send-btn").click();
  await b.$("#messages", { hasText: "1" }).waitFor(); await until(() => b.p.calls.some((r) => r.url().endsWith("/owner/attachments"))); await snap(b, "file-11-uploading", { title: "附件上傳中", how: "選附件 › 點送出", tall: true });
});
await scene("upload back", phone({ answers: down }), async (b) => { // what did not go out comes back beside new files
  for (let i = 0; i < 12; i++) add(`notes-${i}.txt`, "text/plain", "筆記");
  const notes = (from, n) => Array.from({ length: n }, (_, i) => ({ ...pick("notes.txt")[0], name: `notes-${from + i}.txt` }));
  only(b, said("m1", "把筆記傳上來吧", [])); await enter(b); await b.$("#attach-input").setInputFiles(notes(0, 6)); await b.$("#send-btn").click();
  await b.$("#messages", { hasText: "附件沒有上傳完成" }).waitFor(); await b.$("#attach-input").setInputFiles(notes(6, 6)); await b.$("#attach-list .tile").nth(5).waitFor();
  await b.$("#messages button", { hasText: T["out.back"] }).click(); await toast(b, "請先移除"); await snap(b, "file-13-over-ten", { title: "放回來之後附件超過 10 個", how: "附件沒送成功 › 又選了別的附件 › 點「放回輸入框」" });
});

// ---- on messages ----
await scene("messages kinds", phone(), async (b) => {
  only(b, said("m1", "照片", ["photo.png", "second.png"]), said("m2", "影片和錄音", ["film.webm", "tone.wav"]), said("m3", "文件", ["paper.pdf", "a.docx", "b.xlsx", "c.pptx", "plan.csv", "photos.zip"]));
  await enter(b); await x.loaded(b.$("#messages .photo img").first()); await snap(b, "file-20-in-messages", { title: "訊息裡的各種附件", how: "打開有附件的對話", tall: true });
});
await scene("messages cannot", phone(), async (b) => {
  only(b, said("m1", "這幾個瀏覽器打不開", ["trip.heic", "clip.mov", "song.flac"]), said("m2", "這兩個連結拿不到", ["gone.pdf", "drawing.xyz"], { attachments: [{ path: "ws1/c/gone.pdf", name: "gone.pdf", mime: "application/pdf", size: 2048 }, { path: "ws1/c/drawing.xyz", name: "drawing.xyz", mime: "model/x", size: 2048 }] }));
  b.p.hub["/owner/attachments/urls"] = (q, p) => { const all = x.HUB["/owner/attachments/urls"](q, p); delete all.urls["ws1/c/gone.pdf"]; return all; };
  await enter(b); await b.$("#messages", { hasText: "無法載入" }).waitFor(); await b.$("#messages", { hasText: "播不了這個影片" }).waitFor(); await b.$("#messages", { hasText: "播不了這個音訊" }).waitFor();
  await snap(b, "file-21-cannot-show", { title: "瀏覽器顯示不了、連結拿不到的附件", how: "打開有這些附件的對話", tall: true });
});

// ---- the viewer ----
const view = (name, title, how, walk) => scene(`viewer ${name}`, phone(), async (b) => {
  only(b, said("m1", "檔案在這裡", ["photo.png", "second.png"]), said("m2", "文件", ["paper.pdf", "locked.pdf", "broken.pdf", "a.docx", "b.xlsx", "c.pptx", "parts.docx", "parts.pptx", "none.pptx", "parts.xlsx", "old.docx", "broken.docx", "big.docx", "huge.docx", "plan.csv", "long.txt", "strange.txt"]));
  b.snap = (n = name, more = {}) => snap(b, n, { title, how, ...more }); b.framed = (n = name, more = {}) => framed(b, n, { title, how, ...more }); await enter(b); await walk(b);
});
const OPEN = "點訊息裡的附件";
await view("file-30-photo", "看照片", "點訊息裡的照片", async (b) => { const img = b.$("#messages .photo").first(); await x.loaded(img.locator("img")); await img.click(); await x.loaded(b.$("#viewer .stage img")); await b.snap(); });
await view("file-31-photo-failed", "照片載入失敗", "照片的檔案已經不見了，點訊息裡的照片", async (b) => {
  // The link is over, the new one leads to nothing, and then the hub has none.
  only(b, said("m1", "檔案在這裡", ["photo.png"])); let gone = false, asked = 0;
  b.p.hub["/owner/attachments/urls"] = (q, p) => { const got = x.HUB["/owner/attachments/urls"](q, p); return !gone ? { ...got, expires_in: 1 } : asked++ ? { urls: {} } : { ...got, urls: Object.fromEntries(Object.entries(got.urls).map(([k, v]) => [k, `${v}2`])) }; };
  await enter(b); const img = b.$("#messages .photo").first(); await x.loaded(img.locator("img")); await b.page.route(/token=sample2/, (r) => r.abort());
  await b.page.waitForFunction((t) => Date.now() > t, Date.now() + 1100); gone = true;
  await img.click(); await noted(b, T["viewer.image.failed"]); await b.snap();
});
await view("file-32-pdf", "看 PDF", OPEN, async (b) => { await inFrame(b, "paper.pdf"); await b.framed(); });
await view("file-33-pdf-loading", "PDF 載入中", OPEN, async (b) => { await b.page.route(/pdf-view\.html/, () => {}); await b.page.clock.install(); await show(b, "paper.pdf"); await noted(b, T["viewer.pdf.loading"]); await b.snap(); await b.page.clock.fastForward(16000); await noted(b, T["viewer.pdf.slow"]); await b.snap("file-34-pdf-slow", { title: "PDF 等很久還沒好", how: "打開 PDF 等 15 秒" }); });
await view("file-35-pdf-password", "PDF 有密碼", "點有密碼的 PDF", async (b) => { await show(b, "locked.pdf"); await noted(b, T["viewer.pdf.password"]); await b.snap(); });
await view("file-36-pdf-invalid", "壞掉的 PDF", "點壞掉的 PDF", async (b) => { await show(b, "broken.pdf"); await noted(b, T["viewer.pdf.invalid"]); await b.snap(); });
await view("file-37-docx", "看 Word 文件", OPEN, async (b) => { await inFrame(b, "a.docx"); await b.framed(); });
await view("file-38-docx-missing", "Word 文件裡有不能預覽的東西", OPEN, async (b) => { const f = await inFrame(b, "parts.docx"); await f.getByText(T["office.image.broken"]).waitFor(); await b.page.setViewportSize({ width: 390, height: 1100 }); await b.framed(); });
await view("file-39-docx-long", "很長的 Word 文件只顯示一部分", "點很長的 Word 文件 › 捲到最下面", async (b) => { const f = await inFrame(b, "huge.docx"); await f.getByText(T["office.long"]).scrollIntoViewIfNeeded(); await b.framed(); });
await view("file-40-xlsx", "看 Excel 表格", OPEN, async (b) => { await inFrame(b, "b.xlsx"); await b.framed(); });
for (const [n, name, text, title] of [[41, "小表", "drawing", "工作表裡的圖表不在預覽裡"], [42, "空的", "empty", "空的工作表"], [43, "圖表", "chart", "工作表是圖表"], [44, "壞的", "broken", "工作表顯示不出來"], [45, "又寬又長", "both", "工作表太大只顯示一部分"]])
  await view(`file-${n}-sheet-${text}`, title, "點 Excel 檔 › 點上面的工作表名稱", async (b) => {
    const f = await inFrame(b, "parts.xlsx"); await f.getByRole("button", { name, exact: true }).click();
    const says = f.getByText(T[`office.sheet.${text}`].split("{")[0]); await says.waitFor(); await says.scrollIntoViewIfNeeded(); await b.framed();
  });
await view("file-46-pptx", "看簡報", OPEN, async (b) => { await inFrame(b, "c.pptx"); await b.framed(); });
await view("file-47-pptx-missing", "簡報裡有隱藏、讀不出來的頁", OPEN, async (b) => { await inFrame(b, "parts.pptx"); await b.page.setViewportSize({ width: 390, height: 1000 }); await b.framed(); });
await view("file-48-pptx-none", "沒有投影片的簡報", OPEN, async (b) => { await inFrame(b, "none.pptx"); await b.framed(); });
for (const [n, file, code, title] of [[49, "old.docx", "old", "有密碼或舊版的 Office 檔"], [50, "broken.docx", "invalid", "壞掉的 Office 檔"], [51, "big.docx", "big", "手機打不開太大的文件"]]) await view(`file-${n}-office-${code}`, title, OPEN, async (b) => { await show(b, file); await noted(b, T[`viewer.office.${code}`]); await b.snap(); });
await view("file-52-table", "看 CSV", OPEN, async (b) => { await show(b, "plan.csv"); await b.$("#viewer-body pre").waitFor(); await b.snap(); });
await view("file-53-text-cut", "很長的文字檔只顯示前面", OPEN, async (b) => { await show(b, "long.txt"); await b.$("#viewer-body .notice").waitFor(); await b.snap(undefined, { tall: false, of: "#viewer-name, #viewer-size, #viewer-download, #viewer-body .notice" }); });
await view("file-54-not-text", "內容不是文字", OPEN, async (b) => { await show(b, "strange.txt"); await noted(b, T["viewer.nottext"]); await b.snap(); });
await view("file-55-failed", "預覽載入失敗", "網路斷了，點訊息裡的附件", async (b) => { await b.page.route(/\/object\/sign\/.*plan\.csv/, (r) => r.abort()); await show(b, "plan.csv"); await noted(b, T["viewer.failed"]); await b.snap(); });
await scene("viewer picked", phone(), async (b) => {
  await attached(b, ...pick("clip.mov", "film.webm", "tone.wav")); const open = (name) => b.$(`#attach-list .tile[title="${name}"] .open`).click();
  await open("clip.mov"); await noted(b, T["viewer.cannot"]); await snap(b, "file-56-cannot-preview", { title: "選好的附件不能預覽", how: `${PLUS} › 選影片 › 點那個附件` });
  await b.$("#viewer-close").click(); await open("film.webm"); await b.$("#viewer-body video").waitFor(); await x.plays(b.$("#viewer-body video")); await snap(b, "file-57-video", { title: "送出前先看影片", how: `${PLUS} › 選影片 › 點那個附件` });
  await b.$("#viewer-close").click(); await open("tone.wav"); await b.$("#viewer-body audio").waitFor(); await x.plays(b.$("#viewer-body audio")); await snap(b, "file-58-audio", { title: "送出前先聽錄音", how: `${PLUS} › 選錄音 › 點那個附件` });
});
await scene("viewer gone", phone(), async (b) => { // the file was moved away after it was picked
  const file = join(mkdtempSync(join(tmpdir(), "botdle-")), "plan.txt"); writeFileSync(file, "早上去科博館"); await enter(b); await b.$("#attach-input").setInputFiles(file); await b.$("#attach-list .tile").waitFor(); rmSync(file);
  await b.$("#attach-list .open").click(); await noted(b, T["viewer.unreadable"]); await snap(b, "file-60-unreadable", { title: "選好的檔案讀不出來", how: `${PLUS} › 選檔案 › 在電腦上刪掉那個檔案 › 點附件` });
});
await scene("viewer beside", desk({ viewport: { width: 1440, height: 900 } }), async (b) => { only(b, said("m1", "企劃書在這裡", ["a.docx"])); await enter(b); await inFrame(b, "a.docx"); await framed(b, "file-59-beside-desk", { title: "電腦上，檔案開在對話右邊", how: OPEN }); });

// ---- searching ----
const SEARCH = "點右上的放大鏡", hits = (b, n) => { b.p.rpc.search_messages = Array.from({ length: n }, (_, i) => ({ ...b.p.tables.messages[0], id: `h${i}`, body: `行程第 ${i + 1} 版排好了，早上先去科博館`, created_at: iso(300 + i * 60) })); };
const search = async (b) => { x.busy(b.p); await enter(b); await b.$("#search-open").click(); await b.$("#search-jumps .hit").first().waitFor(); };
const type = (b, text) => b.$("#search-text").fill(text);
await scene("search phone", phone(), async (b) => {
  await search(b); await snap(b, "search-01-open", { title: "打開搜尋", how: SEARCH });
  hits(b, 3); await type(b, "行程"); await b.$("#search-results .hit").nth(2).waitFor(); await snap(b, "search-02-results", { title: "找到訊息", how: `${SEARCH} › 打「行程」` });
  b.p.rpc.search_messages = b.p.rpc.search_messages.slice(0, 1).map((m) => ({ ...m, body: "行程移到另一個頻道了" })); await type(b, "頻道"); await b.$("#search-jumps .hit").first().waitFor(); await b.$("#search-results .hit").first().waitFor(); await snap(b, "search-03-actions", { title: "找功能", how: `${SEARCH} › 打「頻道」` });
  await b.$("#search-here").click(); await type(b, ""); await b.$("#search-none", { hasText: "輸入要找的字" }).waitFor(); await snap(b, "search-05-here", { title: "只找這個頻道，還沒打字", how: `${SEARCH} › 只找 #general` });
  b.p.rpc.search_messages = []; await type(b, "沒有這個"); await b.$("#search-none button").waitFor(); await snap(b, "search-06-here-none", { title: "在這個頻道找不到", how: `${SEARCH} › 只找 #general › 打找不到的字` });
  await b.$("#search-none button").click(); await b.$("#search-none", { hasText: "找不到「" }).waitFor(); await snap(b, "search-07-none", { title: "全部頻道都找不到", how: `${SEARCH} › 打找不到的字` });
});
await scene("search more", phone(), async (b) => { await search(b); hits(b, 51); await type(b, "行程"); await b.$("#search-results .hit").nth(49).waitFor(); await snap(b, "search-04-too-many", { title: "找到太多", how: `${SEARCH} › 打很常見的字`, tall: false }); });
await scene("search failed", phone(), async (b) => {
  await search(b); b.p.rpc.search_messages = () => [500, { message: "failed to fetch" }]; await type(b, "行程"); await b.$("#search-results", { hasText: "搜尋失敗" }).waitFor(); await snap(b, "search-09-failed", { title: "搜尋失敗", how: "網路斷了的時候搜尋" });
});
await scene("search busy", phone(), async (b) => { await search(b); await b.page.route(/rpc\/search_messages/, () => {}); await type(b, "行程"); await b.$("#search-results", { hasText: "正在找" }).waitFor(); await snap(b, "search-08-busy", { title: "正在找", how: `${SEARCH} › 打字的當下` }); });
await scene("search locked", phone(), async (b) => {
  x.lockable(b.p); x.busy(b.p); b.p.tables.channels.push({ ...b.p.tables.channels[0], id: "c-locked", name: "secret-trip", e2e: true });
  await enter(b); await b.$("#search-open").click(); await b.$("#search-seen").waitFor(); await snap(b, "search-10-locked-all", { title: "有 🔒 頻道時的搜尋", how: SEARCH });
  b.p.rpc.search_messages = []; await type(b, "trip"); await b.$("#search-results", { hasText: "只找得到" }).waitFor(); await snap(b, "search-11-locked-none", { title: "有 🔒 頻道時，沒找到訊息", how: `${SEARCH} › 打「trip」` });
  await b.$("#search-close").click(); await b.$("#menu").click(); await b.$("#channels button", { hasText: "secret-trip" }).first().click(); await b.$("#channel-title", { hasText: "secret-trip" }).waitFor();
  await b.$("#search-open").click(); await b.$("#search-seen", { hasText: "不會送出去" }).waitFor(); await snap(b, "search-12-in-locked", { title: "在 🔒 頻道裡搜尋", how: `打開 🔒 頻道 › ${SEARCH}` });
});
await scene("search wide", desk(), async (b) => { await search(b); hits(b, 3); await type(b, "行程"); await b.$("#search-results .hit").nth(2).waitFor(); await snap(b, "search-13-results-desk", { title: "電腦上的搜尋", how: "按 Ctrl K › 打「行程」" }); });
await done();
