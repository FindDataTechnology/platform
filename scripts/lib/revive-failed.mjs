// ── revive-failed: a failed card whose failure was the ENVIRONMENT gets one
// more turn; a failed card whose failure was the WORK stays failed ───────────
//
// WHY (2026-12-13 19:2x, user「如果一直有在途呢」追问): `failed` is terminal in
// the ledger but nothing owns it — pool reads ready/queued/offered, rework only
// rescues blocked review/verify rows, first-dispatch only zero-row changes, and
// `tide requeue` explicitly refuses failed. Eight changes sat deadlocked with
// their ONLY non-done row being an environment-failed card: archive-sweep
// ("non-cancelled card not done") can never archive them and no round can ever
// re-run them. Measured shapes:
//   · `facet chat timed out after 1200000ms` (turn deadline — the WORK never ran)
//   · `facet chat exited 1: facet: 未起会话——…` (harness never started)
//   · `facet chat exited SIGTERM: …` (killed by the runner's own kill path)
//   · `role_product_missing … worktree HEAD 越过基线` (probe judged a concurrent
//     merge commit, not this card's turn)
// None of these say anything about the deliverable. Re-running them is the
// honest repair; leaving them failed forever is a ledger-shaped lie ("this work
// failed") when in truth "this turn never happened".
//
// Deliberately NOT matched: nonzero exits whose message is not one of the
// environment signatures above (a worker that ran and exited 1 with its own
// error may be a real delivery failure — that stays failed for a human).

/**
 * Environment-failure signatures. Each is a REGEX over the settle evidence
 * error string, ordered by how it surfaces in the ledger. Keep this list
 * narrow: a signature wrongly added here silently re-runs real failures.
 */
export const ENV_FAILURE_SIGNATURES = Object.freeze([
  Object.freeze({ id: "turn-timeout", pattern: /facet chat timed out after \d+ms/i, note: "harness turn deadline — the work never finished a round" }),
  Object.freeze({ id: "harness-not-started", pattern: /facet: 未起会话|facet: ACP initialize failed|ACP initialize timed out/i, note: "no harness session ever came up" }),
  Object.freeze({ id: "killed-by-signal", pattern: /facet chat exited (SIGTERM|SIGKILL)/i, note: "the runner's own kill path ended the child" }),
  // Two shapes: a settle error that embeds the probe text, or a failed
  // transition whose reason IS `role_product_missing` (the steward probe fails
  // the card AFTER the turn — no settle error exists).
  Object.freeze({ id: "steward-probe-misattributed", pattern: /role_product_missing/i, note: "the steward probe judged a concurrent ref change, not this card's turn" }),
  // 2026-12-16 04:31：默认 pack 路径解析错（逐级查找把只有 memory-scopes.json 的
  // 假目录当真 pack）→ facet chat 直接「pack 未找到」退出 1，turn 从未开始。
  Object.freeze({ id: "role-pack-not-found", pattern: /facet: pack 未找到/i, note: "the role pack path did not resolve — the turn never started" }),
  // 2026-12-23：Doubao 换号/风控期间 CDP 不可达、ACP transport 失败、runtime
  // 未就绪——回合同样没真正开始，不能把卡留在 failed 终态（巡检实测 6 张）。
  Object.freeze({ id: "doubao-cdp-unavailable", pattern: /Doubao CDP is unavailable|CDP is unavailable/i, note: "Doubao CDP endpoint was unavailable (account switch/risk control)" }),
  Object.freeze({ id: "doubao-runtime-unavailable", pattern: /Doubao local runtime is not ready|local runtime is not ready/i, note: "Doubao local runtime was not ready before the turn started" }),
  Object.freeze({ id: "mcp-servers-not-ready", pattern: /MCP servers did not become ready/i, note: "MCP servers failed to start in time — environment, not the card" }),
  Object.freeze({ id: "acp-transport-failed", pattern: /ACP\s+\S+\s+transport failed/i, note: "ACP transport failed before the turn did any work" }),
]);

/** Pure judge: is this failed card's evidence an ENVIRONMENT failure?
 *
 * Two evidence shapes exist in the ledger (measured 2026-12-13):
 *   · settle-shaped: { evidenceRef: { error: "facet chat …" } } — runner errors;
 *   · transition-shaped: the failed hop's task.transition detail carries
 *     { reason: "role_product_missing", … } with NO settle error (the steward
 *     probe fails the card after the turn, not during it).
 * Accept either input; a caller with both passes them merged. */
export function envFailureOf(evidence) {
  if (!evidence || typeof evidence !== "object") return null;
  const texts = [];
  const err = evidence?.evidenceRef?.error;
  if (typeof err === "string" && err.trim()) texts.push(err);
  const reason = evidence?.reason;
  if (typeof reason === "string" && reason.trim()) texts.push(reason);
  for (const sig of ENV_FAILURE_SIGNATURES) {
    for (const t of texts) {
      if (sig.pattern.test(t)) return { id: sig.id, note: sig.note, error: t.slice(0, 300) };
    }
  }
  return null;
}

/**
 * Pure planner over the ledger shape the drive inventory already has.
 * @param {Array<{taskId: string, changeId: string|null, status: string, lastSettleDetail: object|null}>} cards
 *   One entry per failed card (the caller pre-filters status==='failed').
 * @param {object} [opts]
 * @param {number} [opts.maxRevives=3]  per-card cap: an environment that kills
 *   the same card three times is a defect for a human, not an infinite retry.
 * @returns {Array<{taskId, changeId, signature, error, revives}>}
 */
export function planRevives(cards, { reviveCounts = new Map(), maxRevives = 3 } = {}) {
  const out = [];
  for (const c of Array.isArray(cards) ? cards : []) {
    if (!c || c.status !== "failed" || typeof c.taskId !== "string") continue;
    // An archived change's failed rows are history (its work shipped long ago,
    // the row predates archive). Reviving them burns a worker turn on nothing.
    if (c.archived === true) continue;
    const sig = envFailureOf(c.lastSettleDetail);
    if (!sig) continue;
    const revives = Number(reviveCounts.get(c.taskId) ?? 0);
    if (revives >= maxRevives) continue;
    out.push({ taskId: c.taskId, changeId: c.changeId ?? null, signature: sig.id, error: sig.error, revives });
  }
  return out;
}
