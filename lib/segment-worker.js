// 段常驻 worker（tide-card-flow-pipeline 3.4，spec「段工人常驻化」/ design D4）
//
// 病（proposal 病 3）：调度面按「一张卡 = 一个 session」发牌。实测 74 sessions/h、
// 同一段的三张连续卡各起一个 worker，台账分不清「常驻」与「逐卡新建」——判据在
// 真实数据上触发不了，运维也只能看 session 数线性涨。
//
// 修法：每段（implement→review→verify→merge）一个跨卡存活的 worker。同段连续卡
// 复用同一个已 admit 的会话（start 1 次 / card N 次），空置超过 idle 超时（缺省
// 300s，可配）才退出，退出 MUST 留 `segment_worker.idle_exit` 事件，MUST NOT 静默
// 消失（spec）。`TIDE_SEGMENT_RESIDENT=0` 回落逐卡新建：回落路径不落
// segment_worker.* 事件，与现行行为一致（回滚演练 4.1）。
//
// 为什么是「按需常驻」而不是永久常驻：8GB 机器上永久常驻 = 段数 × 仓数 的闲置
// 内存；超时退出后下一张卡重新 start，跨卡判据（连续卡不重建）仍然成立。
//
// 这里只放策略与事件形状；真正的会话 admit/close 由调用方注入
// （`scripts/tide-run-backlog.mjs` 用 wave-ledger 的 admitSession/closeSession），
// 所以本模块可以纯函数式地跑红绿，不需要真台账。

/**
 * 台账里的三类事件。名字是 spec 的判据面，字符串本身是验收对象
 * （tasks.yaml 3.4：`lib/segment-worker.js` 含 `segment_worker.idle_exit`）。
 */
export const SEGMENT_WORKER_EVENT = Object.freeze({
  start: "segment_worker.start",
  card: "segment_worker.card",
  idleExit: "segment_worker.idle_exit",
});

/** 缺省空置超时 300 秒（spec：缺省 300 秒，可配置）。 */
export const DEFAULT_SEGMENT_IDLE_TIMEOUT_MS = 300_000;

/** 四段的固定顺序（implement→review→verify→merge；与 run-backlog 的 FLOW_SEGMENTS 同序）。 */
export const SEGMENT_WORKER_SEGMENTS = Object.freeze(["implement", "review", "verify", "merge"]);

const RESIDENT_OFF = /^(off|0|false|no)$/i;

/**
 * 开关：缺省常驻；`TIDE_SEGMENT_RESIDENT=0|off|false|no` 回落逐卡新建（4.1 回滚）。
 */
export function segmentResidentEnabled(env = process.env) {
  return !RESIDENT_OFF.test(String(env?.TIDE_SEGMENT_RESIDENT ?? "").trim());
}

/**
 * 空置超时（毫秒）：`TIDE_SEGMENT_IDLE_TIMEOUT_MS` 优先，其次
 * `TIDE_SEGMENT_IDLE_TIMEOUT_S`，都没有（或非法）用缺省 300_000。
 * 非法值不静默变 0——0 会让每个 worker 在第一张卡后立刻退出，等于把常驻关掉。
 */
export function segmentIdleTimeoutMs(env = process.env) {
  const ms = Number(String(env?.TIDE_SEGMENT_IDLE_TIMEOUT_MS ?? "").trim());
  if (Number.isFinite(ms) && ms > 0) return Math.round(ms);
  const seconds = Number(String(env?.TIDE_SEGMENT_IDLE_TIMEOUT_S ?? "").trim());
  if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds * 1000);
  return DEFAULT_SEGMENT_IDLE_TIMEOUT_MS;
}

/**
 * 缺省段判定：merge 卡在台账里 `kind='review'`，只靠 `--merge` 后缀识别
 * （`kind='merge'` 恒 0 行）——与 `scripts/tide-run-backlog.mjs::segmentOfCard`
 * 同语义。接线时调用方注入那个函数，这里只是独立使用（测试/探针）的落点。
 */
export function defaultSegmentOf(card = null) {
  const taskId = typeof card?.taskId === "string" ? card.taskId : "";
  if (taskId.endsWith("--merge")) return "merge";
  const kind = typeof card?.kind === "string" && card.kind.trim() ? card.kind.trim() : "implement";
  return SEGMENT_WORKER_SEGMENTS.includes(kind) ? kind : "implement";
}

