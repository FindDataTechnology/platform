# Tasks: yizuo-workspace-lifecycle-evidence

## 1. 故事证据载体

- [x] 1.1 核验既有实现与测试（基线已有）：`server/routes/fleets.js` 归档提示/默认列表过滤/restore 路由、`facet/fleets-routes.js` 与 `facet/run-bridge-client.js` 供应域归档与恢复转发、`test/fleet-workspace-lifecycle.test.mjs` 与 `test/facet-workspace-lifecycle.test.mjs`；确认 restore 与用量汇总均调用 `requireWorkspaceOperator`，无悬空 `requireFleetOperator`
- [x] 1.2 `scripts/test-yizuo-stories.mjs` 增加 `us-yz-workspace-lifecycle.A1` / `.A2` 两条场景探针：过滤两个测试文件的 `^A1` / `^A2` 用例（真实 HTTP 路由 + 真实 sqlite 落盘），断言至少执行到用例且无失败
- [x] 1.3 新增 `acceptance.yaml`（2 条 `command-succeeds` 声明）与 `specs/yizuo-workspace-lifecycle-evidence/spec.md`
- [x] 1.4 在 `product-blueprints/yizuo.yaml` 为 `us-yz-workspace-lifecycle` 登记 `links.changes: [yizuo-workspace-lifecycle-evidence]` 并追加蓝图 history v6（故事正文与 status 保持 draft，不手改 verified）

## 2. 验证

- [x] 2.1 运行 `node scripts/test-yizuo-stories.mjs --story us-yz-workspace-lifecycle --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.2 运行 `node --test test/fleet-workspace-lifecycle.test.mjs test/facet-workspace-lifecycle.test.mjs`，8/8 通过
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs yizuo-workspace-lifecycle-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`、`openspec validate yizuo-workspace-lifecycle-evidence --strict`

## Workflow follow-up

- 归档时把 `specs/yizuo-workspace-lifecycle-evidence/spec.md` 合并到 `openspec/specs/yizuo-workspace-lifecycle-evidence/spec.md`；故事 status 保持 draft，由 Tide gate/证据链判定 verified。
