# erp-readonly-agent-access-evidence Specification

## Purpose

erp 蓝图 `us-erp-readonly-agent-access`（只读凭据接上账本，agent 全链可脚本化）的验收证据契约：以 `web/public/domains.json` erp `dossier.faq[0]`（「账本 MCP 的只读凭据；演示账号已配好」）、`test/fixtures/erp/readonly-agent-access.json` 与 `lib/erp-readonly-agent-access.js` 为仓内证据源，并冻结 2026-12-29 本地真跑回执 `receipts/acme-readonly-access-2026-12-29.json`（真实 `fd-erp-ledger-mcp@34e8e40` 的 `BearerAuthMiddleware` 验真 RS256 门 K 票 → `safe_tool` 工具边界 → 真实 `tools.py` 工具函数，连真实 PostgreSQL 临时库；`provenance.kind=local-real-run`，不是生产线上调用回执），经 `scripts/test-erp-stories.mjs` 的 `us-erp-readonly-agent-access.acc-erp-12` / `.acc-erp-13` 两条判据复跑：只读凭据调 `query_balance` MUST 返回 acme 1300/4000 读数且不要求写权限；同一只读凭据的过账/修改分录写操作 MUST 被明确拒绝（权限错误/403）且账簿数据逐表不变；`acceptance.yaml` 声明 2 条 dotted 场景并与蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`。

## ADDED Requirements

### Requirement: 只读凭据调 query_balance 返回余额读数且不要求写权限
erp 蓝图 `us-erp-readonly-agent-access` SHALL 以 `lib/erp-readonly-agent-access.js`、`test/fixtures/erp/readonly-agent-access.json` 与冻结回执 `receipts/acme-readonly-access-2026-12-29.json` 的 `read_check` 为证据对象：演示账号只读凭据调 `query_balance` MUST 返回 200 allowed、`requiredScopes=[ledger:read]`、`requiresWritePermission=false`，重算出 acme 1300/4000 借贷各 50、余额 0、各 2 笔（example_exchange 2026-11-30）；本地真跑回执的 `line:read` 门 K 票 MUST 返回同样 2 行读数且 `can_write=false`。

#### Scenario: 只读凭据调 query_balance 返回余额读数而不要求写权限
- **GIVEN** 演示账号 acme 已配只读凭据（`dossier.faq[0]`：账本 MCP 的只读凭据；演示账号已配好），凭据 kind=read-only、scopes=[ledger:read] 且不含 ledger:write；2026-12-29 本地真跑回执已冻结在 `openspec/changes/erp-readonly-agent-access-evidence/receipts/acme-readonly-access-2026-12-29.json`
- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-readonly-agent-access --scenario acc-erp-12`
- **THEN** 退出 0 并输出 `pass us-erp-readonly-agent-access.acc-erp-12`：仓内口径器 `query_balance` 返回 200 allowed、不要求写权限（`requiredScopes=[ledger:read]`、`requiresWritePermission=false`）、2 行读数 1300/4000 借 50.00 / 贷 50.00 / 余额 0.00 / 各 2 笔 = example_exchange 2026-11-30，17 个只读工具全部放行且重复调用逐字节一致，账本未改动；回执 `provenance.kind=local-real-run`、`ledger_commit` 为 40 位 hex、凭据 scope=`line:read` 且 `middleware_identity.can_write=false`、`read_check.response.ok=true`、`rows_returned=2`、`requires_write_permission=false`、`matches_example_exchange_2026_11_30=true`、读数为同一 1300/4000 口径、种子步骤 4 步全部成功（ACME-JE-0001 + 冲正 ACME-JE-0002）、工具面 37（17 读 / 20 写）

### Requirement: 同一只读凭据的写操作被明确拒绝且账簿数据不变
erp 蓝图 `us-erp-readonly-agent-access` SHALL 以 `lib/erp-readonly-agent-access.js` 与冻结回执 `receipts/acme-readonly-access-2026-12-29.json` 的 `write_attempts` / `ledger_invariants` / `write_control` 为证据对象：同一只读凭据的过账或修改分录 MUST 被明确拒绝（仓内 403 `READONLY_CREDENTIAL_FORBIDDEN`；本地真跑 `WRITE_SCOPE_REQUIRED`）且账簿逐表不变；具备写权限的凭据 MUST 放行。

#### Scenario: 同一只读凭据尝试过账或修改分录 → 明确拒绝且账簿数据不变
- **GIVEN** 同一只读凭据（kind=read-only，仓内 scopes=[ledger:read]；本地真跑门 K 票 scope=`line:read`、`can_write=false`）与已落账的 acme 两笔分录（ACME-JE-0001 + 冲正 ACME-JE-0002，journal_entries 4 行、proposals 2 行）
- **WHEN** 运行 `node scripts/test-erp-stories.mjs --story us-erp-readonly-agent-access --scenario acc-erp-13`
- **THEN** 退出 0 并输出 `pass us-erp-readonly-agent-access.acc-erp-13`：仓内口径器 12 条代表性写操作与全部 20 个写工具均明确拒绝 `READONLY_CREDENTIAL_FORBIDDEN`（HTTP 403，permission denied，缺 ledger:write），拒绝前后账本逐字节不变（`balancesUnchanged=true` / `entriesUnchanged=true` / `entriesAdded=0` / `generatedEntries=[]`），具备 ledger:write 的凭据才放行；冻结回执中同一 `line:read` 票 8 条带参代表性写尝试与全部 20/20 写工具均返回 `ok=false` + `WRITE_SCOPE_REQUIRED`（消息点名 line:read / line:write），租户 schema 24 张表逐表行数/md5 不变且整体 digest 一致（`journal_entries 4→4`、`proposals 2→2`、`entries_added=0`），随后 `line:write` 控制票经同一工具边界放行 `submit_proposal` + `confirm_proposal`（分录 4→6）

### Requirement: us-erp-readonly-agent-access 场景声明与蓝图双侧登记
`erp-readonly-agent-access-evidence` SHALL 在 `acceptance.yaml` 声明 `us-erp-readonly-agent-access` 的 2 条 dotted 场景，并在蓝图 `links.changes` 双侧登记，故事 `status` 保持 `draft`；回执 MUST 如实标注为 `local-real-run` 本地真跑（非生产线上调用回执）。

#### Scenario: us-erp-readonly-agent-access 声明与蓝图双侧登记
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs erp-readonly-agent-access-evidence`
- **THEN** 退出 0，2 条 dotted 场景声明（`us-erp-readonly-agent-access.acc-erp-12`、`us-erp-readonly-agent-access.acc-erp-13`）valid；`product-blueprints/erp.yaml` 的 `us-erp-readonly-agent-access` 的 `links.changes` 含 `erp-readonly-agent-access-evidence`，且 `status` 仍为 `draft`；回执 `provenance.kind=local-real-run` 且 `provenance.note` 明示不是生产线上调用回执