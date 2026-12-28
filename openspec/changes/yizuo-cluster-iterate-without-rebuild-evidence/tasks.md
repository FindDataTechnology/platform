# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/yizuo-cluster.yaml` 为 `us-yzc-iterate-without-rebuild` 登记 `links.changes: [yizuo-cluster-iterate-without-rebuild-evidence]`，蓝图 version 2→3、updated 置 2026-12-29 并追加 history v3（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/yizuo-cluster-iterate-without-rebuild-evidence/spec.md`，以 `command-succeeds` 声明覆盖 `us-yzc-iterate-without-rebuild.A1` / `.A2`
- [x] 1.3 核对上一批已落地的实现与探针（`lib/capability-domain-team.js` 的 `applyCapabilityDomainTeamChange`、`server/routes/capability-domain-teams.js` 的 members/changes 路由、`scripts/test-yizuo-cluster-stories.mjs` 的 A1/A2 探针），不重复实现、不改探针

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-yizuo-cluster-stories.mjs --story us-yzc-iterate-without-rebuild --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.2 复跑 `node --test test/capability-domain-team-iterate.test.mjs test/capability-domain-team-iterate-routes.test.mjs`，9/9 通过
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs yizuo-cluster-iterate-without-rebuild-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo-cluster.yaml`

## Workflow follow-up

- 归档时把 `specs/yizuo-cluster-iterate-without-rebuild-evidence/spec.md` 合并到 `openspec/specs/yizuo-cluster-iterate-without-rebuild-evidence/spec.md`；故事 status 保持 ready，由 Tide gate/证据链判定 verified。