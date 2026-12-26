// Shared by compose.mjs and end-card.mjs: colours, text rendering, the end card and the encoder settings.
// Everything drawn here is a caption, a card or a frame round the footage; the product itself is only ever real footage.
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const { chromium } = createRequire(path.join(here, "../web/tests/package.json"))("playwright");

export const FPS = 30;
export const END_SECONDS = 4;                       // end-card.mjs cuts exactly this much off the end; do not change one without the other
export const END_FRAMES = END_SECONDS * FPS;
export const FADE = 6;                              // frames: 200 ms, used for every transition
export const LANGS = ["zh", "en"];
export const SHAPES = { portrait: { width: 1080, height: 1920 }, landscape: { width: 1920, height: 1080 } };
export const STILL = { width: 1080, height: 1350 };

// Other folders and another content file can be given for a trial run.
export const RAW = path.resolve(process.env.PROMO_RAW || path.join(here, "raw"));
export const OUT = path.resolve(process.env.PROMO_OUT || here);
export const WORK = path.resolve(process.env.PROMO_WORK || path.join(here, "work"));
export const CONTENT = path.resolve(process.env.PROMO_CONTENT || path.join(here, "content.json"));
export const videoFile = (lang, shape) => path.join(OUT, "video", `botdle-demo-${lang}-${shape}.mp4`);
export const stillFile = (lang, name) => path.join(OUT, "stills", `${lang}-${name}.png`);

