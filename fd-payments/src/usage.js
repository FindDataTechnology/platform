// ── 消费流水回填（tasks 2.4 的账本内核）──────────────────────────────────────
//
// design D3：消费扣减由 sub2api 按真实用量扣（它是额度执行体），钱包侧的
// `consume` 流水**从它的 usage 读端回填**——钱包不是第二本计费账，而是同一笔
// 消费在「钱」这一侧的归属，于是对账恒等式仍然只有一本账可核。
//
// 快照形状取本仓唯一存在的 usage 读端（lib/sub2api-admin.js#readUserUsageToday，
// 上游 usage_log_types.go）：
//
//   { todayActualCost: Number, totalActualCost: Number }   // USD，当日**累计**
//
// 「真实 usage 事件」（推送/webhook 形状）在本机不可得，见 tasks.md 2.4 的
// BLOCKED 记录；因此本模块只依赖一个**注入的** `readUsage(gatewayUserId)`，
// 接线（把 server/sub2api-usage.js 的读面指过来）留在组合根，属 §8.2。
//
// 三条不变式（test/usage.test.mjs 逐条钉住）：
//   1. 快照是累计值 ⇒ 只入账**差额**；同一快照重放不写第二笔。
//   2. 幂等键按累计值派生（`usage:<owner>:<day>:<累计分>`）——不同的快照天然
//      不同的键，重放的快照落到同一笔账。
//   3. usage 已经在网关侧扣过 ⇒ `needs_push: false`。再推一次 subtract 就是
//      双扣；这条一旦写错，额度桥会把真实消费再扣一遍。
//
// 跨日：`day` 是**桶标签**，必须与读端的「today」同一口径（sub2api 自己的时区）。
// 调用方给了就用调用方的，没给才退到 UTC 日——退路是确定的，但仍然只是退路。
import { paymentsError } from "./errors.js";

/** 读端给的是 JSON number（USD）——这里是唯一的浮点边界，四舍五入到分。 */
export function costToMinor(value, label = "usage cost") {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) {
    throw paymentsError("invalid-amount", `${label} 必须是非负有限数（收到 ${JSON.stringify(value)}）`);
  }
  const minor = Math.round(n * 100);
  if (!Number.isSafeInteger(minor)) throw paymentsError("invalid-amount", `${label} 超出安全整数范围：${value}`);
  return minor;
}

export const usageDimension = (day) => `usage:${day}`;

export function utcDay(at = Date.now()) {
  return new Date(at).toISOString().slice(0, 10);
}

export function createUsageBackfill({ store, ledger, clock = () => Date.now() } = {}) {
  if (typeof store?.listLedger !== "function" || typeof ledger?.debit !== "function") {
    throw paymentsError("invalid-argument", "usage 回填需要 store（listLedger）与 ledger（debit）");
  }

  /**
   * 已入账的当日累计（分）：从**同一本账**按 dimension 归桶求和。
   * 刻意不另立「游标表」——多一张表就多一处能与账本对不上的地方。
   */
  async function appliedMinor(owner, day) {
    const dimension = usageDimension(day);
    const entries = await store.listLedger(owner);
    return entries
      .filter((entry) => entry.kind === "consume" && entry.dimension === dimension)
      .reduce((total, entry) => total + entry.amount, 0);
  }

  /** 单账户一次回填：快照 → 差额 → consume 流水。没有新增就不写账。 */
  async function ingest({ owner, snapshot, day = null, ref = "" } = {}) {
    if (typeof owner !== "string" || owner.trim() === "") {
      throw paymentsError("invalid-argument", "owner 必须是非空字符串");
    }
    if (!snapshot || typeof snapshot !== "object") {
      throw paymentsError("invalid-argument", "snapshot 必须是 usage 读端返回的对象");
    }
    const bucket = day ?? snapshot.day ?? utcDay(clock());
    if (typeof bucket !== "string" || bucket.trim() === "") {
      throw paymentsError("invalid-argument", `day 必须是非空字符串（收到 ${JSON.stringify(bucket)}）`);
    }
    const cumulative = costToMinor(snapshot.todayActualCost ?? 0);
    const applied = await appliedMinor(owner, bucket);
    const delta = cumulative - applied;

    if (delta === 0) {
      return { recorded: false, reason: "no-new-usage", owner, day: bucket, cumulativeMinor: cumulative, appliedMinor: applied };
    }
    if (delta < 0) {
      // 累计值回退 = 读端重算/重置了当日桶。账本不猜（不写负数、不冲正）：
      // 如实报出，交给对账与人工判断。
      return {
        recorded: false,
        reason: "cumulative-regressed",
        owner,
        day: bucket,
        cumulativeMinor: cumulative,
        appliedMinor: applied,
        deltaMinor: delta,
      };
    }

    const posting = await ledger.debit({
      owner,
      amount: delta,
      dimension: usageDimension(bucket),
      ref,
      idempotencyKey: `usage:${owner}:${bucket}:${cumulative}`,
      metadata: { source: "sub2api-usage", cumulativeMinor: cumulative, deltaMinor: delta },
    });
    return {
      recorded: true,
      owner,
      day: bucket,
      cumulativeMinor: cumulative,
      appliedMinor: applied,
      deltaMinor: delta,
      entry: posting.entry,
      balance: posting.balance,
      replayed: posting.replayed,
    };
  }

  /**
   * 批量回填：账户表（owner + gatewayUserId）+ 注入的读端。
   * 单账户失败不拖累其他账户；失败**如实列出**（code/reason），永不静默跳过。
   */
  async function run({ accounts = [], readUsage } = {}) {
    if (typeof readUsage !== "function") {
      throw paymentsError("invalid-argument", "run 需要 readUsage(gatewayUserId) 读端");
    }
    const results = [];
    for (const account of accounts) {
      const { owner, gatewayUserId = null, day = null } = account ?? {};
      try {
        if (gatewayUserId == null) throw paymentsError("invalid-argument", "账户缺少 gatewayUserId（无法读 usage）");
        const snapshot = await readUsage(gatewayUserId);
        if (!snapshot) {
          results.push({ owner, recorded: false, reason: "no-usage-snapshot" });
          continue;
        }
        results.push(await ingest({ owner, snapshot, day }));
      } catch (error) {
        results.push({
          owner,
          recorded: false,
          code: error?.code ?? "usage-backfill-failed",
          reason: String(error?.message ?? error),
        });
      }
    }
    return {
      attempted: results.length,
      recorded: results.filter((result) => result.recorded).length,
      skipped: results.filter((result) => !result.recorded).length,
      results,
    };
  }

  return { ingest, run, appliedMinor };
}
