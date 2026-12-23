# Intro video

Makes the Botdle intro video (portrait, 1080 × 1920, no sound) from the web
page as it is in this repository, on sample data. Run it again after the page
changes.

```bash
npm install playwright && npx playwright install chromium
pip install pillow numpy          # and ffmpeg
node video/shoot.mjs stills       # pictures of every screen
python3 video/compose.py stills botdle-intro.mp4
```

| File | What it is |
| --- | --- |
| `shots.js` | the screens, and what to press to get to each |
| `sample.js` | the sample conversation; stands in for Supabase and the hub |
| `captions.json` | the words on the video |
| `stage.html`, `cards.html` | draw the screens and the words |
| `shoot.mjs` | takes the pictures with Playwright |
| `compose.py` | order and length of the scenes, motion, and ffmpeg |

The screens are real stills of the page. The motion between them (sheets,
scrolling, the finger) is drawn by `compose.py`. Every caption should be
something the page can do today; check it when a feature changes.
