// Makes a small square picture for a bot out of one that a person picked. It all
// happens here in the browser: only the finished square is ever sent, drawn anew,
// so the original, its name and what is noted in it (place, camera) stay here.
export const SIDE = 256;

// The picture the right way up, or an error when this browser can't show the
// file. An SVG or anything else that isn't a picture is an error too.
export const openPicture = (file) => createImageBitmap(file);

// Shows a square of the picture on the canvas; move it by dragging or with the
// arrow keys, zoom(1 to 4) to take less of it. onDraw runs after each change.
export function cropper(picture, canvas, onDraw = () => {}) {
  const { width: w, height: h } = picture;
  let zoomed = 1, x = w / 2, y = h / 2, from = null;
  canvas.width = canvas.height = SIDE;
  const side = () => Math.min(w, h) / zoomed;
  const within = (v, size) => Math.min(size - side() / 2, Math.max(side() / 2, v));
  function draw() {
    x = within(x, w); y = within(y, h);
    const c = canvas.getContext("2d"), s = side();
    c.imageSmoothingQuality = "high";
    c.clearRect(0, 0, SIDE, SIDE);
    c.drawImage(picture, x - s / 2, y - s / 2, s, s, 0, 0, SIDE, SIDE);
    onDraw();
  }
  const move = (dx, dy) => { x -= dx * side(); y -= dy * side(); draw(); }; // in parts of the square
  canvas.onpointerdown = (e) => { from = e; canvas.setPointerCapture?.(e.pointerId); };
  canvas.onpointermove = (e) => {
    if (from?.pointerId !== e.pointerId) return;
    move((e.clientX - from.clientX) / canvas.clientWidth, (e.clientY - from.clientY) / canvas.clientHeight);
    from = e;
  };
  canvas.onpointerup = canvas.onpointercancel = () => { from = null; };
  canvas.onkeydown = (e) => {
    const step = { ArrowLeft: [-.05, 0], ArrowRight: [.05, 0], ArrowUp: [0, -.05], ArrowDown: [0, .05] }[e.key];
    if (step) { e.preventDefault(); move(...step); }
  };
  draw();
  return { zoom(n) { zoomed = n; draw(); } };
}

// The square as a file: WebP, or PNG where the browser can't write WebP.
export const toFile = (canvas) => new Promise((done, failed) => canvas.toBlob((webp) => {
  if (webp?.type === "image/webp") done(webp);
  else canvas.toBlob((png) => png ? done(png) : failed(new Error("no picture")), "image/png");
}, "image/webp", .9));

export async function toBase64(blob) {
  let text = "";
  for (const b of new Uint8Array(await blob.arrayBuffer())) text += String.fromCharCode(b);
  return btoa(text);
}
