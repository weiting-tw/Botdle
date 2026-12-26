// How files are encrypted, and what a Range header asks for. No stack needed; also: node --test (Node 22.18 or newer).
//   deno test --allow-env supabase/functions/_shared/seal_test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { BadSeal, BLOCK, HEAD, open, seal, sealedSize, stored } from "./seal.ts";

const key = new Uint8Array(32).fill(7), PLACE = "attachments/ws/ch/file.png";
const random = (n: number) => {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i += BLOCK) crypto.getRandomValues(b.subarray(i, i + BLOCK));
  return b;
};
async function all(parts: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const out: number[] = [];
  for await (const p of parts) for (const x of p) out.push(x);
  return Uint8Array.from(out);
}
const read = (s: Uint8Array, size: number, k = key, place = PLACE, part = { start: 0, end: size - 1 }) => {
  const at = stored(part, size);
  return all(open(s.subarray(0, HEAD), [s.subarray(at.start, at.end + 1)], part, size, k, place));
};
const no = (p: Promise<unknown>) => assert.rejects(p, BadSeal);

test("what goes in comes out, at every size around a block, whatever pieces it comes in", async () => {
  for (const size of [1, BLOCK - 1, BLOCK, BLOCK + 1, 2 * BLOCK, 2 * BLOCK + 5]) {
    const file = random(size), pieces = [file.subarray(0, 10), new Uint8Array(0), file.subarray(10, BLOCK + 3), file.subarray(BLOCK + 3)];
    const s = (await seal(pieces, size, key, PLACE))!;
    assert.equal(s.length, sealedSize(size));
    assert.deepEqual(await read(s, size), file);
  }
});

test("a file of another size than said is not taken", async () => {
  for (const said of [99, 101]) assert.equal(await seal([random(100)], said, key, PLACE), null);
});

test("any part can be read without the rest", async () => {
  const size = 3 * BLOCK + 100, file = random(size), s = (await seal([file], size, key, PLACE))!;
  for (const [start, end] of [[0, 0], [5, 9], [BLOCK - 1, BLOCK], [BLOCK, 2 * BLOCK - 1], [BLOCK + 1, size - 1], [size - 1, size - 1]]) {
    assert.deepEqual(await read(s, size, key, PLACE, { start, end }), file.slice(start, end + 1));
  }
});

test("another key, place or size does not open it, nor does anything changed", async () => {
  const size = 2 * BLOCK + 9, s = (await seal([random(size)], size, key, PLACE))!;
  await no(read(s, size, new Uint8Array(32).fill(8)));
  await no(read(s, size, key, "attachments/ws/ch/other.png"));
  await no(read(s, size - 1));
  await no(read(s, size, new Uint8Array(16)));
  for (const at of [0, 10, HEAD, HEAD + BLOCK + 20, s.length - 1]) {
    const t = s.slice();
    t[at] ^= 1;
    await no(read(t, size));
  }
  // Blocks in another order, and the end missing.
  const swapped = s.slice(), one = BLOCK + 16;
  swapped.set(s.subarray(HEAD, HEAD + one), HEAD + one);
  swapped.set(s.subarray(HEAD + one, HEAD + 2 * one), HEAD);
  await no(read(swapped, size));
  for (const cut of [HEAD + 2 * one, s.length - 1, 20]) await no(all(open(s.subarray(0, HEAD), [s.subarray(HEAD, Math.max(cut, HEAD))].filter(() => cut !== 20), { start: 0, end: size - 1 }, size, key, PLACE)));
});

test("the same file twice is not the same twice", async () => {
  const file = random(50), [a, b] = await Promise.all([seal([file], 50, key, PLACE), seal([file], 50, key, PLACE)]);
  assert.notDeepEqual(a!.slice(HEAD), b!.slice(HEAD));
});
