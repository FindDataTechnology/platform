# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/agent-rbac.yaml` 为 `us-rbac-acp-chat-enforce` 登记 `links.changes`，对齐 A1 验收命令与 45 条动作口径并追加蓝图 history
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/rbac-acp-chat/spec.md`，以真实可跑命令声明覆盖故事 A1 场景
- [x] 1.3 加强 `test/rbac-local-stack.test.mjs` 的 acp-chat 契约断言（45 动作/4 角色/6 项隔离检查）

## 2. 验证

- [x] 2.1 复跑 `node --test test/rbac-local-stack.test.mjs && node scripts/rbac-onboarding.mjs check --service acp-chat`，输出满足验收口径
- [x] 2.2 通过 `openspec validate agent-rbac-acp-chat-enforce --strict` 与 `node scripts/check-product-blueprint.mjs changes --strict`，归档后 Goal Loop 扫描不再出现该故事缺口

## Workflow follow-up

- 归档时同步合并 `specs/rbac-acp-chat/spec.md` 到 `openspec/specs/rbac-acp-chat/spec.md`，并确认 `facet goal scan` 的 storyGaps 减少。