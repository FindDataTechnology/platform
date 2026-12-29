// ── Ability prompt context ──────────────────────────────────────────────────
//
// Turns a resolved ability-mount/1 snapshot into the text block an agent sees.
// The agent only needs to know which abilities are mounted and how to use them;
// ability implementation stays in the registry and updates independently of the
// pack/agent manifest.

export function abilityPromptContext(snapshot, { budgetChars = 16000 } = {}) {
  if (!snapshot || snapshot.schema !== "ability-mount/1" || !Array.isArray(snapshot.abilities) || snapshot.abilities.length === 0) {
    return { ok: false, prompt: "", mounted: [], promptChars: 0 };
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
    if (ab.contract && typeof ab.contract === "object") {
      const c = ab.contract;
      if (c.usage) lines.push(`- 使用契约：${String(c.usage)}`);
      if (Array.isArray(c.inputs) && c.inputs.length) lines.push(`- 输入：${c.inputs.map((x) => (typeof x === "string" ? x : x?.name || JSON.stringify(x))).join("；")}`);
      if (Array.isArray(c.outputs) && c.outputs.length) lines.push(`- 输出：${c.outputs.map((x) => (typeof x === "string" ? x : x?.name || JSON.stringify(x))).join("；")}`);
    }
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
  let prompt = lines.join("\n");
  const marker = "\n…（能力说明超出上下文预算，已截断；请按需只阅读相关技能）";
  if (prompt.length > budgetChars) {
    prompt = prompt.slice(0, Math.max(0, budgetChars - marker.length)) + marker;
  }
  return { ok: true, prompt, mounted, promptChars: prompt.length };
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
