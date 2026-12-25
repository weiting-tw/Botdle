// How a built-in bot face is drawn. A face is put together from parts (head, top,
// ears, eyes, mouth, plate) that all come from the bot's handle, so a bot looks the
// same everywhere and always, or that somebody chose for it (readFace). The colour comes from
// outside: .f0 to .f7 in style.css set --c, and everything here is mixed from it.
//
// Drawn in a square of 100 by 100 that fills the face's box; the top may reach 12
// above it. Eyes, mouth and states work on every head:
//   .shut   eyes closed (.asleep: closed and grey)
//   .glad   smiling eyes
//   .think  eyes up, the top is at work
//   --ex, --ey   where the eyes look, in px of that square
// A face with a picture of its own has none of these parts; it still hops.
//
// Bots made before these faces came keep the one they had (FIRST): the plain
// rounded square with one of four pairs of eyes. The states work on it too.

export function hash(text) {
  let n = 2166136261;
  for (const ch of String(text ?? "")) n = Math.imul(n ^ ch.codePointAt(0), 16777619) >>> 0;
  return n ^ (n >>> 15);
}
const pick = (handle, part, list) => list[(hash(`${part}:${handle}`) >>> 0) % list.length];

// ---- shapes ----
const n1 = (x) => +x.toFixed(1);
const ell = (x, y, a, b = a) => `M${n1(x - a)} ${n1(y)}a${a} ${b} 0 1 0 ${2 * a} 0a${a} ${b} 0 1 0 ${-2 * a} 0z`;
const box = (x, y, w, h, r) => `M${n1(x + r)} ${n1(y)}h${n1(w - 2 * r)}a${r} ${r} 0 0 1 ${r} ${r}v${n1(h - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${r}h${n1(2 * r - w)}a${r} ${r} 0 0 1 ${-r} ${-r}v${n1(2 * r - h)}a${r} ${r} 0 0 1 ${r} ${-r}z`;
// A polygon with round corners.
function poly(points, r) {
  const at = (a, b) => { const d = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.min(r / d, .5); return `${n1(a[0] + (b[0] - a[0]) * k)} ${n1(a[1] + (b[1] - a[1]) * k)}`; };
  return points.map((p, i) => { const before = points.at(i - 1), after = points[(i + 1) % points.length]; return `${i ? "L" : "M"}${at(p, before)}Q${p[0]} ${p[1]} ${at(p, after)}`; }).join("") + "z";
}

// top: where the head begins. side: its left edge at the height of the ears.
// eye: the height of the eyes. in: half the room there is for a plate.
const HEADS = [
  { d: box(7, 13, 86, 86, 28), top: 13, side: 7, eye: 54, in: 35, corner: [25, 19] },
  { d: box(2, 25, 96, 73, 31), top: 25, side: 2, eye: 59, in: 40, corner: [24, 32] },
  { d: box(14, 10, 72, 89, 31), top: 10, side: 14, eye: 51, in: 29, corner: [29, 18] },
  { d: ell(50, 56, 43.5), top: 12.5, side: 6.5, eye: 54, in: 34, corner: [23, 24] },
  { d: poly([[25, 14], [75, 14], [98, 56], [75, 99], [25, 99], [2, 56]], 17), top: 14, side: 5, eye: 55, in: 34, corner: [26, 20] },
  { d: box(6, 17, 88, 80, 14), top: 17, side: 6, eye: 53, in: 36, corner: [21, 19] },
  { d: poly([[24, 11], [76, 11], [98, 99], [2, 99]], 25), top: 11, side: 13, eye: 56, in: 31, corner: [32, 17] },
  { d: poly([[3, 14], [97, 14], [80, 99], [20, 99]], 26), top: 14, side: 9, eye: 48, in: 35, corner: [22, 18] },
];

