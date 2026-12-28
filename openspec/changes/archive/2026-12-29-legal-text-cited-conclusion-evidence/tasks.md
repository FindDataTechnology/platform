# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/legal-text.yaml` 为 `us-lt-cited-conclusion` 登记 `links.changes: [legal-text-cited-conclusion-evidence]`，蓝图 version 1→2 并追加 history v2（故事正文与 `status: ready` 保持不变）
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定 `node scripts/test-legal-text-stories.mjs --story us-lt-cited-conclusion --scenario A1|A2`，声明覆盖 `us-lt-cited-conclusion.A1` / `us-lt-cited-conclusion.A2`
- [x] 1.3 新增 `specs/legal-text-cited-conclusion-evidence/spec.md` 规格增量，锁住引用回链、出处不可达标注与可复跑探针口径
- [x] 1.4 加强 `scripts/test-legal-text-stories.mjs` 的 A1 探针：补 `POST /api/legal-text/citations/expand` 展开断言（逐条 `reachable=true` / 「出处可达」/ 原文与真实段落一致）与越界段落（9999）伪造引用负例（判「出处不可达」）

## 2. 验证

- [x] 2.1 `node scripts/test-legal-text-stories.mjs --story us-lt-cited-conclusion --scenario A1` → `pass us-lt-cited-conclusion.A1: 检索 3 条结论，展开 3 条引用均回链到真实文档段落且可达，伪造越界段落判不可达`
- [x] 2.2 `node scripts/test-legal-text-stories.mjs --story us-lt-cited-conclusion --scenario A2` → `pass us-lt-cited-conclusion.A2: 来源缺失/不可读的 2 条结论均保留引用并标注「出处不可达」，展开/解析/回链都不静默丢条`
- [x] 2.3 `node --test lib/legal-text-citations.test.js server/routes/legal-text.test.js lib/legal-text-similar-case.test.js lib/legal-text-citation-export.test.js` → `tests 45 / pass 45 / fail 0`
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs legal-text-cited-conclusion-evidence` → `2 scenario declaration(s) valid`
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/legal-text.yaml` 与 `openspec validate legal-text-cited-conclusion-evidence --strict` 通过
- [x] 2.6 `git diff --check` 无输出

## Workflow follow-up

- 归档时把 `specs/legal-text-cited-conclusion-evidence/spec.md` 合并进 `openspec/specs/legal-text-cited-conclusion-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- `us-lt-caliber-retrieval` 仍无载体 change（属其他工作包范围），本包不处理。