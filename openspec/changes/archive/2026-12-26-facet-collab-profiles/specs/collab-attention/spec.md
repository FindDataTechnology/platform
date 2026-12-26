## ADDED Requirements

### Requirement: Attention 按显式交互 profile 解析升级 SLA

Attention 列表/指标/同步/手工请求请求体或 query 显式携带 `profileId`（可带 `profileVersion`/`tenantId`/`role`/`generation`）时 MUST 从交互 profile 存储解析并把 `escalationSlaByKind` 映射为 attention SLA，在响应 `profile` 中记录 `profileId/profileVersion/profileFallback/slaSource/slaMsByKind`；缺失或不可用 MUST 回退 `system-default@v1` 并标 `profileFallback:true`；未显式传 profileId 时 MUST 保持既有 `allowProfileOverride` 默认关闭行为与系统默认 SLA，不回归 O4 断言。

#### Scenario: 显式 profile SLA 生效与缺失 profile fallback
- **WHEN** 携带 `{profileId:"ops-concise"}` 调用 attention sync，再携带不存在的 `profileId=ghost` 调用 metrics
- **THEN** 首次同步使用 ops-concise 的 SLA（如 fleet_escalation=12345）且 `profileFallback=false`，响应与 store 调用参数均记录该 profile；缺失 profile 的 metrics 返回 `system-default` 且 `profileFallback=true`
