// The page at the old address: goes on to the same place at the new one, with what is after ? and #
// (an invite, a sign-in, an agent's request). It stays, and says why, where that is not enough: in the
// installed app, and in a browser that has keys for 🔒 channels.
import { lang, onLang } from "./i18n.js";
import { identityOwners } from "./e2e/store.js";

const TEXT = {
  "zh-Hant": {
    title: "Botdle 搬到新網址了",
    go: "前往 {host}",
    app: "請用瀏覽器打開新網址，登入後再加到主畫面一次。新的能用了，再刪掉這個舊的。",
    keys: "這個瀏覽器裡有 🔒 頻道的鑰匙，不會跟著搬過去。先準備好救援碼，在新網址登入後輸入就能打開。",
    left: "救援碼不見了，先回舊網頁換一組。新網址打得開之後，也回舊網頁登出，把這裡的鑰匙刪掉。",
    old: "打開舊網頁",
  },
  en: {
    title: "Botdle has moved",
    go: "Go to {host}",
    app: "Open the new address in your browser, sign in, and add it to your Home Screen again. Once that works, delete this old one.",
    keys: "This browser has your keys for 🔒 channels, and they don't move with you. Have your recovery code ready: sign in at the new address and enter it there.",
    left: "Lost the code? Make a new one on the old page first. Once the new address works, sign out on the old page too, which deletes the keys here.",
    old: "Open the old page",
  },
};
const $ = (id) => document.getElementById(id), go = $("go"), to = go.href;
const aim = () => { go.href = to + location.search + location.hash; };
aim();
addEventListener("hashchange", aim); // another invite, opened in this tab

const app = !!(navigator.standalone || matchMedia("(display-mode: standalone)").matches);
// Only the main page asks: a sign-in for an agent, or the page about Botdle, needs no keys.
const keys = !!$("old").getAttribute("href") && (await identityOwners().catch(() => [])).length > 0; // storage may be blocked
if (!app && !keys) location.replace(go.href);
else {
  if (app) go.target = "_blank";
  const draw = () => {
    const text = TEXT[lang] ?? TEXT.en;
    document.title = $("title").textContent = text.title;
    go.textContent = text.go.replace("{host}", new URL(to).host);
    $("why").textContent = [app && text.app, keys && text.keys].filter(Boolean).join("\n");
    $("keys").textContent = text.left;
    $("old").textContent = text.old;
  };
  draw(); onLang(draw);
  $("why").hidden = document.querySelector(".lang").hidden = false;
  $("keys").hidden = $("old").hidden = !keys;
}
