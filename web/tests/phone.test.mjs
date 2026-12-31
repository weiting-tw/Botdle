// Botdle on the home screen: the manifest, who is told how to install it
// (web/phone.js), and signing in with a pasted link (web/app.js).
//   cd web/tests && npm install jsdom@25 && node phone.test.mjs
import { JSDOM } from "jsdom";
import { createHash } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const results = [];
const check = (n, ok, info = "") => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${ok ? "" : `  ${info}`}`); };
// Every open() is a page of its own, but they all share these globals: a timer of the one before must not reach into the
// next (its countdown would lock that one's button again).
const timer = globalThis.setTimeout;
let pages = 0;
globalThis.setTimeout = (f, ms, ...more) => { const page = pages; return timer(() => { if (page === pages) f(...more); }, ms); };
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// --- the manifest, with its addresses read the way a browser reads them
const HOME = "https://weiting-tw.github.io/Botdle/", at = `${HOME}icons/site.webmanifest`;
const m = JSON.parse(fs.readFileSync(dir + "icons/site.webmanifest", "utf8"));
const start = new URL(m.start_url, at).href, scope = new URL(m.scope, at).href;
check("the app starts in the chat", start === HOME, start);
check("its scope is the site under /Botdle/", scope === HOME, scope);
// An id is read from the origin of start_url, not from where the manifest is.
check("its id is under /Botdle/ too", new URL(m.id, new URL(start).origin).href === HOME, m.id);
check("about and oauth/consent stay in the app", ["about/", "oauth/consent/?authorization_id=1"].every((p) => new URL(p, HOME).href.startsWith(scope)));
check("it opens in its own window", m.display === "standalone" && !m.prefer_related_applications);
check("it has a name", m.name === "Botdle" && m.short_name === "Botdle");
for (const i of m.icons) {
  const url = new URL(i.src, at).href, file = dir + url.slice(HOME.length).split("?")[0];
  const png = url.startsWith(HOME) && fs.existsSync(file) && fs.readFileSync(file);
  check(`${i.src} is there and as large as it says`, png && `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}` === i.sizes, url);
}
check("there is a 192 and a 512 icon Chrome accepts, and maskable ones", ["192x192", "512x512"].every((s) => m.icons.some((i) => i.sizes === s && !i.purpose) && m.icons.some((i) => i.sizes === s && i.purpose === "maskable")));
// Chrome keeps the pictures of an installed app until their addresses in the manifest change; what is behind an
// address it never compares. So a changed picture needs the next ?v=, and here that number with the new hash.
const DRAWN = { v: 2, sha256: "16ff1218108943c2bbd1ed307f290a352af41d7d05517d92f84ef152440398e3" };
const drawn = createHash("sha256"); for (const i of m.icons) drawn.update(fs.readFileSync(`${dir}icons/${i.src.split("?")[0]}`));
const sha256 = drawn.digest("hex");
check("the pictures have a number, and are the ones it was given for: when they change, add one to ?v= and note both here", m.icons.every((i) => i.src.endsWith(`.png?v=${DRAWN.v}`)) && sha256 === DRAWN.sha256, `${m.icons.map((i) => i.src).join()} ${sha256}`);
// A browser that knows SVG shows that one in the tab, where three bots are too small to be seen.
// Each link is followed from where the page is published, so that one folder too few or too many is found.
for (const [page, ...places] of [["web/index.html", ""], ["web/about/index.html", "about/"], ["web/oauth/consent/index.html", "oauth/consent/"], ["scripts/moved/index.html", "", "about/", "oauth/consent/"], ["scripts/policies/page.html", "privacy/"], ["scripts/licenses/page.html", "licenses/"]]) for (const place of places) {
  const text = fs.readFileSync(`${dir}../${page}`, "utf8").replaceAll("{{up}}", "../".repeat(place.split("/").length - 1));
  const links = [...text.matchAll(/<link rel="(icon|apple-touch-icon)" href="([^"]+)"/g)].map(([, , href]) => new URL(href, HOME + place).href);
  const beside = [...text.matchAll(/<img src="([^"]*icons\/[^"]+)" alt="" width="(\d+)" height="\2">(?:<b>|<strong>)?Botdle/g)].map(([, src, size]) => `${new URL(src, HOME + place).href} ${size >= 24}`);
  check(`${page}${places.length > 1 ? ` at /${place}` : ""}: beside the name are the three bots, large enough to be told apart`, beside.join() === `${HOME}icons/icon.svg true`, beside.join());
  check(`${page}${places.length > 1 ? ` at /${place}` : ""}: the tab has the picture of one bot, and every picture is where the page says`, links.join() === ["favicon.ico", "icons/tab.svg", "icons/apple-touch-icon.png"].map((f) => HOME + f).join() && links.every((l) => fs.existsSync(dir + l.slice(HOME.length))), links.join());
}
// Safari and others know only favicon.ico: that one stays at one bot too, whatever the pictures beside the name are.
// browser.mjs compares what is in it with tab.svg; a new hash here needs a look at it in a tab.
const heads = (f) => fs.readFileSync(`${dir}icons/${f}`, "utf8").match(/<rect width="28"/g).length - (f === "icon.svg"); // in icon.svg one more, in the mask
check("tab.svg has one bot, icon.svg three", heads("tab.svg") === 1 && heads("icon.svg") === 3, [heads("tab.svg"), heads("icon.svg")]);
check("favicon.ico is the one with one bot", createHash("sha256").update(fs.readFileSync(`${dir}favicon.ico`)).digest("hex") === "fe09f272c7bc4e85ed4ab6f712e7e23b2b0fa85eba8c95bbc792f8781fe574dd");
for (const page of ["index.html", "about/index.html", "oauth/consent/index.html"]) {
  const href = fs.readFileSync(dir + page, "utf8").match(/<link rel="manifest" href="([^"]+)">/)?.[1];
  check(`${page} points at it, at an address that never changes`, new URL(href, HOME + page).href === at, href);
}

// --- the page, opened anew on some device
// As published: scripts/publish-web.mjs puts the number on, the source page has none.
const html = fs.readFileSync(dir + "index.html", "utf8").replace('src="app.js"', 'src="app.js?v=81"');
const src = fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replaceAll("setInterval(", "(() => {})(");
const UA = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  android: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36",
};
const logged = [];
for (const k of ["log", "error", "warn", "info", "debug"]) { const real = console[k]; console[k] = (...a) => { logged.push(a.map((x) => x?.stack ?? String(x)).join(" ")); if (k === "log") real(...a); }; }
let w, d, $, verify, served, sent, reloads, asks;
async function open({ ua = UA.iphone, touch = 5, app = "", kept = {}, blocked = false, page = html, newest = page, moved = null, at = HOME } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-phone-"));
  fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
  for (const f of ["i18n.js", "faces.js", "phone.js"]) fs.cpSync(dir + f, path.join(tmp, f));
  fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "app.mjs"), src);
  w = new JSDOM(page, { url: at, pretendToBeVisual: true }).window; d = w.document; $ = (id) => d.getElementById(id);
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event("close")); };
  for (const [k, v] of Object.entries({ "botdle.lang": "zh-Hant", ...kept })) w.localStorage.setItem(k, v);
  for (const k of ["document", "location", "history", "sessionStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
  pages++; globalThis.window = w; reloads = 0; asks = 0;
  if (moved) w.sessionStorage.setItem("botdle.moved", moved);
  if (blocked) globalThis.sessionStorage = new Proxy({}, { get() { throw new Error("storage is blocked"); } });
  const l = w.location; // its reload() can't be replaced, so the page gets one in front of it
  globalThis.location = new Proxy({}, { get: (_, k) => k === "reload" ? () => { reloads++; } : typeof l[k] === "function" ? l[k].bind(l) : l[k], set: (_, k, v) => { l[k] = v; return true; } });
  globalThis.localStorage = blocked ? new Proxy({}, { get() { throw new Error("storage is blocked"); } }) : w.localStorage;
  globalThis.matchMedia = (q) => ({ matches: app === "standalone" && q.includes("display-mode: standalone"), addEventListener() {} });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: ua, platform: "", maxTouchPoints: touch, standalone: app === "ios" || undefined, language: "zh-TW", languages: ["zh-TW"] } });
  verify = []; sent = []; served = newest;
  globalThis.__mock = { answer: { error: null }, createClient: () => ({ auth: {
    onAuthStateChange: (cb) => cb("INITIAL_SESSION", null), initialize: async () => ({ error: null }), signOut: async () => {},
    signInWithOtp: async (o) => { sent.push(o); return globalThis.__mock.mailAnswer ?? {}; }, verifyOtp: async (o) => { verify.push(o); return globalThis.__mock.answer; } } }) };
  globalThis.fetch = async (url) => { if (url === "./") asks++; if (url === "./" && served === null) throw new TypeError("Failed to fetch"); return new Response(url === "./" ? served : ""); };
  await import(path.join(tmp, "phone.js")); await import(path.join(tmp, "app.mjs"));
}
const buttons = () => [...d.querySelectorAll(".install")];
const shown = () => { const n = buttons().filter((b) => !b.hidden).length; return n === 0 ? "no" : n === 2 ? "yes" : `only ${n}`; };
const offer = (asked) => { const e = new w.Event("beforeinstallprompt", { cancelable: true }); e.prompt = () => { asked?.push(1); return Promise.resolve({ outcome: "accepted" }); }; w.dispatchEvent(e); return e; };

// --- who sees the install button
await open();
check("iPhone in Safari: the button is there, on the sign-in page and in the settings", shown() === "yes" && $("login-card").contains(buttons()[0]) && $("set-look").contains(buttons()[1]), shown());
check("and nothing opened by itself", !$("install-sheet").open);
buttons()[0].click();
check("it opens the two steps, with their icons", $("install-sheet").open && $("install-steps").children.length === 2 && $("install-steps").querySelector(".i-share") && $("install-steps").textContent.includes("加入主畫面"));
$("install-done").click();
check("“already installed” puts the button away", shown() === "no" && !$("install-sheet").open);
await open({ kept: { "botdle.installed": "yes" } });
check("and it stays away the next time", shown() === "no");
await open({ blocked: true });
check("blocked storage: still there", shown() === "yes");
$("install-done").click(); check("and can be put away until the page closes", shown() === "no");
await open({ app: "ios" }); check("in the app on an iPhone: not shown", shown() === "no");
await open({ app: "standalone" }); check("nor when only the display mode says so", shown() === "no");
await open({ ua: UA.mac, touch: 5 }); check("iPad, which says it is a Mac: shown", shown() === "yes");
await open({ ua: UA.mac, touch: 0 }); check("a Mac: not shown", shown() === "no");
await open({ ua: UA.android });
check("Android, before Chrome allows it: not shown", shown() === "no");
let asked = [];
await wait(20); const event = offer(asked);
check("as soon as Chrome allows it, however late: shown, and Chrome's own bar is not", shown() === "yes" && event.defaultPrevented);
buttons()[1].click();
check("one press opens the system's install window, not our steps", asked.length === 1 && !$("install-sheet").open);
check("which works once, so the button goes", shown() === "no");
offer(asked); check("until Chrome allows it again", shown() === "yes");
w.dispatchEvent(new w.Event("appinstalled")); check("installed from Chrome's menu: gone", shown() === "no");
await open({ ua: UA.android, app: "standalone" }); offer(); check("in the app on Android: not shown", shown() === "no");

// --- a new version
const back = async () => { d.dispatchEvent(new w.Event("visibilitychange")); await wait(20); };
const newer = html.replace(/app\.js\?v=\d+/, "app.js?v=99999");
const note = () => !$("update-note").hidden;
await open({ app: "ios" });
await back(); check("back in the app, nothing new: it stays as it is", !note() && !reloads);
served = null; await back(); check("no connection: no note and no error", !note() && !reloads);
served = newer; await wait(4100); check("and it looks again by itself a little later, and moves", reloads === 1 && !note(), `${reloads}`);
await open({ app: "standalone", newest: newer }); await wait(20);
check("opened again from an old copy: it moves at once", reloads === 1 && !note(), `${reloads}`);
await open({ app: "standalone", newest: newer, moved: "99999" }); await wait(20); await back();
check("the old page came back anyway: it doesn't load again and again, but says so", reloads === 0 && note());
$("update-now").click(); check("and the button still loads it", reloads === 1);
await open({ app: "standalone", newest: newer, blocked: true }); await wait(20);
check("blocked storage: only the note, as nothing could stop a loop", reloads === 0 && note());
await open({ app: "standalone", newest: html.replace(/app\.js\?v=\d+/, "app.js?v=2") }); await wait(20); await back();
check("a server that is behind: never back to an older one", reloads === 0 && !note());
await open({ app: "standalone", newest: newer, at: `${HOME}#access_token=x` }); await wait(20);
check("not while a sign-in link is used", reloads === 0 && note());
await open({ app: "standalone" }); await wait(20); $("email").value = "me@example.com"; served = newer; await back();
check("not while someone signs in", reloads === 0);
$("email").value = ""; $("body").value = "half a sentence"; await back();
check("a half-typed message: the note, and it stays", reloads === 0 && note() && $("body").value === "half a sentence");
$("body").value = ""; $("ask").showModal(); await back(); check("nor over an open window", reloads === 0);
$("ask").close(); $("attach-input").dispatchEvent(new w.Event("click")); await back(); check("nor while the phone picks a file", reloads === 0);
$("attach-input").dispatchEvent(new w.Event("cancel")); await back(); check("the next time nothing is at stake: it moves", reloads === 1);
await open({ newest: newer }); await wait(20); await back(); check("a browser has its own reload button: it isn't even asked", !note() && !reloads && !asks);
await open({ app: "ios", page: fs.readFileSync(dir + "index.html", "utf8") }); await wait(20); await back();
check("web/ opened as it is, with no number: no note, no reload and no error", !note() && !reloads);

