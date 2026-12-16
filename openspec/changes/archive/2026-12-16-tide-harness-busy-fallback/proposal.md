---
stories: [us-tide-role-handoff-carries-context]
---

## Stories

- us-tide-role-handoff-carries-context — 岗位交接带上下文（本 change 处理其中的执行面故障族）

# Proposal: tide-harness-busy-fallback — harness 峰时排队/库锁的自适应处理

> 用户 2026-12-15 点问：「豆包的 acp 现在高峰时间段要排队很久……可能需要你有个
> 处理和调整的机制，我也不知道有没有影响，你可以检查下」。

## Why（实测，2026-12-15 17:30）

- **确实有影响**：近 6h doubao 回合 incomplete 18 起 = turn_timeout 11 +
  opening_only 7；turn_timeout 卡墙钟均 25.9min（死线 20min+开销）——峰时
  模型侧排队 10-15min 吃掉回合预算，到点砍 → burn 判定 → 换轮重排，重试又排队。
- 配置层止血已做：`TIDE_TURN_DEADLINE_MS_<HARNESS>` env 覆盖（2a90fea9d）+
  launcher 抬 doubao 死线到 35min。**但这是静态配置，不知道「忙不忙」。**
- 增量发现：doubao lane 日志有 `SqliteError: database is locked`——lane 进程与
  launcher/inspect 并发写台账，busy_timeout 不足时直接抛。
- escalation 链没接上：18 起 incomplete 里 **0 起 harness_escalated**——同一卡
  连续 incomplete 的没有（分散在不同卡），但每张卡各自耗了 20-40min 才回 ready，
  **没有任何机制在第一次 timeout 后把同卡下一次重派切到快 harness**。

## What（三件，各自可独立裁决）

### A. 忙闲感知：harness 级近期失败率 → 派发偏置

- 纯函数 `harnessHealthOf(settledEvents, {now, windowMs})` → 每 harness
  `{timeoutRate, openingRate, n}`；`preferHarness(order, health, {busyTimeoutRate})`
  在 doubao 近 30min timeoutRate ≥ 40% 且 n≥5 时把 claude 提到首选（阈值可
  env 覆盖：`TIDE_BUSY_TIMEOUT_RATE`）。
- 只影响**新派**的 harness 选择；不杀在跑 lane；数据不足（n<5）不偏置（宁可
  按原序也不瞎猜）。

### B. 单卡快速换手：一次 timeout 即切 claude（不等二连）

- 现 escalation 要 2 连空转；turn_timeout 且零进度（burn）的卡在**下一次
  重派**直接 `harness_escalated` 到 claude（timeout 是环境面失败，不是岗位
  能力面失败，二连才换太慢——一张卡 40min 就没了）。
- `TIDE_ESCALATE_ON_TIMEOUT=0` 回滚到二连语义。

### C. 库锁韧性：台账写路径 busy_timeout + 重试

- lane/inspect/drive 所有写台账的 sqlite3 调用统一 `-cmd ".timeout 10000"`
  （现分散 5000/缺省混用）；collector 临界区写失败重试 3 次（100/300/900ms）。
- 判据用并发写 fixture（两进程同时 UPDATE 100 次零失败）。

## 验收判据

1. A：`harnessHealthOf` fixture——doubao timeoutRate 45% n=8 → preferHarness
   首位 claude；n=3 → 原序（数据不足不偏置）；env 阈值覆盖生效。
2. B：burn 的 turn_timeout 卡重派时台账出现 task.harness_escalated
   （TIDE_ESCALATE_ON_TIMEOUT=0 时不出现，回归二连语义）。
3. C：并发写 fixture 零 SqliteError（真两进程）；timeout pragma 全 grep 一致。
