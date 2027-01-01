// ── Ability metering（ability-metering-sample/1 · 只做数据，不做价目）─────────
//
// 三件事，缺一不可，但没有一件是收费：
//   1) 采样：一次调用一行，字段固定（谁/哪个能力@版本/哪条工具/多久/多少字节/是否命中 warm）
//   2) 归因：拿不到租户就落 `unknown` 并**可见**，不猜、不丢
//   3) 复算：同一批样本任意时刻重算得到同一份聚合（幂等），报表只是视图
//
// 效率指标 U / h / R 是「云上更省」的**证据面**，不是营销词：分母缺失就拒绝出数，
// 宁可不给结论，也不给一个编出来的数。

export const METERING_SAMPLE_SCHEMA = "ability-metering-sample/1";
export const METERING_REPORT_SCHEMA = "ability-metering-report/1";

export const METERING_MODES = Object.freeze(["local", "cloud"]);
export const METERING_STATUSES = Object.freeze(["ok", "failed", "denied"]);
export const METERING_RESIDENCY = Object.freeze(["resident", "on-demand", "scheduled", "service"]);

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

const num = (v) => (v === undefined || v === null || v === "" ? null : Number(v));
const str = (v) => (v === undefined || v === null ? null : String(v));

/**
 * 规范一行样本。返回 `{ ok, errors, sample }`；错误是字段路径字符串。
 * 缺租户不是错误（归因阶段处理），缺能力/主体/时长是错误。
 */
export function normalizeMeteringSample(input = {}) {
  const errors = [];
  if (!isObj(input)) return { ok: false, errors: ["sample 必须是对象"], sample: null };

  const traceId = str(input.traceId ?? input.trace_id);
  const subject = str(input.subject);
  const abilityId = str(input.abilityId ?? input.ability_id);
  const tool = str(input.tool);
  const mode = str(input.mode) ?? "cloud";
  const status = str(input.status) ?? "ok";

  if (!traceId) errors.push("traceId 必填");
  if (!subject) errors.push("subject 必填");
  if (!abilityId) errors.push("abilityId 必填");
  if (!METERING_MODES.includes(mode)) errors.push(`mode 非法：${mode}（可选 ${METERING_MODES.join("/")}）`);
  if (!METERING_STATUSES.includes(status)) errors.push(`status 非法：${status}（可选 ${METERING_STATUSES.join("/")}）`);

  const durationMs = num(input.durationMs ?? input.duration_ms);
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs < 0) errors.push("durationMs 必须是 ≥0 的数字");

  const residency = str(input.residency);
  if (residency !== null && !METERING_RESIDENCY.includes(residency)) errors.push(`residency 非法：${residency}`);

  if (errors.length > 0) return { ok: false, errors, sample: null };
  return {
    ok: true,
    errors: [],
    sample: {
      schema: METERING_SAMPLE_SCHEMA,
      traceId,
      tenant: str(input.tenant),
      subject,
      deviceId: str(input.deviceId ?? input.device_id),
      abilityId,
      version: str(input.version),
      digest: str(input.digest),
      tool,
      mode,
      residency,
      status,
      errorCode: str(input.errorCode ?? input.error_code),
      startedAt: num(input.startedAt ?? input.started_at),
      durationMs,
      bytesIn: num(input.bytesIn ?? input.bytes_in) ?? 0,
      bytesOut: num(input.bytesOut ?? input.bytes_out) ?? 0,
      warmHit: input.warmHit === undefined && input.warm_hit === undefined ? null : Boolean(input.warmHit ?? input.warm_hit),
    },
  };
}

/**
 * 归因：先看样本自带 tenant，再看 resolveTenant(subject/device)，都不行就落 unknown。
 * 结果带 `ok` 与 `source`，报表按 `source === "unknown"` 单独列出来。
 */
export function attributeSample(sample, { resolveTenant = null } = {}) {
  if (!isObj(sample)) return { sample: null, attribution: { ok: false, tenant: "unknown", source: "unknown" } };
  if (sample.tenant) return { sample: { ...sample, tenant: sample.tenant }, attribution: { ok: true, tenant: sample.tenant, source: "sample" } };
  if (typeof resolveTenant === "function") {
    const found = resolveTenant({ subject: sample.subject, deviceId: sample.deviceId });
    if (found) return { sample: { ...sample, tenant: String(found) }, attribution: { ok: true, tenant: String(found), source: "resolver" } };
  }
  return { sample: { ...sample, tenant: "unknown" }, attribution: { ok: false, tenant: "unknown", source: "unknown" } };
}

/**
 * 复算：纯函数、顺序无关（先按 traceId 去重再聚合），同一批样本永远出同一份结果。
 */