// The card: which version, what is new in it, and "later". The clock is ours, so that ten minutes take no time.
const realTimeout = globalThis.setTimeout, realNow = Date.now;
let time = realNow(), timers = [];
globalThis.setTimeout = (fn, ms, ...a) => ms >= 60000 ? timers.push({ at: time + ms, fn }) : realTimeout(fn, ms, ...a);
Date.now = () => time;
const pass = async (ms) => { time += ms; const due = timers.filter((x) => x.at <= time); timers = timers.filter((x) => x.at > time); for (const x of due) x.fn(); await wait(20); };
const withNews = (content) => newer.replace("</head>", `<meta name="botdle-news" content="${content}"></head>`);
const SAID = "修好了 <b>貼圖</b>，100% 可以用";
const card = () => $("update-note").querySelector("p")?.textContent;
const news = () => $("update-news")?.hidden === false ? $("update-news").textContent : null;
const later = () => $("update-later")?.click();
await open({ app: "ios" }); await wait(20); $("body").value = "half a sentence"; $("body").focus();
served = withNews(encodeURIComponent(SAID)); await back();
check("the card says which version", note() && card() === `Botdle 有新版本 v99999${SAID}`, card());
check("and what is new, as text", news() === SAID && !$("update-news").children.length, $("update-news")?.innerHTML);
check("without taking the focus", d.activeElement === $("body"), d.activeElement?.outerHTML);
let changes = 0; new w.MutationObserver((x) => { changes += x.length; }).observe($("update-note"), { subtree: true, childList: true, characterData: true });
await back(); check("the same again is not written again, or it would be read out again", changes === 0, `${changes}`);
served = newer; await back(); check("no sentence: only the version", note() && news() === null && card() === "Botdle 有新版本 v99999", card());
served = withNews("100%"); await back(); check("a sentence that can't be read: only the version", note() && news() === null && card() === "Botdle 有新版本 v99999", card());
served = withNews(encodeURIComponent(SAID)); later();
check("“later” puts the card away", !note());
check("pressed with a key, the focus goes to the button before it", d.activeElement === $("channel-gear"), d.activeElement?.outerHTML);
$("body").focus();
$("body").value = ""; await pass(540000); await back(); await back();
check("it stays away when they come back nine minutes on, and nothing moves by itself", !note() && !reloads, `${reloads}`);
w.dispatchEvent(new w.Event("online")); await wait(20); check("also when the connection comes back", !note());
$("body").value = "half a sentence"; await pass(61000);
check("after ten minutes it is there again by itself", note() && news() === SAID && !reloads && $("body").value === "half a sentence");
later(); await pass(601000); check("and after “later” once more", note() && $("body").value === "half a sentence");
$("update-now").click(); check("its button still loads the new version", reloads === 1);
await open({ app: "ios" }); await wait(20);
const answer = globalThis.fetch; let arrive;
globalThis.fetch = (url) => new Promise((r) => { arrive = () => r(answer(url)); });
$("body").value = "half a sentence"; served = newer; await back(); arrive(); await wait(20);
await back(); later(); $("body").value = ""; arrive(); await wait(20);
check("a look already on its way as they pressed brings nothing back", !note() && !reloads, `${reloads}`);
globalThis.fetch = answer; await pass(601000); await back();
check("after the ten minutes, coming back works as before", reloads === 1, `${reloads}`);
globalThis.setTimeout = realTimeout; Date.now = realNow;

