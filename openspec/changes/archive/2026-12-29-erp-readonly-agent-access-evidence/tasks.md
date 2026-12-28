# Tasks

## 1. 故事证据载体与双侧登记

- [x] 1.1 既有判据载体核验（sprint-20261229-000715 pkt-103）：`lib/erp-readonly-agent-access.js` 只读凭据接入与写拒绝口径器、`test/fixtures/erp/readonly-agent-access.json` 仓内判据样本、`test/erp-readonly-agent-access.test.mjs` 8 条单测、`scripts/test-erp-stories.mjs` 的 `us-erp-readonly-agent-access.acc-erp-12` / `.acc-erp-13` 两条场景判据在当前基线可复跑
- [x] 1.2 补齐 acc-erp-13 要求的只读拒绝回执（sprint-20261229-061321 pkt-052）：新增 `scripts/capture-erp-readonly-receipt.mjs`，用兄弟仓 `fd-erp-ledger-mcp@34e8e40` 真实 `BearerAuthMiddleware`（验真 RS256 门 K `line:read` 票）→ 真实 `safe_tool` 工具边界 → 真实 `tools.py`，连真实 PostgreSQL 临时库（采集后 DROP）采集并冻结 `receipts/acme-readonly-access-2026-12-29.json`（如实标注 `provenance.kind=local-real-run`，非生产线上调用回执，不落 token 明文/私钥）
- [x] 1.3 扩展 `scripts/test-erp-stories.mjs` 的 `acc-erp-12` / `acc-erp-13` 两条判据核验冻结回执（provenance 诚实、`line:read` 身份 `can_write=false`、query_balance 2 行读数 = example_exchange 2026-11-30 且不要求写权限；20/20 写工具 `WRITE_SCOPE_REQUIRED` 拒绝、24 张表行数/md5 逐表不变、`journal_entries 4→4`、`proposals 2→2`、`entries_added=0`、`line:write` 控制票放行 4→6）；更新 `test/fixtures/erp/readonly-agent-access.json` 与 `test/erp-readonly-agent-access.test.mjs` 如实标注（仍明确非生产线上回执，故事 `status` 保持 draft）
- [x] 1.4 新增 story-evidence change `openspec/changes/erp-readonly-agent-access-evidence/`：`.openspec.yaml`、`proposal.md`（frontmatter `stories: [us-erp-readonly-agent-access]`）、`acceptance.yaml`（2 条 `command-succeeds` 场景声明：`us-erp-readonly-agent-access.acc-erp-12` / `.acc-erp-13` → `node scripts/test-erp-stories.mjs --story us-erp-readonly-agent-access --scenario <id>`，`expect=pass`）、`specs/erp-readonly-agent-access-evidence/spec.md`（带实质 `## Purpose`，3 条 Requirement + 3 条 Scenario）、`tasks.yaml`
- [x] 1.5 `product-blueprints/erp.yaml` 为 `us-erp-readonly-agent-access` 登记 `links.changes: [erp-readonly-agent-access-evidence]`（version 12→13，接在 pkt-043 的 us-erp-no-funds-negative v12 之后并追加 history v13），故事正文、两条 acceptance 与 `status: draft` 保持不变（不手改 verified）
- [x] 1.6 收尾归档（sprint-20261229-061321 pkt-052）：`openspec archive erp-readonly-agent-access-evidence --yes` 将 change 移入 `openspec/changes/archive/2026-12-29-erp-readonly-agent-access-evidence/`，并把 delta spec 合并进 `openspec/specs/erp-readonly-agent-access-evidence/spec.md`

## 2. 验证

