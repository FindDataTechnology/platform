# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/serious-text.yaml` 为 `us-st-not-legal-advice` 登记 `links.changes: [serious-text-not-legal-advice-evidence]`，蓝图 version 12→13 并追加 history v13（故事正文与 `status: draft` 保持不变）
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定 `node scripts/test-serious-text-stories.mjs --story us-st-not-legal-advice --scenario acc-st-nla-1|2`，声明覆盖 `us-st-not-legal-advice.acc-st-nla-1` / `us-st-not-legal-advice.acc-st-nla-2`
- [x] 1.3 新增 `specs/serious-text-not-legal-advice-evidence/spec.md` 规格增量（Purpose + 3 条 ADDED Requirement），锁住检索与类案检索信封的可机读边界声明（`boundary.not_legal_advice` / `requires_human_review` + `disclaimer` 全文，序列化不丢）、引证清单导出信封与 markdown/text/csv/json 四格式及 CSV 每行随产物带声明、可复跑探针证据口径
- [x] 1.4 核验既有探针 `scripts/test-serious-text-stories.mjs` 的 `us-st-not-legal-advice.acc-st-nla-1|2` 直接调用真实实现 `lib/legal-text-caliber.js` + `lib/legal-text-similar-case.js` + `lib/legal-text-citation-export.js` + `lib/legal-text-boundary.js` 并逐条断言 4 类检索信封（检索命中 ×2 / 零命中 / 类案检索命中）顶层 `disclaimer` 与可机读 `boundary` 字段、导出信封 `boundary` 与四种渲染产物及 CSV 每行均含 `DISCLAIMER`
- [x] 1.5 收尾归档（sprint-20261229-061321 pkt-031）：复核 tasks.md 12 项勾选无未勾选项；`openspec archive serious-text-not-legal-advice-evidence --yes` 将 change 移入 `openspec/changes/archive/2026-12-29-serious-text-not-legal-advice-evidence/`，并把 `specs/serious-text-not-legal-advice-evidence/spec.md` 合并进 `openspec/specs/serious-text-not-legal-advice-evidence/spec.md`（故事 `status: draft` 保持不手改）

## 2. 验证

- [x] 2.1 `node scripts/test-serious-text-stories.mjs --story us-st-not-legal-advice --scenario acc-st-nla-1` → `pass us-st-not-legal-advice.acc-st-nla-1: 检索/类案检索结果信封带可机读边界声明（disclaimer + boundary.not_legal_advice/requires_human_review）`（exit 0）
- [x] 2.2 `node scripts/test-serious-text-stories.mjs --story us-st-not-legal-advice --scenario acc-st-nla-2` → `pass us-st-not-legal-advice.acc-st-nla-2: 导出引证清单 3 条：信封、markdown/text/csv/json 与 CSV 每行均带边界声明`（exit 0）
- [x] 2.3 `node --test lib/legal-text-caliber.test.js lib/legal-text-similar-case.test.js lib/legal-text-citation-export.test.js lib/legal-text-citation-validity.test.js` → `tests 44 / pass 44 / fail 0`（含检索/类案检索/导出/回访的边界声明单测）
- [x] 2.4 `node --test server/routes/legal-text.test.js` → `tests 41 / pass 41 / fail 0`（含真实 loopback HTTP 的 `/api/legal-text/search`、类案检索与导出路由边界声明断言）
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs serious-text-not-legal-advice-evidence` → `serious-text-not-legal-advice-evidence: 2 scenario declaration(s) valid`
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-text.yaml` → `OK — 17 story(ies), version 13` / `✔ strict 通过`；`openspec validate serious-text-not-legal-advice-evidence --strict` → `Change 'serious-text-not-legal-advice-evidence' is valid`；`node scripts/openspec-ensure-purpose.mjs --root . --change serious-text-not-legal-advice-evidence` → 已在 delta spec 带 Purpose
- [x] 2.7 `node --test lib/story-evidence-decl.test.js` → `tests 8 / pass 8 / fail 0`
- [x] 2.8 `node --input-type=module -e 'import { scanRepoGaps } from "./lib/goal-loop-scanner.js"; …'` → `storyGaps=4`（us-st-citation-validity / us-st-large-result-paging / us-st-saved-search / us-st-time-validity），`targetListed=false`（us-st-not-legal-advice 不再被判为 story gap）；`git diff --check` 无输出
- [x] 2.9 归档前后复跑：`acc-st-nla-1` / `acc-st-nla-2` 两条探针均 exit 0 `pass`；`node --test lib/legal-text-caliber.test.js lib/legal-text-similar-case.test.js lib/legal-text-citation-export.test.js lib/legal-text-citation-validity.test.js` → `tests 44 / pass 44 / fail 0`；`node --test server/routes/legal-text.test.js` → `tests 41 / pass 41 / fail 0`；`node --test lib/story-evidence-decl.test.js` → `tests 8 / pass 8 / fail 0`；`node scripts/check-story-acceptance-decl.mjs serious-text-not-legal-advice-evidence` 归档前 `2 scenario declaration(s) valid`、归档后 `no acceptance.yaml scenarios (ok)`；`node scripts/check-product-blueprint.mjs --strict product-blueprints/serious-text.yaml` → `OK — 17 story(ies), version 14` / `✔ strict 通过`；`openspec validate serious-text-not-legal-advice-evidence --strict` 归档前 Change valid、归档后主规格 Specification valid；`git diff --check` exit 0

## Workflow follow-up

- 归档时把 `specs/serious-text-not-legal-advice-evidence/spec.md` 合并进 `openspec/specs/serious-text-not-legal-advice-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: draft` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。