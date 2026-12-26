# rbac-acp-chat Specification

## Purpose

锁定 Facet 宿主内建 Coding 工作区服务 `acp-chat` 的 RBAC enforce 清单、角色隔离检查契约与可复跑的 onboarding 验收输出，作为 `us-rbac-acp-chat-enforce` 故事的声明与执行证据口径。

## Requirements

### Requirement: Coding 工作区 acp-chat 强制模式与角色隔离契约
`rbac/services/acp-chat.json` SHALL 声明 `mode: enforce`、`rollout.stage: enforce`、`identity.require: true`、45 条动作与 `viewer/reviewer/coder/admin` 四个角色；`scripts/rbac-local-stack.mjs` SHALL 将 `acp-chat` 纳入 `HOST_INTERNAL_SERVICES`，并由 `verifyAcpChatRoles()` 覆盖 6 项角色隔离检查；`scripts/rbac-onboarding.mjs check --service acp-chat` SHALL 返回 `RBAC_ONBOARDING_CHECK OK services=1 actions=45 errors=0 warnings=0` 并确认 `acp-chat [internal/enforce] roles=4 scan=45/45 routes`。

#### Scenario: 复跑 acp-chat enforce 契约验收
- **GIVEN** 仓库内 `rbac/services/acp-chat.json`、`scripts/rbac-local-stack.mjs`、`test/rbac-local-stack.test.mjs` 与 `scripts/rbac-onboarding.mjs`
- **WHEN** 运行 `node --test test/rbac-local-stack.test.mjs && node scripts/rbac-onboarding.mjs check --service acp-chat`
- **THEN** 契约测试全部通过，确认清单 enforce/rollout/identity、4 个角色、`HOST_INTERNAL_SERVICES = ["acp-chat"]` 以及 `verifyAcpChatRoles()` 的 6 项隔离检查齐全；onboarding check 输出 `actions=45`、`roles=4`、`scan=45/45`、`errors=0 warnings=0`
