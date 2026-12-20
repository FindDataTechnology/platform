// lib/role-quality.mjs —— tide-role-quality-loop 1.1：岗位质量读数 + 阈值告警（纯函数）。
//
// 病（proposal）：近 24h 台账 implementer 回合 94、incomplete 40（~43%），
// verifier 60 回合 0 incomplete——岗位差距一直在台账里，但没有任何机制在读它。
//
// 数据面（2026-12-15 真台账实测形状）：
//   task.claimed  detail.role                       — tide-implementer / tide-reviewer / …
//   task.settled  detail.reason                     — ok | incomplete | interrupted | failed
//                 detail.evidenceRef.turnOutcome    — "turn_timeout"（超时轮的 settle）
//                 detail.evidenceRef.rounds[]       — 每轮 {verdict, reason}（收敛记录随 settle 落盘）
// 每轮收敛记录已随 settled 的 evidenceRef.rounds 落盘（dispatcher 同写 task.convergence），
// 所以只读 claimed+settled 两面即可——多读 convergence 会把同一轮数两次。
//
// 归属键 (taskId, attempt)：settle 按 attempt 精确匹配 claim；settle 无 attempt
// （或窗口截掉了那条 claim）时退回该任务最新一条 claim；两者都没有 → 不可归属，
// 丢弃不猜。计数只认事实，率的分母永远与读数一同输出。
//
// 本模块零 IO：events 由调用方（scripts/tide-drive.mjs 巡检）查好传入。

export const DEFAULT_MIN_ROUNDS = 10;

/**
 * 默认阈值（2026-12-15 真台账基线，见 change notes/2026-12-15-real-readings.md）：
 * implementer 24h incomplete 42% / timeout 26%；proposer 5 回合 3 条 opening_only。
 * role 键是台账 detail.role 的原样拼写（tide- 前缀在内）——写 "implementer"
 * 会永不命中。bad-when-high 的率取值 > 阈值告警；okRate/firstRoundPassRate
 * 这类 good-when-high 的率反向：value < 阈值告警。
 */
export const DEFAULT_THRESHOLDS = Object.freeze({
  "tide-implementer": Object.freeze({ incompleteRate: 0.3, timeoutRate: 0.2 }),
  "tide-proposer": Object.freeze({ openingOnlyRate: 0.4 }),
});

/** good-when-high 的率；其余率 bad-when-high。 */
const GOOD_HIGH = new Set(["okRate", "firstRoundPassRate"]);

/** 告警落账的事件名（wave_id='drive'，与 blueprint 建议同层）。 */
export const ROLE_QUALITY_ALARM_EVENT = "drive.role_quality_alarm";

function lastRoundOf(settleDetail) {
  const rounds = Array.isArray(settleDetail?.evidenceRef?.rounds) ? settleDetail.evidenceRef.rounds : null;
  return rounds && rounds.length ? rounds[rounds.length - 1] : null;
}

/**
 * 台账事件（claimed + settled，可乱序）→ { perRole: { [role]: reading }, minRounds }。
 *
 * reading = { rounds, ok, okRate, incomplete, incompleteRate, timeout, timeoutRate,
 *             openingOnly, openingOnlyRate, firstRound, firstRoundEligible,
 *             firstRoundPassRate, insufficient }
 *
 * 各率的分母：ok/incomplete/timeout/openingOnly 共用 rounds（每个 settle 一个回合）；
 * firstRoundPassRate 的分母是 firstRoundEligible（带 evidenceRef.rounds 的回合——
 * 老形状 settle 没有逐轮记录，不能按未通过算）。样本 rounds < minRounds 时
 * insufficient=true，所有率为 null（不出假结论），计数照实保留。
 */
