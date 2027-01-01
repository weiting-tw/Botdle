// The bots on the page before sign-in: they walk about, catch a message, answer
// it and pass a note on. app.js loads this only when that page is shown, and
// never when the reader asked for less motion; without it the bots stand still.

import { t } from "./i18n.js";
import { turn, ahead, blink as shut, hop as jump } from "./faces.js";

// Everything they say, by its key in locales/. `to` is the first one of these that is on screen.
const SCENES = [
  { from: "scout", ask: "home.trip.ask", answer: "home.trip.answer", to: ["coder"], result: "table" },
  { from: "coder", ask: "home.plan.ask", answer: "home.plan.answer", to: ["keeper"], result: "list" },
  { from: "keeper", ask: "home.remind.ask", answer: "home.remind.answer", to: ["sleepy", "scout"], result: "bell" },
];
const ICONS = {
  table: "M4 5h16v14H4zM4 10h16M4 14.5h16M10 5v14",
  list: "M4 6.5l1.5 1.5L8 5.5M4 12.5l1.5 1.5L8 11.5M4 18.5l1.5 1.5L8 17.5M12 7h8M12 13h8M12 19h8",
  bell: "M6 17v-6a6 6 0 0 1 12 0v6l1.5 1.5h-15zM10.5 21h3",
};

const STOP = Symbol("stop");
const NAMES = ["sleepy", "coder", "keeper", "scout", "extra"];
const OUT = "cubic-bezier(.2, .7, .3, 1)";
const rand = (a, b) => a + Math.random() * (b - a);
const quiet = (e) => { if (e !== STOP) throw e; };

let art, card, bots = [], props = new Set(), run = 0, scene = 0, on = false, calm = false, timer = 0, pointer = null;

// A pause that ends the whole act when another one has begun.
const wait = (ms, me = run) => new Promise((ok, no) => setTimeout(() => (me === run ? ok() : no(STOP)), ms));

// ---- where things are ----
// A bot keeps its place in the row (home) and stands on one of the places (slot).
function measure() {
  bots = [...art.querySelectorAll(".bot")].map((el, i) => ({ el, face: el.firstElementChild, name: NAMES[i], busy: false, x: 0 }))
    .filter((b) => b.el.offsetWidth);
  bots.forEach((b, i) => { b.slot = i; b.size = b.el.offsetWidth; b.home = b.el.offsetLeft + b.size / 2; b.top = b.el.offsetTop; b.el.style.translate = ""; });
}
const at = (slot) => bots[slot].home;
const spot = (b) => at(b.slot) - b.home;
const mid = () => (bots.length - 1) / 2;
const named = (names) => names.map((n) => bots.find((b) => b.name === n)).find(Boolean);

// ---- the bots ----
function look(b, x, y) {
  const dx = x - (b.home + b.x), dy = y - (b.top + b.size / 2), far = Math.hypot(dx, dy) || 1;
  turn(b.face, dx / far * 1.3, dy / far * 1.2);
}
const lookAhead = (b) => ahead(b.face);
const lookAt = (b, other) => look(b, other.home + other.x, other.top + other.size / 2);
const blink = (b) => shut(b.face);
// One hop: crouch, up with a small lean, land with some give. The eyes go first.
function hop(b, dx = 0, high = 12) {
  const lean = Math.sign(dx) * 6;
  if (dx) look(b, b.home + b.x + dx * 3, b.top + b.size / 2);
  const ms = 400 + high * 3;
  b.face.animate([
    { transform: "none", easing: "ease-out" },
    { transform: "scale(1.06, .92)", offset: .2, easing: OUT },
    { transform: `translateY(${-high}px) rotate(${lean}deg) scale(.98, 1.03)`, offset: .52, easing: "ease-in" },
    { transform: "scale(1.05, .94)", offset: .8, easing: "ease-out" },
    { transform: "none" }], { duration: ms, delay: 60 });
  if (dx) {
    const from = b.x; b.x += dx;
    b.el.style.translate = `${b.x}px 0`;
    b.el.animate({ translate: [`${from}px 0`, `${from}px 0`, `${b.x}px 0`, `${b.x}px 0`], offset: [0, .2, .8, 1] }, { duration: ms, delay: 60, fill: "backwards" });
  }
  return ms + 60;
}
async function walk(b, me) {
  const far = spot(b) - b.x, steps = Math.max(1, Math.round(Math.abs(far) / Math.max(46, b.size * .75)));
  if (Math.abs(far) < 1) return;
  for (let i = 0; i < steps; i++) await wait(hop(b, far / steps), me);
}
// Go to a place; whoever stands there takes the one that comes free.
async function go(b, slot, me) {
  if (b.slot === slot) return;
  const other = bots.find((o) => o.slot === slot);
  [b.slot, other.slot] = [slot, b.slot];
  b.el.style.zIndex = 3; other.el.style.zIndex = 1;
  wake(other, true);
  await Promise.all([walk(b, me), wait(140, me).then(() => walk(other, me))]);
  lookAhead(b); lookAhead(other);
}
const wake = (b, yes) => b.el.classList.toggle("doze", !yes && b.name === "sleepy");

