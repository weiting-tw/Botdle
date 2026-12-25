// Puts supabase/functions/mcp/skills/<name>/SKILL.md into supabase/functions/mcp/skills_data.ts, which the
// mcp function serves: as code it is deployed like the rest of the function, with no setting for extra files.
//   node scripts/mcp-skills.mjs           writes skills_data.ts; run it after every change to a skill
//   node scripts/mcp-skills.mjs --check   fails when skills_data.ts is not what the skills say (CI)
import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
const mcp = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "supabase", "functions", "mcp");
const out = path.join(mcp, "skills_data.ts");

const skills = fs.readdirSync(path.join(mcp, "skills")).sort().map((name) => {
  const fail = (what) => { throw new Error(`skills/${name}: ${what}`); };
  const files = fs.readdirSync(path.join(mcp, "skills", name));
  if (files.join() !== "SKILL.md") fail(`has to hold SKILL.md and nothing else, holds: ${files.join(", ") || "nothing"}`);
  const text = fs.readFileSync(path.join(mcp, "skills", name, "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
  const head = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? fail("SKILL.md has to start with --- lines around name and description");
  // One `key: plain text` a line, which YAML reads as the same text: no quotes, lists, comments or numbers.
  const frontmatter = Object.fromEntries(head.split("\n").map((line) => {
    const [, key, value] = line.match(/^([a-z]+): ([A-Za-z].*)$/) ?? fail(`"${line}" is not "key: text"`);
    if (/: | #|:$|\s$|^(true|false|null|yes|no|on|off)$/i.test(value)) fail(`${key}: YAML would not read this as plain text`);
    return [key, value];
  }));
  if (Object.keys(frontmatter).join() !== "name,description") fail("name and description, in this order, and nothing else");
  if (frontmatter.name !== name) fail(`is called "${frontmatter.name}" inside; the two have to be the same`);
  // A file of this repository that a skill sends its reader to has to be there.
  for (const [, file] of text.matchAll(/`((?:connector|docs|scripts|supabase|web)\/[\w./-]*|[\w-]+\.md)`/g)) {
    if (!fs.existsSync(path.join(mcp, "..", "..", "..", file))) fail(`names ${file}, which does not exist`);
  }
  const bytes = Buffer.from(text, "utf8");
  return { name, description: frontmatter.description, digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"), size: bytes.length, text };
});

const code = "// Made by scripts/mcp-skills.mjs from skills/*/SKILL.md. Change those, then run it again.\n" +
  "export interface Skill {\n  name: string;\n  description: string;\n  digest: string; // of the text, as UTF-8\n  size: number; // in bytes\n  text: string;\n}\n\n" +
  `export const SKILLS: Skill[] = ${JSON.stringify(skills, null, 2)};\n`;

if (!process.argv.includes("--check")) {
  fs.writeFileSync(out, code);
  console.log(`${path.relative(process.cwd(), out)}: ${skills.map((s) => s.name).join(", ")}`);
} else if (!fs.existsSync(out) || fs.readFileSync(out, "utf8").replace(/\r\n/g, "\n") !== code) {
  console.error("supabase/functions/mcp/skills_data.ts is not up to date: run node scripts/mcp-skills.mjs and commit it.");
  process.exit(1);
} else {
  console.log(`${skills.length} skills, skills_data.ts is up to date`);
}
