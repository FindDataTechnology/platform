## ADDED Requirements

### Requirement: 能力修订应用落持久快照并在运行树漂移后对账

`applyCapabilityRevision` SHALL 在成功修改运行文件后把每个改动文件（`packs/<pack>/manifest.json`、`capability-profiles/*.yaml`）的完整内容、sha256 与修订 ID 快照到 `<root>/capability-applied/`（`FACET_CAPABILITY_APPLIED_DIR` 可覆盖），并在账本 `application.durable` 记录 storeDir 与 recorded 文件键。提供 `reconcileAppliedFiles` 按索引与快照哈希校验，把被覆盖或缺失的运行文件原子回写，dry-run MUST 只报告 `would-restore` 不写盘；快照文件哈希不匹配时 MUST 记 `corruptSnapshots` 且不写入运行树。可选 `FACET_CAPSET_SOURCE_ROOT` SHALL 仅镜像到已存在的源检出目标文件，缺失时记录 `source-target-missing` 跳过。

#### Scenario: 自动应用后运行树被旧文件覆盖，snapshot 与 reconcile 恢复
- **WHEN** `autoapply` 将 manifest 的 `cost` 从 100 改为 500，随后运行树被同步覆盖回 cost 100，再执行 `reconcileAppliedFiles`
- **THEN** 持久 store 的 `index.json` 记录该文件的 sha256 与修订 ID；dry-run 返回 1 条 `would-restore` 且运行树仍为 100；非 dry-run 原子恢复为 500，第二次 reconcile 返回 `upToDate` 且不再改写

#### Scenario: 持久快照与可选源检出镜像
- **WHEN** `autoapply` 同时应用 manifest 与团队档案修订，并设置 `FACET_CAPSET_SOURCE_ROOT` 指向存在目标文件的源检出
- **THEN** 账本 `application.durable.recorded` 分别包含 `packs/.../manifest.json` 与 `profiles/...yaml`，源检出的两份目标文件同步为已应用内容，目标文件不存在时记录 `source-target-missing` 不创建新文件

### Requirement: 定时 tick 先对账再执行，CLI reconcile 可预演与恢复

`runCapabilityLoopTick` SHALL 在策略判断/autoapply 之前及读取 loop 后执行 `reconcileAppliedFiles`；运行树因漂移被恢复后 MUST 重读 loop 再继续；任何 tick（含 disabled、throttled、dry-run）只要持久 store 有条目就 MUST 进行对账并在结果中返回 `reconcile`；恢复数量写入状态文件 `reconciled`。CLI SHALL 提供 `facet capability reconcile [--dry-run] [--packs-dir] [--profiles-dir] [--root]` 输出结构化对账结果。

#### Scenario: tick 自动恢复被同步覆盖的已应用修订
- **WHEN** 一次到期 tick 自动应用了 cost 修订，之后运行树被覆盖回旧 manifest，到下一个 tick 间隔
- **THEN** 第二次 tick 的 `reconcile.restored` 包含 `packs/demo-pack/manifest.json`，运行树文件恢复为 cost 500，随后重新读取 loop 并跳过已 applied 的草稿，状态文件 `reconciled=1`

#### Scenario: CLI reconcile 预演不写盘、实跑恢复漂移
- **WHEN** 通过真实 `facet capability reconcile` CLI 进程先 `--dry-run` 再正式执行
- **THEN** dry-run 输出 `dryRun:true`、`restored[0].action="would-restore"` 且文件保持旧值；正式执行输出 `restored[0].action="overwritten"` 并把文件恢复为持久快照内容

### Requirement: 工作会话按真实端点解析选中的 MCP 能力

