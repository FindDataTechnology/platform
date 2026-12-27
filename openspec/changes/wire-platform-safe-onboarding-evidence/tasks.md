# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/wire-platform.yaml` 为 `us-wp-safe-self-serve-onboarding` 登记 `links.changes: [wire-platform-safe-onboarding-evidence]` 并追加蓝图 history v4（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/wire-platform-safe-onboarding/spec.md`，以真实可跑命令声明覆盖 `A1` / `A2`
- [x] 1.3 新增 `scripts/test-wire-platform-onboarding.mjs` + `scripts/wire-onboarding-probe.py`：真实运行兄弟仓 `fd-wire` 的 cell-manager pytest 5 例、wire-api 控制台开户 pytest 4 例与开户场景探针，并核对文档 §2 与接线

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-wire-platform-onboarding.mjs --story us-wp-safe-self-serve-onboarding --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs wire-platform-safe-onboarding-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/wire-platform.yaml`、`node scripts/check-product-blueprint.mjs changes --strict` 与 `openspec validate wire-platform-safe-onboarding-evidence --strict`

## Workflow follow-up

- 归档时合并 `specs/wire-platform-safe-onboarding/spec.md` 到 `openspec/specs/wire-platform-safe-onboarding/spec.md`，并确认 Goal Loop 扫描不再出现 `us-wp-safe-self-serve-onboarding` 缺口。