// What is on top of the head, from its middle (0, 0) up to -h. s: a line, f: a
// shape, tip: the part in the light colour, which moves while the bot thinks.
const TOPS = {
  nub: () => ({ f: "M-9 3v-6a9 9 0 0 1 18 0v6z" }),
  one: (h) => ({ s: `M0 3V${8 - h}`, tip: ell(0, 7.5 - h, 7.5) }),
  two: (h) => ({ s: `M-11 4L-20 ${7 - h}M11 4L20 ${7 - h}`, tip: ell(-20, 6 - h, 6) + ell(20, 6 - h, 6) }),
  three: (h) => ({ s: `M-19 5V${n1(-h * .3)}M0 3V${8 - h}M19 5V${n1(-h * .3)}`, tip: ell(-19, n1(-h * .35), 5.5) + ell(0, 6 - h, 5.5) + ell(19, n1(-h * .35), 5.5) }),
  ring: (h) => ({ s: `M0 3V-2${ell(0, n1(1 - h * .62), n1(h * .36))}` }),
  sprout: (h) => ({ s: `M0 3V${n1(-h * .5)}`, tip: `M0 ${n1(-h * .42)}C-3 ${2 - h} -14 ${-h} -21 ${1 - h}C-20 ${n1(-h * .45)} -10 ${n1(-h * .3)} 0 ${n1(-h * .42)}C3 ${1 - h} 12 ${-2 - h} 19 ${-1 - h}C19 ${n1(-h * .5)} 10 ${n1(-h * .32)} 0 ${n1(-h * .42)}z` }),
  dish: (h) => ({ s: `M0 3V${n1(-h * .45)}`, f: `M-16 ${n1(-h * .85)}h32a16 ${n1(h * .5)} 0 0 1 -32 0z`, tip: ell(0, n1(-h * .95), 5) }),
  rotor: (h) => ({ s: `M0 3V${6 - h}`, tip: `${ell(-13, 6 - h, 12, 4.5)}${ell(13, 6 - h, 12, 4.5)}` }),
  lean: (h) => ({ s: `M14 5L25 ${8 - h}`, tip: ell(26, 7 - h, 7) }),
  bald: () => ({}),
};
// The left ear, from the head's edge (0, 0) outwards; the right one is its mirror.
const EARS = {
  none: null,
  knob: { f: box(-7, -13, 14, 26, 5) },
  phones: { f: box(-10, -19, 19, 38, 9), in: box(-6, -10, 6, 20, 3) },
  fin: { f: poly([[8, -12], [-14, -26], [-9, 2], [8, 14]], 6) },
  loop: { s: "M3 -12H-1a7 7 0 0 0 -7 7V5a7 7 0 0 0 7 7H3" },
  flop: { corner: true, f: "M6 -4C-10 -8 -24 2 -26 20C-27 36 -12 38 -8 26C-6 16 0 10 10 8z" },
  point: { corner: true, f: poly([[-17, 14], [-13, -21], [13, -2]], 7), in: poly([[-11, 6], [-9, -11], [4, -1]], 4) },
};
const X = 16; // from the middle to an eye
const both = (f) => f(-X) + f(X);
// f: filled, holes stay open. s: lines. one: a single eye in the middle.
// Every row of four looks related: it is what a bot's eyes were before they had variants.
const EYES = [
  { f: both((x) => ell(x, 0, 7.5, 12.5)) },
  { f: both((x) => `M${x - 9} -3h18v3a9 10 0 0 1 -18 0z`), s: "M-28 -4H-4M4 -4H28" },
  { f: ell(-X, 0, 7.5, 12.5), s: "M7 3Q16 -8 25 3" },
  { f: both((x) => ell(x, 0, 9.5, 13.5) + ell(x + 2, -5, 4.5)) },

  { f: both((x) => ell(x, 0, 10)) },
  { f: both((x) => ell(x < 0 ? -17 : 17, 0, 15) + ell(x < 0 ? -14 : 20, -4, 6.5)) },
  { f: both((x) => ell(x, 0, 12.5) + ell(x, 0, 6)) },
  { f: ell(0, 0, 20) + ell(4, -4, 9), one: true },

  { f: both((x) => box(x - 9, -9, 18, 18, 4.5)) },
  { f: both((x) => box(x - 12, -6, 24, 12, 6)) },
  { s: both((x) => `M${x} -9V9M${x - 9} 0H${x + 9}`) },
  { f: box(-26, -11, 21, 21, 5) + box(9, -5, 14, 14, 4) },

  { f: both((x) => box(x - 5.5, -16, 11, 32, 5.5)) },
  { f: box(-21.5, -14, 11, 30, 5.5) + box(10.5, -4, 11, 20, 5.5), s: "M7 -15L24 -18" },
  { s: both((x) => `M${x - 9} 5Q${x} -12 ${x + 9} 5`) },
  { s: "M-24 -9L-10 0L-24 9M24 -9L10 0L24 9" },
];
// a little further apart than open eyes, or the two heavy lines run into one
const SHUT = both((x) => `M${x * 1.125 - 11} -2Q${x * 1.125} 14 ${x * 1.125 + 11} -2`), SHUT_ONE = "M-21 -3Q0 19 21 -3";
const PEEK = both((x) => `M${x - 9} -1h18a9 7 0 0 1 -18 0z`), PEEK_ONE = "M-15 -1h30a15 10 0 0 1 -30 0z";
const GLAD = both((x) => `M${x - 10} 5Q${x} -13 ${x + 10} 5`), GLAD_ONE = "M-16 6Q0 -15 16 6";
const MOUTHS = {
  none: {}, smile: { s: "M-9 -2Q0 8 9 -2" }, line: { s: "M-7 1H7" }, grille: { s: "M-10 -3V4M0 -3V4M10 -3V4" },
  oh: { f: ell(0, 1, 5.5, 6) }, smirk: { s: "M-6 2Q5 4 10 -3" }, cat: { s: "M-11 -1Q-5.5 6 0 -1Q5.5 6 11 -1" }, grin: { f: "M-10 -3h20a10 10 0 0 1 -20 0z" },
};
const PLATES = {
  none: null,
  visor: (h) => box(50 - h.in, h.eye - 19, 2 * h.in, 38, 19),
  screen: (h) => box(50 - h.in, h.eye - 24, 2 * h.in, 58, 15),
  mask: (h) => box(50 - h.in, h.eye - 24, 2 * h.in, 58, 22),
};

