# Tide 监控、评测与 mode 生命周期

本体系是所有 development mode 共享的平台能力，不是新增的 mode。核心原则：

1. **证据优先**：记录（sprint/workstream JSON）仍是事实源，事件账本记录状态迁移；看板/API 只是投影。
2. **严格有效完成**：只有 `integrated`/`landed` 包 **且** 绑定精确集成 SHA（`integration.head`）的批次 CI 为 `passed` 才计入有效完成。`no_changes`、`canceled`、无 CI 的 integrated 都不算成功。
3. **样本不足不自作主张**：路由器和基准报告只给证据与风险，不凭少样本自动改默认 mode 或宣布优势。
4. **模式冻结 + 显式迁移**：workstream 创建时冻结完整 mode 快照（含解析后的 governance）。manifest 修改升版本，已有 workstream 通过 `mode doctor --apply` 或看板按钮显式迁移，并保留工作流级容量等覆盖。

## 组件

| 文件 | 职责 |
| --- | --- |
| `lib/tide-telemetry.js` | append-only JSONL 事件账本 `tide-event/1`。默认 `~/.facet/dispatch/telemetry/tide-events.jsonl`，可用 `TIDE_TELEMETRY_FILE`/`TIDE_DISPATCH_DIR` 覆盖；自动脱敏 token/password 字段。 |
| `lib/tide-run-events.js` | 把 sprint 记录的写入差异投影为事件（planned/status/stage/gate/retry/recovery/CI/integration/land/release/human intervention）。 |
| `lib/tide-task-profile.js` | `tide-task-profile/1` 任务画像及确定性推断（不存提示词原文，只存 1–5 特征）。 |
| `lib/tide-evaluation.js` | `tide-eval-result/1` 单 run 评测与 `tide-eval-scorecards/1` mode × 任务类记分卡。 |
| `lib/tide-monitoring.js` | 健康投影、告警、run timeline、自动摘要。 |
| `lib/tide-mode-lifecycle.js` | mode 评测配置加载、合同检查、快照漂移检查与显式迁移。 |
| `lib/tide-mode-router.js` | 任务画像 + mode 能力声明 + 历史统计的确定性 mode 推荐。 |
| `lib/tide-mode-benchmark.js` | 跨 mode/基线基准计划与配对报告（任务匹配、预注册样本量）。 |

`saveSprintRecord` 是事件投影的唯一埋点：每次持久化都会对比上一版记录并追加事件，因此 supervisor、CLI 和 HTTP 进程都能共享同一账本，不需要在调度器里到处插 emit。

## 事件类型（摘录）

- `tide.run.planned` / `tide.run.status` / `tide.run.finished`
- `tide.packet.planned` / `tide.packet.status` / `tide.packet.stage` / `tide.packet.gate`
- `tide.packet.retry` / `tide.packet.recovery` / `tide.packet.cancel` / `tide.packet.ownership`
- `tide.human.intervention`
- `tide.integration.merged` / `tide.integration.conflict` / `tide.integration.landed`
- `tide.ci.started` / `tide.ci.finished`
- `tide.release.approved`
- `tide.workstream.created|updated|paused|resumed|archived` / `tide.workstream.mode_migrated`

事件 payload 包含 `runId`、`workstreamId`、`mode`、`modeVersion`、`snapshotDigest`（可用时），便于按 run/工作流/模式聚合。

## 指标定义

- **严格有效完成率**：`verifiedSuccess / packets.total`，附 Wilson 95% 置信区间。
- **落地成功率**：`landedSuccess / packets.total`（需已落地 main 且批次 CI 通过）。
- **首过率**：无 retry/recovery 的严格有效完成 / 总包数。
- **人工介入**：手工 retry + 人工 gate approval（judge/auto 不算）+ 人工 recovery + 人工 cancel。
- **冲突**：integration `lastLandError` 或 `tide.integration.conflict` 事件。
- **取消/无变更**：分别记为 `aborted` / `no_change`，都不进入成功分子。
- **成本**：packet `usage` 汇总（兼容 `totalTokens` 与 `inputTokens+outputTokens` / `tokensIn+tokensOut`）；`facet chat --json` 在宿主返回 usage 时原样输出 `usage`；没有 usage 时显式为 `null`，不伪造成 0。
- **耗时**：run 创建到结束（或最近更新）。

