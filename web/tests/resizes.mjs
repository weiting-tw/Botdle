// "ResizeObserver loop completed with undelivered notifications" names neither the element nor the observer. This one runs in
// a page before its own scripts and, when a browser says that, writes both to the console, with what the observers were told
// before: one message that begins with RESIZES. Until then it measures nothing and changes nothing: a layout that it asks for
// could hide the error.
export const RESIZES = "a resize that was not told: ";
export function watchResizes(says) {
  const Real = window.ResizeObserver, seen = new Map(), last = []; // seen: observer -> { by, told: element -> size }
  if (!Real) return;
  const name = (n) => `${n.localName}${n.id && `#${n.id}`}${[...n.classList].map((c) => `.${c}`).join("")}${n.dataset?.part ? `[${n.dataset.part}]` : ""}`;
  const px = (...n) => n.map((x) => Math.round(x * 100) / 100).join("x");
  const keep = (line) => { last.push(`${Math.round(performance.now())} ms ${line}`); if (last.length > 20) last.shift(); };
  window.ResizeObserver = class extends Real {
    constructor(f) {
      super((entries, observer) => {
        for (const { target, contentRect: c, borderBoxSize: [b] } of entries) me.told.set(target, `${px(c.width, c.height)} in ${px(b.inlineSize, b.blockSize)}`);
        keep(`${me.by}: ${entries.map((e) => `${name(e.target)} ${me.told.get(e.target)}`).join(", ")}`);
        return f.call(observer, entries, observer);
      });
      const from = new Error().stack.split("\n").filter((x) => /:\d+:\d+/.test(x))[1]; // the first is this line
      const me = { by: /([\w.-]+\.m?js:\d+:\d+)/.exec(from)?.[1] ?? "a script in the page", told: new Map() };
      seen.set(this, me);
    }
    observe(target, how) { super.observe(target, how); if (!seen.get(this).told.has(target)) seen.get(this).told.set(target, "nothing"); }
    unobserve(target) { super.unobserve(target); seen.get(this).told.delete(target); }
    disconnect() { super.disconnect(); seen.get(this).told.clear(); }
  };
  const now = (n) => {
    const s = getComputedStyle(n), sum = (...sides) => sides.reduce((all, x) => all + (parseFloat(s[x]) || 0), 0), r = n.getBoundingClientRect();
    return `${px(n.clientWidth - sum("paddingLeft", "paddingRight"), n.clientHeight - sum("paddingTop", "paddingBottom"))} in ${px(r.width, r.height)}`;
  };
  addEventListener("error", (e) => {
    if (!/ResizeObserver/.test(e.message)) return;
    // The size in whole pixels: clientWidth has no others.
    const whole = (size) => size.replace(/[\d.]+/g, (x) => Math.round(x));
    const open = [...seen.values()].flatMap(({ by, told }) => [...told].filter(([n, was]) => n.isConnected && whole(was) !== whole(now(n))).map(([n, was]) => `${by}: ${name(n)} was told ${was}, is ${now(n)}`));
    console.debug(`${says}${[`at ${Math.round(performance.now())} ms, ${document.readyState}`, ...(open.length ? open : ["every element has the size that was told last"]), "told before, content in border box:", ...last].join("\n    ")}`);
  });
}
