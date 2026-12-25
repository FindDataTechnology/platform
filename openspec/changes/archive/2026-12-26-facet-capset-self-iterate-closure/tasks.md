# Tasks —— facet-capset-self-iterate-closure

本 change 由 MainAgent 走 Tide 特殊流程在无 token、未启用 dispatcher 的条件下直接实现、验证并收口（实现、测试、文档、spec/蓝图/PG/运行树均由本流程完成，不伪造 task_ledger 的派发/完成记录）。

## 1. 实现

- [x] 1.1 能力修订持久快照与对账
  - `lib/capability-applied-store.js`：`recordAppliedFiles` 把改动文件完整内容写入 store，`index.json` 记录 `kind/relPath/sha256/bytes/revisionId/updatedAt`；`reconcileAppliedFiles` 支持 dry-run 与原子回写；`resolveAppliedStoreDir` 支持显式目录 / `FACET_CAPABILITY_APPLIED_DIR` / `FACET_ROOT` / `~/.facet`；可选 `FACET_CAPSET_SOURCE_ROOT` 仅镜像到已存在目标文件。
  - `lib/capability-revisions.js`：apply 前收集 pack manifest / team profile 文件并记录快照，账本 `application.durable` 或 `application.durableError` 留痕。
  - `lib/capability-loop-tick.js`：在政策/节流判断前先 reconcile 运行树，恢复后重读 loop 再继续，返回并写状态 `reconciled`。
  - `facet/cli/capability-commands.mjs`：`facet capability reconcile [--root] [--pack-dir] [--profiles-dir] [--dry-run]`。
  - 验收（真实执行通过）：
    - `node --test lib/capability-applied-store.test.mjs lib/capability-revisions.test.mjs lib/capability-loop-tick.test.mjs facet/cli/capability-revisions-cli.test.mjs` → 18 pass / 0 fail。
    - 真实 CLI 进程 e2e（temp root）：自动应用 demo manifest cost 100→500 后输出 `{"ok":true,"applied":1,"failures":[],"durable":["packs/demo/manifest.json"]}`；覆盖回 100 后 dry-run 返回 `{checked:1,restored:[{action:"would-restore",reason:"overwritten"}],dryRun:true}` 且文件仍 100；正式 reconcile 返回 `restored:[{action:"overwritten",sha256:"638cf42c..."}]`，文件恢复 500。

- [x] 1.2 工作会话 MCP 真实端点解析与接线
  - `facet/cli/work-mcp.mjs`：`selectedMcpCapabilities` / `buildWorkMcpPlan` / `summarizeWorkMcpPlan` / `mcpWiringPromptSection`；端点优先级 manifest `resolvedEndpoint` → 操作员 mcp 配置 → 市场目录快照；占位 Authorization 过滤、`wgk-` 键只进 wire headers、summary/prompt/evidence 不含密钥与 Authorization；未知 harness/缺桥诚实 unavailable。
  - `facet/cli/mcp-bridge-probe.mjs`：抽出 `probeMcpBridge`，`acp-mcp-rows.mjs` 保持纯函数；`facet.js` 兼容重导出。
  - `facet/cli/work-session.mjs`：选中 MCP 时构建计划，追加「MCP 接线状态（本次 ACP 会话）」到 prompt，`mcpWiring` 摘要挂到 capabilityContext，并把 rows 作为 `mcpServers` 传给 `openAcpSession`。
  - 验收（真实执行通过）：
    - `node --test facet/cli/work-mcp.test.mjs facet/cli/acp-mcp-rows.test.mjs facet/cli/acp-pack-context.test.mjs facet/cli/work-commands.test.mjs test/facet-work-capset-context.test.mjs` 含在 139 项总集内通过。
    - 真实冒烟（真实 `./packs` + tracked `./market-catalog.json` + 本机 `~/.facet/credentials.json`）：选中 fd-memory / fd-knowledge / library；claude `mode:"http"`、`declared:3`、resolved 两条、skipped `[library(no-endpoint)]`、`keyUsed:true`、`hasPlaceholder:false`、`keyLeakedIntoSummary:false`；doubao `mode:"stdio"`、`rowCount:2`，均为绝对路径 node + `http-mcp-stdio-bridge.mjs`。

- [x] 1.3 验收校准进入执行上下文
  - `lib/capability-context.js`：接收 `verificationCalibrations`，追加「### 验收校准（验证体系已应用）」段（`- [验收校准 <revisionId>] <guide>` + 不降低验收说明），`mounted.calibrations` 留痕，无校准不出现。
  - `facet/cli/work-session.mjs`：从 `task?.card?.verificationCalibrations ?? []` 传入。
  - `docs/facet-work-nodes.md` 11.3 更新执行面上下文、MCP 真实接线、校准消费、自动应用持久化与对账说明。
  - 验收（真实执行通过）：
    - `node --test lib/capability-context.test.mjs test/facet-work-capset-context.test.mjs`（含 doubao 通道手机式 `command-succeeds` 卡带校准：prompt/promptPrefix 含校准文本，evidence/facts 的 `capabilityContext.calibrations` 与内核 `ev.verificationCalibrations` 同时留痕且结算 committed）。

## 2. 审核

- [x] 2.1 规则/规格一致性
  - `openspec validate facet-capset-self-iterate-closure --strict` → `Change 'facet-capset-self-iterate-closure' is valid`。
  - delta 覆盖检查 → `requirements=5 scenarios=8`（5 条要求各带 Scenario）。
  - `node scripts/check-product-blueprint.mjs product-blueprints/facet-capability-assembly.yaml --strict` → `OK — 8 story(ies), version 8`。
  - 完整闭环测试集（15 个文件）：`tests 139 / pass 138 / fail 0 / skipped 1`。

## 3. 验证

- [x] 3.1 归档后主 spec 与回归
  - `openspec archive facet-capset-self-iterate-closure -y` 后 `openspec validate capability-assembly --type spec --strict` 严格通过。
  - `node scripts/check-product-blueprint.mjs product-blueprints/facet-capability-assembly.yaml --strict` 通过。
  - 回归：`node --test scripts/test-facet-mobile-work.mjs scripts/test-tide-capability-loop-wire.mjs lib/capability-permissions.test.mjs lib/capability-profiles.test.mjs lib/facet-capability-collector.test.mjs facet/capability-routes.test.mjs` 通过。
- [x] 3.2 运行面：提交并推送 gitee main，同步运行树 local-wt / pump-wt，重启 facet-broker 后 curl `/api/health`、`/api/capability/loop?days=7`、`/api/facet/mobile/work?project=facet`，并在运行树跑只读 `facet capability reconcile --dry-run` 复核。