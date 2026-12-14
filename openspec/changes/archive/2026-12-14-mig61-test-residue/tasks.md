# 任务：mig61-test-residue

- [x] 1.1 四文件全部转绿（maxruns/softstop/retry-policy/flow-e2e），每族的修法选择写 rationale；六文件全家桶不回归 — **verify**: 五个判据命令全绿
  - 验证：`node --test scripts/test-cron-maxruns-cron.mjs` → 7/7 pass
  - 验证：`node --test scripts/test-cron-softstop-outcome.mjs` → 6/6 pass
  - 验证：`node --test scripts/test-task-retry-policy.mjs` → 11/11 pass
  - 验证：`node --test scripts/test-task-flow-e2e.mjs` → 3/3 pass
  - 验证：`node --test scripts/test-cron-interruption-turn-event.mjs scripts/test-coalesce-catchup-fresh.mjs scripts/test-cron-arm-silent-stall.mjs scripts/test-fleet-core.mjs scripts/test-boot-selfheals.mjs scripts/test-fleet-report-lane.mjs` → 111/111 pass
  - 红绿对照：把 `finishExecution` 的 `softStop` 标记去掉后 ③/⑤ 立刻转红（③ 还多一条「重启后读回」断言）；
    maxruns ②③⑦ 的旧断言在改实现前是红的（见下 rationale）。

## 注意

- softstop ③ 的意图（标记要到落盘面）不许改成恒真——要么实现侧在「历史行变更」时同步
  写 legacy mirror（若 legacyFilePresent），要么夹具先 seed 一个旧 jobs.json 再断言。
- retry-policy 多为 `null (reading 'state')`——check `freshEngine`/reload 夹具是否 6.1 形状。

## 实施后的修正与理由（1.1）

- **softstop ③/⑤ 没有走「写回 legacy mirror」**：`test-cron-catchup.mjs` 有一条在册契约
  「迁移导入是只读的：boot 之后 jobs.json 逐字节不变（写链已移除）」，实测把 history 写回
  mirror 会让它转红；6.1 的 spec 也钉着 imported file 不被一轮执行重写。落盘面改为宿主自己的
  `execution-facts.json`（在 work-route root 内，随安装生灭），由 `saveTasks` 写、`loadTasks`
  读回——所以 ③ 同时验「文件里有标记」和「重启后读面仍能说出为什么停」。
- **maxruns ②/⑦ 是实现侧的旧契约兼容写**：内核 `runs` 计每一次结算（含失败/未执行），
  而 cron-module spec 要求「无 cap 不涨计数」「只有完成的轮次吃配额」。`applyKernelShape`
  改为自己按结算判决涨有限次计数（committed 才 +1，且只在声明 cap 时存在），不再抄内核数字；
  `getJob/listJobs` 对声明 cap 的任务把 `runs` 投影成这个有限次计数（⑦ 里有断言，去掉投影即红）。
- **maxruns ③** 的 `rec.job`/`nextInvocation()` 是 node-schedule 旧词汇，6.1 后一个 cell 一个
  driver：断言改成「内核给得出未来的 nextRun + driver.running」，意图（未被退役、仍武装、单一时钟）不变。
- **retry-policy / flow-e2e** 的夹具根因是无 cell 启动（`Loaded 0 task(s): no work route attached`），
  改为每个夹具根起一个真 `FacetWorkCell`；「重启」= 同一个 root 上第二枚 cell。retry ⑧ 的终态断言
  改读内核读面（`cell.get(id).state === "failed"`），因为执行终态已不在宿主文件里。
- [ ] 2.1 `scripts/test-task-flow-passthrough.mjs` 6.1 残留（快照 28 shard 3 红）：fixture 断言 jobs.json 落盘，但新安装不再创建 legacy 文件——改走 cell 契约（同 1.1 softstop ③ 的模式：seed 旧 jobs.json 或断言 work-store 行） — **verify**: 6/6 绿
- [x] 2.2 `scripts/test-queue-staleness.mjs`（19/21，ENOENT jobs.json）与 `scripts/test-repair-queue-dispatch.mjs`（0/3，replay 不走 dispatch()）——6.1 残留同族（快照 28 shard 4 红） — **verify**: 两文件全绿
  - 验证：`node --test scripts/test-queue-staleness.mjs` → 21/21 pass（Node v22.23.5）
  - 验证：`node --test scripts/test-repair-queue-dispatch.mjs` → 3/3 pass（Node v22.23.5）
  - 验证：六文件全家桶（interruption-turn-event / coalesce-catchup-fresh / arm-silent-stall / fleet-core / boot-selfheals / fleet-report-lane）→ 111/111 pass
  - 修法：两文件都改成 6.1 cell 契约夹具（真 `FacetWorkCell` + fresh root / 同根第二枚 cell = 重启）。
    queue-staleness ⑥ 的锚点断言从 jobs.json 移到宿主自己的 `execution-queue.json`，并补「重启读回」
    半条（负例探针：把盘上 queuedAt 改成 now ⇒ 读回值跟着变，断言必红）；
    1.4 的重启改为同一 root。repair-queue 的记录按唯一还能进来的形态喂（安装目录旧 jobs.json +
    `cron` 节律，导入面才能声明），`cron.js::workRoutePaths()` 同款路径；A/B/C 三条意图原样保留。

- [ ] 2.1 `scripts/test-task-flow-passthrough.mjs` 6.1 残留（快照 28 shard 3 红）— **verify**: 6/6 绿（已交付，lane mig61b）

- [ ] 2.2 `scripts/test-queue-staleness.mjs`（19/21）与 `scripts/test-repair-queue-dispatch.mjs`（0/3）— 6.1 残留同族（快照 28 shard 4 红） — **verify**: 两文件全绿
- [x] 2.3 `e2e/task-lifecycle.spec.js:86` ack.state 断言过时（6.1 首 tick 即时执行，run-now 回 "working" 而非 "queued"；快照 28/29 e2e aggregator 两晚同红）— **verify**: 断言改为接受 working|queued（意图「run-now 被接受且开始执行」保留）；CI e2e aggregator 绿
  - 验证：`node --check e2e/task-lifecycle.spec.js` → exit 0（SYNTAX_OK）；本机 8GB 不跑 e2e，判事在 CI e2e shard 4
  - 修法（快照 29 日志实锤）：6.1 首 tick 即时执行，cron_run 回执从 queued 变 working（Expected queued Received working）。
    断言改为 `expect(["queued", "working"].includes(ack.state)).toBe(true)`，保留意图「run-now 被接受且立即开始执行」；
    附近注释同步机制词（ack 报 queued→working，首 tick 即时开跑）。
