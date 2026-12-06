# Proposal

## Why

`gateway/cell-disk.js` 里的 `evictLeastRecentlyUsed`（:204）实现了「按 LRU 删
workspace 直到回到上限」，但**全仓只有单测在调**（`scripts/test-cell-storage-budget.mjs`）；
生产路径 `gateway/spawner.js` 的 `ensure()` 只读磁盘计量，`state === "over"` 时直接
抛 `cell_disk_over_limit`（:806，503）。

于是形成一个死锁：cell 超限 → 唤醒被 503 拒绝 → 它自己没有任何机会变小 →
永久不可唤醒。`workspace/` 恰恰是 platform-cell-state-protection 唯一声明为
可再生的部分（cell 唤醒时 spawner 的 mkdir 会给一个空目录），删它不阻断启动。

## What Changes

- `gateway/cell-disk.js` 新增 `evictOverCellWorkspace({root,userId,reading,evict})`：
  超限时用既有 `evictLeastRecentlyUsed` 删除该 cell 自己的 `workspace/`
  （limit=0，即「尽力清空 workspace」），仍受 `CELL_WORKSPACE_EVICT` 显式开关约束；
  开关关闭时是 dry run（报告 `wouldEvict`，不删）。
- `gateway/spawner.js` 的 over 分支：先尝试 evict，成功后 `diskMeter.invalidate`
  并重新计量；仍为 over（index+sessions 自身就超硬阈值，或开关关闭）才抛 503。
- 拒绝错误文案改为「cell is over its disk limit」（不再只怪 workspace）。

## Impact

- 能力：`tenant-cell-runtime` 的磁盘预算/唤醒面、`park-platform-cells` 的 workspace 淘汰。
- 文件：`gateway/cell-disk.js`、`gateway/spawner.js`。
- 风险：删除 workspace 会丢 agent 产出（可再生但可能未导出）。这与既有裁决一致：
  2026-12-03 环境所有者允许在当前测试环境删除；对真实用户仍须重新决策。
  默认开关 off 保证不擅自删除。
- 负例：未超限的 cell 不删；开关 off 时超限 cell 仍拒绝（dry run，仅报告）。

## Evidence (before)

`git grep evictLeastRecentlyUsed` 只命中 `cell-disk.js` 定义与
`scripts/test-cell-storage-budget.mjs`；`gateway/spawner.js` 无调用。
`ensure()` 的 over 分支只有构造 Error + throw，没有任何释放动作。