`buildWorkMcpPlan` SHALL 从 `capability-set/1` 选中项提取 `kind:"mcp"` 能力，按 pack manifest `resolvedEndpoint` → 操作员 `MCP_CONFIG_PATH`/`<cwd>/mcp.json`（`{url,headers?}` 或绝对路径 `{command,args?,env?}`）→ 本地市场目录快照 `market-catalog.json` 的 `configTemplate.url` 顺序解析端点（`FACET_MCP_CATALOG_FILE` 可覆盖）。模板占位 Authorization MUST NOT 原样复制；已存 `wgk-` 键只附在 wire headers，summary/prompt/evidence MUST NOT 含密钥或 Authorization 头；无端点/非法 URL/相对命令 MUST 记 `skipped` 不伪造行。

#### Scenario: 真实 pack 与市场目录解析 fd-memory/fd-knowledge，library 诚实跳过
- **WHEN** 快照选中 `facet-steward-team:mcp.fd-memory`、`knowledge:mcp.fd-knowledge`、`facet-steward-team:mcp.library`，使用真实 packs 与 tracked `market-catalog.json`
- **THEN** claude 计划 `mode="http"`，fd-memory 与 fd-knowledge 解析为 `market-catalog` 来源的真实 URL 行并带 `Bearer wgk-…`，无 `<your_token>` 占位；library 进 `skipped`（`no-endpoint`）；doubao 计划把这两条真实端点映射为绝对路径 node + `http-mcp-stdio-bridge.mjs` 的 stdio 行

### Requirement: 工作会话把 MCP 行传入 ACP 并如实留痕

解析结果 MUST 经共享 `mcpRowsForHarness` 映射（claude/acp/codex 用 http；doubao 经本地 stdio 桥）。`openWorkHarnessSession` SHALL 把 resolved 行作为 `mcpServers` 传给 `openAcpSession`，并把接线状态写入 prompt「MCP 接线状态」与 `capabilityContext.mcpWiring`（含 evidence/facts）。未知 harness 或桥缺失 MUST 返回 `mode:"unavailable"`、`rows:[]` 且把 resolved 项移入 `skipped`。

#### Scenario: 工作会话把 mcpServers 传入 openAcpSession 并留痕
- **WHEN** 带选中 MCP 能力的工作卡经 `openWorkHarnessSession` 打开 claude 会话并进入 work engine 结算
- **THEN** `openAcpSession` 收到含真实 url 与 Authorization 头的 `mcpServers` 行；prompt 含「MCP 接线状态（本次 ACP 会话）」与已接入来源；`capabilityContext.mcpWiring` 写入 evidence 与 facts，prompt/evidence 均不含密钥

#### Scenario: 未知 harness 或缺桥诚实 unavailable
- **WHEN** 同一选中 MCP 能力在未知 harness 下构建计划，或 doubao 的桥探测返回 unavailable
- **THEN** 计划 `mode="unavailable"`、`rows=[]`、`resolved=[]`，对应项进入 `skipped` 且原因为 `unknown-harness` 或 `no-bridge-command`，prompt 写明「已接入：（无）」

### Requirement: 验收校准进入执行面聚焦上下文

`buildCapabilityContext` SHALL 接收 `verificationCalibrations`，把非空 `acceptanceGuide` 以「验收校准（验证体系已应用）」段落内联进聚焦 systemPrompt，并在 `mounted.calibrations` 记录 revisionId 与 guide；`openWorkHarnessSession` MUST 从 `task.card.verificationCalibrations` 传入，`doubao` 等经 `promptPrefix` 收到同一校准文本。无校准或非法条目时 MUST 不出现该校准段。

#### Scenario: 手机 command-succeeds 卡带校准后 prompt 实际消费且仍能结算
- **WHEN** 一张带 capability-set/1 快照、`acceptance:[{id:"normal-end",kind:"command-succeeds"}]` 与 `verificationCalibrations` 的手机式工作卡在 doubao 通道打开会话并 tick 结算
- **THEN** `systemPrompt` 与 `promptPrefix` 含 `[验收校准 <revisionId>] <acceptanceGuide>` 与「确定性验收项仍照常执行」；`capabilityContext.calibrations` 写入 evidence/facts，内核 `verificationCalibrations` 留痕照旧；确定性验收仍通过并 `committed`（无需 llm-judged kind）