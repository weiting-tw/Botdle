// deno test --allow-env --allow-net supabase/functions/api/push_test.ts
import { decode, encode, encrypt, type Item, judge, makeKeys, newKeys, owner, payload, post, pushUrl, retryAfter, type Rpc, sendDue, sign, SIZE } from "./push.ts";

function equal(got: unknown, want: unknown, what = "") {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}
async function fails(run: () => unknown, says: RegExp) {
  try {
    await run();
  } catch (e) {
    if (!says.test((e as Error).message)) throw e;
    return e as Error;
  }
  throw new Error("did not fail");
}
const utf8 = (s: string) => new TextEncoder().encode(s) as Uint8Array<ArrayBuffer>;
const read = (b: Uint8Array) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(b));

// ---- a device, written apart from push.ts: what a browser does with what it gets (RFC 8291, 8188) ----
const P256 = { name: "ECDH", namedCurve: "P-256" };
async function hmac(key: Uint8Array, ...data: Uint8Array[]) {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new Uint8Array(data.flatMap((d) => [...d]))));
}
async function device() {
  const pair = await crypto.subtle.generateKey(P256, true, ["deriveBits"]) as CryptoKeyPair;
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { keys: { p256dh: encode(pub), auth: encode(auth) }, open: (b: Uint8Array) => open(b, pair.privateKey, pub, auth) };
}
async function open(b: Uint8Array, key: CryptoKey, pub: Uint8Array, auth: Uint8Array) {
  const salt = b.slice(0, 16), size = new DataView(b.buffer, b.byteOffset).getUint32(16), sender = b.slice(21, 21 + b[20]);
  equal([b[20], size >= b.length - 86], [65, true], "header");
  const from = await crypto.subtle.importKey("raw", sender, P256, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: from }, key, 256));
  const one = new Uint8Array([1]);
  const ikm = await hmac(await hmac(auth, shared), utf8("WebPush: info\0"), pub, sender, one);
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, utf8("Content-Encoding: aes128gcm\0"), one)).slice(0, 16);
  const iv = (await hmac(prk, utf8("Content-Encoding: nonce\0"), one)).slice(0, 12);
  const aes = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, aes, b.slice(86)));
  equal(plain.at(-1), 2, "the mark of the last record");
  return plain.slice(0, -1);
}

