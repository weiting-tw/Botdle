// Cuts the recorded footage in promo/raw into the demo videos and the stills:
//   node promo/compose.mjs [zh|en] [portrait|landscape]     (none = all four)
// Writes promo/video/botdle-demo-<lang>-<shape>.mp4, and promo/stills/<lang>-*.png together with the portrait one.
// Needs ffmpeg with libx264, Playwright in web/tests/node_modules, and the fonts Inter and Noto Sans CJK TC.
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, symlink } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { CONTENT, ENCODE, FADE, FPS, END_FRAMES, RAW, SHAPES, STILL, TO_YUV, WORK, color, encodeEnd, endCard, escape, ffmpeg, join, page, pick, pool, shrink, stillFile, videoFile, withShots } from "./cards.mjs";

// The edit. Each row plays the footage of one scene between two moments (a mark from clip.json plus seconds) at a speed.
// Rows of the same scene are joined with a hard cut, which is where the waiting goes. Scenes dissolve into each other.
// `to` running past the end of the footage holds the last frame. The end card (END_SECONDS in cards.mjs) follows.
//  scene     caption    from                 to                  speed
const EDIT = [
  ["garden", "hook",    ["typed", -2.9],    ["typed", 0],       0.97],
  ["garden", "ask",     ["typed", 0],       ["sent", 0.7],      1],
  ["garden", "ask",     ["working", 0],     ["working", 1.3],   1],
  ["garden", "handoff", ["reply1", -0.2],   ["reply1", 3.2],    1],
  ["garden", "handoff", ["working2", 0],    ["working2", 1.8],  1],
  ["garden", "article", ["reply2", -0.2],   ["reply2", 4.5],    1],
  ["phone",  "phone",   ["typed", -3.0],    ["typed", -0.3],    1.4],
  ["phone",  "phone",   ["typed", -0.3],    ["sent", 0.7],      1],
  ["phone",  "home",    ["working", 0],     ["working", 1.0],   1],
  ["phone",  "home",    ["reply", -0.2],    ["reply", 4.6],     1],
  ["silent", "silent",  ["typed", -2.2],    ["sent", 0.4],      1],
  ["silent", "reason",  ["reason", -0.2],   ["reason", 1.4],    1],
  ["silent", "reason",  ["tap", -0.5],      ["detail", 4.4],    1],
];

