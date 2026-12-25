---
stories: [us-capset-self-iterate-closure]
lane: deep
---

# Proposal: facet-capset-self-iterate-closure — 补齐能力装配自迭代闭环的三处断点

## Stories

- us-capset-self-iterate-closure

## Why（前序落地后剩下的三处“机制在、真实链路没闭合”）

前序 change 已把能力集装配、快照追溯、执行上下文、修订账本、校准消费与定时 tick 串起来，但真实运行面仍有三个断点：

1. **自动应用没有持久化**：`autoapply` 直接改运行树 `packs/` / `capability-profiles/`（`local-wt` 是 detached 的脏运行副本），
   运行树一被同步覆盖，已应用的 cost/权限修订就静默丢失；账本只记“改过”，没有文件快照与恢复路径。
2. **执行面 MCP 只列清单、没接真实端点**：`openWorkHarnessSession` 只把选中的 MCP 写进 prompt 清单，
   没有解析真实端点，也没有把 `mcpServers` 传给 `openAcpSession`，选中的 MCP 能力永远用不上。
3. **验证校准没进入确定性卡片的执行上下文**：`verificationCalibrations` 只追加到 `llm-judged` rubric；
  手机派单的 `command-succeeds` 卡虽然带着校准，但执行会话看不到它，校准只是元数据。

## What Changes

1. **能力修订持久快照与对账（`lib/capability-applied-store.js`、`lib/capability-revisions.js`、`lib/capability-loop-tick.js`、`facet/cli/capability-commands.mjs`）**
   - 每次 `applyCapabilityRevision` 改动 `packs/*/manifest.json` 或 `capability-profiles/*.yaml`，把改动文件完整内容 + sha256 +
     修订 ID 快照到 `<root>/capability-applied/files/...` 与 `index.json`（`FACET_CAPABILITY_APPLIED_DIR` 可覆盖）；
     账本 `application.durable` 记录 storeDir、recorded 文件名与可选 source mirror 结果；快照失败记 `durableError`，不丢已落修改。
   - 可选 `FACET_CAPSET_SOURCE_ROOT`：目标文件已存在时同步镜像到源检出，目标不存在则 `source-target-missing` 跳过并记录。
   - `reconcileAppliedFiles` 按快照校验 sha256，将运行树漂移/缺失文件原子回写（dry-run 只报告 `would-restore`）。
   - `runCapabilityLoopTick` 在策略判断/autoapply 之前及读取 loop 后先对账；恢复后重读 loop；任何 tick（含 disabled/throttled）
     只要存在 store 条目都会对账；CLI 新增 `facet capability reconcile [--dry-run]`。
2. **工作会话 MCP 真实端点解析与接线（`facet/cli/work-mcp.mjs`、`facet/cli/work-session.mjs`、`facet/cli/mcp-bridge-probe.mjs`）**
   - 从 `capability-set/1` 选中项筛出 `kind:"mcp"`，按优先级解析真实端点：
     pack manifest `resolvedEndpoint` → 操作员 `MCP_CONFIG_PATH` / `<cwd>/mcp.json`（`{url,headers?}` 或绝对路径 `{command,args?,env?}`）
     → 本地市场目录快照（`FACET_MCP_CATALOG_FILE` / `<cwd>/market-catalog.json` / 仓库 tracked `market-catalog.json`）的 `configTemplate.url`。
   - 模板里的 `Bearer <your_token>` 占位绝不原样复制；只附操作员已存 `wgk-` 键（`~/.facet/credentials.json`，`FACET_MCP_KEY`/`FACET_CREDENTIALS_PATH` 可覆盖）。
   - 解析结果复用共享纯函数 `mcpRowsForHarness`（http harness 直发、doubao 经本地 `http-mcp-stdio-bridge.mjs` 转 stdio；
     桥探测抽到 `mcp-bridge-probe.mjs` 与 facet chat 共用）。`resolved` 行经 `openAcpSession({mcpServers})` 进入真实会话；
     无端点/占位/非法 URL/相对命令/未知 harness/桥缺失一律进 `skipped` 并如实进 prompt「MCP 接线状态」与 `capabilityContext.mcpWiring`。
   - 密钥与 Authorization 头不进入 prompt / evidence。
3. **验收校准进入执行上下文（`lib/capability-context.js`、`facet/cli/work-session.mjs`）**
   - `buildCapabilityContext` 接收 `verificationCalibrations`，把非空 `acceptanceGuide` 内联为「验收校准（验证体系已应用）」段落，
     `mounted.calibrations` 记录 revisionId/guide；`openWorkHarnessSession` 从 `task.card.verificationCalibrations` 传入，
     `doubao` 经 `promptPrefix` 同样消费；手机 `command-succeeds` 卡无需额外验收 kind 即可实际自检，确定性验收不变。
4. **文档与测试**
   - `docs/facet-work-nodes.md` 11.3 补 MCP 真实接线、校准执行面消费、自动应用持久化与 reconcile。
   - 新增 `lib/capability-applied-store.test.mjs`、`facet/cli/work-mcp.test.mjs`，扩展
     `lib/capability-context.test.mjs`、`test/facet-work-capset-context.test.mjs`，覆盖上述全部成功与失败路径。

## Out of scope

- 不自动猜测 MCP URL / 不联网探测 registry；端点来源仅限 manifest、操作员配置、本地市场目录快照；
- 不启用 Tide dispatcher / 不消耗 LLM token 开波次；
- 不把 `library` 等内置/仅本地 MCP 伪造为云端端点（无真实端点时诚实记 `no-endpoint`）；
- 不改变能力归因算法、修订审批规则与自动应用 allowlist。

## 判据

- `lib/capability-applied-store.test.mjs` / `lib/capability-revisions.test.mjs` / `lib/capability-loop-tick.test.mjs` /
  `facet/cli/capability-revisions-cli.test.mjs` 全绿；真实 CLI 进程验证 apply 快照 → 运行树被旧文件覆盖 → dry-run 报告 → reconcile 恢复 cost 500；
- `facet/cli/work-mcp.test.mjs` / `facet/cli/acp-mcp-rows.test.mjs` / `test/facet-work-capset-context.test.mjs` 全绿；
  真实 `packs` + tracked `market-catalog.json` + 本机凭据解析 fd-memory / fd-knowledge 为真实 URL 行，library 诚实 skipped；
- 手机 `command-succeeds` 卡带校准后，prompt / promptPrefix 含校准段且结算仍 committed，evidence/facts 带校准与执行上下文；
- `openspec validate capability-assembly --type spec --strict` 与蓝图 strict 通过。