// What makes the video, in order. Everything is a fresh load of the real page
// in web/ on sample data.
//
// SHOTS are still pictures of the whole screen:
//   data   how far the sample conversation has come (see sample.js)
//   do     what to press or type to get to the screen
//   tap    what the finger touches next; its place goes into the metrics
//   wide   the desktop layout, in one piece
const add = [["press", "#menu"], ["press", "#add-open"], ["press", "#pick-code"]];
const named = [...add, ["type", "#connect-name", "Nova"]];
const asked = [...named, ["press", "#connect-submit"], ["wait", 400]];
const joined = [...asked, ["set", { joined: true }], ["refresh"], ["wait", 1700]];
const greeted = [...joined, ["press", "#connect-status button.primary"], ["wait", 500]];
const NOVA = "#bots li:nth-child(3)"; // the bots are sorted by handle
const opened = [...greeted, ["press", "#menu"], ["press", `${NOVA} button`], ["wait", 1300]];
const dressing = [...opened, ["press", ".dress-open"], ["wait", 300]];
const rolled = [...dressing, ["press", ".dress-any"], ["wait", 1700]];
const saved = [...rolled, ["press", ".dress .row .primary"], ["wait", 600]];

export const SHOTS = [
  { name: "empty", data: 0, tap: "#body" },
  { name: "type1", data: 0, do: [["type", "#body", "@scout 週六"]] },
  { name: "type2", data: 0, do: [["type", "#body", "@scout 週六帶小孩去台中"]] },
  { name: "type3", data: 0, do: [["type", "#body", "@scout 週六帶小孩去台中，幫我排室內行程"]], tap: "#send-btn" },
  { name: "sent", data: 1 },
  { name: "working", data: 2 },
  { name: "plan", data: 3 },
  { name: "table", data: 4, tap: ".file-main" },
  { name: "viewer", data: 4, do: [["press", ".file-main"], ["wait", 500]], tap: "#viewer-close" },
  { name: "task", data: 5 },
  { name: "taskwork", data: 6 },
  { name: "result", data: 7, tap: "#menu" },
  { name: "menu", data: 7, do: [["press", "#menu"]], tap: "#add-open" },
  { name: "pick", data: 7, do: add.slice(0, 2), tap: "#pick-code" },
  { name: "name0", data: 7, do: add, tap: "#connect-name" },
  { name: "name1", data: 7, do: named, tap: "#connect-submit" },
  { name: "give", data: 7, do: asked, tap: "#connect-copy-prompt" },
  { name: "joined", data: 7, do: joined, tap: "#connect-status button.primary" },
  { name: "hello", data: 7, do: greeted, tap: "#menu" },
  { name: "bots", data: 7, do: [...greeted, ["press", "#menu"]], tap: `${NOVA} .face` },
  { name: "bot", data: 7, do: opened, tap: ".dress-open" },
  { name: "dress", data: 7, do: dressing, tap: ".dress-any" },
  { name: "rolled", data: 7, do: rolled, tap: ".dress .row .primary" },
  { name: "saved", data: 7, do: saved },
  { name: "desktop", data: 7, wide: true, do: [...saved.filter(([, what]) => what !== "#menu"), ["press", "#bot-sheet .sheet-close"]] },
];

// STRIPS are the page's own animations, one small part of the screen many times:
//   on     the still it lies on
//   go     the step that starts it, after `do`; times count from its first move
//   of     what to take, and pad: how much around it, in CSS px (left, top, right, bottom)
//   from, ms, fps   which part of the time, and how many pictures a second
//   loop   it goes round and round
const work = [{ name: "scout", on: "working", data: 2 }, { name: "coder", on: "plan", data: 3 }, { name: "editor", on: "taskwork", data: 6 }];
const news = [{ name: "scout", on: "plan", data: 2, id: "m2" }, { name: "coder", on: "table", data: 3, id: "m3" }, { name: "editor", on: "result", data: 6, id: "m5" }];
const wake = { on: "joined", data: 7, do: [...asked, ["set", { joined: true }]], go: ["refresh"], of: "#connect-status .face" };
const roll = { on: "rolled", data: 7, do: dressing, go: ["press", ".dress-any"], from: 0 };
export const STRIPS = [
  { ...wake, name: "wake-1", from: 0, ms: 300, fps: 30, pad: [132, 150, 40, 60] },
  { ...wake, name: "wake-2", from: 300, ms: 700, fps: 30, pad: [44, 42, 44, 42] },
  { ...roll, name: "roll-face", of: ".dress-stage .face", ms: 1340, fps: 30, pad: [20, 36, 20, 8] },
  { ...roll, name: "roll-die", of: ".die", ms: 540, fps: 30, pad: [10, 14, 10, 8] },
  ...news.map((n) => ({ name: `hop-${n.name}`, on: n.on, data: n.data, do: [["set", { data: n.data + 1 }]], go: ["refresh"], of: `#messages li[data-id="${n.id}"] .avatar .face`,
    from: 330, ms: 900, fps: 30, hold: 2200, pad: [6, 12, 4, 4] })),
  ...work.map((w) => ({ name: `think-${w.name}`, on: w.on, data: w.data, of: ".typing-faces", from: 0, ms: 3200, fps: 10, loop: true, pad: [6, 8, 2, 2] })),
  ...work.map((w) => ({ name: `dots-${w.name}`, on: w.on, data: w.data, of: ".typing .dots", from: 0, ms: 1200, fps: 20, loop: true, pad: [0, 0, 0, 0] })),
];
