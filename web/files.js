// Opens encrypted files here in the page: the ciphertext comes straight from Cloudflare R2, and the hub gives only
// the key of that one file (docs/files-r2.md, "In the browser"). app.js loads this only when the hub says that it does.
// Whoever has the hub's link to a file may read it, so the link is what everything here is asked with. Keys stay in
// this page's memory. When something here fails, app.js takes the file from the hub, as without this.
import { R2_FILES } from "./config.js";

// As in supabase/functions/_shared/seal.ts: "BDL1", salt (32 bytes), then blocks of 64 KiB, each with a tag of 16
// bytes and its number as the nonce.
const BLOCK = 65536, TAG = 16, HEAD = 36;

let misses = 0; // in a row: a network that doesn't let R2 through should not cost every file a try
export const works = () => !!R2_FILES && misses < 3;
const tried = (work) => work.then((x) => { misses = 0; return x; }, (e) => { if (e?.name !== "AbortError") misses++; throw e; });

// ---- one file ----
const tickets = new Map(); // the hub's link -> { url, key, mime, size }, on its way or here
function ticket(link) {
  if (!tickets.has(link)) {
    const asked = ask(link);
    tickets.set(link, asked);
    asked.catch(() => tickets.delete(link));
    if (tickets.size > 500) tickets.delete(tickets.keys().next().value);
  }
  return tickets.get(link);
}
async function ask(link) {
  const r = await fetch(`${link}&direct`, { referrerPolicy: "no-referrer", cache: "no-store" });
  if (!r.ok) throw new Error(`no key for this file: ${r.status}`);
  const { url, key, mime, size } = await r.json();
  if (!url.startsWith(R2_FILES)) throw new Error("not where our files are");
  const raw = Uint8Array.from(atob(key), (c) => c.charCodeAt(0));
  return { url, mime, size, key: await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]) };
}

// The part of the file from start to end, both included, in pieces. Nothing comes out that was not checked, and it
// throws where something was changed or is missing. Leaving the loop ends the download.
async function* read({ url, key, size }, start = 0, end = size - 1) {
  const first = Math.floor(start / BLOCK), last = Math.floor(end / BLOCK);
  const from = HEAD + first * (BLOCK + TAG), to = Math.min(HEAD + (last + 1) * (BLOCK + TAG), HEAD + size + TAG * Math.ceil(size / BLOCK)) - 1;
  const stop = new AbortController();
  try {
    const r = await fetch(url, { headers: { Range: `bytes=${from}-${to}` }, credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: stop.signal });
    if (r.status !== 206) throw new Error(`R2: ${r.status}`);
    const body = r.body.getReader(), whole = new Uint8Array(BLOCK + TAG);
    let n = first, filled = 0;
    for (;;) {
      const { done, value } = await body.read();
      if (done) break;
      for (let i = 0; i < value.length;) {
        if (n > last) throw new Error("more than was asked for");
        const length = Math.min(BLOCK, size - n * BLOCK) + TAG, some = Math.min(length - filled, value.length - i);
        whole.set(value.subarray(i, i + some), filled);
        filled += some; i += some;
        if (filled < length) continue;
        const iv = new Uint8Array(12);
        new DataView(iv.buffer).setUint32(8, n);
        const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, whole.subarray(0, length)));
        yield plain.subarray(Math.max(start - n * BLOCK, 0), Math.min(end - n * BLOCK + 1, plain.length));
        n++; filled = 0;
      }
    }
    if (n <= last) throw new Error("the file is cut off");
  } finally { stop.abort(); }
}

// Like the answer of fetch(link), once its beginning is here.
export const fetchFile = (link) => tried((async () => {
  const file = await ticket(link), parts = read(file);
  let next = await parts.next();
  return new Response(new ReadableStream({
    async pull(c) {
      if (next.done) return c.close();
      c.enqueue(next.value);
      next = await parts.next();
    },
    cancel: () => parts.return(),
  }, { highWaterMark: 0 }), { headers: { "Content-Type": file.mime } });
})());
export const fileBlob = async (link) => {
  const r = await fetchFile(link);
  return new Blob([await r.arrayBuffer()], { type: r.headers.get("Content-Type") });
};

