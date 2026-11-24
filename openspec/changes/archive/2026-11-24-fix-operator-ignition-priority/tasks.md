> **延后（2026-11-21）**：排序部分已上产可追认（`server/worker-slots.js:702` + 三条用例），但 1b「老化豁免要有前提」未实现——`task-engine.js:1304` 的 `queueMaxAgeMs` 只读单个 env，没有 max(老化×3, 回合预算, 60min) 判据与 `stalledIgnition` 就绪面。**补 1b 前不得归档**，否则 spec 会声明不存在的降级行为。

## 1. Spec 对齐

> **2026-11-20 状态盘点（治理轮）**
>
> **排序部分已上产**：`QUEUE_HUMAN_PRIORITY` 在 `server/worker-slots.js:702` 生效，三张用例
> （outranks / keep FIFO / does not widen extra slot）在 `scripts/test-worker-pool.mjs:928/962/991`，
> 且 `e95542457`（池回收）与 `b5486a277`（human 优先）都已进部署源 `8ecba863d`（镜像 `sha-9364018`）。
> 第 2/3/4 组与第 1 组（spec 对齐，归档时应用 MODIFIED Requirement 即自证）可按此追认。
>
> **本 change 仍不归档的唯一原因：第 1b 组（老化豁免要有前提）未实现。**
> 仓库里没有"等待超限 = max(老化上限×3, 回合预算, 60 分钟)"的判据，也没有
> 超限后 human 轮 `skipped` / `/readyz` 停滞标识的代码（`task-engine.js` 只有
> `queueMaxAgeMs` 与 `stalled` 两个既有概念，没有 1b.1 那三条输入取 max 的实现）。
> 1b 是 2026-11-09 实测「57 分钟不丢也不跑」补进来的，是真缺口不是记账。

- [x] 1.1 应用 `specs/worker-pool/spec.md` 的 MODIFIED Requirement，覆盖 `openspec/specs/worker-pool/spec.md` 中「人的唤醒在人满时仍有通道」那条——验证：`openspec validate fix-operator-ignition-priority --strict` 通过，且归档后 `grep -c "由主槽串行链按"` 在正式 spec 里为 0
      —— 归档时完成（`~ 1 modified`）。核对见 1.2。
- [x] 1.2 确认正式 spec 里不再出现「由串行链自行保证排队优先级」的表述，且新增的「排序不扩大容量」「两个标记不可互替」两条在正文可检索——验证：`grep -n "SHALL NOT 互相替代\|SHALL NOT 扩大" openspec/specs/worker-pool/spec.md` 两条都有命中
      —— 实测：旧表述「由主槽串行链…保证」0 处；新表述「SHALL NOT 互相替代 / SHALL NOT 因任务获得更高排队次序而扩大」2 处；该 requirement 的 scenario 8 个（原 3 + 新增 5，零丢失）。

## 1b. 老化豁免的前提（2026-11-09 实测补入）

- [x] 1b.1 定义"等待超限"：上限 = max(老化上限 × 3, 回合预算, 60 分钟)——验证：单测断言三个输入各取哪一支，以及非法输入回落默认
      —— 实现为 `ignitionStallBoundMs(task)`，4 条用例断言三支各取哪支 + 老化关闭时一并关闭
- [x] 1b.2 有 `nextRun` 的点火轮超限时按普通轮 `skipped`，error 写明等待与"由下一次排期接替"——验证：构造 human 轮等待超限且无槽，断言 state=skipped 且 error 含两个要素
      —— 用例 `1b.2 a scheduled ignition past the bound is skipped…` 断言 state=skipped、error 含等待与接替者、skippedReason=ignition_stall
- [x] 1b.3 无 `nextRun` 的 manual 点火轮超限时不丢弃，但在就绪面暴露为可辨识停滞——验证：构造同场景，断言 state 仍 queued 且就绪面出现该轮的停滞标识（字段名以实现为准，须能从 `/readyz` 读出）
      —— 用例 `1b.3 …KEPT and surfaced as stalled` 断言 state 仍 queued、`stalledIgnition=true`、`queueHealth().stalledIgnitions===1`；**不并入 degraded**
- [x] 1b.4 未超限的点火轮仍豁免老化——验证：等待为上限的 1/2 时，断言不被丢弃
      —— 用例 `1b.4 an ignition inside the bound keeps the existing exemption`：等待为上限一半时仍 queued 且不标停滞
- [x] 1b.5 既有 `queuedby-human-exempts-queue-staleness` 的用例全绿（豁免本身不得被这次改动破坏）——验证：`node --test scripts/test-queue-staleness.mjs`
      —— `test-queue-staleness.mjs` 实测 **17 pass / 0 fail**（2026-11-21 复跑，含 `a manual run is never aged out`）