- [x] 2.1 `node scripts/capture-erp-readonly-receipt.mjs` → exit 0：`captured openspec/changes/erp-readonly-agent-access-evidence/receipts/acme-readonly-access-2026-12-29.json (2026-12-29, read_rows=2, write_blocked=20/20, ledger_unchanged=true)`；回执 `captured_at=2026-12-29T06:54:20+08:00`、`ledger_commit=34e8e40a82b5544a33cd0ad86e677995a94c6766`、24 张表行数/md5 逐表不变、`journal_entries 4→4`、`proposals 2→2`、`line:write` 控制票放行 `journal_lines_after_control=6`
- [x] 2.2 `node scripts/test-erp-stories.mjs --story us-erp-readonly-agent-access --scenario acc-erp-12` → exit 0：`pass us-erp-readonly-agent-access.acc-erp-12`（仓内口径器 200 allowed / 不要求写权限 / 17 只读工具放行 / 重复调用逐字节一致；2026-12-29 本地真跑回执 `line:read` 票 query_balance 返回同一 acme 1300/4000 读数；账本未改动；story 保持 draft）
- [x] 2.3 `node scripts/test-erp-stories.mjs --story us-erp-readonly-agent-access --scenario acc-erp-13` → exit 0：`pass us-erp-readonly-agent-access.acc-erp-13`（仓内口径器 12 条代表写操作 + 20 个写工具 403 `READONLY_CREDENTIAL_FORBIDDEN`、账簿逐字节不变；本地真跑回执 `line:read` 票 20/20 写工具 `WRITE_SCOPE_REQUIRED` 拒绝、24 张表逐表不变、`line:write` 控制票放行 4→6）
- [x] 2.4 `node --test test/erp-readonly-agent-access.test.mjs` → `tests 8 / pass 8 / fail 0 / skipped 0`；`node --test test/erp-*.test.mjs` → `tests 96 / pass 96 / fail 0 / skipped 0`
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs erp-readonly-agent-access-evidence` → 归档前 `2 scenario declaration(s) valid`（exit 0）；归档后活跃区无该 change，输出 `no acceptance.yaml scenarios (ok)`（exit 0，归档 `acceptance.yaml` 随目录保留）
- [x] 2.6 `openspec validate erp-readonly-agent-access-evidence --strict` → 归档前 `Change 'erp-readonly-agent-access-evidence' is valid`；归档后主规格 `Specification 'erp-readonly-agent-access-evidence' is valid`
- [x] 2.7 `node scripts/check-product-blueprint.mjs --strict product-blueprints/erp.yaml` → `product-blueprints/erp.yaml: OK — 11 story(ies), version 13` + `✔ strict 通过`
- [x] 2.8 `node scripts/tide-blueprint.mjs list --json --product erp` → `us-erp-readonly-agent-access` 的 `changes` 含 `erp-readonly-agent-access-evidence`，`scenarioCoverage {total: 2, declared: 2, missing: []}`；`declaredStatus` 仍为 draft、`verdict` 仍为 draft（未手改蓝图 story 状态）
- [x] 2.9 `node --input-type=module -e '… scanRepoGaps({repoRoot:".", blueprint:"erp", scanChanges:false, limit:0}) …'` → `storyGaps: 1`，candidates=`[story:erp:us-erp-industry-templates]`，`readonlyListedAsGap=false`：`us-erp-readonly-agent-access` 不再列入无载体故事缺口
- [x] 2.10 遍历 `product-blueprints/erp.yaml` 的全部 story/scenario 对执行 `node scripts/test-erp-stories.mjs --story <story> --scenario <scenario>` → `pass=20 fail=0 unknown=1 total=21`（唯一 unknown 为其他缺口故事 `us-erp-industry-templates.acc-erp-5`，无探针）
- [x] 2.11 `git diff --check` → exit 0

## Workflow follow-up

- 已用 `openspec archive erp-readonly-agent-access-evidence --yes` 归档到 `openspec/changes/archive/2026-12-29-erp-readonly-agent-access-evidence/`，并把 `specs/erp-readonly-agent-access-evidence/spec.md` 合并进 `openspec/specs/erp-readonly-agent-access-evidence/spec.md`；`acceptance.yaml` 与 `receipts/acme-readonly-access-2026-12-29.json` 随归档目录保留，探针与采集脚本同时兼容 active 与 archive 路径。
- 故事 `us-erp-readonly-agent-access` 的 `status` 保持 draft，由 Tide gate/verdict 按 acceptance.yaml 与场景证据判定是否 verified，不手改蓝图 status。
- 2026-12-29 回执为 `local-real-run`（真实 `fd-erp-ledger-mcp@34e8e40` 内核代码 + 真实 PostgreSQL 临时库），不是生产线上调用回执；若需要生产级强证据，再在线上网关用真实演示租户只读凭据补一份生产回执。