// The first face, as it was: x from the middle, width, height and corners of its eyes.
const FIRST = [[15, 14, 24, 7], [18, 20, 20, 10], [16.5, 17, 17, 4.3], [13.5, 11, 32, 5.5]];
const SINCE = Date.parse("2026-12-24T10:22:50Z"); // when the faces made of parts went live
const bars = (x, w, h, r) => box(-x - w / 2, -h / 2, w, h, r) + box(x - w / 2, -h / 2, w, h, r);
const drawFirst = (kind) => `<path class="fa-head fa-nub" d="M42 6V-2a8 8 0 0 1 16 0V6z"/><path class="fa-head" d="${box(0, 0, 100, 100, 32)}"/>`
  + `<g class="fa-look"><g transform="translate(50 50)"><g class="fa-eyes"><path class="fa-fill" d="${bars(...FIRST[kind])}"/></g>`
  + `<path class="fa-line fa-shut" d="${SHUT}"/><path class="fa-fill fa-peek" d="${PEEK}"/><path class="fa-line fa-glad" d="${GLAD}"/></g></g>`;

// The parts of a bot's face. made: when the bot was made. The kind of eyes is the one it has always had. Some
// parts are kept apart: they would cover each other, or together look like a
// character that people know from somewhere else.
export function looks(handle, made) {
  if (Date.parse(made) < SINCE) return { first: true, eyes: (hash(handle) >>> 4) % 4 };
  if (handle === "botdle") return { head: 0, top: "nub", ears: "none", eyes: 0, mouth: "none", plate: "none" }; // the sign of the app itself
  const head = pick(handle, "head", [0, 0, 1, 2, 3, 4, 5, 6, 7]);
  const ears = pick(handle, "ears", ["none", "none", "none", "knob", "phones", "fin", "loop", "flop", "point", "point"]);
  const top = pick(handle, "top", ears === "point" || ears === "flop" ? ["nub", "one", "ring", "bald", "bald"] : ["nub", "one", "one", "two", "two", "three", "ring", "sprout", "dish", "rotor", "lean", "bald"]);
  const plate = pick(handle, "plate", ["none", "none", "none", "visor", "screen", ...(head === 3 || top === "rotor" ? ["visor"] : ["mask"])]);
  const kind = (hash(handle) >>> 4) % 4, which = pick(handle, "eyes", [0, 1, 2, 3]);
  return { head, top, ears, eyes: kind * 4 + (kind === 1 && head === 2 ? 0 : which), mouth: pick(handle, "mouth", ["none", "none", ...Object.keys(MOUTHS)]), plate };
}