## 2. 验收锁定（测试已存在，本次确认为验收依据）

- [x] 2.1 三条用例在 CI 侧可独立运行且全绿——验证：`node --test scripts/test-worker-pool.mjs` 输出 15/15 通过，其中含 `outranks a waiting cadence fire`、`keep FIFO order`、`does not widen the human-only extra slot` 三条
      —— `node --test scripts/test-worker-pool.mjs` 实测 **32 pass / 0 fail**（2026-11-21 复跑；任务原文写的 15/15 已随文件增长过时）
- [x] 2.2 反向确认：把排序开关的读取改成恒 false 后，第 1 条用例必须转红（证明用例不是恒真）——验证：临时改动后运行该文件，`QUEUE_HUMAN_PRIORITY=1 … outranks` 用例失败；改动随即还原
  - **2026-11-22 13:55 实测完成**。把 `server/worker-slots.js:594` 的 `humanFirstEnabled()`
    改成恒 `return false`（临时），跑 `node --test scripts/test-worker-pool.mjs`：
    **`QUEUE_HUMAN_PRIORITY=1: a run-now'd cadence task outranks a waiting cadence fire`
    报红** —— `actual: 'queued'` / `expected: 'running'`（test-worker-pool.mjs:951）。
    还原后复跑 **32 pass / 0 fail**。⇒ 该用例确实依赖那条分支，不是恒真。
- [x] 2.3 Scenario 与用例逐条对位核对：`池激活时点火越过排队` ↔ 2.1 第 1 条；`排序不扩大容量` ↔ 2.1 第 3 条；`cap 0 休眠逐字节一致` ↔ 既有 cap 0 用例——验证：评审时逐条指出对应测试名
  - **2026-11-22 13:55 逐条点出测试名**（三条都能在文件里 grep 到，且都在 32 passed 里）：
    | Scenario | 测试名 | 行 |
    |---|---|---|
    | 池激活时点火越过排队 | `QUEUE_HUMAN_PRIORITY=1: a run-now'd cadence task outranks a waiting cadence fire` | `test-worker-pool.mjs:928` |
    | 排序不扩大容量 | `QUEUE_HUMAN_PRIORITY=1 does not widen the human-only extra slot` | `:991` |
    | cap 0 休眠逐字节一致 | `cap 0: humanPriority is inert (the pool never registers)` | `:440` |
    另附一条场景要求侧的：`池激活时点火越过排队` 的第二句「开关关闭时退回 FIFO」由
    `with the flag off, the same two tasks keep FIFO order (default behavior unchanged)`（`:962`）承担。

## 3. 文档一致性

- [x] 3.1 `.env.example` 与 `DEPLOY.md` 对 `QUEUE_HUMAN_PRIORITY` 的描述与 spec 一致（尤其「排序不是容量授权」这句）——验证：两处均含该约束的表述，且与 spec 措辞不冲突
      —— `.env.example:435-438` 与 `DEPLOY.md:488` 均已写明「排序不是容量授权」（2026-11-21 核实）
- [x] 3.2 确认 `WORKER_POOL_DEBUG` 的登记位置在「事故逃生阀」节而非普通配置节——验证：`grep -n "WORKER_POOL_DEBUG" .env.example DEPLOY.md` 命中逃生阀段落
      —— `WORKER_POOL_DEBUG` 在 `.env.example:443`（属 `:422` 的 Incident escape hatches 节）与 `DEPLOY.md:489`（`:476` 同节表内）（2026-11-21 核实）

## 4. 收口

- [x] 4.1 全量相关测试零回归——验证：`node --test scripts/test-worker-pool.mjs scripts/test-queue-staleness.mjs scripts/test-fleet-context-pressure.mjs` 全绿
      —— 三套件 2026-11-21 复跑：worker-pool **32/32**、queue-staleness **17/17**、fleet-context-pressure **22/22**，零失败
- [ ] 4.2 `openspec validate fix-operator-ignition-priority --strict` 通过后归档——验证：`openspec archive fix-operator-ignition-priority --yes --strict` 成功，`openspec list` 中该 change 消失且 spec 文件已更新

## 5. 待裁决（不阻塞归档，但需记录结论）

- [x] 5.1 裁决「`run now` 打在既有 cadence 任务上是否应获得额外槽」，并把结论写进本 change 的 `design.md` Open Questions——验证：结论以一句话形式落在文档里；若裁决为「授予」，另开 change 扩容量语义，不在本 change 内实施
      —— `design.md:59-61` Open Questions 已记：「点火是否应获得额外槽：现状授予『否』；若改为是须另开 change」
