// How Botdle encrypts a file before it leaves for R2 (docs/files-r2.md). No storage and no
// database in here, only Web Crypto. web/files.js opens the same format in the page, with the key of
// one file (keyFor); web/tests/files.test.mjs holds the two together.
//
//   "BDL1" | salt (32 bytes) | block 0 | block 1 | ...
//
// The file's key is made from the workspace's key, the salt, and the file's place and size
// (HKDF-SHA-256), so a file put in another's place, or one that was cut off, does not open.
// Each block is 64 KiB of the file, the last one less, with AES-256-GCM: 16 bytes longer, its
// number as the nonce. Any part of a file can be read, and is checked, without the rest.

const MAGIC = new TextEncoder().encode("BDL1");
export const BLOCK = 65536, TAG = 16, HEAD = 36;
export class BadSeal extends Error {}

export const sealedSize = (size: number) => HEAD + size + TAG * Math.ceil(size / BLOCK);

export function fromHex(hex: string): Uint8Array {
  if (!/^([0-9a-f]{2})+$/.test(hex)) throw new BadSeal("not a key");
  return Uint8Array.from(hex.match(/../g)!, (x) => parseInt(x, 16));
}

async function fileKey(workspaceKey: Uint8Array, salt: Uint8Array, place: string, size: number, out = false): Promise<CryptoKey> {
  if (workspaceKey.length !== 32) throw new BadSeal("not a key");
  const base = await crypto.subtle.importKey("raw", workspaceKey as BufferSource, "HKDF", false, ["deriveKey"]);
  const info = new TextEncoder().encode(`botdle file 1\n${place}\n${size}`);
  return await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info }, base,
    { name: "AES-GCM", length: 256 }, out, ["encrypt", "decrypt"]);
}

// The salt, out of the first HEAD bytes of a file.
function saltOf(head: Uint8Array): Uint8Array {
  if (head.length !== HEAD || MAGIC.some((x, i) => head[i] !== x)) throw new BadSeal("not a file Botdle encrypted");
  return head.slice(MAGIC.length);
}

// The key of one file and no other, for whoever may read that file. Neither the workspace's key nor
// that of another file can be made from it.
export async function keyFor(head: Uint8Array, size: number, workspaceKey: Uint8Array, place: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.exportKey("raw", await fileKey(workspaceKey, saltOf(head), place, size, true)));
}

function nonce(block: number): Uint8Array {
  const n = new Uint8Array(12);
  new DataView(n.buffer).setUint32(8, block);
  return n;
}

// Encrypts a file of exactly `size` bytes as it comes in. Null when it is longer or shorter.
export async function seal(parts: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, size: number, workspaceKey: Uint8Array, place: string): Promise<Uint8Array | null> {
  const out = new Uint8Array(sealedSize(size)), salt = crypto.getRandomValues(new Uint8Array(32));
  out.set(MAGIC);
  out.set(salt, MAGIC.length);
  const key = await fileKey(workspaceKey, salt, place, size), block = new Uint8Array(BLOCK);
  let at = HEAD, filled = 0, count = 0, total = 0;
  const flush = async () => {
    const enc = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce(count++) as BufferSource }, key, block.subarray(0, filled)));
    out.set(enc, at);
    at += enc.length;
    filled = 0;
  };
  for await (const part of parts) {
    if ((total += part.length) > size) return null;
    for (let i = 0; i < part.length;) {
      const n = Math.min(BLOCK - filled, part.length - i);
      block.set(part.subarray(i, i + n), filled);
      filled += n;
      i += n;
      if (filled === BLOCK) await flush();
    }
  }
  if (filled) await flush();
  return total === size ? out : null;
}

export type Part = { start: number; end: number }; // of the file as it was, both included

// Where the blocks with this part are in what is stored.
export function stored(part: Part, size: number): Part {
  const first = Math.floor(part.start / BLOCK), last = Math.floor(part.end / BLOCK);
  return { start: HEAD + first * (BLOCK + TAG), end: Math.min(HEAD + (last + 1) * (BLOCK + TAG), sealedSize(size)) - 1 };
}

// Decrypts a part. `head`: the first HEAD bytes of the file; `body`: the bytes of stored(part).
// Yields nothing that was not checked, and throws BadSeal where a block is not what was sealed.
export async function* open(head: Uint8Array, body: AsyncIterable<Uint8Array> | Iterable<Uint8Array>, part: Part, size: number, workspaceKey: Uint8Array, place: string): AsyncGenerator<Uint8Array> {
  const key = await fileKey(workspaceKey, saltOf(head), place, size), whole = new Uint8Array(BLOCK + TAG);
  const last = Math.floor(part.end / BLOCK);
  let n = Math.floor(part.start / BLOCK), filled = 0;
  const length = () => Math.min(BLOCK, size - n * BLOCK) + TAG;
  for await (const bytes of body) {
    for (let i = 0; i < bytes.length;) {
      if (n > last) throw new BadSeal("more than was asked for");
      const some = Math.min(length() - filled, bytes.length - i);
      whole.set(bytes.subarray(i, i + some), filled);
      filled += some;
      i += some;
      if (filled < length()) continue;
      let plain: Uint8Array;
      try {
        plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce(n) as BufferSource }, key, whole.subarray(0, filled)));
      } catch {
        throw new BadSeal(`block ${n} does not open: another key, another file, or changed`);
      }
      yield plain.subarray(Math.max(part.start - n * BLOCK, 0), Math.min(part.end - n * BLOCK + 1, plain.length));
      n++;
      filled = 0;
    }
  }
  if (n <= last) throw new BadSeal("the file is cut off");
}
