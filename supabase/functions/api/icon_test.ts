// deno test supabase/functions/api/icon_test.ts      (or: node --test supabase/functions/api/icon_test.ts, from Node 22.18)
import { BadIcon, ICON_MAX, readIcon } from "./icon.ts";

const test: (name: string, run: () => void) => void = (globalThis as any).Deno?.test ?? (await import("node:test")).test;
const bytes = (...parts: (string | number[] | Uint8Array)[]) =>
  Uint8Array.from(parts.flatMap((p) => typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : [...p]));
const be = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le = (n: number, size = 4) => Array.from({ length: size }, (_, i) => (n >>> (8 * i)) & 255);
const has = (b: Uint8Array, text: string) => String.fromCharCode(...b).includes(text);
function ok(got: unknown, what: string) {
  if (!got) throw new Error(what);
}
function refused(b: Uint8Array, why: string) {
  try {
    readIcon(b);
  } catch (e) {
    ok(e instanceof BadIcon && e.message.startsWith(why), `want ${why}, got ${e}`);
    return;
  }
  throw new Error(`not refused: ${why}`);
}

const chunk = (kind: string, data: Uint8Array) => bytes(be(data.length), kind, data, [0, 0, 0, 0]);
const ihdr = (w = 256, h = 256) => chunk("IHDR", bytes(be(w), be(h), [8, 6, 0, 0, 0]));
const png = (...more: Uint8Array[]) => bytes([0x89], "PNG\r\n\x1a\n", ...more);
const idat = chunk("IDAT", bytes("pixels")), iend = chunk("IEND", bytes());

const part = (kind: string, data: Uint8Array) => bytes(kind, le(data.length), data, data.length % 2 ? [0] : []);
const riff = (...parts: Uint8Array[]) => { const all = bytes(...parts); return bytes("RIFF", le(4 + all.length), "WEBP", all); };
const vp8 = (w = 256, h = 256) => part("VP8 ", bytes([0x10, 0, 0, 0x9d, 1, 0x2a], le(w, 2), le(h, 2), "pixels!"));
const vp8l = (w = 256, h = 256) => part("VP8L", bytes([0x2f], le((w - 1) | ((h - 1) << 14)), "pixels"));
const vp8x = (flags: number, w = 256, h = 256) => part("VP8X", bytes([flags, 0, 0, 0], le(w - 1, 3), le(h - 1, 3)));

test("a PNG comes back as it was", () => {
  const b = png(ihdr(), chunk("tRNS", bytes([1])), idat, idat, iend), got = readIcon(b);
  ok(got.mime === "image/png" && String(got.bytes) === String(b), "changed");
});
test("notes, other frames and what follows the end are left out of a PNG", () => {
  const got = readIcon(bytes(png(ihdr(), chunk("eXIf", bytes("GPS here")), chunk("acTL", bytes("frames")), chunk("tEXt", bytes("Author")),
    idat, chunk("fdAT", bytes("frame two")), chunk("iTXt", bytes("XML:com.adobe.xmp")), iend), "<script>alert(1)</script>"));
  ok(String(got.bytes) === String(png(ihdr(), idat, iend)), "something stayed");
});
test("a PNG that is not whole is refused", () => {
  refused(png(ihdr(), idat), "icon_bad");
  refused(png(ihdr(), iend), "icon_bad");
  refused(png(idat, ihdr(), iend), "icon_bad");
  refused(png(ihdr(), ihdr(), idat, iend), "icon_bad");
  refused(png(ihdr(), bytes(be(0x7fffffff), "IDAT", [0, 0, 0, 0])), "icon_bad");
  refused(png(ihdr(), bytes(be(0xffffffff), "IDAT", [0, 0, 0, 0])), "icon_bad");
});
test("a WebP comes back as it was, in each of its forms", () => {
  for (const b of [riff(vp8()), riff(vp8l()), riff(vp8x(0x10), part("ALPH", bytes("abc")), vp8())]) {
    const got = readIcon(b);
    ok(got.mime === "image/webp" && String(got.bytes) === String(b), "changed");
  }
});
test("notes and what follows the end are left out of a WebP", () => {
  const got = readIcon(bytes(riff(vp8x(0x10 | 0x20 | 0x08 | 0x04), part("ICCP", bytes("profile")), vp8(), part("EXIF", bytes("GPS here")), part("XMP ", bytes("<x/>"))), "<html>"));
  ok(String(got.bytes) === String(riff(vp8x(0x10), vp8())), "something stayed");
  ok(!has(got.bytes, "GPS"), "place");
});
test("a WebP that moves, is cut short or has no picture is refused", () => {
  refused(riff(vp8x(0x02), part("ANIM", bytes("123456")), part("ANMF", bytes("frame"))), "icon_moving");
  refused(riff(vp8()).slice(0, -4), "icon_bad");
  refused(riff(vp8x(0)), "icon_bad");
  refused(riff(vp8(), vp8()), "icon_bad");
  refused(riff(part("VP8 ", bytes("not a picture"))), "icon_bad");
});
test("only 256 x 256", () => {
  refused(png(ihdr(255, 256), idat, iend), "icon_size");
  refused(png(ihdr(40000, 40000), idat, iend), "icon_size");
  refused(riff(vp8(256, 300)), "icon_size");
  refused(riff(vp8l(16384, 256)), "icon_size");
  refused(riff(vp8x(0, 16000000, 256), vp8()), "icon_size");
  refused(riff(vp8x(0), vp8(512, 512)), "icon_size"); // the frame says something else than the file
});
test("anything else is refused, whatever it is called", () => {
  for (const b of ['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', "<!doctype html><script>1</script>", "GIF89a.................", "%PDF-1.7 ...............", "\xff\xd8\xff\xe0 JFIF ................", ""]) refused(bytes(b), "icon_type");
  refused(new Uint8Array(ICON_MAX + 1), "icon_big");
});
