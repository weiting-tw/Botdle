// People's own pictures for their bots: who may change one, on which plan, what is
// shown and downloaded, and the square that is cut out of a picture.
//   cd web/tests && npm install jsdom@25 && node icon.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-icon-"));
const dom = new JSDOM(fs.readFileSync(dir + "index.html", "utf8").replace(/<script[^>]*><\/script>/, ""), { url: "http://localhost:3000/", pretendToBeVisual: true });
const w = dom.window, d = w.document;
for (const k of ["document", "location", "history", "sessionStorage", "localStorage", "Node", "HTMLElement", "Event"]) globalThis[k] = w[k];
globalThis.window = w;
const U = "u1", WS = "ws1", CH = "ch1", at = new Date().toISOString(), long = new Date(Date.now() - 86400000 * 3).toISOString();
const P1 = `${WS}/one.webp`, P2 = `${WS}/two.webp`, GONE = `${WS}/gone.webp`;
const bot = (id, handle, x) => ({ id, handle, display_name: handle, workspace_id: WS, created_by: U, icon: null, ...x });
const tables = {
  channels: [{ id: CH, name: "general", workspace_id: WS, hop_limit: 10 }],
  agents: [bot("a1", "scout", { icon: P1 }), bot("a2", "coder"), bot("a3", "broken", { icon: GONE }), bot("a4", "sleeper", { icon: P2 }), bot("a5", "theirs", { created_by: "u2" })],
  workspace_members: [{ user_id: U, role: "member", display_name: null }, { user_id: "u2", role: "owner", display_name: null }],
  connectors: ["a1", "a2", "a3", "a4", "a5"].map((a) => ({ id: "c" + a, agent_id: a, mode: "polling", status: "connected", last_poll_at: a === "a4" ? long : at, last_heartbeat_at: a === "a4" ? long : at, capabilities: [], version: "botdle-py/0.1.0" })),
  messages: [1, 2, 3].map((n) => ({ id: "m" + n, sender_kind: "agent", sender_agent_id: "a1", type: "text", body: "hi " + n, created_at: new Date(Date.now() - 3600000 * n).toISOString(), hop: 1, channel_id: CH })),
};
const selects = [], downloads = [];
let older = false; // a database from before bots had pictures
let authCb;
globalThis.__mock = { createClient: () => ({
  from: (t) => {
    let cols = "";
    const q = { then: (res, rej) => Promise.resolve(older && cols.includes(",icon") ? { data: null, error: { code: "42703", message: "column agents.icon does not exist" } } : { data: structuredClone(tables[t] ?? []), error: null }).then(res, rej) };
    for (const m of ["eq", "is", "order", "limit", "gte", "in", "delete", "update", "insert"]) q[m] = () => q;
    q.select = (what) => { cols = what; selects.push([t, what]); return q; };
    return q;
  },
  storage: { from: (bucket) => ({ download: async (p) => {
    downloads.push(`${bucket}:${p}`);
    return p === GONE ? { data: null, error: new Error("not found") } : { data: new Blob([p], { type: "image/webp" }), error: null };
  } }) },
  auth: { onAuthStateChange: (cb) => { authCb = cb; } },
  channel: () => { const c = { on: () => c, subscribe: () => c }; return c; }, removeChannel: () => {},
}) };
// What the browser keeps on the device.
const kept = new Map(), dropped = [];
globalThis.caches = { open: async () => ({ match: async (k) => kept.get(k)?.clone(), put: async (k, r) => { kept.set(k, r); } }), delete: async (n) => { dropped.push(n); kept.clear(); return true; } };
const urls = [];
URL.createObjectURL = (b) => { urls.push(b); return `blob:${urls.length}`; };
const plans = (x = {}) => ({ enforced: true, plan: "pro", source: "manual", expires_at: null, choice: { plan: "pro", units: 10, bots: [] }, bot_messages: { used: 0, limit: 1 }, light_per_bot: 4,
  plans: [{ id: "free", name: "Free", currency: "USD", price_month: 0, bots: 3, bot_messages_per_month: 3000, own_icon: false }, { id: "pro", name: "Pro", currency: "USD", price_month: 5, bots: 10, bot_messages_per_month: 30000, own_icon: true }], ...x });
