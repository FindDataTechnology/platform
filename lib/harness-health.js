/**
 * harness-health — harness 峰时忙闲感知 → 派发偏置（tide-harness-busy-fallback 1.1）。
 *
 * 事实（proposal，2026-12-15 17:30 实测）：近 6h doubao 回合 incomplete 18 起 =
 * turn_timeout 11 + opening_only 7——峰时模型侧排队 10-15min 吃掉回合预算，
 * 到点砍 → burn → 重排 → 又排队。静态死线覆盖（2a90fea9d）只知道「配了多少」，
 * 不知道「现在忙不忙」。本模块是「忙不忙」的唯一判据：纯函数、零 IO、不认识台账。
 * `scripts/tide-run-backlog.mjs` 只做接线（查事件、传 health、吃 order）。
 *
 * 数据面（真台账形状，与 lib/role-quality.mjs 同源）：
 *   task.claimed  detail.agent      — backlog-doubao / backlog-claude（harness 带前缀）
 *   task.settled  detail.evidenceRef.rounds[0].reason — turn_timeout |
 *                 opening_only_no_deliverable | deliverable_observed | …
 * 只读 rounds[0]：一次 dispatch 的第一轮就定了这次回合是「排不上」还是「做不出」，
 * 后续 continue 轮的 reason 不改变峰时归因。
 *
 * 偏置只影响**新派**的 harness 选择（preferHarness 给的是新顺序），不杀在跑 lane；
 * 数据不足（n < minN）不偏置——宁可按原序也不瞎猜。
 */

export const DEFAULT_WINDOW_MS = 30 * 60 * 1000;
export const DEFAULT_MIN_N = 5;
export const DEFAULT_BUSY_TIMEOUT_RATE = 0.4;

/** 忙的 harness 与要提前的快 harness（**deprecated 字面量**，仅为向后兼容导出）。
 *  新增逻辑一律按顺序派生：主力 = 序首位，备胎 = 下一位（见 preferHarness / harness-ladder）。 */
export const BUSY_HARNESS = "doubao";
export const FAST_HARNESS = "claude";

const TIMEOUT_REASON = "turn_timeout";
const OPENING_PREFIX = "opening_only";

/** `TIDE_BUSY_TIMEOUT_RATE` env 覆盖阈值；坏值/越界（不在 (0,1]）退回默认。 */
export function busyTimeoutRateFromEnv(env = process.env) {
  const raw = env?.TIDE_BUSY_TIMEOUT_RATE;
  const v = typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  return Number.isFinite(v) && v > 0 && v <= 1 ? v : DEFAULT_BUSY_TIMEOUT_RATE;
}

function harnessOfAgent(agent) {
  if (typeof agent !== "string" || !agent.trim()) return null;
  const a = agent.trim();
  return a.startsWith("backlog-") ? a.slice("backlog-".length) : a;
}

/**
 * 台账事件 → { [harness]: {n, timeout, opening, timeoutRate, openingRate} }。
 *
 * 归属键 (taskId, attempt) 同 role-quality：settle 按 attempt 精确匹配 claim，
 * 无 attempt 时退回该任务最新一条 claim；两者都没有 → 不可归属，丢弃不猜。
 * settle 自带 detail.harness（已归属的调用方）优先。窗口按 settle 的 at 过滤；
 * claim 参与归属但不受窗口限制（窗口截掉 claim 不能把 settle 弄丢）。
 * n = 窗口内该 harness 的 settle 数（率的分母永远与读数一同输出）。
 */
