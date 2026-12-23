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
// 四条不变式（test/usage.test.mjs 逐条钉住）：
//   1. 快照是累计值 ⇒ 只入账**差额**；同一快照重放不写第二笔。
//   2. 幂等键按累计值派生（`usage:<owner>:<day>:<累计分>`）——不同的快照天然
//      不同的键，重放的快照落到同一笔账。
//   3. usage 已经在网关侧扣过 ⇒ `needs_push: false`。再推一次 subtract 就是
//      双扣；这条一旦写错，额度桥会把真实消费再扣一遍。
//   4. 并发回填同一账户同一天**只扣一次**：「读已入账 → 算差额 → 写流水」由
//      feed 级单条 promise 链包成一个原子决策（drain tick 与 HTTP 回填共用）。
//      单进程内的保证；多副本由事务内 `tx.lockOwner(owner)` 串行（Postgres =
//      `pg_advisory_xact_lock`）。唯一约束兜不住这一条：幂等键按累计值派生，
//      两个副本读到不同累计各写一笔时键天然不同（旧注释把它说成兜底，是错的）。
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

/**
 * 一次批量回填结果「算不算健康」——**唯一**判定口。
 *
 * 两个读者共用这一份：排水探针（`service.usageDrainStatus`）与 HTTP
 * `POST /usage/backfill`。分开写会让同一条事实出现两种口径：账户在网关侧全被
 * 删掉时，探针报红（`no-usage-snapshot`），而只判状态码的脚本把 200 记成
 * 「回填成功」——回填静默停摆，网关照扣、账本永远少记。
 *
 * 判红的口径是「没有一个账户产出可用快照」，不是「全被同一类原因命中」：
 * 一半读端抛错、一半网关查不到（reason=all-accounts-stalled）同样是整体停摆，
 * 旧实现只在 failed===0 时看 noSnapshot，这种混合态会被判绿。
 *
 * 只判账户级结果；「没配账户」「还没跑过」「停滞」是循环形态，不在这里判。
 */
export function backfillHealth(result = {}) {
  const attempted = Number(result?.attempted ?? 0);
  const failed = Number(result?.failed ?? 0);
  const noSnapshot = Number(result?.noSnapshot ?? 0);
  if (attempted > 0 && failed >= attempted) return { ok: false, reason: "all-accounts-failed" };
  // 「一个账户都没产出可用快照」就是停摆，不论原因是读端抛错还是网关侧查不到。
  // 旧判定要求 failed === 0 才看 noSnapshot：一半账户读失败、一半账户在网关侧
  // 消失时（failed 1 + noSnapshot 1 / attempted 2），每一轮 recorded=0 却被判绿，
  // 探针与只判状态码的脚本一起假绿——网关照扣、账本永远少记。
  // 两类结果的捕获取态互斥（code 与 no-usage-snapshot 不会同时出现在一条结果上），
  // 所以 failed + noSnapshot <= attempted，相加即「没产出快照的账户数」。
  if (attempted > 0 && failed + noSnapshot >= attempted) {
    return failed === 0
      ? { ok: false, reason: "no-usage-snapshot" }
      : { ok: false, reason: "all-accounts-stalled" };
  }
  return { ok: true, reason: null };
}

/**
 * 上游 `todayActualCost` 是必填项：缺失（字段改名 / 降级返回 `{}` / null）时**抛**，
 * 不兑现成 0。「读不到」与「网关说今天花了 0」必须可区分——把前者当后者，
 * 一整天的消费会静默消失在对账表里（审核 round 2 的 should-fix 2）。
 * 显式 0 仍然合法（真没花钱）。
 */
export function todayCostMinor(snapshot, label = "snapshot.todayActualCost") {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw paymentsError("invalid-argument", `${label} 必须来自 usage 快照对象（收到 ${JSON.stringify(snapshot)}）`);
  }
  if (snapshot.todayActualCost == null) {
    throw paymentsError(
      "invalid-argument",
      `${label} 缺失（快照键：${Object.keys(snapshot).join(", ") || "空"}）——读不到不等于没花钱`,
    );
  }
  return costToMinor(snapshot.todayActualCost, label);
}

