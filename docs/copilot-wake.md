# 副驾/对话唤醒延迟（copilot-wake-latency）

## 症状与实测（2026-12-01，prod）

- 冷态发送 → 第一个可见反馈 **21s**：其中 profile 重写 ~6s、dsh 子进程 spawn+initialize **11.7s**（pod 刚滚后曾 50.9s），其余是模型首 token。
- 期间界面**没有任何变化**（用户气泡只在服务器 `user` 回声时渲染）。
- 暖态：开副驾 0.36s、首 token 2.7s、完成 5.2s —— 问题在唤醒，不在 UI 本身。

## 已实现

| 面 | 行为 |
|---|---|
| web 乐观车道 | 发送即渲染用户气泡；服务器回声到达后合并（不重复）；失败保留气泡并标 `failed` |
| 唤醒反馈 | 提交后 300ms 仍未开始 → 「正在唤醒工作区…（Ns）」；首个运行时信号即收敛 |
| 断连排队 | 未连接时发送进入本地队列，连接恢复自动发出；10 分钟 TTL，过期标 `failed` |
| 意图预热 | `POST /api/warm`（202，按 email 30s 去重）；宿主在页面 idle、打开副驾、输入框聚焦三处触发 |
| 滚动后预热 | 网关启动 5s 后对「suspended + on_demand + 有 owner + 6h 内有过流量」的 cell 预热；默认串行（`PREWARM_CONCURRENCY=1`）且整轮加 0–15s 随机抖动（`PREWARM_JITTER_MS`），冷却 10 分钟 |
| 唤醒成本 | profile 产物按字节比较跳过未变写入（日志 `reused (unchanged)`）；MCP 预检并发上限 4 |
| 观测 | 日志 `[wake] total=… profile=… spawn+handshake=…`；`[prewarm] warmed x/y`；`[dsh-profile] wrote|reused …` |

## 开关与回滚

- **`/api/warm` 不存在时**（旧网关）：宿主侧 fire-and-forget，404 被吞掉，页面无变化。
- **profile 复用**：`atomicWriteTextIfChanged` 只在字节相同时跳过；要强制重写，删对应产物文件即可（内容变化时永远会写）。
- **滚动后预热**：只在 `cellRegistryDb` 存在时启用；要临时关闭可把 `gateway/index.js` 里 prewarm 的 `setTimeout` 段注释掉（无 env 开关，避免再多一个配置面）。
- **乐观气泡/排队**：纯前端状态，随镜像回滚即消失；服务器协议未改。

## 观测口径

超预算阈值暂定 **15s**（`[wake] total`）。一段时间的 p50/p95 应按 pod 冷/热分组看：pod 刚滚后的第一次唤醒天然更慢（镜像/页缓存冷）。

## 冷启动预算与单写（copilot-cold-boot）

唤醒的「可对话」时间不再只由 UX 兜住，还从启动路径上压缩：

