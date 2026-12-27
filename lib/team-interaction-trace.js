// ── 团队交互轨迹（team-builder us-tb-interaction-trace-store）──────────────
//
// 关键对话与智能体交互（消息 / 工具调用 / 结果 / 判定）的结构化留存：
//   · 一条记录 = 一个回合的完整交互事实，schema 固定为
//     `session / member / role / messages / tool_calls / results / verdict /
//      timestamps / source`，缺省值写显式 null / []，绝不省略字段。
//   · 可按 session 或时间范围查询回放（按开始时间升序）。
//   · 导出为 JSONL（每行一条，带记录 id 与原会话 session 可回溯）。
//   · 导出前按规则处理：保留期外记录排除；应脱敏字段替换为 [REDACTED]。
//   · 导出权限：团队所有者放行；其他主体须以团队成员身份命中 RBAC
//     `read` + `interaction_trace`（复用 lib/team-rbac.js 唯一裁决点）。
//
// 本模块是纯函数（无 DB / 无 env 读取），DB 与路由在
// server/team-interaction-trace.js、server/routes/fleets-db.js、routes/fleets.js。

import { evaluateTeamMemberCall } from "./team-rbac.js";

export const INTERACTION_TRACE_SCHEMA = "team-interaction-trace/v1";
export const INTERACTION_TRACE_EXPORT_RESOURCE = "interaction_trace";
export const INTERACTION_TRACE_EXPORT_ACTION = "read";
export const INTERACTION_TRACE_REDACTED = "[REDACTED]";
export const DEFAULT_INTERACTION_TRACE_RETENTION_DAYS = 90;
export const INTERACTION_TRACE_RETENTION_ENV = "INTERACTION_TRACE_RETENTION_DAYS";
const DAY_MS = 24 * 60 * 60 * 1000;

/** A1 要求字段齐全：这些键必须显式出现（值可为 null / []，键不能缺）。 */
export const INTERACTION_TRACE_REQUIRED_FIELDS = Object.freeze([
  "session",
  "member",
  "role",
  "messages",
  "tool_calls",
  "results",
  "verdict",
  "timestamps",
  "source",
]);

const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === "string" && v.trim().length > 0;

