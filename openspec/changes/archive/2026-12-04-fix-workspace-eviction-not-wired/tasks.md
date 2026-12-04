# Tasks

## 1. 淘汰接线

- [x] 1.1 `cell-disk.js` 导出 `evictOverCellWorkspace`：`state!=="over"` 早退；`over` 时用 `evictLeastRecentlyUsed([cell], 0, {evict})` 清该 cell 的 workspace。
- [x] 1.2 复用 `workspaceEvictEnabled()`：`CELL_WORKSPACE_EVICT=on` 才真删，默认 dry run。
- [x] 1.3 `spawner.js` over 分支先 evict → invalidate meter → 重新计量；仍 over 才抛 `cell_disk_over_limit`。

## 2. 验收

- [x] 2.1 `scripts/test-cell-storage-budget.mjs`：over cell + `evict:true` → workspace 目录被删、`evicted:true`。
- [x] 2.2 负例：over + `evict:false` → 目录仍在、`wouldEvict:["…"]`；`near` cell + `evict:true` → 不删。
- [x] 2.3 回归 `node --test scripts/test-spawner-registry.mjs scripts/test-cell-spawner-dedup.mjs scripts/test-cell-respawn-guard.mjs` 全绿。
