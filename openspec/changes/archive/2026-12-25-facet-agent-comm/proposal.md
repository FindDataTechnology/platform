---
stories: [us-facet-agent-comm]
---

## Stories

- us-facet-agent-comm — 任何 Facet agent 都能按统一信封向别的 agent/岗位/团队/人发消息，每种形式有明确义务、状态与去处

# Proposal: facet-agent-comm — Facet 的 agent 通讯机制（一份信封、多种形式、带义务的收件箱）

## Why（2026-12-24 用户）

用户 2026-12-24：「我希望这应该是一种机制，facet 的机制，facet 要有机制能让 agent 通讯，包括多种通讯形式。」

- 2026-12-24 巡检实测：空转波次的最后发言（`task.settled.evidenceRef.text` → `tide_session_closings.summary`，24h 内 339 条带正文）里全是**一手卡点**——旧 sqlite 影子台账 vs PG 真台账（11/15 个会话）、白名单外 37、零 diff/恒绿 29、`pre_existing_dirt` 14、no-admit/缺段 11……但**没有收件人、没有义务、没有状态**，只能沉在摘要里没人消费。
- Facet 已有的“通讯半成品”各管一段、出不了自己的车道：`notification-inbox`（`main.notifications` 的 `recipient_kind=user|agent`，本机 `platform-local/data/app.db` 0 行）、`broadcast-delivery`、fleet-mcp 的 `report_status.blockers` / `escalate` / `dispatch_post` / `decision_*`、`input-requests`、`handoff_to_human`、`a2a`/`delegate`、`tide role-handoff`。Tide lane、fleet 岗位、值守团队、巡检 agent 之间无法互发；多数只有“写”、没有回执/期限/升级。
- 后果：同一个坑被不同会话重复踩、重复写；agent 总结出的真因没有通道变成“马上被处理”的事。

## What Changes

1. **统一信封（`facet-agent-message/v0`）**：`id/threadId/replyTo/from/to/form/title/body/refs/dedupeKey/priority/state/dueAt/occurrences/...`；全形式共用一张 `agent_messages` 表（共享 5432 的 `facet` 库优先；未设 PG 目标时具名回退本地 SQLite `~/.facet/agent-messages.db`）。
2. **地址模型**：`kind:id`，`kind ∈ user | agent | role | team | topic`；按身份（岗位/团队/人格/主题）寻址，不写短命的 session/task id（它们进 `refs`）。非法地址拒绝，不静默丢。
3. **多种形式共用同一信封**：`notice` / `alert` / `request` / `ask` / `handoff` / `delegate` / `topic` —— 各带 `obligation`（none/ack/reply/result）、默认期限与默认优先级。
4. **状态机与义务**：`open → acked → answered → resolved / expired`（`resolved/expired → open` 仅显式 reopen）；`obligationOf(msg, now)` 判“谁还欠谁、是否 overdue”；`scan` 列出逾期未认领/未答复项，供值守/巡检升级。
5. **投递面**：`facet msg send|inbox|list|ack|reply|resolve|scan`（CLI，单行 JSON）+ 回合边界“未读收件箱”prompt 段（有未读才追加，无未读字节等价）；`collectTideWatchInput` 输入带 `agentInbox` 摘要。
6. **去重聚合**：`dedupeKey`（问题类用文本 fingerprint）——同一卡点被多次上报 = 1 条消息 + `occurrences` 计数，不刷屏；resolved 后再现则新开一行（回归）。
7. **第一条真实链路（Tide 卡点）**：`scripts/tide-blocker-scan.mjs` 从 `task.settled` 最后发言抽取卡点 → 以 `form=request` 发到 `role:tide-steward`（`refs=[task:…, change:…]`、`dedupeKey=tide-blocker:<category>:<fp>`）；值守输入带 `agentInbox`；`tide-run-backlog` 的 `promptForSpec` 对有未读的岗位追加未读收件箱段。

## Capabilities

### New Capabilities
- `agent-comm`: Facet agent 通讯的统一信封、地址、形式、状态机/义务、去重、投递与收件箱读面。

### Modified Capabilities
- 无（现有 notification-inbox / broadcast / fleet escalate 语义不动；后续再按同一信封适配）

## Impact

- 新增：`openspec/changes/facet-agent-comm/`、`lib/agent-message.js`（纯函数）、`lib/agent-message.test.mjs`、`lib/agent-message-store.js`、`lib/agent-message-store.test.mjs`、`scripts/agent-msg.mjs`、`scripts/test-agent-msg.mjs`、`lib/tide-blocker-extract.js`、`lib/tide-blocker-extract.test.mjs`、`scripts/tide-blocker-scan.mjs`、`scripts/test-tide-blocker-scan.mjs`。
- 改：`facet/cli/facet.js`（新增 `msg` 拦截 + 目录条目）、`scripts/steward-duty-run.mjs`（tide-watch 输入带 `agentInbox`）、`scripts/tide-run-backlog.mjs`（`promptForSpec` 追加未读收件箱段）。
- 存储：共享 5432 的 `facet` 库新表 `agent_messages`（PG 优先）；未设 PG 目标 → 本地 SQLite `~/.facet/agent-messages.db`。
- 回滚：删除本 change 新增文件 + 撤销三处接线即可；不影响既有台账。