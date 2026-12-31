// lib/handoff.js —— tide-role-handoff 1.1：岗位交接的纯构造器（零 IO）。
//
// 三层交接（spec role-handoff）里所有「台账形状 → markdown 节」的逻辑都在这
// 里，runner 只负责把返回值拼进 prompt / 落进 notes/handoff-<taskId>-<ts>.md。
//
// 形状依据（真台账读面）：
//   wave_reviews 行      { reviewer, verdict, reasons[], round, at, taskId }
//                        — lib/wave-ledger.js listReviews
//   task.gate 事件       detail { byRole, verdict, missing[], checks[{id,status,reason}],
//                        evidence { changedFiles[], output, workspace } }
//                        — server/tide-gate.js gateEventDetail
//   task.convergence 事件 detail { round, verdict, reason, declaration, deliverable {files[]} }
//                        — server/tide-dispatch.js 每轮一条
//
// 负例纪律：A/B/D 三节无上下文时返回 null，调用方什么都不加（不把「没交接」
// 写成「交接了空的」）；C 的会话交接文件对任何 settle 都必须存在，所以它总是
// 返回 markdown，空的部分如实写「（无）」。TIDE_HANDOFF=0 时全部返回 null
// （字节等价开关）。
//
// Run: node --test lib/handoff.test.mjs

export const HANDOFF_ENV_FLAG = "TIDE_HANDOFF";

export const REWORK_HEADING = "## 上一轮打回原因";
export const DELIVERY_HEADING = "## 上游交付摘要";
export const SESSION_SECTIONS = Object.freeze(["做了什么", "未决", "下一步", "动过文件"]);

// 每节最多列多少条，防 prompt 膨胀；超出时明说省略了多少。
const MAX_LISTED = 20;

function handoffDisabled() {
  return process.env[HANDOFF_ENV_FLAG] === "0";
}

function latestOf(events, kind) {
  let best = null;
  for (const e of events) {
    if (e?.kind !== kind) continue;
    if (!best || Number(e.at ?? 0) >= Number(best.at ?? 0)) best = e;
  }
  return best;
}

/** gate 事件 detail → 交付文件清单（gateEventDetail 的 evidence.changedFiles）。 */
function changedFilesOf(gateDetail) {
  const files = gateDetail?.evidence?.changedFiles;
  return Array.isArray(files) ? files.filter((f) => typeof f === "string" && f.trim()) : [];
}

/** 一行闸检汇总：id=status，未过的带 reason。 */
function checksSummary(checks) {
  if (!Array.isArray(checks) || checks.length === 0) return null;
  return checks
    .filter((c) => c && typeof c.id === "string")
    .map((c) => `${c.id}=${c.status ?? "?"}${c.status !== "pass" && c.reason ? `（${c.reason}）` : ""}`)
    .join("；");
}

function listOrNone(items, { empty = "（无）" } = {}) {
  if (!items.length) return [empty];
  const shown = items.slice(0, MAX_LISTED).map((x) => `- ${x}`);
  if (items.length > MAX_LISTED) shown.push(`- …另 ${items.length - MAX_LISTED} 条未列`);
  return shown;
}

/**
 * A. 打回原因节：从 `latestReviewFor(taskId)` 那行 wave_reviews → 「上一轮打回
 * 原因」。只有 block 判词才产节；没判词 / pass / 空 reasons → null（重做岗
 * 盲跑的病根在这里，但编不出原因时不能伪造原因）。
 */
export function buildReworkHandoff(reviewRow) {
  if (handoffDisabled()) return null;
  const verdict = reviewRow?.verdict;
  const reasons = Array.isArray(reviewRow?.reasons)
    ? reviewRow.reasons.filter((r) => typeof r === "string" && r.trim())
    : [];
  if (verdict !== "block" || reasons.length === 0) return null;
  const who = [
    reviewRow?.reviewer ? `reviewer=${reviewRow.reviewer}` : null,
    Number.isFinite(Number(reviewRow?.round)) ? `round=${reviewRow.round}` : null,
  ].filter(Boolean).join("，");
  return [
    REWORK_HEADING,
    `- 判词：block${who ? `（${who}）` : ""}`,
    `- reasons（原文，照此逐条核对）：`,
    ...reasons.map((r) => `  - ${r}`),
  ].join("\n");
}

/**
 * B. 交付摘要节：上游实施卡的 task.gate 证据（changedFiles + 四检）与
 * task.convergence 收敛声明 → 「上游交付摘要」。两者都没有 → null。
 */
