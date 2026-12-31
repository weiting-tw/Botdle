// Every BREAK of flows.mjs still finds what it replaces, exactly once: otherwise it shows nothing anymore, and nobody
// hears of it until they use it. Whether its part notices the fault takes flows.sh.
//   node breaks.test.mjs      (needs nothing installed)
import { readFileSync } from "node:fs";
import { BREAKS, PARTS, breakIt } from "./breaks.mjs";
let failed = 0;
const check = (name, why) => { if (why) failed++; console.log(why ? `FAIL ${name}  ${why}` : `PASS ${name}`); };
for (const [name, [part, file, ...edits]] of Object.entries(BREAKS)) {
  let why = PARTS.includes(part) ? "" : `there is no part ${part}`;
  if (!edits.length || edits.length % 2) why ||= "each text needs what comes in its place";
  try {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    if (!why && breakIt(name, text) === text) why = "it changes nothing";
  } catch (e) { why ||= e.message; }
  check(`BREAK=${name}`, why);
}
const n = Object.keys(BREAKS).length;
console.log(`${n - failed}/${n} passed`);
process.exit(failed ? 1 : 0);