| 面 | 行为 |
|---|---|
| 每 server 启动预算 | 每条 `dsh-mcp-client` entry 带 `startupTimeoutMs`（本地 stdio 默认 **1500ms**，`MCP_STARTUP_TIMEOUT_MS` 覆盖；远端非核心 **4000ms**、核心如 `fd-memory` 仍 **15000ms**，`MCP_REMOTE_STARTUP_TIMEOUT_MS` 覆盖；`mcp.json` 单条可自覆盖）。握手在 dsh 0.2.2 是并发的，短预算只防止一个慢 server 卡住 ready；超时 server 按既有 reconnect 语义晚到。启动预检与 wake 指标共用同一次 probe，不再每 server 双开 initialize |
| profile 单写 | 先算 entries（dryRun，不落盘）→ 起卫星 host → 设 `MCP_SATELLITE_HOST_URL` → 只写最终形态一次。日志 `[dsh-profile] wrote|reused` 每次唤醒至多一行 mcp.patch |
| 分级开关 | `MCP_STARTUP_TIERING`（默认开）且 `PLATFORM_MCP_HOTSWAP≠0` 时才只写核心集（`MCP_STARTUP_CORE`，默认 `actions,fleet,library,cron,delegation,input-request,fd-memory`），就绪后 `[mcp-tier]` 写全量补挂。**当前部署 `PLATFORM_MCP_HOTSWAP=0`，分级不生效**（dsh 0.2.2 无热换通道），故 `[wake] tiered=0` 是预期 |
| 卫星不占关键路径 | `mcp-satellite-host.start({ awaitSatellites:false })`：先 bind 端口再并发连卫星（子进程群冷启动 6–27s）。未连上的端点健康面 `up:false`、请求回「未运行」，dsh 的 mcp-client 走既有 reconnect；因此卫星启动与 dsh 握手重叠而非相加 |
| 静态预热 | 进程 listen 后读 `web/dist/index.html` 引用的首屏 hashed 资产，失败仅告警（`[static-warm] read N …` 或 `skipped`） |
| 分段观测 | 每次唤醒一行 `[wake] total=… profile=… spawn+handshake=… mcp_ready_ms=… mcp_declared=… mcp_unreachable=… mcp_timeout_count=… mcp_budget_ms=… tiered=… deferred=…`，profile 内再打 `[wake-sub] <阶段> <ms>`（llm-profile / credentials-store / boot-workspace / mcp-compose / satellite-host / mcp-write / skills-materialize / llm-guard / presets-patch / permissions-patch）；本轮第一次可见 assistant token 另打 `[wake] first_token=…ms` |

`mcp_ready_ms` 是握手（含各 server connect + tools/list）完成的时间点，与 `spawn+handshake` 同源。`mcp_unreachable` 来自启动期预检（URL+headers 原样探活，并发 4，4s 超时），是「工具为什么没出现」的第一诊断信号。`mcp_timeout_count` 是**真实的启动超时 server 数**：dsh-mcp-client 在子进程 stderr 上打 `mcp-client(<name>): connection attempt failed: … timed out`，SDK 不转发该流，桥在握手窗口内自行解析并按 server 名去重（重连阶段的同类行不计入本轮）。`first_token` 是本轮唤醒后第一条可见 assistant token，单独一行 `[wake] first_token=…ms`，健康面一并透出。

## 2026-12-02 prod 实测与第二轮优化

`platform:sha-dc4ad03` 的 `[wake]` 样本：`profile` 段 35–47s（平静 cell 2.3s），其中 `llm-guard` 23–30s、并发下 `mcp-compose`/`mcp-write` 7–10s；握手只有 10–13s。据此：

| 面 | 行为 |
|---|---|
| guard 缓存 | `serving` 结果按 `(provider, baseUrl, modelId, sha256(apiKey))` 写入 cell 数据目录 `llm-guard-cache.json`；TTL `LLM_GUARD_CACHE_SECS`（默认 1800，0 关闭）；暗/不确定结果不缓存。命中时日志 `[llm-guard] cache hit … — skipping probe` |
| guard 总预算 | 整轮（含最多 3 个 fallback 候选）受 `LLM_GUARD_TOTAL_BUDGET_MS`（默认 6000）约束；日志带 `budget_left=…ms`。此前最坏是 10s × 4 |
| boot 组合复用 | dry-run 与最终写入共享一个 `composeCache`：`getCanonicalBriefs` / `packPersonaToolFaces` / `sharedBenchCredential` 只读一次 |
| 健康面 | `GET /api/monitoring/health` 新增 `wake`：最近一次 total/profile/spawn+handshake/mcp 计数 + 最近 20 次 p50/p95；未测量时不出该键 |

**上游待办（不阻塞）**：`dsh-mcp-client` 仍无 lazy/background 挂载能力。要真正把「多 server 握手」并行化或延迟挂载，需要上游提供开关；本仓只做每 server 预算与总预算兜底，未伪造 tiering。上游 issue 尚未提出（需外部动作）。

