// ── 规则发布与生效链（产出物 → 确认 → 发布 → 生效/撤销）─────────────────────
//
// 纯函数模块：规则内 `facet-rbac` 指令解析、发布 key/ID/内容哈希、产出投影附带
// 发布状态、以及注入后续 ACP 回合的「已发布规则」文本块。落盘、RBAC upsert、
// ACP 会话接线在 facet/acp-chat.js。
//
// 约束：
//   · 只有人工确认且与最新 occurrence 一致的规则才能发布（调用方校验）
//   · RBAC 策略只从显式代码块解析，绝不从自然语言推断
//   · 任何截断都显式标注，不把截断内容伪装成完整规则

import { createHash } from "node:crypto";
import { validatePolicy } from "./rbac-decision.js";

export const RULE_PUBLICATIONS_VERSION = 1;
export const PUBLISHED_RULES_HEADER = "【已发布规则 · 必须遵守】";
export const PUBLISHED_RULES_INTRO =
  "以下规则已人工确认并发布生效；请在本轮及后续工作中严格遵守，与本轮指令冲突时以这些规则为边界：";

const DIRECTIVE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RBAC_BLOCK_RE = /```(?:json[ \t]+)?facet-rbac[^\n]*\r?\n([\s\S]*?)```/g;

/** 空台账或损坏内容都归一化为 { version, rules:{} }。 */
export function normalizeRulePublications(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { version: RULE_PUBLICATIONS_VERSION, rules: {} };
  }
  const rules =
    raw.rules && typeof raw.rules === "object" && !Array.isArray(raw.rules) ? { ...raw.rules } : {};
  return { version: RULE_PUBLICATIONS_VERSION, rules };
}

export function normalizeCwdKey(cwd) {
  const raw = String(cwd ?? "").trim();
  if (!raw) return "";
  const posix = raw.replace(/\\/g, "/");
  return posix.length > 1 ? posix.replace(/\/+$/, "") : posix;
}

export function normalizeRulePathKey(relPath) {
  const raw = String(relPath ?? "").trim().replace(/\\/g, "/");
  if (!raw) return "";
  return raw.replace(/^\.\/+/, "").replace(/\/+/g, "/");
}

/** 发布记录的唯一 key（cwd + 规则相对路径）。 */
export function rulePublicationKey(cwd, relPath) {
  const c = normalizeCwdKey(cwd);
  const p = normalizeRulePathKey(relPath);
  if (!c || !p) return "";
  return `${c}::${p}`;
}

/** 稳定的发布 ID：rulepub-<sha1(key) 前 12 位>。 */
export function rulePublicationIdFor(cwd, relPath) {
  const key = rulePublicationKey(cwd, relPath);
  if (!key) return "";
  return `rulepub-${createHash("sha1").update(key).digest("hex").slice(0, 12)}`;
}

/** RBAC 策略 id：rulepub:<publicationId>:<directiveId>。 */
export function rulePolicyIdFor(publicationId, directiveId) {
  return `rulepub:${String(publicationId ?? "").trim()}:${String(directiveId ?? "").trim()}`;
}

export function hashRuleContent(content) {
  return createHash("sha256").update(String(content ?? ""), "utf8").digest("hex");
}

/**
 * 解析规则正文里的 facet-rbac 指令块。
 * @returns {{ok:boolean, directives:Array<object>, errors:string[]}}
 */
export function parseRbacDirectives(markdown) {
  const text = typeof markdown === "string" ? markdown : "";
  const directives = [];
  const errors = [];
  const seenIds = new Set();
  let blockIndex = 0;
  RBAC_BLOCK_RE.lastIndex = 0;
  for (let match = RBAC_BLOCK_RE.exec(text); match !== null; match = RBAC_BLOCK_RE.exec(text)) {
    blockIndex += 1;
    const raw = String(match[1] ?? "").trim();
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      errors.push(`第 ${blockIndex} 个 facet-rbac 块不是合法 JSON：${err?.message || err}`);
      continue;
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    if (items.length === 0) {
      errors.push(`第 ${blockIndex} 个 facet-rbac 块为空数组`);
      continue;
    }
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const label = `第 ${blockIndex} 个 facet-rbac 块第 ${i + 1} 条`;
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        errors.push(`${label}必须是对象`);
        continue;
      }
      const id = typeof item.id === "string" ? item.id.trim() : "";
      if (!DIRECTIVE_ID_RE.test(id)) {
        errors.push(`${label}的 id 非法（要求 ${DIRECTIVE_ID_RE.source}）：${String(item.id ?? "")}`);
        continue;
      }
      if (seenIds.has(id)) {
        errors.push(`${label}的 id 重复：${id}`);
        continue;
      }
      const policy = {
        id,
        principal: item.principal,
        resource: item.resource,
        actions: item.actions,
        effect: item.effect,
        mode: item.mode ?? "enforce",
      };
      const check = validatePolicy(policy);
      if (!check.ok) {
        errors.push(`${label}（${id}）不合法：${check.errors.join("；")}`);
        continue;
      }
      seenIds.add(id);
      directives.push({
        id,
        principal: { kind: policy.principal.kind, id: policy.principal.id },
        resource: policy.resource,
        actions: [...policy.actions],
        effect: policy.effect,
        mode: policy.mode,
        ...(typeof item.note === "string" && item.note.trim() ? { note: item.note.trim().slice(0, 300) } : {}),
      });
    }
  }
  return { ok: errors.length === 0, directives, errors };
}

