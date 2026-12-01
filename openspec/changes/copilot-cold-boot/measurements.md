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

## 叠加后复测（2026-12-01 13:2x，prod 换 pod 后，`[wake-sub]`）

同两个 cell 在 shakeout pod（含 deferred satellite）上的第一轮唤醒：

| 阶段 | 2b043c (20) 前 → 后 | 1da519 (15) 前 → 后 | 3fdc7b (41) 前 → 后 |
|---|---|---|---|
| satellite-host | 7.1s → **0.37s** | 8.3s → **0.17s** | 26.7s → **0.70s** |
| profile | 7.9s → **3.7s** | 75.9s → 29.8s | 78.8s → 43.4s |
| spawn+handshake | 39.0s → 16.1s | 68.4s → 16.4s | 44.4s → 31.7s |
| total | 45.0s → **19.3s** | 128.4s → **46.0s** | 119.4s → **70.2s** |

- 卫星「up in」时间没变（同一 cell 内仍然一起收敛在 4–12s），但它们**落在 dsh 握手窗口内**：1da519 的 4 个卫星 12.5s 全上，握手 16.4s 才结束——原来这两段是相加的。
- profile 剩下的 30–43s 主要是冷进程模块装载与 `mcp-compose`/`mcp-write` 的第二次组合（3fdc：boot-workspace 5.6s + compose 9.0s + write 13.9s + 其它 ≈ 14s），不再是卫星。
- 真机（ego，platform-test = 3fdc）：发送即出用户气泡「工作区准备中，就绪后自动发送」+ 唤醒倒计时（19s 起跳），87s 时倒计时结束、prompt 自动发出，随后「思考中…」→ 1 秒后回答「收到」。全过程无「未送达」。
- 观察到一次客户端闪现 `Cannot read properties of null (reading 'sessionManager')`（配置切换瞬间，随后自愈；字符串不在本仓源码里，来自 dsh 子进程错误事件），记为独立待查项。

## pod CPU 与唤醒并发（2026-12-01 追加）

同一批 cell 在「pod CPU limit=1、prewarm 并发 4」时，冷唤醒被拉回 93–98s（`mcp-compose` 22.7s、`mcp-write` 38.0s）——而同一个 pod 热起来后组合只要 4ms，说明瓶颈不是代码路径而是**1 核上的并发争抢**。

| 配置 | 3fdc (42) total / profile | 1da5 (15) total / profile |
|---|---|---|
| 1 核 + prewarm 4 | 141.2s / 93.4s | 141.9s / 98.3s |
| 4 核 + prewarm 4 | **60.1s / 45.7s** | **60.4s / 46.5s** |
| 4 核 + prewarm 2（`12f4f23`） | 待测 | 待测 |

- 部署：`platform` pod `limits.cpu: 1 -> 4`（request 仍 1、内存 7Gi 不动；cheap-7 8 核常年 15% 占用）。
- 代码：`gateway/prewarm.js` 并发默认 4 -> 2，可用 `PREWARM_CONCURRENCY` 覆盖——滚动后所有 cell 同时被预热是最坏的冷缓存时刻。
- 剩下的大头仍是 dsh 逐条 loader entry 的顺序握手（15–18s）与冷进程模块装载（`mcp-compose`/`mcp-write` 在 4 核、并发 3 个 cell 下仍有 5–9s）。
- 未做（记录）：`llm-guard` 的 10s 网络探测仍串在 profile 之后；可前移为与 profile 写并行的 promise，约省 2–7s，改动在 `server.js` 的热启动路径，单独评估。

## 最终一组（4 核 + prewarm 并发 2，`sha-12f4f23`）

| cell | total | profile | spawn+handshake |
|---|---|---|---|
| 3fdc (42 servers) | **55.5s**（1 核时 141.2s / 原始 119.4s） | 42.2s | 20.2s |
| 1da519 (15) | **49.5s**（1 核时 141.9s / 原始 128.4s） | 37.8s | 11.9s |
| 2b043c (20) | **14.5s**（原始 45.0s） | 2.0s | 12.7s |

剩余 profile 42s 的构成（3fdc）：`boot-workspace` 0.2s + `mcp-compose` 10.0s + `satellite-host` 0.3s + `mcp-write` 8.5s + `llm-guard` 4.4s + 其它（冷模块装载/DB）≈ 19s。`mcp-compose/mcp-write` 是同一份组合被算两次（dry 一次、正式写一次），仍是下一步可砍的 18s。

## 最后一组（`sha-0cb5cba`：llm-guard 与 profile 写重叠）

| cell | total | profile | 备注 |
|---|---|---|---|
| 3fdc (42) | **52.1s**（上一片 55.5s） | 37.1s | llm-guard 实测 26.1s，但全程与 mcp-compose(9.8s)/mcp-write(8.9s) 并行，不再相加 |
| 1da519 (15) | **44.5s**（49.5s） | 31.8s | llm-guard 20.6s，同样被重叠 |
| 2b043c (20) | 14.3s | 1.6s | guard 1.5s |

真机（ego，platform-test，42-server cell 冷唤醒）：发送即出气泡 + 倒计时，**21s 倒计时结束自动发出，30s 内出「收到」**（同一 cell 最早是 87s 发出、130s 出答案）。

副产物：这一轮的 guard 日志显示默认模型 `cohere/north-mini-code:free` 在 OpenRouter 已无 provider（HTTP 404），guard 判 inconclusive 保留了配置——道本身是暗的，值得单独立项换默认模型。

## 仍未做

`mcp-compose` + `mcp-write` 是同一份组合算两次（约 18s）：抽「组合一次、写一次」要动 `dsh-profile.js` 650 行共享写入尾段，两次试做都把文件切坏（已从 git 恢复），收益 ~8s、回归面是全员 MCP patch，留单独一程。