// The product's own light blue theme; the first definition of each token in style.css is the light one.
const css = await readFile(path.join(here, "../web/style.css"), "utf8");
const token = (name) => {
  const found = css.match(new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`));
  if (!found) throw new Error(`web/style.css has no --${name}`);
  return found[1];
};
export const color = { ground: token("accent-soft"), paper: token("paper"), text: token("text"), muted: token("muted"), accent: token("accent"), line: token("line") };

const run = promisify(execFile);
export const tool = async (name, args) => {
  try { return (await run(name, args, { maxBuffer: 1 << 26, timeout: 600_000 })).stdout; }
  catch (error) { throw new Error(`${name} failed: ${String(error.stderr || error.message).slice(-3000)}`); }
};
export const ffmpeg = (...args) => tool("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);

// The body and the end card must be encoded with exactly these settings, or they cannot be joined without encoding again.
export const ENCODE = ["-an", "-r", String(FPS), "-c:v", "libx264", "-profile:v", "high", "-level:v", "4.2", "-preset", "medium", "-crf", "17",
  "-g", "60", "-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
  "-x264-params", "chromaloc=0",                    // JPEG footage would otherwise mark the body differently from the end card
  "-video_track_timescale", "30000", "-map_metadata", "-1"];
export const TO_YUV = "scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p,setsar=1";

export const escape = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
export const page = (lang, { width, height }, style, body) => `<!doctype html><html lang="${lang === "zh" ? "zh-Hant" : "en"}"><meta charset="utf-8"><style>
* { box-sizing: border-box; margin: 0; }
html, body { width: ${width}px; height: ${height}px; overflow: hidden; background: transparent; }
body { position: relative; color: ${color.text}; font-family: "Inter Display", "Noto Sans CJK TC", sans-serif; font-weight: 700; letter-spacing: ${lang === "zh" ? "0" : "-.015em"}; }
b { font-weight: inherit; color: ${color.accent}; }
${style}</style>${body}</html>`;

// Opens a browser, hands over a function that turns HTML into a PNG, and closes the browser again.
export async function withShots(job) {
  const browser = await chromium.launch();
  let count = 0;
  try {
    return await job(async (html, size, file, prepare, arg) => {
      const source = path.join(WORK, `page-${process.pid}-${count++}.html`), tab = await browser.newPage({ viewport: size });
      await mkdir(path.dirname(file), { recursive: true });
      await mkdir(WORK, { recursive: true });
      await writeFile(source, html);
      try {
        await tab.goto(pathToFileURL(source).href);
        await tab.evaluate(() => document.fonts.ready);
        const result = prepare ? await tab.evaluate(prepare, arg) : undefined;
        const spill = await tab.evaluate(() => [...document.querySelectorAll("[data-fit]")].filter((e) => e.scrollWidth > e.clientWidth || e.lastElementChild.offsetTop + e.lastElementChild.offsetHeight > e.clientHeight).map((e) => e.textContent));
        if (spill.length) throw new Error(`text does not fit: ${spill.join(" / ")}`);
        await tab.screenshot({ path: file, omitBackground: true });
        return result;
      } finally { await tab.close(); await rm(source, { force: true }); }
    });
  } finally { await browser.close(); }
}

// Runs in the page: the largest size (down to a floor) at which the text of every `selector` fits its box.
// Measured by the line boxes, because scrollHeight also counts the empty room above and below CJK glyphs.
export const shrink = ({ selector, from, to }) => {
  const boxes = [...document.querySelectorAll(selector)];
  for (let size = from; size >= to; size--) {
    for (const box of boxes) box.style.fontSize = `${size}px`;
    if (boxes.every((box) => box.scrollWidth <= box.clientWidth && box.lastElementChild.offsetTop + box.lastElementChild.offsetHeight <= box.clientHeight)) return size;
  }
  throw new Error(`${boxes.map((box) => box.textContent).join(" / ")} does not fit at ${to}px`);
};

const mark = await readFile(path.join(here, "../web/icons/icon.svg"), "utf8");
export async function endCard(shot, lang, size, end, file) {
  const wide = size.width > size.height, edge = wide ? 200 : 70, most = wide ? 150 : lang === "zh" ? 134 : 124;
  await shot(page(lang, size, `
    body { background: ${color.ground}; display: flex; flex-direction: column; justify-content: center; padding: 0 ${edge}px; }
    .line, .url { position: relative; }
    .name { display: flex; align-items: center; gap: ${wide ? 36 : 32}px; font-size: ${wide ? 124 : 120}px; font-weight: 800; letter-spacing: -.02em; line-height: 1; }
    .name svg { width: ${wide ? 168 : 164}px; height: ${wide ? 168 : 164}px; }
    .line { margin-top: ${wide ? 76 : 96}px; line-height: 1.14; text-wrap: balance; max-height: ${wide ? 380 : 480}px; }
    .url { margin-top: ${wide ? 48 : 64}px; font-size: ${wide ? 112 : 116}px; line-height: 1.15; letter-spacing: -.015em; color: ${color.accent}; }`,
  `<div class="name">${mark}<span>${escape(end.name)}</span></div><div class="line" data-fit><div>${escape(end.line)}</div></div><div class="url" data-fit><div>${escape(end.url)}</div></div>`),
  size, file, shrink, { selector: ".line", from: most, to: 80 });
}

// The end card as its own little video: it always starts on a keyframe, so it can be cut off again later.
export async function encodeEnd(shot, lang, shape, end, folder) {
  const { width, height } = SHAPES[shape], card = path.join(folder, "end.png"), video = path.join(folder, "end.mp4");
  await endCard(shot, lang, SHAPES[shape], end, card);
  await ffmpeg("-loop", "1", "-framerate", String(FPS), "-i", card, "-vf", `format=gbrp,fade=t=in:s=0:n=${FADE}:color=${color.ground.replace("#", "0x")},${TO_YUV}`,
    "-frames:v", String(END_FRAMES), "-s", `${width}x${height}`, ...ENCODE, video);
  return video;
}

const stream = async (file) => JSON.parse(await tool("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_packets", "-show_data_hash", "md5",
  "-show_entries", "stream=nb_read_packets,extradata_hash,width,height,pix_fmt,duration", "-of", "json", file])).streams[0];
export const frames = async (file) => Number((await stream(file)).nb_read_packets);

// Joins body and end card without encoding either of them again.
export async function join(body, end, out, folder) {
  const [a, b] = [await stream(body), await stream(end)];
  if (a.extradata_hash !== b.extradata_hash) throw new Error("the end card was encoded by a different ffmpeg/x264 or with other settings than the video; render the whole video again");
  const list = path.join(folder, "join.txt");
  await writeFile(list, [body, end].map((file) => `file '${file}'\n`).join(""));
  await mkdir(path.dirname(out), { recursive: true });
  await ffmpeg("-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-map_metadata", "-1", "-video_track_timescale", "30000", "-movflags", "+faststart", out);
  const total = await frames(out);
  if (total !== Number(a.nb_read_packets) + Number(b.nb_read_packets)) throw new Error(`${out} has ${total} frames after joining`);
}

export async function pool(jobs, width = Math.max(1, Math.floor(availableParallelism() / 2))) {
  const waiting = [...jobs];
  await Promise.all(Array.from({ length: width }, async () => { while (waiting.length) await waiting.shift()(); }));
}

export const pick = (args) => {
  const wrong = args.filter((a) => !LANGS.includes(a) && !SHAPES[a]);
  if (wrong.length) throw new Error(`unknown argument ${wrong[0]}: use [zh|en] [portrait|landscape]`);
  const langs = LANGS.filter((l) => args.includes(l)), shapes = Object.keys(SHAPES).filter((s) => args.includes(s));
  return { langs: langs.length ? langs : LANGS, shapes: shapes.length ? shapes : Object.keys(SHAPES) };
};