// ---- pictures ----
// Those shown last, so that opening one doesn't get it again. One that is on the page stays when its address goes.
const KEPT = 100 << 20;
const pictures = new Map(); // path -> { url, size }, the latest last
export async function picture(path, link) {
  let it = pictures.get(path);
  if (!it) {
    const blob = await fileBlob(link);
    it = pictures.get(path) ?? { url: URL.createObjectURL(blob), size: blob.size };
  }
  pictures.delete(path); pictures.set(path, it);
  let all = 0;
  for (const [p, { url, size }] of [...pictures].reverse()) if ((all += size) > KEPT && p !== path) { pictures.delete(p); URL.revokeObjectURL(url); }
  return it.url;
}

// ---- videos and recordings ----
// A player asks for the parts it needs by itself, and only at an address. sw.js answers at opened/<id> with what this
// page hands it, so a video begins and jumps without being here whole.
const playing = new Map(); // id -> gives a link that works now
const told = (worker) => new Promise((done) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = (e) => done(e.data === true);
  setTimeout(done, 1000, false); // one from before doesn't know the question
  worker.postMessage({ botdle: "plays" }, [port2]);
});
let ready = null;
const player = () => ready ??= (async () => {
  const sw = navigator.serviceWorker;
  if (!sw) return false;
  await sw.register("sw.js", { updateViaCache: "none" });
  for (const end = Date.now() + 6000; Date.now() < end;) {
    if (sw.controller && await told(sw.controller)) {
      sw.addEventListener("message", (e) => { if (e.data?.botdle === "play" && e.ports[0]) play(e.data, e.ports[0]); });
      sw.startMessages();
      return true;
    }
    await new Promise((done) => { sw.addEventListener("controllerchange", done, { once: true }); setTimeout(done, 500); });
  }
  return false;
})().catch(() => false);
// An address for a <video> or <audio>, or null where the browser can't do this. fresh(): the hub's link, a new one when it ended.
export async function playable(fresh) {
  if (!await player()) return null;
  const id = crypto.randomUUID();
  playing.set(id, fresh);
  return new URL(`opened/${id}`, document.baseURI).href;
}
// First how the answer begins, or null; then a part for each "more", and null at the end.
async function play({ id, range }, port) {
  let parts;
  try {
    if (!playing.has(id)) throw new Error("not on this page");
    const file = await tried(playing.get(id)().then(ticket)), { size, mime } = file;
    if (!/^(video|audio)\//.test(mime)) throw new Error("nothing to play");
    const [, a, b] = /^bytes=(\d*)-(\d*)$/.exec(range ?? "") ?? [], asked = !!(a || b);
    const start = a ? Number(a) : b ? Math.max(size - Number(b), 0) : 0, end = a && b ? Math.min(Number(b), size - 1) : size - 1;
    if (start > end) return port.postMessage({ status: 416, headers: { "Content-Range": `bytes */${size}` } });
    parts = read(file, start, end);
    let next = parts.next(); // one ahead, so that what doesn't open is known before the answer begins
    await tried(next);
    port.onmessage = async ({ data }) => {
      if (data !== "more") { port.close(); return parts.return(); }
      try {
        const { done, value } = await next;
        if (!done) (next = parts.next()).catch(() => { /* said at the next "more" */ });
        port.postMessage(done ? null : value, done ? [] : [value.buffer]);
      } catch (e) { console.warn("play", e.message); port.postMessage("broken"); }
    };
    port.postMessage({ status: asked ? 206 : 200, headers: { "Content-Type": mime, "Content-Length": String(end - start + 1), "Accept-Ranges": "bytes",
      ...(asked ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}) } });
  } catch (e) {
    console.warn("play", e?.message);
    parts?.return();
    port.postMessage(null);
  }
}
