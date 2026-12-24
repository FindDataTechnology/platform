// ── Conversation outcomes — read-only projection over ACP session records ────
//
// Users should read what a conversation produced (documents, dashboards, rules
// and rule changes, verification evidence, memories, cost/time) instead of
// browsing folders, branches and commits. This module derives that view from
// the existing session record without a second store: every value here can be
// recomputed from turns/blocks/usage at any time.

export const OUTCOME_KINDS = Object.freeze([
  "document",
  "dashboard",
  "rule",
  "rule_change",
  "verification",
  "memory",
  "code",
  "asset",
]);

const DOC_EXTENSIONS = new Set(["md", "mdx", "markdown", "txt", "rst", "adoc", "doc", "docx", "pdf"]);
const ASSET_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "ico",
  "bmp",
  "mp3",
  "wav",
  "m4a",
  "ogg",
  "mp4",
  "mov",
  "webm",
  "zip",
  "tar",
  "gz",
  "tgz",
  "7z",
  "wasm",
]);
const RAW_PATH_KEYS = new Set([
  "file_path",
  "filepath",
  "file",
  "path",
  "target",
  "target_file",
  "targetfile",
  "filename",
  "destination",
  "dest",
]);
const VERIFY_RE =
  /(?:^|[\s/._-])(?:test|tests|verify|verification|validate|validation|lint|build|check|pytest|vitest|jest|playwright|mocha)(?:$|[\s/._-])|测试|验证|校验|验收|复跑|构建|检查/i;
const VERIFY_COMMAND_RE =
  /\b(?:node\s+--test|npm\s+(?:run\s+)?test|pnpm\s+test|yarn\s+test|pytest|vitest|jest|playwright\s+test|openspec\s+validate|tsc\b|biome\s+(?:check|lint)|cargo\s+test|go\s+test|make\s+test|curl\s+)/i;
const FAIL_RE = /\b(?:failed|failure|failing|exit\s+(?:code\s+)?[1-9]\d*)\b|[1-9]\d*\s+failed|失败|错误/i;
const MAX_DIFF_PREVIEW_CHARS = 12000;
const MAX_VERIFY_OUTPUT_CHARS = 4000;
const MAX_MEMORY_CONTENT_CHARS = 4000;
const MEMORY_TEXT_KEYS = new Set([
  "content",
  "text",
  "memory",
  "note",
  "value",
  "fact",
  "preference",
  "body",
  "message",
]);
const PATH_LIKE_RE = /^[\w./@-]+\.(?:md|mdx|markdown|txt|json|ya?ml|toml|ini|cfg|conf)$/i;

function asString(value) {
  return typeof value === "string" ? value : "";
}

function asFiniteNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function clampText(text, max) {
  const value = asString(text).replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function clampMultiline(text, max) {
  const value = asString(text);
  if (value.length <= max) return { text: value, truncated: false };
  return { text: `${value.slice(0, max)}\n…（已截断）`, truncated: true };
}

function findMemoryText(value, depth = 0) {
  if (depth > 3 || value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findMemoryText(item, depth + 1);
      if (found) return found;
    }
    return "";
  }
  if (typeof value !== "object") return "";
  for (const [key, child] of Object.entries(value)) {
    if (!MEMORY_TEXT_KEYS.has(key.toLowerCase())) continue;
    const found = findMemoryText(child, depth + 1);
    if (found) return found;
  }
  for (const child of Object.values(value)) {
    if (!child || typeof child !== "object") continue;
    const found = findMemoryText(child, depth + 1);
    if (found) return found;
  }
  return "";
}

function extractMemoryContent({ rawInputText, argsSummary, diff }) {
  const diffNew = asString(diff?.newText);
  if (diffNew.trim()) return clampMultiline(diffNew, MAX_MEMORY_CONTENT_CHARS);
  const raw = asString(rawInputText).trim();
  if (raw) {
    const parsed = parseJsonLoose(raw);
    if (parsed) {
      const found = findMemoryText(parsed);
      if (found) return clampMultiline(found, MAX_MEMORY_CONTENT_CHARS);
    } else if (!PATH_LIKE_RE.test(raw)) {
      return clampMultiline(raw, MAX_MEMORY_CONTENT_CHARS);
    }
  }
  const summary = asString(argsSummary).trim();
  if (summary) {
    const parsedSummary = parseJsonLoose(summary);
    if (parsedSummary) {
      const found = findMemoryText(parsedSummary);
      if (found) return clampMultiline(found, MAX_MEMORY_CONTENT_CHARS);
    } else if (!PATH_LIKE_RE.test(summary)) {
      return clampMultiline(summary, MAX_MEMORY_CONTENT_CHARS);
    }
  }
  return null;
}

