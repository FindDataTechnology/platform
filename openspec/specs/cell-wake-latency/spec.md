# cell-wake-latency Specification

## Purpose
定义「唤醒一个休眠工作区（cell）到可接受第一条提示」的延迟契约，以及在不增大常驻内存的前提下压低这段时间的手段：意图预热、滚动后预热、未变 profile 复用、唤醒分段可观测。

## Requirements

### Requirement: 唤醒必须有明确的延迟预算并被测量

系统 SHALL 把一次唤醒拆成可测量的分段：profile 准备、子进程启动、运行时握手、首个可见回合信号；每段 SHALL 记录耗时，SHALL 在健康/观测面暴露最近值与分位。系统 MUST NOT 把唤醒延迟只表现为「页面没反应」。

#### Scenario: 冷态唤醒留下分段证据
- **WHEN** 一个 `suspended` 的 cell 因用户流量被唤醒并接受第一条提示
- **THEN** 日志与观测面可读出该次唤醒的 `profile_ms` / `spawn_ms` / `handshake_ms` / `first_signal_ms`，以及总耗时

#### Scenario: 超过预算即暴露
- **WHEN** 一次唤醒的总耗时超过声明预算
- **THEN** 该次唤醒被标记为超预算并出现在观测面，而不是静默通过

### Requirement: 意图预热让唤醒与用户阅读重叠

宿主 SHALL 在用户表达出「即将对话」的意图时（页面壳加载完成、打开副驾面板、聚焦输入框）异步触发该用户 cell 的预热；预热 MUST NOT 阻塞首屏渲染，失败 MUST NOT 影响页面可用性。

#### Scenario: 打开副驾即开始唤醒
- **WHEN** 用户打开副驾面板但尚未发送任何内容
- **THEN** 该用户 cell 的唤醒已开始，用户发送时若已完成则不再等待

#### Scenario: 预热失败不破坏页面
- **WHEN** 预热请求失败或超时
- **THEN** 页面照常可用，发送路径回落到按需唤醒

### Requirement: 滚动后对活跃用户预唤醒

部署滚动完成后，系统 SHALL 对注册表中带 owner 身份的活跃 cell 异步预唤醒一轮，使「滚片后第一句」不承担完整冷启动。

#### Scenario: 滚动后的首个会话不付满额冷启动
- **WHEN** 部署完成滚动且某活跃 owner 的 cell 处于 `suspended`
- **THEN** 该 cell 在用户下一次对话前已被预唤醒，或该次唤醒耗时显著低于无预热时的完整冷启动

### Requirement: 唤醒复用未变的 profile 产物

唤醒时，若本次要生成的 MCP/skills/LLM profile 产物与磁盘上已有内容逐字节一致，系统 SHALL 跳过重写及其下游副作用；不一致时 SHALL 正常重写。凭据轮换或任何输入变化 MUST 使缓存失效。

#### Scenario: 无变化唤醒不重写 profile
- **WHEN** 输入（配置、名册、凭据、persona）与上次写入一致，且 cell 被再次唤醒
- **THEN** profile 产物不被重写，唤醒日志可证据化地省去该段耗时

#### Scenario: 输入变化必然重写
- **WHEN** 任一输入变化（含凭据轮换、MCP 增删、persona 切换）
- **THEN** 产物被重写，旧内容不残留

### Requirement: Wake latency is observable in phases

系统 SHALL 在每次 cell 唤醒记录分段耗时：`profile`、`spawn`、`handshake`、`mcp_ready_ms`（最后一批 MCP server 就绪的时间点）、`mcp_timeout_count`（因启动预算被放弃的 server 数）、`first_token`。分段 MUST 出现在结构化日志（`[wake]`），健康面 SHALL 暴露最近值与分位。

#### Scenario: 暖态唤醒也记录
- **WHEN** 一个已热起的 cell 收到第一句
- **THEN** 仍打一条 `[wake]` 分段日志，各段为真实测量值而非缺省 0

#### Scenario: 分段缺失不静默
- **WHEN** 某段无法测量（如 spawn 失败）
- **THEN** 该段标注为未知（如 `null`），其余段照常记录，不得让整条日志缺失

### Requirement: Intent prewarm hides wake behind reading time