// ---- what is said and passed on ----
function put(cls, x, above, ...inside) {
  const el = document.createElement("div");
  el.className = `prop ${cls}`; el.append(...inside);
  art.append(el); props.add(el);
  const half = el.offsetWidth / 2, edge = 14;
  const left = Math.max(edge + half, Math.min(art.clientWidth - edge - half, x));
  el.style.left = `${left - half}px`;
  el.style.top = `${Math.max(12, above - el.offsetHeight)}px`;
  el.style.setProperty("--tail", `${x - left + half}px`);
  el.animate({ opacity: [0, 1], transform: ["translateY(12px)", "none"] }, { duration: 350, easing: "ease-out" });
  return el;
}
function drop(el, frames = { opacity: 0 }, options = { duration: 250 }) {
  if (!props.delete(el)) return;
  const end = el.animate(frames, { fill: "forwards", ...options });
  end.onfinish = end.oncancel = () => el.remove();
}
const over = (b) => b.top - b.size * .1 - 14;
const say = (b, cls, ...inside) => put(`say ${cls}`, b.home + b.x, over(b), ...inside);
function icon(name) {
  const box = document.createElement("span");
  box.innerHTML = `<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${ICONS[name]}"/></svg>`;
  return box.firstChild;
}
// Something small thrown from one point to another, in an arc.
function toss(cls, from, to, up, ms, last = 1) {
  const el = document.createElement("div");
  el.className = `prop ${cls}`; art.append(el); props.add(el);
  const frames = Array.from({ length: 13 }, (_, i) => {
    const t = i / 12, e = t < .5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2;
    return { transform: `translate(${from.x + (to.x - from.x) * e}px, ${from.y + (to.y - from.y) * e - up * 4 * e * (1 - e)}px) rotate(${e * 12 - 6}deg)`, opacity: t === 1 ? last : 1 };
  });
  el.animate(frames, { duration: ms, fill: "both" }).onfinish = () => { props.delete(el); el.remove(); };
}

// ---- the act ----
async function play(me) {
  const s = SCENES[scene++ % SCENES.length], from = named([s.from]), to = named(s.to);
  if (!from || !to) return;
  from.busy = to.busy = true;
  const rest = () => bots.filter((b) => b !== from);
  const name = document.createElement("b");
  name.textContent = `@${s.from}`;
  name.style.background = getComputedStyle(from.face).getPropertyValue("--c");
  // Somebody asks; everyone looks up, and the one that was called comes for it.
  const top = Math.min(...bots.map(over));
  const ask = put("ask", at(Math.floor(mid())) / 2 + at(Math.ceil(mid())) / 2, top - 18, name, " ", t(s.ask));
  for (const b of bots) if (b.name !== "sleepy") look(b, art.clientWidth / 2, 0);
  await wait(1300, me);
  await go(from, Math.floor(mid()), me);
  look(from, from.home + from.x, 0);
  hop(from, 0, 30);
  await wait(230, me);
  drop(ask, { opacity: [1, 1, 0], transform: ["none", "translateY(34px) scale(.25)"] }, { duration: 260, easing: "ease-in" });
  await wait(420, me);
  // It thinks,
  const dots = say(from, "dots", ...[0, 1, 2].map(() => document.createElement("i")));
  look(from, from.home + from.x + 40, 0);
  for (const b of rest()) if (b.name !== "sleepy") lookAt(b, from);
  await wait(1500, me);
  drop(dots, { opacity: 0 }, { duration: 120 }); lookAhead(from); hop(from, 0, 6);
  await wait(130, me);
  // answers,
  const answer = say(from, "", t(s.answer));
  await wait(2300, me);
  // and hands a note to the next one.
  wake(to, true); lookAt(from, to); lookAt(to, from);
  await wait(200, me);
  drop(answer); hop(from, 0, 8);
  const hand = (b) => ({ x: b.home + b.x, y: b.top - 6 });
  toss("note", hand(from), hand(to), 46, 700);
  await wait(560, me);
  hop(to, 0, 12);
  for (const b of bots) if (b !== to && b.name !== "sleepy") lookAt(b, to);
  await wait(420, me);
  look(to, to.home + to.x, 0);
  const done = say(to, "done", icon(s.result));
  await wait(2000, me);
  drop(done, { opacity: 0 }, { duration: 500 });
  await wait(500, me);
  for (const b of bots) { lookAhead(b); b.busy = false; wake(b, false); }
}
async function acts(me) {
  await wait(900, me);
  for (;;) {
    await play(me);
    // Between two acts they change places by themselves.
    await wait(700, me);
    const b = bots[Math.floor(rand(0, bots.length))], next = b.slot + (b.slot === 0 ? 1 : b.slot === bots.length - 1 ? -1 : Math.random() < .5 ? 1 : -1);
    b.busy = true;
    await go(b, next, me);
    b.busy = false;
    for (const x of bots) wake(x, false);
    await wait(900, me);
  }
}
// The ones with nothing to do look about, hop on the spot and blink.
async function idle(b, me) {
  for (;;) {
    await wait(rand(1800, 4200), me);
    if (b.el.classList.contains("doze")) continue;
    blink(b);
    if (b.busy) continue;
    if (pointer && Date.now() - pointer.at < 1500) look(b, pointer.x, pointer.y);
    else if (Math.random() < .3) hop(b, 0, 8);
    else {
      look(b, b.home + b.x + rand(-1, 1) * 200, b.top + rand(-60, 40));
      await wait(900, me);
      if (!b.busy) lookAhead(b);
    }
  }
}

