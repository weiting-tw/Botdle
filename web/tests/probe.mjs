import { createRequire } from "node:module"; import http from "node:http";
const { firefox } = createRequire(import.meta.url)("playwright");
const server = http.createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end("<button>go</button>"); }).listen(0); await new Promise((ok) => server.once("listening", ok));
for (const [name, firefoxUserPrefs] of [["as is", {}], ["autoplay allowed", { "media.autoplay.default": 0, "media.autoplay.blocking_policy": 0 }], ["no sandbox for sound", { "media.cubeb.sandbox": false }]]) {
  const b = await firefox.launch({ firefoxUserPrefs }), page = await b.newPage(); await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(() => { window.log = []; document.querySelector("button").onclick = () => { const t = performance.now(), a = window.a = new AudioContext(), say = (x) => log.push([Math.round(performance.now() - t), x, a.state, a.currentTime]); say("made"); a.onstatechange = () => say("change"); a.resume().then(() => say("resumed"), (e) => say(String(e))); }; });
  await page.click("button"); await page.waitForTimeout(4000);
  console.log("PROBE", name, JSON.stringify(await page.evaluate(() => [log, a.state, a.currentTime, navigator.userActivation?.hasBeenActive]))); await b.close();
}
server.close();
