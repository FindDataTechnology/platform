# Proposal

## Why

副驾（以及任何对话面）的第一句体验是「点发送后界面毫无反应」：2026-12-01 在 prod 实测，冷态发送到第一个可见反馈要 **21 秒**（cell 唤醒 + dsh 子进程 initialize + 模型首 token），期间聊天界面连用户自己那条消息都不显示——因为用户气泡只在服务器回 `user` 回声时才渲染。暖态则好（打开副驾 0.36s、首 token 2.7s），问题集中在**唤醒路径**与**唤醒期间的界面反馈**：`dsh-bridge ready ... in 11727ms`（pod 刚起曾 50967ms），握手成本随 MCP server 数线性增长（实测 15→32.1s、20→38.4s、41→64.0s，约 1.6–2.1 s/server），且一个连不上的远端 server 会把整个 cell 的「可对话」拖到分钟级（`INIT_TIMEOUT_MS=30s` + ~210s 重试阶梯）。部署滚动后所有非销毁 cell 被置为 `suspended`，同一 pod 上第一句必然撞上唤醒路径。

本变更合并两份在途 0% 提案（`copilot-cold-boot`、`copilot-wake-latency`）为一个可执行计划，并纠正三处会做成无效功的判断（见 design D1–D3）。

**为什么是现在**：`unify-conversation-surface` 等把对话语法收口成一处可改；但如果用户首句仍死寂 21 秒，语法统一是浪费——质量是「做得多好 × 多快应答」的乘数，唤醒是乘数的前半。先把它拿下，后续每个对话面才真正可用。

## 2026-12-02 生产实测（推翻旧假设）

prod `platform:sha-dc4ad03` 的 `[wake]` / `[wake-sub]` 三段样本：

```
total=12347ms  profile= 2270ms  spawn+handshake=10304ms
total=47390ms  profile=35072ms  spawn+handshake=13510ms
total=59489ms  profile=46899ms  spawn+handshake=12949ms
```

profile 段内部（同一 pod，三个 cell 几乎同时冷启）：

| 子阶段 | 平静 cell | 并发 cell A | 并发 cell B |
|---|---|---|---|
| **llm-guard** | 2.2s | **23.0s** | **30.6s** |
| mcp-compose | 41ms | 8.2s | 10.5s |
| mcp-write | 101ms | 7.2s | 9.2s |
| 其余合计 | <500ms | <800ms | <800ms |

三处必须纠正的判断：

1. **profile 才是大头，不是握手。** 设计 D3 原先假设 profile≈8.8s、双写是毫秒级；实测 profile 达 35–47s，且大头是 `llm-guard`（占 65–78%）与 compose/write 在并发下的爆炸（41ms → 10s，约 200 倍）。
2. **`llm-guard` 的「有界 10s」不成立。** `server/llm-guard.js` 每个 probe 10s 超时，默认模型判死后再探最多 3 个候选 → 最坏 40s；且它在 `initialize` 之前同步阻塞，每次 cell 启动都跑，即使路由与凭据未变。
3. **并发唤醒互相踩。** `prewarm` 已限并发 2，但一 pod 多 cell 同时冷启，compose/write 仍被 CPU/磁盘争用放大两个数量级。

## What Changes

分两半：**消灭延迟（引擎）** 与 **藏住延迟（客户端）**。

**引擎（真省时间）**

- **E1 每 server 启动预算**：`toMcpClientEntry` 给每个 `dsh-mcp-client` entry 写 `startupTimeoutMs`（默认 3000ms，env `MCP_STARTUP_TIMEOUT_MS` 可调）。插件的 connect + tools/list 都吃这个预算（`dsh-mcp-client/lib/index.js:1442` schema、`connection.js:275`/`index.js:1048` 应用）；超时的 server 按既有 reconnect 语义后台补挂、保持不可用，诊断里如实标注，**不阻塞启动**。
- **E2 消除 boot 双写**：`server.js:1056` 写一次 patch → 起 satellite host → `:1074` 再写一次。拆分：先只写 host 需要的 `mcp.shared.json`，起 host，再只写一次最终 patch（含 URL），不再对同一批条目做两次 YAML dump + 两次 `probeHttpServers`。**先打 `[wake] profile=` 分解日志证实收益，再承诺数字**（双写是毫秒级，不是 4.4s——见 design D3）。
- **E3 壳资产预热**：服务进程启动后或部署层把壳引用的 hashed 资产读一遍，消除新 pod 首访 12s 冷盘下载。

**引擎第二轮（依 2026-12-02 prod 证据，新增）**

