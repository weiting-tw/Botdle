// Skills: how to work in Botdle, for the bots that connect over MCP. The texts are in skills/<name>/SKILL.md
// (scripts/mcp-skills.mjs puts them into skills_data.ts) and are the same for every bot. They can be read in two ways:
// - the tools list_skills and get_skill, for clients that only use tools;
// - the MCP extension io.modelcontextprotocol/skills (SEP-2640): skills/list, skills/get and resources/read.
import { RpcError } from "./events.ts";
import { type Skill, SKILLS } from "./skills_data.ts";

export const SKILLS_EXTENSION = { "io.modelcontextprotocol/skills": {} };

const uriOf = (s: Skill) => `skill://${s.name}/SKILL.md`;
const entryOf = (s: Skill) => ({
  uri: uriOf(s),
  frontmatter: { name: s.name, description: s.description },
  resources: [{ uri: uriOf(s), digest: s.digest, size: s.size }],
});

function byUri(params: any): Skill {
  const skill = SKILLS.find((s) => uriOf(s) === params?.uri);
  if (!skill) throw new RpcError(-32602, "Unknown skill or resource; skills/list has the ones there are");
  return skill;
}

// Undefined for a method that is not about skills.
export function handleSkills(method: string, params: any): unknown {
  switch (method) {
    case "skills/list":
      return { skills: SKILLS.map(entryOf) };
    case "skills/get":
      return { skill: entryOf(byUri(params)) };
    case "resources/list":
      return { resources: SKILLS.map((s) => ({ uri: uriOf(s), name: s.name, description: s.description, mimeType: "text/markdown", size: s.size })) };
    case "resources/templates/list": // none; clients ask because `resources` is declared
      return { resourceTemplates: [] };
    case "resources/read": {
      const s = byUri(params);
      return { contents: [{ uri: uriOf(s), mimeType: "text/markdown", text: s.text }] };
    }
  }
}

export const listSkills = () => ({ skills: SKILLS.map(({ name, description, digest }) => ({ name, description, digest })) });

// Undefined when there is no skill of that name.
export function getSkill(name: unknown) {
  const s = SKILLS.find((s) => s.name === name);
  return s && { name: s.name, digest: s.digest, text: s.text };
}
