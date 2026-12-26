// The comparison of models for 「看重點」: scripts/compare-summary-models.mjs and its messages.
//   cd web/tests && node summary-models.test.mjs        (needs nothing installed; a stand-in for Workers AI)
import fs from "fs";
import os from "os";
import http from "http";
import { spawn } from "child_process";
import path from "path";
import { fileURLToPath } from "url";
const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts");
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "botdle-models-"));

// --- the messages
const samples = JSON.parse(fs.readFileSync(path.join(scripts, "summary-samples.json"), "utf8"));
const count = (s, re) => (s.match(re) ?? []).length;
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/g;
const isLong = (t) => { const cjk = count(t, CJK); return cjk * 5 + count(t, /[^ \t\r\n]/gu) - cjk >= 1500; }; // private.is_long_text
const chinese = (s) => count(s.text, CJK) > 100;
check("10 messages, each with all its fields", samples.length === 10 && samples.every((s) => ["id", "lang", "about", "text"].every((k) => typeof s[k] === "string" && s[k].trim())));
check("6 in Chinese and 4 in English", samples.filter(chinese).length === 6);
check("into both languages, also from one to the other", ["zh-Hant", "en"].every((lang) => [true, false].every((from) => samples.some((s) => s.lang === lang && chinese(s) === from))) && samples.every((s) => ["zh-Hant", "en"].includes(s.lang)));
check("every one is long enough for the button", samples.every((s) => isLong(s.text)), samples.filter((s) => !isLong(s.text)).map((s) => s.id).join());
check("no two are the same", new Set(samples.map((s) => s.id)).size === 10 && new Set(samples.map((s) => s.text)).size === 10);
check("links only to example.com", samples.every((s) => (s.text.match(/https?:\/\/[^\s/)]+/g) ?? []).every((l) => l === "https://example.com")));

// --- the script, against a stand-in for Workers AI
const TOKEN = "secret-token-for-the-test", ACCOUNT = "0123456789abcdef0123456789abcdef";
const GEMMA = "@cf/google/gemma-4-26b-a4b-it", GLM = "@cf/zai-org/glm-4.7-flash";
let asked = [], reply;
const says = (content, usage = { prompt_tokens: 1000, completion_tokens: 100 }) => [200, { result: { choices: [{ message: { content }, finish_reason: "stop" }], usage }, success: true }];
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  const sent = JSON.parse(body).messages[1].content;
  const one = { model: req.url.split("/ai/run/")[1], url: req.url, auth: req.headers.authorization, sample: samples.find((s) => sent.includes(s.text)) };
  asked.push(one);
  const [status, data] = reply(one, asked.length);
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const run = (args = [], env = {}) => new Promise((done) => {
  asked = [];
  fs.rmSync(path.join(tmp, "summary-models.md"), { force: true });
  const { WORKERS_AI_MODEL: _, ...rest } = process.env;
  const p = spawn(process.execPath, [path.join(scripts, "compare-summary-models.mjs"), ...args], { cwd: tmp,
    env: { ...rest, WORKERS_AI_URL: `http://127.0.0.1:${server.address().port}`, WORKERS_AI_TOKEN: TOKEN, WORKERS_AI_ACCOUNT_ID: ACCOUNT, ...env } });
  let text = "";
  for (const out of [p.stdout, p.stderr]) out.setEncoding("utf8").on("data", (d) => text += d);
  p.on("close", (status) => {
    const file = path.join(tmp, "summary-models.md");
    done({ status, text, report: fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "" });
  });
});
// The cells of the row of a model in the first table.
const row = (r, model) => r.report.split("\n").find((l) => l.startsWith(`| ${model} |`))?.split("|").slice(2, -1).map((c) => c.trim()) ?? [];
const secret = (r) => [TOKEN, ACCOUNT].some((s) => (r.text + r.report).includes(s));
const good = ({ sample }) => says(sample.lang === "en" ? "Please answer by Friday." : "請在週五前回覆。");