/**
 * 每段一个跨卡 worker 的租约池。
 *
 * 用法（一次一张卡，顺序）：
 *   const lease = pool.lease(task);           // 先问：新起还是复用
 *   // lease.action === "start" 时调用方 admitSession(lease.sessionKey)；
 *   // 被预算拒绝就 pool.abandon(lease)（worker 没活过，不留退出事件）。
 *   // 成功（或 action === "card"）才把 lease.events 落台账、lease.exits 关会话。
 *
 * 选项：
 *   - `resident=false` → 每个 lease 都是 `per_card`，无会话、无事件（回落）。
 *   - `segmentOf(card)` → 段判定（接线注入 run-backlog 的 segmentOfCard）。
 *   - `sessionIdFor({segment, seq, at})` → 会话 id（调用方保证全局唯一，admitSession
 *     的主键）。
 *   - `now()` → 时钟（测试注入；真实调用是 Date.now）。
 *   - `idleTimeoutMs` → 空置超时。
 *   - `runId` → 本次 run 的身份，写进每个事件 detail 的 `run`。读者按 run 切片判
 *     常驻（见 `residencyOfEvents` 的注释）：run 结束必 drain，跨 run 聚合的
 *     starts 恒 > 1，不切片的话判据在真实台账上恒红。
 */
export class SegmentWorkerPool {
  #live = new Map(); // segment -> worker record
  #seq = new Map(); // segment -> 已起过的 worker 数（退出后重新 start 也要换 id）
  #resident;
  #idleTimeoutMs;
  #segmentOf;
  #sessionIdFor;
  #now;
  #runId;

  constructor({
    resident = true,
    idleTimeoutMs = DEFAULT_SEGMENT_IDLE_TIMEOUT_MS,
    segmentOf = defaultSegmentOf,
    sessionIdFor = null,
    now = () => Date.now(),
    runId = null,
  } = {}) {
    this.#resident = resident !== false;
    this.#idleTimeoutMs = Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0
      ? idleTimeoutMs
      : DEFAULT_SEGMENT_IDLE_TIMEOUT_MS;
    this.#segmentOf = typeof segmentOf === "function" ? segmentOf : defaultSegmentOf;
    this.#sessionIdFor = typeof sessionIdFor === "function"
      ? sessionIdFor
      : ({ segment, seq, at }) => `${segment}:segment-worker:${seq}:${at}`;
    this.#now = typeof now === "function" ? now : () => Date.now();
    // 空串/非串都当「没有 run 身份」：写进 detail 的 run 必须是可分组真值。
    this.#runId = typeof runId === "string" && runId.trim() ? runId.trim() : null;
  }

  get resident() {
    return this.#resident;
  }

  get idleTimeoutMs() {
    return this.#idleTimeoutMs;
  }

  get runId() {
    return this.#runId;
  }

