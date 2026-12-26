// Replaces only the end card of the finished videos, and still 4. Needs content.json and the MP4s, not the footage:
//   edit "end" in content.json, then: node promo/end-card.mjs [zh|en] [portrait|landscape]     (none = all four)
// The end card is the last END_SECONDS of every video and starts on a keyframe; what comes before is copied, not encoded again.
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { CONTENT, END_FRAMES, STILL, WORK, encodeEnd, endCard, ffmpeg, frames, join, pick, pool, stillFile, tool, videoFile, withShots } from "./cards.mjs";

const { langs, shapes } = pick(process.argv.slice(2)), content = JSON.parse(await readFile(CONTENT, "utf8"));
await withShots(async (shot) => {
  await pool(langs.flatMap((lang) => shapes.map((shape) => async () => {
    const video = videoFile(lang, shape), folder = path.join(WORK, `end-${lang}-${shape}`), body = path.join(folder, "body.mp4"), fresh = path.join(folder, "new.mp4");
    await mkdir(folder, { recursive: true });
    const start = (await frames(video)) - END_FRAMES;
    const flags = (await tool("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=flags", "-of", "csv=p=0", video])).trim().split("\n");
    if (start <= 0 || !flags[start].startsWith("K")) throw new Error(`${video}: no keyframe where the end card should start (frame ${start})`);
    await ffmpeg("-i", video, "-c", "copy", "-frames:v", String(start), "-video_track_timescale", "30000", body);
    await join(body, await encodeEnd(shot, lang, shape, content[lang].end, folder), fresh, folder);
    await rename(fresh, video);
    await rm(folder, { recursive: true });
    console.log(`${video}: new end card from frame ${start}`);
  })));
  for (const lang of langs) await endCard(shot, lang, STILL, content[lang].end, stillFile(lang, "4-end"));
});
