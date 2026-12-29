// Encrypted files that the page opens itself: web/files.js against files sealed by the hub's own code
// (supabase/functions/_shared/seal.ts), and web/sw.js, which hands a video on to its player. The hub, R2 and the
// browser's part are played here; files-r2.mjs has them for real. Needs Node 22.18 or later, for the TypeScript.
//   node web/tests/files.test.mjs
import fs from "fs";
import os from "os";
import path from "path";
import { randomFillSync } from "crypto";
import { MessageChannel as Channel } from "node:worker_threads";
import { fileURLToPath, pathToFileURL } from "url";
import { fromHex, HEAD, keyFor, seal, TAG } from "../../supabase/functions/_shared/seal.ts";
const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const results = [];
const check = (n, ok, info = "") => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : `  ${typeof info === "string" ? info : JSON.stringify(info)}`)); };
const same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
const fails = (work) => work.then(() => null, (e) => e);
console.warn = () => {};

const R2 = "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/botdle-files/", HUB = "https://hub.test/files/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-files-"));
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
let copies = 0;
async function page(at = R2) { // files.js anew, as after a reload
  const dir = path.join(tmp, String(copies++));
  fs.mkdirSync(dir);
  fs.copyFileSync(path.join(web, "files.js"), path.join(dir, "files.js"));
  fs.writeFileSync(path.join(dir, "config.js"), `export const R2_FILES = ${JSON.stringify(at)};`);
  return import(pathToFileURL(path.join(dir, "files.js")));
}

// ---- the hub and R2 ----
const WORKSPACE = "ab".repeat(32), store = new Map(), asked = [];
async function add(name, bytes, mime) {
  const place = `attachments/w/c/${name}`, sealed = await seal([bytes], bytes.length, fromHex(WORKSPACE), place);
  const key = await keyFor(sealed.subarray(0, HEAD), bytes.length, fromHex(WORKSPACE), place);
  store.set(name, { sealed, bytes, ticket: { url: `${R2}k/${name}?X-Amz-Signature=x`, key: Buffer.from(key).toString("base64"), mime, size: bytes.length } });
  return `${HUB}${name}?e=1&s=x`;
}
let sent = 0; // bytes that R2 was asked for and the page took
globalThis.fetch = async (url, init = {}) => {
  asked.push([url, init]);
  if (url.startsWith(HUB)) {
    const it = store.get(url.slice(HUB.length).split("?")[0]);
    return it ? Response.json(it.ticket) : Response.json({ error: "file_link" }, { status: 404 });
  }
  const it = store.get(url.split("?")[0].split("/").pop()), [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range).map(Number);
  let at = from;
  return new Response(new ReadableStream({ pull(c) { // in pieces that fit no block
    init.signal?.throwIfAborted();
    const part = it.sealed.slice(at, Math.min(at + 50001, to + 1));
    if (!part.length) return c.close();
    at += part.length; sent += part.length; c.enqueue(new Uint8Array(part));
  } }, { highWaterMark: 0 }), { status: 206 });
};
const random = (n) => randomFillSync(new Uint8Array(n));

// ---- whole files ----
{
  const files = await page();
  for (const n of [1, 65535, 65536, 65537, 200000]) {
    const bytes = random(n), blob = await files.fileBlob(await add(`f${n}`, bytes, "image/png"));
    check(`a file of ${n} bytes opens as it was`, blob.type === "image/png" && same(await blob.arrayBuffer(), bytes));
  }
  const [hub, r2] = asked;
  check("the hub is asked with its own link, and what it says is not kept by the browser", hub[0].endsWith("&direct") && hub[1].cache === "no-store", hub);
  check("R2 learns nothing about the page", r2[0].startsWith(R2) && r2[1].credentials === "omit" && r2[1].referrerPolicy === "no-referrer" && Object.keys(r2[1].headers).join() === "Range", r2);
  check("and is never given the key", asked.filter(([u]) => u.startsWith(R2)).every((x) => ![...store.values()].some((f) => JSON.stringify(x).includes(f.ticket.key))));

  const long = random(5 << 20), before = sent, start = await files.fileBlob(await add("long.txt", long, "text/plain"), 100000);
  check("a preview that wants the beginning does not get the rest, and knows that there is more", start.size === 100001 && same(await start.arrayBuffer(), long.subarray(0, 100001)) && sent - before < 200000, [start.size, sent - before]);

  asked.length = 0;
  const pic = await add("pic.png", random(1000), "image/png");
  const one = await files.picture("p", pic), two = await files.picture("p", pic);
  check("a picture that was shown is not fetched again to open it", one === two && one.startsWith("blob:") && asked.length === 2, asked.length);
  const big = async (n) => files.picture(n, await add(n, new Uint8Array(45 << 20), "image/png"));
  const gone = []; const revoke = URL.revokeObjectURL; URL.revokeObjectURL = (u) => { gone.push(u); revoke.call(URL, u); };
  const [a] = [await big("a"), await big("b"), await big("c")];
  check("over 100 MB of pictures the ones shown first are let go", gone.join() === [a, one].join() || gone.join() === [one, a].join(), gone);
  URL.revokeObjectURL = revoke;
}

