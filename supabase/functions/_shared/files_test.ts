// Links to files and when a new file is refused, without a stack.
//   deno test --allow-env supabase/functions/_shared/files_test.ts
import assert from "node:assert/strict";
import { direct, hubFiles, NoFiles, partOf } from "./files.ts";
import { fromHex, HEAD, keyFor, seal } from "./seal.ts";

const API = "https://hub.test/functions/v1/api", FILE = { path: "w/c/f.png", mime: "image/png", size: 3 };
const SETTINGS = ["R2_ENDPOINT", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"];
const set = (names: string[]) => SETTINGS.forEach((n) => names.includes(n) ? Deno.env.set(n, n === "R2_ENDPOINT" ? "https://r2.test" : "x") : Deno.env.delete(n));

// The settings are this test's alone: all test files share one environment.
const withSettings = (name: string, run: () => Promise<void>) => Deno.test(name, () => run().finally(() => set([])));

function hub(keyInUse: boolean) {
  const asked: string[] = [];
  const files = hubFiles((fn) => {
    asked.push(fn);
    return Promise.resolve(fn === "hub_file_new" ? keyInUse : fn === "hub_files_in_r2" ? [FILE.path] : null);
  }, API, "secret");
  return { files, asked };
}
const serve = (files: any, method: string, url: string) => files.serve(new Request(url, { method }), new URL(url).pathname.slice(new URL(API).pathname.length + 7), {});

withSettings("no key in use: files go to Supabase Storage, with or without the settings", async () => {
  for (const names of [[], SETTINGS]) {
    set(names);
    const { files } = hub(false);
    assert.equal(await files.slot("attachments", FILE, 60), null);
    assert.equal(await files.store("attachments", FILE.path, FILE.mime, new Uint8Array(3)), false);
  }
});

withSettings("no settings: nothing is asked about reading and deleting", async () => {
  set([]);
  const { files, asked } = hub(false);
  assert.equal((await files.urls("attachments", [FILE.path], 60)).size, 0);
  assert.equal(await files.read("attachments", FILE.path), null);
  await files.remove("attachments", [FILE.path]);
  assert.deepEqual(asked, []);
});

withSettings("a key in use and a setting missing: refused", async () => {
  for (const n of SETTINGS) {
    set(SETTINGS.filter((x) => x !== n));
    await assert.rejects(hub(true).files.slot("attachments", FILE, 60), NoFiles);
    await assert.rejects(hub(true).files.store("attachments", FILE.path, FILE.mime, new Uint8Array(3)), NoFiles);
  }
});

withSettings("a link is for one file, one way, until it ends", async () => {
  set(SETTINGS);
  const { files } = hub(true), up = (await files.slot("attachments", FILE, 60))!, down = (await files.urls("attachments", [FILE.path], 60)).get(FILE.path)!;
  // Past the signature the test's database knows no file: 409 and 404.
  assert.equal((await serve(files, "PUT", up)).status, 409);
  assert.equal((await serve(files, "GET", down)).status, 404);
  assert.equal((await serve(files, "GET", down + "&download=x.png")).status, 404);
  for (const [m, u] of [["GET", up], ["PUT", down], ["GET", down.replace("f.png", "g.png")], ["GET", down.replace(/e=\d+/, "e=99999999999")], ["GET", down.replace(/&s=.*/, "")]]) {
    assert.equal((await serve(files, m, u)).status, 403, `${m} ${u}`);
  }
  assert.equal((await serve(files, "DELETE", down)).status, 405);
  const ended = (await files.urls("attachments", [FILE.path], -1)).get(FILE.path)!;
  assert.match(await (await serve(files, "GET", ended)).text(), /expired/);
  const other = hubFiles(() => Promise.resolve([FILE.path]), API, "another secret");
  assert.equal((await serve(files, "GET", (await other.urls("attachments", [FILE.path], 60)).get(FILE.path)!)).status, 403);
});

withSettings("a page is told where the ciphertext is and this one file's key, only where that is switched on", async () => {
  set(SETTINGS);
  const place = `attachments/${FILE.path}`, workspace = "cd".repeat(32), bytes = new TextEncoder().encode("abc");
  const sealed = (await seal([bytes], 3, fromHex(workspace), place))!, asked: string[] = [], real = globalThis.fetch;
  const files = hubFiles((fn) => Promise.resolve(fn === "hub_files_in_r2" ? [FILE.path] : { object: "k/attachments/w/c/f", key: workspace, mime: FILE.mime, size: 3 }), API, "secret");
  const link = `${(await files.urls("attachments", [FILE.path], 60)).get(FILE.path)!}&direct`;
  globalThis.fetch = ((url: string, init: RequestInit) => { asked.push(`${init.method} ${url} ${new Headers(init.headers).get("range")}`); return Promise.resolve(new Response(sealed.slice(0, HEAD), { status: 206 })); }) as typeof fetch;
  try {
    assert.equal(direct(), false);
    assert.equal((await serve(files, "GET", link)).status, 409);
    Deno.env.set("R2_DIRECT", "on");
    assert.equal(direct(), true);
    for (const wrong of [link.replace("f.png", "g.png"), link.replace(/&s=[^&]*/, ""), link.replace(/e=\d+/, "e=99999999999")]) assert.equal((await serve(files, "GET", wrong)).status, 403);
    assert.deepEqual(asked, []);
    const r = await serve(files, "GET", link), said = await r.json(), to = new URL(said.url);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.deepEqual(Object.keys(said).sort(), ["key", "mime", "size", "url"]);
    assert.deepEqual([to.origin + to.pathname, said.mime, said.size], ["https://r2.test/x/k/attachments/w/c/f", FILE.mime, 3]);
    assert.deepEqual(asked, [`GET ${to.origin}${to.pathname} bytes=0-35`]); // no more than the head comes through here
    const left = Number(to.searchParams.get("X-Amz-Expires"));
    assert.ok(left > 50 && left <= 60, `it ends with the link: ${left}`);
    assert.equal(to.searchParams.get("X-Amz-SignedHeaders"), "host");
    const right = await keyFor(sealed.slice(0, HEAD), 3, fromHex(workspace), place);
    assert.equal(said.key, btoa(String.fromCharCode(...right)));
    assert.ok(!JSON.stringify(said).includes(workspace) && said.key !== btoa(String.fromCharCode(...fromHex(workspace))));
  } finally {
    globalThis.fetch = real;
    Deno.env.delete("R2_DIRECT");
  }
});

Deno.test("Range headers", () => {
  const cases: [string | null, unknown][] = [[null, null], ["bytes=0-9", { start: 0, end: 9 }], ["bytes=5-", { start: 5, end: 99 }], ["bytes=-10", { start: 90, end: 99 }],
    ["bytes=-500", { start: 0, end: 99 }], ["bytes=90-500", { start: 90, end: 99 }], ["bytes=100-", "none"], ["bytes=-0", "none"], ["bytes=9-5", null], ["bytes=0-1,4-5", null], ["items=0-1", null], ["bytes=-", null]];
  for (const [range, want] of cases) assert.deepEqual(partOf(range, 100), want, String(range));
});
