# Tasks: erp-posting-gap-queue-evidence

## 1. 故事证据载体与双侧登记

- [x] 1.1 核验既有实现（前序 sprint-20261229-000715 pkt-090，commit `a3523b464a` 已落地）：`lib/erp-posting-gap-queue.js`（`ingestEvent` / `ingestEvents` / `listPostingGaps` / `confirmGapRule` / `appendJournalEntry`）、`test/fixtures/erp/posting-gap-queue.json`（仓内判据样本，如实标注非线上 `fd-erp-ledger-mcp` 实测回执）、`test/erp-posting-gap-queue.test.mjs`（10 条单测）与 `scripts/test-erp-stories.mjs` 的 `us-erp-posting-gap-queue.acc-erp-6` / `.acc-erp-7` 两条场景判据均已在仓内可复跑
- [x] 1.2 复跑 `node --test test/erp-posting-gap-queue.test.mjs`（10/10 通过）与 acc-erp-6 / acc-erp-7 探针（均 `pass`），确认两条 Given/When/Then 验收场景真实成立
- [x] 1.3 新增 `acceptance.yaml`（`us-erp-posting-gap-queue` 的 acc-erp-6 / acc-erp-7 两条 `command-succeeds` 场景声明，target 指向 `node scripts/test-erp-stories.mjs --story us-erp-posting-gap-queue --scenario <id>`，expect 为 `pass`）与 `specs/erp-posting-gap-queue-evidence/spec.md` 规格增量（带实质 `## Purpose`，3 条 ADDED Requirement）
- [x] 1.4 新增 `proposal.md` / `tasks.yaml` / `.openspec.yaml`（story-evidence 载体 change；前序 sprint-20261229-032154 pkt-088，commit `38286e09a6`）
- [x] 1.5 在 `product-blueprints/erp.yaml` 为 `us-erp-posting-gap-queue` 登记 `links.changes: [erp-posting-gap-queue-evidence]`，蓝图 version 9→10 并追加 history v10；故事正文、两条 acceptance 与 `status: draft` 保持不变（不手改 verified）
- [x] 1.6 收尾归档（sprint-20261229-070653 pkt-010）：补齐本 `tasks.md` 勾选清单后执行 `openspec archive erp-posting-gap-queue-evidence --yes`，change 目录 6 个文件（`.openspec.yaml`、`acceptance.yaml`、`proposal.md`、`specs/erp-posting-gap-queue-evidence/spec.md`、`tasks.md`、`tasks.yaml`）原样移入 `openspec/changes/archive/2026-12-29-erp-posting-gap-queue-evidence/`（活跃区不再残留该 change），delta spec 合并新建主规格 `openspec/specs/erp-posting-gap-queue-evidence/spec.md`（+ 3 added Requirement / 3 Scenario）

## 2. 验证

- [x] 2.1 运行 `node scripts/test-erp-stories.mjs --story us-erp-posting-gap-queue --scenario acc-erp-6` 与 `--scenario acc-erp-7`，两条均 `pass`（归档前后各复跑一次，exit 0；acc-erp-6：缺规则 3 条挂待补且不生成分录、待补条数=未匹配事件数；acc-erp-7：确认候选规则生成借贷相等分录 JE-EVT-ACME-0003 并离开待补清单，不平衡负例被 `UNBALANCED_ENTRY` 整笔拒绝）
- [x] 2.2 运行 `node --test test/erp-posting-gap-queue.test.mjs`：tests 10 / pass 10 / fail 0 / skipped 0（归档前后各复跑一次，exit 0）
- [x] 2.3 运行 `node scripts/check-story-acceptance-decl.mjs erp-posting-gap-queue-evidence`：归档前 `erp-posting-gap-queue-evidence: 2 scenario declaration(s) valid`（exit 0）；归档后活跃区无该 change，输出 `erp-posting-gap-queue-evidence: no acceptance.yaml scenarios (ok)`（exit 0，归档 `acceptance.yaml` 随目录保留）
- [x] 2.4 运行 `node scripts/check-product-blueprint.mjs --strict product-blueprints/erp.yaml`：`product-blueprints/erp.yaml: OK — 11 story(ies), version 13` + `✔ strict 通过`（归档前后均 exit 0）
- [x] 2.5 运行 `openspec validate erp-posting-gap-queue-evidence --strict`：归档前 `Change 'erp-posting-gap-queue-evidence' is valid`（exit 0）；归档后主规格 `Specification 'erp-posting-gap-queue-evidence' is valid`（exit 0）；`node scripts/openspec-ensure-purpose.mjs --root . --change erp-posting-gap-queue-evidence` 通过（exit 0）
- [x] 2.6 运行 `node scripts/tide-blueprint.mjs list --json --product erp` 核对 `us-erp-posting-gap-queue`：changes[0].changeId=`erp-posting-gap-queue-evidence`、scenarioCoverage `{total:2, declared:2, missing:[]}`、declaredStatus=draft、verdict=draft、missingEvidence=[acc-erp-6, acc-erp-7]（证据待 Tide gate 结算，属正常流程；归档后 reasons 仅剩 not_approved/evidence_missing，exit 0）
- [x] 2.7 `openspec validate --archived --strict --json` 筛选本归档条目：补记本 `tasks.md` 后 `{"id":"2026-12-29-erp-posting-gap-queue-evidence","type":"change","valid":true,"issues":[],"durationMs":1}`（全量命令整体 exit 1 系历史归档既有欠账，与本包无关）
- [x] 2.8 `node --test scripts/test-openspec-archive-hygiene.mjs`：本 change 已不在 complete-but-open offender 列表（offenders 为 22 个并行活跃 change，超出本包 scope 未改动）
- [x] 2.9 `git diff --check`：exit 0（无空白/冲突标记错误）

## Workflow follow-up

- 已用 `openspec archive erp-posting-gap-queue-evidence --yes` 归档到 `openspec/changes/archive/2026-12-29-erp-posting-gap-queue-evidence/`，并把 `specs/erp-posting-gap-queue-evidence/spec.md` 合并进主规格 `openspec/specs/erp-posting-gap-queue-evidence/spec.md`；归档 `acceptance.yaml` 随目录保留供 tide-blueprint 继续统计 scenarioCoverage（declared=2、missing=[]）。
- 故事 `us-erp-posting-gap-queue` 的 `status` 保持 draft，由 Tide gate/证据链判定 verified，不手改蓝图 status。