---
lane: fix
stories:
  - us-rbac-acp-chat-enforce
---

# Change: agent-rbac-acp-chat-enforce

## Why

`us-rbac-acp-chat-enforce` 的实现已经落地：`rbac/services/acp-chat.json` 为 enforce，`scripts/rbac-local-stack.mjs` 已把 `acp-chat` 纳入宿主内建服务并具备 `verifyAcpChatRoles()` 6 项角色隔离检查。但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因而持续把它列为 story gap，声明覆盖与执行证据链无法闭合。

本 change 只补故事证据载体与可复跑验收契约，不改变已经生效的 RBAC 运行时行为。

## Stories

- `us-rbac-acp-chat-enforce` — Coding 工作区 acp-chat 切 enforce 并做角色隔离契约与复跑验收。

## What Changes

- 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-acp-chat-enforce` 故事上登记 `links.changes: [agent-rbac-acp-chat-enforce]`，并将 A1 验收口径与当前 45 条动作、可复跑测试命令对齐。
- 新增 change 级 `acceptance.yaml`，用 `command-succeeds` 绑定契约测试与 `rbac-onboarding check --service acp-chat`，声明覆盖故事 A1 场景。
- 加强 `test/rbac-local-stack.test.mjs` 的 acp-chat 契约断言：锁定 45 条动作、4 个角色与 `verifyAcpChatRoles()` 的 6 项隔离检查。
- 新增 `specs/rbac-acp-chat/spec.md` 规格增量，锁住清单 enforce/identity、本地栈角色隔离检查与 onboarding 可复跑输出。
- 追加蓝图 history 版本，记录证据载体补齐；归档后 Goal Loop 不再重复生成该故事缺口。

## Non-goals

- 不改 `rbac/services/acp-chat.json`、`scripts/rbac-local-stack.mjs` 或 `facet/acp-chat.js` 的运行时行为；
- 不在本轮重新发布生产或改动 RBAC 策略数据。

## Impact

- 文档：`product-blueprints/agent-rbac.yaml`、`openspec/changes/agent-rbac-acp-chat-enforce/*`。
- 测试：`test/rbac-local-stack.test.mjs`（加强契约断言，不新增依赖）。