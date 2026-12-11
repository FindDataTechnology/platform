# reconcile 现状快照（2026-12-11 02:57，报告态 + apply 已执行）

## 五类计数（修正版 v2）

- archived: 17（--apply 转 done）
- active: 16（正常在途不动）
- elsewhere: 3（工作区根 openspec）
- superseded: 0  orphaned: 0

## 跨根同名修正（关键）

首版脚本把 `harness-skill-router` 判进 archived——命中的是 paas-deferred-mcp 的 12-05 旧归档；
但该 change 在 paas-tide 本仓 active（正在推进）。修正口径：**本仓 active 优先于外根历史归档**，
已写入 spec 与 tasks 1.1b。修正后 archived 18 → 17。

## apply 结果

- 台账状态分布: {'blocked': 1, 'done': 17, 'offered': 1, 'ready': 19}
- task.reconciled 事件: 17 条
- ready 36 → 19（16 active + 3 elsewhere）

## 已知遗留（不阻塞）

- 11 条 active 任务的 repo 字段指向已删除的 consume worktree——分类正确但字段陈旧，
  后续可 `tide repair-repo` 或下轮 reconcile 顺手修正。

## 明细来源

`/tmp/reconcile-report-v2.json`（逐条含 archivePath/foundIn/worktreeExists）。