// ---- what must not open ----
{
  const bytes = random(150000);
  for (const [what, change] of [
    ["changed in R2", (f) => { f.sealed[HEAD + 70000] ^= 1; }],
    ["with two blocks swapped", (f) => { const b = 65536 + TAG, x = f.sealed.slice(HEAD, HEAD + b); f.sealed.copyWithin(HEAD, HEAD + b, HEAD + 2 * b); f.sealed.set(x, HEAD + b); }],
    ["cut off between two blocks", (f) => { f.sealed = f.sealed.slice(0, HEAD + 2 * (65536 + TAG)); }],
    ["with the key of another file", (f) => { f.ticket.key = store.get("f1").ticket.key; }],
    ["said to be at another address", (f) => { f.ticket.url = "https://evil.test/botdle-files/k/x"; }],
  ]) {
    const files = await page(), link = await add("bad", bytes, "image/png");
    change(store.get("bad"));
    asked.length = 0;
    check(`a file ${what} does not open`, await fails(files.fileBlob(link)) && !asked.some(([u]) => u.includes("evil")));
  }
  const files = await page(), none = `${HUB}none?e=1&s=x`;
  await fails(files.fileBlob(none)); await fails(files.fileBlob(none));
  const still = files.works();
  await fails(files.fileBlob(none));
  check("after three misses in a row the page stops trying", still && !files.works());
  // The hub answers, R2 doesn't: silent, or not let through.
  const link = await add("film", bytes, "video/mp4"), later = globalThis.setTimeout, real = globalThis.fetch;
  for (const [what, r2] of [["says nothing", (init) => new Promise((_, no) => init.signal.addEventListener("abort", () => no(init.signal.reason)))], ["can't be reached", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["stops in the middle", (init) => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(store.get("film").sealed.slice(HEAD, HEAD + 70000))); init.signal.addEventListener("abort", () => c.error(init.signal.reason)); } }), { status: 206 })]]) {
    const cut = await page(), signals = [];
    globalThis.fetch = (url, init) => url.startsWith(R2) ? (signals.push(init.signal), r2(init)) : real(url, init);
    globalThis.setTimeout = (f, ms, ...x) => later(f, ms / 200, ...x);
    for (let i = 0; i < 3; i++) await fails(cut.fileBlob(link));
    globalThis.fetch = real; globalThis.setTimeout = later;
    check(`where R2 ${what} it gives up, and after three files for good`, !cut.works() && signals.length === 3 && signals.every((x) => x.aborted), [cut.works(), signals.length]);
  }
  check("without an address of R2 it never tries", !(await page("")).works());
}