// The word that carries each caption takes the accent colour. A caption without a match simply stays dark.
const KEYWORDS = {
  zh: /不用再複製貼上|@ (一個|下一個) bot|寫成文章|手機|家裡電腦|沒回覆|原因/,
  en: /Stop copy-pasting|@ one bot|@s|the article|your phone|home PC|didn['’]t|reason/,
};

// Where things go, in pixels of the finished picture. The footage is never enlarged; `fit` only makes the phone smaller.
const LAYOUT = {
  portrait: { caption: { x: 44, y: 148, width: 1000, height: 292, hook: 140, size: 122 }, card: { x: 40, y: 464 }, phone: { center: 540, y: 464, fit: 1250 }, note: { x: 44, y: 1732, size: 32 } },
  landscape: { caption: { x: 72, y: 60, width: 640, height: 880, hook: 112, size: 97, middle: true }, card: { x: 760, y: 50 }, phone: { center: 1320, y: 18, fit: 1044 }, note: { x: 72, y: 996, size: 28 } },
};
const BEZEL = 18;

// The stills: the best moments of each scene, cut out of the portrait footage. A cut is a moment and the rows of the frame to show
// (pixels of the footage); both can differ per language because the texts differ in length; two cuts stand under each other.
const STILLS = [
  { name: "1-garden", scene: "garden", caption: "hook", scale: { zh: 0.76, en: 0.66 }, pad: 10, cuts: [
    { at: { zh: ["working2", 0.5], en: ["reply1", 2] }, zh: [196, 714], en: [215, 775] }, { at: ["reply2", 2], zh: [425, 930], en: [215, 912] }] },
  { name: "2-phone", scene: "phone", caption: "phone", scale: { zh: 0.86, en: 0.82 }, cuts: [{ at: ["reply", 2], zh: [0, 1333], en: [0, 1333] }] },
  { name: "3-silent", scene: "silent", caption: "reason", scale: { zh: 1, en: 1 }, pad: 16, cuts: [{ at: ["detail", 2], zh: [372, 1236], en: [372, 1236] }] },
];

const { langs, shapes } = pick(process.argv.slice(2)), content = JSON.parse(await readFile(CONTENT, "utf8"));
const scenes = [...new Set(EDIT.map(([scene]) => scene))];

async function load(lang, shape) {
  const clips = {};
  for (const scene of scenes) {
    const folder = path.join(RAW, `${lang}-${shape}`, scene), clip = JSON.parse(await readFile(path.join(folder, "clip.json"), "utf8"));
    const types = new Set(clip.frames.map((frame) => path.extname(frame.file)));
    if (types.size !== 1) throw new Error(`${folder} mixes image types`);
    clips[scene] = { ...clip, folder, type: [...types][0],
      time([mark, offset]) {
        if (clip.marks[mark] === undefined) throw new Error(`${folder}/clip.json has no mark "${mark}"`);
        return clip.marks[mark] + offset;
      },
      // The frame on screen at a moment: the last one that had been drawn by then.
      frame(t) { return path.join(folder, (clip.frames.findLast((frame) => frame.t <= t + 1e-6) || clip.frames[0]).file); },
    };
  }
  return clips;
}

// Turns the table into, per scene: the moment of footage behind every output frame, and when each caption shows.
function plan(clips) {
  const result = scenes.map((scene) => ({ scene, clip: clips[scene], times: [], captions: [] }));
  for (const [scene, caption, from, to, speed] of EDIT) {
    const part = result.find((one) => one.scene === scene), start = Math.max(0, part.clip.time(from)), end = part.clip.time(to);
    const count = Math.round((end - start) / speed * FPS);
    if (count <= 0) throw new Error(`${part.clip.folder}: nothing between ${from.join("+")} and ${to.join("+")}`);
    if (part.captions.at(-1)?.key !== caption) part.captions.push({ key: caption, start: part.times.length });
    for (let i = 0; i < count; i++) part.times.push(start + i / FPS * speed);
    part.captions.at(-1).end = part.times.length;
  }
  for (const part of result) {
    part.length = part.times.length;
    part.rings = part.clip.taps.map((tap) => ({ ...tap, frame: part.times.findIndex((t, i) => t >= tap.t && t - tap.t < 0.2 && i > 0 && part.times[i - 1] < tap.t && part.times[i - 1] > tap.t - 0.2) })).filter((ring) => ring.frame >= 0);
  }
  return result;
}

// Lines are kept as written in content.json. Where the column is too narrow they break between English words, never at a hyphen,
// and in Chinese only at the places given here.
const words = (lang, lines) => lines.map((line) => `<div>${escape(line.replace("'", "’")).replace(KEYWORDS[lang], (found) => `<b>${found}</b>`)
  .replace("不用再", "不用再<wbr>").replace(/\w+-\w+/, "<nobr>$&</nobr>")}</div>`).join("");
const captionStyle = (lang) => `.caption { position: absolute; line-height: ${lang === "zh" ? 1.16 : 1.1}; font-weight: 700; text-wrap: balance; word-break: keep-all; }`;

// Where the footage of a scene sits, and the picture that goes over it: everything but the footage, with a hole for it.
function place(shape, scene, clip) {
  const spec = LAYOUT[shape];
  if (scene !== "phone") return { x: spec.card.x, y: spec.card.y, width: clip.width, height: clip.height, scale: 1, radius: 28 };
  const scale = Math.min(1, (spec.phone.fit - 2 * BEZEL) / clip.height), width = Math.round(clip.width * scale), height = Math.round(clip.height * scale);
  return { x: Math.round(spec.phone.center - width / 2), y: spec.phone.y + BEZEL, width, height, scale, radius: 44, bezel: BEZEL };
}
const hole = ({ x, y, width: w, height: h, radius: r }) => `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 -${r} ${r}h-${w - 2 * r}a${r} ${r} 0 0 1 -${r} -${r}v-${h - 2 * r}a${r} ${r} 0 0 1 ${r} -${r}z`;
const around = (box) => box.bezel
  ? `box-shadow: 0 0 0 ${box.bezel}px ${color.text}, 0 24px 56px ${box.bezel}px rgba(15, 23, 42, .16);`
  : `box-shadow: 0 0 0 2px ${color.line}, 0 16px 44px rgba(15, 23, 42, .12);`;
const plate = (lang, size, box, note) => page(lang, size, `
  .plate { position: absolute; inset: 0; background: ${color.ground}; clip-path: path(evenodd, "M0 0H${size.width}V${size.height}H0Z${hole(box)}"); }
  .box { position: absolute; left: ${box.x}px; top: ${box.y}px; width: ${box.width}px; height: ${box.height}px; border-radius: ${box.radius}px; ${around(box)} }
  .note { position: absolute; left: ${note.x}px; top: ${note.y}px; font-size: ${note.size}px; line-height: 1.25; font-weight: 500; letter-spacing: 0; color: ${color.muted}; white-space: nowrap; }`,
`<div class="plate"><div class="box"></div><div class="note">${escape(note.text)}</div></div>`);

async function video(shot, lang, shape) {
  const began = Date.now(), size = SHAPES[shape], spec = LAYOUT[shape], text = content[lang], parts = plan(await load(lang, shape));
  const folder = path.join(WORK, `${lang}-${shape}`), inputs = [], graph = [];
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  const input = (...args) => { inputs.push(...args); return inputs.filter((a) => a === "-i").length - 1; };
  const picture = (file) => input("-loop", "1", "-framerate", String(FPS), "-i", file);

  // All captions but the first share one size, so the text does not jump about.
  const area = spec.caption, keys = [...new Set(EDIT.map(([, caption]) => caption))], fitted = {};
  const sheet = (list) => page(lang, area, `${captionStyle(lang)} .caption { inset: 0; height: ${area.height}px; } ${area.middle ? ".caption { display: flex; flex-direction: column; justify-content: center; }" : ".caption div { white-space: nowrap; }"}`, list.map((key) => `<div class="caption" data-fit>${words(lang, text.captions[key])}</div>`).join(""));
  const probe = path.join(folder, "probe.png");
  fitted.rest = await shot(sheet(keys.slice(1)), area, probe, shrink, { selector: ".caption", from: area.size, to: 84 });
  fitted.hook = await shot(sheet([keys[0]]), area, probe, shrink, { selector: ".caption", from: area.hook, to: 84 });
  for (const key of keys) {
    const px = key === keys[0] ? fitted.hook : fitted.rest;
    await shot(sheet([key]), area, path.join(folder, `caption-${key}.png`), shrink, { selector: ".caption", from: px, to: px });
  }
  await shot(page(lang, { width: 120, height: 120 }, `i { position: absolute; inset: 6px; border-radius: 50%; border: 6px solid ${color.accent}; background: ${color.accent}2e; }`, "<i></i>"), { width: 120, height: 120 }, path.join(folder, "ring.png"));

  let at = 0;
  for (const [n, part] of parts.entries()) {
    const { scene, clip } = part, box = place(shape, scene, clip), sequence = path.join(folder, scene), tail = part.length + FADE;
    await mkdir(sequence);
    // One link per output frame; the last one is held through the dissolve.
    for (let i = 0; i < tail; i++) await symlink(clip.frame(part.times[Math.min(i, part.length - 1)]), path.join(sequence, `${String(i).padStart(5, "0")}${clip.type}`));
    await shot(plate(lang, size, box, { ...spec.note, text: text.note }), size, path.join(folder, `plate-${scene}.png`));

    const footage = input("-framerate", String(FPS), "-start_number", "0", "-i", path.join(sequence, `%05d${clip.type}`));
    graph.push(`[${footage}:v]format=gbrp${box.scale < 1 ? `,scale=${box.width}:${box.height}:flags=lanczos` : ""},pad=${size.width}:${size.height}:${box.x}:${box.y}:color=${color.ground.replace("#", "0x")}[${scene}0]`);
    let layer = 0;
    const over = (source, x, y, extra = "") => graph.push(`[${scene}${layer++}]${source}overlay=${x}:${y}:format=gbrp:eof_action=pass${extra}[${scene}${layer}]`);
    for (const [i, ring] of part.rings.entries()) {
      const from = Math.max(0, ring.frame - 5), name = `ring${scene}${i}`;
      graph.push(`[${picture(path.join(folder, "ring.png"))}:v]format=gbrap,trim=end_frame=14,fade=in:0:4:alpha=1,fade=out:7:6:alpha=1,setpts=PTS-STARTPTS+${from}/${FPS}/TB[${name}]`);
      over(`[${name}]`, Math.round(box.x + ring.x * box.scale - 60), Math.round(box.y + ring.y * box.scale - 60));
    }
    over(`[${picture(path.join(folder, `plate-${scene}.png`))}:v]`, 0, 0, ":shortest=1");
    // Inside a scene the old caption leaves and then the new one arrives, 200 ms in all.
    for (const [i, caption] of part.captions.entries()) {
      const first = i === 0, last = i === part.captions.length - 1, from = caption.start, length = (last ? tail : caption.end) - from, name = `cap${scene}${i}`, half = FADE / 2;
      const fades = [first ? "" : `,fade=in:${half}:${half}:alpha=1`, last ? "" : `,fade=out:${length - half}:${half}:alpha=1`].join("");
      graph.push(`[${picture(path.join(folder, `caption-${caption.key}.png`))}:v]format=gbrap,trim=end_frame=${length}${fades},setpts=PTS-STARTPTS+${from}/${FPS}/TB[${name}]`);
      over(`[${name}]`, area.x, area.y);
    }
    graph.push(`[${scene}${layer}]trim=end_frame=${tail},setpts=PTS-STARTPTS,settb=1/${FPS}[scene${n}]`);
    if (n) graph.push(`[mix${n - 1}][scene${n}]xfade=transition=fade:duration=${FADE / FPS}:offset=${at / FPS}[mix${n}]`);
    else graph.push(`[scene0]null[mix0]`);
    at += part.length;
  }
  // The body ends on the empty ground colour, which is where every end card begins.
  graph.push(`[mix${parts.length - 1}]trim=end_frame=${at},fade=out:${at - FADE}:${FADE}:color=${color.ground.replace("#", "0x")},${TO_YUV}[out]`);
  const body = path.join(folder, "body.mp4");
  await ffmpeg(...inputs, "-filter_complex", graph.join(";"), "-map", "[out]", "-frames:v", String(at), ...ENCODE, body);
  await join(body, await encodeEnd(shot, lang, shape, text.end, folder), videoFile(lang, shape), folder);

  const seconds = (at + END_FRAMES) / FPS;
  console.log(`${videoFile(lang, shape)}: ${seconds.toFixed(1)} s, made in ${((Date.now() - began) / 1000).toFixed(0)} s, captions ${fitted.hook}/${fitted.rest} px`);
  let offset = 0;
  for (const part of parts) {
    for (const { key, start, end } of part.captions) {
      console.log(`  ${((offset + start) / FPS).toFixed(1).padStart(5)} to ${((offset + end) / FPS).toFixed(1).padStart(5)}  ${key}`);
      if (end - start < 2 * FPS) console.warn(`  ! "${key}" shows for less than 2 s`);
    }
    offset += part.length;
  }
  if (seconds < 38 || seconds > 41) console.warn("  ! should be 38 to 41 s; adjust EDIT");
}

async function stills(shot, lang) {
  const text = content[lang], clips = await load(lang, "portrait"), top = 420, gap = 26;
  for (const { name, scene, caption, scale: scales, pad = 0, cuts } of STILLS) {
    const scale = scales[lang], clip = clips[scene], { radius, bezel = 0 } = place("portrait", scene, clip), width = Math.round(clip.width * scale), left = Math.round((STILL.width - width) / 2);
    let y = top + bezel;
    const boxes = cuts.map((cut) => {
      const [from, to] = cut[lang].map((row) => Math.round(row * scale)), here = y;
      y += to - from + 2 * pad + gap;
      return `<div class="box" style="top: ${here}px; height: ${to - from + 2 * pad}px"><div style="top: ${pad}px; height: ${to - from}px"><img src="${pathToFileURL(clip.frame(clip.time(cut.at[lang] ?? cut.at)))}" style="top: ${-from}px"></div></div>`;
    });
    await shot(page(lang, STILL, `
      body { background: ${color.ground}; } ${captionStyle(lang)}
      .note { position: absolute; left: 44px; top: 32px; font-size: 30px; line-height: 1.25; font-weight: 500; letter-spacing: 0; color: ${color.muted}; }
      .caption { left: 40px; top: 82px; width: 1000px; height: 316px; } .caption div { white-space: nowrap; }
      .box { position: absolute; left: ${left}px; width: ${width}px; overflow: hidden; background: ${color.paper}; border-radius: ${radius}px; ${around({ bezel })} }
      .box div { position: absolute; left: 0; width: 100%; overflow: hidden; }
      .box img { position: absolute; left: 0; width: ${width}px; }`,
    `<div class="note">${escape(text.note)}</div><div class="caption" data-fit>${words(lang, text.captions[caption])}</div>${boxes.join("")}`),
    STILL, stillFile(lang, name), shrink, { selector: ".caption", from: 136, to: 90 });
  }
  await endCard(shot, lang, STILL, text.end, stillFile(lang, "4-end"));
}

const missing = [], jobs = [];
await withShots(async (shot) => {
  for (const lang of langs) for (const shape of shapes) {
    if (scenes.some((scene) => !existsSync(path.join(RAW, `${lang}-${shape}`, scene, "clip.json")))) { missing.push(`${lang}-${shape}`); continue; }
    jobs.push(() => video(shot, lang, shape));
    if (shape === "portrait") jobs.push(() => stills(shot, lang));
  }
  await pool(jobs);
});
if (missing.length) { console.error(`no complete footage in ${RAW} for: ${missing.join(", ")}`); process.exitCode = 1; }
