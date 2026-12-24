# Superseded closure audit — 2026-12-25

- Change: `tide-blueprint-events-batch-scope`（原分支 `feat/tide-blueprint-events-batch-scope`，HEAD `0fbe8b0933`，2026-12-22 立项/交付，未合入 main）
- Closure: `superseded` — main 已在后续迭代中以不同实现覆盖同一缺陷面，本分支不再合入；分支与 4 个提交保留，worktree 清收时由 `tide direction residue` 留档快照并钉 `refs/tide-residue/<changeId>/<ts>`。

## 主树同能力实证（2026-12-25，规范树 `8210419b5f`）

1. 批量事件读面已按 `kinds/kindPrefix` + slim gate 投影裁剪，不再全量读回 335MB：
   - `lib/wave-ledger.js:2335` `listTaskEventsAcrossTasks(taskIds, { kinds = null, kindPrefix = null, slimGateDetail = false } = {})`
   - `scripts/tide-blueprint.mjs:383-398` 批量路径调用 `listTaskEventsAcrossTasks(allTaskIds, { kindPrefix: "task.gate", slimGateDetail: true })`
   - 实测：`TIDE_PG_HOST=127.0.0.1 TIDE_PG_PORT=5432 TIDE_PG_DATABASE=tide TIDE_PG_USER=chengsishi node scripts/tide-blueprint.mjs list --json` → `gateSource: "ledger"`（退出码 0）。
2. bundle 闸不可用语义与重建/留痕已有实现：
   - `scripts/tide-run-backlog.mjs:2932` 注释明确 `task.bundle_unverified` 不冒充 pass / block；
   - `scripts/tide-run-backlog.mjs:8233-8239` 记录 `task.bundle_unverified` 并打印告警。

## 结论

原分支的 `lib/wave-ledger.js` / `scripts/tide-blueprint.mjs` / `scripts/tide-run-backlog.mjs` 修改相对当前主树已大面积过时（+268 / -2142 行差异），强合会回退后续迭代。按 superseded 归档 change 文档；不新增代码。