# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/gov-politics.yaml` 为 `us-gov-export-dataset` 登记 `links.changes: [gov-politics-export-dataset-evidence]`（附实现指针注释），蓝图 version 12→13 并追加 history v13（故事正文、acceptance 文本与 `status: draft` 保持不变）
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 绑定 `node scripts/test-gov-politics-stories.mjs --story us-gov-export-dataset --scenario acc-gov-export-1|2`，声明覆盖 `us-gov-export-dataset.acc-gov-export-1` / `us-gov-export-dataset.acc-gov-export-2`
- [x] 1.3 新增 `specs/gov-politics-export-dataset-evidence/spec.md` 规格增量，锁住整批导出逐条出处三件套与条目数==被引用数、不可达引用标注「取数时有效，现不可达」并保留快照不静默剔除、合成样例不构成实时回执与可复跑探针口径
- [x] 1.4 核验既有探针 `scripts/test-gov-politics-stories.mjs` 的 `us-gov-export-dataset.acc-gov-export-1|2` 直接调用真实实现 `lib/gov-research-dataset-export.js`（`exportResearchDataset` / `renderResearchDataset`）并逐条断言出处三件套、条目数==被引用数、不可达标注与快照保留
- [x] 1.5 在 `test/fixtures/gov/research-dataset.json` 补 `_fixture` 块（`kind=synthetic-contract-shape`、`not_a_receipt=true`、`modeled_on`），显式标注为合成样例、非 fd-info / fd-zhengxin-reference 实时回执（保留既有 `note` 字段）

## 2. 验证

- [x] 2.1 `node scripts/test-gov-politics-stories.mjs --story us-gov-export-dataset --scenario acc-gov-export-1` → `pass us-gov-export-dataset.acc-gov-export-1: 5 条（信息流 3 + 政体指标 2）整批导出，条目数==被引用数 5，逐条出处三件套齐`（退出码 0）
- [x] 2.2 `node scripts/test-gov-politics-stories.mjs --story us-gov-export-dataset --scenario acc-gov-export-2` → `pass us-gov-export-dataset.acc-gov-export-2: 不可达条目 cninfo:2026-12-04:doc-0002 留在数据包（5/5）并标「取数时有效，现不可达」，快照原样保留`（退出码 0）
- [x] 2.3 `node --test lib/gov-research-dataset-export.test.mjs` → `tests 13 / pass 13 / fail 0 / skipped 0`（退出码 0）
- [x] 2.4 负例对照：`GOV_STORIES_RESEARCH_FILE=/tmp/research-dataset-mutated-pkt024.json node scripts/test-gov-politics-stories.mjs --story us-gov-export-dataset --scenario acc-gov-export-1`（变异副本删 1 条引用并把 `citation_count` 改 4）→ `fail us-gov-export-dataset.acc-gov-export-1: 政体指标仅 1 条（期望若干）`（退出码 1，证明判据非空转）
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs gov-politics-export-dataset-evidence` → `gov-politics-export-dataset-evidence: 2 scenario declaration(s) valid`（退出码 0）
- [x] 2.6 `node scripts/check-product-blueprint.mjs --strict product-blueprints/gov-politics.yaml` → `product-blueprints/gov-politics.yaml: OK — 12 story(ies), version 13` 与 `✔ strict 通过`（退出码 0）
- [x] 2.7 `openspec validate gov-politics-export-dataset-evidence --strict` → `Change 'gov-politics-export-dataset-evidence' is valid`（退出码 0）
- [x] 2.8 `node scripts/check-product-blueprint.mjs changes` → 全仓退出 1 为 12 处存量基线违反（其他 change / 跨仓 repo），输出中没有 `gov-politics-export-dataset-evidence` 或 `us-gov-export-dataset` 相关告警/错误
- [x] 2.9 `git diff --check` 无输出（退出码 0）
- [x] 2.10 `validateObjectDocument({ worktree, doc: pkt-024-change-summary + doc-change-summary@1.0.0 + digest })` → `status=present`、`detail=对象实例有效（doc-change-summary@1.0.0 · review）`、`errors=[]`

## Workflow follow-up

- 归档时合并 `specs/gov-politics-export-dataset-evidence/spec.md` 到 `openspec/specs/gov-politics-export-dataset-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: draft` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。