# 6.1 迁移残留：四个测试断言旧 jobs.json 契约（2026-12-12）

## 事实

`cron61b` lane（commit 03ce1a0/合入 e43e4eb）移除了 node-schedule 调度写链后，以下测试在主树红（快照 24 shard 6 抓到 3 个；本地复现 4 个）：

| 测试 | 文件 | 断言的东西 | 6.1 后的真实契约 |
|---|---|---|---|
| engine: persisted reload keeps the a2a target type | `scripts/test-agent-delegation-a2a.mjs:130` | 读 `jobs.json` 文件里的记录 | schedule store = facetWorkCell（无 cell = 内存 only）；执行绑定写 cell bindings |
| interval rows are armed at boot | `scripts/test-cron-parity.mjs:125` | `rec.job`（node-schedule handle）非空 | per-record job handle 已删；武装归 kernel driver（`facetCell.startDriver`） |
| resume re-arms an interval task | 同上 :146 | 同上 | 同上 |
| an in-place update re-arms | 同上 | 同上 | 同上 |

## 为什么 lane 没发现

cron61b 的 verify 只跑了 `scripts/test-cron-catchup.mjs` + `test/facet-work-cell.test.mjs`（24/24 绿）；这两个文件不在它的跑测集合里。**4.5 纪律（合并后主树复跑）当次只复跑了 lane 自己跑过的文件——覆盖集要扩到「仓库测试全集里的受影响面」**，这是 4.5 的判据缺口。

## 待办（本 change 的 follow-up，不硬修）

1. 四个测试迁移到新契约：
   - delegation-a2a：断言写进 cell（`facetWorkCell.hydrateTaskRecords`）而非 jobs.json 文件；
   - cron-parity 三条：断言「重启后 kernel 从 binding 恢复 cadence，`nextAt`/`nextRun` 在未来」，去掉 `rec.job`。
2. **4.5 的覆盖率判据升级**：合并后复跑不能只跑 lane 的 verify 集，要跑「被改动模块的引用者测试」——本 case 是 `task-engine.js`/`cron.js` 的调用方测试（test-cron-parity、test-agent-delegation-a2a、test-cron-*）。

## 判据（迁移后）

`node --test scripts/test-cron-parity.mjs scripts/test-agent-delegation-a2a.mjs` 全绿，且不得以删测试/放宽断言通过。
