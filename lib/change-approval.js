// lib/change-approval.js —— change-proposal-review-gate 1.1：审阅门的纯逻辑。
// 读 `.openspec.yaml` 的 approval 键（缺省=approved，存量 change 不冻结）；
// 写回 proposed|approved|changes_requested 三态 + by/at/note；非法状态值拒绝并
// 具名报错。判据：node --test lib/change-approval.test.mjs（acceptance approval-pure）。
import yaml from "js-yaml";

export const CHANGE_APPROVAL_STATUSES = Object.freeze(["proposed", "approved", "changes_requested"]);

// 非 approved 的 change 在派发计划里的具名跳过理由（spec: 不静默）。drive 侧接线在 1.2。
export const CHANGE_APPROVAL_SKIP_REASONS = Object.freeze({
  proposed: "change_awaiting_review",
  changes_requested: "change_changes_requested",
});

export class ChangeApprovalError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = "ChangeApprovalError";
    this.code = code;
  }
}

const isStatus = (s) => CHANGE_APPROVAL_STATUSES.includes(s);

const invalidStatus = (v) =>
  new ChangeApprovalError(
    "change_approval_status_invalid",
    `approval.status=${JSON.stringify(v ?? null)} 不在 ${CHANGE_APPROVAL_STATUSES.join("|")} 里`,
  );

function parseDoc(text) {
  let doc;
  try {
    doc = yaml.load(String(text ?? ""));
  } catch (e) {
    throw new ChangeApprovalError("change_approval_unreadable", `.openspec.yaml 解析失败：${e.message}`);
  }
  if (doc == null) return {};
  if (typeof doc !== "object" || Array.isArray(doc)) {
    throw new ChangeApprovalError("change_approval_unreadable", "顶层不是映射");
  }
  return doc;
}

// js-yaml 默认 schema 会把未加引号的 ISO 时间转成 Date；读回时统一成字符串。
const scalarText = (v) => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));

/**
 * 读 `.openspec.yaml` 文本里的审阅态。缺 `approval` 键 = approved（存量兼容）。
 * `approval` 键存在但形状/状态值不合法时抛具名错误——不静默放行（门不能因写坏而敞开）。
 */
export function readChangeApproval(text) {
  const raw = parseDoc(text).approval;
  if (raw == null) return { status: "approved", by: null, at: null, note: null };
  if (typeof raw === "string") {
    if (!isStatus(raw)) throw invalidStatus(raw);
    return { status: raw, by: null, at: null, note: null };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ChangeApprovalError("change_approval_unreadable", "approval 既不是状态字符串也不是映射");
  }
  if (!isStatus(raw.status)) throw invalidStatus(raw.status);
  return {
    status: raw.status,
    by: scalarText(raw.by),
    at: scalarText(raw.at),
    note: scalarText(raw.note),
  };
}

/** 该审阅态在派发计划里的跳过理由；放行返回 null。 */
export function approvalSkipReason(approval) {
  const status = typeof approval === "string" ? approval : approval?.status ?? "approved";
  return CHANGE_APPROVAL_SKIP_REASONS[status] ?? null;
}

function approvalBlock({ status, by, at, note }) {
  // 全部加引号：at 是 ISO 时间，未引号会被 js-yaml 读成 Date；note 可能含 `:`/`#`。
  const lines = ["approval:", `  status: ${status}`];
  if (by) lines.push(`  by: ${JSON.stringify(by)}`);
  lines.push(`  at: ${JSON.stringify(at)}`);
  if (note) lines.push(`  note: ${JSON.stringify(note)}`);
  return lines;
}

/**
 * 把新的审阅态写回 `.openspec.yaml` 文本：只动顶层 `approval:` 块（缺则追加），
 * 其余键逐字保留（不整文件重排，注释与顺序不动）。纯函数，返回新文本。
 * `at` 缺省取当前时间。
 */
export function writeChangeApproval(text, { status, by = null, at = null, note = null } = {}) {
  if (!isStatus(status)) throw invalidStatus(status);
  const block = approvalBlock({ status, by, at: at ?? new Date().toISOString(), note });
  const src = String(text ?? "");
  const lines = src.split(/\r?\n/);
  const start = lines.findIndex((l) => /^approval\s*:/.test(l));
  if (start === -1) {
    const head = src.replace(/\s+$/, "");
    return `${head ? `${head}\n` : ""}${block.join("\n")}\n`;
  }
  // 块 = 该行 + 其后所有缩进行（含 flow 折行）；空行或顶格行结束块。
  let end = start + 1;
  while (end < lines.length && /^[ \t]/.test(lines[end]) && lines[end].trim() !== "") end++;
  return [...lines.slice(0, start), ...block, ...lines.slice(end)].join("\n");
}
