# Tasks: yizuo-cluster-compose-team-evidence

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/test-yizuo-cluster-stories.mjs`：`us-yzc-compose-team` 两条场景的真实锚——A1 真读 `site-plaza/capability-domains.json`，经 `composeCapabilityDomainTeam` / `presentCapabilityDomainTeam` / `startCapabilityDomainTeam` 验证按角色组队后每个成员绑定其能力域与角色、角色唯一、启动进入 `on_duty` 并记录 duty（startedAt / memberIds / domains）；再经真实 HTTP 路由（express loopback + sqlite 落盘）跑 `GET /api/capability-domain-teams/domains` → `POST` 组队（201）→ `POST /:id/start`（200）→ `GET /:id` 读回 `on_duty`。A2 成员引用不可用能力域（`ghost-domain`）时组队带 `member_config_missing` warning（点名成员 id / 角色 / 能力域）；启动返回 `ok=false` / `code=member_config_missing`、`missingMembers` 与 `error` 点名成员；团队保持 `stopped`、`duty=null`；HTTP 启动返回 409 且读回落盘状态仍为 `stopped`（不落任何部分启动状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/yizuo-cluster-compose-team-evidence/spec.md`，以 `command-succeeds` 声明覆盖 `us-yzc-compose-team.A1` / `us-yzc-compose-team.A2`
- [x] 1.3 在 `product-blueprints/yizuo-cluster.yaml` 为 `us-yzc-compose-team` 登记 `links.changes: [yizuo-cluster-compose-team-evidence]` 并追加蓝图 history v2（故事正文与 status 保持 ready，不手改 verified）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-yizuo-cluster-stories.mjs --story us-yzc-compose-team --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs yizuo-cluster-compose-team-evidence`（2 条场景声明 valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo-cluster.yaml`、`node scripts/check-product-blueprint.mjs changes --strict` 与 `openspec validate yizuo-cluster-compose-team-evidence --strict`
- [x] 2.3 复跑 `node --test test/capability-domain-team.test.mjs test/capability-domain-team-routes.test.mjs`，8/8 全绿

## Workflow follow-up

- 归档时把 `specs/yizuo-cluster-compose-team-evidence/spec.md` 合并到 `openspec/specs/yizuo-cluster-compose-team-evidence/spec.md`；故事 status 保持 ready，由 Tide gate/证据链判定 verified。