function buildDiffPreview(filePath, oldText, newText) {
  const oldValue = asString(oldText);
  const newValue = asString(newText);
  const oldClamped = clampMultiline(oldValue, MAX_DIFF_PREVIEW_CHARS);
  const newClamped = clampMultiline(newValue, MAX_DIFF_PREVIEW_CHARS);
  return {
    path: filePath,
    oldText: oldClamped.text,
    newText: newClamped.text,
    ...(oldClamped.truncated || newClamped.truncated ? { truncated: true } : {}),
  };
}

function lookupRuleReview(ruleReviews, occurrenceId) {
  if (!ruleReviews || typeof ruleReviews !== "object") return null;
  if (!Object.hasOwn(ruleReviews, occurrenceId)) return null;
  const entry = ruleReviews[occurrenceId];
  return entry && typeof entry === "object" ? entry : null;
}

function ruleReviewStatus(decision) {
  if (decision === "confirm") return "confirmed";
  if (decision === "reject") return "rejected";
  return null;
}

function normalizePath(rawPath, cwd) {
  let value = asString(rawPath).trim().replace(/^["']|["']$/g, "").replace(/\\/g, "/");
  if (!value || /^https?:\/\//i.test(value) || value.length > 400) return "";
  if (/^file:\/\//i.test(value)) {
    try {
      value = decodeURIComponent(value.replace(/^file:\/\//i, ""));
    } catch {
      /* keep raw */
    }
  }
  const root = asString(cwd).replace(/\\/g, "/").replace(/\/+$/, "");
  if (root && value.startsWith(`${root}/`)) value = value.slice(root.length + 1);
  value = value.replace(/^\.\/+/, "").replace(/^\/+/, "");
  if (!value || value === "." || value.includes("\n")) return "";
  return value;
}

function basename(filePath) {
  const idx = filePath.lastIndexOf("/");
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

function extensionOf(filePath) {
  const base = basename(filePath).toLowerCase();
  if (base === "dockerfile" || base === "makefile") return "";
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1) : "";
}

function hasSegment(lowerPath, segment) {
  return lowerPath.split("/").includes(segment);
}

function parseJsonLoose(text) {
  const raw = asString(text).trim();
  if (!raw || (raw[0] !== "{" && raw[0] !== "[")) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function collectPathValues(value, out) {
  if (!value) return;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string") out.push(item);
      else if (item && typeof item === "object") collectPathValues(item, out);
    }
    return;
  }
  if (typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    const lower = key.toLowerCase();
    if (typeof child === "string" && RAW_PATH_KEYS.has(lower)) out.push(child);
    else if (child && typeof child === "object") collectPathValues(child, out);
  }
}

function extractRawPaths(rawInputText, cwd) {
  const raw = asString(rawInputText);
  if (!raw.trim()) return [];
  const paths = [];
  const parsed = parseJsonLoose(raw);
  if (parsed) {
    const values = [];
    collectPathValues(parsed, values);
    for (const value of values) {
      const normalized = normalizePath(value, cwd);
      if (normalized) paths.push(normalized);
    }
  } else {
    const re = /(?:^|[\s"'])(?:file_path|filePath|path|file|target|target_file|filename|destination)["']?\s*[:=]\s*["']([^"'\n]+)["']/gi;
    for (const match of raw.matchAll(re)) {
      const normalized = normalizePath(match[1], cwd);
      if (normalized) paths.push(normalized);
    }
  }
  return [...new Set(paths)];
}

function extractCommand(rawInputText, argsSummary) {
  const raw = asString(rawInputText);
  const parsed = parseJsonLoose(raw);
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    for (const key of ["command", "cmd", "script", "argv"]) {
      const value = parsed[key];
      if (typeof value === "string" && value.trim()) return clampText(value, 180);
      if (Array.isArray(value) && value.every((item) => typeof item === "string")) return clampText(value.join(" "), 180);
    }
  }
  const m = raw.match(/"command"\s*:\s*"((?:[^"\\]|\\.)*)"/i);
  if (m?.[1]) return clampText(m[1].replace(/\\"/g, '"'), 180);
  return clampText(argsSummary, 180);
}

function diffStats(oldText, newText) {
  const oldLines = asString(oldText) ? asString(oldText).replace(/\n$/, "").split("\n") : [];
  const newLines = asString(newText) ? asString(newText).replace(/\n$/, "").split("\n") : [];
  if (oldLines.length === 0 && newLines.length === 0) return { added: 0, removed: 0 };
  if (oldLines.length === 0) return { added: newLines.length, removed: 0 };
  if (newLines.length === 0) return { added: 0, removed: oldLines.length };
  const oldSet = new Set(oldLines);
  const newSet = new Set(newLines);
  let added = 0;
  let removed = 0;
  for (const line of newLines) if (!oldSet.has(line)) added += 1;
  for (const line of oldLines) if (!newSet.has(line)) removed += 1;
  return { added, removed };
}

function firstHeading(text) {
  const lines = asString(text).split("\n").slice(0, 60);
  for (const line of lines) {
    const m = line.match(/^\s*#{1,6}\s+(.+?)\s*#*\s*$/);
    if (m?.[1]) return clampText(m[1], 80);
  }
  return "";
}

function classifyPath(filePath, { isNew = false } = {}) {
  const lower = filePath.toLowerCase();
  const ext = extensionOf(lower);
  const base = basename(lower);
  if (
    hasSegment(lower, "dashboards") ||
    hasSegment(lower, "dashboard") ||
    hasSegment(lower, "boards") ||
    base.includes("dashboard") ||
    /\.dashboard\.[^/]+$/.test(base)
  ) {
    return "dashboard";
  }
  if (
    hasSegment(lower, "memory") ||
    hasSegment(lower, "memories") ||
    lower.startsWith(".facet/memory/") ||
    lower.includes("/.facet/memory/") ||
    base === "memory.md"
  ) {
    return "memory";
  }
  if (
    hasSegment(lower, "rules") ||
    hasSegment(lower, "constraints") ||
    hasSegment(lower, "product-blueprints") ||
    hasSegment(lower, "openspec") ||
    lower.startsWith(".facet/rules/") ||
    lower.startsWith(".agents/skills/") ||
    lower.includes("/.agents/skills/") ||
    hasSegment(lower, "skills")
  ) {
    return isNew ? "rule" : "rule_change";
  }
  if (DOC_EXTENSIONS.has(ext) || hasSegment(lower, "docs") || hasSegment(lower, "documents") || hasSegment(lower, "notes")) {
    return "document";
  }
  if (ASSET_EXTENSIONS.has(ext)) return "asset";
  return "code";
}

function kindLabel(kind) {
  switch (kind) {
    case "document":
      return "文档";
    case "dashboard":
      return "看板";
    case "rule":
      return "规则";
    case "rule_change":
      return "规则变更";
    case "verification":
      return "验证";
    case "memory":
      return "记忆";
    case "asset":
      return "资产";
    default:
      return "代码";
  }
}

function statusForKind(kind, blockStatus, resultText) {
  if (kind === "rule" || kind === "rule_change") return "pending_confirmation";
  if (kind === "memory") return "recorded";
  if (kind === "verification") {
    if (blockStatus === "error") return "failed";
    if (blockStatus === "running") return "recorded";
    if (blockStatus === "ok" && !FAIL_RE.test(resultText)) return "verified";
    return blockStatus === "ok" ? "failed" : "recorded";
  }
  return "produced";
}

function isVerificationBlock(block, paths) {
  if (paths.length > 0) return false;
  const name = asString(block.name);
  const raw = asString(block.rawInputText);
  const args = asString(block.argsSummary);
  const command = extractCommand(raw, args);
  const hay = `${name} ${args} ${raw}`;
  if (VERIFY_COMMAND_RE.test(command) || VERIFY_COMMAND_RE.test(hay)) return true;
  if (block.toolKind === "execute") return VERIFY_RE.test(`${name} ${command}`);
  return VERIFY_RE.test(name) && !/读取|查看|read/i.test(name);
}

function isWriteLikeTool(block) {
  const kind = asString(block.toolKind).toLowerCase();
  if (["edit", "write", "create", "delete", "move", "rename", "patch", "apply_patch", "save"].includes(kind)) return true;
  if (["read", "search", "list", "fetch", "grep", "glob", "find", "inspect", "view"].includes(kind)) return false;
  const hay = `${asString(block.name)} ${asString(block.argsSummary)} ${asString(block.rawInputText)}`.toLowerCase();
  const writeLike = /修改|写入|创建|新建|删除|重命名|移动|保存|edit|write|create|delete|rename|move|patch|save/.test(hay);
  const readLike = /读取|查看|列出|搜索|查找|read|list|search|grep|查看文件/.test(hay);
  return writeLike && !readLike;
}

function isMemoryTool(block) {
  const hay = `${asString(block.name)} ${asString(block.argsSummary)} ${asString(block.rawInputText)}`.toLowerCase();
  return /memory|remember|mem0|记忆/.test(hay);
}

function isDashboardTool(block) {
  const hay = `${asString(block.name)} ${asString(block.argsSummary)} ${asString(block.rawInputText)}`.toLowerCase();
  return /dashboard|看板/.test(hay);
}

function slug(text) {
  return clampText(text, 120).replace(/\s+/g, "-").replace(/[^\w\u4e00-\u9fa5.-]+/g, "").toLowerCase() || "untitled";
}

function turnUsage(turn) {
  const usage = turn?.usage && typeof turn.usage === "object" ? turn.usage : null;
  if (!usage) return { input: null, output: null, total: null };
  const input = asFiniteNumber(usage.inputTokens ?? usage.input_tokens ?? usage.input);
  const output = asFiniteNumber(usage.outputTokens ?? usage.output_tokens ?? usage.output);
  const explicitTotal = asFiniteNumber(usage.totalTokens ?? usage.total_tokens ?? usage.total);
  const total = explicitTotal ?? (input !== null || output !== null ? (input ?? 0) + (output ?? 0) : null);
  return { input, output, total };
}

function aggregateOutcomeCost(occurrences) {
  const durations = occurrences.map((o) => o.durationMs).filter((v) => v !== null && v !== undefined);
  const turnMap = new Map();
  for (const occ of occurrences) {
    const key = `${occ.sessionId}:${occ.turnId}`;
    if (turnMap.has(key)) continue;
    const tokens = occ.turnTokens && typeof occ.turnTokens === "object" ? occ.turnTokens : null;
    turnMap.set(key, {
      durationMs: asFiniteNumber(occ.turnDurationMs),
      tokens: tokens
        ? {
            input: asFiniteNumber(tokens.input),
            output: asFiniteNumber(tokens.output),
            total: asFiniteNumber(tokens.total),
          }
        : { input: null, output: null, total: null },
    });
  }
  let turnDurationMs = null;
  const tokens = { input: null, output: null, total: null };
  for (const entry of turnMap.values()) {
    if (entry.durationMs !== null) turnDurationMs = (turnDurationMs ?? 0) + entry.durationMs;
    for (const field of ["input", "output", "total"]) {
      if (entry.tokens[field] !== null) tokens[field] = (tokens[field] ?? 0) + entry.tokens[field];
    }
  }
  return {
    durationMs: durations.length > 0 ? durations.reduce((sum, v) => sum + v, 0) : null,
    toolCalls: occurrences.length,
    turnCount: turnMap.size,
    turnDurationMs,
    tokens,
  };
}

/**
 * Project a single ACP session record into outcomes + resource summary.
 * Pure: never mutates the record and never writes anything.
 */
export function projectSessionOutcomes(record, { generatedAt = new Date().toISOString(), ruleReviews = {} } = {}) {
  const safeRecord = record && typeof record === "object" ? record : {};
  const sessionId = asString(safeRecord.id) || "unknown";
  const sessionTitle = asString(safeRecord.title) || "未命名对话";
  const cwd = asString(safeRecord.cwd);
  const turns = Array.isArray(safeRecord.turns) ? safeRecord.turns : [];
  const resource = {
    turnCount: turns.length,
    toolCallCount: 0,
    durationMs: null,
    tokens: { input: null, output: null, total: null },
    cost: null,
    sessionCount: 1,
  };
  const byKey = new Map();
  let seq = 0;

  const addOccurrence = ({
    sessionId: occSessionId,
    sessionTitle: occSessionTitle,
    turn,
    turnIndex,
    block,
    kind,
    artifactKey,
    title,
    path,
    command,
    changeSummary,
    evidence,
    status,
    lines,
    diff,
    output,
    outputTruncated,
    resultSummary,
    memoryContent,
    memoryContentTruncated,
  }) => {
    let outcome = byKey.get(artifactKey);
    if (!outcome) {
      outcome = { artifactKey, occurrences: [] };
      byKey.set(artifactKey, outcome);
    }
    const at = asString(turn?.at) || asString(safeRecord.updatedAt) || "";
    const toolId = asString(block.id) || `tool-${seq + 1}`;
    const turnTokensValue = turnUsage(turn);
    const hasTurnTokens =
      turnTokensValue.input !== null || turnTokensValue.output !== null || turnTokensValue.total !== null;
    const turnDuration = asFiniteNumber(turn?.durationMs);
    const occurrence = {
      id: `${occSessionId}:${asString(turn?.id) || `turn-${turnIndex + 1}`}:${toolId}:${seq}`,
      sessionId: occSessionId,
      sessionTitle: occSessionTitle,
      turnId: asString(turn?.id) || `turn-${turnIndex + 1}`,
      turnAt: at,
      userText: clampText(turn?.userText, 200),
      toolId,
      toolName: asString(block.name) || "tool",
      toolKind: asString(block.toolKind),
      title,
      at,
      order: seq,
      turnIndex,
      kind,
      status,
      changeSummary,
      evidence,
      ...(path ? { path } : {}),
      ...(command ? { command } : {}),
      ...(lines ? { linesAdded: lines.added, linesRemoved: lines.removed } : {}),
      ...(diff ? { diff } : {}),
      ...(output !== undefined ? { output } : {}),
      ...(outputTruncated ? { outputTruncated: true } : {}),
      ...(resultSummary ? { resultSummary } : {}),
      ...(memoryContent ? { memoryContent } : {}),
      ...(memoryContentTruncated ? { memoryContentTruncated: true } : {}),
      durationMs: asFiniteNumber(block.durationMs),
      ...(turnDuration !== null ? { turnDurationMs: turnDuration } : {}),
      ...(hasTurnTokens ? { turnTokens: turnTokensValue } : {}),
    };
    if (kind === "rule" || kind === "rule_change") {
      const review = lookupRuleReview(ruleReviews, occurrence.id);
      const reviewDecision = asString(review?.decision);
      const reviewedStatus = ruleReviewStatus(reviewDecision);
      if (review && reviewedStatus) {
        occurrence.status = reviewedStatus;
        occurrence.review = {
          occurrenceId: occurrence.id,
          decision: reviewDecision,
          actor: asString(review.actor),
          at: asString(review.at),
          ...(asString(review.note) ? { note: clampText(review.note, 500) } : {}),
        };
      }
    }
    seq += 1;
    outcome.occurrences.push(occurrence);
  };

  turns.forEach((turn, turnIndex) => {
    if (!turn || typeof turn !== "object") return;
    const usage = turnUsage(turn);
    if (usage.input !== null) resource.tokens.input = (resource.tokens.input ?? 0) + usage.input;
    if (usage.output !== null) resource.tokens.output = (resource.tokens.output ?? 0) + usage.output;
    if (usage.total !== null) resource.tokens.total = (resource.tokens.total ?? 0) + usage.total;
    const duration = asFiniteNumber(turn.durationMs);
    if (duration !== null) resource.durationMs = (resource.durationMs ?? 0) + duration;
    const blocks = Array.isArray(turn.blocks) ? turn.blocks : [];
    for (const block of blocks) {
      if (!block || block.kind !== "toolTrail") continue;
      resource.toolCallCount += 1;
      const raw = asString(block.rawInputText);
      const diffs = Array.isArray(block.diffs) ? block.diffs.filter((d) => d && asString(d.path)) : [];
      const writeLike = diffs.length > 0 || isWriteLikeTool(block);
      const paths = [];
      if (writeLike) {
        for (const diff of diffs) {
          const normalized = normalizePath(diff.path, cwd);
          if (normalized && !paths.includes(normalized)) paths.push(normalized);
        }
        for (const rawPath of extractRawPaths(raw, cwd)) {
          if (!paths.includes(rawPath)) paths.push(rawPath);
        }
      }
      const resultText = `${asString(block.resultSummary)} ${asString(block.resultFull).slice(0, 500)}`;
      const command = extractCommand(raw, block.argsSummary);

      if (paths.length > 0) {
        for (const filePath of paths) {
          const diff = diffs.find((item) => normalizePath(item.path, cwd) === filePath);
          const isNew = diff ? asString(diff.oldText) === "" && asString(diff.newText) !== "" : block.toolKind === "create";
          let kind = classifyPath(filePath, { isNew });
          if (kind !== "dashboard" && kind !== "rule" && kind !== "rule_change" && isMemoryTool(block)) {
            kind = "memory";
          } else if (kind !== "rule" && kind !== "rule_change" && kind !== "memory" && isDashboardTool(block)) {
            kind = "dashboard";
          }
          const lines = diff ? diffStats(diff.oldText, diff.newText) : null;
          const diffPreview = diff ? buildDiffPreview(filePath, diff.oldText, diff.newText) : null;
          const memory =
            kind === "memory"
              ? extractMemoryContent({ rawInputText: raw, argsSummary: block.argsSummary, diff })
              : null;
          const heading = diff && (kind === "document" || kind === "dashboard") ? firstHeading(diff.newText) : "";
          const title =
            kind === "rule" || kind === "rule_change" || kind === "memory"
              ? `${kindLabel(kind)}：${heading || basename(filePath)}`
              : heading || basename(filePath);
          const summary = lines
            ? `${kindLabel(kind)} ${filePath} · +${lines.added} -${lines.removed} 行`
            : `${kindLabel(kind)} ${filePath} · ${clampText(block.name || block.resultSummary, 60)}`;
          const evidence = lines
            ? `diff +${lines.added} -${lines.removed} 行${resultText.trim() ? ` · ${clampText(block.resultSummary, 100)}` : ""}`
            : clampText(block.resultSummary || raw || block.name, 220);
          addOccurrence({
            sessionId,
            sessionTitle,
            turn,
            turnIndex,
            block,
            kind,
            artifactKey: filePath,
            title,
            path: filePath,
            changeSummary: summary,
            evidence,
            status: statusForKind(kind, block.status, resultText),
            lines,
            diff: diffPreview,
            memoryContent: memory?.text ?? "",
            memoryContentTruncated: memory?.truncated ?? false,
          });
        }
        continue;
      }

      if (isVerificationBlock(block, paths)) {
        const status = statusForKind("verification", block.status, resultText);
        const label = command || asString(block.name) || "验证";
        const title = `验证：${clampText(label, 90)}`;
        const recordedOutput = asString(block.resultFull).trim() ? asString(block.resultFull) : asString(block.resultSummary);
        const output = recordedOutput ? clampMultiline(recordedOutput, MAX_VERIFY_OUTPUT_CHARS) : null;
        addOccurrence({
          sessionId,
          sessionTitle,
          turn,
          turnIndex,
          block,
          kind: "verification",
          artifactKey: `verify:${slug(label)}`,
          title,
          command: label,
          changeSummary: `${status === "verified" ? "验证通过" : status === "failed" ? "验证失败" : "已记录验证"} · ${clampText(label, 90)}`,
          evidence: clampText(`${label}${resultText.trim() ? ` → ${block.resultSummary || block.resultFull}` : ""}`, 320),
          status,
          output: output ? output.text : "",
          outputTruncated: output?.truncated ?? false,
          resultSummary: clampText(block.resultSummary, 300),
        });
        continue;
      }

      if (isMemoryTool(block)) {
        const label = clampText(asString(block.argsSummary) || raw || asString(block.name) || "记忆写入", 120);
        const memory = extractMemoryContent({ rawInputText: raw, argsSummary: block.argsSummary, diff: null });
        addOccurrence({
          sessionId,
          sessionTitle,
          turn,
          turnIndex,
          block,
          kind: "memory",
          artifactKey: `memory:${slug(label)}`,
          title: `记忆：${clampText(label, 70)}`,
          changeSummary: `写入记忆 · ${label}`,
          evidence: clampText(block.resultSummary || block.name || label, 240),
          status: "recorded",
          memoryContent: memory?.text ?? "",
          memoryContentTruncated: memory?.truncated ?? false,
        });
        continue;
      }

      if (isDashboardTool(block)) {
        const label = clampText(asString(block.argsSummary) || raw || asString(block.name) || "看板产出", 120);
        addOccurrence({
          sessionId,
          sessionTitle,
          turn,
          turnIndex,
          block,
          kind: "dashboard",
          artifactKey: `dashboard:${slug(label)}`,
          title: `看板：${clampText(label, 70)}`,
          changeSummary: `看板产出 · ${label}`,
          evidence: clampText(block.resultSummary || block.name || label, 240),
          status: "produced",
        });
      }
    }
  });

  const contextCost = safeRecord.contextUsage?.cost;
  if (contextCost && typeof contextCost === "object" && asFiniteNumber(contextCost.amount) !== null) {
    resource.cost = {
      amount: asFiniteNumber(contextCost.amount),
      currency: asString(contextCost.currency) || "USD",
    };
  }

  const outcomes = [...byKey.values()].map(({ artifactKey, occurrences }) => {
    occurrences.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) || b.order - a.order);
    const latest = occurrences[0];
    const first = occurrences[occurrences.length - 1];
    const kind = latest.kind;
    return {
      id: `${kind}:${artifactKey}`,
      kind,
      artifactKey,
      title: latest.title || (latest.path ? basename(latest.path) : artifactKey),
      ...(latest.path ? { path: latest.path } : {}),
      ...(latest.diff ? { diff: latest.diff } : {}),
      ...(latest.review ? { review: latest.review } : {}),
      ...(latest.memoryContent ? { memoryContent: latest.memoryContent } : {}),
      ...(latest.memoryContentTruncated ? { memoryContentTruncated: true } : {}),
      summary: latest.changeSummary,
      status: latest.status,
      latestAt: latest.at,
      firstAt: first.at,
      occurrences,
      cost: aggregateOutcomeCost(occurrences),
    };
  });
  outcomes.sort((a, b) => (Date.parse(b.latestAt) || 0) - (Date.parse(a.latestAt) || 0));

  return { scope: "session", sessionId, cwd, outcomes, resource, generatedAt };
}

/**
 * Aggregate outcomes for a workspace across recent sessions sharing the same
 * cwd. Records are sorted by updatedAt desc and capped at `limit` sessions.
 */
export function projectWorkspaceOutcomes(records, { cwd = null, limit = 20, generatedAt = new Date().toISOString(), ruleReviews = {} } = {}) {
  const all = Array.isArray(records) ? records.filter((r) => r && typeof r === "object") : [];
  const normalizedCwd = cwd ? normalizePath(cwd, "") : "";
  const filtered = normalizedCwd
    ? all.filter((record) => normalizePath(record.cwd, "") === normalizedCwd)
    : all;
  const sorted = [...filtered].sort((a, b) => {
    const ta = Date.parse(asString(b.updatedAt)) || 0;
    const tb = Date.parse(asString(a.updatedAt)) || 0;
    return ta - tb;
  });
  const capped = Math.max(1, Math.min(100, Number.isFinite(limit) ? Math.floor(limit) : 20));
  const picked = sorted.slice(0, capped);
  const merged = new Map();
  const resource = {
    turnCount: 0,
    toolCallCount: 0,
    durationMs: null,
    tokens: { input: null, output: null, total: null },
    cost: null,
    costs: [],
    sessionCount: picked.length,
  };
  const costTotals = new Map();
  for (const record of picked) {
    const projected = projectSessionOutcomes(record, { generatedAt, ruleReviews });
    resource.turnCount += projected.resource.turnCount;
    resource.toolCallCount += projected.resource.toolCallCount;
    if (projected.resource.durationMs !== null) {
      resource.durationMs = (resource.durationMs ?? 0) + projected.resource.durationMs;
    }
    for (const field of ["input", "output", "total"]) {
      if (projected.resource.tokens[field] !== null) {
        resource.tokens[field] = (resource.tokens[field] ?? 0) + projected.resource.tokens[field];
      }
    }
    if (projected.resource.cost) {
      const currency = asString(projected.resource.cost.currency) || "USD";
      const amount = asFiniteNumber(projected.resource.cost.amount);
      if (amount !== null) {
        const sum = (costTotals.get(currency) ?? 0) + amount;
        costTotals.set(currency, Math.round(sum * 1e6) / 1e6);
      }
    }
    for (const outcome of projected.outcomes) {
      let existing = merged.get(outcome.artifactKey);
      if (!existing) {
        existing = { ...outcome, occurrences: [...outcome.occurrences] };
        merged.set(outcome.artifactKey, existing);
      } else {
        existing.occurrences.push(...outcome.occurrences);
      }
    }
  }
  resource.costs = [...costTotals.entries()]
    .map(([currency, amount]) => ({ amount, currency }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
  resource.cost = resource.costs.length === 1 ? { ...resource.costs[0] } : null;
  const outcomes = [...merged.values()].map((outcome) => {
    outcome.occurrences.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) || b.order - a.order);
    const latest = outcome.occurrences[0];
    const first = outcome.occurrences[outcome.occurrences.length - 1];
    const mergedOutcome = {
      ...outcome,
      id: `${latest.kind}:${outcome.artifactKey}`,
      kind: latest.kind,
      title: latest.title || (latest.path ? basename(latest.path) : outcome.artifactKey),
      status: latest.status,
      summary: latest.changeSummary,
      latestAt: latest.at,
      firstAt: first.at,
      cost: aggregateOutcomeCost(outcome.occurrences),
    };
    if (latest.path) mergedOutcome.path = latest.path;
    else delete mergedOutcome.path;
    if (latest.diff) mergedOutcome.diff = latest.diff;
    else delete mergedOutcome.diff;
    if (latest.review) mergedOutcome.review = latest.review;
    else delete mergedOutcome.review;
    if (latest.memoryContent) mergedOutcome.memoryContent = latest.memoryContent;
    else delete mergedOutcome.memoryContent;
    if (latest.memoryContentTruncated) mergedOutcome.memoryContentTruncated = true;
    else delete mergedOutcome.memoryContentTruncated;
    return mergedOutcome;
  });
  outcomes.sort((a, b) => (Date.parse(b.latestAt) || 0) - (Date.parse(a.latestAt) || 0));
  return {
    scope: "workspace",
    sessionId: null,
    cwd: normalizedCwd ? (all.find((r) => normalizePath(r.cwd, "") === normalizedCwd)?.cwd ?? cwd) : (picked[0]?.cwd ?? null),
    sessionIds: picked.map((record) => record.id),
    outcomes,
    resource,
    generatedAt,
  };
}

/**
 * Annotate path-backed outcomes with a freshness check against the real
 * workspace files. `probe(relPath)` returns { exists, mtimeMs?, text? }.
 */
export function annotateOutcomeFreshness(projection, probe, checkedAt = new Date().toISOString()) {
  if (!projection || !Array.isArray(projection.outcomes) || typeof probe !== "function") return projection;
  const outcomes = projection.outcomes.map((outcome) => {
    if (!outcome || !outcome.path) return outcome;
    const latest = outcome.occurrences?.[0];
    let probed;
    try {
      probed = probe(outcome.path, outcome);
    } catch {
      probed = { exists: false };
    }
    if (!probed || probed.exists !== true) {
      return { ...outcome, freshness: { state: "missing", checkedAt } };
    }
    const mtimeMs = asFiniteNumber(probed.mtimeMs);
    const latestAtMs = Date.parse(asString(latest?.at));
    const latestDiff = latest?.diff;
    const hasCompleteDiff = Boolean(
      latestDiff && !latestDiff.truncated && typeof latestDiff.newText === "string",
    );
    const text = typeof probed.text === "string" ? probed.text : null;
    let state = "ok";
    let reason;
    if (hasCompleteDiff && text !== null) {
      if (text !== latestDiff.newText) {
        state = "modified";
        reason = "文件内容与最近记录不一致";
      }
    } else if (mtimeMs !== null && Number.isFinite(latestAtMs) && mtimeMs > latestAtMs + 2000) {
      state = "modified";
      reason = "文件在最近记录之后被修改";
    }
    return {
      ...outcome,
      freshness: {
        state,
        checkedAt,
        ...(reason ? { reason } : {}),
        ...(mtimeMs !== null ? { fileMtimeMs: mtimeMs } : {}),
      },
    };
  });
  return { ...projection, outcomes };
}

/** Human-readable labels for consumers that need a one-line legend. */
export function outcomeKindLabel(kind) {
  return kindLabel(kind);
}