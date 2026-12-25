// What the browser tests share (browser.mjs, flows.mjs): the site as GitHub Pages
// serves it, a sample picture, and how a check is written down.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

export const results = [];
export const check = (name, ok, detail) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${typeof detail === "string" ? detail : JSON.stringify(detail) ?? ""}`}`); };
export const until = async (f, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) { const v = await f(); if (v) return v; } return null; };

// ---- the site, as GitHub Pages serves it ----
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
  ".webp": "image/webp", ".ico": "image/x-icon", ".wasm": "application/wasm", ".webmanifest": "application/manifest+json" };
// answer: takes a request before the site does when it returns true.
export const site = { root: fileURLToPath(new URL("..", import.meta.url)), seen: [], missing: [], change: (path, body) => body, answer: () => false };
export const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, "http://x"), path = normalize(decodeURIComponent(pathname)).replace(/\/$/, "/index.html");
  if (site.answer(path, req, res)) return;
  site.seen.push(req.url);
  try {
    if (!path.startsWith("/Botdle/")) throw new Error("not the site");
    const body = site.change(path.slice(8), readFileSync(join(site.root, path.slice(8))));
    res.writeHead(200, { "Content-Type": TYPES[extname(path)] ?? "application/octet-stream", "Access-Control-Allow-Origin": "*", "Cache-Control": "max-age=600" }).end(body);
  } catch { site.missing.push(req.url); res.writeHead(404).end(); }
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
export const origin = `http://127.0.0.1:${server.address().port}`, home = `${origin}/Botdle/`;

export function png(w, h) { // a colour gradient
  const raw = Buffer.concat(Array.from({ length: h }, (_, y) => Buffer.from([0, ...Array.from({ length: w }, (_, x) => [x * 255 / w, y * 255 / h, 160]).flat()])));
  const size = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
  const chunk = (type, data) => { const d = Buffer.concat([Buffer.from(type), data]); return Buffer.concat([size(data.length), d, size(crc32(d))]); };
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", Buffer.concat([size(w), size(h), Buffer.from([8, 2, 0, 0, 0])])), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
