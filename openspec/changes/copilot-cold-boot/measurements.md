# 冷启动实测（2026-12-01，prod cheap/fd-prod）

## 基线（修复前镜像 sha-8a50003 / cd0476e，`[wake]` 单行）

| cell | servers | profile | spawn+handshake | total |
|---|---|---|---|---|
| 2b043c | 20 | 7.9s | 39.0s | 45.0s |
| 3fdc7b | 41 | 78.8s | 44.4s | 119.4s |
| 1da519 | 15 | 75.9s | 68.4s | 128.4s |

## 分段归因（a254639 首次带 `[wake-sub]`）

同一批 cell 的 profile 窗口：

| 阶段 | 2b043c (20) | 3fdc7b (41) | 1da519 (15) |
|---|---|---|---|
| llm-profile | 192ms | 96ms | 89ms |
| credentials-store | 5ms | 3ms | 3ms |
| boot-workspace | 180ms | 92ms | 905ms |
| mcp-compose（dry 组合） | 108ms | **23.2s** | **16.3s** |
| satellite-host（起卫星） | **7.1s** | **26.7s** | 8.3s |
| mcp-write（正式写） | 279ms | **36.9s** | **27.0s** |
| skills-materialize | 1ms | 812ms | 492ms |
| presets/permissions/guard | <1s | <1s | <1s |

- **写文件本身不是瓶颈**：在活 pod 里对同一 cell 直接调 `writeMcpPatch(dryRun:true)`，冷 1.8s、热 4ms。
- **真正吃时间的是「同时起 41 个卫星子进程」**：`[satellite-host] <name> up in Xms` 显示同一 cell 内各卫星几乎同一时刻收敛（3fdc 全部 6.4–7.4s；1da5 全部 26.4–26.5s），是 CPU/启动争抢把每个子进程都拖慢，而不是某个 server 特别慢。卫星的启动又排在 patch 书写与 dsh spawn 之前，于是 compose/write 两段被争抢拖到 20–37s。
- 结论：profile 的 76–79s ≈ 「卫星进程群冷启动」+「同一窗口里的第二次组合与写」。预算是好的（dsh 侧 handshake 不再被单个坏 server 拖死），但**卫星启动必须在关键路径之外**。

## 本次改动（deferred satellite connect）

- `mcp-satellite-host.start({ awaitSatellites:false })`：先 bind HTTP 端口再连卫星；未连上的端点在健康面如实报 `up:false`、请求得到「未运行」（与卫星中途死亡同一形状），dsh 侧的 mcp-client 按既有 reconnect 语义补上。
- cell 启动路径（`startCellSatelliteHost({ awaitSatellites:false })`）因此把 6–27s 的卫星群启动与 dsh 的 39–68s 握手重叠，而不是相加。
- 单测：`scripts/test-mcp-satellite-host.mjs`「start() can return before the satellites finish connecting」。

## 静态预热 / 单写

- `[static-warm] read 2 first-paint asset(s) (1230696 bytes)`：每个新 pod 与每个 cell 启动都命中，首访不再付冷盘读。
- mcp.patch 每次唤醒至多一行 `wrote|reused`；dry 组合（`dryRun`）不落盘，正式写只在 host URL 确定后发生一次。

## 下一步（未做，另立 change）

- 手写 `dsh-mcp-client` 的每条 loader entry 由 cordis 顺序 apply，41 条 = 44–68s 握手；`startupTimeoutMs` 只能砍掉「坏 server」，砍不掉「41 个都健康」的线性成本。dsh 0.2.2 已带 `@deepseek-ai/dsh-mcp-manager`（每个 server 一个实例、可运行时增删、自带 `startupTimeoutMs`），把 MCP 面切到 manager 行是让握手不随 server 数增长的正路；需要先在 dsh-matrix 里验证 manager 行的 compose 与工具命名不变。
- 卫星群本身仍是「每 cell 41 个子进程」；若启动后健康面长期显示部分 up:false，再考虑按需连接（host 代理 tools/list 时懒连），而不是启动即全连。
