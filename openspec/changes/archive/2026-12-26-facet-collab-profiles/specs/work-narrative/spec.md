## ADDED Requirements

### Requirement: Profile 叙事类型与上下文包语言/预算

Work Narrative MUST 增加 `kind=profile` 叙事类型（label「交互配置」，ID `profile:<tenant>:<profileId>`）并扩展表 CHECK 与增量迁移；`buildContextPack` MUST 在未显式传 tokenBudget 时采用 profile 的 `context.tokenBudget`（300–12000），显式参数仍优先；MUST 支持 profile 的 `context.language`（zh-CN/en）切换 Markdown 标题/字段与 harness prompt section 语言，并在包内携带 `profile.language/profileSource` 与 `profileFallback` 标记。显式 profile 透传旧行为 MUST 保留。

#### Scenario: 英文预算消费与默认中文兼容
- **WHEN** 用 tokenBudget=900、language=en 的 profile 构建 context pack，再用 system-default 与显式 tokenBudget=1500 各构建一次
- **THEN** 首包预算 900、语言 en、Markdown 为英文标题并含 `profile exec-weekly@v2`；system-default 包预算 2400、中文输出且 `profileSource=system-default`、`profileFallback=true`；显式 tokenBudget 覆盖 profile 预算
