// Light or dark: as the device has it, or as picked under More, Appearance, on this device.
// style.css goes by <html data-mode>. This is no module and stands before style.css in every
// page, so that it is set before anything is drawn: the page never flashes in the other one.
(() => {
  const STORE = "botdle.mode", root = document.documentElement;
  const device = matchMedia("(prefers-color-scheme: dark)");
  let picked = "system";
  try { const kept = localStorage.getItem(STORE); if (kept === "light" || kept === "dark") picked = kept; } catch { /* storage may be blocked */ }
  function show() {
    root.dataset.mode = picked === "system" ? (device.matches ? "dark" : "light") : picked;
    // The bar of the phone or the window has the colour of the left side.
    const bar = document.querySelector('meta[name="theme-color"]'), side = getComputedStyle(root).getPropertyValue("--bg-sidebar").trim();
    if (bar && side) bar.content = side;
  }
  show();
  device.addEventListener("change", show);
  document.addEventListener("DOMContentLoaded", () => {
    show(); // now style.css is there, for the bar
    for (const r of document.querySelectorAll('input[name="mode"]')) {
      r.checked = r.value === picked;
      r.addEventListener("change", () => {
        picked = r.value;
        try { localStorage.setItem(STORE, picked); } catch { /* kept until the page closes */ }
        show();
      });
    }
  });
})();
