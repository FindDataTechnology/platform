# Design: tide-blueprint-events-batch-scope

## D1. 为什么分片 + kinds 过滤，而不是调大 SAB

`pg-sync` 走 64MB 每方向的 `SharedArrayBuffer`。`listTaskEventsAcrossTasks(allTaskIds)` 返回
全表事件并 `JSON.stringify`，当前 283–335MB，且随每次任务 transitions 持续增长；调大 SAB
只是把爆炸半径推到内存和主线程 JSON.parse 上，迟早再越界。正确修法：

1. 调用方只取自己消费的事件类型：`gatesFromLedger` 只读 `task.gate*`；
2. `listTaskEventsAcrossTasks` 内部按 `chunkSize`（默认 200 个 taskId）分批查询，每批结果单独
   从 worker 回传；返回前按 `id` 升序合并，调用方看到的仍是同一数组语义；
3. 无 `kinds` 的旧调用仍可用，但同样受分片保护（单片 200 个任务事件，单任务最大 6MB 级，远低于 64MB）。

## D2. `gatesFromLedger` 批量路径

```js
const BATCH_GATE_EVENT_KINDS = ["task.gate", "task.gate_settled", "task.gate_unknown"];
for (const e of ledger.listTaskEventsAcrossTasks(allTaskIds, { kinds: BATCH_GATE_EVENT_KINDS })) { ... }
```

`listTaskEventsAcrossTasks` 在 `lib/wave-ledger.js` 里支持 `{ kinds, chunkSize }`；merge 占位卡分支
直接使用 `eventsOfTask(task.taskId)`（已含 gate kinds 事件），不再触发逐卡全量查询。

## D3. bundle 闸的两处语义修正

`scripts/tide-run-backlog.mjs`：

1. `judged(pair)` 先检查两端的 `doc.gateSource`：
   - 任意一端为 `unavailable:*` → `{ status: "unavailable", reason: "gate_source_unavailable" }`；
   - 不比较 `boards`，因为不可用读面产出的 board 不可信（避免「凑巧相等 = pass」和「字节数不同 = block」）。
2. 初始 `block` 时：
   - 若 `reason === "gate_source_unavailable"` 不再 rebuild（重建也不修台账读面）；
   - 否则若 `scripts/build-facet-cli.mjs` 存在，重建 repo-local bundle，并用
     `process.execPath [repo/facet/cli/dist/facet.js, "tide","blueprint","list","--json"]` 对源码端重拍；
     重建后 `pass` 才放行，否则仍 `block` 并带 `rebuild` 诊断。这样已安装 bundle 陈旧不会把
     修复后的源码锁死。

`runBundleCoherence` 仍返回相同结构；调用方按既有 `block` 降 gate / `unavailable` 记
`task.bundle_unverified` / `pass` 放行的逻辑消费，不新增 silent pass。

## D4. 测试策略

- `scripts/test-blueprint-events-batch-scope.mjs`：
  - 名称含 `blueprint batch events stays under pg-sync budget`：用临时 SQLite DB 建任务+事件，
    调用 `listTaskEventsAcrossTasks(ids, { kinds: ["task.gate"], chunkSize: 1 })`，断言只返回 gate 事件、
    跨 chunk 合并后按 id 排序；并用静态断言确认 `gatesFromLedger` 不传空 kinds / 不逐卡全量读 merge 卡。
  - 名称含 `blueprint list gate source reads ledger`：可选真实 PG 冒烟（无 PG env 时跳过），或
    用 mock 验证 `kinds` 参数只含 gate 事件。
- `scripts/test-bundle-gate-unavailable-rebuild.mjs`：
  - 名称含 `bundle gate reports unavailable when gate source is unavailable`：注入两端的 JSON 都带
    `gateSource: "unavailable: ..."`，断言 `runBundleCoherence` 返回 `unavailable/gate_source_unavailable`，
    `status !== "pass" && status !== "block"`。
  - 名称含 `bundle gate rebuilds repo bundle before blocking stale installed end`：构造 temp repo
    （有 `facet/cli/facet.js`、`scripts/tide.mjs`、`scripts/build-facet-cli.mjs`），首次 exec 让 bundle 端返回
    旧 boards、source 返回新 boards（block）；rebuild 后 dist 端返回与 source 一致 → 断言最终 `pass`
    且 `rebuild.ok === true`。