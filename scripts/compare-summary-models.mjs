// Which model writes the best 「看重點」? Every message of summary-samples.json goes to
// every model, with the prompt and the checks the product uses (summary.ts), and the
// answers go into one Markdown report to read. Run it by hand, with Node 22.18 or later:
//   node scripts/compare-summary-models.mjs [model ...] [report.md]
// It needs WORKERS_AI_ACCOUNT_ID and WORKERS_AI_TOKEN in the environment.
import fs from "fs";
import path from "path";
import { NoSummary, settings, summarize } from "../supabase/functions/api/summary.ts";

const MODELS = ["@cf/google/gemma-4-26b-a4b-it", "@cf/zai-org/glm-4.7-flash"];
// Neurons per million tokens, in and out, on 2026-12-25:
// https://developers.cloudflare.com/workers-ai/platform/pricing/
const PRICES = { "gemma-4-26b-a4b-it": [9091, 27273], "glm-4.7-flash": [5500, 36400], "qwen3.8-27b": [40909, 290909] };
const USD = 0.011 / 1000; // one neuron
const FREE = 10_000; // neurons a day
// Characters that Taiwan never writes: only common ones, and none that Big5 has.
const SIMPLIFIED = /[这个们为说过还没对时会来问题发现开关设户账号应该经让请认识证记录读写删检测试软选项动态进连线络务简单杂数库编译运报错误码图标签页链传输载缓询语阅览见观点击启终结执状级权规则类处备场长东车门间闻马鸟鱼龙难风飞饭馆钱钟银铁镜险阳阴队阶际随隐预领频颜额顾须顺显头习书买卖乐乡亏产亲仅众伤伟华协卫历压厅县参双变叶员响团园围国圆块坚坛够夹夺奋妇学宝实审宪宫寻导将尔尝层属岁岗币师带帮广庆废张弹强归当彻径总恶悬惯戏战扩扫扬换挥损择摆摇敌断无旧术杀条样桥楼欢欧残毕汇汉沟泽浅济浏润涨渐湿温满滤灭灯灵灾烂热爱牵独狱环电画疗盖盘矿硕礼积称稳穷窃竞笔筛粮紧红约纪纯纳纸细织组绑绘给绝统继绩续维综绿缩罚罗职联聪肃脑脚脸艺节苏药获虑虽补装视计订讨议训讯许论访评词诉详调谁课谈谢质贡责败货贴费资赏赖赛跃践踪较辑边达迁迟递逻遗邮释钥键闭闪阵陆韩验骤齐龄决减况净凑农军创办劳势却两区医丢严临举义乌乔亚亿仪伞侧俩债倾储兑兰兴养冲刘刚剂剧劲励呕唤啸喷垒声奖宽宾忆恋恳恼悦抚护担拟拥拦拨挡捞摄斋晓暂枪树档桩毁滚滨潜炉烦烧牺玛祸秃税窍笺粪纠纤纱纲纷纹纺纽练绍绕绪绳绵缘缝缠罢脏胆胶腾舰艰艳芦荣营蓝虚蚀蛮袭誉讲话谎谓谨谱负财购贮贯贷贸贺赁赋赌赔赚赠赢趋轨转轮轻辅辆辈辉辞违远遥邻郑酱钉针钓钢铃铅铜铝销锁锋锅锐锡锻闲闷闹阔陈隶雾静韵顶顿颁颂饥饮饰饱饿驱驶驻驾骂骄骑骗骚鲜鸡鸣鸭麦黄齿]/g;
const WHY = { used_up: "今天的額度用完", timeout: "等太久沒有回答", refused: "Cloudflare 拒絕或連不上", unusable: "回答不能用" };

const stop = (text) => { console.error(text); process.exit(2); };
const args = process.argv.slice(2), files = args.filter((a) => a.endsWith(".md")), named = args.filter((a) => !a.endsWith(".md"));
const models = named.length ? [...new Set(named)] : MODELS;
if (files.length > 1 || models.some((m) => !m.startsWith("@"))) stop("用法：node scripts/compare-summary-models.mjs [模型 ...] [報告.md]\n模型名稱要像 @cf/google/gemma-4-26b-a4b-it");
const missing = ["WORKERS_AI_ACCOUNT_ID", "WORKERS_AI_TOKEN"].filter((name) => !process.env[name]?.trim());
if (missing.length) stop(`還不能開始，請先在這個終端機設好：${missing.join("、")}
  WORKERS_AI_ACCOUNT_ID：Cloudflare 的帳號 ID（32 個字元）
  WORKERS_AI_TOKEN：有 Workers AI 權限的 API token
設好後再執行一次。不要把 token 貼到聊天室或存進檔案庫。`);
const runs = models.map((model) => ({ model, to: settings((name) => name === "WORKERS_AI_MODEL" ? model : process.env[name]), answers: [] }));
if (runs.some((run) => !run.to)) stop("帳號 ID、token 或模型名稱的格式不對：帳號 ID 是 32 個 0-9、a-f 的字元，token 中間不能有空白，模型名稱要像 @cf/google/gemma-4-26b-a4b-it。");

const samples = JSON.parse(fs.readFileSync(new URL("summary-samples.json", import.meta.url), "utf8"));
const report = path.resolve(files[0] ?? "summary-models.md");

