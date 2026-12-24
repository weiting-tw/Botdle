# Intro video

Makes the Botdle intro video (portrait, 1080 × 1920, with the page's own
notification sounds and no music) from the web page as it is in this repository,
on sample data. Run it again after the page changes.

```bash
npm install playwright && npx playwright install chromium
pip install pillow numpy          # and ffmpeg
node video/shoot.mjs stills       # pictures of every screen
python3 video/compose.py stills botdle-intro.mp4
```

| File | What it is |
| --- | --- |
| `shots.js` | the screens and the page's small animations, and what to press to get to each |
| `sample.js` | the sample conversation; stands in for Supabase and the hub |
| `captions.json` | the words on the video |
| `stage.html`, `cards.html` | draw the screens and the words |
| `shoot.mjs` | takes the pictures with Playwright |
| `compose.py` | order and length of the scenes, motion, sound, and ffmpeg |

The screens are real stills of the page. Its small animations (a bot waking up,
working, hopping, the dice) are taken picture by picture as `strip*`, with
their places in `strips.json`. The motion between two stills (sheets, new
messages, the finger) is drawn by `compose.py`, and the sounds are calculated
there with the notes from `web/sound.js`; copy those again if they change.

Without Playwright's browser, open `stage.html?part=shots&step#0`,
`stage.html?part=strips&step#0` (window 1560 × 760) and `cards.html?i=0` … in
any browser and save the pictures under the names in the page title. A change of
the window's width goes on to the next picture; the last one is the text for
`metrics.json` or `strips.json`. `shoot.mjs` itself has not been run yet: the
first videos were made this second way.

Every caption should be
something the page can do today; check it when a feature changes.
