# Delta: tide-blueprint-events-batch-scope

## ADDED Requirements

### Requirement: 蓝图批量读面不得越过 pg-sync 单响应预算

`lib/wave-ledger.js::listTaskEventsAcrossTasks(taskIds, { kinds, chunkSize })` SHALL 按 chunk
分片查询任务事件（默认 200 个 taskId/片），支持 `kinds` 过滤，并在返回前按 `id` 升序合并。
`scripts/tide-blueprint.mjs::gatesFromLedger` 的批量路径 MUST 只请求 gate 相关事件
（`task.gate` / `task.gate_settled` / `task.gate_unknown`），不得把全表 117k+ 条 `task_events`
（280MB+）塞进单条 `pg-sync` 响应。merge 占位卡的 story evidence 读取 MUST 复用批量事件 map，
不得逐卡调用全量 `listTaskEvents(taskId)`。

#### Scenario: 蓝图 board 在 PG 台账上读到真实 gate 来源
- **WHEN** 以 `TIDE_PG_*` 环境运行 `node scripts/tide-blueprint.mjs list --json`
- **THEN** 进程成功输出 JSON 且 `gateSource === "ledger"`，不得出现
  `unavailable: 台账读取失败：pg-sync response too large:*`

#### Scenario: 批量事件读取按片合并且只含请求的 kinds
- **WHEN** 构造多个任务的 `task.gate` 与非 gate 事件，调用
  `listTaskEventsAcrossTasks(taskIds, { kinds: ["task.gate"], chunkSize: 1 })`
- **THEN** 返回仅含 `task.gate` 事件，覆盖所有任务，且结果按 `id` 升序

### Requirement: bundle 闸不把不可用 gateSource 当作可用对拍，且不因陈旧已安装 bundle 短路重建

`scripts/tide-run-backlog.mjs::runBundleCoherence` 的判定 SHALL 满足：

1. 任一端文档的 `gateSource` 以 `unavailable:` 开头时，结果为
   `status: "unavailable"`、`reason: "gate_source_unavailable"`，不能因字节文本差异判 `block`，
   也不能因两端文本碰巧相等判 `pass`；
2. 初始判定为 `block` 且原因不是 `gate_source_unavailable` 时，若仓库存在
   `scripts/build-facet-cli.mjs`，MUST 先在仓库内重建 bundle，再以
   `facet/cli/dist/facet.js` 对源码端重拍；重建后一致才可 `pass`，否则仍 `block` 并携带
   `rebuild` 诊断；
3. `skipped`、进程无法启动的 `unavailable` 与正常 `pass` 行为保持不变。

#### Scenario: 两端都读不到台账时判 unavailable 而非 block/pass
- **WHEN** 注入的 bundle 端与 source 端 JSON 都返回
  `gateSource: "unavailable: 台账读取失败：pg-sync response too large: 1"`（或字节数不同）
- **THEN** `runBundleCoherence` 返回 `status === "unavailable"`、`reason === "gate_source_unavailable"`

#### Scenario: 陈旧已安装 bundle 经仓库重建后可放行
- **WHEN** 首次对拍 bundle 端返回旧 boards、source 端返回新 boards，且仓库可成功执行
  `scripts/build-facet-cli.mjs` 产出与 source 一致的 `facet/cli/dist/facet.js`
- **THEN** `runBundleCoherence` 最终返回 `status === "pass"` 且 `rebuild.ok === true`