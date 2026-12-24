# outcomes-rule-publish Specification

## Purpose
TBD - created by archiving change facet-outcomes-rule-publish. Update Purpose after archive.

## Requirements

### Requirement: 已确认规则可发布生效并可停用

`POST /api/acp-chat/outcomes/rule-publish` 成功时 MUST 记录 active publication（publicationId、发布人、时间、内容哈希、来源 occurrence）。
卡片与弹层状态 MUST 显示「已发布（生效中）」；`POST /api/acp-chat/outcomes/rule-revoke` MUST 将发布置为 revoked 并保留历史。

#### Scenario: 确认后发布并生效

- **WHEN** 用户确认一条最新规则变更并且磁盘文件与审阅的 newText 一致，然后点击「发布生效」
- **THEN** 发布记录变为 active，卡片状态变为「已发布（生效中）」，显示发布人、发布时间与 RBAC 策略数

#### Scenario: 停用已发布规则

- **WHEN** 用户对已发布规则点击「停用发布」
- **THEN** 发布状态变为 revoked，卡片不再显示「已发布（生效中）」，历史记录保留

### Requirement: 不满足前置条件的规则发布被拒绝

发布 MUST 只接受已人工确认（review decision=confirm）、为当前规则产出最新 occurrence、带完整 `diff.newText` 且工作区文件内容与审阅内容一致的目标。
未确认、旧 occurrence、文件缺失/不可读/被改动、缺 diff MUST 分别以 `RULE_NOT_CONFIRMED`、`RULE_OCCURRENCE_STALE`、`RULE_FILE_MISSING`/`RULE_FILE_UNREADABLE`/`RULE_CONTENT_CHANGED`、`RULE_DIFF_REQUIRED` 拒绝，且 MUST NOT 写 active 记录。

#### Scenario: 拒绝未确认或旧 occurrence 的发布

- **WHEN** 用户尝试发布待确认规则或非最新 occurrence
- **THEN** 发布被拒绝并返回对应具名错误，台账不新增 active 记录

#### Scenario: 确认后文件被外部改动

- **WHEN** 规则确认后工作区文件被改成与审阅 newText 不同，再点击发布
- **THEN** 返回 `RULE_CONTENT_CHANGED`，规则保持未发布状态，需要重新审阅确认

### Requirement: 规则内 facet-rbac 指令随发布进入 RBAC 裁决并随撤销退出

规则正文中的 ` ```json facet-rbac ` 代码块（对象或数组）MUST 在发布时逐条用 `validatePolicy` 校验；
合法指令 MUST 以 `rulepub:<publicationId>:<directiveId>` 为策略 id upsert 到 rbac_policies（mode 默认 enforce），
使 `POST /api/rbac/authorize` 对匹配主体/动作/资源按策略裁决；停用发布 MUST 撤销这些策略使其不再命中。
任一指令非法 MUST 拒绝整次发布且不产生 active 记录或部分策略；无指令时规则照常发布但不新增策略。

#### Scenario: 发布规则同时生效 RBAC 策略

- **WHEN** 规则包含 deny `api:acp-chat/exec` 的合法 facet-rbac 指令并发布
- **THEN** `/api/rbac/policies` 出现该策略；`/api/rbac/authorize` 对匹配 agent 返回 deny；停用发布后策略撤销，同一裁决不再命中该策略

### Requirement: 同工作目录后续 ACP 回合自动携带已发布规则

`AcpChatSession.runTurn` MUST 在发送 `session/prompt` 前读取当前 cwd 的 active 发布规则，
以「【已发布规则 · 必须遵守】」文本块前置注入（标题、路径、正文，有界截断），且 @ 提及解析、会话标题与 turn.userText MUST 仍使用用户原文。
停用发布后后续回合 MUST NOT 再携带该规则。`GET /api/acp-chat/rules?cwd=` MUST 返回当前 cwd 的 active 规则摘要。

#### Scenario: 发布后下一回合携带规则

- **WHEN** 规则发布生效后在同一工作目录发送一条新消息
- **THEN** ACP 收到的 prompt 文本包含已发布规则标题、路径与正文；停用发布后同一工作目录再发消息不再携带该规则

### Requirement: 状态导出区分已发布与待发布

`buildRuleReviewLedger` MUST 将已发布（生效中，对应当前最新 occurrence）的规则单列为「已发布（生效中）」分组并列出发布人/时间/RBAC 策略数；
`buildOutcomesDigest` MUST 使用「已发布（生效中）」状态标签与发布信息。未发布项 MUST 继续标为待确认或已确认（待发布，未生效），不得写成已生效。

#### Scenario: 审阅记录与简报反映发布状态

- **WHEN** 用户复制当前范围的规则审阅记录或产出简报
- **THEN** 已发布规则出现在「已发布（生效中）」分组并带发布信息，已确认未发布规则仍标「已确认（待发布，未生效）」