- **B1 `llm-guard` 结果缓存**：probe 结果按 `(provider, baseUrl, modelId, 凭据指纹)` 落盘到 cell 数据目录，只缓存 `serving`（暗模型必须每次重探），TTL 默认 30 分钟（`LLM_GUARD_CACHE_SECS`）。同一配置的冷重启直接命中，跳过网络 probe。
- **B2 guard 总预算与去阻塞**：给整轮 guard 一个总预算（默认 6s，`LLM_GUARD_TOTAL_BUDGET_MS`），修掉「每 probe 10s × 最多 4 次」的最坏 40s；预算耗尽按 inconclusive 保留默认。B1 命中率高时 B2 自然退化为兜底。
- **B3 compose 结果复用**：boot 的 dry-run compose 与最终 write 各做一遍 731 条工具描述富化；把 dry-run 的 entries/shared 集合传给最终写入，只补 host URL，避免同批条目富化两遍。
- **B4 预热节流**：`prewarm` 加启动抖动（0–30s，`PREWARM_JITTER_MS`），并让「同一 pod 的冷启重活」串行化，避免多 cell 同时 compose/write 把 profile 抬到 35–47s。

**客户端（让 64s 不可感）**

- **C1 乐观对话**：发送即本地渲染用户气泡，并显示「正在唤醒工作区…（已等 Ns）」状态条；服务器 `user` 回声到达后按内容/序号去重对齐，不产生重复气泡。
- **C2 断连排队**：连接未就绪时发送不再被禁用吞掉——消息进入本地待发队列，连接建立后自动发出（含过期与失败处理）。
- **C3 意图预热**：壳加载、打开副驾面板、聚焦输入框时，向网关发 fire-and-forget 预热请求（`ensure` cell），把唤醒藏进用户阅读时间。
- **C4 滚动后预热**：部署滚动完成后，对注册表里带 ownerEmail 的活跃 cell 异步预唤醒一轮，消灭「滚片后第一句必卡」。
- **C5 可观测**：每次唤醒记录 `wake_ms` 分段（profile / spawn / handshake / mcp_ready / mcp_timeout_count / first-token），健康面暴露最近值与分位。

**非目标（本次不做，登记为挂账/上游需求）**

- **启动分级 tiering**（核心集→ready→其余补挂）：`dsh-mcp-client` 无 lazy/defer/background 开关，需 dsh 上游加能力——不在本变更实现，作为上游需求记录（design D1）。
- 不改 `policy: always` 的默认（容量决策单列）；不改 WS 协议（回声仍是唯一权威，乐观气泡只先行渲染）；不改 MCP 工具命名或鉴权。

## Capabilities

### New Capabilities

- `cell-wake-latency`: 唤醒延迟的契约与手段——唤醒预算、意图预热、滚动后预热、未变 profile 复用、唤醒分段可观测。吸收原 `copilot-wake-latency` 提案的 `cell-wake-latency`。

### Modified Capabilities

- `cell-mcp-host`: MCP 启动必须有每 server 预算（`startupTimeoutMs`）与如实诊断；超时 server 后台补挂不阻塞。
- `cell-lifecycle`: 唤醒的「可对话」判定 SHALL NOT 依赖可选 MCP server 全部就绪；唤醒分段 SHALL 覆盖 MCP 就绪。
- `web-shell-resilience`: 冷 pod 首访的壳资产 SHALL 被预热，首屏 MUST NOT 因磁盘冷读多付秒级等待。
- `web-chat-ui`: 新增「乐观用户气泡 + 唤醒中反馈 + 断连排队发送」的行为要求（现有「发送→等回声」不再是唯一路径）。

## Impact

- **dsh-profile.js**：`toMcpClientEntry` 写 `startupTimeoutMs`（E1）；`mcp.shared.json` 与 patch 写入时序（E2，配合 `server/mcp-satellite-wiring.js`）。
- **server.js**：boot 双写合一（:1056/:1074，E2）；wake 分段日志 + `mcp_ready_ms`/`mcp_timeout_count`（C5）；guard 调用点上收总预算（B2）。
- **server/llm-guard.js**：结果缓存（B1，落 cell 数据目录，键含凭据指纹）、整轮总预算（B2）。
- **dsh-profile.js**：dry-run compose 结果传入最终 write（B3，配合 `writeMcpPatch` 的 `returnEntries`/`shared`）。
- **gateway/prewarm.js**：启动抖动与并发节流（B4）。
- **验收口径**：同配置冷重启 `[wake-sub] llm-guard` ≈ 0ms；并发冷启时 `mcp-compose + mcp-write` 合计下降 ≥40%；prod `[wake] profile` P95 从 35–47s 降到 <10s（用现成分段取数，不以本地测试代替）。
- **gateway/index.js**：静态预热钩子（E3）、`ensure` 预热端点（C3）、滚动后预热（C4，配合 `gateway/spawner.js` / `duty-ring.js`）。
- **web**：`packages/core/src/store/chat-store.ts`（乐观 turn、待发队列、回声去重）、`web/src/pages/ChatPage.tsx`、`web/src/components/chat-kit/Composer.tsx`（C1/C2）、`web/src/components/CopilotDock.tsx`（打开即预热，C3）。
- **测试**：`scripts/` 单测（store 乐观与去重、profile 缓存/时序）、e2e（发送即见气泡、唤醒中状态、断连排队）。
- **兼容性**：不改变 WS 协议；回声仍是唯一权威，乐观气泡只是先行渲染；`startupTimeoutMs` 缺省不写时行为与现状一致（byte-identical rollback face）。
