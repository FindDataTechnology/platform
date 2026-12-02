# Design

## Context

见 proposal.md「Why」。关键现状约束（已读代码验证）：

- 一次唤醒的成本结构：`profile`（boot 写 patch/skills/presets/settings、registry bridge、skill materialize）→ `spawn`（dsh 子进程）→ `handshake`（`initialize`：子进程 profile 载入 + 每 MCP server connect+tools/list + 工具目录）→ 首 token。
- `dsh-mcp-client` 的 entry config（zod，`lib/index.js:1431+`）支持 `startupTimeoutMs`、`reconnect`、`failOnStartupError`、`toolCallTimeoutMs`；**没有** lazy/defer/background 启动开关。`startupTimeoutMs` 同时约束 `resolve`、`connect`、`tools/list`（`connection.js:275`、`index.js:1048`），超时走 `readiness.resolve({error})` 并 `scheduleReconnect`——即超时=该 server 不可用但**不阻塞**（在 `failOnStartupError:false` 下）。
- 握手耗时随 server 数**近似线性/串行**（15→32.1s / 20→38.4s / 41→64.0s）。
- `dsh-bridge.js:409` 全局 `INIT_TIMEOUT_MS=30s`，`INIT_RETRIES` 阶梯可达 ~210s。
- 现状 `toMcpClientEntry`（`dsh-profile.js:1044`）只写 `{serverName, failOnStartupError:false}`，无 `startupTimeoutMs`。
- boot 写 patch 两次（`server.js:1056` 与 `:1074`，中间起 satellite host）。

## Goals / Non-Goals

**Goals**
- 把「一个慢/死 server 拖垮整次唤醒」压到有界（≈ `startupTimeoutMs`）。
- 把冷态首句的**可感死寂**从 21s 降到「立即有反馈」（乐观气泡 + 唤醒反馈），不依赖引擎在秒级内握手完。
- 消除 pod 首访壳资产冷盘等待；滚动后第一句不再必卡。
- 让唤醒各段可观测，后续优化有据。

**Non-Goals**
- 不把「41 个健康 server 的 64s 线性握手」变成 5s——那需要上游 lazy/并行能力，本变更不做（D1）。
- 不引入第二套对话传输或第二套 markdown（`unify-conversation-surface` 的领域）。

## Decisions

### D1：tiering 不做，登记为上游需求
`dsh-mcp-client` 无延迟挂载开关。方案 A（我们 patch 层伪造 tiering：先只挂核心 entry、ready 后再热加其余）需要多次 `dshBridge.restart`，每次 restart 是一次完整握手，反而更慢且打断会话——否决。方案 B（向上游 `dsh-mcp-client` 提「后台补挂」能力）超出本仓。**决定**：本变更只做 `startupTimeoutMs`（治尾），tiering 记为 `docs/` 挂账 + 上游 issue，不写实现任务。

### D2：`startupTimeoutMs` 治尾不治量——预期必须写对
41 个健康 server 每个 <1.6s，给 3s 上限**不改变**总时长（它们本就在预算内）。它的真实收益：(a) 一个死/慢 server 从「30s + 210s 阶梯」变「3s 放弃、后台 reconnect」；(b) 防止个别远端 server 把 `initialize` 顶穿全局 30s 而触发整轮 abandon。因此本变更**不承诺**「唤醒从 64s 降到 X」；承诺的是「最坏情况有界」+ 客户端可感死寂消除。默认 3000ms 的理由：健康 server p99 远低于此，而 3s 足以让多数真实慢 server 完成冷启；env 可调，运维可按 `mcp_timeout_count` 调。

### D3：E2 双写先测量再优化
双写是真实缺陷（两次 YAML dump + 两次 `probeHttpServers` fire-and-forget），但 41 条 entry 的 dump 是毫秒级，**不是** profile 8.8s 里的一半——profile 大头更可能是 `ensureDshHome` + registry bridge + skill materialize + preset/settings 写入。**决定**：E2 照做（正确性 + 去冗余），但 design/tasks 要求先加 `[wake] profile=` 分段把 8.8s 拆开，收益以实测为准，不在提案里写死数字。

**2026-12-02 更正（prod 实测推翻）：** profile 不是 8.8s，最坏 35–47s；大头是 `llm-guard`（23–30s）与并发下 compose/write 的 200 倍放大（41ms → 10s），双写本身仍非毫秒级问题。原 D3 的「双写是毫秒级」只对平静 cell 成立。据此新增 D7–D9。


### D4：乐观气泡的权威仍是回声
客户端本地 turn 标 `optimistic:true` + 单调序号；服务器 `user` 回声到达时按「内容 hash + 序号」匹配并替换本地项，不新增气泡。回声缺失（断连）时乐观项保留并标「发送中/失败」；重连后重发（C2 队列）。**备选**：客户端生成 id 由服务器回显——需要改 WS 协议，否决（不破坏协议）。