export function buildDeliverySummary(events = []) {
  if (handoffDisabled()) return null;
  const list = Array.isArray(events) ? events : [];
  const gate = latestOf(list, "task.gate")?.detail ?? null;
  const convergence = list.filter((e) => e?.kind === "task.convergence");
  const lastConv = convergence.length ? convergence[convergence.length - 1]?.detail ?? null : null;
  if (!gate?.verdict && !lastConv?.reason) return null;

  const lines = [DELIVERY_HEADING];
  if (gate) {
    lines.push(`- gate：${gate.verdict ?? "?"}${gate.byRole ? `（byRole=${gate.byRole}）` : ""}`);
    const checks = checksSummary(gate.checks);
    if (checks) lines.push(`- 闸检：${checks}`);
  }
  const files = changedFilesOf(gate);
  if (files.length) {
    const shown = files.slice(0, MAX_LISTED).join(", ");
    lines.push(`- 动过文件（${files.length}）：${shown}${files.length > MAX_LISTED ? " …" : ""}`);
  }
  if (lastConv) {
    lines.push(`- 收敛：${convergence.length} 轮，最终 ${lastConv.reason ?? "?"}`);
  }
  return lines.join("\n");
}

/**
 * C. 会话收尾交接：任一 settle（pass 或 BLOCKED）都产四节 markdown，接续者第一
 * 分钟进入情境。`review` 传入上一轮审核行时，打回原因进「未决」。
 */
export function buildSessionHandoff({ changeId = null, taskId = null, role = null, events = [], review = null, at = null } = {}) {
  if (handoffDisabled()) return null;
  const list = Array.isArray(events) ? events : [];
  const gate = latestOf(list, "task.gate")?.detail ?? null;
  const convergence = list.filter((e) => e?.kind === "task.convergence");
  const lastConv = convergence.length ? convergence[convergence.length - 1]?.detail ?? null : null;

  const did = [];
  if (gate?.verdict) {
    did.push(`- gate 判词：${gate.verdict}${gate.byRole ? `（byRole=${gate.byRole}）` : ""}`);
  }
  if (lastConv?.reason) {
    did.push(`- 收敛：${convergence.length} 轮，最终 ${lastConv.reason}`);
  }
  const files = changedFilesOf(gate);
  const convFiles = Array.isArray(lastConv?.deliverable?.files) ? lastConv.deliverable.files : [];
  const touched = files.length ? files : convFiles.filter((f) => typeof f === "string" && f.trim());
  if (touched.length) did.push(`- 交付文件：${touched.length} 个`);
  if (did.length === 0) did.push("- 台账无可读证据（无 task.gate / task.convergence 事件）");

  const unresolved = [];
  if (gate && gate.verdict && gate.verdict !== "pass") {
    for (const c of Array.isArray(gate.checks) ? gate.checks : []) {
      if (c?.status && c.status !== "pass" && c.id) {
        unresolved.push(`gate:${c.id} = ${c.status}${c.reason ? `（${c.reason}）` : ""}`);
      }
    }
    if (Array.isArray(gate.missing) && gate.missing.length) {
      unresolved.push(`gate missing：${gate.missing.join(", ")}`);
    }
  }
  if (lastConv?.verdict === "not_converged") {
    unresolved.push(`收敛未达成：${lastConv.reason ?? "?"}`);
  }
  if (review?.verdict === "block" && Array.isArray(review.reasons)) {
    for (const r of review.reasons) {
      if (typeof r === "string" && r.trim()) unresolved.push(`打回原因：${r}`);
    }
  }

  const next = unresolved.length
    ? ["- 先解除上面未决项（复跑本卡验收命令与 gate），再交下一岗。"]
    : ["- 无未决项；按 tasks.yaml 的 plan 进入下一岗。"];

  const title = `# 交接：${taskId ?? "(未知任务)"}${changeId ? `（change ${changeId}）` : ""}${role ? `，role ${role}` : ""}`;
  return [
    title,
    ...(at ? [`- at: ${at}`] : []),
    ...["做了什么", "未决", "下一步", "动过文件"].flatMap((name) => {
      const body = name === "做了什么" ? did
        : name === "未决" ? listOrNone(unresolved)
        : name === "下一步" ? next
        : listOrNone(touched);
      return [`## ${name}`, ...body];
    }),
  ].join("\n");
}

/**
 * D. 上游未决：proposal.md 的 `## Open Questions` 节 → 原样正文（含标题行），
 * 到下一个 `## ` 标题为止。无该节或体为空 → null。
 */
export function buildUpstreamOpenQuestions(proposalMarkdown) {
  if (handoffDisabled()) return null;
  const lines = String(proposalMarkdown ?? "").split("\n");
  const start = lines.findIndex((l) => /^##\s+Open Questions\b/.test(l.trim()));
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i].trim())) { end = i; break; }
  }
  const section = lines.slice(start, end).join("\n").trim();
  const body = lines.slice(start + 1, end).join("\n").trim();
  return body ? section : null;
}

/** C 的落盘文件名：`handoff-<taskId>-<ts>.md`（ts = 落盘时刻 epoch ms，与 notes 现有命名同源）。 */
export function handoffFileName(taskId, at = Date.now()) {
  const safe = String(taskId ?? "task").replace(/[^A-Za-z0-9._-]+/g, "_");
  return `handoff-${safe}-${at}.md`;
}
