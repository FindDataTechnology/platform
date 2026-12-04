# Proposal

## Why

2026-12-05 生产事故：aloadtree 的 cell 长到 3.9 GiB，而 `gateway/cell-disk.js` 的
`DISK_DEFAULTS.hardBytes = 2 GiB`（按「重 cell ≈ 1 GiB」定的）⇒ `classifyDisk` 判
`over` ⇒ spawner 拒绝启动 ⇒ 该用户所有 API 502、对话完全不可用。用户无法自救：要清数据
得有 cell 才能清。临时在 ConfigMap 加 `CELL_DISK_SOFT_MB/HARD_MB` 救急，代码层两处要治本。

## What changes

1. **默认值**：`DISK_DEFAULTS` hard 2 GiB → 8 GiB，soft 512 MiB → 4 GiB。注释写明依据
   （2026-12-05 实测 3.9 GiB）。默认值不再低于任何已观测 cell。
2. **`over` 不再拒绝启动**：`gateway/spawner.js` 的 `gateOverCell` 删除两处
   `throw overLimitError`，改为打一条可读告警（含 cell id、当前字节、soft/hard 限额、
   建议动作）后照常放行。运行中的 over cell 同样放行（不再 502）。
3. **拦在写入处**：新增 `gateway/cell-disk.js` 的 `overDiskError` / `refuseDiskOverWrite`，
   接进 `server/routes/documents.js` 的上传写路径（cell 进程内读自己的预算）——over 时
   新重型写入被拒（429 + 中文友好提示），不是拒绝启动。
4. **测试**：`scripts/test-cell-disk-over-startup.mjs`（单文件 node:test）：
   a) 3.9 GiB + 默认限额判 `ok`；b) over 时启动放行（告警含 cell id/字节/限额）且写入被拒；
   c) env 覆盖生效。旧代码上跑 a/b 红（先证伪），修复后 4/4 绿。

## Non-goals

- 不改 eviction 机制（`CELL_WORKSPACE_EVICT` 仍默认 off，删除仍是显式开关）。
- 不做平台代删用户数据（`platform-cell-state-protection` 原始判断对真实用户仍成立）。
- 不动 NodePort/ConfigMap 临时值（救急改动另议）。