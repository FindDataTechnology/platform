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
// BLOCKED 记录；因此本模块只依赖一个**注入的** `readUsage(gatewayUserId)`。
// 生产读端由 `createGatewayUsageReader(admin)` 提供：admin 端口是 fd-payments
// 的凭据边界（gateway-admin.js），读端**不认识**任何 SUB2API_* 键；批量接线
// 由 `createUsageFeed({store, ledger, admin, accounts})` 收口，聚合读面
// `report()` 与回填读同一本账、同一维度（不另立游标表）。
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
      .filter((entry) => entry.kind === "consume" && entry.direction === "debit" && entry.dimension === dimension)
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

  /**
   * 聚合读面（tasks 2.4）：同一本账、同一维度（`usage:<day>`），只读不写。
   *
   *   appliedMinor   账本里这一天已入账的消费（consume ∩ usage:<day>）
   *   cumulativeMinor 网关的当日累计（给了 snapshot 才有；没给 = null）
   *   pendingMinor   累计 − 已入账：> 0 说明回填还没追上网关，< 0 是累计回退
   *
   * 「读不到网关」与「网关说 0」必须可区分：没有 snapshot 时 state=uncompared，
   * 绝不把缺席当成 0 兑现成一张平账。
   */
  async function report({ owner, day = null, snapshot = null } = {}) {
    if (typeof owner !== "string" || owner.trim() === "") {
      throw paymentsError("invalid-argument", "owner 必须是非空字符串");
    }
    const bucket = day ?? snapshot?.day ?? utcDay(clock());
    if (typeof bucket !== "string" || bucket.trim() === "") {
      throw paymentsError("invalid-argument", `day 必须是非空字符串（收到 ${JSON.stringify(bucket)}）`);
    }
    const dimension = usageDimension(bucket);
    const entries = (await store.listLedger(owner)).filter(
      (entry) => entry.kind === "consume" && entry.direction === "debit" && entry.dimension === dimension,
    );
    const appliedMinor = entries.reduce((total, entry) => total + entry.amount, 0);
    const base = { owner, day: bucket, dimension, appliedMinor, entryCount: entries.length };

    if (snapshot == null) {
      return { ...base, cumulativeMinor: null, pendingMinor: null, state: "uncompared" };
    }
    const cumulativeMinor = costToMinor(snapshot.todayActualCost ?? 0);
    const pendingMinor = cumulativeMinor - appliedMinor;
    return {
      ...base,
      cumulativeMinor,
      pendingMinor,
      state: pendingMinor === 0 ? "matched" : pendingMinor > 0 ? "backfill-pending" : "cumulative-regressed",
    };
  }

  return { ingest, run, report, appliedMinor };
}

/**
 * 生产读端（tasks 2.4 的接线）：把 fd-payments 的 admin 端口适配成批量回填要的
 * `readUsage(gatewayUserId)`。凭据只在端口内部解析（gateway-admin.js 是唯一
 * credential boundary），本函数不认识任何 SUB2API_* 键。
 *
 * 端口 degraded（没配 admin 键）⇒ 明确抛 `gateway-misconfigured`，而不是返回 0：
 * 把「读不到」当成「没花钱」是账务上最坏的一类假绿。`readUserUsageToday` 返回
 * null（网关没有该账户）原样透传，由 run() 记成 no-usage-snapshot。
 */
export function createGatewayUsageReader(admin) {
  if (!admin || typeof admin.readUserUsageToday !== "function") {
    throw paymentsError("gateway-misconfigured", "createGatewayUsageReader 需要 admin 端口（含 readUserUsageToday）");
  }
  return async function readUsage(gatewayUserId) {
    if (typeof admin.degraded === "function" && admin.degraded()) {
      throw paymentsError("gateway-misconfigured", "网关 admin 凭据未配置（fd-payments 端口 degraded），usage 读不到");
    }
    return admin.readUserUsageToday(gatewayUserId);
  };
}

/**
 * 接线（tasks 2.4）：账户表 + 生产读端 + 回填内核 + 聚合读面，收成一个对象。
 * 组合根（fd-payments 服务或运行它的进程）只需要给 store / ledger / admin 端口
 * 与账户来源；这里**不**持有账户映射（owner → sub2api userId 的解析归调用方，
 * 本批次不猜）。
 *
 * accounts 可以是数组，也可以是返回数组的 async 函数（每次 run 重新取，账户
 * 变更不需要重建 feeder）；单账户失败由 run() 逐条如实记录，不拖累其他人。
 *
 * `dayOf` 决定桶标签，**必须与读端「today」同口径**（sub2api 自己的时区）。
 * 默认的 UTC 日只是确定的退路，不是正确答案——组合根知道网关时区时应当传入；
 * 账户自带 `day` 时以账户为准（跨日补账/重放历史快照用）。
 */
export function createUsageFeed({
  store,
  ledger,
  admin = null,
  readUsage = null,
  accounts = [],
  dayOf = utcDay,
  clock = () => Date.now(),
} = {}) {
  const backfill = createUsageBackfill({ store, ledger, clock });
  const reader = readUsage ?? (admin ? createGatewayUsageReader(admin) : null);
  if (typeof reader !== "function") {
    throw paymentsError("invalid-argument", "createUsageFeed 需要 admin 端口（或显式 readUsage 读端）");
  }
  if (typeof dayOf !== "function") {
    throw paymentsError("invalid-argument", "dayOf 必须是函数（day: string => string）");
  }

  async function accountList(override) {
    const source = override ?? accounts;
    const list = typeof source === "function" ? await source() : source;
    return Array.isArray(list) ? list : [];
  }

  async function run({ accounts: override = null } = {}) {
    const bucket = dayOf(clock());
    if (typeof bucket !== "string" || bucket.trim() === "") {
      throw paymentsError("invalid-argument", `dayOf 必须返回非空 day（收到 ${JSON.stringify(bucket)}）`);
    }
    const list = (await accountList(override)).map((account) => ({ ...account, day: account?.day ?? bucket }));
    return backfill.run({ accounts: list, readUsage: reader });
  }

  return { run, ingest: backfill.ingest, report: backfill.report, appliedMinor: backfill.appliedMinor };
}
