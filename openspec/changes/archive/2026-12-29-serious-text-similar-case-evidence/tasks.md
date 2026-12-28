# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/serious-text.yaml` 为 `us-st-similar-case` 登记 `links.changes: [serious-text-similar-case-evidence]`，蓝图 version 9→10 并追加 history v10（故事正文与 `status: draft` 保持不变）
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定 `node scripts/test-serious-text-stories.mjs --story us-st-similar-case --scenario acc-st-similar-1|2`，声明覆盖 `us-st-similar-case.acc-st-similar-1` / `us-st-similar-case.acc-st-similar-2`
- [x] 1.3 新增 `specs/serious-text-similar-case-evidence/spec.md` 规格增量，锁住相似度依据、出处、不混入不相似结果与空态说明口径
- [x] 1.4 核验既有探针 `scripts/test-serious-text-stories.mjs` 的 `us-st-similar-case.acc-st-similar-1|2` 直接调用真实实现 `lib/legal-text-caliber.js` + `lib/legal-text-similar-case.js` 并逐条断言命中事实段/相似度依据/出处三件套/不混入/空态依据

## 2. 验证

- [x] 2.1 `node scripts/test-serious-text-stories.mjs --story us-st-similar-case --scenario acc-st-similar-1` → `pass us-st-similar-case.acc-st-similar-1: 事实描述命中 case:sample:contract-breach（score=0.9643，命中事实段 2 处，带出处三件套）；不相似文书与法条/政务文本均未混入`
- [x] 2.2 `node scripts/test-serious-text-stories.mjs --story us-st-similar-case --scenario acc-st-similar-2` → `pass us-st-similar-case.acc-st-similar-2: 无相似事实描述返回 total=0 + NO_SIMILAR_CASES 空态「未找到达到相似度标准的裁判文书：语料共 3 篇裁判文书，最高命中事实要点词 1 个，少于下限 2 个（阈值：相似度 ≥ 0.25 且命中事实要点词 ≥ 2 个）；未放宽标准硬凑。」；被排除的 3 篇文书标识不出现在响应中，未放宽标准硬凑`
- [x] 2.3 `node --test lib/legal-text-similar-case.test.js server/routes/legal-text.test.js` → `tests 45 / pass 45 / fail 0`（含真实 loopback HTTP 命中与空态测试）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs serious-text-similar-case-evidence` → `serious-text-similar-case-evidence: 2 scenario declaration(s) valid`
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-text.yaml` → `OK — 17 story(ies), version 10` / `✔ strict 通过`；`openspec validate serious-text-similar-case-evidence --strict` → `Change 'serious-text-similar-case-evidence' is valid`
- [x] 2.6 `git diff --check` 无输出

## Workflow follow-up

- 归档时把 `specs/serious-text-similar-case-evidence/spec.md` 合并进 `openspec/specs/serious-text-similar-case-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: draft` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。