壳加载、打开副驾面板、聚焦输入框 SHALL 各触发一次 fire-and-forget 的 `ensure` 预热请求，把 cell 唤醒提前到用户阅读时间。预热请求失败 MUST 静默（仅计数），不得影响任何用户动作或产生可见错误。

#### Scenario: 打开副驾即预热
- **WHEN** 用户打开副驾面板（尚未发送任何消息）
- **THEN** 客户端发出一次 `ensure` 请求，cell 开始唤醒

#### Scenario: 预热失败不影响使用
- **WHEN** `ensure` 请求返回错误或超时
- **THEN** 界面无错误提示，用户正常发送时走正常唤醒路径

### Requirement: Post-roll prewarm removes the first-sentence stall

部署滚动完成 SHALL 触发一轮对注册表里带 `ownerEmail` 的活跃 cell 的异步预唤醒。该轮 MUST NOT 阻塞网关就绪判定，且 SHALL 跳过无 `ownerEmail` 的 cell。

#### Scenario: 滚片后活跃 cell 被预唤醒
- **WHEN** 一次部署滚动完成
- **THEN** 网关对带 `ownerEmail` 的活跃 cell 异步发一轮唤醒，滚动后第一个用户的首句不再落在冷唤醒

#### Scenario: 跳过无归属 cell
- **WHEN** 注册表里某 cell 无 `ownerEmail`
- **THEN** 预唤醒轮跳过它，不发请求

### Requirement: Unchanged profile is reused across a wake

同一次唤醒内，若 profile 内容未变（含最终 `MCP_SATELLITE_HOST_URL` 已确定），系统 SHALL 只写最终形态一次，不得对同一批条目重复写入并触发重复成本。

#### Scenario: 单次唤醒只写最终 patch
- **WHEN** 一个 cell 从冷态唤醒并起了 satellite host
- **THEN** MCP patch 以最终形态写入一次（含 host URL），不出现「先写旧形态再写最终形态」的两次 dump

#### Scenario: 内容变更仍会重写
- **WHEN** profile 输入（overlay / groups / preset / workspace / host URL）相对上次发生变化
- **THEN** 按新内容重写一次，不因缓存而漏写

### Requirement: Default-lane guard result is reused per configuration

默认车道 guard 的 `serving` 探针结果 SHALL 按 `(provider, baseUrl, modelId, 凭据指纹)` 缓存，落在 cell 数据目录并带 TTL（默认 30 分钟）。缓存命中时 MUST NOT 重发网络探针；配置或凭据任一项变化 MUST 使缓存失效。暗车道或不确定结果 MUST NOT 被缓存。

#### Scenario: 同配置冷重启跳过探针
- **WHEN** 同一 cell 在同一配置下再次冷启，且上次 `serving` 结果仍在 TTL 内
- **THEN** 唤醒不发起 chat-completions 探针，`[wake-sub] llm-guard` 接近 0ms

#### Scenario: 配置变化必须重探
- **WHEN** provider、baseUrl、modelId 或 apiKey 任一变化
- **THEN** 缓存失效，重新探针后再决定默认车道

#### Scenario: 暗结果不缓存
- **WHEN** 探针得到 `unauthorized`、网络错误或超时
- **THEN** 该结果不写入缓存，下次唤醒重新判断

### Requirement: Guard respects a total time budget

整轮默认车道 guard（含 fallback 候选）SHALL 受总预算约束（默认 6s，`LLM_GUARD_TOTAL_BUDGET_MS` 可调），不得退化为「单 probe 10s × 最多 4 次」的 40s 最坏情况。预算耗尽时 SHALL 按不确定处理并保留已配置默认。

#### Scenario: 全候选超时仍按时启动
- **WHEN** 默认模型与三个 fallback 候选均超时
- **THEN** guard 在总预算（含容差）内返回，cell 以配置的默认车道继续启动

### Requirement: Concurrent cold starts do not stampede the profile phase

滚动后预唤醒 SHALL 加启动抖动，且同一 pod 内的冷启重活 SHALL 串行化，避免多个 cell 同时 compose/write 把 profile 段放大一个数量级。

#### Scenario: 滚片后不齐步冷启
- **WHEN** 多台活跃 cell 在同一次滚动后进入预唤醒
- **THEN** 它们的重活错峰执行，不再出现 profile >30s 的齐步样本