旧历史 run 没有 `ciRuns` 记录时严格有效完成率为 0 是预期行为——这暴露了“集成后没有统一批次 CI 证据”的债务，不会用旧 `no_changes` 口径掩盖。

## 告警

`buildTideHealth` 输出 `tide-health/1`，当前规则：

- `RUN_STALLED`：运行中 run 超过 15 分钟没有更新或心跳（看 `heartbeatAt`/`updatedAt`/`createdAt` 最大值；长回合与额度续跑期间 CLI 每 15 秒刷一次心跳）。
- `ACP_INIT_TIMEOUT`：最近 24h 事件中出现 ACP 初始化失败/超时。
- `INTEGRATED_WITHOUT_CI`：存在已集成包但没有绑定当前集成 SHA 的通过 CI（聚合告警）。
- `INTEGRATION_CONFLICT`：落地 main 冲突（聚合告警）。
- `MODE_SNAPSHOT_DRIFT`：workstream 冻结快照与当前 manifest 不一致（聚合告警）。
- `LOW_VERIFIED_COMPLETION` / `HIGH_CONFLICT_RATE`：mode 样本足够且严格完成率 < 50% 或冲突率 ≥ 50%。
- `DISPATCH_TASK_STALLED`：FACET 派发内核 `task_ledger` 中存在活跃任务超过 30 分钟无心跳/更新，或 lease 已过期（`health.dispatch` / 顶层 `dispatch` 同时给出 statusCounts、active、stalled、recentErrors 与 task_events 类型计数）。
- `DISPATCH_NODE_OFFLINE`：FACET 共享节点注册表（`facet work nodes` / `work_nodes`）中离线或失联节点仍持有活跃/已分配任务（`dispatch.offlineNodesWithWork`）；未注册节点仅展示，不产生离线告警。

FACET 派发健康投影：监控直接读取 FACET 派发内核使用的 `task_ledger`/`task_events`（`lib/tide-dispatch-health.js`），不另建第二套派发状态；数据库不可用时返回 `dispatch.available=false`，不阻塞其他监控项。多节点维度复用共享 `work_nodes` 注册表（`lib/facet-work-nodes.js`，与节点派发路由同一读取实现），按 `lease_owner`/`assign_to` 把台账任务归到节点，输出 `nodes`（状态/harness/能力/项目/心跳/任务状态分布/active/assigned/stalled）与 `nodesOnline`/`nodesOffline`，`/api/tide/monitor`、`facet mode monitor` 与 `/sprint` 面板同源。

告警生命周期：`facet mode monitor --ack-alert <id> [--hours 24] [--note ...]` 把某条告警标记为已确认（优先写入共享 PostgreSQL 表 `tide_alert_acks`，多机共享；共享库不可用时回退本机 `~/.facet/dispatch/telemetry/alert-acks.json`，首次为空表时自动导入旧 JSON 一次；到期自动失效），已确认告警仍在列表中并带 `acknowledged:true`，但不计入健康状态和未确认数；`--unack-alert <id>` 取消，`--list-acks` 查看。

## 可视化与 CLI

HTTP（同源读）：