/** 当前 cwd 下所有 active 发布，按发布时间升序（供 prompt 与接口读出）。 */
export function activePublicationsFor(publications, cwd) {
  const target = normalizeCwdKey(cwd);
  if (!target) return [];
  const rules = normalizeRulePublications(publications).rules;
  return Object.values(rules)
    .filter((pub) => pub && pub.status === "active" && normalizeCwdKey(pub.cwd) === target)
    .sort((a, b) => String(a.publishedAt ?? "9999").localeCompare(String(b.publishedAt ?? "9999")));
}

/**
 * 给产出投影里有 path 的规则产出附发布状态。返回同一个 projection 对象。
 */
export function attachPublicationToOutcomes(projection, cwd, publications) {
  if (!projection || !Array.isArray(projection.outcomes)) return projection;
  const rules = normalizeRulePublications(publications).rules;
  const targetCwd = normalizeCwdKey(cwd);
  if (!targetCwd) return projection;
  for (const outcome of projection.outcomes) {
    if (outcome?.kind !== "rule" && outcome?.kind !== "rule_change") continue;
    if (!outcome.path) continue;
    const key = rulePublicationKey(targetCwd, outcome.path);
    const pub = key ? rules[key] : null;
    if (!pub) continue;
    const latestOccurrenceId = outcome.occurrences?.[0]?.id ?? null;
    outcome.publication = {
      publicationId: pub.publicationId ?? rulePublicationIdFor(targetCwd, outcome.path),
      status: pub.status === "active" ? "active" : "revoked",
      publishedAt: pub.publishedAt ?? null,
      publishedBy: pub.publishedBy ?? null,
      occurrenceId: pub.occurrenceId ?? null,
      sameOccurrence: Boolean(latestOccurrenceId && pub.occurrenceId === latestOccurrenceId),
      contentHash: pub.contentHash ?? null,
      revokedAt: pub.revokedAt ?? null,
      revokedBy: pub.revokedBy ?? null,
      review: pub.review ?? null,
      rbacPolicies: (Array.isArray(pub.rbacPolicies) ? pub.rbacPolicies : []).map((policy) => ({
        directiveId: policy.directiveId,
        policyId: policy.policyId,
        principal: policy.principal,
        resource: policy.resource,
        actions: Array.isArray(policy.actions) ? policy.actions : [],
        effect: policy.effect,
        mode: policy.mode,
      })),
    };
  }
  return projection;
}

/** 对外摘要（GET /rules）：不含完整正文，只有定位与策略信息。 */
export function summarizePublication(pub) {
  if (!pub || typeof pub !== "object") return null;
  return {
    publicationId: pub.publicationId ?? null,
    cwd: pub.cwd ?? null,
    path: pub.path ?? null,
    title: pub.title ?? null,
    status: pub.status ?? null,
    publishedAt: pub.publishedAt ?? null,
    publishedBy: pub.publishedBy ?? null,
    revokedAt: pub.revokedAt ?? null,
    revokedBy: pub.revokedBy ?? null,
    occurrenceId: pub.occurrenceId ?? null,
    sessionId: pub.sessionId ?? null,
    turnId: pub.turnId ?? null,
    contentHash: pub.contentHash ?? null,
    contentPreview: typeof pub.content === "string" ? pub.content.slice(0, 240) : "",
    rbacPolicies: Array.isArray(pub.rbacPolicies) ? pub.rbacPolicies : [],
    history: Array.isArray(pub.history) ? pub.history : [],
  };
}

function clampChars(text, max) {
  const value = String(text ?? "");
  if (value.length <= max) return { text: value, truncated: false };
  return { text: value.slice(0, max), truncated: true };
}

/**
 * 生成注入 ACP 回合的已发布规则文本块；无规则返回 ""。
 * 有界：最多 maxRules 条、每条正文 maxContentPerRule 字符、总长 maxTotalChars 字符。
 */
export function formatPublishedRulesPrompt(
  activeRules,
  { maxRules = 8, maxContentPerRule = 3000, maxTotalChars = 8000 } = {},
) {
  const list = Array.isArray(activeRules) ? activeRules.filter((rule) => rule && rule.status === "active") : [];
  if (list.length === 0) return "";
  const lines = [PUBLISHED_RULES_HEADER, PUBLISHED_RULES_INTRO];
  let used = PUBLISHED_RULES_HEADER.length + PUBLISHED_RULES_INTRO.length + 2;
  let included = 0;
  let omitted = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (included >= maxRules) {
      omitted += 1;
      continue;
    }
    const rule = list[i];
    const title = String(rule.title || rule.path || "未命名规则").trim();
    const pathLabel = rule.path ? `（${rule.path}）` : "";
    const body = clampChars(rule.content, maxContentPerRule);
    const bodyText = body.truncated
      ? `${body.text}\n…（规则全文已截断，请读取文件：${rule.path || "未记录"}）`
      : body.text;
    const block = `- ${title}${pathLabel}\n${bodyText}`;
    if (used + block.length + 1 > maxTotalChars) {
      omitted += 1;
      continue;
    }
    lines.push(block);
    used += block.length + 1;
    included += 1;
  }
  if (included === 0) return "";
  if (omitted > 0) {
    lines.push(`（另有 ${omitted} 条已发布规则未在此展开，请读取对应文件：${list
      .slice(included)
      .map((rule) => rule.path || rule.title || "未命名规则")
      .join("、")}）`);
  }
  return lines.join("\n");
}