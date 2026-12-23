// ── 服务门面（D6 的对外稳定接口，进程内形态）────────────────────────────────
//
// 业务模块（packs / 业务线 / 市场 / 部署闸）只调这里，不碰渠道、不碰网关 admin
// 凭据。HTTP 形态在 ./http-api.js，两者调的是同一组方法——不维护第二套语义。
//
// 组合方式刻意是「注入」：store（内存 / Postgres）、gateway（sub2api 适配 / 测试
// spy）、channels（epay 配置 / 未配置）都是入参。生产换实现不改上层一行。
import { createMemoryStore } from "./store/memory.js";
import { createLedger } from "./ledger.js";
import { createQuotaBridge } from "./quota-bridge.js";
import { createChannels } from "./channels/index.js";
import { createTopupService } from "./topup.js";
import { createSplitService } from "./split.js";
import { createReconciler } from "./reconcile.js";
import { createUsageFeed, utcDay } from "./usage.js";
import { assertMinor } from "./money.js";
import { paymentsError } from "./errors.js";
import { normalizeGatewayUserId } from "./store/posting.js";

const requireKey = (value, label) => {
  if (typeof value !== "string" || value.trim() === "") {
    throw paymentsError("invalid-argument", `${label} 必填（钱的操作不接受无幂等键的写）`);
  }
  return value;
};

// usage 配置的允许键：账本节点（store / ledger）与时钟由服务自己注入，配置
// 只能描述「读端 + 账户表 + 桶标签」。多一个键就拒——静默忽略等于让运维以为
// 改生效了，实际跑的是默认值。
const USAGE_CONFIG_KEYS = ["admin", "readUsage", "accounts", "dayOf"];

function pickUsageConfig(config) {
  if (config === null || typeof config !== "object" || Array.isArray(config)) {
    throw paymentsError("invalid-argument", `usage 配置必须是对象（收到 ${JSON.stringify(config)}）`);
  }
  const unknown = Object.keys(config).filter((key) => !USAGE_CONFIG_KEYS.includes(key));
  if (unknown.length > 0) {
    throw paymentsError(
      "invalid-argument",
      `usage 配置不接受 ${unknown.join(", ")}：只允许 ${USAGE_CONFIG_KEYS.join(" / ")}；store/ledger 由服务提供（只允许一本账）`,
    );
  }
  return {
    admin: config.admin ?? null,
    readUsage: config.readUsage ?? null,
    accounts: config.accounts ?? [],
    dayOf: config.dayOf ?? utcDay,
  };
}

