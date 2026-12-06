# keep-one-satellite-host-per-cell（paas 侧实施 change）

跨仓 change 的任务总表在 finddata-openspec 仓 `changes/keep-one-satellite-host-per-cell`；本仓只承载任务 4.1 要求的 delta：对原 `share-mcp-satellites-per-cell` 落地的能力 `cell-mcp-host` 补运行期单例保证。

## Why

原能力只规定「每 cell 一份 MCP 卫星宿主」，但代码里这只是启动顺序约定。`initDshAgent` 在 dsh 初始化失败重试时会再次执行，直接覆盖 `ctx.mcpSatelliteHost`，旧宿主及约 13 个卫星子进程（≈5.8Gi）失去引用且退出时不会被停止。cell 内存翻倍，而 `satelliteHosts` 读面与存储采样都看不到泄漏。

## What Changes

- 为 `cell-mcp-host` 增加：启动前检查进程内已有宿主则复用，MUST NOT 创建第二份；确需重建 MUST 先 await 旧 host stop() 再起新。
- 退出/信号处理 SHALL 停止全部仍存活宿主，包括历史上被替换过的实例。
- 健康/心跳读面 SHALL 自报 `satelliteHosts` 数量（正常 0 或 1），>1 时可见。

## Impact

- Affected specs: `openspec/specs/cell-mcp-host`（ADDED：运行期单例、重建先停旧、退出停全部、数量可观测）
- Affected code: `server.js`（initDshAgent、启动重试、退出处理与健康读面）；单例复用测试已在 gitee/main 红绿，本 change 只补规格
- 不改卫星工具范围与请求语义，不改 worker pool 行为。
