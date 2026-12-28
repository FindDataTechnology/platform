---
stories:
  - us-erp-readonly-agent-access
---

# erp 故事证据：只读凭据接上账本，agent 全链可脚本化

## Stories

- us-erp-readonly-agent-access

## Why

erp 蓝图里 `us-erp-readonly-agent-access`（acc-erp-12 / acc-erp-13）的判据载体已在前序 sprint 落地（`lib/erp-readonly-agent-access.js`、fixture、单测与 `scripts/test-erp-stories.mjs` 两条仓内判据），但故事没有 `links.changes` 与承载它的 change，实时缺口扫描持续把它列为无载体故事。acc-erp-13 验收文本要求「仓内无只读拒绝回执，拿到前本场景不可判过」，因此本 change 用兄弟仓 `fd-erp-ledger-mcp@34e8e40` 的真实 `BearerAuthMiddleware`（验真 RS256 门 K `line:read` 票）→ `safe_tool` 工具边界 → 真实 `tools.py`，连真实 PostgreSQL 临时库采集并冻结本地真跑回执 `receipts/acme-readonly-access-2026-12-29.json`（`provenance.kind=local-real-run`，非生产线上回执）：只读票 `query_balance` 返回 acme 1300/4000 读数 = example_exchange 2026-11-30；20/20 写工具 `WRITE_SCOPE_REQUIRED` 明确拒绝且租户 schema 全表行数/md5 逐表不变；`line:write` 控制票放行。同时扩展两条场景判据核验该回执，并补齐 story-evidence change 与双侧登记；不重复实现口径器，不手改故事 `status`（保持 draft）。

## What Changes

1. 新增 `scripts/capture-erp-readonly-receipt.mjs` 与 `receipts/acme-readonly-access-2026-12-29.json`：本地真跑只读凭据回执（`local-real-run`，真实内核代码 + 真实 PostgreSQL 临时库；回执不落 token 明文/私钥，只记 claims 与 token 指纹）。
2. 扩展 `scripts/test-erp-stories.mjs` 的 `us-erp-readonly-agent-access.acc-erp-12` / `.acc-erp-13`：在既有仓内口径器判据之后核验冻结回执（provenance 诚实、ledger commit、line:read 身份 can_write=false、query_balance 读数与 example_exchange 2026-11-30 一致且不要求写权限；写尝试 20/20 明确拒绝、24 张表行数/md5 不变、journal_entries 4→4、proposals 2→2、line:write 控制票放行后分录 4→6）；回执路径同时兼容 active 与 archive。
3. 更新 `test/fixtures/erp/readonly-agent-access.json` 与 `test/erp-readonly-agent-access.test.mjs`：如实标注 2026-12-29 本地真跑回执已补齐（仍明确非生产线上回执），故事 `status` 保持 draft。
4. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-erp-readonly-agent-access.acc-erp-12` 与 `us-erp-readonly-agent-access.acc-erp-13`，target 指向 `node scripts/test-erp-stories.mjs --story us-erp-readonly-agent-access --scenario <id>`，expect 为 `pass`。
5. 新增 `specs/erp-readonly-agent-access-evidence/spec.md`：补充 `us-erp-readonly-agent-access` 的证据口径规格增量（两条场景的判据 + 回执诚实口径 + 声明与蓝图双侧登记），并带实质 `## Purpose`。
6. `product-blueprints/erp.yaml`：为 `us-erp-readonly-agent-access` 登记 `links.changes: [erp-readonly-agent-access-evidence]`，version 12→13 并追加 history v13（接在 pkt-043 的 us-erp-no-funds-negative v12 之后）；故事正文、acceptance 与 `status: draft` 保持不变。
7. 新增 `tasks.yaml`：记录本 change 的收口任务与可执行验证判据。

## 判据口径

