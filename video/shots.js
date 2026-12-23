// The stills that make the video, in order. Each one is a fresh load of the
// real page in web/ on sample data:
//   data  how far the sample conversation has come (see sample.js)
//   do    what to press or type to get to the screen
//   tap   what the finger touches next; its place goes into the metrics
//   wide  the desktop layout, in one piece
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
  { name: "menu", data: 7, do: [["press", "#menu"]], tap: "#add-open .i" },
  { name: "pick", data: 7, do: [["press", "#menu"], ["press", "#add-open"]], tap: "#pick-code" },
  { name: "name0", data: 7, do: [["press", "#menu"], ["press", "#add-open"], ["press", "#pick-code"]], tap: "#connect-name" },
  { name: "name1", data: 7, do: [["press", "#menu"], ["press", "#add-open"], ["press", "#pick-code"], ["type", "#connect-name", "Nova"]], tap: "#connect-submit" },
  { name: "give", data: 7, do: [["press", "#menu"], ["press", "#add-open"], ["press", "#pick-code"], ["type", "#connect-name", "Nova"], ["press", "#connect-submit"], ["wait", 300]], tap: "#connect-copy-prompt" },
  { name: "joined", data: 7, joined: true, do: [["press", "#menu"], ["press", "#add-open"], ["press", "#pick-code"], ["type", "#connect-name", "Nova"], ["press", "#connect-submit"], ["wait", 300], ["refresh"], ["wait", 700]], tap: "#connect-status button.primary" },
  { name: "hello", data: 7, joined: true, do: [["press", "#menu"], ["press", "#add-open"], ["press", "#pick-code"], ["type", "#connect-name", "Nova"], ["press", "#connect-submit"], ["wait", 300], ["refresh"], ["wait", 700], ["press", "#connect-status button.primary"], ["wait", 500]] },
  { name: "desktop", data: 7, wide: true },
];
