## ADDED Requirements

### Requirement: Context pack 接入长期记忆/知识检索与显式降级

`loadNarrativeContext` 与 `GET /api/work-narratives/:id/context` MUST 支持按当前租户检索长期记忆与知识引用（默认启用，`?memory=0` 可关闭），将返回引用合并进 `citations.memory/knowledge` 并去重，包内 MUST 携带可选 `memoryRetrieval` 描述符；Markdown MUST 增加「长期记忆与知识检索 / Long-term memory & knowledge retrieval」段并显式展示 status（ok/degraded/unavailable）、原因与来源状态。检索不可用时 MUST 显式标记而不清空既有引用；检索审计 id MUST 不进入内容寻址包，同一叙事状态与 profile 重复构建的 JSON/Markdown MUST 字节稳定。

#### Scenario: 检索引用进入上下文包且重复构建稳定
- **WHEN** 对已有长期记忆条目的叙事两次请求 context pack（一次带新检索审计 id），再在适配器不可用且无索引时请求
- **THEN** 前两次 JSON 与 Markdown 字节一致、version 不变，citations 含 memory/knowledge 引用且 Markdown 含检索段与计数；不可用时显式 `status=unavailable`、`available=false` 且 citations 为空但不报错；响应单独暴露 memoryAudit 供审计核对
