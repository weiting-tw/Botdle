// The sound of a new message, and the switch for it: the loudspeaker at the top of the left side.
// app.js says when: it sends the event "botdle:message" for messages from others
// that come in while someone is here, not for what was already there.
//
// The sound is calculated here, so there is no file to load and nobody else's
// recording in it: two short wooden notes going up, E5 and then B5.
const NOTES = [[659.26, 0, 0.75], [987.77, 0.08, 1]]; // pitch in Hz, when in seconds, how strong
const LENGTH = 0.3, PEAK = 0.11; // seconds; the loudest sample, where 1 is as loud as it gets (-19 dB)
const PARTS = [[1, 1, 0.06], [2, 0.18, 0.035], [4, 0.12, 0.014]]; // times the pitch, how strong, how fast it dies away
export function notes(rate) {
  const out = new Float32Array(Math.round(rate * LENGTH));
  for (const [pitch, at, level] of NOTES) {
    let turn = 0;
    for (let i = Math.round(at * rate); i < out.length; i++) {
      const s = i / rate - at;
      turn += (2 * Math.PI * pitch * (1 - 0.05 * Math.exp(-s / 0.01))) / rate; // starts a little low, like a tap
      const soft = Math.min(1, s / 0.004); // no click at the start
      for (const [times, strong, fades] of PARTS) out[i] += level * soft * strong * Math.sin(times * turn) * Math.exp(-s / fades);
    }
  }
  const top = out.reduce((m, x) => Math.max(m, Math.abs(x)), 0), tail = Math.round(rate * 0.05);
  return out.map((x, i) => (x / top) * PEAK * Math.min(1, (out.length - 1 - i) / tail)); // and none at the end
}

// ---- playing ----
const OFF = "botdle.sound"; // "off" when it was switched off, on this device
const AGAIN = 5000; // ms: messages closer together than this make one sound, as when bots talk to each other
let on = true;
try { on = localStorage.getItem(OFF) !== "off"; } catch { /* storage may be blocked */ }
let audio = null, tune = null, played = -Infinity;
// Browsers allow sound only after the page was pressed or typed in, and a phone
// can stop it again after a call. So every press makes sure that it is ready.
function ready() {
  if (!on) return;
  try {
    if (!audio) {
      if (navigator.audioSession) navigator.audioSession.type = "ambient"; // iPhone: don't stop the music
      audio = new AudioContext();
      const samples = notes(audio.sampleRate);
      tune = audio.createBuffer(1, samples.length, audio.sampleRate);
      tune.getChannelData(0).set(samples);
    }
    if (audio.state !== "running") audio.resume().catch(() => {});
  } catch { audio = null; } // no sound in this browser
}
function start() {
  const s = audio.createBufferSource();
  s.buffer = tune; s.connect(audio.destination); s.start();
}
function play() {
  const now = performance.now();
  if (!on || !audio || now - played < AGAIN) return;
  played = now;
  if (audio.state === "running") start();
  // Not later than the message it is for.
  else audio.resume().then(() => { if (on && performance.now() - now < 500) start(); }, () => {});
}
for (const press of ["click", "touchend", "keydown"]) window.addEventListener(press, ready, { capture: true, passive: true });
window.addEventListener("botdle:message", play);

// ---- the switch ----
const button = document.getElementById("sound");
function show() {
  button.querySelector(".i").className = on ? "i i-sound" : "i i-mute";
  for (const s of button.querySelectorAll("[data-sound]")) {
    s.hidden = (s.dataset.sound === "on") !== on;
    if (!s.hidden) { button.dataset.i18nTitle = s.dataset.i18n; button.title = s.textContent; } // for a mouse; i18n.js words it again in another language
  }
}
button.addEventListener("click", () => {
  on = !on;
  try { if (on) localStorage.removeItem(OFF); else localStorage.setItem(OFF, "off"); } catch { /* kept until the page closes */ }
  show();
  if (on) { played = -Infinity; ready(); play(); } // this is what it sounds like
});
show();