- `acc-erp-12`（演示账号已配只读凭据（dossier.faq 第一条）→ agent 用该凭据调 query_balance → 返回余额读数而不要求写权限（example_exchange 2026-11-30 可核））：`scripts/test-erp-stories.mjs --story us-erp-readonly-agent-access --scenario acc-erp-12` 锚定 `web/public/domains.json` erp `dossier.faq[0]`（「账本 MCP 的只读凭据；演示账号已配好」）、`test/fixtures/erp/readonly-agent-access.json` 只读凭据（kind=read-only / scopes=[ledger:read]，不含 ledger:write）与 acme 账本分录；仓内口径器 `callLedgerQueryBalance` 返回 200 allowed、`requiredScopes=[ledger:read]`、`requiresWritePermission=false`、由已入账分录重算 2 行读数（1300/4000 借 50.00 / 贷 50.00 / 余额 0.00 / 各 2 笔）= example_exchange 2026-11-30，17 个只读工具全部放行且重复调用逐字节一致；并核验 2026-12-29 本地真跑回执 `read_check`：真实 `line:read` 门 K 票经 `BearerAuthMiddleware`（identity.can_write=false）调 `query_balance` 返回同样 2 行读数（`rows_returned=2`、`requires_write_permission=false`、`matches_example_exchange_2026_11_30=true`）。
- `acc-erp-13`（同一只读凭据 → 尝试过账或修改分录（写操作）→ 写操作被明确拒绝（权限错误/403）且账簿数据不变）：`scripts/test-erp-stories.mjs --story us-erp-readonly-agent-access --scenario acc-erp-13` 在仓内口径器层核验 12 条代表性写操作与全部 20 个写工具 → `READONLY_CREDENTIAL_FORBIDDEN`（HTTP 403，permission denied，缺 ledger:write），拒绝前后账本逐字节不变（`balancesUnchanged=true` / `entriesUnchanged=true` / `entriesAdded=0` / `generatedEntries=[]`），具备 ledger:write 的凭据才放行；并核验 2026-12-29 本地真跑回执 `write_attempts` / `ledger_invariants` / `write_control`：同一 `line:read` 门 K 票 8 条带参代表性写尝试 + 全部 20/20 写工具均返回 `ok=false` 与 `WRITE_SCOPE_REQUIRED`（「line:read 票不能调用写工具；写需要 line:write」），租户 schema 24 张表逐表 `rows_before=rows_after` 且 `md5_before=md5_after`（整体 digest 一致、`all_tables_unchanged=true`、`journal_entries 4→4`、`proposals 2→2`、`entries_added=0`）；随后 `line:write` 控制票经同一工具边界 `submit_proposal` + `confirm_proposal` 放行（分录 4→6）。

## 非目标

- 不重复实现 `lib/erp-readonly-agent-access.js` 与 `test/erp-readonly-agent-access.test.mjs` 的既有口径器（只补回执核验与如实标注更新）。
- 不改线上网关、生产凭据或 `fd-erp-ledger-mcp` 源码；回执为本地真跑（真实内核代码 + 临时 PostgreSQL 库），明确不是生产线上调用回执。
- 不改 `product-blueprints/erp.yaml` 的 story 正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；本 change 已用 `openspec archive erp-readonly-agent-access-evidence --yes` 归档到 `openspec/changes/archive/2026-12-29-erp-readonly-agent-access-evidence/`，delta spec 合并进 `openspec/specs/erp-readonly-agent-access-evidence/spec.md`。

## Impact

- 代码/脚本：`scripts/capture-erp-readonly-receipt.mjs`（新增）、`scripts/test-erp-stories.mjs`（两条场景探针补回执核验）。
- 测试/夹具：`test/fixtures/erp/readonly-agent-access.json`、`test/erp-readonly-agent-access.test.mjs`。
- 文档/规格：`openspec/changes/erp-readonly-agent-access-evidence/*`（含 `receipts/acme-readonly-access-2026-12-29.json`）、`product-blueprints/erp.yaml`（links + version 12 / history）。