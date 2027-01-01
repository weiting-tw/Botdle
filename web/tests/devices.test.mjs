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
// The day so long ago, as it is to be shown: with its year when that is another one than now, and only then.
const day = (ms) => { const d = new Date(Date.now() - ms), y = d.getFullYear(); return `${y === new Date().getFullYear() ? "" : `${y}年`}${d.getMonth() + 1}月${d.getDate()}日 `; };
const here = { id: "s1", user_agent: CHROME_WIN, signed_in_at: iso(3 * DAY), last_used_at: iso(0), current: true };
const phone = { id: "s2", user_agent: SAFARI_IPHONE, signed_in_at: iso(9 * DAY), last_used_at: iso(2 * hour), current: false }, odd = { ...phone, id: "s3", user_agent: null, last_used_at: iso(5 * DAY) };
// Three that say the same of themselves; the last two on either side of the 14 days after which one is folded away.
const MAC_CHROME = `${MAC} ${KIT} Chrome/131.0.0.0 Safari/537.36`, twin = (id, since, used) => ({ id, user_agent: MAC_CHROME, signed_in_at: iso(since), last_used_at: iso(used), current: false });
const twins = [twin("t3", 40 * DAY, 14 * DAY + hour), twin("t2", 30 * DAY, 14 * DAY - hour), twin("t1", 30 * DAY + 2 * hour, hour)];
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
  ask, learnMore: (...inside) => el("details", {}, el("summary", {}, t("more.about")), ...inside), revoke: async (...x) => revoked.push(x), stillIn: () => { stillAsked++; }, lifetime: () => 3600, renewKeys: () => keys ? () => renewed.push(document.activeElement) : null });
onLang(() => list.draw());
const helpers = $("assistants"), me = () => box.querySelector("li[aria-current]"), rows = () => [...box.querySelectorAll("li:not([aria-current])")], helps = () => [...helpers.querySelectorAll("li")], press = async (n) => { calls = []; asked = []; toasts = []; document.activeElement?.blur(); n.click(); await wait(); };
const button = (row) => row.querySelector("button"); const said = (i) => asked[0].parts[i].textContent ?? asked[0].parts[i];
const files = () => { const last = asked[0].parts.at(-1); return last.localName === "details" && !last.open && last.textContent === "了解更多已經打開過的檔案連結，最多還能用 1 小時。"; };
await list.load();
check("this device comes first, by name, marked, with when it signed in", box.querySelector("li") === me() && new RegExp(`^Windows · Chrome這台裝置${day(3 * DAY)}.*\\d\\d:\\d\\d登入 · 使用中`).test(me().textContent) && box.querySelectorAll(".pill").length === 1, me()?.textContent);
check("nothing there signs it out: it says where that is", [...me().querySelectorAll("button")].map((b) => b.className).join() === "link-btn to-account" && me().textContent.includes("要登出這台，請用帳號選單。"), me().innerHTML);
check("and not once more in the list", rows().length === 2 && box.textContent.split("Windows").length === 2, box.textContent);
check("each other one: its name, when it signed in and when it was used", new RegExp(`^iPhone · Safari${day(9 * DAY)}[^登]*\\d\\d:\\d\\d登入 · 最近使用：2h`).test(rows()[0].textContent), rows()[0].textContent);
check("one that says nothing of itself", rows()[1].textContent.startsWith("不明裝置"), rows()[1].textContent);
check("nothing of what a browser says is shown as it is", !/Mozilla|AppleWebKit|18_1/.test(box.innerHTML + helpers.innerHTML));
check("each button says for whom", button(rows()[0]).textContent === "登出" && new RegExp(`^登出 iPhone · Safari，${day(9 * DAY)}.*登入$`).test(button(rows()[0]).getAttribute("aria-label")), button(rows()[0]).outerHTML);
check("the assistants stand apart, by name, with their bot", helps()[0].textContent.startsWith("Claude@claude · 小安的工作區") && !box.textContent.includes("Claude"), helps()[0]?.textContent);
check("a name from outside is text", helps()[1].textContent.startsWith("<b>Gemini</b>") && !helpers.querySelector("li b"), helps()[1].innerHTML);
check("it is written there that they and the bots are left alone", $("devices-others").closest(".set-row").textContent.includes("AI 助理和 bot 不受影響"), $("devices-others").closest(".set-row").textContent);
check("the assistants are folded, and it says how many", !helpers.hidden && !$("assistants-all").open && $("assistants-all").querySelector("summary").textContent === "用你帳號登入的 AI 助理（2 個）", helpers.innerHTML);
check("no button in either list looks like a danger", [...box.querySelectorAll("button"), ...helpers.querySelectorAll("button")].length === 6 && !box.querySelector(".danger, .primary") && !helpers.querySelector(".danger, .primary"), box.innerHTML);

