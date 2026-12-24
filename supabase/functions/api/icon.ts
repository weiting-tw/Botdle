// Checks a bot's own picture before it is stored: by its bytes, whatever the
// sender calls it. Only WebP and PNG of 256 x 256, the two that the web page
// makes. What comes back is put together again from the parts that draw the
// picture, so notes about the photo (place, camera, time), an animation's other
// frames and anything after the end are left behind.

export const ICON_SIDE = 256;
export const ICON_MAX = 307200; // bytes; every 256 x 256 PNG fits
export class BadIcon extends Error {}

export type Icon = { mime: "image/webp" | "image/png"; bytes: Uint8Array };

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_KEEP = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND", "gAMA", "cHRM", "sRGB", "sBIT"]);
const name = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4));
const broken = () => new BadIcon("icon_bad: the picture is damaged");

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function side(w: number, h: number) {
  if (w !== ICON_SIDE || h !== ICON_SIDE) {
    throw new BadIcon(`icon_size: the picture must be ${ICON_SIDE} x ${ICON_SIDE}, not ${w} x ${h}`);
  }
}

function png(b: Uint8Array): Uint8Array {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts = [b.subarray(0, 8)];
  let at = 8, data = false;
  while (at + 12 <= b.length) {
    const len = v.getUint32(at), kind = name(b, at + 4), end = at + 12 + len;
    if (end > b.length) throw broken();
    if ((at === 8) !== (kind === "IHDR")) throw broken();
    if (kind === "IHDR") {
      if (len !== 13) throw broken();
      side(v.getUint32(at + 8), v.getUint32(at + 12));
    }
    if (kind === "IDAT") data = true;
    if (PNG_KEEP.has(kind)) parts.push(b.subarray(at, end));
    if (kind === "IEND") {
      if (len || !data) throw broken();
      return join(parts);
    }
    at = end;
  }
  throw broken();
}

function webp(b: Uint8Array): Uint8Array {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const stop = 8 + v.getUint32(4, true);
  if (stop > b.length) throw broken();
  const parts: Uint8Array[] = [];
  let at = 12, picture = false;
  while (at + 8 <= stop) {
    const kind = name(b, at), len = v.getUint32(at + 4, true), body = at + 8, end = body + len + (len & 1);
    if (body + len > stop) throw broken();
    if (kind === "ANIM" || kind === "ANMF") throw new BadIcon("icon_moving: the picture must not move");
    if (kind === "VP8X") {
      if (at !== 12 || len !== 10) throw broken();
      side(1 + (v.getUint32(body + 4, true) & 0xffffff), 1 + (v.getUint32(body + 6, true) >>> 8));
      const head = b.slice(at, end);
      head.fill(0, 8, 12);
      head[8] = b[body] & 0x10; // of what it announces, only see-through parts are kept
      parts.push(head);
    } else if (kind === "VP8 ") {
      if (picture || len < 10 || (b[body] & 1) || b[body + 3] !== 0x9d || b[body + 4] !== 1 || b[body + 5] !== 0x2a) throw broken();
      side(v.getUint16(body + 6, true) & 0x3fff, v.getUint16(body + 8, true) & 0x3fff);
      picture = true;
    } else if (kind === "VP8L") {
      if (picture || len < 5 || b[body] !== 0x2f) throw broken();
      const bits = v.getUint32(body + 1, true);
      side(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
      picture = true;
    }
    if (kind === "VP8 " || kind === "VP8L" || kind === "ALPH") {
      parts.push(b.slice(at, body + len));
      if (len & 1) parts.push(new Uint8Array(1));
    }
    at = end;
  }
  if (!picture) throw broken();
  const rest = join(parts), head = b.slice(0, 12);
  new DataView(head.buffer).setUint32(4, 4 + rest.length, true);
  return join([head, rest]);
}

export function readIcon(b: Uint8Array): Icon {
  if (b.length > ICON_MAX) throw new BadIcon(`icon_big: the picture must be at most ${ICON_MAX} bytes`);
  if (b.length > 8 && PNG.every((x, i) => b[i] === x)) return { mime: "image/png", bytes: png(b) };
  if (b.length > 20 && name(b, 0) === "RIFF" && name(b, 8) === "WEBP") return { mime: "image/webp", bytes: webp(b) };
  throw new BadIcon("icon_type: the picture must be a WebP or PNG file");
}
