// Shows the notifications that arrive while Botdle is closed, and opens the channel when one is pressed. And hands
// a video or recording that the page decrypts (files.js) to its player.
// Registered by push.js, for whoever switched notifications on, and by files.js, when there is something to play. It
// answers no other request and keeps nothing: the page always comes from the network, so an old one can't get stuck here.
// The only code at a fixed address, without a version folder (scripts/publish-web.mjs): a browser looks for
// a newer one there by itself. So it can't import anything, and has its few words in both languages here.
const WORDS = { "zh-Hant": "有新訊息", en: "You have a new message" };
const CHANNEL = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const home = () => new URL("./", self.registration.scope).href;

const langOf = (said) => Object.hasOwn(WORDS, said ?? "") ? said : /^(zh|yue|cmn)\b/i.test(self.navigator?.language ?? "") ? "zh-Hant" : "en";
// Only ever a channel or the start of Botdle itself, whatever the notification says.
function ownAddress(to) {
  const [at, id] = String(to).split("#c=");
  return at === home() && CHANNEL.test(id) ? `${home()}#c=${id.toLowerCase()}` : home();
}
// What arrived, as { body, lang, tag, url }. Two kinds, see "Payload" in docs/push-notifications.md: one with its
// words, which newer Safari and Firefox show without this file, and the one of 🔒 channels, whose words are made here.
// Of anything else, also of what can't be read, it still says that there is something: a push
// that shows nothing makes Safari take the permission away.
function read(event) {
  let data = null;
  try { data = event.data?.json(); } catch { /* not ours, or broken on the way */ }
  const n = data?.web_push === 8030 ? data.notification : null;
  if (typeof n?.body === "string" && n.body) {
    return { body: n.body, lang: langOf(n.lang), tag: /^botdle:/.test(n.tag) ? n.tag : "botdle:new", url: ownAddress(n.navigate) };
  }
  const { channel, lang } = data?.botdle ?? {}, known = typeof channel === "string" && CHANNEL.test(channel), said = langOf(lang);
  return { body: WORDS[said], lang: said, tag: known ? `botdle:new:${channel}` : "botdle:new", url: known ? `${home()}#c=${channel.toLowerCase()}` : home() };
}

// A new version takes over at once: there is nothing here that an open page could lose.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  const { body, lang, tag, url } = read(event);
  event.waitUntil(self.registration.showNotification("Botdle", {
    body, lang, tag, data: { url }, icon: "icons/icon-192.png", badge: "icons/badge-96.png",
    renotify: true, // the one with the same tag is replaced: this one is news too
  }));
});

// What a page answers; false when it says nothing in time, as one does that doesn't know the question.
function ask(page, what, ms) {
  return new Promise((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (e) => done(e.data === true);
    setTimeout(done, ms, false);
    page.postMessage(what, [port2]);
  });
}
async function open(url) {
  const channel = new URLSearchParams(new URL(url).hash.slice(1)).get("c");
  const pages = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).filter((c) => c.url.split(/[?#]/)[0] === home());
  const front = (c) => c.focused ? 0 : c.visibilityState === "visible" ? 1 : 2;
  pages.sort((a, b) => front(a) - front(b));
  // Of several tabs, one that has the channel's workspace open; the others stay in theirs. Not asked for long: the press
  // allows a page to come to the front only for a moment.
  const have = channel && pages.length > 1 ? await Promise.all(pages.map((c) => ask(c, { botdle: "has", channel }, 300))) : [];
  const page = pages[Math.max(0, have.indexOf(true))];
  if (!page) return self.clients.openWindow(channel ? `${url}&told` : url); // the page then looks for what it was about
  await page.focus().catch(() => {}); // first: the press allows it only for a moment
  // It changes the channel itself and keeps what is typed. An older one that doesn't know the question is sent to the
  // address, where only the part after the # is new.
  if (!channel || await ask(page, { botdle: "open", channel }, 1000)) return;
  return page.navigate(url).catch(() => self.clients.openWindow(url));
}
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(ownAddress(event.notification.data?.url)));
});

// ---- what a player on the page asks for ----
// Only the page that shows it knows the file behind opened/<id>, and has its key: it hands over the parts, already open.
const OPENED = () => new URL("opened/", self.registration.scope).href;
self.addEventListener("message", (event) => { if (event.data?.botdle === "plays") event.ports[0]?.postMessage(true); });
self.addEventListener("fetch", (event) => {
  const { url, method, mode } = event.request;
  if (method === "GET" && url.startsWith(OPENED())) event.respondWith(mode === "navigate" ? new Response(null, { status: 404 }) : played(event, url.slice(OPENED().length)));
});
async function played({ request, clientId }, id) {
  const page = clientId && await self.clients.get(clientId), { port1, port2 } = new MessageChannel();
  const answer = () => new Promise((done) => { port1.onmessage = (e) => done(e.data); setTimeout(done, 60000, "broken"); });
  const begins = answer();
  page?.postMessage({ botdle: "play", id, range: request.headers.get("range") }, [port2]);
  const said = page ? await begins : null;
  const leave = () => { port1.postMessage("stop"); port1.close(); };
  if (!said?.status) { leave(); return new Response(null, { status: 404 }); }
  const headers = { ...said.headers, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" };
  if (said.status === 416) { leave(); return new Response(null, { status: 416, headers }); }
  return new Response(new ReadableStream({
    async pull(c) {
      const part = answer();
      port1.postMessage("more");
      const got = await part;
      if (got instanceof Uint8Array) return c.enqueue(got);
      leave();
      if (got === null) c.close(); else c.error(new Error("the page gave no more"));
    },
    cancel: leave,
  }, { highWaterMark: 0 }), { status: said.status, headers });
}
