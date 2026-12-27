# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/ops.yaml` 为 `us-single-point-freedom` 登记 `links.changes: [ops-single-point-freedom-evidence]` 并追加蓝图 history v18（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/ops-single-point-freedom-evidence/spec.md`，以真实可跑命令声明覆盖 `A1` / `A2`
- [x] 1.3 新增 `lib/platform-unpin.js` + `scripts/check-platform-unpin.mjs` + `scripts/test-platform-unpin.mjs`：纯逻辑判据 + 夹具测试 + 只读活体探针
- [x] 1.4 修正 `scripts/test-ops-stories.mjs` 与 `scripts/probe-ops-cluster.mjs` 的 `us-single-point-freedom.A1/A2`：platform 专属判据，部署仓缺失不放绿

## 2. 验证

- [x] 2.1 复跑 `node --test scripts/test-platform-unpin.mjs`（8/8 pass）
- [x] 2.2 复跑 `node scripts/test-ops-stories.mjs --story us-single-point-freedom --scenario A1` 与 `--scenario A2`（均 `pass`；部署仓经 `FD_INFRA_DEPLOY_DIR` 指向本机部署仓检出）
- [x] 2.3 复跑 `node scripts/probe-ops-cluster.mjs --story us-single-point-freedom --scenario A1` 与 `--scenario A2`（均 code 0）与 `node scripts/check-platform-unpin.mjs --live --deploy-dir <部署仓>`（exit 0）
- [x] 2.4 通过 `node scripts/check-story-acceptance-decl.mjs ops-single-point-freedom-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/ops.yaml` 与 `node scripts/check-product-blueprint.mjs changes --strict`

## Workflow follow-up

- 归档时合并 `specs/ops-single-point-freedom-evidence/spec.md` 到 `openspec/specs/ops-single-point-freedom-evidence/spec.md`，并确认 Goal Loop 扫描不再出现 `us-single-point-freedom` 缺口。
- [x] 3.1 2026-12-28 收尾归档：主 spec 已合并到 `openspec/specs/ops-single-point-freedom-evidence/spec.md`，change 移入 `openspec/changes/archive/2026-12-28-ops-single-point-freedom-evidence/`；复跑验收 A1/A2 均 pass、蓝图 strict 与验收声明校验通过。