// ---- several that say the same, and those long unused ----
answer = { devices: [...twins, here], assistants: [claude] }; await list.load();
const old = () => $("devices-old"), when = (li) => li.querySelector("small").textContent, label = (li) => button(li).getAttribute("aria-label");
check("used 13 days and 23 hours ago: in sight, the latest first; 14 days and an hour: folded away", rows().length === 3 && rows().map((li) => !!li.closest("details")).join() === "false,false,true" && when(rows()[0]).endsWith("：1h") && when(rows()[1]).endsWith(`：${14 * 24 - 1}h`), rows().map((li) => li.textContent));
check("the fold is shut, and says how many and why", !old().open && old().querySelector("summary").textContent === "超過 14 天沒用的裝置（1 台）", old()?.outerHTML);
check("the same name three times: told apart by when they signed in, also in what each button says", new Set(rows().map((li) => li.firstChild.firstChild.textContent)).size === 1 && new Set(rows().map((li) => when(li).split("登入")[0])).size === 3 && new Set(rows().map(label)).size === 3, rows().map(label));
says = false; const firsts = []; for (const li of rows()) { await press(button(li)); firsts.push(said(0)); }
check("and the question begins with that of the one that was pressed", firsts.join() === rows().map(when).join() && new Set(firsts).size === 3 && !calls.length, firsts);
old().open = $("assistants-all").open = true; list.draw();
check("drawn again, what was unfolded stays so", old().open && $("assistants-all").open);
says = true; answer.devices = [{ ...twins[0], id: "t4" }, ...twins, here]; await list.load(); answer.devices = [...twins, here]; await press(button(old().querySelector("li")));
check("also after one in it was signed out", calls[0][0] === "sign_out_device" && calls[0][1].p_session_id === "t4" && old().open && old().querySelectorAll("li").length === 1, [calls, old()?.outerHTML]);
answer.devices = [here, twins[0]]; await list.load();
check("all others long unused: still a way to sign them all out", rows().length === 1 && !!old() && !!$("devices-others") && !box.textContent.includes("只有這台"), box.textContent);
answer = { devices: [here, phone, odd], assistants: [claude, unused] }; await list.load();
check("none long unused: no fold", !old() && rows().length === 2);