export function createPaymentsService({
  store = createMemoryStore(),
  gateway,
  channels: channelConfig = {},
  clock = () => Date.now(),
  idFactory,
  platformOwner = "platform",
  defaultShareRate = 0.3,
  usage: usageConfig = null,
  usageFeed: injectedUsageFeed = null,
} = {}) {
  const ledger = createLedger({ store, clock });
  const bridge = createQuotaBridge({ store, gateway });
  const channelRegistry = createChannels(channelConfig);
  const topup = createTopupService({ store, ledger, bridge, channels: channelRegistry, idFactory });
  const splits = createSplitService({ store, ledger, platformOwner, defaultShareRate });
  const reconciler = createReconciler({ store, clock });

  // tasks 2.4 的接线：回填必须用**同一本账**（同一个 store + ledger）。所以默认由
  // 本服务用自己的账本节点把注入的 admin 端口 / 读端包成 feed；组合根若已经建好
  // feed（例如测试要自己驱动），也可直接注入——两条路只允许一本账。
  //
  // usage 配置只挑已知键：store / ledger 由服务提供，不允许被配置覆盖（否则
  // consume 落到第二本 store，`GET /wallet` 看不到这笔消费，余额「对得上」但钱
  // 已经被扣了）。未知键（含拼错的 dayOff）一律拒绝，不静默退到默认值。
  const usageFeed = injectedUsageFeed ?? (usageConfig == null ? null : createUsageFeed({ store, ledger, clock, ...pickUsageConfig(usageConfig) }));
  if (injectedUsageFeed && (injectedUsageFeed.store !== store || injectedUsageFeed.ledger !== ledger)) {
    throw paymentsError(
      "invalid-argument",
      "注入的 usageFeed 与服务的 store/ledger 不同源：回填必须落同一本账（拒绝第二本账）",
    );
  }
  const drain = { handle: null };

  const quotaOf = (attempt) =>
    attempt.status === "synced"
      ? { status: "synced" }
      : { status: "pending", reason: attempt.error ?? "额度桥尚未推送", attempts: attempt.row?.attempts };

  /** 读面：余额、可用（已同步网关）、挂账、应收、流水、额度同步状态。 */
  async function getWallet(owner) {
    if (typeof owner !== "string" || owner.trim() === "") {
      throw paymentsError("invalid-argument", "owner 必须是非空字符串");
    }
    const [wallet, entries, quota] = await Promise.all([
      store.getWallet(owner),
      store.listLedger(owner),
      bridge.read(owner),
    ]);
    const pendingReceivables = entries
      .filter((entry) => entry.kind === "split" && entry.direction === "credit" && entry.status === "pending")
      .reduce((total, entry) => total + entry.amount, 0);
    const balance = wallet?.balance ?? 0;
    return {
      owner,
      balance,
      available: balance - quota.parked,
      parked: quota.parked,
      pendingReceivables,
      quota: { pending: quota.pending, rows: quota.rows },
      entries: entries.slice(-100),
      entryCount: entries.length,
    };
  }

  /**
   * 充值类入账（渠道回调之外的来源：兑换码 / 手工）。钱包入账 + 额度同步意图
   * 同事务落库，提交后才推网关——与回调路径同一秩序。
   *
   * 「要不要推网关」以**账本行落库的 needs_push** 为准，不以本次调用参数为准：
   * 同一幂等键重放时 payload 里的 needsPush 可能被改（false → true），若照本次
   * 参数下发意图，账本判定为重放、余额不变，网关却被加了一次额度——正是 design
   * D2 说「不可能」的「网关成功而钱包失败」。重放只能沿用第一次落库的意图。
   */
  async function deposit({ owner, gatewayUserId = null, amount, dimension = "manual", ref = "", idempotencyKey, needsPush = true } = {}) {
    assertMinor(amount);
    requireKey(idempotencyKey, "idempotencyKey");
    const target = normalizeGatewayUserId(gatewayUserId);
    const outcome = await store.transaction(async (tx) => {
      const credited = await ledger.credit({ owner, amount, dimension, ref, idempotencyKey, needsPush }, tx);
      const push = credited.entry.needs_push === true
        ? await bridge.intend({ owner, gatewayUserId: target, amount, operation: "add", ledgerKey: idempotencyKey, ref }, tx)
        : null;
      return { credited, push };
    });
    let quota = { status: "not-applicable" };
    if (outcome.push) quota = quotaOf(await bridge.attempt(outcome.push.row));
    return {
      ok: true,
      credited: !outcome.credited.replayed,
      replayed: outcome.credited.replayed,
      entry: outcome.credited.entry,
      balance: outcome.credited.balance,
      quota,
    };
  }

  /** 兑换码兜底（spec 6.2）：在线渠道全挂时仍可入账；同一兑换码重放不双记。 */
  async function redeem({ owner, code, amount, gatewayUserId = null } = {}) {
    requireKey(code, "code");
    return deposit({ owner, gatewayUserId, amount, dimension: "redeem", ref: code, idempotencyKey: `redeem:${code}` });
  }

  /** 手工入账（运营侧），幂等键由调用方给。 */
  async function manualCredit({ owner, amount, gatewayUserId = null, idempotencyKey, note = "" } = {}) {
    requireKey(idempotencyKey, "idempotencyKey");
    return deposit({ owner, gatewayUserId, amount, dimension: "manual", ref: note, idempotencyKey });
  }

  /** 业务扣减（consume）：部署闸 / 回合结算 / MCP 超额都走这里。 */
  async function debit({ owner, amount, dimension = "", ref = "", idempotencyKey } = {}) {
    return ledger.debit({ owner, amount, dimension, ref, idempotencyKey });
  }

  /**
   * 退款 / 冲正：钱包反向出账（consume 流水，dimension=refund:<ref>），
   * 额度桥反向 subtract。桥失败 → 挂账行 operation=subtract，可用余额不变、
   * 账面余额已减——读面能看出「网关还没扣回去」。
   */
  async function refund({ owner, amount, ref = "", gatewayUserId = null, idempotencyKey } = {}) {
    assertMinor(amount);
    requireKey(idempotencyKey, "idempotencyKey");
    const target = normalizeGatewayUserId(gatewayUserId);
    const ledgerKey = `refund:${idempotencyKey}`;
    const outcome = await store.transaction(async (tx) => {
      const debited = await ledger.debit(
        { owner, amount, dimension: `refund:${ref}`, ref, idempotencyKey: ledgerKey, needsPush: true },
        tx,
      );
      // 同 deposit：意图以落库行为准。refund 自己建的账本行恒为 needs_push=true；
      // 若同键行是别的调用方以 needsPush:false 建的，就以那条行的事实为准，不二次翻案。
      const push = debited.entry.needs_push === true
        ? await bridge.intend({ owner, gatewayUserId: target, amount, operation: "subtract", ledgerKey, ref }, tx)
        : null;
      return { debited, push };
    });
    return {
      ok: true,
      debited: !outcome.debited.replayed,
      entry: outcome.debited.entry,
      balance: outcome.debited.balance,
      quota: outcome.push ? quotaOf(await bridge.attempt(outcome.push.row)) : { status: "not-applicable" },
    };
  }

  async function split(input) {
    requireKey(input?.idempotencyKey, "idempotencyKey");
    return splits.split(input);
  }

  async function settleMarket(input) {
    return splits.settleMarket(input ?? {});
  }

  /** 市场成交的拒付/裁定退款：结算腿的反向（同一本账，幂等键带 `:refund:`）。 */
  async function refundMarket(input) {
    return splits.refundMarket(input ?? {});
  }

  async function deliverSupplierShare(input) {
    return splits.deliverSupplierShare(input ?? {});
  }

  async function dimensionReport(owner) {
    return splits.dimensionReport(owner);
  }

  async function createTopupIntent(input) {
    return topup.createIntent(input ?? {});
  }

  async function handlePaymentCallback(input) {
    return topup.handleCallback(input ?? {});
  }

  async function retryQuotaPushes(owner) {
    return bridge.retryPending({ owner });
  }

  /** 对账：不平时抛 reconcile-mismatch（HTTP 层映射 409）。 */
  async function reconcile(owner) {
    return reconciler.assert(owner);
  }

  async function checkReconcile(owner) {
    return reconciler.report(owner);
  }

  // ── usage 回填门面（tasks 2.4 的接线面：内核在 usage.js，这里只做服务门面）──
  //
  // 没有接线就**拒绝**（usage-not-wired → 503），不返回一张空报告：把「没接」
  // 说成「没花钱」是账务上最坏的一类假绿。

  const usageRequired = () => {
    if (!usageFeed) {
      throw paymentsError(
        "usage-not-wired",
        "usage 回填未接线：createPaymentsService 需要 usage 配置（admin 端口 / readUsage）或注入 usageFeed",
      );
    }
    return usageFeed;
  };

  /** 批量回填（单账户失败逐条如实记，不拖累其他账户）。 */
  async function runUsageBackfill(options = {}) {
    return usageRequired().run(options ?? {});
  }

  /**
   * 聚合读面：同一本账按 `usage:<day>` 聚合。给了 gatewayUserId 才去网关取累计
   * 快照（取不到就抛，不把缺席当 0）；没给就是 state=uncompared。
   */
  async function usageReport({ owner, day = null, gatewayUserId = null } = {}) {
    const feed = usageRequired();
    if (typeof owner !== "string" || owner.trim() === "") {
      throw paymentsError("invalid-argument", "owner 必须是非空字符串");
    }
    // 空串 / "undefined" / 对象不是「没给账号」：`gatewayUserId=` 会让 String 化后的
    // 查询参数变成空串，旧实现把它直接喂给读端（端口再 Number("") → 0），于是
    // 读的是 0 号账号的用量并可能落成别人的 consume。没给就是 null；给了就必须合法。
    const target = normalizeGatewayUserId(gatewayUserId);
    const snapshot = target == null ? null : await feed.read(target);
    return feed.report({ owner, day, snapshot });
  }

  /**
   * 定时排水（tasks 2.4）：把回填挂到进程里的一个循环上。`tick()` 可被测试/
   * 运维直接驱动；`stats` 是给读者（`GET /usage/drain`）看的探针面。
   *
   * 这里只交付循环本身，**不宣布闭环**：真正的定时进程与告警阅读者随 §8.4 的
   * 独立部署一起上；本机验的是「tick 真跑一次 → 账本真有 consume 行 → stats 如实」。
   */
  function startUsageDrain({ everyMs = 60_000, autostart = true, onResult = null } = {}) {
    const feed = usageRequired();
    if (!Number.isFinite(everyMs) || everyMs < 1000 || everyMs > 2_147_483_647) {
      // 上限不是洁癖：setInterval 的延时 > 2^31-1 会溢出成 1ms，回填循环会把网关
      // 打成自己 DDoS 自己（审核 round 2 的 nice-to-have 5）。
      throw paymentsError(
        "invalid-argument",
        `everyMs 必须是 [1000, 2147483647] 内的有限数（收到 ${JSON.stringify(everyMs)}）`,
      );
    }
    if (typeof onResult !== "function" && onResult !== null) {
      throw paymentsError("invalid-argument", "onResult 必须是函数或 null");
    }
    if (drain.handle) {
      // 二次调用不静默复用旧 handle：节奏/启动方式不同时那是一个新请求，悄悄
      // 沿用旧的会让运维以为改了节奏（nice-to-have 4）。要换先 stop()。
      const current = drain.handle;
      if (current.everyMs !== everyMs || current.scheduled !== Boolean(autostart)) {
        throw paymentsError(
          "invalid-argument",
          `排水已在运行（everyMs=${current.everyMs}, scheduled=${current.scheduled}）：` +
            `配置不同请先 stop() 再启动（收到 everyMs=${everyMs}, autostart=${autostart}）`,
        );
      }
      return current;
    }

    const stats = {
      everyMs,
      startedAt: clock(),
      ticks: 0,
      recorded: 0,
      failed: 0,
      skipped: 0,
      lastAt: null,
      lastError: null,
      lastResult: null,
      inFlight: false,
    };

    async function tick() {
      if (stats.inFlight) {
        // 上一轮还没跑完就不叠跑：读端慢的时候叠跑只会把网关打成自己 DDoS 自己。
        stats.skipped += 1;
        return { skipped: true, reason: "in-flight" };
      }
      stats.inFlight = true;
      try {
        const result = await feed.run();
        stats.ticks += 1;
        stats.recorded += result.recorded;
        stats.lastAt = clock();
        stats.lastResult = {
          attempted: result.attempted,
          recorded: result.recorded,
          skipped: result.skipped,
          // 分开记：`skipped` 把「读端全挂」「账已追上」「网关没有该账户」混成一个
          // 数，探针只看 skipped 会在全账户读失败/全账户漂移时假绿（审核 round 2
          // 的 must-fix 1、round 3 的 should-fix 2）。
          failed: result.failed ?? null,
          noNewUsage: result.noNewUsage ?? null,
          noSnapshot: result.noSnapshot ?? null,
        };
        stats.lastError = null;
        if (onResult) await onResult(result);
        return result;
      } catch (error) {
        stats.failed += 1;
        stats.lastAt = clock();
        stats.lastError = String(error?.message ?? error);
        throw error;
      } finally {
        stats.inFlight = false;
      }
    }

    const timer = autostart ? setInterval(() => void tick().catch(() => {}), everyMs) : null;
    if (timer && typeof timer.unref === "function") timer.unref();

    const handle = {
      everyMs,
      stats,
      tick,
      // 只有真挂了定时器才算「在跑」；autostart:false 是手工驱动，读者要把两者分开。
      scheduled: Boolean(timer),
      stop() {
        if (timer) clearInterval(timer);
        handle.scheduled = false;
        if (drain.handle === handle) drain.handle = null;
      },
    };
    drain.handle = handle;
    return handle;
  }

  /**
   * 排水探针（读者面）：没启动也如实答，不假装在跑。
   *
   * 四个字段各答一件事，缺一个就会产生一种假绿：
   *   wired    有没有回填能力（没接线 = 红，不是「今天没量」）
   *   running  真有定时器在跑（autostart:false 的手工 tick 不算「在跑」）
   *   fresh    最近一次 tick 是否还在新鲜窗口内（ageMs ≤ staleAfterMs）
   *   ok       以上三者的合取 + 最近一次 tick 没失败；告警读者只看这一个字段
   *
   * 刚启动还没跑第一轮时 ok=false（reason=not-yet-ticked），第一轮成功后才转绿——
   * 「还没跑过」不能算健康，否则一个从未 tick 的死循环会永远绿。
   * 最近一轮 attempted===0（没配账户）、账户级失败覆盖了全部 attempted
   * （reason=no-accounts / all-accounts-failed），或全部账户在网关侧都查不到
   * （reason=no-usage-snapshot）时也是红：回填全坏而读者只看 ok 是最坏的假绿。
   */
  function usageDrainStatus() {
    const wired = Boolean(usageFeed);
    const handle = drain.handle;
    if (!handle) {
      return {
        ok: false,
        wired,
        running: false,
        manual: false,
        fresh: false,
        reason: wired ? "drain-not-started" : "usage-not-wired",
      };
    }
    const { stats, everyMs, scheduled } = handle;
    const staleAfterMs = Math.max(everyMs * 2, 1000);
    const ageMs = stats.lastAt == null ? null : clock() - stats.lastAt;
    const fresh = ageMs != null && ageMs <= staleAfterMs;
    // 最近一轮的账户级结果：`skipped` 不区分「读端全挂」与「账已追上」，
    // 单独看它会让探针在全账户失败/零账户时假绿（must-fix 1）。
    const last = stats.lastResult;
    const attempted = last?.attempted ?? 0;
    const lastFailed = last?.failed ?? 0;
    const allAccountsFailed = attempted > 0 && lastFailed >= attempted;
    // 全部账户在网关侧都「不存在」（返回 null）= 一次账户漂移就让回填静默停摆：
    // 每轮 recorded=0、failed=0，只看 failed/attempted 的探针会永远绿，而网关侧
    // 照扣、账本永远少记（审核 round 3 的 should-fix 2）。
    const lastNoSnapshot = last?.noSnapshot ?? 0;
    const allNoSnapshot = attempted > 0 && lastFailed === 0 && lastNoSnapshot >= attempted;
    // 顺序 = 从「更具体/更严重」到「更一般」：循环级失败 → 没跑过 → 没账户 →
    // 全账户失败 → 全账户无快照 → 手工驱动 → 停滞。手工 tick 且全账户失败时报
    // all-accounts-failed（那才是要先修的），而不是被 manual-drive 盖住。
    const reason =
      stats.lastError != null
        ? "last-tick-failed"
        : stats.lastAt == null
          ? "not-yet-ticked"
          : attempted === 0
            ? "no-accounts"
            : allAccountsFailed
              ? "all-accounts-failed"
              : allNoSnapshot
                ? "no-usage-snapshot"
                : !scheduled
                  ? "manual-drive"
                  : fresh
                    ? null
                    : "stalled";
    return {
      ok: wired && scheduled && reason === null,
      wired,
      running: scheduled,
      manual: !scheduled,
      everyMs,
      staleAfterMs,
      ageMs,
      fresh,
      ticks: stats.ticks,
      recorded: stats.recorded,
      skipped: stats.skipped,
      failed: stats.failed,
      // 账户级失败（run 正常返回、错误逐条记）与循环级失败（stats.failed）分开报。
      accountsFailed: lastFailed,
      // 网关侧查不到账户的次数（null 快照）：不是异常，但全量出现就是回填停摆。
      accountsNoSnapshot: lastNoSnapshot,
      inFlight: stats.inFlight,
      lastAt: stats.lastAt,
      lastError: stats.lastError,
      lastResult: stats.lastResult,
      startedAt: stats.startedAt,
      reason,
    };
  }

  const getOrder = (id) => topup.getOrder(id);
  const listChannels = () => channelRegistry.list();

  return {
    getWallet,
    deposit,
    redeem,
    manualCredit,
    debit,
    refund,
    split,
    settleMarket,
    refundMarket,
    deliverSupplierShare,
    dimensionReport,
    createTopupIntent,
    handlePaymentCallback,
    getOrder,
    retryQuotaPushes,
    reconcile,
    checkReconcile,
    // tasks 2.4：usage 回填门面（批量回填 / 聚合读面 / 定时排水 + 探针）。
    runUsageBackfill,
    usageReport,
    startUsageDrain,
    usageDrainStatus,
    listChannels,
    // 组合件：生产做装配/健康检查、测试做断言时用；业务模块不应绕过上面的方法。
    modules: { store, ledger, bridge, channels: channelRegistry, topup, splits, reconciler, usage: usageFeed },
  };
}