- `GET /api/tide/monitor`（别名 `/api/tide/eval`）：health + scorecards + drift + recent events。
- `GET /api/tide/eval/run?runId=...`：单 run 评测、摘要、timeline、最新 CI。
- `GET /api/tide/modes/scorecards`：mode × 任务类记分卡与 mode 评测配置/合同告警。
- `GET /api/tide/modes/route?goal=...&strategy=balanced`：任务画像路由推荐；可传 `profile=<json>`。
- `GET /api/tide/modes/benchmark?plan=plan.json`：按计划评估已打标 run（计划已落盘时可省略 `plan` 取最新）；合并 mode 历史记录与 baseline 臂记录（`~/.facet/benchmarks/<id>/records`）统一评测。
- `GET /api/tide/modes/benchmarks`：已落盘基准计划目录（`~/.facet/benchmarks/plans/*.json`），每条包含实时样本进度、对照结论、失败案例数与报告导出地址。
- `POST /api/tide/monitor/ack`：`{action:"ack"|"unack", id, hours?, note?}` 确认/取消确认告警（同源 + 登录校验），写入共享 `tide_alert_acks`（不可用时回退 `alert-acks.json`），与 CLI `--ack-alert/--unack-alert` 同一存储；响应与 CLI 均带 `backend`（`postgres`/`file`）。
- `POST /api/tide/monitor/notify`：`{hours?:6, force?:false}` 提交当前未确认告警给现有通知 Ability（`lib/notify-mcp-tool.js` 的 `handleNotify`，事件 `custom` + `customType=tide.monitor.alert`，沿用共享 `lib/notification-router.js` 的 `monitor-alerts` 预设路由到 inbox/email/webhook/im/zhiyu 等已启用 provider；同源 + 登录校验）。Tide 不直接决定渠道；共享 `tide_alert_notifications` 记录指纹与投递结果，相同告警 6h 内去重，失败下次重试；返回 `ability/presetId/sent/skipped/failed/results/backend/availability`。
- `POST /api/tide/workstreams/action`：`{id, action:"mode-migrate", apply:true}` 显式迁移快照。

`/sprint` 看板的「监控与评测」面板展示健康/告警（未确认告警可一键确认 24h，已确认可取消确认，并可点击“发送未确认告警通知”提交给通知 Ability（monitor-alerts 预设））、派发台账与多节点表（节点状态/harness/能力/项目/活跃与已分配任务/最近心跳/活跃派发任务）、严格记分卡、快照漂移，并可直接点击迁移；紧邻新增「跨模式基准评测」面板，列出已落盘计划的样本进度与对照结论，可一键导出完整报告 JSON。

CLI：

```bash
facet mode scorecards [--out file]
facet mode monitor [--notify] [--notify-hours 6] [--force-notify] [--out file]
facet mode doctor [--id ws] [--apply --all]
facet mode route --goal "..." [--profile profile.json] [--strategy balanced]
facet mode benchmark plan --id <id> --tasks tasks.json [--arms single-agent-direct,fast-sprint] [--samples 3] [--out plan.json]  # 同时自动落盘到 ~/.facet/benchmarks/plans/<id>.json
facet mode benchmark run --plan plan.json [--task id] [--arm single-agent-direct] [--sample 1] [--concurrency 4] [--dry-run]  # 批量基线行按有界并发执行，单行失败隔离、结果保持输入顺序
facet mode benchmark tag --plan plan.json --run <runId> --task <taskId> --arm <arm> [--sample 1] [--packet pkt-001]
facet mode benchmark report --plan plan.json [--bench-dir dir] [--out report.json]  # 同时自动落盘报告快照 ~/.facet/benchmarks/reports/<id>.json
```

## 跨 mode 基准协议