function neurons(model, usage) {
  const price = PRICES[model.split("/").pop()], { prompt_tokens: into, completion_tokens: out } = usage;
  return price && Number.isFinite(into) && Number.isFinite(out) ? (into * price[0] + out * price[1]) / 1e6 : null;
}

let usedUp = false;
all: for (const sample of samples) {
  for (const run of runs) {
    const start = performance.now(), answer = {};
    try {
      const { text, usage } = await summarize(run.to, sample.text, sample.lang);
      Object.assign(answer, { text, usage, neurons: neurons(run.model, usage) });
      answer.simplified = sample.lang === "zh-Hant" ? [...new Set(text.match(SIMPLIFIED))].join("") : "";
    } catch (e) {
      if (!(e instanceof NoSummary)) throw e;
      if (e.why === "used_up") { usedUp = true; break all; }
      answer.failed = `${WHY[e.why]}（${e.message}）`;
    }
    answer.seconds = (performance.now() - start) / 1000;
    run.answers.push(answer);
    console.log(`${sample.id}  ${run.model}  ${answer.seconds.toFixed(1)} 秒  ${answer.failed ? `失敗：${answer.failed}` : "完成"}`);
  }
}

const average = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const table = (head, rows) => [head, head.map(() => "---"), ...rows].map((r) => `| ${r.join(" | ")} |`).join("\n");
// An answer may not become markup of the report.
const plain = (s) => s.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`).replace(/[\\`*_[\]|~]/g, "\\$&");

const totals = runs.map(({ model, answers }) => {
  const seconds = answers.map((a) => a.seconds), worked = answers.filter((a) => !a.failed), known = worked.map((a) => a.neurons).filter((n) => n != null);
  const cost = known.length ? average(known) : null;
  const none = PRICES[model.split("/").pop()] ? "不知道" : "價格不明";
  return {
    "模型": model,
    "成功": `${worked.length}/${samples.length}${answers.length < samples.length ? `（只試了 ${answers.length} 則）` : ""}`,
    "平均秒數": seconds.length ? average(seconds).toFixed(1) : "—",
    "最慢秒數": seconds.length ? Math.max(...seconds).toFixed(1) : "—",
    "平均 neurons": cost?.toFixed(1) ?? none,
    "每天免費可按次數": cost ? String(Math.floor(FREE / cost)) : none,
    "每 1,000 次美元": cost != null ? `$${(cost * 1000 * USD).toFixed(3)}` : none,
    "出現簡體字的回答": String(worked.filter((a) => a.simplified).length),
  };
});

function cell(run, i) {
  const a = run.answers[i];
  if (!a) return "沒有試（額度用完）";
  const spent = a.neurons != null ? `${a.neurons.toFixed(1)} neurons` : "費用不知道";
  const said = a.failed ? `**失敗**：${plain(a.failed)}` : plain(a.text) + (a.simplified ? `<br>**有簡體字**：${a.simplified}` : "");
  return `${said}<br><br>${a.seconds.toFixed(1)} 秒，${spent}`;
}
const switching = "要換模型：在 Supabase 的 secrets 把 WORKERS_AI_MODEL 設成那個模型的完整名稱（例如 @cf/zai-org/glm-4.7-flash）。";
const early = "今天的免費額度用完了，所以提早停止，下面只有已經試過的部分。額度在 UTC 0 點（台灣早上 8 點）重算，之後再執行一次。";
const names = runs.map((run) => plain(run.model));
fs.writeFileSync(report, `# 「看重點」的模型比較

${new Date().toISOString().slice(0, 10)}，${samples.length} 則測試訊息，用的指示和檢查與正式產品相同。
${usedUp ? `\n**${early}**\n` : ""}
## 總表

${table(Object.keys(totals[0]), totals.map((t) => Object.values(t).map(plain)))}

- neurons 是 Cloudflare 計費的單位，每天有 ${FREE.toLocaleString("en")} 個免費，超過的每 1,000 個 $0.011。價格是 2026-12-25 查的。
- 費用只用成功的回答來算。失敗的回答可能也要錢，但不知道是多少。
- 秒數包含失敗的那幾次。
- 簡體字只檢查要寫成繁體中文的回答，而且只認得常見的字。

## 每則訊息的回答

${samples.map((s, i) => `### ${i + 1}. ${s.id}（寫成${s.lang === "en" ? "英文" : "繁體中文"}）

好的重點：${plain(s.about)}

<details><summary>訊息全文</summary>

~~~~~~text
${s.text}
~~~~~~

</details>

${table(names, [runs.map((run) => cell(run, i))])}
`).join("\n")}
## 怎麼選

先看重點對不對、有沒有漏掉要你做的事，再看速度和費用。${plain(switching)}
`);

console.log();
for (const t of totals) console.log(Object.entries(t).map(([name, value]) => `${name}：${value}`).join("\n  "));
if (usedUp) console.log(`\n${early.replace("下面", "報告裡")}`);
console.log(`\n報告寫在 ${report}\n${switching}`);
// Not process.exit(): it could cut off what is still being written to a pipe.
process.exitCode = usedUp || !runs.some((run) => run.answers.some((a) => !a.failed)) ? 1 : 0;
