// How the bots' faces are put together and what they do (web/faces.js).
//   cd web/tests && npm install jsdom@25 && node faces.test.mjs
import { JSDOM } from "jsdom";
import fs from "fs";
import { fileURLToPath } from "url";
import path from "path";
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..") + "/";
let n = 0, bad = 0;
const check = (name, ok, got = "") => { n++; if (!ok) { bad++; console.log("FAIL", name, got); } };
const w = new JSDOM("<!doctype html><html><head></head><body><p id=\"a\"></p></body></html>", { url: "http://localhost/", pretendToBeVisual: true }).window, d = w.document;
let less = false; const moved = [];
Object.assign(globalThis, { window: w, document: d, innerWidth: 800, innerHeight: 600, matchMedia: () => ({ get matches() { return less; } }) });
w.HTMLElement.prototype.animate = function (f) { moved.push([this, f]); return {}; };
const F = await import(dir + "faces.js");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const names = Array.from({ length: 4000 }, (_, i) => `bot-${i}`), all = names.map((x) => F.looks(x)), key = (l) => JSON.stringify(l);
check("the same name always gets the same face", names.every((x, i) => key(F.looks(x)) === key(all[i])));
check("many faces", new Set(all.map(key)).size > 3300, new Set(all.map(key)).size);
const kinds = (k) => new Set(all.map((l) => l[k])).size;
check("every part is used", kinds("head") === 8 && kinds("top") === 10 && kinds("ears") === 7 && kinds("eyes") === 16 && kinds("mouth") === 8 && kinds("plate") === 4, ["head", "top", "ears", "eyes", "mouth", "plate"].map(kinds).join());
check("the kind of eyes stays what it was", names.every((x, i) => Math.floor(all[i].eyes / 4) === (F.hash(x) >>> 4) % 4));
check("parts that don't go together never meet", all.every((l) => !(l.plate === "mask" && (l.head === 3 || l.top === "rotor")) && !(l.head === 2 && [5, 6, 7].includes(l.eyes)) && !(["point", "flop"].includes(l.ears) && ["two", "three", "rotor", "dish"].includes(l.top))));
check("the app's own face is the plain one", F.looks("botdle").ears === "none" && F.looks("botdle").eyes === 0);
const old = "2026-12-20T00:00:00+00:00", late = "2026-12-24T10:30:00.123456+00:00";
check("a bot from before keeps the face it had", names.every((x) => { const l = F.looks(x, old); return l.first && l.eyes === (F.hash(x) >>> 4) % 4 && !F.drawing(l).includes("fa-ears"); }));
check("a bot made later has one of the new ones", names.every((x, i) => key(F.looks(x, late)) === key(all[i])) && !F.looks("x", null).first);
check("two bots with one name in two workspaces are not mixed up", F.drawFace("coder", 1, { made: old }).querySelector(".fa-nub") && !F.drawFace("coder", 1, { made: late }).querySelector(".fa-nub"));
check("every drawing is whole", [...all, ...[0, 1, 2, 3].map((eyes) => ({ first: true, eyes }))].every((l) => { const s = F.drawing(l); return !/undefined|NaN|null/.test(s) && (s.match(/<g/g).length === s.match(/<\/g>/g).length) && s.includes("fa-eyes") && s.includes("fa-shut") && s.includes("fa-glad"); }));

const f = F.drawFace('x"><b>', 3, { cls: " asleep" });
check("a name is never read as HTML", f.dataset.bot === 'x"><b>' && !f.querySelector("b") && f.className === "face drawn f3 asleep" && f.getAttribute("aria-hidden") === "true");
const one = F.drawFace("coder", 1), two = F.drawFace("coder", 1), other = F.drawFace("scout", 2);
d.getElementById("a").append(one, two, other, f);
F.smile("coder", 60);
check("a bot smiles wherever it is, the others don't", one.classList.contains("glad") && two.classList.contains("glad") && !other.classList.contains("glad"));
check("also where it is drawn meanwhile", F.drawFace("coder", 1).classList.contains("glad"));
await sleep(110);
check("and only for a moment", !one.classList.contains("glad") && !F.drawFace("coder", 1).classList.contains("glad"));
F.hop(one); check("it hops", moved.length >= 1 && moved[0][0] === one);
moved.length = 0; F.hop(f); check("asleep it only opens its eyes a little", f.classList.contains("peek") && !JSON.stringify(moved.map((m) => m[1])).includes("translateY"));
F.turn(one, 1, -1); check("the eyes turn", one.style.getPropertyValue("--ex") === "6.0px" && one.style.getPropertyValue("--ey") === "-5.0px");
F.ahead(one); check("and look ahead again", !one.style.getPropertyValue("--ex"));
less = true; moved.length = 0; F.hop(two); F.blink(two);
check("less motion: nothing moves", !moved.length);
const pic = d.createElement("span"); less = false; F.hop(pic); check("a face with a picture of its own hops too", moved.some((m) => m[0] === pic));
const css = fs.readFileSync(dir + "style.css", "utf8");
check("every part has its colour", [...new Set(all.map(F.drawing).join("").match(/fa-[a-z-]+/g))].filter((c) => !["fa-eyes", "fa-look", "fa-top", "fa-ears", "fa-mouth", "fa-on-none", "fa-dark-line"].includes(c)).every((c) => css.includes(`.${c}`)));
console.log(`${n - bad}/${n} passed`); process.exit(bad ? 1 : 0);