export function newInteractionTraceId(now = Date.now()) {
  return `itr_${now}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 时间输入（ms / 数字字符串 / ISO）→ 毫秒；非法返回 null。 */
export function parseTraceTimestampMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const raw = value.trim();
    if (!raw) return null;
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    }
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toIso(ms) {
  return new Date(ms).toISOString();
}

function normalizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.map((m, index) => {
    if (typeof m === "string") {
      return { role: index === 0 ? "user" : "assistant", content: m, at: null };
    }
    if (!isPlainObject(m)) {
      return { role: index === 0 ? "user" : "assistant", content: String(m ?? ""), at: null };
    }
    const role = typeof m.role === "string" && m.role.trim() ? m.role.trim() : index === 0 ? "user" : "assistant";
    const rawContent = m.content !== undefined ? m.content : m.text;
    const content =
      typeof rawContent === "string"
        ? rawContent
        : rawContent === undefined || rawContent === null
          ? ""
          : JSON.stringify(rawContent);
    const atMs = parseTraceTimestampMs(m.at);
    return { ...m, role, content, ...(atMs !== null ? { at: toIso(atMs) } : { at: null }) };
  });
}

function normalizeToolCalls(toolCalls) {
  const list = Array.isArray(toolCalls) ? toolCalls : [];
  return list.map((call, index) => {
    if (!isPlainObject(call)) {
      return { id: `call_${index + 1}`, name: "unknown", args: call ?? null, at: null };
    }
    const id = isNonEmptyString(call.id) ? call.id : isNonEmptyString(call.callId) ? call.callId : `call_${index + 1}`;
    const name = isNonEmptyString(call.name) ? call.name : isNonEmptyString(call.tool) ? call.tool : "unknown";
    const args = call.args !== undefined ? call.args : call.arguments !== undefined ? call.arguments : null;
    const atMs = parseTraceTimestampMs(call.at);
    return { ...call, id, name, args, ...(atMs !== null ? { at: toIso(atMs) } : {}) };
  });
}

function normalizeResults(results) {
  const list = Array.isArray(results) ? results : [];
  return list.map((result, index) => {
    if (!isPlainObject(result)) {
      return { callId: `call_${index + 1}`, name: null, result: result ?? null, at: null };
    }
    const callId = isNonEmptyString(result.callId)
      ? result.callId
      : isNonEmptyString(result.id)
        ? result.id
        : `call_${index + 1}`;
    const name = isNonEmptyString(result.name) ? result.name : null;
    const value = result.result !== undefined ? result.result : result.resultText !== undefined ? result.resultText : null;
    const atMs = parseTraceTimestampMs(result.at);
    const out = { ...result, callId, name, result: value, at: atMs !== null ? toIso(atMs) : null };
    if (result.pending === true) out.pending = true;
    return out;
  });
}

/**
 * 组装一条结构化的交互轨迹记录（纯函数）。所有必填键显式落出；
 * timestamps 同时给 ISO 与毫秒，便于区间查询。
 */
export function buildInteractionTraceRecord({
  id = null,
  fleetId = null,
  session = null,
  sessionId = null,
  member = null,
  memberId = null,
  role = null,
  messages = [],
  toolCalls = null,
  tool_calls = null,
  results = [],
  verdict = null,
  verdictDetail = null,
  timestamps = null,
  startedAt = null,
  endedAt = null,
  createdAt = null,
  source = null,
  captureSource = null,
  turnId = null,
  redactFields = null,
  now = Date.now(),
} = {}) {
  const createdMs =
    parseTraceTimestampMs(createdAt) ?? parseTraceTimestampMs(timestamps?.createdAt) ?? parseTraceTimestampMs(now) ?? Date.now();
  const startedMs =
    parseTraceTimestampMs(timestamps?.startedAt) ??
    parseTraceTimestampMs(timestamps?.startedAtMs) ??
    parseTraceTimestampMs(startedAt) ??
    createdMs;
  const endedMs =
    parseTraceTimestampMs(timestamps?.endedAt) ??
    parseTraceTimestampMs(timestamps?.endedAtMs) ??
    parseTraceTimestampMs(endedAt) ??
    startedMs;
  const resolvedSession = session ?? sessionId ?? null;
  const resolvedMember = member ?? memberId ?? null;
  const rawRedact = redactFields ?? timestamps?.redactFields ?? [];
  const redactions = Array.isArray(rawRedact)
    ? [...new Set(rawRedact.filter((f) => typeof f === "string" && f.trim()).map((f) => f.trim()))]
    : [];
  const calls = toolCalls ?? tool_calls ?? [];
  return {
    schema: INTERACTION_TRACE_SCHEMA,
    id: id ?? newInteractionTraceId(createdMs),
    fleetId,
    session: resolvedSession,
    sessionId: resolvedSession,
    member: resolvedMember,
    memberId: resolvedMember,
    role: isNonEmptyString(role) ? role.trim() : "member",
    messages: normalizeMessages(messages),
    tool_calls: normalizeToolCalls(calls),
    results: normalizeResults(results),
    verdict: isNonEmptyString(verdict) ? verdict.trim() : "unknown",
    verdictDetail: verdictDetail ?? null,
    timestamps: {
      startedAt: toIso(startedMs),
      endedAt: toIso(endedMs),
      createdAt: toIso(createdMs),
      startedAtMs: startedMs,
      endedAtMs: endedMs,
      createdAtMs: createdMs,
    },
    source: isNonEmptyString(source) ? source.trim() : "api",
    captureSource: captureSource ?? null,
    turnId: turnId ?? null,
    redactFields: redactions,
  };
}

/** 校验一条轨迹记录（点名缺失/非法字段，不静默通过）。 */
export function validateInteractionTraceRecord(record) {
  const errors = [];
  const push = (field, error) => errors.push({ field, path: field, error });
  if (!isPlainObject(record)) {
    return { ok: false, errors: [{ field: "$", path: "$", error: "record must be an object" }] };
  }
  if (record.schema !== INTERACTION_TRACE_SCHEMA) {
    push("schema", `field 'schema' must be '${INTERACTION_TRACE_SCHEMA}'`);
  }
  if (!isNonEmptyString(record.id)) push("id", "missing required field 'id'");
  if (!isNonEmptyString(record.session)) push("session", "missing required field 'session'");
  if (!isNonEmptyString(record.member)) push("member", "missing required field 'member'");
  if (!isNonEmptyString(record.role)) push("role", "missing required field 'role'");
  if (!Array.isArray(record.messages)) push("messages", "field 'messages' must be an array");
  if (!Array.isArray(record.tool_calls)) push("tool_calls", "field 'tool_calls' must be an array");
  if (!Array.isArray(record.results)) push("results", "field 'results' must be an array");
  if (!isNonEmptyString(record.verdict)) push("verdict", "missing required field 'verdict'");
  if (!isNonEmptyString(record.source)) push("source", "missing required field 'source'");
  if (!isPlainObject(record.timestamps)) {
    push("timestamps", "missing required field 'timestamps'");
  } else {
    for (const key of ["startedAt", "endedAt", "createdAt"]) {
      if (!isNonEmptyString(record.timestamps[key]) || !Number.isFinite(Date.parse(record.timestamps[key]))) {
        push(`timestamps.${key}`, `field 'timestamps.${key}' must be a valid timestamp`);
      }
    }
  }
  for (const field of INTERACTION_TRACE_REQUIRED_FIELDS) {
    if (!Object.hasOwn(record, field) && !errors.some((e) => e.field === field)) {
      push(field, `missing required field '${field}'`);
    }
  }
  return { ok: errors.length === 0, errors };
}

/** 显式 POST 输入的形态校验（数组/对象类型错误点名，不静默转换）。 */
export function validateInteractionTraceInput(body) {
  const errors = [];
  if (!isPlainObject(body)) return { ok: false, errors: [{ field: "$", error: "request body must be an object" }] };
  const session = body.session ?? body.sessionId;
  if (!isNonEmptyString(session)) errors.push({ field: "session", error: "session is required" });
  if (body.messages !== undefined && !Array.isArray(body.messages)) {
    errors.push({ field: "messages", error: "messages must be an array" });
  }
  const calls = body.tool_calls ?? body.toolCalls;
  if (calls !== undefined && !Array.isArray(calls)) {
    errors.push({ field: "tool_calls", error: "tool_calls must be an array" });
  }
  if (body.results !== undefined && !Array.isArray(body.results)) {
    errors.push({ field: "results", error: "results must be an array" });
  }
  if (body.timestamps !== undefined && !isPlainObject(body.timestamps)) {
    errors.push({ field: "timestamps", error: "timestamps must be an object" });
  }
  const redact = body.redactFields ?? body.redact_fields;
  if (redact !== undefined && !Array.isArray(redact)) {
    errors.push({ field: "redactFields", error: "redactFields must be an array" });
  }
  return { ok: errors.length === 0, errors };
}

/** 从回合结算事实映射为一条交互轨迹记录（A1 的自动留存路径）。 */
export function interactionTraceFromTurn({
  id = null,
  fleetId = null,
  fleet = null,
  member = null,
  post = null,
  job = null,
  request = null,
  outcome = null,
  shaped = null,
  event = null,
  startedAt = null,
  endedAt = null,
  now = Date.now(),
} = {}) {
  const startedMs =
    parseTraceTimestampMs(startedAt) ??
    parseTraceTimestampMs(event?.startedAt) ??
    parseTraceTimestampMs(now) ??
    Date.now();
  const endedMs =
    parseTraceTimestampMs(endedAt) ?? parseTraceTimestampMs(event?.endedAt) ?? parseTraceTimestampMs(startedMs) ?? startedMs;
  const session =
    job?.sessionId ?? event?.sessionId ?? (event?.turnId ? `turn:${event.turnId}` : null) ?? (event?.id ? `turn:${event.id}` : null);
  const memberId = post?.memberId ?? member?.id ?? null;
  const role = member?.title ?? member?.ref ?? memberId ?? "member";

  const messages = [];
  const brief = request?.brief ?? job?.prompt ?? null;
  if (isNonEmptyString(brief)) {
    messages.push({ role: "user", content: brief, at: toIso(startedMs) });
  }
  if (isNonEmptyString(outcome?.text)) {
    messages.push({ role: "assistant", content: outcome.text, at: toIso(endedMs) });
  }

  const blocks = Array.isArray(outcome?.toolBlocks)
    ? outcome.toolBlocks
    : Array.isArray(outcome?.toolCalls)
      ? outcome.toolCalls
      : Array.isArray(outcome?.tool_calls)
        ? outcome.tool_calls
        : [];
  const toolCalls = [];
  const results = [];
  blocks.forEach((block, index) => {
    if (!isPlainObject(block)) return;
    if (block.kind && block.kind !== "tool" && !block.name) return;
    const callId = isNonEmptyString(block.id) ? block.id : isNonEmptyString(block.callId) ? block.callId : `call_${index + 1}`;
    const name = isNonEmptyString(block.name) ? block.name : isNonEmptyString(block.tool) ? block.tool : "unknown";
    const args = block.args !== undefined ? block.args : block.arguments !== undefined ? block.arguments : null;
    const atMs = parseTraceTimestampMs(block.at);
    toolCalls.push({ id: callId, name, args, at: atMs !== null ? toIso(atMs) : null });
    const hasResult = block.result !== undefined || block.resultText !== undefined;
    const resultAtMs = parseTraceTimestampMs(block.resultAt);
    results.push({
      callId,
      name,
      result: block.result !== undefined ? block.result : block.resultText !== undefined ? block.resultText : null,
      at: resultAtMs !== null ? toIso(resultAtMs) : null,
      pending: !hasResult,
    });
  });

  const verdict = shaped?.status ?? event?.status ?? (outcome?.ok === true ? "ok" : "failed");
  const verdictDetail = {
    status: verdict,
    errorKind: shaped?.errorKind ?? event?.errorKind ?? null,
    error: shaped?.error ?? event?.error ?? null,
    detail: shaped?.detail ?? null,
  };

  return buildInteractionTraceRecord({
    id,
    fleetId: fleetId ?? fleet?.id ?? post?.fleetId ?? null,
    session,
    member: memberId,
    role,
    messages,
    toolCalls,
    results,
    verdict,
    verdictDetail,
    startedAt: startedMs,
    endedAt: endedMs,
    createdAt: now,
    source: request?.source ?? event?.source ?? "manual",
    captureSource: "turn_event",
    turnId: event?.turnId ?? null,
    now,
  });
}

/** 解析从 query/body 传入的过滤条件（session / 时间范围 / member / verdict / source / limit）。 */
export function parseInteractionTraceFilters(input = {}) {
  const errors = [];
  const rawSession = input.session ?? input.sessionId;
  let session = null;
  if (rawSession !== undefined && rawSession !== null && rawSession !== "") {
    if (typeof rawSession !== "string") errors.push("session must be a string");
    else session = rawSession.trim();
  }
  const rawMember = input.member ?? input.memberId;
  let member = null;
  if (rawMember !== undefined && rawMember !== null && rawMember !== "") {
    if (typeof rawMember !== "string") errors.push("member must be a string");
    else member = rawMember.trim();
  }
  const parseBound = (value, name, { endOfDay = false } = {}) => {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
      const base = Date.parse(`${value.trim()}T00:00:00.000Z`);
      if (!Number.isFinite(base)) {
        errors.push(`${name} is not a valid timestamp`);
        return null;
      }
      return endOfDay ? base + DAY_MS - 1 : base;
    }
    const ms = parseTraceTimestampMs(value);
    if (ms === null) {
      errors.push(`${name} is not a valid timestamp`);
      return null;
    }
    return ms;
  };
  const from = parseBound(input.from, "from");
  const to = parseBound(input.to, "to", { endOfDay: true });
  if (from !== null && to !== null && from > to) errors.push("from must be <= to");
  let verdict = null;
  if (input.verdict !== undefined && input.verdict !== null && input.verdict !== "") {
    if (typeof input.verdict !== "string") errors.push("verdict must be a string");
    else verdict = input.verdict.trim();
  }
  let source = null;
  if (input.source !== undefined && input.source !== null && input.source !== "") {
    if (typeof input.source !== "string") errors.push("source must be a string");
    else source = input.source.trim();
  }
  let limit = 1000;
  if (input.limit !== undefined && input.limit !== null && input.limit !== "") {
    const n = Number(input.limit);
    if (!Number.isInteger(n) || n <= 0) errors.push("limit must be a positive integer");
    else limit = Math.min(n, 10000);
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, filters: { session, member, from, to, verdict, source, limit } };
}

export function resolveInteractionTraceRetentionDays(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_INTERACTION_TRACE_RETENTION_DAYS;
}

export function interactionTraceRetentionCutoff({ now = Date.now(), retentionDays = DEFAULT_INTERACTION_TRACE_RETENTION_DAYS } = {}) {
  const days = resolveInteractionTraceRetentionDays(retentionDays);
  return now - days * DAY_MS;
}

/** 保留期外判定：以回合结束时间（缺省 createdAt）为基准。 */
export function isInteractionTraceExpired(record, { now = Date.now(), retentionDays = DEFAULT_INTERACTION_TRACE_RETENTION_DAYS } = {}) {
  const ts = record?.timestamps ?? {};
  const endedMs =
    parseTraceTimestampMs(ts.endedAtMs) ??
    parseTraceTimestampMs(ts.endedAt) ??
    parseTraceTimestampMs(ts.createdAtMs) ??
    parseTraceTimestampMs(ts.createdAt);
  if (endedMs === null) return false;
  return endedMs < interactionTraceRetentionCutoff({ now, retentionDays });
}

/** 纯过滤：按会话/时间范围/成员/判定/来源筛选，并默认排除保留期外记录。 */
export function filterInteractionTraces(records, options = {}) {
  const {
    session = null,
    member = null,
    from = null,
    to = null,
    verdict = null,
    source = null,
    limit = null,
    now = Date.now(),
    retentionDays = DEFAULT_INTERACTION_TRACE_RETENTION_DAYS,
    includeExpired = false,
  } = options;
  const list = Array.isArray(records) ? records : [];
  const filtered = list.filter((record) => {
    if (!record || typeof record !== "object") return false;
    if (session && record.session !== session && record.sessionId !== session) return false;
    if (member && record.member !== member && record.memberId !== member) return false;
    if (verdict && record.verdict !== verdict) return false;
    if (source && record.source !== source) return false;
    const startMs = parseTraceTimestampMs(record.timestamps?.startedAtMs ?? record.timestamps?.startedAt);
    if (from !== null && from !== undefined && (startMs === null || startMs < from)) return false;
    if (to !== null && to !== undefined && (startMs === null || startMs > to)) return false;
    if (!includeExpired && isInteractionTraceExpired(record, { now, retentionDays })) return false;
    return true;
  });
  filtered.sort((a, b) => {
    const sa = parseTraceTimestampMs(a.timestamps?.startedAtMs ?? a.timestamps?.startedAt) ?? 0;
    const sb = parseTraceTimestampMs(b.timestamps?.startedAtMs ?? b.timestamps?.startedAt) ?? 0;
    if (sa !== sb) return sa - sb;
    const ca = parseTraceTimestampMs(a.timestamps?.createdAtMs ?? a.timestamps?.createdAt) ?? 0;
    const cb = parseTraceTimestampMs(b.timestamps?.createdAtMs ?? b.timestamps?.createdAt) ?? 0;
    if (ca !== cb) return ca - cb;
    return String(a.id ?? "").localeCompare(String(b.id ?? ""));
  });
  if (Number.isInteger(limit) && limit > 0) return filtered.slice(0, limit);
  return filtered;
}

// ── 脱敏 ────────────────────────────────────────────────────────────────────
const SENSITIVE_KEY_ENDINGS = [
  "password",
  "passwd",
  "pwd",
  "secret",
  "token",
  "apikey",
  "authorization",
  "cookie",
  "credential",
  "credentials",
  "privatekey",
];
const SENSITIVE_KEY_EXACT = new Set(["auth", "passphrase"]);

function isSensitiveKey(key) {
  const normalized = String(key ?? "")
    .replace(/[_\-\s]/g, "")
    .toLowerCase();
  if (!normalized) return false;
  if (SENSITIVE_KEY_EXACT.has(normalized)) return true;
  return SENSITIVE_KEY_ENDINGS.some((ending) => normalized === ending || normalized.endsWith(ending));
}

function isArrayIndexSegment(segment) {
  return /^\d+$/.test(String(segment));
}

function parseRedactPattern(pattern) {
  const replaced = String(pattern)
    .replace(/\[\s*(\d*)\s*\]/g, (_m, idx) => (idx ? `.${idx}` : ".*"))
    .trim();
  return replaced.split(".").filter(Boolean);
}

function redactPatternMatches(patternSegs, pathSegs) {
  if (!patternSegs.length) return false;
  if (patternSegs.length === 1 && patternSegs[0] !== "*") {
    return pathSegs.includes(patternSegs[0]);
  }
  const match = (pi, si) => {
    if (pi === patternSegs.length) return si === pathSegs.length;
    if (si >= pathSegs.length) return false;
    const p = patternSegs[pi];
    const s = pathSegs[si];
    if (p === "*") {
      return match(pi + 1, si + 1) || (isArrayIndexSegment(s) && match(pi, si + 1));
    }
    // 参数里没写数组下标时（如 tool_calls.args.token），跳过遍历中的数组下标段。
    if (isArrayIndexSegment(s) && p !== s) return match(pi, si + 1);
    if (p === s) return match(pi + 1, si + 1);
    return false;
  };
  return match(0, 0);
}

function formatMaskedPath(pathSegs) {
  let out = "";
  for (const seg of pathSegs) {
    if (isArrayIndexSegment(seg)) out += `[${seg}]`;
    else out += out ? `.${seg}` : seg;
  }
  return out;
}

function maskValue(value, { redactPatterns, pathSegs, maskedFields, seen }) {
  const path = pathSegs;
  if (redactPatterns.some((pattern) => redactPatternMatches(pattern, path))) {
    maskedFields.add(formatMaskedPath(path));
    return INTERACTION_TRACE_REDACTED;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) =>
      maskValue(item, { redactPatterns, pathSegs: [...path, String(index)], maskedFields, seen }),
    );
  }
  if (!isPlainObject(value)) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    const childPath = [...path, key];
    if (isSensitiveKey(key)) {
      maskedFields.add(formatMaskedPath(childPath));
      out[key] = INTERACTION_TRACE_REDACTED;
      continue;
    }
    // 显式标记 sensitive: true 的消息/工具项：载荷字段整体脱敏。
    if (value.sensitive === true && (key === "content" || key === "text" || key === "args" || key === "result")) {
      maskedFields.add(formatMaskedPath(childPath));
      out[key] = INTERACTION_TRACE_REDACTED;
      continue;
    }
    out[key] = maskValue(child, { redactPatterns, pathSegs: childPath, maskedFields, seen });
  }
  return out;
}

/**
 * 导出用副本：深拷贝后按规则脱敏（不修改库中原始记录）。
 * 规则：① record.redactFields 指定的路径；② 常见敏感键名（password/token/apiKey…）；
 * ③ 标记 sensitive:true 的项。脱敏字段列表落在 maskedFields。
 */
export function maskInteractionTraceForExport(record) {
  if (!isPlainObject(record)) return record;
  const clone = JSON.parse(JSON.stringify(record));
  const redactFields = Array.isArray(clone.redactFields) ? clone.redactFields : [];
  const redactPatterns = redactFields.filter((p) => typeof p === "string" && p.trim()).map(parseRedactPattern);
  const maskedFields = new Set();
  const masked = maskValue(clone, { redactPatterns, pathSegs: [], maskedFields, seen: new Set() });
  const fields = [...maskedFields].sort();
  masked.maskedFields = fields;
  masked.redacted = fields.length > 0;
  return masked;
}

/** 导出 JSONL：每行一条记录（带 id 与 session），末尾换行。 */
export function serializeInteractionTraceJsonl(records) {
  const list = Array.isArray(records) ? records : [];
  if (!list.length) return "";
  return `${list.map((record) => JSON.stringify(record)).join("\n")}\n`;
}

/**
 * 导出权限裁决（纯函数）：团队所有者放行；其他主体须命中成员的 RBAC
 * `read` + `interaction_trace`（复用唯一裁决点 evaluateTeamMemberCall）。
 * 返回 { allowed, status, reason, actor, actorKind, memberId, via, decision? }。
 */
export function authorizeInteractionTraceExport({ fleet = null, user = null, member = null } = {}) {
  const email = typeof user?.email === "string" && user.email.trim() ? user.email.trim() : null;
  if (!email) {
    return {
      allowed: false,
      status: 401,
      reason: "authentication_required",
      actor: null,
      actorKind: "anonymous",
      memberId: member?.id ?? null,
      via: "none",
    };
  }
  if (fleet && typeof fleet.ownerEmail === "string" && fleet.ownerEmail === email) {
    return {
      allowed: true,
      status: 200,
      reason: "owner",
      actor: email,
      actorKind: "owner",
      memberId: null,
      via: "owner",
    };
  }
  if (member && fleet && member.fleetId === fleet.id) {
    const principal = {
      kind: "agent",
      id: member.id,
      teamId: fleet.id,
      roleId: member.ref ?? member.id,
      ownerId: fleet.ownerEmail,
    };
    const out = evaluateTeamMemberCall({
      principal,
      memberRbac: member.rbac ?? null,
      action: INTERACTION_TRACE_EXPORT_ACTION,
      resource: INTERACTION_TRACE_EXPORT_RESOURCE,
      channel: "interaction-trace-export",
    });
    if (out.allowed) {
      return {
        allowed: true,
        status: 200,
        reason: "member_rbac_allow",
        actor: member.id,
        actorKind: "member",
        memberId: member.id,
        via: "member_rbac",
        decision: out.record,
      };
    }
    return {
      allowed: false,
      status: 403,
      reason: "member_rbac_denied",
      actor: member.id,
      actorKind: "member",
      memberId: member.id,
      via: "member_rbac",
      decision: out.record,
    };
  }
  return {
    allowed: false,
    status: 403,
    reason: "not_authorized_to_export_interaction_traces",
    actor: email,
    actorKind: "user",
    memberId: null,
    via: "user",
  };
}