// --- signing in with the code from the mail
const send = async (email = "me@example.com") => { $("email").value = email; $("login-form").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(5); return $("login-msg").textContent; };
const enter = async (text) => { $("login-digits").value = text; $("login-code").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(5); return $("login-code-msg").textContent; };
const step = () => ["login-form", "login-code", "login-link"].filter((id) => !$(id).hidden).join();
const fault = (code, message) => { globalThis.__mock.answer = { error: Object.assign(new Error(message), { code }) }; };
const T = "0123456789abcdef0123456789abcdef0123456789abcdef01234567";
const LINK = `https://x.supabase.co/auth/v1/verify?token=${T}&type=magiclink&redirect_to=${encodeURIComponent(HOME)}`;
const OURS = `${HOME}?mail=zh-Hant#token_hash=${T}`;
for (const app of ["ios", ""]) {
  await open({ app });
  check(`${app || "browser"}: first the address, and nothing else`, step() === "login-form", step());
  const said = await send();
  check("sent: the mail comes back here, with the language", sent[0].email === "me@example.com" && sent[0].options.emailRedirectTo === `${HOME}?mail=zh-Hant`);
  check("then the code, and where the mail went", step() === "login-code" && said.includes("已寄到 me@example.com") && said.includes("1 小時") && d.activeElement === $("login-digits"), step() + said);
  check("a phone offers the code from the mail, on a keyboard of digits", $("login-digits").autocomplete === "one-time-code" && $("login-digits").inputMode === "numeric");
  check("it can be sent again after a minute", $("login-again").disabled && /60 秒/.test($("login-again").textContent), $("login-again").textContent);
}
await open({ app: "ios" }); await send();
check("the app on an iPhone is marked as such", d.body.classList.contains("in-app") && d.body.classList.contains("ios-app"));
const steps = w.history.length;
for (const [name, text] of [["six digits", "482913"], ["with spaces", " 482 913\n"], ["with a dash", "482-913"], ["typed with a Chinese keyboard", "４８２９１３"]]) {
  verify = []; const said = await enter(text);
  check(`signs in: ${name}`, verify.length === 1 && verify[0].email === "me@example.com" && verify[0].token === "482913" && verify[0].type === "email" && !said, JSON.stringify(verify) + said);
}
// A mail without a code: Supabase's own, or ours from before the codes. Its link goes into the same box.
for (const [name, text] of [
  ["the link", LINK], ["with spaces and a line break around it", `\n  ${LINK} \n`], ["the link for a new account", LINK.replace("magiclink", "signup")], ["the link of the mail with a code", OURS],
  ["a link from the other sign-in flow", LINK.replace(T, `pkce_${T}`)], ["the whole email", `Magic Link\n\nFollow this link to login:\nLog In <${LINK}>\n\nhttps://example.com/unsubscribe`],
  ["wrapped by Outlook", `https://apc01.safelinks.protection.outlook.com/?url=${encodeURIComponent(LINK)}&data=05%7C02&reserved=0`],
  ["wrapped by Gmail", `https://www.google.com/url?q=${encodeURIComponent(LINK)}&source=gmail`]]) {
  verify = []; const said = await enter(text), want = text.includes("pkce_") ? `pkce_${T}` : T;
  check(`signs in: ${name}`, verify.length === 1 && verify[0].token_hash === want && !verify[0].token && verify[0].type === "email" && !said, JSON.stringify(verify) + said);
}
for (const [name, text] of [
  ["not a code", "hello"], ["nothing but spaces", "   "], ["five digits", "48291"], ["seven digits", "4829130"], ["Botdle's own address", HOME], ["another project's link", LINK.replace("x.supabase", "y.supabase")],
  ["a name that only starts like ours", LINK.replace("x.supabase.co", "x.supabase.co.evil.example")], ["ours as a user name", LINK.replace("x.supabase.co", "x.supabase.co@evil.example")],
  ["our mail's link on another host", OURS.replace(new URL(HOME).host, "evil.example")],
  ["not encrypted", LINK.replace("https:", "http:")], ["another address of the project", LINK.replace("/verify", "/authorize")], ["a link without its token", LINK.replace(`token=${T}&`, "")],
  ["broken off", "https://"], ["a script", `javascript:alert("${T}")`]]) {
  verify = []; const said = await enter(text);
  check(`refused, and says why: ${name}`, verify.length === 0 && said === "請輸入信裡的 6 位數驗證碼。", JSON.stringify(verify) + said);
  check(`  and nothing is left in the box`, $("login-digits").value === "");
}
fault("otp_expired", "Token has expired or is invalid");
const wrong = await enter("111111");
check("a wrong code, an old one and a used one: Supabase says the same for all, so it names both, and what to do", ["不對", "已經失效", "最新那封信", "再寄一次"].every((x) => wrong.includes(x)), wrong);
check("and another can be entered", step() === "login-code" && !$("login-code-go").disabled && d.activeElement === $("login-digits"));
check("a used link: says so", (await enter(LINK)).includes("這個登入連結已經失效"));
fault(undefined, "Email link is invalid or has expired");
check("also when the answer has no code", (await enter(LINK)).includes("這個登入連結已經失效"));
fault("over_request_rate_limit", "Request rate limit reached");
check("too many tries: says how long to wait, and not that mails were sent too often", await enter("111111") === "試太多次了，5 分鐘內最多 30 次。請等 5 分鐘再試。");
fault(undefined, "Failed to fetch");
const offline = await enter("482913");
check("no connection: says so", offline.includes("沒有登入成功") && !offline.includes("Failed to fetch"), offline);
const kept = [w.location.href, JSON.stringify(w.history.state), JSON.stringify({ ...w.localStorage }), JSON.stringify({ ...w.sessionStorage }), d.documentElement.outerHTML, ...logged].join("\n");
check("neither code nor link is in the address, the history, the storage, the page or the log", w.history.length === steps && w.location.href === HOME && !kept.includes(T) && !kept.includes("482913") && $("login-digits").value === "");

