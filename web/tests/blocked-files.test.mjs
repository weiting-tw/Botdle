// Programs can't be sent: the page refuses them before they are uploaded, by the same rule as the database.
// The lists and what doesn't count in a name are read out of supabase/migrations and compared with web/app.js,
// so neither changes without the other. Then web/app.js with a mocked Supabase client, by paperclip, paste and drop.
//   cd web/tests && npm install jsdom@25 && node blocked-files.test.mjs
// WEB_DIR tests another copy of web/.
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
const here = path.dirname(fileURLToPath(import.meta.url)), dir = (process.env.WEB_DIR || path.join(here, "..")) + "/";
const results = [];
const check = (name, ok, detail) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${detail ?? ""}`}`); };
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));

// ---- the rule, as the database has it: the last definition counts ----
const migrations = path.join(here, "../../supabase/migrations");
const sql = fs.readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort().map((f) => fs.readFileSync(path.join(migrations, f), "utf8")).join("\n");
const bodyOf = (name) => [...sql.matchAll(new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+private\\.${name}\\s*\\([^$]*\\$(\\w*)\\$([\\s\\S]*?)\\$\\1\\$`, "gi"))].at(-1)[2].replace(/--.*$/gm, "").replace(/\s+/g, " ").trim();
const listOf = (name) => [...bodyOf(name).split(/ in \(/).at(-1).matchAll(/'([^']*)'/g)].map((m) => m[1]);
const programs = listOf("attachment_blocked"), types = listOf("attachment_type_blocked");
const [, hidden, atEnd] = /^select coalesce\(lower\(substring\(rtrim\( regexp_replace\(p_name, '(\[[^']+\])', '', 'g'\), E'([^']+)' \) from '\\\.\(\[\^\.\]\+\)\$'\)\), ''\);$/.exec(bodyOf("attachment_ext")) ?? [];
check("the database's way to read an extension is the one this test knows", hidden && atEnd, bodyOf("attachment_ext"));
const points = (s) => s.replace(/\\U([0-9a-f]{8})/g, (_, x) => `\\u{${parseInt(x, 16).toString(16)}}`);
const isHidden = new RegExp(`^${points(hidden ?? "[]")}$`, "u"), isEnd = new RegExp(`^[${points(atEnd ?? "")}]$`, "u");

// ---- the page ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-blocked-"));
const w = new JSDOM(fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, ""), { url: "http://localhost:3000/", pretendToBeVisual: true, virtualConsole: new VirtualConsole() }).window;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "Element", "HTMLElement", "Event", "DOMParser"]) globalThis[k] = w[k];
globalThis.window = w;
globalThis.addEventListener = w.addEventListener.bind(w);
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "Win32", languages: ["zh-TW"], language: "zh-TW" } });
w.HTMLDialogElement.prototype.showModal = w.HTMLDialogElement.prototype.show = function () { this.open = true; };
w.HTMLDialogElement.prototype.close = function () { this.open = false; };
const WS = "ws1", U = "u1", at = new Date().toISOString();
const old = { path: "ws1/ch1/old", name: "old-setup.exe", mime: "application/octet-stream", size: 2048 };
const oldText = { path: "ws1/ch1/bat", name: "start.bat", mime: "text/plain", size: 20 };
const T = {
  channels: [{ id: "ch1", name: "general", workspace_id: WS, hop_limit: 10 }], workspace_members: [{ workspace_id: WS, user_id: U, role: "owner" }],
  messages: [{ id: "m1", workspace_id: WS, channel_id: "ch1", sender_kind: "human", sender_user_id: U, type: "text", body: "from before", created_at: at, hop: 0, meta: {}, attachments: [old, oldText] }],
};
const from = (t) => {
  const q = { then: (ok, no) => Promise.resolve({ data: structuredClone(T[t] ?? []), error: null }).then(ok, no) };
  for (const m of ["select", "gte", "is", "gt", "lte", "in", "eq", "limit", "order", "insert"]) q[m] = () => q;
  return q;
};
let authCb; const asked = [];
globalThis.__mock = { createClient: () => ({ from, rpc: async () => ({ data: [], error: null }), auth: { onAuthStateChange: (cb) => { authCb = cb; }, signOut: async () => ({ error: null }) },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; }, removeChannel: () => {}, storage: { from: () => ({}) } }) };
const SIGNED = "https://x.supabase.co/storage/v1/object/sign/attachments/";
globalThis.fetch = async (url) => {
  asked.push(url);
  return { ok: true, status: 200, json: async () => url.endsWith("/urls") ? { urls: { [old.path]: `${SIGNED}old?token=t`, [oldText.path]: `${SIGNED}bat?token=t` }, expires_in: 3600 } : { workspace: { id: WS, name: "W", owner_id: U } } };
};
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "faces.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
fs.writeFileSync(path.join(tmp, "app.mjs"), `${fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "/api";')
  .replace("setInterval(", "(() => {})(")}\nexport { BLOCKED_EXT, BLOCKED_TYPE, extOf };`);
localStorage.setItem("botdle.lang", "zh-Hant");
const page = await import(path.join(tmp, "app.mjs"));
const { setLang } = await import(path.join(tmp, "i18n.js"));
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.com" } });
await wait(400);

// ---- the page and the database have the same rule ----
const differ = (a, b) => [...a].filter((x) => !new Set(b).has(x)).join(" ");
check("the page refuses the extensions the database does", programs.length > 30 && !differ(programs, page.BLOCKED_EXT) && !differ(page.BLOCKED_EXT, programs), `only the database: ${differ(programs, page.BLOCKED_EXT)} / only the page: ${differ(page.BLOCKED_EXT, programs)}`);
check("and the types", types.length > 30 && !differ(types, page.BLOCKED_TYPE) && !differ(page.BLOCKED_TYPE, types), `only the database: ${differ(types, page.BLOCKED_TYPE)} / only the page: ${differ(page.BLOCKED_TYPE, types)}`);
const off = [];
for (let c = 1; c <= 0x10ffff; c++) {
  if (c >= 0xd800 && c <= 0xdfff) continue; // not characters
  const x = String.fromCodePoint(c), unseen = isHidden.test(x);
  if ((page.extOf(`a.e${x}xe`) === "exe") !== unseen || (page.extOf(`a.exe${x}`) === "exe") !== (unseen || isEnd.test(x))) off.push(c.toString(16));
}
check("and the same characters don't count in a name, or at its end", !off.length, `${off.length}: ${off.slice(0, 20).join(" ")}`);

// ---- by paperclip, paste and drop ----
const $ = (id) => w.document.getElementById(id);
const file = (name, type = "", size = 3) => new File(["a".repeat(size)], name, { type });
const carry = (event, key, files) => {
  Object.defineProperty(event, key, { value: { files, types: ["Files"], getData: () => "", items: files.map((f) => ({ kind: "file", type: f.type, getAsFile: () => f, webkitGetAsEntry: () => ({ isDirectory: false, name: f.name }) })) } });
  return event;
};
const routes = {
  paperclip: (files) => { Object.defineProperty($("attach-input"), "files", { configurable: true, value: files }); $("attach-input").dispatchEvent(new Event("change")); },
  paste: (files) => { $("body").focus(); $("body").dispatchEvent(carry(new Event("paste", { bubbles: true, cancelable: true }), "clipboardData", files)); },
  drop: (files) => { $("messages").dispatchEvent(carry(new Event("drop", { bubbles: true, cancelable: true }), "dataTransfer", files)); },
};
const tiles = () => [...w.document.querySelectorAll("#attach-list .tile")].map((n) => n.title);
const told = () => $("toast").hidden ? "" : $("toast").textContent;
const clear = () => { for (let x; (x = w.document.querySelector("#attach-list .x"));) x.click(); $("toast").hidden = true; $("toast").textContent = ""; $("body").value = ""; };
const add = (route, ...files) => { clear(); $("body").value = "打到一半"; routes[route](files); };
const no = (name) => `不能傳程式或安裝檔（${name}）`;
asked.length = 0;

for (const route of Object.keys(routes)) {
  const taken = (names, type) => names.filter((name) => { add(route, file(name, type)); return tiles().length || !told().startsWith("不能傳程式或安裝檔（"); });
  const list = (n) => n.map((x) => JSON.stringify(x)).join(" ");
  let bad = taken(programs.map((x) => `setup.${x}`));
  check(`${route}: every extension of the list is refused`, !bad.length, list(bad));
  bad = taken(programs.map((x) => `Setup.${x.toUpperCase()}`).concat("a.eXe", "a.AppImage"));
  check(`${route}: in capitals too`, !bad.length, list(bad));
  bad = taken(["report.pdf.exe", "photo.jpg.scr", "a.tar.gz.run", ".exe"]);
  check(`${route}: the last extension counts`, !bad.length, list(bad));
  bad = taken(["a.exe.", "a.exe ", "a.exe. . .", "a.exe\u00a0", "a.exe\u3000.", "a.exe\u2003"]);
  check(`${route}: dots and spaces at the end don't help`, !bad.length, list(bad));
  bad = taken(["a.exe\u200b", "a.e\u200dxe", "a.\u2060exe", "a.exe\ufeff.", "photo\u202egpj.exe", "a.ex\u00ade", "a.exe\u{e0041}", "a.exe\ufe0f"]);
  check(`${route}: nor characters that can't be seen or turn the direction`, !bad.length, list(bad));
  bad = types.concat(types.map((x) => x.toUpperCase())).filter((type) => taken(["notes.txt"], type).length);
  check(`${route}: a program's type is refused under any name`, !bad.length, list(bad));

  const fine = ["run.sh", "run.ps1", "a.py", "a.js", "a.zip", "a.7z", "a.tar.gz", "setup.exe.txt", "exe", "my.exe-notes.md", "app.json", "command.txt", "👩‍💻.txt", "👨‍👩‍👧 照片.pdf", "報告.docx", "無副檔名"];
  bad = fine.filter((name) => { add(route, file(name)); return tiles().join() !== name || told(); });
  check(`${route}: other files are attached, without a word`, !bad.length, list(bad));
  bad = ["application/x-sh", "text/x-python", "text/javascript", "application/octet-stream", "application/zip"].filter((type) => { add(route, file("a.zip", type)); return !tiles().length || told(); });
  check(`${route}: so are the types of source and archives`, !bad.length, list(bad));

  add(route, file("a.pdf"), file("setup.exe"), file("b.zip"), file("b.txt"));
  check(`${route}: one of several is refused, the others are attached`, tiles().join() === "a.pdf,b.zip,b.txt" && told() === no("setup.exe"), `${tiles()} / ${told()}`);
  check(`${route}: what was typed stays, and it is not said to be attached`, $("body").value === "打到一半" && $("attach-said").textContent.includes("a.pdf") && !$("attach-said").textContent.includes("setup.exe"), `${$("body").value} / ${$("attach-said").textContent}`);
  add(route, file("a.exe"), file("b.pdf"), file("c.DMG"));
  check(`${route}: two of them are one toast, a line each`, told() === `${no("a.exe")}\n${no("c.DMG")}` && tiles().join() === "b.pdf", told());
}
add("paperclip", file("notes.txt", "application/x-msdownload; charset=binary"));
check("what comes after the type's name doesn't matter", !tiles().length && told() === no("notes.txt"), told());
add("paperclip", file("photo\u202egpj.exe"));
check("the toast shows the name without what turns its direction", told() === no("photogpj.exe"), JSON.stringify(told()));
check("nothing was asked of the hub for any of them", !asked.some((u) => u.endsWith("/owner/attachments")), asked.join());

await setLang("en"); await wait();
add("paperclip", file("setup.exe"), file("a.pdf"));
check("in English", told() === "Programs and installers can't be sent (setup.exe)" && tiles().join() === "a.pdf", told());
check("the paperclip only says what it does: a limit is told when a file meets it", $("attach-btn").title === "Attach files, or paste or drag them in", $("attach-btn").title);
await setLang("zh-Hant"); await wait();
check("in Chinese too", $("attach-btn").title === "附加檔案，也可以直接貼上或拖曳進來", $("attach-btn").title);

// ---- what is on messages already ----
const link = [...w.document.querySelectorAll("#messages a")].find((a) => a.href.startsWith(`${SIGNED}old?`));
check("a program on an old message is still there to download", w.document.querySelector("#messages").textContent.includes("old-setup.exe") && link?.href.includes("download=old-setup.exe"), $("messages").textContent);
check("an old .bat can still be previewed", !!w.document.querySelector(`#messages button.file-main[data-file="${oldText.path}"]`), w.document.querySelector("#messages .attachments")?.innerHTML);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
