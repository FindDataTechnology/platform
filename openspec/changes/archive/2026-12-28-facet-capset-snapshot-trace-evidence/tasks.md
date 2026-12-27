# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/facet-capability-assembly.yaml` 为 `us-capset-snapshot-trace` 登记 `links.changes: [facet-capset-snapshot-trace-evidence]` 并追加蓝图 history v9（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/capability-assembly/spec.md`，以可复跑命令声明覆盖 `ac-capset-card-valid` / `ac-capset-card-tampered` / `ac-capset-settle-ref`
- [x] 1.3 新增 `scripts/test-facet-capset-snapshot-trace.mjs`：三条场景判据走真实 `facet capability resolve` / `facet work declare|show|list` CLI 与真实 work kernel 落盘 jsonl work book
- [x] 1.4 修正 `test/facet-work-capability-set.test.mjs` 的 CLI 环境隔离（清理 `FACET_WORK_STORE_*` 等变量），补充 CLI 篡改用例与同 executor 同拍两卡结算断言

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-facet-capset-snapshot-trace.mjs --all`（3 条场景均 `pass`；work book 改 PG-only 后探针对隔离临时根显式设 `FACET_WORK_STORE_BACKEND=sqlite`）
- [x] 2.2 复跑 `node --test test/facet-work-capability-set.test.mjs`
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs facet-capset-snapshot-trace-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/facet-capability-assembly.yaml`、`node scripts/check-product-blueprint.mjs changes --strict` 与 `openspec validate facet-capset-snapshot-trace-evidence --strict`

## Workflow follow-up

- 已归档到 `openspec/changes/archive/2026-12-28-facet-capset-snapshot-trace-evidence/`，`specs/capability-assembly/spec.md` 的两条 Requirement 已合并进 `openspec/specs/capability-assembly/spec.md`；Goal Loop 扫描不再出现 `change:facet-capset-snapshot-trace-evidence` 与 `story:facet-capability-assembly:us-capset-snapshot-trace` 缺口，故事保持 `ready`，由 Tide gate/verdict 按证据判定是否 `verified`。