reply = good;
let r = await run();
check("it asks both models for every message, one after the other", r.status === 0 && asked.length === 20 && samples.every((s, i) => asked[2 * i].sample === s && asked[2 * i].model === GEMMA && asked[2 * i + 1].sample === s && asked[2 * i + 1].model === GLM), r.text);
check("at the right address, with the token", asked.length > 0 && asked.every((a) => a.url === `/accounts/${ACCOUNT}/ai/run/${a.model}` && a.auth === `Bearer ${TOKEN}`));
// 1,000 tokens in and 100 out: 9.091 + 2.7273 and 5.5 + 3.64 neurons.
const gemma = row(r, GEMMA), glm = row(r, GLM);
check("the report has the neurons, the presses a day and the price of both", gemma[0] === "10/10" && gemma.slice(3).join() === "11.8,846,$0.130,0" && glm[0] === "10/10" && glm.slice(3).join() === "9.1,1094,$0.101,0", `${gemma} / ${glm}`);
check("and every message with its note and its answers", samples.every((s) => r.report.includes(s.text) && r.report.includes(s.id)) && count(r.report, /請在週五前回覆。/g) === 2 * samples.filter((s) => s.lang === "zh-Hant").length);
check("it says where the report is and how to switch", r.text.includes("summary-models.md") && [r.text, r.report.replaceAll("\\", "")].every((t) => t.includes("WORKERS_AI_MODEL")));
check("the token and the account are nowhere", !secret(r));

reply = (one) => one.model === GLM && one.sample === samples[0] ? says("<think>嗯") : one.model === GEMMA && one.sample === samples[1] ? says("备份 | 失败了，已經修好。") : good(one);
r = await run();
check("an answer that can't be used is shown as failed, with why, and the rest goes on", r.status === 0 && asked.length === 20 && row(r, GLM)[0] === "9/10" && row(r, GEMMA)[0] === "10/10" && /\*\*失敗\*\*：回答不能用（only thoughts）<br><br>[\d.]+ 秒，費用不知道/.test(r.report), r.report.slice(0, 1500));
check("Simplified Chinese is counted, and a | does not break the table", row(r, GEMMA)[6] === "1" && row(r, GLM)[6] === "0" && r.report.includes("备份 \\| 失败了，已經修好。<br>**有簡體字**：备败"), row(r, GEMMA).join());

reply = (one, n) => n === 4 ? [429, { success: false, errors: [{ code: 3036, message: "used up" }] }] : good(one);
r = await run();
check("with the neurons used up it stops, still writes what there is, and does not exit with 0", r.status === 1 && asked.length === 4 && row(r, GEMMA)[0].startsWith("2/10") && row(r, GLM)[0].startsWith("1/10") && r.report.includes("提早停止") && r.report.includes("沒有試"), `${r.status} ${asked.length} ${r.text}`);
check("the token is not there either", !secret(r));

reply = () => [401, { success: false, errors: [{ code: 10000, message: `bad ${TOKEN}` }] }];
r = await run();
check("when nothing worked it does not exit with 0, and repeats no words of the server", r.status === 1 && row(r, GEMMA)[0] === "0/10" && r.report.includes("HTTP 401") && !secret(r), r.text);

reply = good;
r = await run(["@cf/some/other-model", "other.md"]);
const other = fs.existsSync(path.join(tmp, "other.md")) ? fs.readFileSync(path.join(tmp, "other.md"), "utf8") : "";
check("another model and another file; without a price it says so", r.status === 0 && asked.length === 10 && asked.every((a) => a.model === "@cf/some/other-model") && other.includes("價格不明") && !r.report, r.text);

for (const name of ["WORKERS_AI_TOKEN", "WORKERS_AI_ACCOUNT_ID"]) {
  r = await run([], { [name]: "" });
  check(`without ${name}: exit 2, says so, asks nothing and writes nothing`, r.status === 2 && r.text.includes(`請先在這個終端機設好：${name}`) && !asked.length && !r.report && !secret(r), r.text);
}
r = await run([], { WORKERS_AI_ACCOUNT_ID: "not-an-account" });
check("an account that can't be one: exit 2, without the token", r.status === 2 && !asked.length && !secret(r), r.text);

server.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