let plan = { enforced: false }, state = { allowed: true, stored: false, yours: true }, refuse = null;
const calls = [];
let pruned = false; // the folder of this page is no longer online, or "offline"
globalThis.fetch = async (url, opts) => {
  if (opts?.method === "HEAD") {
    if (pruned === "offline") throw new TypeError("Failed to fetch");
    return new Response(null, { status: pruned ? 404 : 200 });
  }
  const p = url.split("/functions/v1/api")[1];
  if (!p) return new Response("");
  const body = JSON.parse(opts.body || "{}");
  if (p === "/owner/bootstrap") return Response.json({ workspace: { id: WS, name: "Mine", owner_id: "u2" } });
  if (p === "/owner/plan") return Response.json(plan);
  if (p.endsWith("/icon")) {
    calls.push([p, body]);
    if (!("image" in body)) return Response.json(state);
    if (refuse) return new Response(JSON.stringify({ message: refuse }), { status: 403 });
    return Response.json({ icon: body.image ? `${WS}/new.webp` : null });
  }
  return Response.json({});
};
fs.writeFileSync(path.join(tmp, "package.json"), '{"type":"module"}');
fs.cpSync(dir + "i18n.js", path.join(tmp, "i18n.js"));
fs.cpSync(dir + "faces.js", path.join(tmp, "faces.js"));
fs.cpSync(dir + "locales", path.join(tmp, "locales"), { recursive: true });
fs.writeFileSync(path.join(tmp, "icon.js"), `export const openPicture = async (f) => { if (f.name === "bad.png") throw new Error("no"); globalThis.__opened = f.name; return {}; };
export const cropper = (p, c, draw) => ({ zoom: (n) => { globalThis.__zoom = n; } });
export const toFile = async () => new Blob(["square"], { type: "image/webp" });
export const toBase64 = async (b) => btoa(await b.text());`);
localStorage.setItem("botdle.lang", "zh-Hant");
fs.writeFileSync(path.join(tmp, "app.mjs"), fs.readFileSync(dir + "app.js", "utf8")
  .replace(/^import \{ createClient \}.*$/m, "const { createClient } = globalThis.__mock;")
  .replace(/^import \{ SUPABASE_URL.*$/m, 'const SUPABASE_URL = "https://x.supabase.co", SUPABASE_PUBLISHABLE_KEY = "pk", HUB_API = "https://x.supabase.co/functions/v1/api";')
  .replace("setInterval(", "((f) => { globalThis.__tick = f; })("));
const realError = console.error; console.error = () => {}; // the picture that is gone
await import(path.join(tmp, "app.mjs"));
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
let ok = 0, n = 0;
const check = (name, yes, info = "") => { n++; if (yes) ok++; console.log((yes ? "PASS " : "FAIL ") + name + (yes ? "" : "  " + info)); };
const $ = (id) => d.getElementById(id), all = (sel, root = d) => [...root.querySelectorAll(sel)];

// --- what is shown
authCb("INITIAL_SESSION", { access_token: "jwt", user: { id: U, email: "me@example.test" } });
await wait(350);
const side = (handle) => all("#bots li").find((li) => li.textContent.includes(`@${handle}`))?.querySelector(".face");
for (let i = 0; i < 40 && !(side("scout")?.querySelector("img") && $("messages").querySelector(".face img")); i++) await wait(50); // on a busy machine
check("the page asks for the pictures together with the bots", selects.some(([t, what]) => t === "agents" && what === "*,icon"));
const img = side("scout")?.querySelector("img");
check("a bot with a picture shows it, and still its dot", img?.getAttribute("src")?.startsWith("blob:") && !!side("scout").querySelector(".dot") && side("scout").getAttribute("data-bot") === "scout", side("scout")?.outerHTML);
check("also beside its messages", all("#messages .face").length > 0 && all("#messages .face").every((f) => f.querySelector("img")));
check("a bot without one has its built-in face", !side("coder").querySelector("img") && side("coder").classList.contains("drawn"));
check("one whose picture can't be read has it too", !side("broken").querySelector("img") && side("broken").classList.contains("drawn"));
check("a bot that is away is marked so with a picture as well", side("sleeper").className.includes("own") && side("sleeper").className.includes("asleep"), side("sleeper").className);
globalThis.__tick?.(); await wait(150);
check("each picture is downloaded once, however often it is shown", [...downloads].sort().join() === [P1, P2, GONE].map((p) => `bot-icons:${p}`).sort().join(), downloads.join());
check("and kept on the device", kept.size === 2 && kept.has(`/bot-icons/${P1}`), [...kept.keys()].join());

// --- while plans are not live
const open = async (handle) => { all("#bots li").find((li) => li.textContent.includes(`@${handle}`)).querySelector("button").dispatchEvent(new w.Event("click", { bubbles: true })); await wait(80); };
const changeBtn = () => $("bot-body").querySelector(".change-icon"), press = async (b) => { b.dispatchEvent(new w.Event("click", { bubbles: true })); await wait(100); };
await open("coder");
check("plans off: nothing about pictures is offered", !changeBtn() && !!$("bot-body").querySelector(".rename"));

// --- plans on
plan = plans();
authCb("SIGNED_OUT", null); await wait(50);
check("signing out empties what was kept", dropped.join() === "botdle.icons" && kept.size === 0);
authCb("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.test" } });
await wait(350);
await open("theirs");
check("someone else's bot, as a member: no button", !changeBtn());
await open("scout");
check("a picture covers the built-in face, so no other one of those is offered", !!changeBtn() && !$("bot-body").querySelector(".dress-open"));
await open("coder");
check("without a picture it is", !!$("bot-body").querySelector(".dress-open"));
check("one's own bot: a button", changeBtn()?.textContent === "換圖示");
await press(changeBtn());
const body = $("icon-body"), text = () => body.textContent;
check("on the plan: a picture can be chosen, and there is nothing to take away", $("icon-sheet").open && !!body.querySelector("input") && text().includes("選一張圖片") && !text().includes("換回"), text());
check("an SVG can't be picked", !/svg|image\/\*/.test(body.querySelector("input").getAttribute("accept")));
const pick = async (name, type, size = 10) => {
  const inp = body.querySelector("input");
  Object.defineProperty(inp, "files", { configurable: true, value: [{ name, type, size }] });
  inp.dispatchEvent(new w.Event("change")); await wait(80);
};
check("what else there is to know is folded away", body.querySelector(".learn-more")?.open === false && body.querySelector(".learn-more").textContent.includes("檔名和拍攝地點都不會傳出去"), text());
body.querySelector(".learn-more").open = true;
await pick("x.svg", "image/svg+xml");
check("it stays open when a file is refused", body.querySelector(".learn-more").open);
check("nor any other way", text().includes("不能當圖示") && !body.querySelector("form") && !globalThis.__opened, text());
await pick("big.png", "image/png", 26 << 20);
check("one that is too large is refused", text().includes("25 MB") && !body.querySelector("form"), text());
// icon.js is only loaded here. A page left open through many publishes may not find it any more.
const tool = path.join(tmp, "icon.js");
fs.renameSync(tool, `${tool}.away`);
pruned = "offline";
await pick("me.jpg", "image/jpeg");
check("icon.js not loaded and no connection: no word of a new version", text().includes("打不開") && !text().includes("有新版本"), text());
pruned = true;
await pick("me.jpg", "image/jpeg");
check("icon.js no longer online: says to reload", text().includes("有新版本") && !text().includes("打不開") && [...body.querySelectorAll("button")].some((b) => b.textContent === "立即更新"), text());
let pressed = 0; d.getElementById("update-now").addEventListener("click", () => pressed++);
[...body.querySelectorAll("button")].find((b) => b.textContent === "立即更新")?.click();
check("and its button is the app's own, which asks first and keeps what was typed", pressed === 1, `${pressed}`);
pruned = false; fs.renameSync(`${tool}.away`, tool);
await pick("bad.png", "image/png");
check("one the browser can't open says so", text().includes("打不開") && !body.querySelector("form"), text());
await pick("me.jpg", "image/jpeg");
check("a good one opens to be cut", !!body.querySelector("form canvas") && !!body.querySelector("input[type=range]"));
const zoom = body.querySelector("input[type=range]"); zoom.value = "2"; zoom.dispatchEvent(new w.Event("input"));
check("the slider zooms", globalThis.__zoom === 2);
const submit = async () => { body.querySelector("form").dispatchEvent(new w.Event("submit", { cancelable: true, bubbles: true })); await wait(120); };
refuse = "plan_icon: no";
await submit();
check("refused by the hub: says why, and the cut stays", text().includes("方案") && !!body.querySelector("form"), text());
refuse = null; const before = downloads.length;
tables.agents[1].icon = `${WS}/new.webp`;
await submit(); await wait(150);
const sent = calls.at(-1);
check("only the square goes to the hub", sent[0] === "/owner/agents/a2/icon" && atob(sent[1].image) === "square" && Object.keys(sent[1]).join() === "image", JSON.stringify(sent));
check("it shows at once, without a download", !!side("coder").querySelector("img") && downloads.length === before && !$("icon-sheet").open, `${downloads.length - before}`);

