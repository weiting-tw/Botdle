// What browser.mjs plays (the sample project, the browser, the encryption), without its checks, and snap(), which
// photographs a screen, counts its words and notes which dictionary keys are on it.
//   node review/all-screens/scripts/<area>.mjs [part of a name]     pictures and their notes go to $OUT
// ROOT: the checkout whose web/ is photographed (default: this one). DARK=1: dark pictures. LOCALE=en-US: English.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
export const ROOT = process.env.ROOT ?? fileURLToPath(new URL("../../..", import.meta.url));
export const OUT = process.env.OUT ?? fileURLToPath(new URL("..", import.meta.url));
mkdirSync(join(OUT, "meta"), { recursive: true });
const tests = join(ROOT, "web/tests/");
const text = readFileSync(join(tests, "browser.mjs"), "utf8"), end = text.indexOf("// ---- pages that are already out");
const names = [...text.slice(0, end).matchAll(/^(?:async )?(?:function|const) (\w+)/gm)].map((m) => m[1]).filter((n, i, all) => all.indexOf(n) === i && n !== "ONLY");
const file = join(tests, `_words-${process.pid}.mjs`);
writeFileSync(file, `${text.slice(0, end).replace("const ONLY = process.env.ONLY;", 'const ONLY = "\\0none";').replace("process.argv[2]", "undefined")}\nexport { ${names.join(", ")}, server, site, home, origin, png, until, zhHant, en, SUPABASE_URL };\n`);
export const x = await import(pathToFileURL(file)).finally(() => import("node:fs").then((fs) => fs.rmSync(file, { force: true })));

export const SIZE = { width: 390, height: 844 }, DESK = { width: 1280, height: 800 };
const colorScheme = process.env.DARK ? "dark" : "light", locale = process.env.LOCALE ?? "zh-TW";
/** Options for x.open(): a phone 390 wide, in Chinese and light. more: anything else open() takes (signedIn, answers, ...). */
export const phone = (more = {}) => ({ ...x.PHONE, viewport: { ...SIZE }, deviceScaleFactor: 2, colorScheme, locale, fine: /./, ...more });
export const desk = (more = {}) => ({ viewport: { ...DESK }, deviceScaleFactor: 2, reducedMotion: "reduce", colorScheme, locale, fine: /./, ...more });

const wanted = process.argv[2];
let bad = 0;
/** One browser of its own for each scene, closed after it. A scene that fails says so and the others go on. */
export async function scene(name, options, walk) {
  if (wanted && !name.includes(wanted)) return;
  const b = await x.open(options);
  try { await walk(b); } catch (e) { bad++; console.log(`FAILED ${name}: ${e.message.split("\n").slice(0, 6).join("\n  ")}`); await b.page.screenshot({ path: join("/tmp", `failed-${name.replace(/\W+/g, "-")}.png`) }).catch(() => {}); }
  await b.context.close();
}
export async function done() { await x.browser.close(); x.server.close(); x.proxy.close(); process.exit(bad ? 1 : 0); }

const dictionary = (locale.startsWith("zh") ? x.zhHant : x.en).text;
const quote = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), bare = (s) => s.replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim();
const patterns = Object.entries(dictionary).flatMap(([key, v]) => (typeof v === "string" ? [v] : Object.values(v)).filter((s) => typeof s === "string").map((s) => bare(s)).filter((s) => s.replace(/\{\w+\}/g, "").trim()).map((s) => { const re = s.split(/\{\w+\}/).map(quote).join("[^\\n]{0,200}?"); return [key, s.length < 6 ? new RegExp(`^${re}$`, "m") : new RegExp(re), s]; })); // a short one only as a line of its own
/** Characters: each Chinese character is one, each run of letters or digits is one, punctuation and pictures are none. */
export const count = (s) => (s.match(/[\u3400-\u9fff]|[A-Za-z0-9][A-Za-z0-9_.'@:/-]*/g) ?? []).length;

/**
 * Takes the picture. name: "area-NN-screen" (add "-desk" for a wide one). title: the screen, in Chinese. how: how a person gets there, in Chinese.
 * By default the window grows until nothing in the uppermost dialog (or, tall: true, the page) has to be scrolled, so that all its words are in the picture; tall: false leaves it.
 * of: selector of what the words are read from, when the uppermost dialog or the page is not right.
 */
export async function snap(b, name, { title, how, tall, of } = {}) {
  const { page } = b;
  if (!/^[a-z]+-\d\d-[a-z0-9-]+$/.test(name) || !title || !how) throw new Error(`snap: ${name} needs a proper name, title and how`);
  await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(250);
  const size = page.viewportSize();
  const over = () => page.evaluate((tall) => {
    const open = [...document.querySelectorAll("dialog[open]")].at(-1); if (!open && !tall) return 0;
    const all = [open ?? document.scrollingElement, ...(open ?? document).querySelectorAll("*")].filter((n) => n.checkVisibility() && n.tagName !== "TEXTAREA");
    return Math.max(0, ...all.filter((n) => n === document.scrollingElement || /auto|scroll/.test(getComputedStyle(n).overflowY)).map((n) => n.scrollHeight - n.clientHeight));
  }, tall);
  if (tall !== false) for (let i = 0; i < 6; i++) {
    const more = await over(); if (more < 2) break;
    await page.setViewportSize({ width: size.width, height: Math.min(4000, page.viewportSize().height + Math.ceil(more)) }); await page.waitForTimeout(120);
  }
  const words = await page.evaluate((of) => {
    const open = [...document.querySelectorAll("dialog[open]")].at(-1), roots = of ? [...document.querySelectorAll(of)] : [open ?? document.body, ...(open ? [...document.querySelectorAll("#toast, #undo, [popover]")].filter((n) => !open.contains(n)) : [])];
    const seen = (n) => { if (!n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false; const r = n.getBoundingClientRect(); return r.width > 1.5 && r.height > 1.5 && r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight; };
    const out = [];
    for (const root of roots) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let last = null;
      for (let t; t = walk.nextNode();) {
        const p = t.parentElement; if (!t.data.trim() || !seen(p) || p.closest("svg, script, style, option, .sr")) continue;
        const block = p.closest("p, li, button, h1, h2, h3, h4, td, th, label, summary, dt, dd, div, legend, a, small, pre, section");
        if (block === last) out[out.length - 1] += t.data; else out.push(t.data); last = block;
      }
      for (const n of root.querySelectorAll("input, textarea, select")) if (seen(n)) { const v = n.tagName === "SELECT" ? n.selectedOptions[0]?.text : !/radio|checkbox|file/.test(n.type) && (n.value || n.placeholder); if (v) out.push(v); }
    }
    return out.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  }, of);
  const said = words.join("\n"), keys = [...new Set(patterns.filter(([, re, s]) => s.length > 1 && re.test(said)).map(([key]) => key))];
  await page.screenshot({ path: join(OUT, `${name}.png`) });
  const chars = count(said), taken = page.viewportSize();
  writeFileSync(join(OUT, "meta", `${name}.json`), `${JSON.stringify({ name, title, how, chars, size: taken, keys, words }, null, 1)}\n`);
  if (taken.height !== size.height) { await page.setViewportSize(size); await page.waitForTimeout(100); }
  console.log(`${name}  ${chars} 字  ${taken.width}x${taken.height}`);
}
