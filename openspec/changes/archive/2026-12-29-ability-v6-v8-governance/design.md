# Design: ability-v6-v8-governance

- **门禁（v6）**：纯评估与副作用分离。`evaluateAbilityPromotion` 只接收 already-read health/diff/policy；`promoteChannel` 复评后按 blocker/confirmation 抛 409，确认后复用 `setChannel`。`rollbackChannel` 读取 `ability_channel_events` 并跳过 reason 以 `rollback` 开头的来源版本，避免降级守卫反复回滚到已否定版本；回滚原因规范化带 `rollback` 前缀。
- **灰度（v7）**：rollout 是通道上的 overlay，不改通道指针；仅在通配 range 绑定上生效，cohort 默认取 agentId，preview 剥离候选通道 overlay 避免把未来 split 算入影响预览；移动通道删除旧 overlay，避免过期分流。
- **观测（v8）**：outcome 存储留在 spawn execution 行上，健康报告在读取时聚合；缺失指标用 `observed` 计数表达，不填 0。运行时追踪器只在 executionId 存在且 turn 结束时上报，异常吞掉不影响会话；契约桶窗口字段与全局字段并存以支持门禁按窗口判定。