// --- taking it away, and other plans
state = { allowed: true, stored: true, yours: true };
await open("coder"); await press(changeBtn());
const last = () => all("button", body).at(-1);
check("with a picture: back to the built-in face is there", last().textContent === "換回內建圖示");
await press(last()); await press($("ask-no") ?? all("#ask button").find((b) => b.id !== "ask-yes")); 
check("it asks first, and no means no", !calls.some(([, b]) => b.image === null));
tables.agents[1].icon = null;
await press(last()); await press($("ask-yes")); await wait(150);
check("then the built-in face is back", calls.at(-1)[1].image === null && !side("coder").querySelector("img"), JSON.stringify(calls.at(-1)));
state = { allowed: false, stored: false, yours: true };
await open("coder"); await press(changeBtn());
check("on Free: says which plan has it, with a way to the plans, and nothing to pick", text().includes("Pro") && text().includes("看方案") && !body.querySelector("input"), text());
state = { allowed: false, stored: true, yours: false };
await open("coder"); await press(changeBtn());
check("a plan that ended: the picture is kept, and can be deleted", text().includes("還留著") && last().textContent === "刪除圖片" && text().includes("bot 的主人") && !text().includes("看方案"), text());

console.error = realError;

// --- published before the migration
authCb("SIGNED_OUT", null); await wait(50);
older = true; plan = { enforced: false }; for (const a of tables.agents) delete a.icon;
authCb("SIGNED_IN", { access_token: "jwt", user: { id: U, email: "me@example.test" } });
await wait(350);
check("a database without pictures yet: the page opens all the same, with the built-in faces", all("#bots li").length === 5 && side("scout").classList.contains("drawn") && all("#messages .face").length > 0, all("#bots li").length);

