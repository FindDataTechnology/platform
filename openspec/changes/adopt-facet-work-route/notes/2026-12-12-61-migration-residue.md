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

1. 四个测试迁移到新契约：**已完成（2026-12-12，本簇 `tide/mig61`）**。
   - delegation-a2a：断言写进 cell（`facet/bindings.json` + `facetWorkCell.hydrateTaskRecords()`），不再读 `jobs.json`；并加「新 cell 从盘上重启后按 binding 恢复 a2a target」断言。
   - cron-parity 三条：去掉 `rec.job`；boot 用例改为「旧锚点 interval 行 + 绑定在盘，boot 后 kernel 恢复 cadence、`nextRun` 在未来、driver 是唯一时钟」；resume/update 断言 cadence 保留且 `nextRun` 在未来。
2. **4.5 的覆盖率判据升级**：合并后复跑不能只跑 lane 的 verify 集，要跑「被改动模块的引用者测试」——本 case 是 `task-engine.js`/`cron.js` 的调用方测试（test-cron-parity、test-agent-delegation-a2a、test-cron-*）。**（流程口径，未完成）**

## 迁移记录（2026-12-12）

- 改动文件：只有两个测试文件（`scripts/test-cron-parity.mjs`、`scripts/test-agent-delegation-a2a.mjs`）；产品代码零改动。
- 断言清单（迁移后仍实质，未删测试、未放空）：
  - a2a：`bindings.json` 有该 id 的 `targetType:"a2a"` / `preset:"a2a-demo"`、无 `status` / `nextRun`；`hydrateTaskRecords()` 可见同一条记录；`jobs.json` 不存在；重启 cell 后 `listTasks()` 的 `target` 仍是 `{type:"a2a",ref:"a2a-demo"}`，prompt 不变。
  - parity boot：seed 一条 `anchor = now-90min`、`interval 30min`、从未运行的记录 → boot 后 `interval` 从 binding 恢复、`binding.anchor` 保留、`runs===0`、`nextRun > now`、`driver.running===true`。
  - parity resume：pause 后 `paused===true` → resume 后 `paused===false`、interval 保留、`nextRun > now`。
  - parity update：创建即 `nextRun > now`；原地改 prompt 后 id/interval 不变、`nextRun > now`。
- 命令与结果（本机 `PATH` 前置 `/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin`；`node_modules` 为共享树软链）：
  - `node --test scripts/test-cron-parity.mjs scripts/test-agent-delegation-a2a.mjs` → **21/21 pass**（连跑 3 次同绿）。
  - 迁移前基线：parity 7/10、a2a 10/11（红因即上表四条）。
- 附带观察（未修，非本簇范围）：`server/facet-work-cell.js:659 hydrateTaskRecords()` 写的是 `nextRun: task.nextAt ?? null`，但 `shape()` 输出的是 `nextRun`、没有 `nextAt`，于是重启后 `task-engine` 侧 `getRecord().nextRun` 为 null；内核读面（`cron.getJob` / `cell.get`）不受影响，本次断言走内核读面。建议主理人另开小 change 修正（改读 `task.nextRun`）。

## 判据（迁移后）

`node --test scripts/test-cron-parity.mjs scripts/test-agent-delegation-a2a.mjs` 全绿，且不得以删测试/放宽断言通过。

## 追加（同日，引用者测试全扫后）

按「被改模块的引用者测试」扫 `listJobs|facetCell.list|sourceTag` 全仓，另有两个文件红：

| 测试 | 断言的东西 | 6.1 后的真实契约 |
|---|---|---|
| `scripts/test-cron-tz-validation.mjs` | validation 重写已有值（读时规范化） | 6.1 后读不重写（kernel 持有 rhythm，host 只投影） |
| `scripts/test-boot-selfheals.mjs` | boot 后某 task 有非空 state | 6.1 后 boot 的 hydration 从 kernel 取，state 由 kernel 生命周期驱动（可能在 boot 时为 null） |

**已修的真回归（server 侧，本日修）**：`server/facet-work-cell.js` 的 `shape()` 缺 `sourceTag`/`preset`/`carrier`/`flow`/`card` 等 binding 字段的扁平透出——6.1 把它们挪进 `binding` 后读面不再暴露旧扁平形状，`cron.listJobs()` 的 sourceTag 消费者（fleet-decision-lane 等）找不到 job。快照 24 七个 unit shard 同时红的根因之一。修复：shape() 末尾 `...BINDING_FIELDS` 扁平透出（commit 见下）。

**mig61 lane 范围应扩到**：delegation-a2a（4 条之一）+ cron-parity（3 条）+ tz-validation（1 条）+ boot-selfheals（1 条）共 6 个测试。

## 追加 2（12-12 01:05，真回归第三批）

`scripts/test-fleet-decision-lane.mjs` 三条红（**本地/快照一致复现**，非环境差异）：

| 测试 | 断言 | 症状 |
|---|---|---|
| approved delivery survives vacancy: parked while vacant, delivered after restaff | restaff 后 `firedPrompts.length` 应为 1 | 实为 0——resumeJob 没把任务重新武装 |

**根因线索**：`cron.js:1106 resumeJob(id)` 用 `engine.getRecord(id)` 拿任务——6.1 后 source of truth 是 facetCell（`cron.getJob` 已是 `facetCell ? facetCell.get(id) : engine.getTask(id)`），但 resumeJob 仍读 engine 的旧 Map。若 engine 侧 paused 状态与 cell 不同步，`if (!task || !task.paused) return false` 即早退，restaff 的 reconcile 调 resumeJob 拿到 false、任务保持暂停、fire 不产出。

**这是 6.1 的真功能回归（不是测试问题）**：舰队 restaff（岗位恢复）部署不了。mig61 lane 的四个测试已处理，这条属同一迁移面的第三批。

**修复方向**：resumeJob/pauseJob 全部以 facetCell 为准（与 getJob/listJobs 同源），engine 只作无 cell 时的 fallback。