// ---- signing one out ----
says = false; await press(button(rows()[0]));
check("asked first; no means nothing happens", asked.length === 1 && !calls.length && !button(rows()[0]).disabled, calls);
check("the question names it and says when it signed in, then what happens", asked[0].title === "登出「iPhone · Safari」？" && said(0) === rows()[0].querySelector("small").textContent && said(1) === "它要重新登入才能再用，沒送出的草稿會清掉。", asked[0]);
check("... and last, put away, how long links to files still work", files(), asked[0].text);
check("no gives the keyboard back to the button that asked", document.activeElement === button(rows()[0]), document.activeElement?.outerHTML?.slice(0, 200));
check("nothing about keys for who has none", asked[0].parts.length === 3 && !asked[0].text.includes("鑰匙"), asked[0].text);
keys = true; says = null;
for (const [what, from] of [["one", () => button(rows()[0])], ["all others", () => $("devices-others")]]) {
  renewed = []; await press(from());
  const link = asked[0].parts.at(-2), lines = what === "one" ? 4 : 3;
  check(`with 🔒 keys, ${what}: one more line, a button`, asked[0].parts.length === lines && files() && link.localName === "button" && link.className === "link-btn" && link.textContent === "裝置弄丟了？也換一組 🔒 鑰匙", asked[0].text);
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
check("then the list is read again and it is gone", rows().length === 1 && toasts.join() === "「iPhone · Safari」登出了" && calls.at(-1)[0] === "my_sign_ins", [toasts, calls]);
ends.sign_out_device = { signed_out: 0 }; await press(button(rows()[0]));
check("one that had gone already: said, no error", toasts.join() === "「不明裝置」已經不在登入中了", toasts);
ends.sign_out_device = new Error("down"); await press(button(rows()[0]));
check("it fails: said, still in the list, can be pressed again", toasts.join() === "登出失敗：(down)" && rows().length === 1 && !button(rows()[0]).disabled && !stillAsked, toasts);
ends.sign_out_device = new Error("signed_out: this sign-in has ended"); await press(button(rows()[0]));
check("this device itself was signed out meanwhile: the page looks after that", stillAsked === 1, stillAsked);
ends.sign_out_device = { signed_out: 1 };

check("a pressed one that is gone does not leave the keyboard on \"sign out\": one more Enter would do it", document.activeElement === $("set-heading"), document.activeElement?.outerHTML?.slice(0, 200));

// ---- all the others ----
answer = { ...answer, devices: [here, phone, odd] }; await list.load();
says = false; await press($("devices-others"));
check("all others: asked first, with how many, in one line", !calls.length && asked[0].title === "登出其他所有裝置？" && asked[0].parts.length === 2 && said(0) === "另外 2 個登入會結束，沒送出的草稿會清掉。" && files(), asked[0]);
says = true; answer = { ...answer, devices: [here] }; await press($("devices-others"));
check("one call, and only this one is left", calls[0][0] === "sign_out_other_devices" && toasts.join() === "登出了 2 個登入" && box.textContent.endsWith("只有這台裝置登入。") && !rows().length && !$("devices-others"), box.textContent);

// ---- the assistants ----
await press(button(helps()[0]));
check("one with a bot: revoked the way its bot's window does it", revoked.length === 1 && revoked[0][0].id === "k1" && revoked[0][1].handle === "claude" && /從那個助理重新登入/.test(revoked[0][2]) && calls.every(([n]) => n === "my_sign_ins"), [revoked, calls]);
await press(button(helps()[1]));
check("one that has no bot: its sign-in ends", asked[0].title.includes("<b>Gemini</b>") && /登入.*使用[^]*重新登入/.test(asked[0].text) && calls[0][0] === "sign_out_device" && calls[0][1].p_session_id === "o2" && revoked.length === 1, calls);

// ---- another language, nothing there, no answer ----
setLang("en"); await wait();
check("in English at once", box.textContent.endsWith("You are signed in on this device only.") && !/[\u3000-\u9fff]/.test((box.textContent + helpers.textContent).replace("小安的工作區", "")) && /This deviceSigned in .* · In use now/.test(me().textContent), box.textContent);
answer = { devices: [here], assistants: [] }; await list.load();
says = false; answer = { devices: [here, phone, odd], assistants: [] }; keys = true; await list.load(); await press(button(rows()[0]));
check("the question in English", asked[0].title === "Sign out “iPhone · Safari”?" && said(0).startsWith("Signed in ") && asked[0].text.slice(said(0).length + 1) === "It has to sign in again, and drafts it hasn't sent are cleared.\nLost the device? Make new 🔒 keys too\nLearn moreFile links already opened work for up to an hour.", asked[0]);
await press($("devices-others")); const two = asked[0].text; answer = { devices: [here, phone], assistants: [] }; await list.load(); await press($("devices-others"));
check("for one other and for more", two.startsWith("This ends 2 other sign-ins and") && asked[0].text.startsWith("This ends 1 other sign-in and"), [two, asked[0].text]);
answer = { devices: [here], assistants: [] }; keys = false; says = true; await list.load();
check("without assistants there is nothing about them", helpers.hidden && !helpers.children.length, helpers.outerHTML);
answer = new Error("down"); await list.load();
check("no answer: it says so, and signing out here still works", box.querySelector("[role=alert]").textContent === t("devices.failed", { why: "(down)" }) && helpers.hidden && !$("signout").disabled && !!box.querySelector(".to-account"), box.textContent);
answer = { devices: [here, phone], assistants: [] }; box.querySelector("button").click(); await wait();
check("and can be tried again", rows().length === 1 && !box.querySelector("[role=alert]"), box.textContent);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
