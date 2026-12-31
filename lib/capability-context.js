// ── Capability context (host side, capability-context/1) ───────────────────
//
// A work card's `capabilitySet` (capability-set/1) is the Facet-assembled
// capability snapshot. Declaring it is not enough: when a real harness session
// executes the card it must receive a focused context built from the SELECTED
// capabilities — not the whole pack catalog (facets/context stays on goal).
//
// This module is the single builder for that context:
//   capability-set/1 snapshot + packs dir
//       -> focused system prompt:
//            header (digest / goal / role / selected list + focus constraint)
//            selected skill bodies (frontmatter stripped, bounded by budget)
//            selected MCP capability list (honest: no fake tool claims)
//       -> mounted summary (small, evidence-safe; no skill body text)
//
// Missing packs dir / missing skill files / budget exhaustion degrade with
// explicit notes instead of throwing or pretending the body was read. A
// malformed or absent snapshot returns null so cards without a capabilitySet
// keep byte-identical prompts and execution records.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const CAPABILITY_CONTEXT_SCHEMA = "capability-context/1";
export const CAPABILITY_CONTEXT_SET_SCHEMA = "capability-set/1";
export const DEFAULT_CAPABILITY_CONTEXT_BUDGET_CHARS = 32_000;

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function safeSegment(v) {
  const s = typeof v === "string" ? v.trim() : "";
  return SAFE_SEGMENT.test(s) ? s : null;
}

export function stripSkillFrontmatter(text) {
  const s = String(text ?? "");
  return s.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "").trim();
}

/**
 * Resolve the packs directory used to load selected skill bodies:
 * explicit packsDir > FACET_PACKS_DIR > <cwd>/packs > repo-relative packs.
 * Returns null when none exists (the prompt then lists capabilities without
 * claiming skill bodies were read).
 */
export function resolveCapabilityContextPacksDir({ packsDir = null, env = process.env, cwd = null } = {}) {
  const candidates = [];
  if (typeof packsDir === "string" && packsDir.trim()) candidates.push(path.resolve(packsDir.trim()));
  if (typeof env?.FACET_PACKS_DIR === "string" && env.FACET_PACKS_DIR.trim()) candidates.push(path.resolve(env.FACET_PACKS_DIR.trim()));
  if (typeof cwd === "string" && cwd.trim()) candidates.push(path.join(path.resolve(cwd.trim()), "packs"));
  candidates.push(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "packs"));
  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return dir;
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

/**
 * Load one capability skill body from a local packs dir:
 *   1. packs/<pack>/manifest.json skills[name].content
 *   2. packs/<pack>/skills/<ref>/SKILL.md
 *   3. packs/<pack>/<ref>/SKILL.md
 * Pack/ref segments are validated so a malformed snapshot cannot escape roots.
 */
export function loadCapabilitySkill({ packsDir, pack, ref } = {}) {
  const safePack = safeSegment(pack);
  const safeRef = safeSegment(ref);
  if (!packsDir || !safePack || !safeRef) return { body: null, bodySource: "unavailable", file: null };
  const packDir = path.join(packsDir, safePack);
  const manifestFile = path.join(packDir, "manifest.json");
  try {
    if (fs.existsSync(manifestFile)) {
      const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
      const entry = Array.isArray(manifest?.skills)
        ? manifest.skills.find((s) => s && (s.name === safeRef || s.id === safeRef))
        : null;
      if (typeof entry?.content === "string" && entry.content.trim()) {
        return { body: entry.content, bodySource: "manifest.skills[].content", file: manifestFile };
      }
    }
  } catch {
    /* fall through to files */
  }
  for (const rel of [path.join("skills", safeRef, "SKILL.md"), path.join(safeRef, "SKILL.md")]) {
    const file = path.join(packDir, rel);
    try {
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        return {
          body: fs.readFileSync(file, "utf8"),
          bodySource: `local:${safePack}/${rel.split(path.sep).join("/")}`,
          file,
        };
      }
    } catch {
      /* keep trying */
    }
  }
  return { body: null, bodySource: "unavailable", file: null };
}

