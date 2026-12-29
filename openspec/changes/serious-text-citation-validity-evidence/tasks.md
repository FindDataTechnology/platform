# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/serious-text.yaml` 为 `us-st-citation-validity` 登记 `links.changes: [serious-text-citation-validity-evidence]`，蓝图 version 15→16 并追加 history v16（故事正文与 `status: draft` 保持不变）
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定 `node scripts/test-serious-text-stories.mjs --story us-st-citation-validity --scenario acc-st-cv-1|2`，声明覆盖 `us-st-citation-validity.acc-st-cv-1` / `us-st-citation-validity.acc-st-cv-2`
- [x] 1.3 新增 `specs/serious-text-citation-validity-evidence/spec.md` 规格增量，锁住逐条回访验真到源、不可回访标注不丢条、「已撤下」保留撤下前采集时点与可复跑探针口径
- [x] 1.4 核验既有探针 `scripts/test-serious-text-stories.mjs` 的 `us-st-citation-validity.acc-st-cv-1|2` 直接调用真实实现 `lib/legal-text-caliber.js` + `lib/legal-text-citation-export.js` + `lib/legal-text-citation-validity.js` 并逐条断言回访一致/不可回访标注/已撤下/采集时点/不丢条

## 2. 验证

- [x] 2.1 `node scripts/test-serious-text-stories.mjs --story us-st-citation-validity --scenario acc-st-cv-1` → `pass us-st-citation-validity.acc-st-cv-1: 导出 3 条引证清单逐条回访均到达原文页且正文与摘要一致（3/3）；不可回访条目 statute:civil-code:577 明示「不可回访」并保留`
- [x] 2.2 `node scripts/test-serious-text-stories.mjs --story us-st-citation-validity --scenario acc-st-cv-2` → `pass us-st-citation-validity.acc-st-cv-2: 源站已撤下条文 statute:civil-code:577 在回访清单内标注「已撤下」，保留撤下前采集时点 2026-12-01，清单 3/3 条不丢`
- [x] 2.3 `node --test lib/legal-text-citation-validity.test.js lib/legal-text-citation-export.test.js server/routes/legal-text.test.js` → 全部通过（含 `POST /api/legal-text/citations/revisit` 路由测试）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs serious-text-citation-validity-evidence` → `2 scenario declaration(s) valid`
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-text.yaml` → `OK — 17 story(ies), version 16；✔ strict 通过`；`node scripts/check-product-blueprint.mjs changes` 输出中本 change 0 WARN / 0 ERROR（全仓 `changes --strict` 因其他并行 change 既有 11 处违反退出 1，与本 change 无关）
- [x] 2.6 `git diff --check` 无输出

## Workflow follow-up

- 归档时把 `specs/serious-text-citation-validity-evidence/spec.md` 合并进 `openspec/specs/serious-text-citation-validity-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: draft` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。