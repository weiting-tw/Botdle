// deno test --allow-env --allow-net supabase/functions/mcp/webhook_test.ts
import { BadUrl, checkUrl, isPublicAddress, readResponse, secretBytes, send, SendFailed, sign } from "./webhook.ts";

function equal(got: unknown, want: unknown, what = "") {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}
async function failsWith(run: () => unknown, type: any, message?: string) {
  try {
    await run();
  } catch (e) {
    if (!(e instanceof type)) throw e;
    if (message) equal((e as Error).message, message);
    return;
  }
  throw new Error("did not fail");
}

Deno.test("only public addresses pass", () => {
  for (const ip of ["0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "127.9.9.9", "169.254.169.254", "172.16.0.1", "172.31.255.255",
    "192.0.0.1", "192.168.1.1", "198.18.0.1", "224.0.0.1", "255.255.255.255", "::", "::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1",
    "::ffff:a9fe:a9fe", "::127.0.0.1", "64:ff9b::7f00:1", "64:ff9b::169.254.169.254", "2002:7f00:1::", "2001::1", "2001:db8::1", "fc00::1",
    "fd00:ec2::254", "fe80::1", "fec0::1", "ff02::1", "not-an-ip", "1.2.3"]) equal(isPublicAddress(ip), false, ip);
  for (const ip of ["1.1.1.1", "8.8.8.8", "172.32.0.1", "172.15.0.1", "100.128.0.1", "2606:4700:10::6814:179a", "2a00:1450:4001:80b::200e"]) {
    equal(isPublicAddress(ip), true, ip);
  }
});

Deno.test("URLs that are refused without looking up a name", async () => {
  for (const url of ["http://example.com/", "ftp://example.com/", "https://127.0.0.1/", "https://10.0.0.5/", "https://192.168.0.1/",
    "https://169.254.169.254/latest/meta-data", "https://[::1]/", "https://[::ffff:127.0.0.1]/", "https://[fd00::1]/", "https://2130706433/",
    "https://0x7f.1/", "https://0177.0.0.1/", "https://127.1/", "https://user:pass@example.com/", "https://example.com/#x", "nope", 5, null,
    "https://example.com/" + "a".repeat(2048)]) await failsWith(() => checkUrl(url), BadUrl);
  equal(checkUrl("https://example.com:8443/a?b=c").host, "example.com:8443");
});

const message = {
  url: "https://hook.example/x", subscriptionId: "sub_1", secrets: ["whsec_" + btoa("k".repeat(32))], webhookId: "msg_1", body: "{}",
};

// A plain listener: any connection to it is recorded.
async function withListener(serve: (c: Deno.Conn) => unknown, run: (port: number, count: () => number) => Promise<void>) {
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  let n = 0;
  const conns: Deno.Conn[] = [];
  const loop = (async () => {
    for await (const c of l) {
      n++;
      conns.push(c);
      serve(c);
    }
  })();
  try {
    await run((l.addr as Deno.NetAddr).port, () => n);
  } finally {
    l.close();
    await loop.catch(() => {});
    for (const c of conns) try { c.close(); } catch { /* closed */ }
  }
}

Deno.test("a name that resolves to an internal address is refused, with no connection", async () => {
  await withListener(() => {}, async (port, count) => {
    const url = `https://hook.example:${port}/`;
    for (const ips of [["127.0.0.1"], ["::1"], ["8.8.8.8", "127.0.0.1"], ["::ffff:127.0.0.1"]]) {
      await failsWith(() => send({ ...message, url }, false, { resolve: () => Promise.resolve(ips) }), BadUrl);
    }
    equal(count(), 0, "connections");
  });
});

Deno.test("DNS rebinding: a name that was public at first is refused once it points inside", async () => {
  await withListener(() => {}, async (port, count) => {
    let lookups = 0;
    const resolve = () => Promise.resolve([lookups++ === 0 ? "8.8.8.8" : "127.0.0.1"]);
    const url = `https://hook.example:${port}/`;
    // Allowed to try the public address, where nobody answers for this name.
    await failsWith(() => send({ ...message, url }, false, { resolve, timeoutMs: 300 }), SendFailed);
    await failsWith(() => send({ ...message, url }, false, { resolve, timeoutMs: 300 }), BadUrl);
    equal([lookups, count()], [2, 0], "one lookup per send, no connection inside");
  });
});

Deno.test("a name without an address, and a lookup that hangs", async () => {
  await failsWith(() => send(message, false, { resolve: () => Promise.resolve([]) }), SendFailed, "connection_refused");
  await failsWith(() => send(message, false, { resolve: () => new Promise(() => {}), timeoutMs: 50 }), SendFailed, "timeout");
});

Deno.test("Standard Webhooks signature", async () => {
  // Example from the Standard Webhooks spec's reference libraries.
  equal(await sign(["whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"], "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}'),
    "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  equal((await sign([message.secrets[0], "whsec_" + btoa("o".repeat(24))], "a", 1, "x")).split(" ").length, 2);
});

Deno.test("signing secrets", () => {
  for (const n of [24, 32, 64]) equal(secretBytes("whsec_" + btoa("x".repeat(n)))?.length, n);
  for (const s of ["whsec_" + btoa("x".repeat(23)), "whsec_" + btoa("x".repeat(65)), btoa("x".repeat(32)), "whsec_", "whsec_!!", "whsec_a b", null, 1]) {
    equal(secretBytes(s), null, String(s));
  }
});

const bytes = (parts: string[]) => {
  const q = parts.map((p) => new TextEncoder().encode(p));
  return () => Promise.resolve(q.shift() ?? null);
};
Deno.test("reading a response", async () => {
  const read = (...p: string[]) => readResponse(bytes(p), true);
  equal(await read("HTTP/1.1 200 OK\r\nContent-Le", "ngth: 2\r\n\r\nhi", "ignored"), { status: 200, body: "hi" });
  equal(await read("HTTP/1.1 200 OK\r\n\r\nh", "i"), { status: 200, body: "hi" });
  equal(await read("HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n"), { status: 204, body: "" });
  equal(await read("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n", "2;x=y\r\nde\r\n0\r\n\r\n"), { status: 200, body: "abcde" });
  equal(await readResponse(bytes(["HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1/\r\n\r\n"]), false), { status: 302, body: "" });
  await failsWith(() => read("garbage\r\n\r\n"), SendFailed);
  await failsWith(() => read("HTTP/1.1 200 OK\r\n"), SendFailed);
  const endless = () => Promise.resolve(new Uint8Array(8192).fill(97));
  await failsWith(() => readResponse(endless, true), SendFailed);
  let first = true;
  await failsWith(() => readResponse(() => first ? (first = false, Promise.resolve(new TextEncoder().encode("HTTP/1.1 200 OK\r\n\r\n"))) : endless(), true), SendFailed);
});