// --- the square
const drawn = [], cx = { clearRect() {}, drawImage: (...a) => drawn.push(a.slice(1, 5).map(Math.round).join()) };
const canvas = { getContext: () => cx, clientWidth: 256, clientHeight: 256 };
const { cropper, toFile, toBase64, SIDE } = await import(path.join(dir, "icon.js"));
const c = cropper({ width: 1000, height: 600 }, canvas);
check("starts with the middle, as much as fits", drawn.at(-1) === "200,0,600,600" && canvas.width === SIDE, drawn.at(-1));
canvas.onpointerdown({ pointerId: 1, clientX: 0, clientY: 0 }); canvas.onpointermove({ pointerId: 1, clientX: 64, clientY: 40 });
check("dragging moves it, and not past the edge", drawn.at(-1) === "50,0,600,600", drawn.at(-1));
canvas.onpointermove({ pointerId: 1, clientX: 900, clientY: 0 });
check("the edge holds", drawn.at(-1) === "0,0,600,600", drawn.at(-1));
canvas.onpointerup(); canvas.onpointermove({ pointerId: 1, clientX: 0, clientY: 0 });
check("let go, it stays", drawn.at(-1) === "0,0,600,600");
c.zoom(2);
check("zoom takes less, around the same middle", drawn.at(-1) === "150,150,300,300", drawn.at(-1));
let stopped = 0;
canvas.onkeydown({ key: "ArrowRight", preventDefault: () => stopped++ }); canvas.onkeydown({ key: "Tab", preventDefault: () => stopped++ });
check("the arrow keys move it, Tab goes on", drawn.at(-1) === "135,150,300,300" && stopped === 1, drawn.at(-1));
c.zoom(1);
check("zooming out comes back inside the picture", drawn.at(-1) === "0,0,600,600", drawn.at(-1));
const makes = (...can) => ({ toBlob: (cb, type) => cb(can.includes(type) ? { type } : { type: "image/png" }) });
check("WebP where the browser can, PNG where not", (await toFile(makes("image/webp", "image/png"))).type === "image/webp" && (await toFile(makes("image/png"))).type === "image/png");
check("as text for the hub", await toBase64(new Blob([Uint8Array.of(0, 255, 128)])) === "AP+A");

console.log(`\n${ok}/${n} passed`);
process.exit(ok === n ? 0 : 1);