// ---- a video, through sw.js ----
{
  const on = {}, pages = new Map(), listeners = [];
  const one = (port) => { let f; port.on("message", (data) => f?.({ data })); return { postMessage: (m, t) => port.postMessage(m, t), close: () => port.close(), set onmessage(g) { f = g; } }; };
  class Pair { constructor() { const { port1, port2 } = new Channel(); this.port1 = one(port1); this.port2 = one(port2); } }
  const self = { addEventListener: (name, f) => { on[name] = f; }, skipWaiting() {}, navigator: {}, registration: { scope: "https://app.test/" }, clients: { claim() {}, get: async (id) => pages.get(id) } };
  new Function("self", "MessageChannel", "setTimeout", fs.readFileSync(path.join(web, "sw.js"), "utf8"))(self, Pair, (f, ms, ...x) => setTimeout(f, ms, ...x).unref());
  pages.set("page", { postMessage: (data, ports) => listeners.forEach((f) => f({ data, ports })) });
  globalThis.MessageChannel = Pair;
  globalThis.document = { baseURI: "https://app.test/#c=1" };
  const registered = [];
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker: { register: async (...x) => { registered.push(x); }, startMessages() {}, addEventListener: (n, f) => { if (n === "message") listeners.push(f); },
    controller: { postMessage: (data, ports) => on.message({ data, ports }) } } } });
  // What the browser's player asks: null when sw.js leaves the request alone.
  const get = async (url, range, { mode = "no-cors", clientId = "page" } = {}) => {
    let answer = null;
    on.fetch({ request: { url, method: "GET", mode, headers: new Headers(range ? { range } : {}) }, clientId, respondWith: (r) => { answer = r; } });
    return answer;
  };
  const files = await page(), bytes = random(700000), link = await add("film.mp4", bytes, "video/mp4");
  let fresh = 0;
  const at = await files.playable(async () => { fresh++; return link; });
  check("a video gets an address of this site, and only then sw.js is installed", /^https:\/\/app\.test\/opened\/[0-9a-f-]{36}$/.test(at) && JSON.stringify(registered) === '[["sw.js",{"updateViaCache":"none"}]]' && !fresh, [at, registered]);
  for (const [range, from, to] of [["bytes=0-", 0, 699999], ["bytes=0-1", 0, 1], ["bytes=65530-65545", 65530, 65545], ["bytes=600000-", 600000, 699999], ["bytes=-100", 699900, 699999], ["bytes=699990-9999999", 699990, 699999]]) {
    const r = await get(at, range), h = r.headers;
    check(`the player gets ${range}, and no more`, r.status === 206 && h.get("content-range") === `bytes ${from}-${to}/700000` && h.get("content-length") === String(to - from + 1) && h.get("content-type") === "video/mp4" && same(await r.arrayBuffer(), bytes.subarray(from, to + 1)), [r.status, ...h]);
  }
  const all = await get(at, null);
  check("all of it when it asks for no part", all.status === 200 && same(await all.arrayBuffer(), bytes));
  check("a part past the end is refused", (await get(at, "bytes=700000-")).status === 416);
  check("the answer can't be a page of this site", all.headers.get("x-content-type-options") === "nosniff" && all.headers.get("content-security-policy") === "default-src 'none'; sandbox" && (await get(at, null, { mode: "navigate" })).status === 404);
  check("another tab does not get it, nor an address nobody gave", (await get(at, null, { clientId: "other" })).status === 404 && (await get(`${at.slice(0, -1)}x`, null)).status === 404);
  check("every other request is left to the network", await get("https://app.test/v1/app.js") === null && await get("https://app.test/") === null && await get(link) === null);
  const text = await files.playable(async () => add("page.html", random(10), "text/plain"));
  check("only what plays is handed on", (await get(text, null)).status === 404);

  const long = await add("long.mp4", random(5 << 20), "video/mp4"), where = await files.playable(async () => long), before = sent;
  const r = (await get(where, "bytes=0-")).body.getReader();
  await r.read(); await new Promise((ok) => setTimeout(ok, 30));
  const paused = sent - before;
  await r.cancel(); await new Promise((ok) => setTimeout(ok, 30));
  check("a player that takes no more does not have the rest downloaded", paused < 400000 && sent - before < 400000, [paused, sent - before]);
  // R2 falls silent while it plays, and the player gives up: the download ends at once.
  const real = globalThis.fetch;
  let signal = null;
  globalThis.fetch = async (url, init) => {
    if (!url.startsWith(R2)) return real(url, init);
    signal = init.signal;
    return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(store.get("film.mp4").sealed.slice(HEAD, HEAD + 70000))); signal.addEventListener("abort", () => c.error(signal.reason)); } }), { status: 206 });
  };
  const stuck = (await get(at, "bytes=0-")).body.getReader();
  await stuck.read(); await stuck.cancel(); await new Promise((ok) => setTimeout(ok, 30));
  check("a player that gives up while R2 is silent ends the download", signal.aborted);
  globalThis.fetch = (url, init) => url.startsWith(R2) ? Promise.reject(new TypeError("Failed to fetch")) : real(url, init);
  const cut = await page(), there = await cut.playable(async () => link);
  for (let i = 0; i < 3; i++) await get(there, "bytes=0-");
  globalThis.fetch = real;
  check("videos that can't come from R2 count as misses too", !cut.works());
  listeners.pop(); // that page is closed again
  const film = store.get("film.mp4");
  film.sealed[HEAD + 5 * (65536 + TAG)] ^= 1;
  const broken = await get(at, "bytes=0-");
  check("where a video was changed it stops with an error, and does not just end", broken.status === 206 && await fails(broken.arrayBuffer()));
}
fs.rmSync(tmp, { recursive: true });
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
