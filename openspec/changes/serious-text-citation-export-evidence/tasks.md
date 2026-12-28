# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/serious-text.yaml` 为 `us-st-citation-export` 登记 `links.changes: [serious-text-citation-export-evidence]`，蓝图 version 8→9 并追加 history v9（故事正文与 `status: draft` 保持不变）
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定 `node scripts/test-serious-text-stories.mjs --story us-st-citation-export --scenario acc-st-export-1|2`，声明覆盖 `us-st-citation-export.acc-st-export-1` / `us-st-citation-export.acc-st-export-2`
- [x] 1.3 新增 `specs/serious-text-citation-export-evidence/spec.md` 规格增量，锁住整批导出、出处不可达保留与可复跑探针口径
- [x] 1.4 核验既有探针 `scripts/test-serious-text-stories.mjs` 的 `us-st-citation-export.acc-st-export-1|2` 直接调用真实实现 `lib/legal-text-caliber.js` + `lib/legal-text-citation-export.js` 并逐条断言出处/原文摘录/检索口径/不丢条/出处不可达标注

## 2. 验证

- [x] 2.1 `node scripts/test-serious-text-stories.mjs --story us-st-citation-export --scenario acc-st-export-1` → `pass us-st-citation-export.acc-st-export-1: 检索 3 条命中整批导出 3 条引证清单，逐条含出处+原文摘录+检索口径，无丢条`
- [x] 2.2 `node scripts/test-serious-text-stories.mjs --story us-st-citation-export --scenario acc-st-export-2` → `pass us-st-citation-export.acc-st-export-2: 出处不可达条目 case:sample:contract-breach 保留在清单内（3/3）并明示「出处不可达」`
- [x] 2.3 `node --test lib/legal-text-citation-export.test.js lib/legal-text-citation-validity.test.js server/routes/legal-text.test.js` → 全部通过（含真实 loopback HTTP 导出测试）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs serious-text-citation-export-evidence` → `2 scenario declaration(s) valid`
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-text.yaml` 与 `openspec validate serious-text-citation-export-evidence --strict` 通过
- [x] 2.6 `git diff --check` 无输出

## Workflow follow-up

- 归档时把 `specs/serious-text-citation-export-evidence/spec.md` 合并进 `openspec/specs/serious-text-citation-export-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: draft` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。