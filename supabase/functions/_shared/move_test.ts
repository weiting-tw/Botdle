// What a round of moving files deletes, and when it lets go of a file, without a stack.
//   deno test --allow-env supabase/functions/_shared/move_test.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { move } from "./move.ts";
import { seal } from "./seal.ts";

const FILE = new TextEncoder().encode("a file"), PLACE = { bucket: "attachments", path: "w/c/f" };
const sealed = (key: string) => ({ object: `${key}/f`, mime: "text/plain", size: FILE.length, key: key.repeat(64) });
const hash = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const SETTINGS = ["R2_ENDPOINT", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"];

// One round with one file. The R2 here is a Map; `steps` is what was done, in order.
async function round(file: Record<string, unknown>, to: string, o: { answer?: string; original?: Uint8Array; failing?: string; settings?: boolean; inR2?: Uint8Array } = {}) {
  const steps: string[] = [], r2 = new Map<string, Uint8Array>([["b/f", o.inR2 ?? new Uint8Array(1)], ["c/f", new Uint8Array(1)]]), real = globalThis.fetch;
  if (o.settings !== false) SETTINGS.forEach((n) => Deno.env.set(n, n === "R2_ENDPOINT" ? "https://r2.test" : "x"));
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const name = new URL(url).pathname.slice(3);
    if (init.method !== "GET") steps.push(`${init.method} ${name}`);
    if (init.method === o.failing) return new Response(null, { status: 500 });
    if (init.method === "PUT") r2.set(name, new Uint8Array(init.body as Uint8Array));
    if (init.method === "DELETE") r2.delete(name);
    if (init.method !== "GET") return new Response(null);
    const [, from, last] = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get("range")!)!;
    return new Response(r2.get(name)!.slice(+from, +last + 1) as BodyInit, { status: 206 });
  }) as typeof fetch;
  const files = [{ ...PLACE, mime: "text/plain", size: FILE.length, claim: "mine", was: null, into: null, old: null, sha256: null, ...file }];
  const rpc = (fn: string, args: Record<string, unknown>) => {
    if (fn === "hub_file_move_next") return Promise.resolve(files.shift() ?? null);
    assert.equal(args.p_claim, "mine");
    steps.push(fn === "hub_file_moved" ? "moved" : `end ${args.p_problem}`);
    return Promise.resolve(o.answer ?? "moved");
  };
  const storage = { from: () => ({ download: () => Promise.resolve({ data: new Blob([(o.original ?? FILE) as BlobPart]) }) }) };
  try {
    const done = await move({ storage }, rpc, "", to);
    return { steps, done, left: [...r2.keys()].sort() };
  } finally {
    globalThis.fetch = real;
    SETTINGS.forEach((n) => Deno.env.delete(n));
  }
}

Deno.test("only the copy that was replaced is deleted, before the round lets go of the file", async () => {
  const { steps, left } = await round({ into: sealed("a"), old: "b/f" }, "r2");
  assert.deepEqual(steps, ["PUT a/f", "moved", "DELETE b/f", "end null"]);
  assert.deepEqual(left, ["a/f", "c/f"]);
});

Deno.test("a file that is another round's by now: nothing is deleted", async () => {
  const { steps, done } = await round({ into: sealed("a"), old: "b/f" }, "r2", { answer: "taken" });
  assert.deepEqual([steps, done.moved], [["PUT a/f", "moved", "end null"], 0]);
});

Deno.test("a file that was deleted meanwhile: its new copy is deleted too", async () => {
  assert.deepEqual((await round({ into: sealed("a"), old: "b/f" }, "r2", { answer: "gone" })).steps, ["PUT a/f", "moved", "DELETE a/f", "end null"]);
});

Deno.test("a file of another size, and an R2 that fails: not moved, nothing deleted, and named", async () => {
  assert.deepEqual((await round({ into: sealed("a"), old: "b/f", size: 9 }, "r2", { original: new Uint8Array(9) })).steps, ["end the original does not have 9 bytes"]);
  assert.deepEqual((await round({ into: sealed("a"), old: "b/f" }, "r2", { failing: "PUT" })).steps, ["PUT a/f", "end R2 PUT: 500"]);
});

Deno.test("a copy that reads back as another file: not moved, and named", async () => {
  // It is in Supabase Storage already, of the same size: one that a round was stopped at, say.
  const inR2 = (await seal([FILE], FILE.length, new Uint8Array(32).fill(0xbb), "attachments/w/c/f"))!;
  const { steps, done } = await round({ was: sealed("b") }, "supabase", { inR2, original: new TextEncoder().encode("b file") });
  assert.deepEqual([steps, done.moved], [["end the copy is not the same as the original"], 0]);
  assert.deepEqual((await round({ was: sealed("b") }, "supabase", { inR2 })).steps, ["moved", "end null"]);
});

Deno.test("back to an original that is still there: without R2, and only when it is the same file", async () => {
  assert.deepEqual((await round({ sha256: hash(FILE) }, "supabase", { settings: false })).steps, ["moved", "end null"]);
  const other = await round({ sha256: hash(FILE) }, "supabase", { settings: false, original: new TextEncoder().encode("b file") });
  assert.deepEqual([other.steps, other.done.problems], [["end the original in Supabase Storage is not the file that was moved"], 1]);
});