Deno.test("encryption: the example of RFC 8291, section 5, to the byte", async () => {
  const pub = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
  const raw = decode(pub, 65)!;
  const jwk = { kty: "EC", crv: "P-256", x: encode(raw.slice(1, 33)), y: encode(raw.slice(33)), ext: true };
  const own = {
    publicKey: await crypto.subtle.importKey("jwk", jwk, P256, true, []),
    privateKey: await crypto.subtle.importKey("jwk", { ...jwk, d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw" }, P256, true, ["deriveBits"]),
  };
  const out = await encrypt(utf8("When I grow up, I want to be a watermelon"), {
    p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg",
  }, own, decode("DGv6ra1nlYgDCS1FRnbzlw", 16)!);
  equal(encode(out), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
    "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

Deno.test("encryption: only the device reads it, and no two are alike", async () => {
  const a = await device(), b = await device(), text = payload(reply);
  const one = await encrypt(text, a.keys), two = await encrypt(text, a.keys);
  equal([...await a.open(one)], [...text]);
  equal([...await a.open(two)], [...text]);
  equal([one.length, two.length], [SIZE + 103, SIZE + 103]);
  if (encode(one.slice(0, 16)) === encode(two.slice(0, 16)) || encode(one.slice(21, 86)) === encode(two.slice(21, 86))) throw new Error("salt or key used twice");
  let opened = false;
  await b.open(one).then(() => opened = true, () => {});
  equal(opened, false, "another device");
});

const channel_id = "11111111-2222-4333-8444-555555555555", site = "https://app.botdle.com";
const reply: Item = { kind: "reply", site, lang: "zh-Hant", who: "@codex", channel: "general", channel_id, count: 1 };

Deno.test("what a notification says, in both languages", () => {
  const body = (i: Partial<Item>) => read(payload({ ...reply, ...i })).notification.body;
  equal(read(payload(reply)), {
    web_push: 8030,
    notification: { title: "Botdle", body: "@codex 在 #general 回覆了你", navigate: `${site}/#c=${channel_id}`, lang: "zh-Hant", tag: `botdle:reply:${channel_id}` },
  });
  equal(read(payload({ ...reply, kind: "approval", who: null, lang: "en" })).notification, {
    title: "Botdle", body: "An approval request in #general is waiting for you", navigate: `${site}/#c=${channel_id}`, lang: "en", tag: `botdle:approval:${channel_id}`,
  });
  equal(read(payload({ kind: "test", site, lang: "en" })).notification, {
    title: "Botdle", body: "Notifications work.", navigate: `${site}/`, lang: "en", tag: "botdle:test",
  });
  equal(body({ lang: "en" }), "@codex replied to you in #general");
  equal(body({ count: 3 }), "@codex 在 #general 回覆了你 3 則");
  equal(body({ count: 3, lang: "en" }), "@codex replied to you 3 times in #general");
  equal(body({ kind: "approval" }), "#general 有一則核准請求等你決定");
  const ann = { kind: "mention", who: "Ann" } as const;
  equal(read(payload({ ...reply, ...ann })).notification, {
    title: "Botdle", body: "Ann 在 #general 提到你", navigate: `${site}/#c=${channel_id}`, lang: "zh-Hant", tag: `botdle:mention:${channel_id}`,
  });
  equal(body({ ...ann, lang: "en" }), "Ann mentioned you in #general");
  equal(body({ ...ann, count: 3 }), "Ann 在 #general 提到你 3 次");
  equal(body({ ...ann, count: 3, lang: "en" }), "Ann mentioned you 3 times in #general");
  equal(body({ ...ann, kind: "mixed", count: 3 }), "Ann 在 #general 有 3 則訊息找你");
  equal(body({ ...ann, kind: "mixed", count: 3, lang: "en" }), "Ann has 3 messages for you in #general");
  equal(read(payload({ ...reply, kind: "mixed", count: 2 })).notification.tag, `botdle:mention:${channel_id}`, "takes the place of the mention before it");
  equal(body({ kind: "test" }), "通知可以用了。");
});

Deno.test("without names: neither who nor which channel, also when they are given", () => {
  for (const kind of ["reply", "mention", "mixed", "approval"] as const) {
    for (const [lang, says] of [["zh-Hant", "有新訊息"], ["en", "You have a new message"]] as const) {
      const text = new TextDecoder().decode(payload({ ...reply, kind, lang, plain: true, count: 3 }));
      equal(JSON.parse(text).notification.body, says);
      if (/codex|general/.test(text)) throw new Error("a name in it");
    }
  }
  for (const kind of ["reply", "mention", "mixed"] as const) equal(read(payload({ ...reply, kind, who: null })).notification.body, "有新訊息", `a ${kind} of nobody known`);
});

Deno.test("a direct message: who sent it, to you or to your group, and never a channel's name", () => {
  const dm: Item = { kind: "dm", site, lang: "zh-Hant", who: "Ann", channel: null, channel_id, count: 1 };
  const says = [
    ["zh-Hant", false, 1, "Ann 傳了私訊給你"], ["zh-Hant", false, 3, "Ann 傳了 3 則私訊給你"],
    ["en", false, 1, "Ann sent you a message"], ["en", false, 3, "Ann sent you 3 messages"],
    ["zh-Hant", true, 1, "Ann 在小群組傳了訊息"], ["zh-Hant", true, 3, "Ann 在小群組傳了 3 則訊息"],
    ["en", true, 1, "Ann wrote in your group"], ["en", true, 3, "Ann wrote 3 messages in your group"],
  ] as const;
  for (const [lang, group, count, body] of says) {
    const i: Item = { ...dm, lang, group, count }, what = `${lang}, ${group ? "group" : "two people"}, ${count}`;
    equal(read(payload(i)), {
      web_push: 8030, notification: { title: "Botdle", body, navigate: `${site}/#c=${channel_id}`, lang, tag: `botdle:dm:${channel_id}` },
    }, what);
    const plainly = lang === "en" ? "You have a new message" : "有新訊息";
    for (const [more, want] of [
      [{}, body], [{ plain: true }, plainly], [{ who: null }, plainly], [{ who: undefined }, plainly], [{ who: "字".repeat(2000) }, plainly],
    ] as const) {
      // With a channel's name that should not be there, too.
      for (const channel of [null, undefined, "dm-technical"]) {
        const b = payload({ ...i, ...more, channel }), text = new TextDecoder().decode(b);
        equal([b.length, JSON.parse(text).notification.body], [SIZE, want], `${what}, ${JSON.stringify(more).slice(0, 40)}, ${channel}`);
        if (text.includes("technical")) throw new Error("the channel's name in it");
        if (want === plainly && text.includes("Ann")) throw new Error("a name in it");
      }
    }
    for (const letter of ["a", "字", "👩", '"', "\\", "\u0001"]) {
      const b = payload({ ...i, who: letter.repeat(40), count: 99 });
      equal([b.length, read(b).notification.body.split(letter.repeat(40)).length], [SIZE, 2], `${what}: a long name is whole`);
    }
  }
  const { group: _, ...unsaid } = { ...dm, group: true };
  equal(read(payload(unsaid)).notification.body, "Ann 傳了私訊給你", "a group only when it says so");
  equal(read(payload({ ...dm, locked: true, channel: "dm-technical" })), { botdle: { v: 1, kind: "new", channel: channel_id, lang: "zh-Hant" } });
});

Deno.test("🔒: no name, no words, not even the kind, and not the form a browser shows by itself", () => {
  for (const kind of ["reply", "mention", "mixed", "approval"] as const) {
    equal(read(payload({ ...reply, kind, locked: true })), { botdle: { v: 1, kind: "new", channel: channel_id, lang: "zh-Hant" } });
  }
});

Deno.test("always the same length, in any script", () => {
  const items: Item[] = [reply, { ...reply, locked: true }, { ...reply, plain: true }, { kind: "test", site, lang: "en" }];
  for (const letter of ["a", "字", "👩", '"', "\\", "\u0001"]) items.push({ ...reply, who: "@" + letter.repeat(40), channel: letter.repeat(40), count: 99 });
  for (const kind of ["mention", "mixed"] as const) {
    for (const lang of ["zh-Hant", "en"] as const) {
      for (const letter of ["a", "字", "👩", '"', "\\", "\u0001"]) {
        const long: Item = { ...reply, kind, lang, who: letter.repeat(40), channel: letter.repeat(40), count: 99 };
        items.push(long);
        equal(read(payload(long)).notification.body.split(letter.repeat(40)).length, 3, `${kind}, ${lang}: both names are whole`);
      }
    }
  }
  for (const i of items) {
    const b = payload(i);
    equal(b.length, SIZE);
    read(b);
  }
  equal(read(payload(items[6])).notification.body, `@${"👩".repeat(40)} 在 #${"👩".repeat(40)} 回覆了你 99 則`, "and nothing is cut");
  equal(read(payload({ ...reply, who: "字".repeat(2000) })).notification.body, "有新訊息", "names that don't fit are left out");
});

Deno.test("only the known push services, over https, on the usual port", () => {
  for (const ok of ["https://fcm.googleapis.com/fcm/send/abc:APA91b", "https://updates.push.services.mozilla.com/wpush/v2/gAAA", "https://web.push.apple.com/QGuQ",
    "https://wns2-by3p.notify.windows.com/w/?token=BQYAAAC%2b", "https://fcm.googleapis.com:443/x", "https://FCM.googleapis.com/x"]) {
    if (!pushUrl(ok)) throw new Error("refused: " + ok);
  }
  for (const no of ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://user:pass@fcm.googleapis.com/x", "https://user@web.push.apple.com/x",
    "https://fcm.googleapis.com/x#y", "https://fcm.googleapis.com./x", "https://evil-push.apple.com.example/x", "https://evil-push.apple.com/x", "https://push.apple.com/x",
    "https://web.push.apple.com.example/x", "https://example/web.push.apple.com", "https://example.com/?.push.apple.com", "https://example.com\\.push.apple.com/",
    "https://xfcm.googleapis.com/x", "https://a.fcm.googleapis.com/x", "https://notify.windows.com/x", "https://anotify.windows.com/x", "https://storage.googleapis.com/x",
    "https://127.0.0.1/x", "https://[::1]/x", "https://push.test/x", " https://fcm.googleapis.com/x", "https://fcm.googleapis.com/a b", "https://fcm.googleapis.com/字",
    "https://fcm.googleapis.com/" + "a".repeat(2048), "nope", "", null, 5, {}]) {
    if (pushUrl(no)) throw new Error("taken: " + no);
  }
});

Deno.test("the test's push service is taken only by its exact name, and only while it is set", async () => {
  Deno.env.set("PUSH_TEST_HOST", "push.test=127.0.0.1:9");
  try {
    equal([!!pushUrl("https://push.test/x"), !!pushUrl("https://a.push.test/x"), !!pushUrl("http://push.test/x"), !!pushUrl("https://127.0.0.1/x")], [true, false, false, false]);
    const went: string[] = [];
    const fake = ((to: string) => (went.push(to), Promise.resolve(new Response(null, { status: 201 })))) as unknown as typeof fetch;
    for (const u of ["https://push.test/a?b=c", "https://web.push.apple.com/x"]) await post({ url: pushUrl(u)!, body: utf8("x"), ttl: 1, signature: "s" }, fake);
    equal(went, ["http://127.0.0.1:9/a?b=c", "https://web.push.apple.com/x"]);
  } finally {
    Deno.env.delete("PUSH_TEST_HOST");
  }
});

Deno.test("base64url of an exact length", () => {
  const raw = crypto.getRandomValues(new Uint8Array(16)), text = encode(raw);
  equal([...decode(text, 16)!], [...raw]);
  equal([...decode(text + "==", 16)!], [...raw]);
  for (const no of [text + "A", text.slice(1), text + "=x", "+/" + text.slice(2), "", " ", null, 5, "A".repeat(9999)]) equal(decode(no, 16), null, String(no));
});

Deno.test("a signature that a push service can check, for one service and 12 hours", async () => {
  const keys = await newKeys();
  equal([decode(keys.public_key, 65)?.[0], decode(keys.private_key, 32)?.length], [4, 32]);
  if ((await newKeys()).public_key === keys.public_key) throw new Error("the same pair twice");
  const header = await sign({ ...keys, contact: "https://botdle.com" }, "https://web.push.apple.com", 1_800_000_000);
  const [, head, claims, mac, k] = header.match(/^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/)!;
  equal(k, keys.public_key);
  const part = (s: string) => JSON.parse(atob(s.replace(/-/g, "+").replace(/_/g, "/")));
  equal([part(head), part(claims)], [{ typ: "JWT", alg: "ES256" }, { aud: "https://web.push.apple.com", exp: 1_800_000_000, sub: "https://botdle.com" }]);
  const key = await crypto.subtle.importKey("raw", decode(k, 65)!, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  equal(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, decode(mac, 64)!, utf8(`${head}.${claims}`)), true);
  const e = await fails(() => sign({ ...keys, private_key: "secret-secret", contact: "x" }, "https://x", 1), /private key is not usable/);
  if (/secret-secret/.test(String(e.stack) + String(e.cause))) throw new Error("the key is in the error");
});

Deno.test("what an answer means", () => {
  const all = (s: number) => judge(s).outcome;
  equal([200, 201, 202, 204].map(all), ["sent", "sent", "sent", "sent"]);
  equal([404, 410].map(all), ["gone", "gone"]);
  equal([429, 500, 502, 503].map(all), ["retry", "retry", "retry", "retry"]);
  equal([301, 302, 307, 400, 401, 403, 413].map(all), Array(7).fill("refused"));
  equal(judge(429, "120"), { outcome: "retry", error: "http_429", retryAfter: 120 });
  equal(judge(410), { outcome: "gone", error: "http_410", retryAfter: null });
});

Deno.test("Retry-After: seconds or a date, within an hour", () => {
  const now = Date.parse("2026-12-26T10:00:00Z");
  for (const [v, want] of [["0", 0], ["90", 90], ["999999", 3600], ["Sat, 26 Dec 2026 10:02:00 GMT", 120], ["Sat, 26 Dec 2026 09:00:00 GMT", 0],
    ["Sun, 27 Dec 2026 10:00:00 GMT", 3600], ["-5", null], ["1e3", null], ["soon", null], ["Sat, nonsense", null], ["", null], [null, null]] as const) {
    equal(retryAfter(v, now), want, String(v));
  }
});

// A push service on this machine; `answer` gets what arrived.
type Seen = { path: string; headers: Headers; body: Uint8Array };
async function service(answer: (req: Seen) => Response | Promise<Response>, run: (seen: Seen[]) => Promise<void>) {
  const seen: Seen[] = [];
  const stop = new AbortController();
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, signal: stop.signal, onListen() {} }, async (req) => {
    if (req.method !== "POST") return new Response(null, { status: 405 });
    const got = { path: new URL(req.url).pathname, headers: new Headers(req.headers), body: new Uint8Array(await req.arrayBuffer()) };
    seen.push(got);
    return await answer(got);
  });
  Deno.env.set("PUSH_TEST_HOST", `push.test=127.0.0.1:${(server.addr as Deno.NetAddr).port}`);
  try {
    await run(seen);
  } finally {
    Deno.env.delete("PUSH_TEST_HOST");
    stop.abort();
    await server.finished;
  }
}
const message = (path = "x") => ({ url: pushUrl("https://push.test/" + path)!, body: utf8("x"), ttl: 60, signature: "vapid t=a, k=b" });

Deno.test("one send: its headers, and a redirect is not followed", async () => {
  await service(({ path }) => path === "/go" ? new Response(null, { status: 307, headers: { Location: "/there" } }) : new Response(null, { status: 201 }),
    async (seen) => {
      equal((await post(message())).outcome, "sent");
      const h = seen[0].headers;
      equal([h.get("ttl"), h.get("urgency"), h.get("content-encoding"), h.get("authorization"), h.get("topic")], ["60", "normal", "aes128gcm", "vapid t=a, k=b", null]);
      equal(await post(message("go")), { outcome: "refused", error: "http_307", retryAfter: null });
      equal(seen.map((s) => s.path), ["/x", "/go"]);
      for (const [ttl, sent] of [[999_999, "86400"], [-3, "0"], [NaN, "0"], [59.9, "59"]] as const) {
        await post({ ...message(), ttl });
        equal(seen.at(-1)!.headers.get("ttl"), sent);
      }
    });
});

Deno.test("one send: no answer in time, nobody there, and an answer without an end", async () => {
  let go = () => {};
  const held = new Promise<void>((r) => go = r);
  await service(async ({ path }) => {
    if (path === "/slow") await held;
    return new Response(new ReadableStream({ pull: (c) => c.enqueue(new Uint8Array(65536)) }), { status: 400 });
  }, async () => {
    equal(await post(message("slow"), fetch, 100), { outcome: "retry", error: "timeout", retryAfter: null });
    go();
    equal(await post(message("endless")), { outcome: "refused", error: "http_400", retryAfter: null });
  });
  Deno.env.set("PUSH_TEST_HOST", "push.test=127.0.0.1:1");
  try {
    // The error of fetch has the whole address in it.
    equal(await logged(async () => equal(await post(message()), { outcome: "retry", error: "network", retryAfter: null })), "");
  } finally {
    Deno.env.delete("PUSH_TEST_HOST");
  }
});

// ---- with a database that only says what it is told to ----
type Calls = [string, Record<string, any>][];
function database(answers: Record<string, (args: any) => unknown>): { rpc: Rpc; calls: Calls; of: (fn: string) => any[] } {
  const calls: Calls = [];
  return {
    calls, of: (fn) => calls.filter((c) => c[0] === fn).map((c) => c[1]),
    rpc: (fn, args) => {
      calls.push([fn, args]);
      return Promise.resolve().then(() => answers[fn]?.(args) ?? null);
    },
  };
}
async function logged(run: () => Promise<unknown>): Promise<string> {
  const real = console.error, lines: string[] = [];
  console.error = (...a: unknown[]) => lines.push(a.map((x) => x instanceof Error ? x.stack : typeof x === "string" ? x : JSON.stringify(x)).join(" "));
  try {
    await run();
  } finally {
    console.error = real;
  }
  return lines.join("\n");
}
const CONTACT = "https://botdle.com";

Deno.test("sending what is due: every message has its own outcome, and nothing secret is logged", async () => {
  const keys = await newKeys(), d = await device();
  const status: Record<string, number> = { "/ok": 201, "/ok2": 201, "/dm": 201, "/gone": 410, "/busy": 429, "/bad": 403 };
  await service(({ path }) => new Response("BadJwtToken", { status: status[path], headers: path === "/busy" ? { "Retry-After": "300" } : {} }), async (seen) => {
    const item = (id: number, endpoint: string, more = {}) => ({
      ...reply, id, attempt: 2, ttl: 100, plain: false, locked: false, subscription: { endpoint, ...d.keys }, ...more,
    });
    const items = [item(1, "https://push.test/ok"), item(2, "https://push.test/gone"), item(3, "https://push.test/busy"), item(4, "https://push.test/bad"),
      item(5, "https://hidden.example/address"), item(6, "https://push.test/ok", { subscription: { endpoint: "https://push.test/ok", p256dh: "broken", auth: "broken" } }),
      item(7, "https://push.test/ok2", { locked: true, who: null, channel: null }),
      item(8, "https://push.test/dm", { kind: "dm", who: "Ann", channel: null, group: true, count: 2 })];
    const rounds = [items, []];
    const db = database({
      hub_push_claim: () => ({ ...keys, contact: CONTACT, signatures: {}, items: rounds.shift() }),
      hub_push_result: ({ p_id }) => {
        if (p_id === 1) throw new Error("no database for https://push.test/ok");
      },
    });
    let sum;
    const log = await logged(async () => sum = await sends(db.rpc, "db-key"));
    equal(sum, { claimed: 8, again: 0 });
    equal(db.of("hub_push_result").sort((a, b) => a.p_id - b.p_id).map((r) => [r.p_key, r.p_id, r.p_attempt, r.p_outcome, r.p_error, r.p_retry_after]), [
      ["db-key", 1, 2, "sent", null, null], ["db-key", 2, 2, "gone", "http_410", null], ["db-key", 3, 2, "retry", "http_429", 300], ["db-key", 4, 2, "refused", "http_403", null],
      ["db-key", 5, 2, "refused", "host", null], ["db-key", 6, 2, "refused", "encrypt", null], ["db-key", 7, 2, "sent", null, null],
      ["db-key", 8, 2, "sent", null, null]]);
    const at = (path: string) => seen.filter((s) => s.path === path);
    equal([at("/ok").length, at("/ok2").length, at("/dm").length, seen.length], [1, 1, 1, 6]);
    equal(read(await d.open(at("/ok")[0].body)).notification.body, "@codex 在 #general 回覆了你");
    equal(read(await d.open(at("/ok2")[0].body)).botdle.kind, "new");
    equal(read(await d.open(at("/dm")[0].body)).notification.body, "Ann 在小群組傳了 2 則訊息", "what the database says about a group gets there");
    equal(new Set(seen.map((s) => s.headers.get("authorization"))).size, 1, "one signature for one service");
    const saved = db.of("hub_push_signature_save");
    equal([saved.length, saved[0].p_key, saved[0].p_host, saved[0].p_header], [1, "db-key", "push.test", seen[0].headers.get("authorization")]);
    equal(JSON.parse(atob(saved[0].p_header.split(".")[1].replaceAll("-", "+").replaceAll("_", "/"))).aud, "https://push.test", "signed for the service, not for the address");
    const hours = (Date.parse(saved[0].p_expires_at) - Date.now()) / 3_600_000;
    if (hours < 11.9 || hours > 12) throw new Error("kept for " + hours);
    for (const secret of ["/ok", "/gone", "/busy", "/bad", "/address", "BadJwt", "db-key", "vapid", d.keys.p256dh, d.keys.auth, keys.private_key, "codex"]) {
      if (log.includes(secret)) throw new Error(`logged: ${secret}\n${log}`);
    }
    if (!/delivery 2 push\.test http_410/.test(log) || !/delivery 5 unknown host host/.test(log)) throw new Error(log);
  });
});

// One call, with what goes on after its answer; again: how often it asked to be called again.
async function sends(rpc: Rpc, key: string) {
  const work: Promise<void>[] = [];
  let again = 0;
  const { claimed } = await sendDue(rpc, key, (w) => void work.push(w), () => Promise.resolve(again++));
  await Promise.all(work);
  return { claimed, again };
}

Deno.test("the answer waits for no push service: the calls of other features wait behind it", async () => {
  const keys = await newKeys(), d = await device();
  let free = () => {};
  const slow = new Promise<void>((done) => free = done);
  await service(async () => (await slow, new Response(null, { status: 201 })), async () => {
    const items = [{ ...reply, id: 1, attempt: 1, ttl: 1, subscription: { endpoint: "https://push.test/x", ...d.keys } }], work: Promise<void>[] = [];
    const db = database({ hub_push_claim: () => ({ ...keys, contact: CONTACT, signatures: {}, items: items.splice(0) }) });
    equal(await sendDue(db.rpc, "k", (w) => void work.push(w), () => Promise.resolve()), { claimed: 1 });
    equal([work.length, db.of("hub_push_result").length], [1, 0], "answered, and still sending");
    free();
    await work[0];
    equal([db.of("hub_push_result")[0].p_outcome, db.of("hub_push_claim").length], ["sent", 1], "fewer than asked for: no second claim");
  });
});

Deno.test("many are due: 100 in one call, then it is called again for the rest", async () => {
  const keys = await newKeys(), d = await device();
  await service(() => new Response(null, { status: 201 }), async (seen) => {
    const run = async (n: number) => {
      const items = Array.from({ length: n }, (_, i) => ({ ...reply, id: i + 1, attempt: 1, ttl: 1, subscription: { endpoint: "https://push.test/x", ...d.keys } }));
      const db = database({ hub_push_claim: (p: any) => ({ ...keys, contact: CONTACT, signatures: {}, items: items.splice(0, p.p_limit) }) }), before = seen.length;
      const { again } = await sends(db.rpc, "k");
      return [seen.length - before, items.length, again, db.of("hub_push_claim").length];
    };
    equal(await run(130), [100, 30, 1, 5]);
    equal(await run(45), [45, 0, 0, 3]);
    equal(await run(40), [40, 0, 0, 3]);
  });
});

Deno.test("a claim that fails later on ends only that call, and says nothing of the error", async () => {
  const keys = await newKeys(), d = await device();
  await service(() => new Response(null, { status: 201 }), async (seen) => {
    let n = 0;
    const db = database({
      hub_push_claim: () => {
        if (n++) throw new Error("secret detail");
        return { ...keys, contact: CONTACT, signatures: {}, items: Array.from({ length: 20 }, (_, i) => ({ ...reply, id: i + 1, attempt: 1, ttl: 1, subscription: { endpoint: "https://push.test/x", ...d.keys } })) };
      },
    });
    const log = await logged(() => sends(db.rpc, "k"));
    equal([seen.length, db.of("hub_push_result").length, /stopped early/.test(log), log.includes("secret")], [20, 20, true, false]);
  });
});

Deno.test("a kept signature is used, one that has ended is not, and one that can't be kept is not sent", async () => {
  const keys = await newKeys(), d = await device();
  await service(() => new Response(null, { status: 201 }), async (seen) => {
    const run = async (expires: number, save: () => unknown) => {
      const items = [{ ...reply, id: 1, attempt: 1, ttl: 1, subscription: { endpoint: "https://push.test/x", ...d.keys } }];
      const signatures = { "push.test": { header: "vapid t=kept, k=kept", expires_at: new Date(Date.now() + expires).toISOString() } };
      const db = database({ hub_push_claim: () => ({ ...keys, contact: CONTACT, signatures, items: items.splice(0) }), hub_push_signature_save: save });
      await logged(() => sends(db.rpc, "k"));
      return db;
    };
    equal((await run(600_000, () => null)).of("hub_push_signature_save").length, 0);
    equal(seen.at(-1)!.headers.get("authorization"), "vapid t=kept, k=kept");
    equal((await run(-1000, () => null)).of("hub_push_signature_save").length, 1);
    equal([seen.length, seen.at(-1)!.headers.get("authorization") === "vapid t=kept, k=kept"], [2, false]);
    const db = await run(-1000, () => {
      throw new Error("no");
    });
    equal([seen.length, db.of("hub_push_result")[0].p_outcome, db.of("hub_push_result")[0].p_error], [2, "retry", "signature"]);
  });
});

Deno.test("nothing due: nothing else is asked for; a wrong key ends it", async () => {
  const db = database({ hub_push_claim: () => ({ items: [] }) });
  equal([await sends(db.rpc, "k"), db.calls.length], [{ claimed: 0, again: 0 }, 1]);
  const no = database({
    hub_push_claim: () => {
      throw new Error("push_unauthorized");
    },
  });
  await fails(() => sends(no.rpc, "wrong"), /push_unauthorized/);
});

Deno.test("the key pair: saved, and the private key is not in the answer", async () => {
  const db = database({ hub_push_keys_save: () => ({ saved: false, public_key: "the one in use" }) });
  equal(await makeKeys(db.rpc, "k"), { saved: false, public_key: "the one in use" });
  const { p_public, p_private } = db.of("hub_push_keys_save")[0];
  equal([p_public.length, p_private.length], [87, 43]);
});

const person = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", login = "99999999-bbbb-4ccc-8ddd-eeeeeeeeeeee";
Deno.test("turning it on: only what a browser would send gets to the database", async () => {
  const d = await device(), hub = (await newKeys()).public_key;
  const good = { endpoint: "https://web.push.apple.com/x", ...d.keys, vapid_key: hub, origin: site, lang: "en" };
  const db = database({ hub_push_subscribe: () => ({ ok: true }) });
  // The login and the person of the body are not looked at.
  equal(await owner(db.rpc, "subscribe", person, login, { ...good, session_id: "x", user_id: "y", p256dh: good.p256dh + "=" }), { ok: true });
  equal(db.of("hub_push_subscribe"), [{
    p_user_id: person, p_session_id: login, p_endpoint: good.endpoint, p_p256dh: good.p256dh, p_auth: good.auth, p_vapid_key: hub, p_origin: site, p_lang: "en",
  }]);
  const flipped = decode(good.p256dh, 65)!, compressed = decode(good.p256dh, 65)!;
  flipped[64] ^= 1;
  compressed[0] = 2;
  for (const [change, says] of [[{ endpoint: "https://example.com/x" }, /^push_host/], [{ endpoint: undefined }, /^push_host/], [{ p256dh: encode(flipped) }, /p256dh/],
    [{ p256dh: encode(compressed) }, /p256dh/], [{ p256dh: "A".repeat(87) }, /p256dh/], [{ p256dh: null }, /p256dh/], [{ auth: good.auth + "AA" }, /auth/], [{ auth: 5 }, /auth/],
    [{ vapid_key: "x" }, /vapid_key/], [{ lang: "zh" }, /lang/], [{ lang: undefined }, /lang/], [{ origin: undefined }, /origin/], [{ origin: ["x"] }, /origin/]] as const) {
    const e = await fails(() => owner(db.rpc, "subscribe", person, login, { ...good, ...change }), says) as any;
    equal(e.status, 400);
  }
  for (const session of [undefined, null, "", "x", {}]) equal((await fails(() => owner(db.rpc, "subscribe", person, session, good), /^push_session/) as any).status, 401);
  equal(db.calls.length, 1);
});

Deno.test("the other settings", async () => {
  const db = database({ hub_push_settings: () => ({ hide_names: true }) });
  equal(await owner(db.rpc, "settings", person, login, { hide_names: true }), { hide_names: true });
  await owner(db.rpc, "mute", person, login, { channel_id, muted: false });
  await owner(db.rpc, "unsubscribe", person, login, { endpoint: "https://gone.example/x" });
  const who = { p_user_id: person, p_session_id: login };
  equal(db.calls, [["hub_push_settings", { ...who, p_hide_names: true }], ["hub_push_mute", { ...who, p_channel_id: channel_id, p_muted: false }],
    ["hub_push_unsubscribe", { p_user_id: person, p_endpoint: "https://gone.example/x" }]]);
  for (const [what, b] of [["settings", {}], ["settings", { hide_names: "yes" }], ["mute", { channel_id, muted: 1 }], ["mute", { channel_id: "x", muted: true }],
    ["unsubscribe", {}], ["test", {}], ["test", { endpoint: "x".repeat(2049) }]] as const) {
    equal((await fails(() => owner(db.rpc, what, person, login, b), /^push_malformed/) as any).status, 400);
  }
  equal((await fails(() => owner(db.rpc, "nope", person, login, {}), /no such/) as any).status, 404);
});

Deno.test("a test notification: sent at once, and says what came of it", async () => {
  const keys = await newKeys(), d = await device(), endpoint = "https://push.test/mine";
  let status = 201;
  await service(() => new Response(null, { status }), async (seen) => {
    const db = database({ hub_push_test: () => ({ ...keys, contact: CONTACT, signatures: {}, site, lang: "en", subscription: { endpoint, ...d.keys } }) });
    const go = () => owner(db.rpc, "test", person, login, { endpoint });
    equal(await go(), { ok: true });
    equal(read(await d.open(seen[0].body)).notification.body, "Notifications work.");
    equal(db.of("hub_push_test_signature")[0].p_host, "push.test");
    status = 410;
    await logged(async () => equal((await fails(go, /^push_gone/) as any).status, 404));
    for (status of [403, 500]) await logged(async () => equal((await fails(go, /^push_refused/) as any).status, 502));
    equal(db.of("hub_push_test_result").map((r) => r.p_outcome), ["sent", "gone"]);
  });
});
