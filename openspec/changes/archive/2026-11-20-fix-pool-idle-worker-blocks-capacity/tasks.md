## 1. 判据与回收

- [x] 1.1 `server/worker-slots.js` 增加纯谓词 `retireCandidate(persona)` / `hasRetirableIdle(persona)`：空闲 ∧ 岗位 ≠ 目标 ∧ 该岗位不在 `waiting` 任何任务的目标里；多个候选取 `lastUsedAt` 最老者——验证：单测直接断言候选选择表（无空闲→null、唯一空闲但岗位有人等→null、两个空闲→选更久未用的那个）
- [x] 1.2 增加 `retireIdleWorker(persona)`：同步 `workers.delete` → 复位 `humanPriority` 的 `humanExtraOut` → `stopBridge` → `emitPoolState` → 一行日志（岗位 + 未用秒数）——验证：单测断言回收后 `workers.size` 立刻 -1、`stopBridge` 被调用一次、`humanExtraOut` 复位
- [x] 1.3 扩展 `placeable`：`workers.size + spawning < cap` 不成立时，先试人优先额外槽（`human && !humanExtraOut`），再试 `hasRetirableIdle(persona)`；两者皆无才不可派——验证：`cap=1`、一个空闲不匹配 worker、一条到期任务 → 该 id 被判可派
- [x] 1.4 派发分支：`beyondCap` 时按 1.3 的同一顺序处理；非人优先且回收成功则**重算** `beyondCap` 再进 `spawning++`；回收失败才 `return`——验证：`spawning` 不泄漏（回收路径上每次 `spawning++` 都有对应 `.then/.catch` 的 `spawning--`）

## 2. 红证明（先红后绿）

- [x] 2.1 先写用例、在**未改动**的实现上跑：`cap=4`，两个 worker 空闲且岗位无人排队，队列里 6 条其它岗位 → 断言「其中一条开始执行」**必须失败**——验证：记录这条失败输出（证明用例能红，而不是恒绿）
- [x] 2.2 改完实现后同一用例转绿，且断言 `workers.size` 始终 ≤ cap——验证：用例内采样 `poolStats()`，任一时刻 `busy + idle ≤ cap`
- [x] 2.3 反向用例：唯一空闲 worker 的岗位仍有排队任务 → 不得被回收，新岗位任务留在队列——验证：断言 `workers.size` 不变、被保护 worker 仍在、目标任务仍 queued
- [x] 2.4 人优先不被动摇：`beyondCap` 的人唤醒仍走额外槽（`humanExtraOut` 置位、不回收他人 worker）——验证：断言 `stopBridge` 未被调用一次

## 3. 回归

- [x] 3.1 `e2e/worker-pool.spec.js` 既有用例全绿（cap 0 串行语义、persona 复用、跨会话 id 隔离）——验证：改后跑该 spec
- [x] 3.2 池内回合隔离与卫星数不增的判据不变（本 change 不新增 worker 类型）——验证：`git diff` 只触及 `scheduleNext` 及其辅助函数，`spawnWorker` 未改
- [x] 3.3 cap 0 路径逐字节不变——验证：`readCap()` 与 `attachWorkerPool` 的早退分支未改；`grep -n "cap <= 0" server/worker-slots.js` 仍为第一道门

## 4. 上线与观测

- [x] 4.1 出片并回填 `image-publish`（只 `server/worker-slots.js` + 测试的 delta）——验证：镜像内 `grep -c "retired idle" app/server/worker-slots.js` = 1
- [ ] 4.2 线上读数：`/api/tasks/stats` 的 `idle>0 && queued>0` 组合在秒级内消失；`busy` 能顶到 cap——验证：连续两次采样（间隔 60s）记录 `workers` 与 `executions`
- [ ] 4.3 对照昨日同窗口的丢弃数：`queue staleness` 在早高峰 3h 内应从 11 条显著下降，且每日轮不再出现「超过 60 分钟仍未开跑」——验证：重跑本 change 的诊断脚本，输出对照表
- [x] 4.4 `openspec validate fix-pool-idle-worker-blocks-capacity --strict` 通过

## 归档豁免

归档豁免：2026-11-21 归档时任务正文未随实施回勾，未逐条复核；行为证据见归档提交 f731ba4e9
