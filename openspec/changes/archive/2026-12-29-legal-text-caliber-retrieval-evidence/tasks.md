# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/legal-text.yaml` 为 `us-lt-caliber-retrieval` 登记 `links.changes: [legal-text-caliber-retrieval-evidence]`，蓝图 version 2→3 并追加 history v3（故事正文、验收条文与 `status: ready` 保持不变）
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定 `node scripts/test-legal-text-stories.mjs --story us-lt-caliber-retrieval --scenario A1|A2`，声明覆盖 `us-lt-caliber-retrieval.A1` / `us-lt-caliber-retrieval.A2`
- [x] 1.3 新增 `specs/legal-text-caliber-retrieval-evidence/spec.md` 规格增量，锁住按口径收窄、命中逐条携带口径维度、零命中空态不混入放宽结果与可复跑探针口径
- [x] 1.4 加强 `scripts/test-legal-text-stories.mjs` 的 A1 探针：补口径回显（`validity=effective` / `preset=effective-only`）、`excluded_by_caliber` 与放宽全量差值一致、过滤结果覆盖三种文书类型，以及按 `doc_type`（`罚款` + `case`）与 `doc_type`+`level`（`罚款` + `govdoc` + `provincial`）收窄的口径一致性断言
- [x] 1.5 新增 `proposal.md` / `tasks.yaml` / `tasks.md` / `.openspec.yaml`

## 2. 验证

- [x] 2.1 `node scripts/test-legal-text-stories.mjs --story us-lt-caliber-retrieval --scenario A1` → `pass us-lt-caliber-retrieval.A1: 跨类型查询（statute/case/govdoc）按「仅现行有效」过滤后 3 条全为现行有效（挡掉 3 条），逐条带口径维度（case,govdoc,statute）；按文书类型/层级收窄分别命中的 case 与 govdoc/provincial 亦口径一致`（exit 0）
- [x] 2.2 `node scripts/test-legal-text-stories.mjs --story us-lt-caliber-retrieval --scenario A2` → `pass us-lt-caliber-retrieval.A2: 口径过滤后零命中返回空态「当前口径下无结果：文书类型：全部；层级：全部；时效：现行有效。（放宽口径本会命中 1 条，已按口径严格过滤，未混入）」`（exit 0）
- [x] 2.3 `node --test lib/legal-text-caliber.test.js server/routes/legal-text.test.js` → tests 59 / pass 59 / fail 0（exit 0）
- [x] 2.4 `node scripts/test-legal-text-stories.mjs --story us-lt-cited-conclusion --scenario A1` / `A2` → 既有故事两条探针回归通过（exit 0）
- [x] 2.5 `node --test lib/story-evidence-decl.test.js` → tests 8 / pass 8 / fail 0（exit 0）
- [x] 2.6 `node scripts/check-story-acceptance-decl.mjs legal-text-caliber-retrieval-evidence` → `legal-text-caliber-retrieval-evidence: 2 scenario declaration(s) valid`（exit 0）
- [x] 2.7 `node scripts/check-product-blueprint.mjs --strict product-blueprints/legal-text.yaml` → `OK — 2 story(ies), version 3` + `✔ strict 通过`（exit 0）
- [x] 2.8 `openspec validate legal-text-caliber-retrieval-evidence --strict` → `Change 'legal-text-caliber-retrieval-evidence' is valid`（exit 0）
- [x] 2.9 `git diff --check` → exit 0

## 3. 诚实边界

- [x] 3.1 既有实现（`lib/legal-text-caliber.js`、`server/routes/legal-text.js`）未改动，本包只补场景探针断言与 story-evidence 载体
- [x] 3.2 不改 `product-blueprints/legal-text.yaml` 的 `us-lt-caliber-retrieval` 正文/acceptance/`status`（保持 `ready`，verified 由 Tide gate/verdict 按场景证据判定），不伪造未运行的回执