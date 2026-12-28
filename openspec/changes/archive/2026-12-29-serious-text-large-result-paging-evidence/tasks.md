# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/serious-text.yaml` 为 `us-st-large-result-paging` 登记 `links.changes: [serious-text-large-result-paging-evidence]`，蓝图 version 14→15 并追加 history v15（故事正文与 `status: draft` 保持不变）
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定 `node scripts/test-serious-text-stories.mjs --story us-st-large-result-paging --scenario acc-st-pg-1|2`，声明覆盖 `us-st-large-result-paging.acc-st-pg-1` / `us-st-large-result-paging.acc-st-pg-2`
- [x] 1.3 新增 `specs/serious-text-large-result-paging-evidence/spec.md` 规格增量（Purpose + 3 条 ADDED Requirement），锁住逐页取回（每页条目数稳定于上限、总量字段不变、页间无重复 stable_id）、超出末页空页且不报错不改总量（`empty_state=null` 不伪装口径零命中）、可复跑探针证据口径
- [x] 1.4 核验既有探针 `scripts/test-serious-text-stories.mjs` 的 `us-st-large-result-paging.acc-st-pg-1|2` 直接调用真实实现 `lib/legal-text-caliber.js` 的 `searchLegalText` 并逐条断言分页元数据、total 恒定、页间 stable_id 无重复、超末页空页与 empty_state=null

## 2. 验证

- [x] 2.1 `node scripts/test-serious-text-stories.mjs --story us-st-large-result-paging --scenario acc-st-pg-1` → `pass us-st-large-result-paging.acc-st-pg-1: 12 条命中按单页上限 4 分 3 页取回：每页 4 条、total 恒为 12、页间无重复 stable_id`（exit 0）
- [x] 2.2 `node scripts/test-serious-text-stories.mjs --story us-st-large-result-paging --scenario acc-st-pg-2` → `pass us-st-large-result-paging.acc-st-pg-2: 请求超出末页第 8 页返回空页且不报错，total 仍为 12、total_pages 仍为 3`（exit 0）
- [x] 2.3 `node --test lib/legal-text-caliber.test.js server/routes/legal-text.test.js` → `tests 59 / pass 59 / fail 0`（含分页单测、GET/POST 路由分页、超出末页 200 空页、非法分页 400 INVALID_PAGINATION、现查现导全量 12 条与真实 loopback HTTP）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs serious-text-large-result-paging-evidence` → `serious-text-large-result-paging-evidence: 2 scenario declaration(s) valid`（exit 0）
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-text.yaml` → `OK — 17 story(ies), version 15` / `✔ strict 通过`（exit 0）；`openspec validate serious-text-large-result-paging-evidence --strict` → `Change 'serious-text-large-result-paging-evidence' is valid`（exit 0）；`node scripts/openspec-ensure-purpose.mjs --root . --change serious-text-large-result-paging-evidence` → 已在 delta spec 带 Purpose
- [x] 2.6 `node --test lib/story-evidence-decl.test.js` → `tests 8 / pass 8 / fail 0`；`node scripts/probe-blueprint-carrier-gap.mjs serious-text 6` → `probe: serious-text unlinked stories now=2 (total=17); required < 6`（carrier gap shrank — pass，exit 0）；实时缺口扫描 `storyGaps=2`（剩 `us-st-citation-validity`、`us-st-time-validity`），`targetListed=false`（`us-st-large-result-paging` 不再被判为 story gap）；`git diff --check` 无输出（exit 0）

## Workflow follow-up

- 归档时把 `specs/serious-text-large-result-paging-evidence/spec.md` 合并进 `openspec/specs/serious-text-large-result-paging-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: draft` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。