// ---- a face that somebody chose ----
// Kept as text, "head top ears eyes mouth plate": "3 two none 5 smile visor".
export const PARTS = { head: Object.keys(HEADS).map(Number), top: Object.keys(TOPS), ears: Object.keys(EARS), eyes: Object.keys(EYES).map(Number), mouth: Object.keys(MOUTHS), plate: Object.keys(PLATES) };
const WIDE = ["two", "three", "sprout", "dish", "rotor", "lean"]; // no room beside ears that stand on the head
// The same face where all parts go together. `keep` was chosen last: the others make room for it.
export function fit(look, keep) {
  const l = { ...look };
  if (l.plate === "mask" && (l.head === 3 || l.top === "rotor")) { if (keep === "plate") { if (l.head === 3) l.head = 0; if (l.top === "rotor") l.top = "one"; } else l.plate = "screen"; }
  if (l.head === 2 && [5, 6, 7].includes(l.eyes)) { if (keep === "head") l.eyes = 4; else l.head = 0; }
  if (["point", "flop"].includes(l.ears) && WIDE.includes(l.top)) { if (keep === "top") l.ears = "none"; else l.top = "one"; }
  return l;
}
export const faceText = (look) => Object.keys(PARTS).map((k) => look[k]).join(" ");
// Null for what is no face: nothing chosen, or a part that this page doesn't know.
export function readFace(text) {
  const words = String(text ?? "").split(" "), look = {};
  Object.entries(PARTS).forEach(([k, all], i) => { look[k] = all.find((x) => String(x) === words[i]); });
  return words.length === 6 && !Object.values(look).includes(undefined) ? fit(look) : null;
}
export const anyLook = () => looks(`${Math.random()}`);

// The drawing as text, for one <svg>. Only parts from the lists above go in.
export function drawing({ first, head = 0, top = "nub", ears = "none", eyes = 0, mouth = "none", plate = "none" }) {
  if (first) return drawFirst(eyes);
  const h = HEADS[head], t = TOPS[top](h.top + 12), e = EARS[ears], eye = EYES[eyes], m = MOUTHS[mouth], p = PLATES[plate]?.(h);
  const path = (cls, d, more = "") => d ? `<path class="${cls}" d="${d}"${more}/>` : "";
  const ear = e && `${path("fa-dark", e.f)}${path("fa-dark-line", e.s)}${path("fa-in", e.in)}`;
  const [x, y] = e?.corner ? h.corner : [h.side, h.eye + 1];
  // Below a visor the mouth is on the head itself.
  const face = plate === "visor" ? ["visor", "none"] : [plate, plate];
  return `<g transform="translate(50 ${h.top})"><g class="fa-top">${path("fa-dark-line", t.s)}${path("fa-dark", t.f)}${path("fa-tip", t.tip)}</g></g>`
    + (ear ? `<g class="fa-ears"><g transform="translate(${x} ${y})">${ear}</g><g transform="translate(${100 - x} ${y}) scale(-1 1)">${ear}</g></g>` : "")
    + path("fa-head", h.d) + path(plate === "mask" ? "fa-mask" : "fa-plate", p)
    + `<g class="fa-look"><g class="fa-on-${face[0]}" transform="translate(50 ${h.eye})"><g class="fa-eyes">${path("fa-fill", eye.f)}${path("fa-line", eye.s)}</g>`
    + `${path("fa-line fa-shut", eye.one ? SHUT_ONE : SHUT)}${path("fa-fill fa-peek", eye.one ? PEEK_ONE : PEEK)}${path("fa-line fa-glad", eye.one ? GLAD_ONE : GLAD)}</g>`
    + (mouth === "none" ? "" : `<g class="fa-mouth fa-on-${face[1]}" transform="translate(50 ${h.eye + (plate === "visor" ? 29 : plate === "none" ? 26 : 23)})">${path("fa-line thin", m.s)}${path("fa-fill", m.f)}</g>`) + "</g>";
}

