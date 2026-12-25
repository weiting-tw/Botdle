// contrasts() of web/tests/browser.mjs, for looking at the preview with it.
window.contrasts = (within, shapes, rings) => {
  const style = (n, pseudo) => getComputedStyle(n, pseudo);
  const read = (text) => { // rgb(), or color(srgb ...) from a color-mix()
    const [, how, body] = /^(rgba?|color)\((.*)\)$/.exec(text) ?? [], srgb = how === "color";
    const n = body?.replace(/^srgb /, "").split(/[\s,/]+/).map((x) => x === "none" ? 0 : Number(x));
    if (!n || n.length < 3 || n.some(Number.isNaN)) throw new Error(`can't read the colour ${text}`);
    return [...n.slice(0, 3).map((x) => srgb ? x * 255 : x), n[3] ?? 1];
  };
  const over = (top, under) => [...[0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])), 1];
  const light = (c) => { const [r, g, b] = c.map((v) => v / 255).map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
  const ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
  const shown = (n) => n.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const holds = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  // Some grounds are a ::before that lies over the whole of it (the channel that is open, the switch of the search).
  const drawn = (n, x, y) => ["::before", "::after"].flatMap((which) => {
    const s = style(n, which);
    if (s.content === "none" || s.position !== "absolute" || (s.maskImage || s.webkitMaskImage || "none") !== "none") return [];
    let to = n; while (to.parentElement && style(to).position === "static") to = to.parentElement;
    const r = to.getBoundingClientRect(), move = new DOMMatrix(s.transform === "none" ? "" : s.transform);
    const left = r.left + to.clientLeft + parseFloat(s.left) + move.e, top = r.top + to.clientTop + parseFloat(s.top) + move.f;
    return holds({ left, top, right: left + parseFloat(s.width), bottom: top + parseFloat(s.height) }, x, y) ? [read(s.backgroundColor)] : [];
  });
  // -> [the colour as it is seen, its ground], or null on a picture
  const seen = (colour, n, x, y) => {
    const up = [];
    for (let at = n; at; at = at.parentElement) {
      const s = style(at), own = read(s.backgroundColor), grounds = [own, ...drawn(at, x, y)];
      if (/url\(/.test(s.backgroundImage)) return null;
      up.unshift({ grounds, faded: Number(s.opacity) });
      if (grounds.some((c) => c[3] === 1) && !up.some((u) => u.faded < 1)) break;
      if ([...at.querySelectorAll("img, canvas, video")].some((m) => m.checkVisibility({ visibilityProperty: true }) && holds(m.getBoundingClientRect(), x, y))) return null;
      const beside = []; // what is laid over its neighbours has them behind it (the menu button in a channel's row)
      if (s.position === "absolute") for (let by = at.previousElementSibling; by; by = by.previousElementSibling) if (shown(by) && holds(by.getBoundingClientRect(), x, y)) beside.unshift(read(style(by).backgroundColor), ...drawn(by, x, y));
      if (beside.length) up.unshift({ grounds: beside, faded: 1 });
    }
    const paint = (i, under) => {
      if (i === up.length) return [over(colour, under), under];
      const inside = paint(i + 1, up[i].grounds.reduce((u, c) => over(c, u), under));
      return inside.map((c) => over([...c.slice(0, 3), up[i].faded], under));
    };
    return paint(0, [255, 255, 255, 1]);
  };
  const name = (n) => { const one = (x) => x.id ? `#${x.id}` : `${x.localName}${[...x.classList].map((c) => `.${c}`).join("")}`, up = n.parentElement; return n.id || !up ? one(n) : `${up.id || !up.parentElement ? "" : `${one(up.parentElement)} > `}${one(up)} > ${one(n)}`; };
  const hex = (c) => `#${c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
  const found = { count: 0, bad: [] };
  const judge = (n, says, pair, least) => {
    if (!pair) return;
    const got = ratio(...pair);
    found.count++;
    if (got < least) found.bad.push(`${name(n)} "${says.trim().replace(/\s+/g, " ").slice(0, 24)}" ${hex(pair[0])} on ${hex(pair[1])} ${got.toFixed(2)} (${least})`);
  };
  const middle = (r) => [r.left + r.width / 2, r.top + r.height / 2];
  const words = (n, says, s, r) => { const size = parseFloat(s.fontSize); judge(n, says, seen(read(s.color), n, ...middle(r)), size >= 24 || (size >= 18.66 && s.fontWeight >= 700) ? 3 : 4.5); };
  const root = document.querySelector(within), modal = [...document.querySelectorAll("dialog:modal")].at(-1);
  if (modal && !modal.contains(root)) throw new Error(`${within} is under #${modal.id}`);
  const OUT = ".sr, [aria-hidden=true], :disabled, [aria-disabled=true], option, script, style";
  const out = (n) => n.closest(OUT) || n.closest("label")?.control?.disabled || !shown(n);
  const all = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), range = document.createRange();
  for (let text; (text = all.nextNode());) {
    const n = text.parentElement;
    if (!text.data.trim() || n.localName === "textarea" || out(n)) continue;
    range.selectNodeContents(text);
    const r = [...range.getClientRects()].find((x) => x.width > 1 && x.height > 1);
    if (r) words(n, text.data, style(n), r);
  }
  for (const n of root.querySelectorAll("input:not([type=checkbox], [type=radio], [type=file], [type=range]), textarea, select")) {
    const says = n.selectedOptions?.[0]?.text || n.value || n.placeholder;
    if (says && !out(n)) words(n, says, style(n, n.value || n.selectedOptions ? null : "::placeholder"), n.getBoundingClientRect());
  }
  if (shapes) for (const n of root.querySelectorAll(shapes)) if (shown(n)) judge(n, "", seen(read(style(n).backgroundColor), n.parentElement.closest("button"), ...middle(n.getBoundingClientRect())), 3);
  if (rings) {
    const before = document.activeElement;
    for (const n of root.querySelectorAll(rings)) {
      n.focus({ preventScroll: true, focusVisible: true });
      if (document.activeElement !== n || !shown(n)) continue;
      const s = style(n), within = parseFloat(s.outlineOffset) < 0; // on itself, or around it
      judge(n, "its ring", s.outlineStyle === "none" || !parseFloat(s.outlineWidth) ? [[0, 0, 0], [0, 0, 0]] : seen(read(s.outlineColor), within ? n : n.parentElement, ...middle(n.getBoundingClientRect())), 3);
    }
    before?.focus?.({ preventScroll: true });
  }
  return found;
};
