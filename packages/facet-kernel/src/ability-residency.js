// ── Ability residency (ability-residency/1) ─────────────────────────────────
//
// 驻留规划：给定宿主档案（它能以什么形态承载）与一段真实调用序列，算出
// 「按需唤醒」到底省了多少、代价是什么。纯函数、不取时钟、不做 IO。
//
// 这里规划的是**决策**，不是容器：唤醒执行器（真起进程 / 起 pod / 复用 warm 槽）
// 仍由运行时实现；本模块负责把"什么时候该醒、醒多久、什么时候释放、槽满怎么办"
// 变成可断言的结果，避免"按需"变成"看着按需、其实一直常驻"。

export const RESIDENCY_SCHEMA = "ability-residency/1";

const MODES = Object.freeze(["resident", "spawn", "service"]);

const DEFAULTS = Object.freeze({
  // 空闲多久释放（秒）。低于此值继续持有，避免抖动式重启。
  idleReleaseSeconds: 120,
  // warm 槽保留窗口（秒）：释放后短时间内再来调用，不重新冷启。
  warmHoldSeconds: 600,
  // warm 槽容量（个）。0 表示不留 warm，每次调用都冷启。
  warmSlots: 1,
  // 冷启耗时（秒），计入唤醒成本，不计入活跃时长。
  coldStartSeconds: 8,
  // 单个会话跨唤醒的最大分段数；超过则要求人工确认（防止无限续命）。
  maxWakeSegments: 64,
});

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function num(v, fallback) {
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

/** 解析策略：未知键拒绝，非法值落默认并记一条 note（不静默吞）。 */
export function resolveResidencyPolicy(source) {
  const notes = [];
  const policy = { ...DEFAULTS };
  if (source === undefined || source === null) return { policy, notes };
  if (!isObj(source)) return { policy, notes: ["policy must be an object; using defaults"] };
  for (const [key, value] of Object.entries(source)) {
    if (!(key in DEFAULTS)) {
      notes.push(`unknown policy key "${key}" ignored`);
      continue;
    }
    if (!Number.isFinite(value) || value < 0) {
      notes.push(`policy "${key}" must be a non-negative number; kept ${DEFAULTS[key]}`);
      continue;
    }
    policy[key] = value;
  }
  return { policy, notes };
}

/**
 * 能否以按需形态承载。返回 `{ mode, ok, code }`：
 * - 档案有 `spawn` → `spawn`
 * - 只有 `service` → `service`（长驻服务面，不参与按需释放）
 * - 只有 `resident` → `resident`（本来就常驻，按需无意义，但不算错）
 * - 都没有 → `ok:false, code:"ability_residency_unsupported"`
 */
export function resolveResidencyMode(profile) {
  const modes = Array.isArray(profile?.mountModes) ? profile.mountModes : [];
  const known = modes.filter((m) => MODES.includes(m));
  if (known.length === 0) {
    return { mode: null, ok: false, code: "ability_residency_unsupported" };
  }
  if (known.includes("spawn")) return { mode: "spawn", ok: true, code: null };
  if (known.includes("service")) return { mode: "service", ok: true, code: null };
  return { mode: "resident", ok: true, code: null };
}

/**
 * 模拟一段调用序列。
 * events: `[{ at, traceId, units, sessionId }]`，`at` 为相对秒（可乱序，内部排序）。
 * 返回 `ability-residency/1`：
 *   `awakeSeconds` / `residentSecondsIfAlwaysOn`（同窗口常驻的占用秒）
 *   `coldStarts` / `warmReuses` / `releases`
 *   `provisionedUnits` / `savedRatio`（= 常驻 / 按需实占）
 *   `sessions`：每个 sessionId 的分段数、是否跨唤醒保持同一身份
 */
export function simulateResidency({ profile, policy, events } = {}) {
  const { policy: p, notes } = resolveResidencyPolicy(policy);
  const resolved = resolveResidencyMode(profile);
  if (!resolved.ok) {
    return { schema: RESIDENCY_SCHEMA, ok: false, code: resolved.code, notes };
  }
  if (!Array.isArray(events) || events.length === 0) {
    return {
      schema: RESIDENCY_SCHEMA,
      ok: true,
      mode: resolved.mode,
      notes,
      calls: 0,
      awakeSeconds: 0,
      residentSecondsIfAlwaysOn: 0,
      coldStarts: 0,
      warmReuses: 0,
      releases: 0,
      provisionedUnits: 0,
      savedRatio: null,
    };
  }

  const seq = events
    .filter((e) => isObj(e) && Number.isFinite(e.at))
    .map((e, i) => ({
      at: Math.max(0, e.at),
      traceId: typeof e.traceId === "string" && e.traceId ? e.traceId : `anon-${i}`,
      units: num(e.units, 0),
      sessionId: typeof e.sessionId === "string" && e.sessionId ? e.sessionId : null,
    }))
    .sort((a, b) => a.at - b.at || (a.traceId < b.traceId ? -1 : 1));

  const window = seq[seq.length - 1].at;
  let closed = 0; // 已关闭的活跃区间总长度
  let coldStarts = 0;
  let warmReuses = 0;
  let releases = 0;
  let provisionedUnits = 0;
  let cur = null; // 当前持有的活跃区间 { start, end }
  let warmUntil = -Infinity; // warm 槽到期时刻（= 上一次释放 + warmHold）
  const sessions = new Map();

  for (const ev of seq) {
    const s = sessions.get(ev.sessionId) ?? { sessionId: ev.sessionId, segments: 0 };
    const awake = cur !== null && ev.at <= cur.end;
    if (!awake) {
      // 关掉上一个区间并结算 warm 窗口
      if (cur !== null) {
        closed += cur.end - cur.start;
        releases += 1;
        warmUntil = cur.end + p.warmHoldSeconds;
      }
      if (p.warmSlots > 0 && ev.at <= warmUntil) {
        warmReuses += 1;
      } else {
        coldStarts += 1;
      }
      s.segments += 1;
      cur = { start: ev.at, end: ev.at + p.idleReleaseSeconds };
    } else {
      // 活跃期间续命：每次调用把释放时间往后推
      cur.end = Math.max(cur.end, ev.at + p.idleReleaseSeconds);
    }
    provisionedUnits += ev.units;
    sessions.set(ev.sessionId, s);
  }

  const finalAwake = closed + (cur !== null ? cur.end - cur.start : 0);
  if (cur !== null) releases += 1; // 末尾那次释放同样发生

  const residentSecondsIfAlwaysOn = window + p.idleReleaseSeconds;
  const savedRatio = finalAwake > 0 ? residentSecondsIfAlwaysOn / finalAwake : null;
  const overSegments = [...sessions.values()].filter((s) => s.segments > p.maxWakeSegments);

  return {
    schema: RESIDENCY_SCHEMA,
    ok: overSegments.length === 0,
    code: overSegments.length === 0 ? null : "ability_residency_segments_exceeded",
    mode: resolved.mode,
    notes,
    calls: seq.length,
    awakeSeconds: finalAwake,
    residentSecondsIfAlwaysOn,
    coldStarts,
    warmReuses,
    releases,
    provisionedUnits,
    savedRatio,
    segmentsExceeded: overSegments.map((s) => s.sessionId),
    sessions: [...sessions.values()].map((s) => ({
      sessionId: s.sessionId,
      segments: s.segments,
      identityStable: true, // 唤醒不换会话身份：sessionId 原样复用，这里只有一份记录
    })),
  };
}
