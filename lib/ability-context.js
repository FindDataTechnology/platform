// ── Ability prompt context ──────────────────────────────────────────────────
//
// Turns a resolved ability-mount/1 snapshot into the text block an agent sees.
// The agent only needs to know which abilities are mounted and how to use them;
// ability implementation stays in the registry and updates independently of the
// pack/agent manifest.
//
// Prompt rendering is itself versioned: ability versions are immutable, but
// improving how a contract/skill is rendered changes the prompt bytes for the
// same version. Spawn execution snapshots record ABILITY_PROMPT_RENDERER next
// to promptDigest so training rows can tell which renderer produced the prompt.

import { abilityContractPromptSection } from "./ability-contract.js";

export const ABILITY_PROMPT_RENDERER = "ability-context/2";

function formatContractValue(value) {
  if (value == null) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value.map((item) => formatContractValue(item)).filter(Boolean).join("；");
  }
  if (typeof value === "object") {
    const name = typeof value.name === "string" ? value.name.trim() : "";
    const desc = ["description", "detail", "summary"].map((key) => (typeof value[key] === "string" ? value[key].trim() : "")).find(Boolean) || "";
    if (name) return desc ? `${name}：${desc}` : name;
    try {
      return JSON.stringify(value);
    } catch {
      return "";
    }
  }
  return "";
}

function contractLines(contract) {
  if (!contract || typeof contract !== "object" || Array.isArray(contract)) return [];
  const lines = [];
  const rendered = new Set();
  const fields = [
    ["使用契约", "usage", contract.usage],
    ["输入", "inputs", contract.inputs ?? contract.input],
    ["输出", "outputs", contract.outputs ?? contract.output],
    ["验收", "verifiers", contract.verifiers],
    ["边界", "boundary", contract.boundary],
  ];
  for (const [label, key, value] of fields) {
    rendered.add(key);
    if (key === "inputs") rendered.add("input");
    if (key === "outputs") rendered.add("output");
    const text = formatContractValue(value);
    if (text) lines.push(`- ${label}：${text}`);
  }
  for (const key of Object.keys(contract).sort()) {
    if (rendered.has(key)) continue;
    const text = formatContractValue(contract[key]);
    if (text) lines.push(`- 契约 ${key}：${text}`);
  }
  return lines;
}

export function abilityPromptContext(snapshot, { budgetChars = 16000, contract = null } = {}) {
  if (!snapshot || snapshot.schema !== "ability-mount/1" || !Array.isArray(snapshot.abilities) || snapshot.abilities.length === 0) {
    return { ok: false, prompt: "", mounted: [], promptChars: 0, rendererVersion: ABILITY_PROMPT_RENDERER, contract: contract ?? null };
  }
  const lines = [];
  lines.push("## 已挂载能力（Ability 层）");
  lines.push(`能力快照摘要：${snapshot.digest}（运行时自动解析；能力更新由 Ability 层发布，无需重发工作台包）。`);
  const mounted = [];
  for (const ab of snapshot.abilities) {
    lines.push("");
    lines.push(`### ${ab.name || ab.id}（\`${ab.id}@${ab.version}\`）`);
    if (ab.description) lines.push(ab.description);
    lines.push(`- 版本：${ab.version}（digest ${String(ab.digest || "").slice(0, 16)}…）`);
    if (ab.permissions?.length) lines.push(`- 权限声明：${ab.permissions.join("、")}`);
    lines.push(...contractLines(ab.contract));
    if (Array.isArray(ab.mcpServers) && ab.mcpServers.length) {
      const parts = ab.mcpServers.map((s) => {
        const tools = Array.isArray(s.allowTools) && s.allowTools.length ? ` [${s.allowTools.join(", ")}]` : "";
        return `${s.registryName}${tools}`;
      });
      lines.push(`- 依赖工具面声明（是否挂载由宿主决定，未实际提供的工具不要假装调用）：${parts.join("；")}`);
    }
    const skills = Array.isArray(ab.skills) ? ab.skills : [];
    mounted.push({ id: ab.id, version: ab.version, digest: ab.digest, skills: skills.map((s) => s.name).filter(Boolean) });
    for (const skill of skills) {
      lines.push("");
      lines.push(`#### 技能：${skill.name || "unnamed"}`);
      if (skill.description) lines.push(String(skill.description));
      lines.push("");
      lines.push(String(skill.content || "").trim());
    }
  }
  const contractSection = contract ? abilityContractPromptSection(contract).trim() : "";
  if (contractSection) lines.push("", contractSection);
  let prompt = lines.join("\n");
  const marker = "\n…（能力说明超出上下文预算，已截断；请按需只阅读相关技能）";
  if (prompt.length > budgetChars) {
    prompt = prompt.slice(0, Math.max(0, budgetChars - marker.length)) + marker;
  }
  return { ok: true, prompt, mounted, promptChars: prompt.length, rendererVersion: ABILITY_PROMPT_RENDERER, contract: contract ?? null };
}

export function abilityMcpDeclarations(snapshot) {
  const out = [];
  for (const ab of snapshot?.abilities ?? []) {
    for (const s of ab.mcpServers ?? []) {
      if (s?.registryName) out.push({ registryName: s.registryName, allowTools: Array.isArray(s.allowTools) ? s.allowTools : [], abilityId: ab.id, abilityVersion: ab.version });
    }
  }
  return out;
}