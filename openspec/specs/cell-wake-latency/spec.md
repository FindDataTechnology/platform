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
