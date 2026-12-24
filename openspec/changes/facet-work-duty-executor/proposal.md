---
stories: ["us-facet-work-runtime"]
---

# Proposal: facet-work-duty-executor — `facet work` 内建 pack+role 值守执行器

## Why

- `facet work` 已上架（`facet-work-runtime`），`steward-duty-workflow` 已能只读跑完一轮值守；但触发与执行仍靠外部 cron 调 `scripts/steward-duty-run.mjs`（内部 `spawnSync facet chat --pack ... --agent ...`）。`facet work` 内置的 `createSessionHarnessExecutor` 只认 `input.prompt`，不认 duty/pack+role，值守职责没有真正固化进 FACET 任务执行面。
- 用户要求主理人团队能以 pack/工作流独立承接当前定时任务职责，不再由外部定时会话的 prompt 驱动。需要把「值守卡 → 采集 → 按能力选岗 → pack+role ACP 会话 → 契约校验 → 报告落盘」做成 `facet work` 的内建 harness 执行器，并把 `steward-duty-run.mjs` 与执行器收敛到同一份实现，避免两套 prompt/契约漂移。

## What Changes

1. **共享一轮值守实现** `lib/steward-duty-workflow.js`：抽出 `runStewardDutyRound(...)`，统一负责采集（tide-watch 遥测/blocker scan/收件箱，或 fixture）、`planDutyRun` 按能力选岗、构造 duty prompt、解析并校验 JSON 契约、写 `steward-duty-report/1` 报告；`scripts/steward-duty-run.mjs` 与 work 执行器都只调用它，不复制逻辑。
2. **`facet work` 值守执行器** `facet/cli/work-duty-executor.mjs`：注册为 `requires.kinds=["harness"]` + `requires.capabilities=["steward-duty"]` 的 harness 执行器；读取 `card.input.duty`（`tide-watch|tide-diagnose`，可带 `pack`/`harness`/`fixture`），经共享 round 用真实 ACP 会话执行。成功只认「会话正常结束 + 报告契约通过」：`healthy`/`issue` 都算执行成功（issue 在证据里记 `verdict.status="issue"` 与 escalate），`unknown`、契约破坏、会话错误一律失败。
3. **pack+role 会话上下文** `facet/cli/work-session.mjs`：`openWorkHarnessSession` 支持 pack/agent 选项，复用 `facet chat` 同一套 pack 解析、persona（`_meta.systemPrompt.append`）与 `mcpServers` 行（含平台义务 MCP 门），不另写 prompt/mcp 组装。
4. **CLI 接线与测试** `facet/cli/work-commands.mjs` 注册值守执行器；新增 `test/facet-work-duty-executor.test.mjs`，扩展 `test/steward-duty-workflow.test.mjs` 与 `facet/cli/work-commands.test.mjs`（假 ACP agent / 注入 fixture，不连真网络）。

## 判据（负例自证）

- `input.duty` 缺失或未知 duty → 在打开 ACP 会话前失败，不产生空转会话。
- 无合规岗位（planner+strategist 均不可用）→ 失败且错误码为 `NO_ELIGIBLE_ROLE`，不回落默认岗位。
- ACP 返回非 JSON / 契约缺字段 / `status=unknown` → 任务失败，证据 `validated:false`，绝不记 success。
- `status=issue` 且契约通过 → 任务成功（执行成立），证据含 `verdict.status="issue"`、`reportPath`、`assignee.id`。
- 假 ACP agent 必须能断言 `session/new` 收到了 pack 的 persona 与 mcpServers；不带 pack 的普通 harness 卡行为保持不变。

## Stories

- `us-facet-work-runtime`：FACET 本地任务执行面——`facet work` 声明、定时、经 ACP harness 真执行；本 change 让 `facet work` 内建主理人团队 pack+role 值守执行器，值守卡可由 `facet work` 自驱执行。

## 不做

- 不改 `watch.act` 写操作授权边界（另立 `steward-watch-act`）。
- 不自动停外部 cron；外部定时任务的替换在验证通过后按交接执行。
- 不重建 Tide slot-worker；本执行器只服务 `facet work` 卡。