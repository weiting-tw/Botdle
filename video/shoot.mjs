// Takes the stills for the intro video with Playwright:
//
//   npm install playwright && npx playwright install chromium
//   node video/shoot.mjs stills
//
// It serves this repository to itself, so the stills show web/ as it is here,
// on the sample data in sample.js. No account or network is used, apart from
// the browser's own fonts: a machine without a Chinese font needs one, for
// example the package fonts-noto-cjk.
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { SHOTS } from "./shots.js";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const out = resolve(process.argv[2] ?? "stills");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname));
  try {
    const body = await readFile(join(root, path));
    res.writeHead(200, { "Content-Type": `${TYPES[extname(path)] ?? "application/octet-stream"}; charset=utf-8` }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${server.address().port}/video/`;

await mkdir(out, { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1560, height: 760 }, locale: "zh-TW" });
  const ready = (title) => page.waitForFunction((t) => document.title === t, title, { timeout: 120000 });
  await page.goto(`${base}stage.html#0`);
  for (const [i, { name }] of SHOTS.entries()) {
    await page.evaluate((n) => { location.hash = n; }, i);
    await ready(`ready ${i} ${name}`);
    await page.screenshot({ path: join(out, `${name}.png`) });
  }
  await page.evaluate((n) => { location.hash = n; }, SHOTS.length);
  await writeFile(join(out, "metrics.json"), await page.locator("#metrics").textContent());

  await page.setViewportSize({ width: 1080, height: 960 });
  for (let i = 0, count = 1; i < count; i++) {
    await page.goto(`${base}cards.html?i=${i}`);
    await page.waitForFunction(() => document.title.startsWith("ready card"));
    count = Number((await page.title()).split(" of ")[1]);
    await page.screenshot({ path: join(out, `card${i}.png`) });
  }
  console.log(`${SHOTS.length} stills in ${out}`);
} finally {
  await browser.close();
  server.close();
}