// The iPhone closed the app while its owner was in their mail.
const MAILED = w.localStorage.getItem("botdle.mailed");
await open({ app: "ios", kept: { "botdle.mailed": MAILED } });
check("opened again: still waiting for the code, for the same address", step() === "login-code" && $("login-msg").textContent.includes("已寄到 me@example.com"), step());
await enter("482913"); check("which works", verify[0]?.email === "me@example.com" && verify[0].token === "482913");
check("the minute goes on, it does not start again", /秒/.test($("login-again").textContent) && $("login-again").disabled);
$("login-other").click();
check("another address: back to the first step, and the old one is forgotten", step() === "login-form" && !w.localStorage.getItem("botdle.mailed") && !$("login-msg").textContent && d.activeElement === $("email"));
const ago = (ms) => ({ "botdle.mailed": JSON.stringify({ email: "me@example.com", at: Date.now() - ms }) });
await open({ app: "ios", kept: ago(3601000) });
check("after an hour the code is over: the address again, and nothing kept", step() === "login-form" && !w.localStorage.getItem("botdle.mailed"));
await open({ app: "ios", kept: ago(61000) });
check("after a minute it can be sent again", !$("login-again").disabled && $("login-again").textContent === "再寄一次");
await enter("111111"); $("login-again").click(); await wait(5);
check("which it is, to the same address, and the minute starts", sent.length === 1 && sent[0].email === "me@example.com" && $("login-again").disabled && step() === "login-code" && !$("login-code-msg").textContent);
await open({ blocked: true }); await send();
check("blocked storage: the code all the same", step() === "login-code");
globalThis.__mock.mailAnswer = { error: Object.assign(new Error("For security purposes, you can only request this after 42 seconds."), { code: "over_email_send_rate_limit" }) };
$("login-other").click(); const soon = await send();
check("sent again too soon: says 60 seconds, and stays on the address", soon.includes("60 秒") && step() === "login-form", soon);
globalThis.__mock.mailAnswer = null;
await open({ ua: UA.android, app: "standalone" });
check("on Android too: the app and Chrome share the sign-in", d.body.classList.contains("in-app") && !d.body.classList.contains("ios-app"));

