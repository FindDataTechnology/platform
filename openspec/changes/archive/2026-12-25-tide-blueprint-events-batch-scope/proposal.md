---
story: none
story_exempt_reason: "纯工具/测试基建：台账批量读面载荷治理与 bundle 闸可用性判定——机制面，产品故事由 tide 蓝图另行承接"
---
# Proposal: tide-blueprint-events-batch-scope

## Why（2026-12-22 巡检 #86 实测）

`gitee/main` commit `94f6100971`（board 读面改批量集合读）让 `scripts/tide-blueprint.mjs::gatesFromLedger`
调用 `ledger.listTaskEventsAcrossTasks(allTaskIds)` 时**不传 kinds、不分片**，一次把全部
117k+ 条 `task_events`（序列化后 283–335MB，且随台账增长）通过 `pg-sync` 单条响应读回。
`lib/pg-sync.js` 的 SharedArrayBuffer 每方向只有 64MB，worker 直接返回：

```
pg-sync response too large: 335405713
```

`tide blueprint list --json` 的 `gateSource` 因此变为
`unavailable: 台账读取失败：pg-sync response too large: 283591567`；
`scripts/tide-run-backlog.mjs::runBundleCoherence` 把两端（bundle/source）返回的这条错误文本按字节数比较，
判 `dual_end_diverges` → `block`，把本批所有触碰 bundle 闭包的卡 gate 降为 block。

实测受害者（巡检 #86）：

- `tide-no-orphan-subprocesses`：1.1–1.4 全部交付提交已落分支，但波末 bundle 闸 block
  （`335405713 ≠ 335406001`），7 张卡 0/7 done；
- `tide-worktree-ownership`：1.1 提交已落，1.2–1.4 被同一 bundle block 卡住，7 张卡 0/7 done；
- 任意后续修改 `lib/wave-ledger.js` / `scripts/tide-blueprint.mjs` 等 bundle 闭包文件的 change
  都会在收尾被同一缺陷拦下——这是全局性收编阻塞。

另有两个放大缺陷：

1. `runBundleCoherence` 的 `judged()` 不识别「两端都报 `gateSource: unavailable:*`」：它把
   failed ledger read 当成正常 board 文档逐字段 diff；字节数每次随台账变化，必然 block；
   若某次凑巧相等还会误判 pass（把「台账读不到」当一致）。
2. 初次对拍为 `block` 时直接返回、不尝试 `scripts/build-facet-cli.mjs` 重建：当已安装 bundle
   仍是旧缺陷版而源码已修复时，唯一的放行路径（重建后 repo-dist 对 source）被短路，形成死锁。

## What Changes

1. **批量事件读面有界化（`lib/wave-ledger.js` + `scripts/tide-blueprint.mjs`）**
   - `listTaskEventsAcrossTasks(taskIds, { kinds, chunkSize = 200 })`：按 `chunkSize` 分片查询任务
     ID，每片独立走 `pg-sync`（单次响应远低于 64MB）；支持 `kinds` 过滤；合并后按 `id` 排序，
     返回 shape 不变。
   - `gatesFromLedger` 的批量路径只请求 gate 事件：`kinds: ["task.gate", "task.gate_settled", "task.gate_unknown"]`
     （`gatesFromLedger` 只消费 `task.gate*`；`task.merge_admission` 占 78MB+ 且完全无用）。
   - merge 占位卡的 story evidence 提取改用批量 map 中的 `eventsOfTask(task.taskId)`，不再每张卡单独
     `listTaskEvents(taskId)` 全量读。
   - 验收期望：`tide blueprint list --json` 在 PG 上 `gateSource === "ledger"`，不再出现
     `pg-sync response too large`；`node scripts/tide-blueprint.mjs list --json` 可正常输出（当前
     源码返回 unavailable 即红）。

2. **bundle 闸语义与重建路径（`scripts/tide-run-backlog.mjs`）**
   - `judged(pair)`：若任一端 JSON 文档的 `gateSource` 以 `unavailable:` 开头，直接判
     `{ status: "unavailable", reason: "gate_source_unavailable" }`，不拿不可用读面做字段 diff，
     更不冒充 pass；由调用方落 `task.bundle_unverified` 留痕。
   - 初始 `block` 且原因不是 `gate_source_unavailable` 时，若 `scripts/build-facet-cli.mjs` 存在，
     先在 `repo` 重建 repo-local bundle，再用 `facet/cli/dist/facet.js` 与源码端重拍；
     重建后仍不一致才判 block；重建失败/超时保留 block 并附 rebuild 信息。避免「已安装 bundle
     陈旧」把已修复源码永久挡在 merge 外。
   - 既有 `skipped` / `unavailable`（进程起不来）/ `pass` 行为保持不变。

## Non-Goals

- 不扩大 `pg-sync` SAB 到几百 MB（无界读本身是缺陷，分片+投影才是修法）。
- 不改 `tide blueprint` 的 KPI/verdict 计算规则、不删历史事件、不手写 SQL 改台账。
- 不直接改共享主树或 `/opt/homebrew` 安装包；只通过 Tide change/worktree → gate → admit → steward merge。
- 不覆盖 `tide-no-orphan-subprocesses` / `tide-worktree-ownership` 的实现范围；它们在本修复合入后
  由巡检重派/续跑。

## 判据摘要

- 红→绿单测：`node --test scripts/test-blueprint-events-batch-scope.mjs`
- 红→绿单测：`node --test scripts/test-bundle-gate-unavailable-rebuild.mjs`
- PG 集成冒烟：`node -e "... tide-blueprint.mjs list --json ... gateSource === 'ledger'"`
- 回归：`node --test scripts/tide-blueprint.test.mjs`（若文件路径存在，按实际测试文件）
- `openspec validate tide-blueprint-events-batch-scope --strict`