export function harnessHealthOf(events = [], { now = Date.now(), windowMs = DEFAULT_WINDOW_MS } = {}) {
  const list = Array.isArray(events) ? events : [];
  const claimsByTask = new Map();
  for (const e of list) {
    if (e?.kind !== "task.claimed") continue;
    const agent = e?.detail?.agent;
    if (typeof agent !== "string" || !agent.trim()) continue;
    const arr = claimsByTask.get(e.taskId) ?? [];
    arr.push({ attempt: e.attempt ?? null, agent, at: e.at ?? 0 });
    claimsByTask.set(e.taskId, arr);
  }
  const harnessOf = (e) => {
    const direct = e?.detail?.harness ?? e?.detail?.agent;
    if (typeof direct === "string" && direct.trim()) return harnessOfAgent(direct);
    const claims = claimsByTask.get(e.taskId);
    if (!claims?.length) return null;
    if (e.attempt !== null && e.attempt !== undefined) {
      const hit = claims.find((c) => c.attempt === e.attempt);
      if (hit) return harnessOfAgent(hit.agent);
    }
    return harnessOfAgent(claims.reduce((a, b) => (b.at >= a.at ? b : a)).agent);
  };

  const from = now - windowMs;
  const acc = new Map();
  // 环境级秒死（风控/凭证，2026-12-16）：不走 settle，只留 task.retry_capped。
  // 计进 opening 桶——两者都表示「这条 harness 此刻出不了活」，只是死法不同；
  // 忙时偏置因此能在风控场景也生效（此前只看 settled，秒死对读数不可见）。
  for (const e of list) {
    if (e?.kind !== "task.retry_capped") continue;
    if (e?.detail?.reason !== "immediate_death") continue;
    if (Number.isFinite(e.at) && (e.at < from || e.at > now)) continue;
    const harness = harnessOfAgent(e?.detail?.harness ?? e?.detail?.agent ?? "");
    if (!harness) continue;
    const a = acc.get(harness) ?? { n: 0, timeout: 0, opening: 0 };
    a.n += 1;
    a.opening += 1;
    acc.set(harness, a);
  }
  for (const e of list) {
    if (e?.kind !== "task.settled") continue;
    if (Number.isFinite(e.at) && (e.at < from || e.at > now)) continue;
    const harness = harnessOf(e);
    if (!harness) continue;
    const a = acc.get(harness) ?? { n: 0, timeout: 0, opening: 0 };
    const reason = e?.detail?.evidenceRef?.rounds?.[0]?.reason ?? null;
    a.n += 1;
    if (reason === TIMEOUT_REASON) a.timeout += 1;
    else if (typeof reason === "string" && reason.startsWith(OPENING_PREFIX)) a.opening += 1;
    acc.set(harness, a);
  }

  const out = {};
  for (const harness of [...acc.keys()].sort()) {
    const a = acc.get(harness);
    out[harness] = {
      n: a.n,
      timeout: a.timeout,
      opening: a.opening,
      timeoutRate: a.n ? a.timeout / a.n : null,
      openingRate: a.n ? a.opening / a.n : null,
    };
  }
  return out;
}

/**
 * 派发优先序 → 偏置后的新顺序（不改输入数组）。
 * 阶梯首位（主力）的近窗 timeoutRate ≥ 阈值且样本 n ≥ minN 时，把次位提到首位；
 * 否则原序（含：数据空、样本不足、率不到阈值、主力已在首位/序只有一个）。
 * 阈值默认吃 `TIDE_BUSY_TIMEOUT_RATE`（坏值退回 0.4）。
 *
 * multi-harness（2026-12-19）：不再写死 doubao→claude。谁忙 = 序里首位（主力）
 * 的读数；偏到谁 = 序里的下一位。换 priority 一行就到另一家。
 */
export function preferHarness(order = [], health = {}, { busyTimeoutRate, minN = DEFAULT_MIN_N } = {}) {
  const list = Array.isArray(order) ? order : [];
  if (list.length < 2) return list;
  const primary = list[0];
  const alt = list[1];
  const now = health?.[primary];
  const threshold = Number.isFinite(busyTimeoutRate) ? busyTimeoutRate : busyTimeoutRateFromEnv();
  const min = Number.isFinite(minN) ? Math.floor(minN) : DEFAULT_MIN_N;
  if (!now || !Number.isFinite(now.n) || now.n < min) return list;
  if (!Number.isFinite(now.timeoutRate) || !(now.timeoutRate >= threshold)) return list;
  return [alt, ...list.filter((h) => h !== alt)];
}
