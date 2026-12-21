// lib/eval-baseline.js —— tide-eval-baseline 1.1：评估指标口径 + 基线判定（纯函数）。
//
// 本模块零 IO：快照、历史、当前读数都由调用方（tide metrics / tide digest /
// tide drive）从台账查好后传入。指标定义是唯一真源；每日快照只存 METRIC_DEFS
// 的 id → 数值映射。
//
// 判定口径：
//   baselineOf      被判定桶之前 ≤days 天的同指标快照中位数；样本 < minSamples
//                   时 value=null、insufficient=true（绝不用 0 或单点冒充基线）。
//                   零样本恒为 insufficient：minSamples=0 只放开「单点可当基线」，
//                   不放开「无样本也能算中位数」——中位数在空数组上无定义。
//   compareWithBaseline
//                   up:   Δ% ≤ -threshold → worse；Δ% ≥ +threshold → better
//                   down: Δ% ≥ +threshold → worse；Δ% ≤ -threshold → better
//                   其余 ok；baseline 缺失/0 → no-baseline；样本不足 →
//                   insufficient-samples；info 指标不判定 → info。

export const METRICS_SCHEMA = "tide-eval/v1";

export const METRIC_DEFS = Object.freeze([
  Object.freeze({
    id: "done_cards",
    label: "完成卡数",
    unit: "张",
    direction: "up",
    desc: "窗口内完成（settled ok）的任务卡计数，越高越好",
  }),
  Object.freeze({
    id: "sessions",
    label: "会话数",
    unit: "个",
    direction: "info",
    desc: "窗口内新开（session_budget opened）的会话计数，仅作读数",
  }),
  Object.freeze({
    id: "sessions_per_done_card",
    label: "每卡会话数",
    unit: "会话/卡",
    direction: "down",
    desc: "sessions / done_cards（done_cards=0 时记 0），越低越省",
  }),
  Object.freeze({
    id: "median_claim_to_settle_min",
    label: "claim→settle 中位分钟",
    unit: "分钟",
    direction: "down",
    desc: "窗口内任务从 claim 到 settle 的耗时中位数（分钟），越低越快",
  }),
  Object.freeze({
    id: "stale_reap",
    label: "stale_reap 次数",
    unit: "次",
    direction: "down",
    desc: "窗口内 stale_reap 事件/关闭计数，越低越好",
  }),
  Object.freeze({
    id: "timeout_events",
    label: "超时事件数",
    unit: "次",
    direction: "down",
    desc: "窗口内 turn_timeout 事件计数，越低越好",
  }),
  Object.freeze({
    id: "forced_redo",
    label: "强制返工数",
    unit: "次",
    direction: "down",
    desc: "窗口内被强制 redo/rework 的任务计数，越低越好",
  }),
  Object.freeze({
    id: "refusals",
    label: "预算拒绝条数",
    unit: "条",
    direction: "down",
    desc: "窗口内 session_budget_refusals 拒绝计数，越低越好",
  }),
  Object.freeze({
    id: "refusals_max_live",
    label: "max-live 拒绝条数",
    unit: "条",
    direction: "down",
    desc: "窗口内因 max-live-sessions 触发的拒绝计数，越低越好",
  }),
  Object.freeze({
    id: "queued_cards",
    label: "排队卡数",
    unit: "张",
    direction: "info",
    desc: "当前处于排队（queued）状态的任务卡数，仅作读数",
  }),
  Object.freeze({
    id: "ready_cards",
    label: "就绪卡数",
    unit: "张",
    direction: "info",
    desc: "当前处于就绪（ready）状态的任务卡数，仅作读数",
  }),
  Object.freeze({
    id: "blocked_cards",
    label: "阻塞卡数",
    unit: "张",
    direction: "info",
    desc: "当前处于阻塞（blocked）状态的任务卡数，仅作读数",
  }),
  Object.freeze({
    id: "live_sessions",
    label: "活跃会话数",
    unit: "个",
    direction: "info",
    desc: "当前未关闭（live）的会话数，仅作读数",
  }),
]);

const DAY_MS = 86_400_000;
const BUCKET_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const EPS = 1e-9;

/** 严格解析 YYYY-MM-DD（拒绝 02-31 这类会被 Date 自动进位的日期）。 */
function bucketMs(bucket) {
  if (typeof bucket !== "string") return NaN;
  const match = BUCKET_RE.exec(bucket);
  if (!match) return NaN;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  const date = new Date(ms);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return NaN;
  }
  return ms;
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** 快照 → 指标映射；兼容 {metrics} 与 payload（对象或 JSON 串）。 */
function metricsOfSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return null;
  if (snapshot.metrics && typeof snapshot.metrics === "object") return snapshot.metrics;

  let payload = snapshot.payload;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      return null;
    }
  }
  if (payload && typeof payload === "object") {
    if (payload.metrics && typeof payload.metrics === "object") return payload.metrics;
    return payload;
  }
  return null;
}

function normalizeDays(days) {
  const n = Number(days);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 7;
}

function normalizeMinSamples(minSamples) {
  const n = Number(minSamples);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 3;
}

/**
 * 历史快照 → 每个指标的基线（被判定桶之前 ≤days 天快照的中位数）。
 *
 * @param {Array<{bucket?: string, metrics?: object, payload?: object|string}>} history
 * @param {{excludeBucket?: string, days?: number, minSamples?: number}} [options]
 * @returns {Record<string, {value: number|null, samples: number, insufficient: boolean}>}
 */
