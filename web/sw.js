// Shows the notifications that arrive while Botdle is closed, and opens the channel when one is pressed.
// Registered by push.js, only for whoever switched notifications on. It answers no requests and keeps
// nothing: the page always comes from the network, so an old one can't get stuck here.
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

// An open page changes the channel itself and keeps what is typed. It says that it did; an older one that
// doesn't know the question is sent to the address, where only the part after the # is new.
function told(page, channel) {
  return new Promise((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => done(true);
    setTimeout(done, 1000, false);
    page.postMessage({ botdle: "open", channel }, [port2]);
  });
}
async function open(url) {
  const channel = new URLSearchParams(new URL(url).hash.slice(1)).get("c");
  const pages = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).filter((c) => c.url.split(/[?#]/)[0] === home());
  const page = pages.find((c) => c.focused) ?? pages.find((c) => c.visibilityState === "visible") ?? pages[0];
  if (!page) return self.clients.openWindow(url);
  await page.focus().catch(() => {}); // first: the press allows it only for a moment
  if (!channel || await told(page, channel)) return;
  return page.navigate(url).catch(() => self.clients.openWindow(url));
}
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(ownAddress(event.notification.data?.url)));
});
