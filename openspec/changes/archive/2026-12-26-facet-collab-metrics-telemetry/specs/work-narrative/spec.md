## ADDED Requirements

### Requirement: context pack 加载路径记录访问遥测

HTTP context（JSON 与 Markdown）、`facet narrative context` CLI 与 `work-session` 注入 MUST 在成功加载后记录访问日志，source 分别为 `http`、`cli`、`work_session`；format 分别为 `json|markdown`、CLI 格式、`injected`；并透传 actor、sessionId（query `sessionId|session_id` 或头 `x-facet-session-id|x-session-id`）、taskId、tenantId、role、harness 与 profile。

#### Scenario: HTTP JSON/Markdown 记录且 CLI 字节稳定
- **WHEN** 以合法叙事携带 sessionId/taskId 调用 context JSON 与 Markdown，再运行 `facet narrative context`
- **THEN** HTTP 两次各记录一条访问日志且字段与请求一致；JSON 响应附带匹配的 `contextAccess.accessId`；CLI 输出与既有 JSON/Markdown 字节一致