  /** 事件 detail：run 标记随池注入。没注入时不写键，旧形状字节不变。 */
  #detail(extra) {
    return this.#runId ? { ...extra, run: this.#runId } : extra;
  }

  /**
   * 一张卡要来了：复用本段的 live worker（`card`），或起一个新的（`start`）。
   *
   * 复用前先按时间判一次空置：超过 idleTimeout 的 worker 先在 `exits` 里退出
   * （调用方关会话 + 落 `segment_worker.idle_exit`），这张卡拿到的是新 worker。
   * prototype 的 `segmentWorkerAction` 只在「队列空」的 tick 上问退出——真实 pull
   * 模型里卡到达本身就是一次观察点，超时未退的 worker 不能再被复用（8GB 上那正是
   * 要回收的内存）。
   */
  lease(card = null) {
    const segment = this.#segmentOf(card);
    const taskId = typeof card?.taskId === "string" ? card.taskId : null;
    const at = this.#now();
    if (!this.#resident) {
      return { action: "per_card", segment, sessionKey: null, worker: null, idleMs: null, taskId, events: [], exits: [] };
    }
    const exits = this.#expire(at, "idle_timeout");
    const live = this.#live.get(segment);
    if (live) {
      live.lastActiveAt = at;
      live.cards += 1;
      live.lastTask = taskId ?? live.lastTask;
      return {
        action: "card",
        segment,
        sessionKey: live.sessionKey,
        worker: live.worker,
        idleMs: 0,
        taskId,
        exits,
        events: [{
          kind: SEGMENT_WORKER_EVENT.card,
          detail: this.#detail({ segment, worker: live.worker, card: live.cards, taskId, at }),
        }],
      };
    }
    const seq = (this.#seq.get(segment) ?? 0) + 1;
    this.#seq.set(segment, seq);
    const worker = `${segment}#${seq}`;
    const sessionKey = this.#sessionIdFor({ segment, seq, at });
    this.#live.set(segment, { segment, worker, seq, sessionKey, startedAt: at, lastActiveAt: at, cards: 1, homeTask: taskId, lastTask: taskId });
    return {
      action: "start",
      segment,
      sessionKey,
      worker,
      idleMs: 0,
      taskId,
      exits,
      // 第一张卡既算 start 也算 card：spec 的判据是「start 1 次、card 3 次（连续
      // 三张卡）」，若首卡不落 card，三张卡只能数到 2 次。
      events: [
        { kind: SEGMENT_WORKER_EVENT.start, detail: this.#detail({ segment, worker, session: sessionKey, taskId, at }) },
        { kind: SEGMENT_WORKER_EVENT.card, detail: this.#detail({ segment, worker, card: 1, taskId, at }) },
      ],
    };
  }

  /**
   * 起 worker 的那张卡被预算拒绝：worker 从未活过，直接丢弃（不留退出事件，
   * 也不占 live 名额）。只丢弃 lease 自己起的那个 worker——按 sessionKey 比对，
   * 避免误删同段已被复用的旧 worker。
   */
  abandon(lease = null) {
    if (!lease || lease.action !== "start" || !lease.sessionKey) return false;
    const live = this.#live.get(lease.segment);
    if (!live || live.sessionKey !== lease.sessionKey) return false;
    this.#live.delete(lease.segment);
    return true;
  }

  /**
   * 卡结束（settle 之后）把 worker 的活跃时刻推到「现在」。
   *
   * 为什么必须由调用方在卡结束时补一次：一次 worker 回合实测 5–20 分钟，若空置从
   * 「卡开始」起算，长回合会被下一张卡误判成空置超时 → worker 每卡重建，常驻判据
   * 在真实数据上永远红。空置 = 两张卡之间没有卡的空档，不是回合时长。
   */
  touch(segment, at = this.#now()) {
    const live = this.#live.get(segment);
    if (!live) return false;
    if (Number.isFinite(at) && at > live.lastActiveAt) live.lastActiveAt = at;
    return true;
  }

  /**
   * 观察点的空置清扫（一轮派发结束后调用）：超时未用的 worker 全部退出。
   * 返回每个退出 worker 的段、空置时长、会话 id 与要落的 `idle_exit` 事件。
   */
  sweepIdle(at = this.#now()) {
    const exits = this.#expire(at, "idle_timeout");
    return { exits, events: exits.flatMap((e) => e.events) };
  }

  /**
   * run 结束：还活着的 worker 全部退出并留事件（「退出 MUST 留事件」——run 结束
   * 也是退出）。`reason: "run_end"` 与空置超时的 `idle_timeout` 分开记，
   * 判据读 idleMs 时不会被 run_end 的短空置冒充超时。幂等：第二次 drain 为空。
   */
  drain(at = this.#now(), { reason = "run_end" } = {}) {
    const exits = [];
    for (const live of [...this.#live.values()]) {
      this.#live.delete(live.segment);
      const idleMs = Math.max(0, at - live.lastActiveAt);
      exits.push(this.#exitOf(live, idleMs, reason, at));
    }
    return { exits, events: exits.flatMap((e) => e.events) };
  }

  /** 台账/报告用的常驻快照：每段 starts/cards/live 与当前 live 会话。 */
  stats() {
    const bySegment = {};
    for (const live of this.#live.values()) {
      bySegment[live.segment] = {
        live: true,
        worker: live.worker,
        sessionKey: live.sessionKey,
        startedAt: live.startedAt,
        lastActiveAt: live.lastActiveAt,
        cards: live.cards,
      };
    }
    return { liveWorkers: this.#live.size, liveSessions: this.liveSessions(), bySegment };
  }

  /** 当前活着的 worker 会话 id（退出清理/信号路径用）。 */
  liveSessions() {
    return [...this.#live.values()].map((l) => l.sessionKey);
  }

  /** 某段当前的 worker（没有则 null）——报告/测试读面。 */
  workerOf(segment) {
    return this.#live.get(segment) ?? null;
  }

  #expire(at, reason) {
    const exits = [];
    for (const live of [...this.#live.values()]) {
      const idleMs = at - live.lastActiveAt;
      if (idleMs < this.#idleTimeoutMs) continue;
      this.#live.delete(live.segment);
      exits.push(this.#exitOf(live, Math.max(0, idleMs), reason, at));
    }
    return exits;
  }

  #exitOf(live, idleMs, reason, at) {
    // Event destination = the LAST card the worker served: that is the row an
    // operator opens when asking "why did this worker exist / when did it leave".
    // `homeTask` (the card that started it) rides in the detail for the
    // start↔exit pairing the residency roll-up does.
    const lastTask = live.lastTask ?? live.homeTask ?? null;
    return {
      segment: live.segment,
      worker: live.worker,
      sessionKey: live.sessionKey,
      homeTask: live.homeTask ?? null,
      lastTask,
      startTask: live.homeTask ?? null,
      idleMs,
      reason,
      detail: this.#detail({
        segment: live.segment,
        worker: live.worker,
        idleMs,
        reason,
        cards: live.cards,
        lastTask,
        startTask: live.homeTask ?? null,
        at,
      }),
      events: [{
        kind: SEGMENT_WORKER_EVENT.idleExit,
        detail: this.#detail({ segment: live.segment, worker: live.worker, idleMs, reason, cards: live.cards, lastTask, startTask: live.homeTask ?? null, at }),
      }],
    };
  }
}

/**
 * 退出的另一半动作编译成「调用方照做」的清单：关哪个会话、`idle_exit` 写在哪张
 * 卡上。脚本只做 IO（closeSession / recordTaskEvent），判断留在这里——退出事件
 * 落错卡（或漏关会话）就是「静默消失」的另一种写法，必须能被 node --test 抓到。
 */
export function segmentWorkerExitActions(exits = []) {
  return (Array.isArray(exits) ? exits : [])
    .filter((e) => e && typeof e.sessionKey === "string" && e.sessionKey)
    .map((e) => ({
      sessionKey: e.sessionKey,
      segment: e.segment,
      worker: e.worker ?? null,
      reason: e.reason ?? null,
      idleMs: Number.isFinite(e.idleMs) ? e.idleMs : null,
      // 事件落在 worker 服务的最后一张卡上；只有一张卡时 lastTask === homeTask。
      taskId: e.lastTask ?? e.homeTask ?? null,
      kind: SEGMENT_WORKER_EVENT.idleExit,
      detail: e.detail && typeof e.detail === "object" ? e.detail : {},
    }));
}

/**
 * 从台账事件读「这一段是否常驻」。吃的是 `listTaskEvents` / `listTaskEventsSince`
 * 的形状（`{kind, detail}`，detail 已是 JSON 解析后的对象；lib/wave-ledger.js 的
 * `listTaskEvents` 就是这么投影的），所以判据在真实台账上能跑：
 *
 *   - 连续三张卡 → start 1 次、card 3 次 → resident 真（spec 场景 1）；
 *   - 逐卡新建 → 同段 3 次 start → per_card，判据红（spec 场景 3）；
 *   - 一条 segment_worker.* 都没有 → 不是常驻，reason 点名机制不存在。
 *
 * **按 run 切片判，不判全部历史**：run 结束必 drain 还活着的 worker（`run_end`
 * 也是 `idle_exit`），所以同一段在跨 run 的历史上 starts 恒 > 1。若按全历史聚合，
 * 判据在真实台账上恒红——那不是「机制没生效」，是读者把两次 run 的 worker 当成
 * 同一条命（criterion-must-fire-on-real-data 的镜像：恒红同样没有信号）。
 * detail 里的 `run`（`SegmentWorkerPool({runId})` 注入，脚本传 `budgetParentId`）
 * 把读者切成一次 run 一片；没有 run 标记的旧事件聚成一片（单测/历史形状不变）。
 *
 * 每段三种判定：
 *   - `resident`：starts=1 且 ≥2 张卡且卡跨 ≥2 个 taskId（spec 场景 1）；
 *   - `per_card`：starts≥2 —— 同段重建过 worker（spec 场景 3 的可红面）；
 *   - `insufficient_evidence`：只有 1 张卡（或同卡 rework）——一张卡证明不了跨卡，
 *     既不算绿也不算红（别让「这轮只来了一张卡」冒充回归）。
 *
 * 一片 run 判绿 = 至少一段 resident 且没有任何段 per_card；顶层 `resident` 取最后
 * 一片**有 start** 的 run 的结论——探针问的是「机制现在还在生效吗」，历史留在
 * `runs[]` 与 `everResident` 里可查。只有 exit/card 没有 start 的残片（窗口从 run
 * 中间切进来）不参与判定：没见过 worker 出生，不冒充回归。
 */
export function residencyOfEvents(events = []) {
  const byRun = new Map(); // run -> Map(segment -> rec)；Map 顺序 = 事件出现顺序
  for (const ev of Array.isArray(events) ? events : []) {
    const kind = ev?.kind;
    if (kind !== SEGMENT_WORKER_EVENT.start && kind !== SEGMENT_WORKER_EVENT.card && kind !== SEGMENT_WORKER_EVENT.idleExit) continue;
    const detail = ev?.detail && typeof ev.detail === "object" ? ev.detail : {};
    const run = typeof detail.run === "string" && detail.run ? detail.run : null;
    let bySegment = byRun.get(run);
    if (!bySegment) { bySegment = new Map(); byRun.set(run, bySegment); }
    const segment = typeof detail.segment === "string" && detail.segment ? detail.segment : "unknown";
    const rec = bySegment.get(segment) ?? { segment, starts: 0, cards: 0, idleExits: 0, startTasks: new Set(), cardTasks: new Set() };
    if (kind === SEGMENT_WORKER_EVENT.start) {
      rec.starts += 1;
      if (typeof detail.taskId === "string" && detail.taskId) rec.startTasks.add(detail.taskId);
    } else if (kind === SEGMENT_WORKER_EVENT.card) {
      rec.cards += 1;
      if (typeof detail.taskId === "string" && detail.taskId) rec.cardTasks.add(detail.taskId);
    } else {
      rec.idleExits += 1;
    }
    bySegment.set(segment, rec);
  }
  const runs = [...byRun.entries()].map(([run, bySegment]) => judgeRun(run, bySegment));
  // 窗口从 run 中间切进来时，最后一片可能只有 idle_exit/card 而没有 start——
  // 没见过 worker 出生就不判它（「证据不足」不冒充回归）。判最近一片「有 start」
  // 的 run；连一片都没有才是真的没事件。
  const judgedRuns = runs.filter((r) => r.segments.some((s) => s.starts > 0));
  const latest = judgedRuns.length > 0 ? judgedRuns[judgedRuns.length - 1] : null;
  return {
    resident: latest?.resident ?? false,
    // 兼容旧读面：segments/*Segments 取最近一片 run；多 run 全貌在 runs[]。
    segments: latest?.segments ?? [],
    residentSegments: latest?.residentSegments ?? [],
    notResidentSegments: latest?.notResidentSegments ?? [],
    insufficientSegments: latest?.insufficientSegments ?? [],
    runs,
    latestRun: latest?.run ?? null,
    everResident: runs.some((r) => r.resident),
    reason: !latest
      ? (runs.length > 0 ? "no_segment_worker_start" : "no_segment_worker_events")
      : latest.resident
        ? "resident"
        : latest.notResidentSegments.length > 0
          ? `not_resident:${latest.notResidentSegments.join(",")}`
          : `insufficient_evidence:${latest.insufficientSegments.join(",")}`,
  };
}

/** 一片 run 的段判定。resident = 没有 per_card 段 且 至少一段 resident。 */
function judgeRun(run, bySegment) {
  const segments = [...bySegment.values()].map((r) => {
    const crossCard = r.cardTasks.size >= 2;
    const resident = r.starts === 1 && r.cards >= 2 && crossCard;
    const verdict = resident ? "resident" : r.starts >= 2 ? "per_card" : "insufficient_evidence";
    return {
      segment: r.segment,
      starts: r.starts,
      cards: r.cards,
      idleExits: r.idleExits,
      crossCard,
      resident,
      verdict,
    };
  });
  const residentSegments = segments.filter((s) => s.resident).map((s) => s.segment);
  const notResidentSegments = segments.filter((s) => s.verdict === "per_card").map((s) => s.segment);
  const insufficientSegments = segments.filter((s) => s.verdict === "insufficient_evidence").map((s) => s.segment);
  return {
    run,
    resident: residentSegments.length > 0 && notResidentSegments.length === 0,
    segments,
    residentSegments,
    notResidentSegments,
    insufficientSegments,
  };
}