// ---- when ----
function begin() {
  clearTimeout(timer);
  if (!on || calm || document.hidden) return;
  const me = ++run;
  art.classList.add("live");
  for (const b of bots) { b.busy = false; wake(b, false); lookAhead(b); walk(b, me).catch(quiet); idle(b, me).catch(quiet); }
  acts(me).catch(quiet);
}
// Nothing stops in mid-air: what is said fades out and each one hops to its place.
function rest() {
  clearTimeout(timer);
  const me = ++run;
  for (const el of [...props]) drop(el);
  timer = setTimeout(() => { for (const b of bots) walk(b, me).catch(quiet); }, 450);
}
const later = (ms) => { clearTimeout(timer); timer = setTimeout(begin, ms); };

function onFocus() {
  calm = true; rest();
  art.classList.remove("live");
  const a = art.getBoundingClientRect(), c = card.querySelector("input").getBoundingClientRect();
  for (const b of bots) if (b.name !== "sleepy") look(b, c.left + 60 - a.left, c.top - a.top);
}
function onBlur() { calm = !!card.querySelector("input").value; if (!calm) later(1200); }
function onHidden() { if (document.hidden) rest(); else later(400); }
function onPointer(e) {
  const a = art.getBoundingClientRect();
  const first = !pointer || Date.now() - pointer.at > 200;
  if (!first) return;
  pointer = { x: e.clientX - a.left, y: e.clientY - a.top, at: Date.now() };
  if (!calm) for (const b of bots) if (!b.busy && !b.el.classList.contains("doze")) look(b, pointer.x, pointer.y);
}
// A bot that is tapped wakes up, hops and smiles; the others look at it.
function onTap(e) {
  if (calm) return;
  const a = art.getBoundingClientRect(), x = e.clientX - a.left, y = e.clientY - a.top;
  const hit = bots.find((b) => Math.abs(x - b.home - b.x) < b.size * .7 && y > b.top - b.size * .3 && y < b.top + b.size * 1.2);
  for (const b of bots) if (b !== hit && !b.busy && !b.el.classList.contains("doze")) look(b, x, y);
  if (!hit) return;
  wake(hit, true); jump(hit.face, 1.3); hit.face.classList.add("glad");
  setTimeout(() => { hit.face.classList.remove("glad"); if (!hit.busy) wake(hit, false); }, 1400);
}
let width = 0;
function onResize() {
  if (innerWidth === width) return; // a phone's address bar or keyboard only changes the height
  width = innerWidth;
  rest(); clearTimeout(timer);
  timer = setTimeout(() => { measure(); begin(); }, 300);
}
const less = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
const listen = (add) => {
  const f = add ? "addEventListener" : "removeEventListener";
  card[f]("focusin", onFocus); card[f]("focusout", onBlur);
  document[f]("visibilitychange", onHidden);
  window[f]("resize", onResize);
  if (matchMedia("(hover: hover)").matches) window[f]("pointermove", onPointer, { passive: true });
  art[f]("pointerdown", onTap, { passive: true });
  less[f]("change", stop);
};
export function start(artEl, cardEl) {
  if (on || !artEl.animate || !less || less.matches) return;
  art = artEl; card = cardEl; on = true; calm = card.contains(document.activeElement); width = innerWidth;
  measure(); listen(true);
  if (calm) onFocus(); else begin();
}
export function stop() {
  if (!on) return;
  on = false; run++; clearTimeout(timer); listen(false);
  for (const el of art.querySelectorAll(".prop")) el.remove(); // also what is fading out, which is not in props any more
  props.clear(); art.classList.remove("live");
  for (const b of bots) { b.el.style.translate = b.el.style.zIndex = ""; lookAhead(b); b.el.classList.remove("doze"); }
}
// The sign-in mail is on its way: the one in the middle throws the envelope.
export function sent() {
  if (!on) return;
  const b = bots.find((x) => x.slot === Math.floor(mid()));
  look(b, art.clientWidth, 0); hop(b, 0, 26);
  setTimeout(() => {
    if (!on) return;
    toss("mail", { x: b.home + b.x, y: b.top - 10 }, { x: art.clientWidth + 40, y: 20 }, 30, 900, 0);
    for (const o of bots) if (o !== b && !o.el.classList.contains("doze")) look(o, art.clientWidth, 0);
  }, 260);
}
