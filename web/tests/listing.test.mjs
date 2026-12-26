// The files for the directories (integrations/plugin/) say the same address, names and texts as docs/mcp-listing.md and
// the rest of the repository, and stay within the limits of the platforms.
//   cd web/tests && node listing.test.mjs        (needs nothing installed)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../.."), at = (f) => path.join(root, f), read = (f) => fs.readFileSync(at(f), "utf8");
const DIR = "integrations/plugin", json = (f) => JSON.parse(read(`${DIR}/${f}`));
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : `  ${extra ?? ""}`}`); };
const same = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), `\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);

const doc = read("docs/mcp-listing.md");
const part = (title) => { const s = doc.split(/\n(?=##+ )/).find((x) => x.replace(/^#+ /, "").startsWith(title)); if (!s) throw new Error(`docs/mcp-listing.md has no part "${title}"`); return s; };
// Rows of the tables in a part, without the line under the head.
const rows = (text) => text.split("\n").filter((l) => /^\|(?!-)/.test(l)).map((l) => l.slice(1, -1).split("|").map((c) => c.trim()));

const URL_ = JSON.parse(read("scripts/sites.json")).mcp.url, NAME = "botdle";
const server = json("server.json"), plugin = json("plugin.json"), mcp = json("mcp.json"), gemini = json("gemini-extension.json"), cursor = json(".cursor-plugin/plugin.json");

// --- the address
same("server.json is the one in docs/mcp-listing.md", server, JSON.parse(part("server.json").match(/```json\n([\s\S]*?)```/)[1]));
same("server.json: the one address, as in scripts/sites.json", server.remotes, [{ type: "streamable-http", url: URL_ }]);
same("OpenAI: the same", Object.entries(mcp.mcpServers).map(([k, s]) => [k, s.type, s.url]), [[NAME, "streamable-http", URL_]]);
same("Gemini CLI: the same", gemini.mcpServers, { [NAME]: { httpUrl: URL_ } });
same("Cursor: the same", cursor.mcpServers, { [NAME]: { url: URL_ } });
const signIn = `${read("proxy/mcp-worker.js").match(/^const SUPABASE = "(.*)";$/m)[1]}/auth/v1/oauth`;
same("OpenAI signs in at the server that the MCP address names", mcp.mcpServers[NAME].extensions["com.openai"].auth,
  { type: "oauth", authorizationUrl: `${signIn}/authorize`, tokenUrl: `${signIn}/token`, registrationUrl: `${signIn}/clients/register`, client: { mode: "dcr" } });

// --- names and texts
const { interface: shown, review } = plugin.extensions["com.openai"];
for (const [what, f] of [["OpenAI", plugin], ["Gemini CLI", gemini], ["Cursor", cursor]]) same(`${what}: name, version and description`, [f.name, f.version, f.description], [NAME, server.version, server.description]);
same("the registry's name is in our domain", server.name, `com.botdle/${NAME}`);
same("shown as", [shown.displayName, server.title], ["Botdle", "Botdle"]);
same("pages", [shown.websiteURL, plugin.homepage, plugin.author.url, cursor.homepage], Array(4).fill(server.websiteUrl));
check("the address for support is the one in docs/mcp-listing.md", doc.includes(plugin.author.email) && read(`${DIR}/README.md`).includes(plugin.author.email));
const intro = part("名稱和介紹"), introRow = (start) => rows(intro).find((r) => r[0].startsWith(start))[1];
same("the short texts", [shown.shortDescription, server.description], [introRow("OpenAI `shortDescription`"), introRow("Registry `description`")]);
same("the long text", shown.longDescription, intro.split("**說明，英文**")[1].split("**說明，中文**")[0].split("\n").filter((l) => l.startsWith(">")).map((l) => l.replace(/^> ?/, "")).join("\n").trim());
same("the first three example prompts", shown.defaultPrompt, rows(part("範例提示")).slice(1, 4).map((r) => r[0]));

// --- test cases
const cases = review.test_cases;
same("5 cases that use it, with the prompts and tools of docs/mcp-listing.md", cases.positive.map((c) => [c.prompt, c.tools_triggered]),
  rows(part("正面")).slice(1).map((r) => [r[1], r[2].replace(/`/g, "").replace("、", ", ")]));
same("3 that do not", cases.negative.map((c) => c.prompt), rows(part("反面")).slice(1).map((r) => r[1]));
same("how many", [cases.positive.length, cases.negative.length], [5, 3]);
const tools = [...read("supabase/functions/mcp/index.ts").matchAll(/^    name: "(\w+)",$/gm)].map((m) => m[1]);
check("they name tools that exist", tools.length > 0 && cases.positive.every((c) => c.expected_behavior && c.description && c.tools_triggered.split(", ").every((t) => tools.includes(t))));

// --- limits, as the platforms gave them on 2026-12-26
const long = [["displayName", shown.displayName, 30], ["shortDescription", shown.shortDescription, 30], ["longDescription", shown.longDescription, 4000], ["server.json description", server.description, 100],
  ["server.json title", server.title, 100], ...shown.defaultPrompt.map((p) => ["defaultPrompt", p, 128]), ...shown.capabilities.map((c) => ["capabilities", c, 120])].filter(([, text, most]) => !text || [...text].length > most);
same("nothing is empty or too long", long, []);

// --- it can be taken out of here
const icon = fs.readFileSync(at(`${DIR}/assets/icon.png`));
check("the icon is Botdle's", icon.equals(fs.readFileSync(at("web/icons/icon-512.png"))));
for (const p of [shown.logo, shown.composerIcon, cursor.logo]) check(`${p} is in the folder`, !p.includes("..") && fs.existsSync(at(path.join(DIR, p))));
const files = fs.readdirSync(at(DIR), { recursive: true }).map(String).filter((f) => fs.statSync(at(path.join(DIR, f))).isFile());
const text = files.filter((f) => /\.(json|md)$/.test(f));
const links = text.filter((f) => f.endsWith(".md")).flatMap((f) => [...read(`${DIR}/${f}`).matchAll(/\]\(([^)\s]+)\)/g)].map(([, to]) => [f, to.split("#")[0]])).filter(([, to]) => to && !/^(https:|mailto:)/.test(to));
same("every link goes to a file in the folder", links.filter(([f, to]) => { const p = path.join(path.dirname(f), to); return path.isAbsolute(to) || p.startsWith("..") || !files.includes(p); }), []);
const named = read(`${DIR}/README.md`).match(/https:\/\/[\w.-]+\/mcp\b/g) ?? [];
check("README.md names the address, and no other one", named.length > 0 && named.every((u) => u === URL_), named.join(" "));
// Undecided: they are left out, not made up (SUBMITTING.md).
same("no license, no name of a person and no page that is not decided yet", [files.filter((f) => /licen[sc]e/i.test(f)), [plugin, gemini, cursor].filter((f) => "license" in f).length, "name" in plugin.author, "author" in cursor,
  ["developerName", "supportURL", "privacyPolicyURL", "termsOfServiceURL", "category"].filter((k) => k in shown)], [[], 0, false, false, []]);
same("nor anything else that is not decided", [[plugin, gemini, cursor].filter((f) => "repository" in f).length, Object.keys(review), "publication" in plugin.extensions["com.openai"]], [0, ["test_cases", "commerce"], false]);
check("no token or password", !text.some((f) => /bdl_[A-Za-z0-9]|test_credentials|reviewer_instructions|"headers"/.test(read(`${DIR}/${f}`))));

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
