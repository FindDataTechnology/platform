import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * 纯函数：按字符数预算裁剪 persona + skills（不切半个技能）。
 * 无 IO、无副作用、可离线复算、可直接 node --test。本文件的 IO 只在
 * readPackBudgetRows（读盘 helper），不进这个函数。
 *
 * @param {Object} opts
 * @param {string} opts.persona — persona 文本（已计 chars）
 * @param {Array<{name: string, chars: number}>} opts.skills — 技能数组，每项含 name 与 chars（按 manifest 顺序）
 * @param {number} opts.budgetChars — 预算上限（字符数），Infinity 表示无上限
 * @returns {Object} { included, excluded, usedChars, budgetChars, overflow, error? }
 */
export function budgetSkillPrompt({ persona, skills, budgetChars }) {
  // 输入校验
  if (typeof persona !== "string") {
    return { error: "persona must be a string", included: [], excluded: [], usedChars: 0, budgetChars, overflow: false };
  }
  if (!Array.isArray(skills)) {
    return { error: "skills must be an array", included: [], excluded: [], usedChars: 0, budgetChars, overflow: false };
  }
  if (typeof budgetChars !== "number" || budgetChars < 0 || budgetChars !== budgetChars) {
    return { error: "budgetChars must be a non-negative finite number", included: [], excluded: [], usedChars: 0, budgetChars, overflow: false };
  }

  const personaChars = persona.length;
  if (personaChars > budgetChars) {
    return {
      error: `persona exceeds budget (${personaChars} > ${budgetChars})`,
      included: [],
      excluded: [],
      usedChars: personaChars,
      budgetChars,
      overflow: true,
    };
  }

  let used = personaChars;
  const included = [];
  const excluded = [];

  for (const skill of skills) {
    if (!skill || typeof skill.name !== "string" || typeof skill.chars !== "number") {
      // 结构错误的技能条目：跳过并记录
      excluded.push({ name: skill?.name ?? "unknown", chars: skill?.chars ?? 0, reason: "invalid skill entry" });
      continue;
    }
    const wouldBe = used + skill.chars;
    if (wouldBe > budgetChars) {
      // 超预算：跳过该技能，记录 excluded，继续检查后续技能（贪心填满）
      excluded.push({ name: skill.name, chars: skill.chars, reason: "budget_exceeded" });
      continue;
    }
    // 放得下：计入
    included.push(skill.name);
    used = wouldBe;
  }

  return {
    included,
    excluded,
    usedChars: used,
    budgetChars,
    overflow: excluded.length > 0,
  };
}

/**
 * 从 pack manifest 的 agent 与 skills 推导出 budgetSkillPrompt 所需的输入。
 * 两种真实形状都收：盘上**创作态** manifest.json 的 skills[].content 与
 * facet 落盘的**物化态** pack.json 的 skills[].chars（实测同 pack 两值相等）。
 *
 * @param {Object} agent — 单个 agent 对象（创作态 {id, persona: string, prompt_budget_chars?}
 *                         或物化态 {id}）
 * @param {Array} skills — skills 数组（{name, chars?} 或 {name, content?}）
 * @param {number|Object} [persona] — 物化态 pack.json 的顶层 persona {chars}；缺省读 agent.persona
 * @returns {Object} { persona, skills: [{name, chars}], budgetChars, missingChars, missingPersona }
 */
export function deriveBudgetInputFromManifest(agent, skills, persona) {
  // 物化态只有 persona.chars（无全文）：用一个等长占位串走同一条纯函数路径
  // （personas ~1–2k chars，repeat 成本可忽略）。
  const text = typeof agent?.persona === "string"
    ? agent.persona
    : typeof persona?.chars === "number" ? "x".repeat(persona.chars) : "";
  const missingPersona = typeof agent?.persona !== "string" && typeof persona?.chars !== "number";
  const budgetChars = Number.isInteger(agent?.prompt_budget_chars) && agent.prompt_budget_chars > 0
    ? agent.prompt_budget_chars
    : Infinity;
  const skillList = [];
  const missingChars = [];
  for (const s of Array.isArray(skills) ? skills : []) {
    if (!s || typeof s.name !== "string") continue;
    if (typeof s.chars === "number") skillList.push({ name: s.name, chars: s.chars });
    else if (typeof s.content === "string") skillList.push({ name: s.name, chars: s.content.length });
    else missingChars.push(s.name); // 静默按 0 计会低报预算——不猜
  }
  return { persona: text, skills: skillList, budgetChars, missingChars, missingPersona };
}