const kept = new Map(); // look -> its <svg>: a long channel shows the same few bots again and again
function picture(look) {
  const key = Object.values(look).join(" ");
  let svg = kept.get(key);
  if (!svg) {
    const box = document.createElement("span");
    box.innerHTML = `<svg viewBox="0 0 100 100">${drawing(look)}</svg>`;
    kept.set(key, svg = box.firstChild);
  }
  return svg.cloneNode(true);
}
// The element. colour: 0 to 7. made: when the bot was made. look: parts other than its own.
export function drawFace(handle, colour, { cls = "", made, look = looks(handle, made) } = {}) {
  const f = document.createElement("span");
  f.className = `face drawn f${colour}${look.first ? " first" : ""}${cls}${moods.get(handle) > Date.now() ? " glad" : ""}`;
  f.dataset.bot = handle ?? ""; f.setAttribute("aria-hidden", "true");
  f.append(picture(look));
  return f;
}
// The faces that stand in a page from the start: <span class="face f1" data-look="head top ears eyes mouth plate">.
export function drawStill(root = document) {
  for (const f of root.querySelectorAll(".face[data-look]")) {
    const [head, top, ears, eyes, mouth, plate] = f.dataset.look.split(" ");
    f.classList.add("drawn"); f.innerHTML = `<svg viewBox="0 0 100 100">${drawing({ head: +head, top, ears, eyes: +eyes, mouth, plate })}</svg>`;
  }
}

// ---- what they do ----
// Everything here is an answer to something: the pointer or a finger comes near, a
// bot is pressed, called or done. Only blinking goes by itself, one bot at a time.
// The page is drawn again every few seconds, so what lasts longer than a moment is
// kept by handle (moods) or put back after drawing (lookAgain).
const less = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
const still = () => less?.matches ?? true;
const moods = new Map(); // handle -> until when it smiles
const NEAR = 240, SMILE = 1500;
const shown = (f) => { const b = f.getBoundingClientRect(); return b.width && b.bottom > 0 && b.top < innerHeight && b.right > 0 && b.left < innerWidth ? b : null; };

