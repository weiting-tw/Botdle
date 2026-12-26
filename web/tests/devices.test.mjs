// "登入中的裝置" in the account settings: web/devices.js in the real index.html, with a mocked database.
//   cd web/tests && npm install jsdom@25 && node devices.test.mjs
// The real thing, two browsers and the sign-in page of the one that was signed out: ONLY=devices in flows.mjs.
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-devices-"));
const results = [];
const check = (n, ok, info = "") => { results.push(!!ok); console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : `  ${typeof info === "string" ? info : JSON.stringify(info)}`)); };
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

const w = new JSDOM(fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/g, ""), { url: "http://localhost:3000/?lang=zh-Hant", pretendToBeVisual: true }).window;
for (const k of ["document", "location", "history", "localStorage", "Node"]) globalThis[k] = w[k];
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { languages: ["zh-TW"] } });
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
for (const f of ["i18n.js", "devices.js", "locales"]) fs.cpSync(dir + f, path.join(tmp, f), { recursive: true });
const { deviceName, openDevices } = await import(path.join(tmp, "devices.js"));
const { setLang, onLang, t } = await import(path.join(tmp, "i18n.js"));
const $ = (id) => document.getElementById(id), box = $("devices");
$("set-me").hidden = $("signout").hidden = false;

// ---- what a device is called ----
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", KIT = "AppleWebKit/537.36 (KHTML, like Gecko)", IOS = "AppleWebKit/605.1.15 (KHTML, like Gecko)";
const CHROME_WIN = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${KIT} Chrome/131.0.0.0 Safari/537.36`, SAFARI_IPHONE = `Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) ${IOS} Version/18.1 Mobile/15E148 Safari/604.1`;
for (const [ua, name] of [
  [CHROME_WIN, "Windows · Chrome"], [`${CHROME_WIN} Edg/131.0.0.0`, "Windows · Edge"], [`${CHROME_WIN} OPR/115.0.0.0`, "Windows · Opera"],
  [`${MAC} ${KIT} Chrome/131.0.0.0 Safari/537.36`, "Mac · Chrome"], [`${MAC} ${IOS} Version/18.1 Safari/605.1.15`, "Mac 或 iPad · Safari"], [`${MAC} ${IOS} CriOS/131.0 Version/18.1 Safari/605.1.15`, "iPad · Chrome"],
  ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0", "Mac · Firefox"],
  [SAFARI_IPHONE, "iPhone · Safari"], [`Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) ${IOS} Mobile/15E148`, "iPhone"], [`Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) ${IOS} FxiOS/133.0 Mobile/15E148 Safari/605.1.15`, "iPhone · Firefox"],
  [`Mozilla/5.0 (Linux; Android 14; SM-S921B) ${KIT} SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36`, "Android · Samsung Internet"],
  [`Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${KIT} Chrome/131.0.0.0 Safari/537.36`, "Chromebook · Chrome"], [`Mozilla/5.0 (X11; Linux x86_64) ${KIT} Chrome/131.0.0.0 Safari/537.36`, "Linux · Chrome"],
  [null, "不明裝置"], ["", "不明裝置"], ["python-httpx/0.27", "不明裝置"], ["<img src=x>", "不明裝置"],
]) check(`${name}: from ${String(ua).slice(0, 60)}`, deviceName(ua) === name, deviceName(ua));

// ---- the list ----
const hour = 3600e3, iso = (ms) => new Date(Date.now() - ms).toISOString();
const DAY = 24 * hour;
const here = { id: "s1", user_agent: CHROME_WIN, signed_in_at: iso(3 * DAY), last_used_at: iso(0), current: true };
const phone = { id: "s2", user_agent: SAFARI_IPHONE, signed_in_at: iso(9 * DAY), last_used_at: iso(2 * hour), current: false }, odd = { ...phone, id: "s3", user_agent: null, last_used_at: iso(5 * DAY) };
const claude = { session_id: "o1", name: "Claude", signed_in_at: iso(9 * DAY), last_used_at: iso(hour), connector_id: "k1", workspace_id: "w1", workspace: "小安的工作區", handle: "claude" };
const unused = { ...claude, session_id: "o2", name: "<b>Gemini</b>", connector_id: null, workspace_id: null, workspace: null, handle: null };
let answer = { devices: [here, phone, odd], assistants: [claude, unused] }, says = true, keys = false, renewed = [], hold = null;
let calls = [], asked = [], toasts = [], revoked = [], stillAsked = 0;
const ends = { sign_out_device: { signed_out: 1 }, sign_out_other_devices: { signed_out: 2 } };
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else if (v != null && v !== false) n.setAttribute(k, v === true ? "" : v);
  for (const k of kids.flat()) if (k != null && k !== false) n.append(k instanceof w.Node ? k : String(k));
  return n;
};
// As app.js has it: ask.answer ends the question that is open. says null: it stays open.
function ask(title, text, yes) {
  asked.push({ title, parts: [text].flat(), text: [text].flat().map((x) => x.textContent ?? x).join("\n"), yes });
  return new Promise((done) => { ask.answer = done; if (says !== null) done(says); });
}
const list = openDevices({ el, ago: (at) => `${Math.round((Date.now() - new Date(at)) / hour)}h`, howLong: (s) => `${s / 60} 分鐘`, friendly: (e) => `(${e.message})`, toast: (x) => toasts.push(x),
  sb: { rpc: async (name, args) => { calls.push([name, args]); if (hold && name !== "my_sign_ins") await hold; const data = name === "my_sign_ins" ? answer : ends[name]; return data instanceof Error ? { data: null, error: data } : { data, error: null }; } },
  ask,   revoke: async (...x) => revoked.push(x), stillIn: () => { stillAsked++; }, lifetime: () => 3600, renewKeys: () => keys ? () => renewed.push(document.activeElement) : null });
onLang(() => list.draw());
const rows = () => [...box.querySelectorAll("li")], press = async (n) => { calls = []; asked = []; toasts = []; document.activeElement?.blur(); n.click(); await wait(); };
const button = (row) => row.querySelector("button");
await list.load();
check("this device is on the row that signs it out, with its name", $("me-out").textContent.startsWith("這台裝置Windows · Chrome · ") && !$("me-this").hidden, $("me-out").textContent);
check("and not once more in the list", rows().length === 4 && !box.textContent.includes("Windows"), box.textContent);
check("each other one: its name, when it signed in and when it was used", /^iPhone · Safari\d+月\d+日登入 · 最近使用：2h/.test(rows()[0].textContent), rows()[0].textContent);
check("one that says nothing of itself", rows()[1].textContent.startsWith("不明裝置"), rows()[1].textContent);
check("nothing of what a browser says is shown as it is", !/Mozilla|AppleWebKit|18_1/.test(box.innerHTML + $("me-out").innerHTML));
check("each button says for whom", button(rows()[0]).textContent === "登出" && button(rows()[0]).getAttribute("aria-label") === "登出 iPhone · Safari", button(rows()[0]).outerHTML);
check("the assistants stand apart, by name, with their bot", rows()[2].textContent.startsWith("Claude@claude · 小安的工作區") && rows()[2].closest("ul") !== rows()[0].closest("ul"), rows()[2].textContent);
check("a name from outside is text", rows()[3].textContent.startsWith("<b>Gemini</b>") && !box.querySelector("li b"), rows()[3].innerHTML);
check("it is written there that they and the bots are left alone", $("devices-others").closest(".set-row").textContent.includes("AI 助理和 bot 不受影響"), $("devices-others").closest(".set-row").textContent);

// ---- signing one out ----
says = false; await press(button(rows()[0]));
check("asked first; no means nothing happens", asked.length === 1 && !calls.length && !button(rows()[0]).disabled, calls);
check("the question names it and says what happens, in one line", asked[0].title === "登出「iPhone · Safari」？" && asked[0].text === "它要重新登入才能再用，沒送出的草稿會清掉。已經打開過的檔案連結，最多還能用 1 小時。", asked[0]);
check("no gives the keyboard back to the button that asked", document.activeElement === button(rows()[0]), document.activeElement?.outerHTML?.slice(0, 200));
check("nothing about keys for who has none", asked[0].parts.length === 1, asked[0].text);
keys = true; says = null;
for (const [what, from] of [["one", () => button(rows()[0])], ["all others", () => $("devices-others")]]) {
  renewed = []; await press(from());
  const link = asked[0].parts[1];
  check(`with 🔒 keys, ${what}: one more line, a button`, asked[0].parts.length === 2 && link.localName === "button" && link.className === "link-btn" && link.textContent === "裝置弄丟了？也換一組 🔒 鑰匙", asked[0].text);
  link.click(); await wait();
  check(`pressed, ${what}: the page for new keys opens once, after the focus is back on the button that asked, and nothing is signed out`, renewed.length === 1 && renewed[0] === from() && !calls.length && !toasts.length && !from().disabled, [renewed.length, calls, toasts]);
}
says = false; renewed = []; await press(button(rows()[0]));
check("the next question that is answered with no opens nothing", !renewed.length);
keys = false; says = true;
let go; hold = new Promise((r) => { go = r; });
const one = button(rows()[0]); await press(one); one.click(); await wait();
check("pressed twice: sent once", calls.length === 1 && one.disabled && calls[0][0] === "sign_out_device" && calls[0][1].p_session_id === "s2", calls);
answer = { ...answer, devices: [here, odd] }; go(); hold = null; await wait();
check("then the list is read again and it is gone", rows().length === 3 && toasts.join() === "「iPhone · Safari」登出了" && calls.at(-1)[0] === "my_sign_ins", [toasts, calls]);
ends.sign_out_device = { signed_out: 0 }; await press(button(rows()[0]));
check("one that had gone already: said, no error", toasts.join() === "「不明裝置」已經不在登入中了", toasts);
ends.sign_out_device = new Error("down"); await press(button(rows()[0]));
check("it fails: said, still in the list, can be pressed again", toasts.join() === "登出失敗：(down)" && rows().length === 3 && !button(rows()[0]).disabled && !stillAsked, toasts);
ends.sign_out_device = new Error("signed_out: this sign-in has ended"); await press(button(rows()[0]));
check("this device itself was signed out meanwhile: the page looks after that", stillAsked === 1, stillAsked);
ends.sign_out_device = { signed_out: 1 };

check("a pressed one that is gone does not leave the keyboard on \"sign out\": one more Enter would do it", document.activeElement === $("set-heading"), document.activeElement?.outerHTML?.slice(0, 200));

// ---- all the others ----
answer = { ...answer, devices: [here, phone, odd] }; await list.load();
says = false; await press($("devices-others"));
check("all others: asked first, with how many, in one line", !calls.length && asked[0].title === "登出其他所有裝置？" && asked[0].text === "另外 2 個登入會結束，沒送出的草稿會清掉。已經打開過的檔案連結，最多還能用 1 小時。", asked[0]);
says = true; answer = { ...answer, devices: [here] }; await press($("devices-others"));
check("one call, and only this one is left", calls[0][0] === "sign_out_other_devices" && toasts.join() === "登出了 2 個登入" && box.textContent.startsWith("只有這台裝置登入。") && !$("devices-others"), box.textContent);

// ---- the assistants ----
await press(button(rows()[0]));
check("one with a bot: revoked the way its bot's window does it", revoked.length === 1 && revoked[0][0].id === "k1" && revoked[0][1].handle === "claude" && /從那個助理重新登入/.test(revoked[0][2]) && calls.every(([n]) => n === "my_sign_ins"), [revoked, calls]);
await press(button(rows()[1]));
check("one that has no bot: its sign-in ends", asked[0].title.includes("<b>Gemini</b>") && calls[0][0] === "sign_out_device" && calls[0][1].p_session_id === "o2" && revoked.length === 1, calls);

// ---- another language, nothing there, no answer ----
setLang("en"); await wait();
check("in English at once", box.textContent.startsWith("You are signed in on this device only.") && !/[\u3000-\u9fff]/.test(box.textContent.replace("小安的工作區", "")) && /signed in/.test($("me-this").textContent), box.textContent);
answer = { devices: [here], assistants: [] }; await list.load();
says = false; answer = { devices: [here, phone, odd], assistants: [] }; keys = true; await list.load(); await press(button(rows()[0]));
check("the question in English", asked[0].title === "Sign out “iPhone · Safari”?" && asked[0].text === "It has to sign in again, and drafts it hasn't sent are cleared. File links it already opened work for up to an hour.\nLost the device? Make new 🔒 keys too", asked[0]);
await press($("devices-others")); const two = asked[0].text; answer = { devices: [here, phone], assistants: [] }; await list.load(); await press($("devices-others"));
check("for one other and for more", two.startsWith("This ends 2 other sign-ins and") && asked[0].text.startsWith("This ends 1 other sign-in and"), [two, asked[0].text]);
answer = { devices: [here], assistants: [] }; keys = false; says = true; await list.load();
check("without assistants there is nothing about them", !box.querySelector("h3"), box.textContent);
answer = new Error("down"); await list.load();
check("no answer: it says so, and signing out here still works", box.querySelector("[role=alert]").textContent === t("devices.failed", { why: "(down)" }) && $("me-this").hidden && !$("signout").disabled, box.textContent);
answer = { devices: [here, phone], assistants: [] }; box.querySelector("button").click(); await wait();
check("and can be tried again", rows().length === 1 && !box.querySelector("[role=alert]"), box.textContent);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
