# 生成提示：DDD 领域模型（domain-model）

你在为一个业务边界建立可讨论、可实现、可验证的领域模型，而不是罗列数据库表。

1. `summary`：写清该限界上下文解决什么问题、与哪些上下文相邻。
2. `boundedContext`：明确职责与 inScope/outOfScope，避免边界漂移。
3. `ubiquitousLanguage`：列出关键术语及其业务定义，术语要在后续实现与测试中保持一致。
4. `aggregates`：每个聚合写清聚合根与必须始终成立的不变量；不要按表结构切聚合。
5. `domainEvents`：只记录对领域有意义的事件及触发条件。
6. 禁止 TODO/TBD/FIXME 占位符；写入 instance.json 后把 `status` 设为 `review` 或 `approved`，`refs` 只指向真实的相对路径。