export function roleQualityOf(events = [], { minRounds = DEFAULT_MIN_ROUNDS } = {}) {
  const list = Array.isArray(events) ? events : [];
  const claimsByTask = new Map();
  for (const e of list) {
    if (e?.kind !== "task.claimed") continue;
    const role = typeof e?.detail?.role === "string" && e.detail.role.trim() ? e.detail.role.trim() : null;
    if (!role) continue;
    const arr = claimsByTask.get(e.taskId) ?? [];
    arr.push({ attempt: e.attempt ?? null, role, at: e.at ?? 0 });
    claimsByTask.set(e.taskId, arr);
  }
  const roleOf = (e) => {
    const claims = claimsByTask.get(e.taskId);
    if (!claims?.length) return null;
    if (e.attempt !== null && e.attempt !== undefined) {
      const hit = claims.find((c) => c.attempt === e.attempt);
      if (hit) return hit.role;
    }
    return claims.reduce((a, b) => (b.at >= a.at ? b : a)).role;
  };

  const acc = new Map();
  for (const e of list) {
    if (e?.kind !== "task.settled") continue;
    const role = roleOf(e);
    if (!role) continue;
    const a = acc.get(role) ?? {
      rounds: 0, ok: 0, incomplete: 0, timeout: 0, openingOnly: 0, firstRound: 0, firstRoundEligible: 0,
    };
    const d = e.detail ?? {};
    const last = lastRoundOf(d);
    a.rounds += 1;
    if (d.reason === "ok") a.ok += 1;
    if (d.reason === "incomplete") a.incomplete += 1;
    if (d?.evidenceRef?.turnOutcome === "turn_timeout" || last?.reason === "turn_timeout") a.timeout += 1;
    if (last?.reason === "opening_only_no_deliverable") a.openingOnly += 1;
    const rounds = Array.isArray(d?.evidenceRef?.rounds) ? d.evidenceRef.rounds : null;
    if (rounds?.length) {
      a.firstRoundEligible += 1;
      if (rounds[0]?.verdict === "converged") a.firstRound += 1;
    }
    acc.set(role, a);
  }

  const perRole = {};
  for (const role of [...acc.keys()].sort()) {
    const a = acc.get(role);
    const insufficient = a.rounds < minRounds;
    const rate = (num, den) => (insufficient || !(den > 0) ? null : num / den);
    perRole[role] = {
      rounds: a.rounds,
      ok: a.ok,
      okRate: rate(a.ok, a.rounds),
      incomplete: a.incomplete,
      incompleteRate: rate(a.incomplete, a.rounds),
      timeout: a.timeout,
      timeoutRate: rate(a.timeout, a.rounds),
      openingOnly: a.openingOnly,
      openingOnlyRate: rate(a.openingOnly, a.rounds),
      firstRound: a.firstRound,
      firstRoundEligible: a.firstRoundEligible,
      firstRoundPassRate: rate(a.firstRound, a.firstRoundEligible),
      insufficient,
    };
  }
  return { perRole, minRounds };
}

/**
 * readings（roleQualityOf 的 perRole）→ 具名告警行 [{ role, metric, value, threshold }]。
 * 样本不足的 role 跳过（率是 null，不出假结论）；阈值内（含恰等于阈值）不产行。
 */
export function qualityAlarms(readings, thresholds = DEFAULT_THRESHOLDS) {
  const perRole = readings?.perRole ?? readings ?? {};
  const out = [];
  for (const role of Object.keys(perRole).sort()) {
    const reading = perRole[role];
    if (!reading || reading.insufficient === true) continue;
    const limits = thresholds?.[role];
    if (!limits) continue;
    for (const metric of Object.keys(limits).sort()) {
      const threshold = limits[metric];
      const value = reading[metric];
      if (!Number.isFinite(threshold) || !Number.isFinite(value)) continue;
      const breached = GOOD_HIGH.has(metric) ? value < threshold : value > threshold;
      if (breached) out.push({ role, metric, value, threshold });
    }
  }
  return out;
}

/**
 * drive 巡检的一拍：读数 → 该拍的人行与事件 detail（纯决策，落账由 drive 做）。
 *
 * 与 blueprint-gap-scan 同一纪律（suggestionAction 的教训）：launcher 每 15s 泵
 * 一拍，告警行集未变时静默——否则同一句告警 ~1MB/day。行集键 = role+metric+value
 * （value 变了才该重新说一次）。dry-run 只打印、不落账。
 */
export function roleQualityRound({ readings, thresholds = DEFAULT_THRESHOLDS, prevAlarmKeys = [], dryRun = false } = {}) {
  const alarms = qualityAlarms(readings, thresholds);
  if (alarms.length === 0) return { action: "silent", alarms, lines: [] };
  const keys = alarms.map((a) => `${a.role}:${a.metric}:${a.value.toFixed(3)}`);
  const lines = alarms.map((a) => `${a.role} ${a.metric}=${(a.value * 100).toFixed(0)}% 越过阈值 ${(a.threshold * 100).toFixed(0)}%`);
  if (dryRun) return { action: "print-only", alarms, lines };
  const prev = new Set(prevAlarmKeys);
  if (keys.length === prev.size && keys.every((k) => prev.has(k))) return { action: "silent", alarms, lines };
  return { action: "print-and-emit", alarms, lines };
}

/**
 * 最近一次 drive.role_quality_alarm 的 detail → 行集键（下拍比对用）。
 * 读不到/坏行 = []（下一拍重新说一次，宁可多说一句也不静默丢告警）。
 */
export function prevAlarmKeysOf(lastDetailJson) {
  try {
    const d = typeof lastDetailJson === "string" ? JSON.parse(lastDetailJson) : lastDetailJson;
    return Array.isArray(d?.alarms) ? d.alarms.map((a) => `${a.role}:${a.metric}:${Number(a.value).toFixed(3)}`) : [];
  } catch {
    return [];
  }
}