export function recomputeUsage(samples = []) {
  const seen = new Set();
  const rows = [];
  const unattributed = [];
  for (const raw of Array.isArray(samples) ? samples : []) {
    const sample = isObj(raw) && raw.schema === METERING_SAMPLE_SCHEMA ? raw : normalizeMeteringSample(raw).sample;
    if (!sample) continue;
    if (seen.has(sample.traceId)) continue; // 同一 trace 重放不重复计数
    seen.add(sample.traceId);
    rows.push(sample);
    if (!sample.tenant || sample.tenant === "unknown") unattributed.push(sample.traceId);
  }

  const byTenant = new Map();
  const byAbility = new Map();
  const totals = { calls: 0, ok: 0, failed: 0, denied: 0, durationMs: 0, bytesIn: 0, bytesOut: 0, warmHits: 0, warmMisses: 0 };

  for (const s of rows) {
    const tenant = s.tenant || "unknown";
    const t = byTenant.get(tenant) ?? { tenant, calls: 0, ok: 0, failed: 0, denied: 0, durationMs: 0, bytes: 0, warmHits: 0, warmMisses: 0 };
    const key = `${s.abilityId}@${s.version ?? "?"}|${s.mode}`;
    const a = byAbility.get(key) ?? { abilityId: s.abilityId, version: s.version ?? null, mode: s.mode, calls: 0, durationMs: 0, warmHits: 0, warmMisses: 0 };

    for (const bucket of [t, a, totals]) bucket.calls += 1;
    for (const bucket of [t, a, totals]) bucket[s.status] = (bucket[s.status] ?? 0) + 1;
    for (const bucket of [t, a, totals]) bucket.durationMs += Number(s.durationMs) || 0;
    for (const bucket of [t, totals]) bucket.bytes += (Number(s.bytesIn) || 0) + (Number(s.bytesOut) || 0);
    const warmBucket = s.warmHit === true ? "warmHits" : s.warmHit === false ? "warmMisses" : null;
    if (warmBucket) {
      for (const bucket of [t, a, totals]) bucket[warmBucket] += 1;
    }

    byTenant.set(tenant, t);
    byAbility.set(key, a);
  }

  return {
    schema: METERING_REPORT_SCHEMA,
    sampleCount: rows.length,
    deduped: (Array.isArray(samples) ? samples.length : 0) - rows.length,
    totals: { ...totals, bytes: undefined, warmHitRate: rate(totals.warmHits, totals.warmHits + totals.warmMisses) },
    byTenant: [...byTenant.values()]
      .map((row) => ({ ...row, warmHitRate: rate(row.warmHits, row.warmHits + row.warmMisses) }))
      .sort((x, y) => x.tenant.localeCompare(y.tenant)),
    byAbility: [...byAbility.values()]
      .map((row) => ({ ...row, warmHitRate: rate(row.warmHits, row.warmHits + row.warmMisses) }))
      .sort((x, y) => y.calls - x.calls || x.abilityId.localeCompare(y.abilityId)),
    unattributed: { count: unattributed.length, traceIds: unattributed },
  };
}

function rate(numerator, denominator) {
  if (!Number.isFinite(denominator) || denominator <= 0) return null;
  return Number((numerator / denominator).toFixed(4));
}

/**
 * 效率指标。U = 有效活跃秒 / 预置槽秒（云上按峰值买、按均值用的差距）
 *             h = warm 命中 / (warm 命中 + 冷启)
 *             R = 本地常驻资源 / 云侧同一批工作的资源
 * 任何分母缺失或为零 → `ability_metrics_incomplete`，不出数。
 */
export function efficiencyMetrics({ cloud = {}, local = {} } = {}) {
  const missing = [];
  const need = (obj, field) => {
    const v = num(obj?.[field]);
    if (v === null || !Number.isFinite(v) || v < 0) {
      missing.push(field);
      return null;
    }
    return v;
  };

  const activeSeconds = need(cloud, "activeSeconds");
  const provisionedSlotSeconds = need(cloud, "provisionedSlotSeconds");
  const warmHits = need(cloud, "warmHits");
  const coldStarts = need(cloud, "coldStarts");
  const localResource = need(local, "provisionedUnits");
  const cloudResource = need(cloud, "provisionedUnits");

  if (provisionedSlotSeconds === 0) missing.push("provisionedSlotSeconds>0");
  if (warmHits + coldStarts === 0) missing.push("warmHits+coldStarts>0");
  if (cloudResource === 0) missing.push("cloud.provisionedUnits>0");
  if (missing.length > 0) {
    return { ok: false, code: "ability_metrics_incomplete", missing, metrics: null };
  }

  return {
    ok: true,
    code: null,
    missing: [],
    metrics: {
      U: Number((activeSeconds / provisionedSlotSeconds).toFixed(4)),
      h: Number((warmHits / (warmHits + coldStarts)).toFixed(4)),
      R: Number((localResource / cloudResource).toFixed(4)),
      inputs: { activeSeconds, provisionedSlotSeconds, warmHits, coldStarts, localResource, cloudResource },
    },
  };
}
