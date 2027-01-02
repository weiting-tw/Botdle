// The colours of the page: every one is a token at the top of style.css, and what is
// read or told apart by them has enough contrast (WCAG 2.1) in light and dark, with every set of colours.
// This is the contrast check that stops a merge: it reads style.css. scripts/check_contrast.py only counts the table in docs/design-system.md.
//   cd web/tests && node theme.test.mjs       (needs nothing installed)
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(web, f), "utf8");
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };

const css = read("style.css"), END = "/* ---- end of colours ---- */", at = css.indexOf(END);
const bare = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/url\("data:[^"]*"\)/g, "url()");
const tokens = bare(css.slice(0, at)), rules = bare(css.slice(at));

// --- no colour outside the tokens. A mask is no colour: only how much shows.
const literals = (s) => s.replace(/--fade:[^;]*;/g, "").match(/#[0-9a-f]{3,8}\b(?![^{};]*\{)|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\([^)]*\)|[:\s,](?:white|black|red|green|blue|gray|grey|yellow|orange|purple|pink)(?=[\s;,)}])/gi) ?? [];
check("a colour written into a rule is found", ["a { color: #fff; }", "a { border: 1px solid rgba(0, 0, 0, .1); }", "a { color: white }", "a{background:#1D4ED8}"].every((s) => literals(s).length === 1) && !literals("#add-back { color: var(--bad); } #face, #dead:hover { top: 0 }").length);
for (const [file, text] of [["style.css", rules], ["about/about.css", bare(read("about/about.css"))], ["oauth/consent/consent.css", bare(read("oauth/consent/consent.css"))], ...["policies", "licenses"].map((f) => `scripts/${f}/page.css`).map((f) => [f, bare(read(`../${f}`))])]) {
  check(`${file}: rules only use the tokens`, at > 0 && !literals(text).length, literals(text).join(" "));
}
const code = ["app.js", "el.js", "dms.js", "message-text.js", "progress.js", "home.js", "faces.js", "theme.js"].flatMap((f) => (read(f).replace(/^\s*\/\/.*$/gm, "").match(/["'`]#[0-9a-f]{6}["'`]|rgba?\(/gi) ?? []).map((m) => `${f}: ${m}`));
check("the scripts write no colour either", !code.length, code.join(" "));

// --- the tokens as a browser has them, for each mode and each part of the page with values of its own
const blocks = [...tokens.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.trim(), set: Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()])) }));
const part = (word) => Object.assign({}, ...blocks.filter((b) => b.sel.split(/,\s*/).includes(word)).map((b) => b.set));
const MODES = ["light", "dark"], THEMES = [...new Set([...tokens.matchAll(/\[data-theme="(\w+)"\]/g)].map((m) => m[1]))];
function page(mode, theme, inside) {
  // What counts for <html>: selectors of one element, with these attributes. As in CSS, more of them win, and then the later one.
  const weight = (sel) => Math.max(0, ...sel.split(/,\s*/).filter((s) => /^(:root)?(\[[^\]]*\])*$/.test(s) && [...s.matchAll(/\[data-(\w+)="(\w+)"\]/g)].every(([, k, v]) => v === { mode, theme }[k])).map((s) => s.match(/:root|\[/g).length));
  const on = blocks.filter((b) => weight(b.sel)).sort((a, b) => weight(a.sel) - weight(b.sel));
  const root = Object.assign({}, ...on.map((b) => b.set)), own = inside ? part(inside) : {};
  const split = (s) => { const out = [""]; let deep = 0; for (const c of s) { if (c === "(") deep++; if (c === ")") deep--; if (c === "," && !deep) out.push(""); else out[out.length - 1] += c; } return out.map((x) => x.trim()); };
  const value = (v, from) => {
    const name = /^var\((--[\w-]+)\)$/.exec(v)?.[1];
    if (name) return from[name] !== undefined && from !== root ? value(from[name], root) : value(root[name] ?? `missing ${name}`, root);
    const hex = /^#([0-9a-f]{6})$/i.exec(v)?.[1];
    if (hex) return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const mix = /^color-mix\((.*)\)$/.exec(v)?.[1];
    if (mix) {
      const [, a, b] = split(mix), [, first, share] = /^(.*?)\s+([\d.]+)%$/.exec(a), [x, y] = [value(first, from), value(b, from)];
      return x.map((n, i) => n * share / 100 + y[i] * (1 - share / 100));
    }
    throw new Error(`${mode}, ${theme}: can't read the colour ${v}`);
  };
  return (name) => value(own[name] ?? `var(${name})`, own[name] ? root : own);
}
const light = (rgb) => { const [r, g, b] = rgb.map((v) => v / 255).map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
check("the contrast is counted as WCAG does", contrast([0, 0, 0], [255, 255, 255]).toFixed(1) === "21.0" && contrast([0x3A, 0x4F, 0xE0], [255, 255, 255]).toFixed(2) === "6.22");
check("both modes have the same tokens", (() => { const [l, d] = MODES.map((m) => blocks.filter((b) => b.sel.includes("data-mode") === (m === "dark") && b.sel.startsWith(":root"))); const has = new Set(l.flatMap((b) => Object.keys(b.set))); return d.length && d.flatMap((b) => Object.keys(b.set)).every((k) => has.has(k)); })());

// --- what lies on what. TEXT: 4.5, SHAPE (borders, dots, icons, focus rings): 3.
const TEXT = 4.5, SHAPE = 3, GROUNDS = ["--paper", "--mist"];
const pairs = (least, on, ...names) => names.flatMap((n) => on.map((o) => [n, o, least]));
const PAGE = [
  ...pairs(TEXT, [...GROUNDS, "--bubble", "--accent-soft", "--chip", "--quote", "--quote-hover", "--warn-soft", "--bad-soft", "--ok-soft"], "--text"),
  ...pairs(TEXT, [...GROUNDS, "--bubble", "--chip", "--quote", "--quote-hover"], "--muted"),
  ...pairs(TEXT, [...GROUNDS, "--accent-soft", "--bubble"], "--accent-text"),
  ...pairs(TEXT, ["--accent", "--accent-press", "--ok", "--bad"], "--on-accent"),
  ...pairs(TEXT, ["--thread", "--thread-bubble"], "--text", "--muted", "--accent-text"), // a thread has a ground of its own
  ...pairs(TEXT, [...GROUNDS], "--ok", "--bad", "--warn"),
  ["--ok", "--ok-soft", TEXT], ["--warn", "--warn-soft", TEXT], ["--bad", "--bad-soft", TEXT], ["--e2e", "--e2e-soft", TEXT], ["--e2e", "--paper", TEXT],
  ["--disabled-text", "--disabled-bg", TEXT], ["--text", "--mark", TEXT], ["--text", "--tab", TEXT], ["--accent-text", "--tab", TEXT],
  ["--banner-text", "--banner-bg", TEXT], ["--banner-btn-text", "--banner-btn-bg", TEXT],
  ["--on-ink", "--ink", TEXT], ["--on-ink-2", "--ink", TEXT], ["--on-ink", "--ink-2", TEXT],
  ...["", "-pdf", "-office", "-text", "-audio", "-media"].map((k) => ["--on-file", `--file${k}`, TEXT]),
  ...pairs(SHAPE, [...GROUNDS, "--accent-soft", "--thread"], "--edge"),
  ...pairs(SHAPE, GROUNDS, "--accent", "--ok", "--idle", "--bad", "--e2e", "--face-asleep"),
  ["--busy", "--paper", SHAPE], // the ring around a dot is always --paper
  ["--on-busy", "--busy", SHAPE],
];
const RAISED = [ // sheets and menus
  ...pairs(TEXT, ["--paper", "--mist", "--accent-soft", "--chip", "--tab"], "--text"), ...pairs(TEXT, ["--paper", "--mist", "--chip", "--accent-soft"], "--muted"),
  ...pairs(TEXT, ["--paper", "--mist", "--accent-soft", "--tab"], "--accent-text"), ...pairs(TEXT, ["--paper"], "--ok", "--bad", "--warn"),
  ...pairs(SHAPE, ["--paper"], "--edge", "--accent", "--ok", "--busy", "--idle", "--bad", "--face-asleep"),
];
const SIDE = [
  ...pairs(TEXT, ["--bg-sidebar", "--sidebar-hover"], "--on-sidebar", "--on-sidebar-muted"), ["--on-sidebar-active", "--sidebar-active", TEXT], ["--accent-text", "--sidebar-active", TEXT],
  // The ring around what the keyboard is at, and how a bot is: words and dots.
  ["--on-sidebar", "--bg-sidebar", SHAPE], ...pairs(TEXT, ["--bg-sidebar", "--sidebar-hover"], "--ok", "--idle", "--bad", "--warn", "--busy"), // a row under the pointer has the other ground
  ["--on-busy", "--busy", SHAPE], ["--face-asleep", "--bg-sidebar", SHAPE],
];
const inputs = [...read("index.html").matchAll(/name="theme" value="(\w+)"/g)].map((m) => m[1]);
check("every set of colours can be picked, and theme.js knows it", THEMES.length === 5 && inputs.join() === THEMES.join() && read("theme.js").includes(`theme: [${THEMES.map((x) => `"${x}"`).join(", ")}]`), `${THEMES} / ${inputs}`);
const sets = blocks.filter((b) => b.sel.includes("data-theme")).map((b) => Object.keys(b.set).sort().join());
check("each has all of its tokens, for light and for dark, and no state", sets.length === THEMES.length * 2 && new Set(sets).size === 1 && !/--(ok|warn|bad|busy|idle|e2e|face)/.test(sets[0]), sets.join("\n"));
for (const mode of MODES) for (const theme of THEMES) {
  for (const [where, inside, list] of [["the page", "", PAGE], ["sheets and menus", ".sheet", RAISED], ["the left side", "#sidebar", SIDE]]) {
    const of = page(mode, theme, inside), got = list.map(([a, b, least]) => ({ a, b, least, is: contrast(of(a), of(b)) }));
    const bad = got.filter((g) => g.is < g.least).map((g) => `${g.a} on ${g.b}: ${g.is.toFixed(2)} < ${g.least}`);
    check(`${mode}, ${theme}: ${where}, ${list.length} pairs`, !bad.length, `\n  ${bad.join("\n  ")}`);
  }
  // A bot's colour is fixed. Its eyes stand out from its head, and the head or the eyes from the ground.
  const of = page(mode, theme, ""), blind = [];
  for (const [ground, inside] of [["--paper", ""], ["--mist", ""], ["--thread", ""], ["--paper", ".sheet"], ["--bg-sidebar", "#sidebar"], ["--sidebar-hover", "#sidebar"]]) {
    const under = page(mode, theme, inside)(ground);
    for (let i = 0; i < 8; i++) {
      const head = of(`--face-${i}`), eyes = of(i === 4 ? "--face-dark" : "--face-light");
      if (contrast(eyes, head) < 3 || Math.max(contrast(head, under), contrast(eyes, under)) < 3) blind.push(`--face-${i} on ${ground} ${inside}`);
    }
  }
  check(`${mode}, ${theme}: every bot's face can be made out`, !blind.length, blind.join(", "));
}

// --- before the first picture
for (const [file, up] of [["index.html", ""], ["about/index.html", "../"], ["oauth/consent/index.html", "../../"]]) {
  const html = read(file);
  check(`${file}: theme.js runs before any style is loaded, and is no module`, html.includes(`<script src="${up}theme.js"></script>`) && html.indexOf(`<script src="${up}theme.js">`) < html.search(/<link rel="stylesheet"/));
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