export function createUsageBackfill({ store, ledger, clock = () => Date.now() } = {}) {
  if (typeof store?.listLedger !== "function" || typeof ledger?.debit !== "function") {
    throw paymentsError("invalid-argument", "usage 回填需要 store（listLedger）与 ledger（debit）");
  }

  // 串行链：`ingest` 的「读已入账 → 算差额 → 写流水」必须是一个原子决策。
  // 没有这条链时，两个并发回填都读到 applied=0，各写一笔（幂等键按各自累计值
  // 派生，天然不冲突），同一天的用量被扣两次。drain 的 tick 与 HTTP 回填走
  // 同一个 feed，因此共用这一条链。跨进程/多副本的同一不变式只能靠 store 的
  // 唯一约束兜底（tasks §8.1/§8.4），本锁不假装做到那一步。
  let serialTail = Promise.resolve();
  function serialize(task) {
    const result = serialTail.then(task, task);
    serialTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * 已入账的当日累计（分）：从**同一本账**按 dimension 归桶求和。
   * 刻意不另立「游标表」——多一张表就多一处能与账本对不上的地方。
   * `exec` = 事务句柄（回填时传入），让「读已入账」与「写差额」同一原子步。
   */
  async function appliedMinor(owner, day, exec = store) {
    const dimension = usageDimension(day);
    const entries = await exec.listLedger(owner);
    return entries
      .filter((entry) => entry.kind === "consume" && entry.direction === "debit" && entry.dimension === dimension)
      .reduce((total, entry) => total + entry.amount, 0);
  }

  /** 单账户一次回填的决策体：快照 → 差额 → consume 流水。没有新增就不写账。 */
  async function ingestLocked({ owner, snapshot, day = null, ref = "" } = {}) {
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
    const cumulative = todayCostMinor(snapshot);

    // 「读已入账 + 写差额」必须同一个原子步：分开做时两个并发回填都读到
    // applied=0，各写一笔（幂等键按各自累计派生，天然不冲突），同一段用量被扣两次。
    // 进程内由上面的串行链兜住；跨进程（多副本）靠事务内的 owner 级锁——
    // 没有这把锁时，两个副本会各自读到 applied=0、各写 25/60（键不同），共扣 85。
    return store.transaction(async (tx) => {
      if (tx && typeof tx.lockOwner === "function") await tx.lockOwner(owner);
      const applied = await appliedMinor(owner, bucket, tx);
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

      const posting = await ledger.debit(
        {
          owner,
          amount: delta,
          dimension: usageDimension(bucket),
          ref,
          idempotencyKey: `usage:${owner}:${bucket}:${cumulative}`,
          metadata: { source: "sub2api-usage", cumulativeMinor: cumulative, deltaMinor: delta },
        },
        tx,
      );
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
    });
  }

  /**
   * 单账户一次回填（对外入口）：决策体按到达顺序串行执行。
   * 并发调用（drain tick / HTTP 回填 / 直接 ingest）共用同一条链。
   */
  function ingest(args) {
    return serialize(() => ingestLocked(args));
  }

  /**
   * 批量回填：账户表（owner + gatewayUserId）+ 注入的读端。
   * 单账户失败不拖累其他账户；失败**如实列出**（code/reason），永不静默跳过。
   */
  async function run({ accounts = [], readUsage } = {}) {
    if (typeof readUsage !== "function") {
      throw paymentsError("invalid-argument", "run 需要 readUsage(gatewayUserId) 读端");
    }
    if (!Array.isArray(accounts)) {
      throw paymentsError("invalid-argument", `accounts 必须是数组（收到 ${JSON.stringify(accounts)}）`);
    }
    const results = [];
    for (const [index, account] of accounts.entries()) {
      if (!account || typeof account !== "object" || Array.isArray(account)) {
        results.push({
          index,
          recorded: false,
          code: "invalid-argument",
          reason: `账户项必须是对象（收到 ${JSON.stringify(account)}）`,
        });
        continue;
      }
      const { owner, gatewayUserId = null, day = null } = account;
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
    const recorded = results.filter((result) => result.recorded).length;
    // `skipped` 是「没写成」的总数，但它把三种完全不同的状态混在一起：
    //   failed      读端/账本抛错（含快照缺字段）—— 健康度必须看它
    //   noNewUsage  读到了、账已追上（no-new-usage / cumulative-regressed）—— 正常
    //   noSnapshot  网关没有该账户（null）—— 需要人看，但不是异常
    // 探针 `ok` 只靠 skipped 判会假绿：读端对所有账户都抛错时，skipped 照样等于
    // attempted（审核 round 2 的 must-fix 1）。
    const failed = results.filter((result) => result.code != null).length;
    const noNewUsage = results.filter(
      (result) => result.reason === "no-new-usage" || result.reason === "cumulative-regressed",
    ).length;
    const noSnapshot = results.filter((result) => result.reason === "no-usage-snapshot").length;
    return {
      attempted: results.length,
      recorded,
      skipped: results.length - recorded,
      failed,
      noNewUsage,
      noSnapshot,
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
    const cumulativeMinor = todayCostMinor(snapshot);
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
    if (override != null && typeof override !== "function" && !Array.isArray(override)) {
      throw paymentsError(
        "invalid-argument",
        `accounts 必须是账户数组或返回数组的函数（收到 ${typeof override}）——非数组不是「没有账户」`,
      );
    }
    const source = override ?? accounts;
    const list = typeof source === "function" ? await source() : source;
    if (!Array.isArray(list)) {
      throw paymentsError("invalid-argument", `accounts 解析结果必须是数组（收到 ${JSON.stringify(list)}）`);
    }
    return list;
  }

  const RUN_KEYS = new Set(["accounts"]);

  async function run(options = {}) {
    // 回填是写钱的操作：入参写错必须响亮失败。字段名写错（account vs accounts）
    // 若被静默忽略，运维会读成「今天没量」，或者更糟——以为只补一个账户，
    // 实际按配置的全量账户回填、扣了所有人。
    if (options === null || typeof options !== "object" || Array.isArray(options)) {
      throw paymentsError("invalid-argument", `usage 回填参数必须是对象（收到 ${JSON.stringify(options)}）`);
    }
    const unknown = Object.keys(options).filter((key) => !RUN_KEYS.has(key));
    if (unknown.length > 0) {
      throw paymentsError("invalid-argument", `未知的 usage 回填参数：${unknown.join(", ")}（只接受 accounts）`);
    }
    const bucket = dayOf(clock());
    if (typeof bucket !== "string" || bucket.trim() === "") {
      throw paymentsError("invalid-argument", `dayOf 必须返回非空 day（收到 ${JSON.stringify(bucket)}）`);
    }
    const list = (await accountList(options.accounts ?? null)).map((account) => {
      if (!account || typeof account !== "object" || Array.isArray(account)) {
        throw paymentsError("invalid-argument", `账户项必须是对象（收到 ${JSON.stringify(account)}）`);
      }
      return { ...account, day: account.day ?? bucket };
    });
    return backfill.run({ accounts: list, readUsage: reader });
  }

  /**
   * 聚合读面（feed 形态）：默认桶必须与回填**同一口径**。
   *
   * 回填（`run`）把 consume 记到 `usage:<dayOf(clock())>`；读面若不传 `day` 时退到
   * UTC 日，跨过 UTC 零点的那几个小时里会去查**昨天**的桶，把已追平的账读成
   * `backfill-pending`（审核 round 3 的 must-fix 1）。优先级：
   * 显式 `day` > 快照自带 `day` > `dayOf(clock())`——UTC 日只剩 `dayOf` 自己的退路。
   */
  function report(args = {}) {
    const day = args?.day ?? args?.snapshot?.day ?? dayOf(clock());
    return backfill.report({ ...args, day });
  }

  // `read` 只在读面需要「网关此刻的累计」时用（聚合报告的 snapshot 由调用方决定要不要取）：
  // 取不到就抛，不在这里替调用方把缺席兑现成 0。
  // `store` / `ledger` 暴露出来只为一件事：组合根（service.js）能断言注入的 feed
  // 与服务的账本同源——回填落到第二本账是账务上最隐蔽的一类假绿。
  return {
    run,
    // 单账户回填：与 `run` 同一桶口径（`dayOf`），否则直调 ingest 会把流水记到
    // UTC 桶、读面按网关日读不到——两种口径混在一本账里，对账表会自相矛盾。
    ingest: (args = {}) => backfill.ingest({ ...args, day: args?.day ?? args?.snapshot?.day ?? dayOf(clock()) }),
    report,
    appliedMinor: backfill.appliedMinor,
    read: reader,
    store,
    ledger,
  };
}