// --- opened with the button in the mail
await open({ at: OURS });
check("the button in the mail: one more press, and the token is out of the address", step() === "login-link" && w.location.href === HOME && !verify.length, step() + w.location.href);
const press = async () => { $("login-link").dispatchEvent(new w.Event("submit", { cancelable: true })); await wait(5); return $("login-msg").textContent; };
check("which signs in", !await press() && verify.length === 1 && verify[0].token_hash === T && verify[0].type === "email");
await open({ at: OURS }); fault(undefined, "Failed to fetch");
check("no connection: it can be pressed again", (await press()).includes("沒有登入成功") && step() === "login-link" && !$("login-link-go").disabled);
fault("otp_expired", "Email link is invalid or has expired"); const over = await press();
check("signed in with the code before: the link says that it is over, and the address can be entered", ["已經失效", "再寄一次"].every((x) => over.includes(x)) && step() === "login-form", over);
await open({ at: OURS }); $("login-link-no").click();
check("or not with this link", step() === "login-form" && !verify.length);
await open(); await send();
w.location.hash = `token_hash=${T}`; await wait(20);
check("in a tab that has the page already: the same, also while it waits for the code", step() === "login-link" && w.location.href === HOME && !$("login-msg").textContent && !verify.length, step() + w.location.href);
await press(); check("and signs in", verify[0]?.token_hash === T);
await open({ at: `${HOME}?mail=zh-Hant#kept` });
check("back from the mail: its language mark is gone from the address, and nothing else", w.location.href === `${HOME}#kept`, w.location.href);
await open({ app: "standalone", newest: newer, at: OURS }); await wait(20);
check("a new version does not take the link away", reloads === 0 && step() === "login-link", `${reloads}`);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
