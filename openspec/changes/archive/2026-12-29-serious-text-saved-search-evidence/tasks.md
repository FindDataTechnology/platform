# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/serious-text.yaml` 为 `us-st-saved-search` 登记 `links.changes: [serious-text-saved-search-evidence]`，蓝图 version 13→14 并追加 history v14（故事正文与 `status: draft` 保持不变）
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定 `node scripts/test-serious-text-stories.mjs --story us-st-saved-search --scenario acc-st-saved-1|2`，声明覆盖 `us-st-saved-search.acc-st-saved-1` / `us-st-saved-search.acc-st-saved-2`
- [x] 1.3 新增 `specs/serious-text-saved-search-evidence/spec.md` 规格增量（Purpose + 3 条 ADDED Requirement），锁住保存命名后按名重放同口径（含文书口径/历史开关/分页与条件指纹）、共享给同事按名调用同一检索、无权限账号 403 拒绝且不返回结果不泄露条件全文、可复跑探针证据口径
- [x] 1.4 核验既有探针 `scripts/test-serious-text-stories.mjs` 的 `us-st-saved-search.acc-st-saved-1|2` 直接调用真实实现 `lib/legal-text-saved-search.js` + `lib/legal-text-caliber.js` 并逐条断言保存条件归一、按名重放命中/口径/摘录/provenance 一致、同事共享后同口径、无权限 403 拒绝不泄露条件且拒绝事件可查

## 2. 验证

- [x] 2.1 `node scripts/test-serious-text-stories.mjs --story us-st-saved-search --scenario acc-st-saved-1` → `pass us-st-saved-search.acc-st-saved-1: 保存命名「合同-法条-现行有效」→ 按名重放命中 2 条，stable_id/口径/历史开关/provenance 与保存时逐条一致；共享给同事后同事按名重放同样一致`（exit 0）
- [x] 2.2 `node scripts/test-serious-text-stories.mjs --story us-st-saved-search --scenario acc-st-saved-2` → `pass us-st-saved-search.acc-st-saved-2: 无权限账号 intern-c@firm 调用他人检索式被 403 SAVED_SEARCH_FORBIDDEN 明确拒绝：不返回结果、不泄露检索词/口径，拒绝事件 3 条可查`（exit 0）
- [x] 2.3 `node --test lib/legal-text-saved-search.test.js server/routes/legal-text.test.js` → `tests 48 / pass 48 / fail 0`（含 7 条 saved-search 单测与 3 条路由测试，其中 1 条为真实 loopback HTTP 保存/重放/无权限 403 不泄露条件）
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs serious-text-saved-search-evidence` → `serious-text-saved-search-evidence: 2 scenario declaration(s) valid`
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-text.yaml` → `OK — 17 story(ies), version 14` / `✔ strict 通过`；`openspec validate serious-text-saved-search-evidence --strict` → `Change 'serious-text-saved-search-evidence' is valid`；`node scripts/openspec-ensure-purpose.mjs --root . --change serious-text-saved-search-evidence` → 已在 delta spec 带 Purpose
- [x] 2.6 `node --test lib/story-evidence-decl.test.js` → `tests 8 / pass 8 / fail 0`；实时缺口扫描目标故事不再列为 gap；`git diff --check` 无输出

## Workflow follow-up

- 归档时把 `specs/serious-text-saved-search-evidence/spec.md` 合并进 `openspec/specs/serious-text-saved-search-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: draft` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。