// A short hop, and the top of the head swings after it. A bot that is not
// connected cannot come: it opens its eyes a little and sleeps on.
export function hop(f, high = 1) {
  if (still() || !f?.animate) return;
  if (f.classList.contains("asleep")) {
    f.classList.add("peek"); setTimeout(() => f.classList.remove("peek"), 700);
    f.animate({ rotate: ["0deg", "-3deg", "2deg", "0deg"] }, { duration: 420, easing: "ease-in-out" });
    return;
  }
  const up = f.offsetWidth * .16 * high, foot = { transformOrigin: "50% 100%", zIndex: f.closest(".sheet-body")?.scrollTop ? 0 : 2 }; // above the title of a sheet, unless scrolled
  f.animate([{ ...foot, transform: "none", easing: "ease-out" }, { ...foot, transform: "scale(1.07, .9)", offset: .2, easing: "cubic-bezier(.2, .7, .3, 1)" },
    { ...foot, transform: `translateY(${-up}px) scale(.97, 1.04)`, offset: .5, easing: "ease-in" }, { ...foot, transform: "scale(1.05, .94)", offset: .78, easing: "ease-out" }, { ...foot, transform: "none" }], { duration: 440 });
  f.querySelector(".fa-top")?.animate({ rotate: ["0deg", "0deg", "-13deg", "9deg", "-4deg", "0deg"] }, { duration: 800, easing: "ease-in-out" });
}
// It smiles for a moment, wherever it is on the page.
export function smile(handle, ms = SMILE) {
  moods.set(handle, Date.now() + ms);
  const all = () => [...document.querySelectorAll(".face.drawn")].filter((f) => f.dataset.bot === handle);
  for (const f of all()) f.classList.add("glad");
  setTimeout(() => { if (moods.get(handle) > Date.now()) return; moods.delete(handle); for (const f of all()) f.classList.remove("glad"); }, ms + 20);
}
export function blink(f) {
  if (!still()) f?.querySelector(".fa-eyes")?.animate({ scale: ["1 1", "1 .1", "1 1"] }, { duration: 160, easing: "ease-in-out" });
}
// Turn the eyes: x and y from -1 to 1.
export const turn = (f, x, y) => { f.style.setProperty("--ex", `${(x * 6).toFixed(1)}px`); f.style.setProperty("--ey", `${(y * 5).toFixed(1)}px`); };
export const ahead = (f) => { f.style.removeProperty("--ex"); f.style.removeProperty("--ey"); };

let point = null, looking = new Set(), frame = 0, rest = 0;
// The bots close to the point look at it, the others look ahead again.
function lookAt() {
  frame = 0;
  // First where they all are, then the turning: one after the other the browser would lay out the page for each.
  const now = new Set(), found = [];
  if (point) for (const f of document.querySelectorAll(".face.drawn:not(.asleep)")) {
    const b = f.getBoundingClientRect();
    if (!b.width) continue;
    const dx = point.x - b.left - b.width / 2, dy = point.y - b.top - b.height / 2, far = Math.hypot(dx, dy);
    if (far <= NEAR && !f.closest("#login-art")) found.push([f, dx, dy, far, b.width]); // those have their own play (home.js)
  }
  for (const [f, dx, dy, far, width] of found) {
    const k = Math.min(1, far / (width * .8)) / (far || 1);
    turn(f, dx * k, dy * k); now.add(f);
  }
  for (const f of looking) if (!now.has(f)) ahead(f);
  looking = now;
}
// After the page was drawn again: the new faces look where the old ones did.
export function lookAgain() { if (point && !still()) lookAt(); }
function near(e) {
  if (still()) return;
  point = { x: e.clientX, y: e.clientY };
  frame ||= requestAnimationFrame(lookAt);
  clearTimeout(rest); rest = setTimeout(() => { point = null; lookAt(); }, e.pointerType === "mouse" ? 2500 : 900);
}
function blinkOne() {
  setTimeout(blinkOne, 2400 + Math.random() * 3600);
  if (document.hidden || still()) return;
  const awake = [...document.querySelectorAll(".face.drawn:not(.asleep, .glad)")].filter((f) => !f.closest("#login-art") && shown(f));
  blink(awake[Math.floor(Math.random() * awake.length)]);
}
export function liven() {
  if (!less || !globalThis.requestAnimationFrame) return;
  addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") near(e); }, { passive: true });
  addEventListener("pointerdown", near, { passive: true });
  // A large face stands alone and leads nowhere: pressing it is a hello.
  addEventListener("click", (e) => {
    const f = e.target.closest?.(".face.drawn");
    if (!f || f.closest("button, label, a, [role=button], [role=option], #login-art")) return;
    hop(f); if (f.dataset.bot && !f.classList.contains("asleep")) smile(f.dataset.bot);
  });
  setTimeout(blinkOne, 3000);
}
