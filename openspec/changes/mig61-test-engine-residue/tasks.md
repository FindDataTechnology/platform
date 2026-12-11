# 任务：mig61-test-engine-residue

- [x] 1.1 test-task-engine.mjs 夹具走 6.1 cell 契约（31 fail → 全绿；断言意图保留） — **verify**: node --test scripts/test-task-engine.mjs
  - 验证：`node --test scripts/test-task-engine.mjs` → 36/36 pass（改前本机 5/36，31 fail）
  - 验证：`node --test scripts/test-cron-interruption-turn-event.mjs scripts/test-coalesce-catchup-fresh.mjs scripts/test-cron-arm-silent-stall.mjs` → 23/23 pass
  - 验证（加宽）：`node --test scripts/test-fleet-core.mjs scripts/test-boot-selfheals.mjs scripts/test-fleet-report-lane.mjs` → 88/88；`node --test scripts/test-cron-parity.mjs scripts/test-cron-catchup.mjs` → 22/22
  - 修法：`boot()` 每个夹具根起一枚真 `FacetWorkCell`（`{ reload: true }` = 同根第二枚 cell = 重启）；旧 jobs.json 只作**只读导入源**，执行半（history/粘性决定）seed 到 `execution-facts.json`，排队轮 seed 到 `execution-queue.json`（replay 顺序断言的 anchor）。
  - 红绿对照（四处负例探针，逐个摘掉后必红，摘除即恢复）：① 摘 sessionId 补写 → backfill + failed-round-rotates 两红；② 摘 state 派生 → state-derives 红；③ 摘 rotateNextSession 落盘/读回 → overflow-reload 红；④ 摘 initiator/aggregated 落盘 → manual-reload 红。
- [ ] 2.1 review 逐条核断言意图未被弱化 — **verify**: 同上
- [ ] 3.1 verify 重跑判据 — **verify**: 同上

## 实施后的修正与理由（1.1）

- **夹具根因确为「无 cell 启动」**：31 fail 里绝大多数是 `Loaded 0 task(s): no work route attached` 的下游（`null (reading 'state')`、enqueue 被拒）。改成真 cell 后一次性转绿 27 条。
- **四处属于「6.1 把宿主执行事实丢了」，不是夹具锈**（按前序 mig61 1.1 的同一口径：执行事实要有落盘面，写 `execution-facts.json`，不写回只读的 jobs.json）：
  1. **sessionId 补写**（`loadTasks`）：pre-6.1 载入给老记录铸 `cron-<id>`；6.1 随 jobs.json 读链一起删了，`getTask().sessionId` 在首轮之前恒 null。cron.js 建档本就铸 `cron-<id>`、runner 也有同形回退，故在载入侧补回（手工任务铸 `task-<id>`）。它同时决定 rotation 用例的 `first` 非空。
  2. **载入态派生**（`deriveLoadedState`）：内核只对在飞轮次说话（working→abandoned），"上轮失败 ⇒ 读面该给 failed、可重跑"（spec task-engine「Re-run a failed task」）靠宿主 history。仅在 `state == null` 且 history 非空时派生，**只在内存**，不写回第二份任务状态。
  3. **rotateNextSession 落盘**：溢出轮武装的"下一轮必换会话"原本只在内存，重启即丢（resume 那个已死的 child id 正是该标记要躲的）。进 execution-facts 行，载入读回。
  4. **initiator / aggregated 落盘**：派发汇总的归因键（`server/delegation-aggregator.js` 读 `task.initiator`，注释写明 restart-safe）；6.1 的绑定表白名单不含它们，重启后读面恒 undefined。进 execution-facts 行。**边界提示**：架构上更顺的家是 `server/facet-work-cell.js::BINDING_FIELDS`（"host write-seam: persist ONLY the execution bindings"），但那在本卡白名单外，未动。
- **断言只搬不弱**：jobs.json 落盘断言搬到 `bindings.json`（原子写链；兼容镜像另断一行"仍是合法 JSON"）；overflow 的"持久化"断言搬到 `execution-facts.json` 并补"重启读回"半条；补跑标记两条改为写在**活记录**（`getRecord`，原 `getTask` 是副本，写不进去 ⇒ 原断言恒真）；replay 顺序的 anchor 从文件字段搬到队列行（并前置断言 anchor 真的读回）。


## 注意

- 修法参照已收编的 mig61 1.1/2.1/2.2（cell 契约夹具模式）。
- 这是快照 30 的 unit shard 4 红根因（b5 定性，本机 5/36 复现）。