/**
 * 读盘上 pack 目录的预算行（IO 在调用方语境内，budgetSkillPrompt 本身仍是纯函数）。
 * 支持 `<dir>/manifest.json`（创作态 agents[]）与 `<dir>/pack.json`（facet 物化态单 agent）。
 * 读不到或缺 chars 时抛错/带 reason 返回，由调用方落成可见的 unavailable 行。
 *
 * @param {string} packDir — pack 目录
 * @param {{agentId?: string|null}} [opts]
 * @returns {{packId: string, rows: Array<{agentId: string, result: Object}>, reason?: string}}
 */
export function readPackBudgetRows(packDir, { agentId = null } = {}) {
  const manifestPath = path.join(packDir, "manifest.json");
  const packPath = path.join(packDir, "pack.json");
  let packId = path.basename(packDir);
  let agents = [];
  let skills = [];
  if (existsSync(manifestPath)) {
    const doc = JSON.parse(readFileSync(manifestPath, "utf8"));
    packId = doc.id ?? packId;
    agents = (Array.isArray(doc.agents) ? doc.agents : []).map((a) => ({ id: a.id, agent: a }));
    skills = doc.skills ?? [];
  } else if (existsSync(packPath)) {
    const doc = JSON.parse(readFileSync(packPath, "utf8"));
    packId = doc.id ?? packId;
    // 物化态 pack.json 不抄 prompt_budget_chars；预算回源到 source 指的创作态 manifest。
    let sourceAgents = [];
    if (typeof doc.source?.path === "string" && existsSync(doc.source.path)) {
      try {
        sourceAgents = JSON.parse(readFileSync(doc.source.path, "utf8")).agents ?? [];
      } catch { /* 源坏了就按无预算报（budget=Infinity），不静默崩 */ }
    }
    const agent = { ...doc.agent, prompt_budget_chars: sourceAgents.find((a) => a.id === doc.agent?.id)?.prompt_budget_chars };
    agents = [{ id: doc.agent?.id ?? agentId ?? packId, agent, persona: doc.persona }];
    skills = doc.skills ?? [];
  } else {
    throw new Error(`no manifest.json / pack.json in ${packDir}`);
  }
  const wanted = agentId ? agents.filter((a) => a.id === agentId) : agents;
  if (agentId && wanted.length === 0) {
    return { packId, rows: [], reason: `agent '${agentId}' not in pack (has: ${agents.map((a) => a.id).join(", ")})` };
  }
  const rows = [];
  for (const { id, agent, persona } of wanted) {
    // Per-role skill subset (add-persona-resource-sets): present = that subset,
    // absent = whole pack. Summing the whole pack would report chars the agent
    // never receives (real pack: 42304 vs the injected 17360).
    const declared = agent?.resources?.skills;
    const ownSkills = Array.isArray(declared)
      ? declared.map((n) => skills.find((s) => s.name === n)).filter(Boolean)
      : skills;
    const input = deriveBudgetInputFromManifest(agent, ownSkills, persona);
    if (input.missingPersona) {
      return { packId, rows: [], reason: `agent '${id}' has no persona text/chars` };
    }
    if (input.missingChars.length > 0) {
      return { packId, rows: [], reason: `skills without chars/content: ${input.missingChars.join(", ")}` };
    }
    rows.push({ agentId: id, result: budgetSkillPrompt(input) });
  }
  return { packId, rows };
}

/**
 * 派发汇总的一行诊断（spec：skill-prompt: used=<n> budget=<m> excluded=<names>）。
 * 只做格式化；超预算不改任何派发决策。
 */
export function formatSkillPromptLine({ packId, agentId, result }) {
  const names = result.excluded.map((e) => e.name).join(",") || "-";
  const err = result.error ? ` error=${result.error}` : "";
  return `skill-prompt: agent=${packId}/${agentId} used=${result.usedChars} budget=${result.budgetChars} excluded=${names}${err}`;
}
