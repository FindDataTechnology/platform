# Design

## Context

见 proposal「Why」。当前相关实现：

- `dsh-profile.js` 为每个 server 生成一条 `@deepseek-ai/dsh-mcp-client` loader entry，`config` 目前只有 `serverName` 与 `failOnStartupError:false`；未设 `startupTimeoutMs`，即每次激活按 SDK 默认等待。
- `server.js` 启动顺序：`writeMcpPatch`（第一版，无卫星 host）→ `startCellSatelliteHost`（读 patch、起 host）→ 设 `MCP_SATELLITE_HOST_URL` → `writeMcpPatch`（第二版，带 host URL）。两次写内容必然不同。
- 冷启动实测（2026-12-01）：`profile 8.8s / spawn 0.1s / handshake 38.4s`（20 servers）；握手时长与 server 数线性：15→32s、20→38s、41→64s。

## Goals / Non-Goals

**Goals:**

- 冷启动的「可对话」时间与**可选** MCP server 数量解耦；一个坏 server 不再把等待拖到分钟级。
- 一次唤醒只写最终形态的 profile 一次，复用成为可验证事实。
- 新 pod 首访不被磁盘冷读放大。
- 每次唤醒都能从分段日志回答「慢在运行时还是某个 server」。

**Non-Goals:**

- 不改 MCP 工具命名、鉴权、卫星宿主共享模型。
- 不把全员改成 `policy: always`（容量决策另立）。
- 不实现 MCP 热插拔的新协议（沿用既有 reconnect/工具同步语义）。

## Decisions

### D1 每 server 启动预算（默认 1.5s，可配）

在生成的每条 mcp-client entry 上加 `startupTimeoutMs`。默认 **1500ms**：握手线性增长说明 loader 的激活是逐个等待的（否则 20 个 server 不会呈现 2s/server 的累加），预算必须小于平均值才能压缩整体；单 server 慢连接的现实代价（1.9s 均值）证明 1.5s 不会误伤健康 server。部署可用 `MCP_STARTUP_TIMEOUT_MS` 覆盖，单个 server 可用 `mcp.json` 里的 `startupTimeoutMs` 覆盖。

**替代**：全长等待（现状）。否决：一个不可达 server 就把 ready 推到分钟级。

### D2 启动分级：核心先就绪，可选后补挂（spike 后落地）

核心集 = 对话与团队最小面：`actions, fleet, library, cron, delegation, fd-memory, input-request`；其余为可选。启用时：只把核心集写进启动 patch → runtime ready → 余下 server 用既有 patch 热换（`PLATFORM_MCP_HOTSWAP` 通道）补挂。

**先做 spike**：在同一 cell 上量「核心集 only」的握手时间与「全量 + 1.5s 预算」的握手时间；两者差距 ≥ 8s 才实现分级，否则只保留 D1（分级的状态机成本不值得）。

**替代**：把所有 server 都设成可选、懒连接。否决：`dsh-mcp-client` 没有懒连接语义（apply 时即连接），要实现等于自造一层代理。

**实现状态（2026-12-01）**：分级代码已落（`MCP_STARTUP_TIERING`，需 `PLATFORM_MCP_HOTSWAP!=0`），但部署里 hot-swap 为 0 —— dsh 0.2.2 实测 MCP server-set 增删不热生效，补挂只能重启子进程并打断在途回合。因此本迭代**不启用**；等 dsh 热插拔可用或做「空闲后台重启」再开。

### D3 单写：先算共享集合，再起 host，再写一次

把 `writeMcpPatch` 拆出「只计算 entries / 共享集合、不落盘」的模式（`dryRun` 或 `returnEntries`），流程改为：

```
compute entries (no write)
  -> startCellSatelliteHost(entries)   // 不再读 patch 文件
  -> env.MCP_SATELLITE_HOST_URL = url
  -> writeMcpPatch(once, final)
```

host 起不来时退回「无 host」的最终形态也只写一次（fail-open 语义不变：用 stdio entries）。

### D4 静态预热：启动后读壳入口与首屏资产

网关/单进程服务启动完成后（`setImmediate`），读 `web/dist/index.html` 与其引用的入口 JS/CSS 一次；失败仅告警。预热不阻塞监听，不改变缓存头。

**替代**：CDN/边缘缓存。更强，但属基础设施另一条线；D4 用十行代码覆盖「刚调度的新 pod」。

### D5 观测：`mcp_ready_ms` 与 `mcp_timeout_count`

`[wake]` 增加两段：`mcp_ready_ms`（最后一批 server 激活完成的时间）、`mcp_unreachable`（同一预算内预检不可达的 HTTP server 数；子进程内超时在 cell 日志）与 `mcp_budget_ms`；分级启用时再加 `tiered=1` 与 `deferred_servers=N`。

## Risks / Trade-offs

- [1.5s 太紧，健康 server 被误判超时] → 超时 server 按 reconnect 语义晚到；观测面统计超时率，按数据调预算（设计里保留 env 覆盖）。
- [分级导致工具面在头几秒不全，模型据此回答] → 就绪即表示「可对话」，工具面只列真实可用工具；首屏提示不承诺全量。若 spike 差距不足则不做分级。
- [单写重构改变 host 启动输入] → host 改为接收 entries；启动失败仍 fail-open 到 stdio 形态，且有既有 satellite 测试兜底。
- [静态预热把内存页占住] → 只读首屏 1–3 个文件（<2MB），对内存影响可忽略。

## Migration Plan

1. P1 D1 预算 + D5 观测（最小改动，先拿数据）。
2. P2 D3 单写（profile 分段立刻可见收益）。
3. P3 D4 静态预热。
4. P4 D2 spike → 决定是否实现分级。
5. 回滚：D1/D2 由 `MCP_STARTUP_TIMEOUT_MS` 与 `MCP_STARTUP_TIERING=0` 关闭；D3/D4 无开关但都是启动路径的等价替换（失败即旧形态）。

## Open Questions

- 预算默认值是否按 server 类型分档（本地卫星 500ms、远端 1.5s）？先用单一值观测一周再分档。
