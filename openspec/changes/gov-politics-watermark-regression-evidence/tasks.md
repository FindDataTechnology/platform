# Tasks

## 1. 故事证据载体

- [x] 1.1 核验既有实现与探针：`lib/gov-watermark-regression.js`、`lib/gov-watermark-regression.test.mjs`（12 条单测）、`test/fixtures/gov/watermark-regression.json`（显式 `_fixture.not_a_receipt=true`）与 `scripts/test-gov-politics-stories.mjs` 的 `us-gov-watermark-regression-guard.acc-gov-reg-1` / `acc-gov-reg-2` 场景判据均已在工作树且通过
- [x] 1.2 新增 change 级 `acceptance.yaml`、`proposal.md`、`tasks.md`、`tasks.yaml` 与 `specs/gov-politics-watermark-regression-evidence/spec.md`，以可复跑命令声明覆盖 `acc-gov-reg-1` / `acc-gov-reg-2`
- [x] 1.3 在 `product-blueprints/gov-politics.yaml` 的 `us-gov-watermark-regression-guard` 登记 `links.changes: [gov-politics-watermark-regression-evidence]` 与指针注释，version 11→12 并追加 history v12（不改故事正文、acceptance 文本与 draft 状态）

## 2. 验证

- [x] 2.1 复跑 `node --test lib/gov-watermark-regression.test.mjs`（12/12 pass）
- [x] 2.2 复跑 `node scripts/test-gov-politics-stories.mjs --story us-gov-watermark-regression-guard --scenario acc-gov-reg-1` 与 `--scenario acc-gov-reg-2`，两条均 `pass`；并用变异样例证明判据会红（fail-closed）
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs gov-politics-watermark-regression-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/gov-politics.yaml`、`openspec validate gov-politics-watermark-regression-evidence --strict` 与 `node scripts/openspec-ensure-purpose.mjs --root . --change gov-politics-watermark-regression-evidence`

## Workflow follow-up

- 归档时合并 `specs/gov-politics-watermark-regression-evidence/spec.md` 到 `openspec/specs/gov-politics-watermark-regression-evidence/spec.md`，并确认 Goal Loop 扫描不再报 `no_linked_change` / `evidence_missing`（`not_approved` 保留到故事被批准）。
- 后续拿到 `fd-info/stream_health` 带日期的实时调用回执后，再评估是否把 `us-gov-watermark-regression-guard` 升为 `verified`；当前不手改。