function normalizeSelected(capabilitySet) {
  const raw = Array.isArray(capabilitySet?.selected) ? capabilitySet.selected : [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const pack = typeof item.pack === "string" && item.pack.trim()
      ? item.pack.trim()
      : id.includes(":") ? id.split(":")[0] : "";
    out.push({
      id,
      pack,
      kind: typeof item.kind === "string" ? item.kind.trim() : "",
      ref: typeof item.ref === "string" ? item.ref.trim() : "",
      summary: typeof item.summary === "string" ? item.summary.trim() : "",
      why: typeof item.why === "string" && item.why.trim() ? item.why.trim() : null,
    });
  }
  return out;
}

/**
 * Build the focused context prompt for one capability-set/1 snapshot.
 * Returns {schema, systemPrompt, mounted} or null when the card has no valid
 * capabilitySet (the legacy path).
 */
export function buildCapabilityContext({
  capabilitySet,
  packsDir = null,
  env = process.env,
  cwd = null,
  budgetChars = DEFAULT_CAPABILITY_CONTEXT_BUDGET_CHARS,
  verificationCalibrations = [],
} = {}) {
  if (!isPlainObject(capabilitySet) || capabilitySet.schema !== CAPABILITY_CONTEXT_SET_SCHEMA || !Array.isArray(capabilitySet.selected)) {
    return null;
  }
  const budget = Number.isInteger(budgetChars) && budgetChars >= 0 ? budgetChars : DEFAULT_CAPABILITY_CONTEXT_BUDGET_CHARS;
  const effPacksDir = resolveCapabilityContextPacksDir({ packsDir, env, cwd });
  const selected = normalizeSelected(capabilitySet);
  const digest = typeof capabilitySet.digest === "string" && capabilitySet.digest ? capabilitySet.digest : null;
  const goal = typeof capabilitySet.goal === "string" ? capabilitySet.goal : "";
  const role = typeof capabilitySet.role === "string" && capabilitySet.role.trim() ? capabilitySet.role.trim() : null;

  const header = [
    "## 本次任务的能力集（Facet 自动装配，聚焦上下文）",
    `- 能力集摘要：${digest ?? "(未提供 digest)"}`,
    `- 目标：${goal || "(未填写)"}`,
    ...(role ? [`- 岗位：${role}`] : []),
    `- 已装配能力（${selected.length}）：${selected.length ? selected.map((s) => s.id).join("、") : "（无）"}`,
    "",
    "执行约束：只把下面列出的能力当作本次任务已装配能力，围绕目标使用；不要把未列出的全局技能、MCP 或岗位工具当作本任务能力，也不要假装调用未提供的工具。若缺少完成任务必需的能力，请在输出中明确说明缺口。",
  ];
  if (selected.length > 0) {
    header.push("", "### 已装配能力清单");
    for (const cap of selected) {
      const parts = [`- ${cap.id}（${cap.kind || "capability"}${cap.summary ? `：${cap.summary}` : ""}）`];
      if (cap.why) parts.push(` — why=${cap.why}`);
      header.push(parts.join(""));
    }
  }

  const skillMeta = [];
  const skillSections = [];
  let usedChars = 0;
  for (const cap of selected.filter((c) => c.kind === "skill")) {
    const ref = cap.ref || cap.id.split(":").pop() || cap.id;
    const loaded = loadCapabilitySkill({ packsDir: effPacksDir, pack: cap.pack, ref });
    const rawBody = loaded.body ? stripSkillFrontmatter(loaded.body) : null;
    const fileRel = loaded.file && effPacksDir
      ? path.relative(effPacksDir, loaded.file).split(path.sep).join("/")
      : null;
    if (!rawBody) {
      const reason = effPacksDir ? "skill-body-unavailable" : "packs-dir-unavailable";
      skillMeta.push({
        capabilityId: cap.id,
        pack: cap.pack,
        ref,
        injected: false,
        truncated: false,
        chars: 0,
        bodySource: loaded.bodySource,
        file: fileRel,
        reason,
      });
      skillSections.push(`### 技能 ${ref}\n（正文不可得：${effPacksDir ? "packs 中未找到该技能文件" : "未找到 packs 目录"}；不要假装已阅读该技能。）`);
      continue;
    }
    const remaining = Math.max(0, budget - usedChars);
    if (remaining <= 0) {
      skillMeta.push({
        capabilityId: cap.id,
        pack: cap.pack,
        ref,
        injected: false,
        truncated: false,
        chars: 0,
        bodySource: loaded.bodySource,
        file: fileRel,
        reason: "budget-exhausted",
      });
      skillSections.push(`### 技能 ${ref}\n（正文超出本次上下文预算，未内联；源码位于 ${fileRel ?? "packs"}，需要时先读原文。）`);
      continue;
    }
    let body = rawBody;
    let truncated = false;
    if (body.length > remaining) {
      body = body.slice(0, remaining).trimEnd();
      truncated = true;
    }
    usedChars += body.length;
    skillMeta.push({
      capabilityId: cap.id,
      pack: cap.pack,
      ref,
      injected: true,
      truncated,
      chars: body.length,
      bodySource: loaded.bodySource,
      file: fileRel,
    });
    const truncNote = truncated
      ? `\n（正文已截断：预算 ${budget} 字，已注入 ${usedChars} 字；全文位于 ${fileRel ?? "packs"}，需要时用前先 Read。）`
      : "";
    skillSections.push(`### 技能 ${ref}\n${body}${truncNote}`);
  }

  const mcpMeta = selected
    .filter((c) => c.kind === "mcp")
    .map((c) => ({ capabilityId: c.id, pack: c.pack, ref: c.ref || c.id.split(":").pop() || c.id, summary: c.summary }));
  const mcpSection = mcpMeta.length
    ? `### MCP 能力（本次已装配）\n${mcpMeta.map((m) => `- ${m.capabilityId}${m.summary ? `：${m.summary}` : ""}（工具连接由运行节点会话提供；若当前会话没有对应工具，不要假装调用）`).join("\n")}`
    : null;

  // Verification-system calibrations applied to the card (human-approved
  // acceptance guidance from capability-revisions/1). They used to reach only
  // `llm-judged` rubrics, so deterministic cards (e.g. mobile command-succeeds)
  // carried them as dead metadata. Inlining them here makes the executing
  // agent actually read and self-check against them; deterministic acceptance
  // checks stay unchanged.
  const calibrationMeta = (Array.isArray(verificationCalibrations) ? verificationCalibrations : [])
    .filter((c) => isPlainObject(c) && typeof c.acceptanceGuide === "string" && c.acceptanceGuide.trim())
    .map((c) => ({
      revisionId: typeof c.revisionId === "string" && c.revisionId.trim() ? c.revisionId.trim() : null,
      acceptanceGuide: c.acceptanceGuide.trim(),
    }));
  const calibrationSection = calibrationMeta.length
    ? [
        "### 验收校准（验证体系已应用）",
        ...calibrationMeta.map((c) => `- ${c.revisionId ? `[验收校准 ${c.revisionId}] ` : ""}${c.acceptanceGuide}`),
        "以上校准来自验证体系，请按此自检并交付；确定性验收项仍照常执行，校准不降低验收要求。",
      ].join("\n")
    : null;

  const systemPrompt = [
    header.join("\n"),
    ...skillSections,
    ...(mcpSection ? [mcpSection] : []),
    ...(calibrationSection ? [calibrationSection] : []),
  ].join("\n\n");
  const mounted = {
    schema: CAPABILITY_CONTEXT_SCHEMA,
    digest,
    goal,
    role,
    selected: selected.map((s) => s.id),
    packsDir: effPacksDir,
    budgetChars: budget,
    usedChars,
    skills: skillMeta,
    mcp: mcpMeta.map((m) => m.capabilityId),
    ...(calibrationMeta.length
      ? { calibrations: calibrationMeta.map((c) => ({ revisionId: c.revisionId, acceptanceGuide: c.acceptanceGuide })) }
      : {}),
    missingSkills: skillMeta
      .filter((s) => !s.injected)
      .map((s) => ({ capabilityId: s.capabilityId, reason: s.reason ?? "skill-body-unavailable" })),
    truncatedSkills: skillMeta.filter((s) => s.truncated).map((s) => s.capabilityId),
    promptChars: systemPrompt.length,
  };
  return { schema: CAPABILITY_CONTEXT_SCHEMA, systemPrompt, mounted };
}