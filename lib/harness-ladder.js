/**
 * harness-ladder — 从配置派生的 harness 阶梯（multi-harness 机制的单一真源）。
 *
 * 病（用户 2026-12-19 点破，反复出现）：「怎么能够写死啊……应该要实现 harness
 * 的可配置化啊，怎么能写死？」系统里有 8 处把 `"claude"` / `"doubao"` 当字面量：
 *   · no-deliverable-escalation 的 ESCALATE_TO="claude"
 *   · harness-health 的 BUSY_HARNESS="doubao" / FAST_HARNESS="claude"
 *   · dispatch-policy 的 BUILTIN_DEFAULT_RULES 里的 harness
 *   · batch-plan 的批默认 → "doubao"
 *   · drive / slot-worker / slot-runner / tide.mjs 的缺省 → "doubao"
 * 换个主力 harness 要改 8 个文件、发版，第三家 harness 根本进不来。
 *
 * 修法：把「谁是主力、谁是备胎、换人到谁、忙时偏好谁」全部从 `~/.facet/harness.json`
 * 的 `priority` 顺序派生。priority 是唯一真源——它是人可见、可改、随看板改的数据，
 * 不是代码。改一行 priority，换人阶梯/批默认/各级缺省全跟着走，零代码改动。
 *
 *   priority = ["doubao", "claude"]  →  主力 doubao，换人/忙时偏到 claude
 *   priority = ["codex", "qwen", "claude"]  →  主力 codex，换人 codex→qwen→claude
 *
 * 纯函数、零 IO、零进程状态——node --test 直接覆盖。
 */

/**
 * 默认阶梯（无配置时的兜底）：与 harness.json 的缺省一致（doubao 主、claude 备）。
 * 任意模块在「调用方没给 ladder」时用它，保证行为与引入本机制之前逐值等价。
 */
export const DEFAULT_LADDER = Object.freeze({ priority: Object.freeze(["doubao-cdp", "doubao-acp", "claude-acp"]) });

/** 阶梯顺序：priority 去重保序；末尾补 fallback（若它不在其中且非空）。 */
export function harnessOrder({ priority = [], fallback = null } = {}) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(priority) ? priority : []) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const name = raw.trim();
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  const fb = typeof fallback === "string" && fallback.trim() ? fallback.trim() : null;
  if (fb && !seen.has(fb)) out.push(fb);
  return out;
}

/**
 * 卡的落点 harness：阶梯里第一个「可用」的，否则第一个；空阶梯 → null。
 * available=null/未给 = 全可用（只看顺序）。
 */
export function primaryHarness({ priority = [], fallback = null, available = null } = {}) {
  const order = harnessOrder({ priority, fallback });
  if (order.length === 0) return null;
  if (Array.isArray(available)) {
    const have = new Set(available);
    const hit = order.find((h) => have.has(h));
    if (hit) return hit;
  }
  return order[0];
}

/**
 * `current` 在阶梯里的下一个「不同」harness（换人/忙时偏置的目标）。
 * 不到末尾 → 下一个；已在末尾 / 不在阶梯里 → null（没有下一步可迈）。
 * 不 wrap——阶梯走完就是「无人可换」，交给 dispatch_exhausted。
 */
export function nextHarness(current, { priority = [], fallback = null } = {}) {
  const order = harnessOrder({ priority, fallback });
  const cur = typeof current === "string" && current.trim() ? current.trim() : null;
  if (!cur) return order[0] ?? null;
  const i = order.indexOf(cur);
  if (i === -1) return order[0] ?? null; // 不在阶梯里：从阶梯头开始（视作未分配）
  return order[i + 1] ?? null;
}

/** 换人目标（空转换人/超时换人/阶梯耗尽判定共用）：nextHarness 的别名，语义专名。 */
export function escalationTarget(current, { priority = [], fallback = null } = {}) {
  return nextHarness(current, { priority, fallback });
}

/** 阶梯终点 harness（换人到底 = 已在终点 = 耗尽）。空阶梯 → null。 */
export function ladderEnd({ priority = [], fallback = null } = {}) {
  const order = harnessOrder({ priority, fallback });
  return order.length ? order[order.length - 1] : null;
}

/** `current` 是不是阶梯终点（换人到头 = dispatch 阶梯耗尽）。 */
export function isLadderEnd(current, { priority = [], fallback = null } = {}) {
  const cur = typeof current === "string" && current.trim() ? current.trim() : null;
  const end = ladderEnd({ priority, fallback });
  return cur !== null && end !== null && cur === end;
}

/**
 * 忙时偏置目标：`current` 忙时改派哪个。语义上「往前挪一档」——优先用阶梯里
 * current 之后的下一个；current 已是终点或无阶梯 → null（不偏置，交给配额闸）。
 */
export function alternateHarness(current, opts = {}) {
  return nextHarness(current, opts);
}

/** 小时窗上限：仅有限正数算数；Infinity / "unlimited" / 缺省 = 不限。 */
function windowCapOf(perHourFor, name) {
  const n = perHourFor?.[name];
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : Infinity;
}

/**
 * 按小时窗选 harness（push 轮级选择与 pull 槽位派 lane 共用的单一规则）。
 * `opened >= cap - 2`（cap<=2 时为 cap）算 nearFull；主力满时沿 priority 找
 * 第一个有凭据且有窗余量的 harness；无人可换时返回 primary（让 admit 诚实
 * 报窗口拒绝），不硬切到满窗的 harness。
 */
export function pickHarnessForWindow({ primary, priority = [], perHourFor = {}, openedInWindow = {}, creds = {} } = {}) {
  const nearFull = (name) => {
    const cap = windowCapOf(perHourFor, name);
    if (!Number.isFinite(cap)) return false;
    return (Number(openedInWindow?.[name]) || 0) >= (cap > 2 ? cap - 2 : cap);
  };
  if (!nearFull(primary)) return primary;
  for (const name of priority) {
    if (name === primary || creds[name] !== true || nearFull(name)) continue;
    return name;
  }
  return primary;
}