1. 用同一批任务（`tasks.json`，每个任务有 goal/profile/acceptance）。
2. 固定相同模型、harness、预算与验收口径。
3. `arms` 至少包含一个单智能体基线（`single-agent-direct` 或 `single-agent-plan-first`）以及候选 Tide mode。
4. 每个 `{task, arm}` 预注册 `requiredSamples`（默认 3）。
5. 执行时把 run 记录打标：`benchmark: {benchmarkId, taskId, arm, sample, packetId?}`；同一 run 多包时用 `benchmarks[]` 累积多个打标，`--packet` 指定评测的 packet（单包 run 自动取唯一包，多包 run 未给 `--packet` 会拒绝打标），报告只评测被打标的 packet。计划文件必须含非空 `rows`，`run/report/tag` 统一校验并报 `BENCHMARK_PLAN_INVALID`。
6. 执行：单智能体 baseline 用 `mode benchmark run`——在任务仓库的独立 detached worktree 里起真实 `facet chat --mode solo` 会话，改动提交后运行任务 `verifyCommand`，结果存入 `~/.facet/benchmarks/<planId>/`（或 `--bench-dir` / `TIDE_BENCHMARK_DIR`）；Tide 臂用真实 `facet sprint run` 产出记录后 `mode benchmark tag` 打标。基线和 Tide 记录都必须有绑定集成 SHA 的通过验证与可用验收命令。
7. `mode benchmark report` 只在所有 cell 达标时允许下结论；输出按任务配对的 wins/ties/losses、失败案例和置信区间，禁止只看均分。缺 baseline 时状态为 `missing_baseline`、`conclusionAllowed=false`。

## Mode 合同与调整

- `modes/<id>/evaluation.json` 声明 `taskClasses` 适配度、SLO、优势与已知失败模式；router 读取它做确定性排序。
- `validateModeContract` 检查 governance 存在、preflight 的 blueprint story/acceptance 要求、per-item 约束与 `autoLand` 警告。
- 业务仓库没有 `modes/` 时，mode 解析自动回退到 runtime 自带内置 modes；sprint 创建 worktree 时若业务仓缺 `objects/registry/index.json` 会从 runtime 复制内置 `objects/templates`/`objects/registry` 并加入该 worktree 的 `.git/info/exclude`，不再要求业务仓携带内置模板；worktree 同时忽略 `.facet-chat-session.json` / `.facet-acp-sessions.json`，避免会话噪音进入 packet 提交。
- 8 个内置 mode 的 `governance.params.preflight` 已统一为 `requireBlueprintStory: true` / `requireAcceptance: true`（版本 `1.2.0`，`fast-sprint` 原本已满足）。
- 当前 `spec-driven` 对 `spec-contract` 任务适配度最高（0.95），适合 `ability-training` 这类规格/证据链任务；但历史严格 CI 样本仍少，不凭主观提升为全局默认。默认切换需通过基准达标与显式配置变更。
- 自动批次验证：`facet sprint loop` 在集成本地有新增 integrated 包且当前集成 SHA 没有 CI 回执时，会自动运行 `provider=local` 的批次验证并写 `tide-ci-run/1`（可用 `--no-auto-verify` 关闭；`release.mode=none` 的探索类 mode 跳过）。本地回执用于统一验与评测证据；**落地 main 仍必须显式 release 且使用 governance 允许的 CI provider（如 `github-actions`）**。

## 多节点租约回收

`/sprint` 监控面板的多节点表提供“回收过期节点租约”按钮，调用 `POST /api/facet/tide-dispatch/reclaim`（同源+登录校验）；按共享台账扫描离线节点超过租约的活跃任务并退回 `offered`，返回 `scanned`/`count`/`reclaimed`/`leaseMs`，完成后自动刷新监控。

## 告警通知与批量基准

- 告警通知：`facet mode monitor --notify` 把未确认告警事件提交给现有通知 Ability `handleNotify`（共享路由预设 `monitor-alerts`，由通知 Ability 决定 inbox/email/webhook/im/zhiyu 等 provider 与可用性（IM 经 fd-bot binding，智语经 `/api/zhiyu/comm/rooms/:id/messages` 房间投影），Tide 不硬编码渠道）；相同告警指纹在 `--notify-hours`（默认 6h）窗口内去重，投递失败保留失败记录并在下次重试；共享表 `tide_alert_notifications` 记录去重/回执，共享库不可用时回退本机 `~/.facet/dispatch/telemetry/alert-notifications.json`。
- 批量基准：`facet mode benchmark run --concurrency N` 对选中的 baseline 行使用有界并发执行（上限 16，默认 4）；启动前一次性校验所有行为 baseline 臂，单行异常写入该行 error 结果而不中断整批，结果顺序与计划行顺序一致。