### D5：预热是 fire-and-forget，永不成为新失败面
`ensure` 预热请求失败静默（只计数），不影响任何用户动作。滚动后预热走网关异步单轮，不阻塞就绪判定；只对注册表里带 ownerEmail 的活跃 cell。

### D6：E3 预热的落点
优先在服务进程 boot 完成后主动读一遍 `web/dist` 的 hashed 入口（server.js 可访问 dist），或由部署层 `cat`。选进程内读：无额外部署耦合，且桌面/云同形。读失败只告警。

### D7：guard 缓存只缓存「serving」，且键含凭据指纹
`llm-guard` 的目的不是「每次启动都验一遍」，而是「配置变化后别把暗车道烘进 initialize」。因此缓存键必须是 `(provider, baseUrl, modelId, sha256(apiKey))`——任一项变化即失效；只缓存 `serving` 结果（`unauthorized`/网络错误不缓存，暗车道与抖动必须每次重探）；TTL 默认 30 分钟，落 cell 数据目录（进程内缓存在冷启面前无效）。**否决**：进程内 Map（跨冷启无价值）、按 provider 粒度（换模型不失效）。

### D8：guard 总预算 6s，而不是每 probe 10s
`GUARD_TIMEOUT_MS` 是单次 probe，fallback 最多 3 次 → 最坏 40s，与 `server.js` 注释的「Bounded 10s」不符。新增整轮预算 `LLM_GUARD_TOTAL_BUDGET_MS`（默认 6000）：每轮开始记时，剩余预算传给 probe；耗尽即按 inconclusive 保留默认并返回。不把 guard 完全后台化：它要赶在 `initialize` 前决定默认模型，后台化会让首轮仍可能落在暗车道；B1 命中后阻塞成本≈0，已足够。

### D9：compose 复用与预热节流
- **compose 复用（实现修正 2026-12-02）**：dry-run 与最终 write 的 entries 不能整块复用——entries 在 host URL 重写与按用户凭据解析之后才成形，两次的输入本就不同。实际做法是 boot 级 `composeCache`：复用 `getCanonicalBriefs()`、`packPersonaToolFaces()`、`sharedBenchCredential()` 三个昂贵读取，第二次组合不再重读 DB/目录；产物与改动前逐字节一致。代价是 entries 构建仍跑两遍（其成本未单独测量），因此 12.3 的 ≥40% 必须用 prod 并发样本验证，不预先承诺。
- **预热节流**：`prewarm` 默认并发降到 1，并在整轮开始前加一次 `PREWARM_JITTER_MS`（默认 15s）随机延迟——滚动会同时重启所有网关，固定延迟仍会齐步。并发可用 `PREWARM_CONCURRENCY` 覆盖。


## Risks / Trade-offs

- **[乐观气泡与既有 `session_loaded` 重放双气泡]** → 先写「回声去重」单测（同内容同序号、乱序到达、断连重发三条），再动 UI；这是最可能返工处。
- **[`startupTimeoutMs` 太激进误伤真慢但可用的 server]** → 默认 3s + env 可调 + `mcp_timeout_count` 观测；超时 server 后台 reconnect 仍会补上，只是首轮不在。
- **[滚动后预热浪费唤醒被立刻 reap 的 cell]** → 只预热带 ownerEmail 的活跃 cell，且网关侧已有 idle reap 语义兜底。
- **[E2 改时序引入 host 起不来的竞态]** → `mcp.shared.json` 必须先于 host 启动写好（host 据此定 spawn 列表）；改为「先写 shared.json → 起 host → 写最终 patch」，host 读的文件不变，patch 内容与现状一致。
- **[乐观先渲染、回声被模型改动]** → 回声视为权威整替本地项，不做字段级 merge。

## Migration Plan

- 全部为缺省安全：`startupTimeoutMs` 未设时行为与现状 byte-identical（`toMcpClientEntry` 不写即为旧形状，回滚面=TASK_WORKER_MAX=0 的老路径风格）。乐观气泡是叠加行为，回声权威不变，可单开关降级到「发送→等回声」。
- 上线顺序：E1/E3 → 观测(C5) → C1/C3 → C2/C4；每步独立可回滚。**2026-12-02 增补**：B1/B2 先于 B3/B4 上，因为 B1 命中即消掉最大单项；B3/B4 的收益必须在并发冷启样本里验证，不能用平静 cell 的数字交差。

## Open Questions

- `MCP_STARTUP_TIMEOUT_MS` 最优默认（3s vs 5s）——以 prod `mcp_timeout_count` 与「超时 server 是否本可连上」实测后调，不改本设计。
- ~~profile 8.8s 的真实拆分~~ **已由 2026-12-02 prod 实测回答**：llm-guard 23–30s、compose/write 7–10s（并发时）、其余 <1s。
- `LLM_GUARD_CACHE_SECS` 默认 30 分钟是否够短——以「上游变更后多久必须被发现」为准；若发生过缓存期内车道变暗的事故，降到 5 分钟或加配置指纹变化即失效的强失效点。