export function baselineOf(history, { excludeBucket, days = 7, minSamples = 3 } = {}) {
  const snapshots = [];
  for (const raw of Array.isArray(history) ? history : []) {
    if (!raw || typeof raw !== "object") continue;
    const metrics = metricsOfSnapshot(raw);
    const at = bucketMs(raw.bucket);
    if (!metrics || !Number.isFinite(at)) continue;
    snapshots.push({ bucket: raw.bucket, at, metrics });
  }
  snapshots.sort((a, b) => a.at - b.at);

  const windowDays = normalizeDays(days);
  const cut = bucketMs(excludeBucket);
  let eligible;
  if (Number.isFinite(cut)) {
    const span = windowDays * DAY_MS;
    eligible = snapshots.filter((s) => s.at < cut && cut - s.at <= span);
  } else {
    // 没有点名被判定桶时，取最近 days 个不同桶作为历史窗口。
    const seen = new Set();
    eligible = [];
    for (let i = snapshots.length - 1; i >= 0 && seen.size < windowDays; i -= 1) {
      if (seen.has(snapshots[i].bucket)) continue;
      seen.add(snapshots[i].bucket);
      eligible.push(snapshots[i]);
    }
    eligible.reverse();
  }

  // 快照表按 bucket 唯一：同桶重复出现时只留最后一条。
  const byBucket = new Map();
  for (const snapshot of eligible) byBucket.set(snapshot.bucket, snapshot);
  const window = [...byBucket.values()];

  const min = normalizeMinSamples(minSamples);
  const baselines = {};
  for (const def of METRIC_DEFS) {
    const values = [];
    for (const snapshot of window) {
      const value = finiteNumber(snapshot.metrics[def.id]);
      if (value != null) values.push(value);
    }
    const samples = values.length;
    const insufficient = samples === 0 || samples < min;
    baselines[def.id] = {
      value: insufficient ? null : median(values),
      samples,
      insufficient,
    };
  }
  return baselines;
}

function normalizeCurrent(current) {
  if (!current || typeof current !== "object") return {};
  if (current.metrics && typeof current.metrics === "object") return current.metrics;
  return current;
}

function baselineEntryOf(baseline, id) {
  if (!baseline || typeof baseline !== "object") return null;
  const raw = baseline[id];
  if (raw == null) return null;
  if (typeof raw === "number") return { value: raw, samples: null, insufficient: false };
  if (typeof raw === "object") return raw;
  return null;
}

/**
 * 当前读数 vs 基线，逐指标产出一行判定。
 *
 * @param {object} current 指标映射（或 {metrics:{...}}）
 * @param {Record<string, object|number>} baseline baselineOf 的产物（或裸数值）
 * @param {{regressionPct?: number}} [options]
 * @returns {Array<{id:string,label:string,unit:string,direction:string,current:number|null,baseline:number|null,deltaPct:number|null,verdict:string,samples:number|null}>}
 */
export function compareWithBaseline(current, baseline, { regressionPct = 30 } = {}) {
  const readings = normalizeCurrent(current);
  const pct = Number(regressionPct);
  const threshold = Number.isFinite(pct) && pct >= 0 ? pct : 30;

  return METRIC_DEFS.map((def) => {
    const currentValue = finiteNumber(readings[def.id]);
    const entry = baselineEntryOf(baseline, def.id);
    const baselineValue = entry ? finiteNumber(entry.value) : null;
    const samples = entry && Number.isFinite(entry.samples) ? entry.samples : null;
    const deltaPct =
      currentValue != null && baselineValue != null && baselineValue !== 0
        ? ((currentValue - baselineValue) / baselineValue) * 100
        : null;

    let verdict;
    if (def.direction === "info") {
      verdict = "info";
    } else if (!entry) {
      verdict = "no-baseline";
    } else if (entry.insufficient === true) {
      // baselineOf 对 samples=0 也标 insufficient：只有今日一行快照时，
      // tide metrics show 必须逐指标打 insufficient-samples（spec Scenario）。
      verdict = "insufficient-samples";
    } else if (baselineValue == null || baselineValue === 0) {
      verdict = "no-baseline";
    } else if (currentValue == null) {
      verdict = "no-baseline";
    } else if (def.direction === "up") {
      if (deltaPct <= -threshold + EPS) verdict = "worse";
      else if (deltaPct >= threshold - EPS) verdict = "better";
      else verdict = "ok";
    } else {
      if (deltaPct >= threshold - EPS) verdict = "worse";
      else if (deltaPct <= -threshold + EPS) verdict = "better";
      else verdict = "ok";
    }

    return {
      id: def.id,
      label: def.label,
      unit: def.unit,
      direction: def.direction,
      current: currentValue,
      baseline: baselineValue,
      deltaPct,
      verdict,
      samples,
    };
  });
}

/** 只返回 verdict=worse 的行（drive 具名告警用）。 */
export function regressionAlarms(rows) {
  return (Array.isArray(rows) ? rows : []).filter((row) => row && row.verdict === "worse");
}

function formatValue(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function formatDelta(deltaPct) {
  if (deltaPct == null || !Number.isFinite(deltaPct)) return "—";
  return `${deltaPct >= 0 ? "+" : ""}${deltaPct.toFixed(1)}%`;
}

/**
 * 人读表：`指标 | 当前 | 基线(7日中位,n=N) | Δ% | 判定`。
 * 每行以指标 id 开头，缺失值用「—」占位；空 rows 也输出表头。
 */
export function renderBaselineTable(rows) {
  const lines = ["指标 | 当前 | 基线(7日中位,n=N) | Δ% | 判定"];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== "object") continue;
    const n = Number.isFinite(row.samples) ? `(n=${row.samples})` : "";
    const baseline = row.baseline == null ? "—" : `${formatValue(row.baseline)}${n}`;
    lines.push(
      `${row.id} | ${formatValue(row.current)} | ${baseline} | ${formatDelta(row.deltaPct)} | ${row.verdict}`,
    );
  }
  return lines.join("\n");
}
