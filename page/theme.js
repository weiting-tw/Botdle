// How the page looks: light or dark, as the device has it or as picked, and one of a few sets of
// colours. Both are picked under More, Appearance, and kept on this device.
// style.css goes by <html data-mode data-theme>. This is no module and stands before style.css in
// every page, so that both are set before anything is drawn: the page never flashes in another look.
(() => {
  const root = document.documentElement, device = matchMedia("(prefers-color-scheme: dark)");
  const KNOWN = { mode: ["system", "light", "dark"], theme: ["blue", "green", "pink", "purple", "amber"] }; // the first where nothing is picked
  const picked = {};
  for (const [name, all] of Object.entries(KNOWN)) {
    picked[name] = all[0];
    try { const kept = new URLSearchParams(location.search).get(name) ?? localStorage.getItem(`botdle.${name}`); if (all.includes(kept)) picked[name] = kept; } catch { /* storage may be blocked */ }
  }
  function show() {
    root.dataset.mode = picked.mode === "system" ? (device.matches ? "dark" : "light") : picked.mode;
    root.dataset.theme = picked.theme;
    // The bar of the phone or the window has the colour of the left side.
    const bar = document.querySelector('meta[name="theme-color"]'), side = getComputedStyle(root).getPropertyValue("--bg-sidebar").trim();
    if (bar && side) bar.content = side;
  }
  show();
  device.addEventListener("change", show);
  document.addEventListener("DOMContentLoaded", () => {
    show(); // now style.css is there, for the bar
    for (const name of Object.keys(KNOWN)) for (const r of document.querySelectorAll(`input[name="${name}"]`)) {
      r.checked = r.value === picked[name];
      r.addEventListener("change", () => {
        picked[name] = r.value;
        try { localStorage.setItem(`botdle.${name}`, r.value); } catch { /* kept until the page closes */ }
        show();
      });
    }
  });
})();
