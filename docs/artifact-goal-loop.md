# Artifact-driven Goal Loop — 产出物驱动的目标停机门禁

> Goal Loop 回答“目标什么时候算完成、下一轮做什么”。本模块把 **Artifact Ledger 的产出物**接入 Goal Loop：目标可以在契约里声明必须交付的产出物；产出物没达到要求状态或已过期，目标就不能停机完成；评审意见、缺文件、内容漂移会转成下一轮候选。

## 为什么需要它

- 旧 Goal Loop 的“完成”只看候选是否全部 `verified`（本地+CI 绿）。但很多目标真正的成果是人要看的架构图、规范、报告或证据包——测试绿不等于产出物达标。
- 只靠概率式多次生成不稳定：必须让**目标契约**声明产出物要求，让**机器门禁**检查状态、revision 与新鲜度，让**人**保留评审与发布权。
- 产出物发生变更后，旧审批自动失效；目标重新打开并进入下一轮修订，而不是凭旧结论结束。

## 契约：`goal-loop/1` 新增 `artifacts`

`goal-contract.artifacts` 为数组（缺省 `[]`），每项字段（未知字段会报 `GOAL_CONTRACT_INVALID`）：

| 字段 | 说明 |
|---|---|
| `id` | 必填，对应 Artifact Ledger `artifactId`（2-120 位，字母数字开头，允许 `._:-`，目标内不重复） |
| `title` / `description` | 产出物标题与说明，会进入提示词与缺口证据 |
| `kind` / `audience` | 可选，受 Artifact Ledger 枚举约束 |
| `path` | 相对仓库根的产出物文件；有 `path` 时 `drive` 可在本地验证绿后自动登记 |
| `requiredStatus` | `draft / in_review / approved / published`，默认 `published`；状态等级 `draft < in_review < approved < published` |
| `requireFresh` | 默认 `true`；`path` 产出物必须 `freshness=ok`（文件存在且与账本一致） |
| `minRevision` | 默认 `1`；当前 revision 低于要求视为缺口 |
| `sources` / `evidence` / `tags` | 登记时带入 Artifact 的元数据 |

```json
{
  "schema": "goal-loop/1",
  "goalId": "tide-architecture-blueprint",
  "candidates": [],
  "artifacts": [
    {
      "id": "tide-architecture-intro",
      "title": "Tide 产品架构图",
      "kind": "architecture",
      "path": "tide-architecture-intro.html",
      "requiredStatus": "published",
      "requireFresh": true
    }
  ]
}
```

## 门禁语义（`lib/goal-loop-artifacts.js`，`goal-loop-artifact-gate/1`）

纯函数 `evaluateArtifactGate({ requirements, artifacts, reviews, probeArtifact, checkedAt })` 逐项判定：

- **达标**：状态满足 `requiredStatus`（`published` 要求确为 `published`；`approved` 可接受已发布），revision 达到 `minRevision`，且 `requireFresh` 时新鲜度为 `ok`。
- **等待人工**（不生成候选、不消耗轮次）：
  - `awaiting_review`：`in_review` 等待评审决定；
  - `awaiting_publish`：`approved` 等待发布。
- **可执行缺口**（生成正常候选进入下一轮）：
  - `missing` 尚未登记；`archived` 已归档；
  - `changes_requested` / `rejected`（证据包含最新评审意见）；
  - `draft` / `status_below_required` / `revision_too_low`；
  - `missing_file` / `stale`（文件缺失或与账本不一致）。
- 缺口候选 id 形如 `artifact:<id>:<state>:r<revision>[:<reviewId>]`，带 `metadata.source=artifact_requirement`；不重复追加已存在的候选 id。
- 门禁输出汇总：`ok / declared / satisfied / waiting / actionable / unchecked / waitingReason / requirements / gaps`。
- Artifact store 不可用时返回 `unchecked` 失败态（fail-closed），绝不把未检查当达标。
- 机器**绝不自动 approve / publish**；评审与发布只能由人或带权限的 API 调用完成。

## 停机与下一动作

`decideNextAction` / `applyRoundEvent` 在声明了 `artifacts` 时：

1. 还有未验证候选 → 正常按分数开下一轮（artifact 等待评审不阻塞其他候选）。
2. 候选都已验证但门禁有可执行缺口 → `artifact_gaps`（`reason=artifacts_incomplete`），缺口候选可继续开轮。
3. 候选都已验证且只剩等待评审/发布 → `wait_artifacts`（`reason=awaiting_artifacts_review|awaiting_artifacts_publish`），`drive` 记录 `awaiting_artifacts` 后停止本轮推进。
4. 候选都已验证且门禁 `ok` → 才能 `complete`，`pauseReason=artifacts_verified`。
5. `ci_green` 时同样检查门禁：未达标不会把目标标为 `completed`。

## 自动登记与缺口回流

`registerGoalArtifactsFromRound({ goal, artifactStore, repoRoot, round, tenantId, actor, now })` 在 `driveGoal` 本地验证通过（进入 `local_green` 前）执行：

- 对声明了 `path` 的产出物读取真实文件：文本扩展名读取正文计算 revision 指纹，二进制记录 size/mtime；**文件不存在则失败**（`missingFiles`），不伪造登记。
- 新产出物登记为 `in_review`；内容变化自动 `revision + 1` 并提交评审；已发布且未变化的产出物保持 `published`，不降级。
- 任一文件缺失或登记报错：记录 `register_artifacts`（`ok=false`）与 `artifact_register_failed`，**不记录 `local_green`**，不进入 CI，不给假装绿灯。
- 登记成功后正常记录 `local_green` / `ci_green`；后续由门禁决定等待评审还是完成。
- 每轮开始与 `drive` 启动时 `refreshArtifactGaps`：有可执行缺口（缺文件、漂移、要求修改）就自动 `addGoalCandidates`（已完成目标会恢复 `active`），记录 `artifact_scan`；可执行缺口持续进入下一轮直到达标。

## 接入面

- **控制器 `lib/goal-loop-controller.js`**：`getGoalView / tickGoal / recordGoalEvent / declareGoal / resumeGoal / addGoalCandidates / listGoalSummaries` 接受 `artifactStore`、`artifactTenant`、`baseDir`；视图中带 `artifactGate`，摘要带 `declaredArtifacts`。
- **执行适配器 `lib/goal-loop-work-adapter.js`**：round prompt 注入产出物要求与“禁止伪造评审”；run-card `goalLoop.artifactRequirements` 带声明；`driveGoal({ artifactStore, artifactTenant })` 自动扫描缺口、自动登记、传递门禁。
- **CLI `facet goal`**：
  - `--artifact-tenant <id>` 指定租户；`drive` 与 `scan/show/status/tick/event/resume` 自动为声明 artifacts 的目标加载 Artifact Ledger store；
  - `scan --goal ...` 合并 Artifact 缺口候选，`--no-artifacts` 可关闭该扫描；
  - `status` 输出 `artifactGate` 摘要与逐项 requirements；
  - `drive` 输出 `artifactGate`，动作流包含 `artifact_scan / register_artifacts / awaiting_artifacts / artifact_register_failed`。
  - `drive --harness <doubao-acp>` 直连 ACP 执行器：drive 内同步执行声明的 work 任务并继续下一轮，不再停在 `waiting_work` 等外部 `facet work tick`；同一目标复用持久会话 `goal:<goalId>`（重试/重启续接），本地与 CI 验证仍由控制面独立执行，ACP 的 `committed` 不等于绿灯。`doubao-acp / claude-acp` 等 tide 车道名会映射到本地 catalog 名（`doubao / claude`）；设置 `FACET_WORK_ACP_SPEC` 时按 spec 的 harness 名精确匹配。
- **HTTP `facet/goal-routes.js`**：`registerGoalRoutes` 支持 `createArtifactStore / artifactTenant / baseDir`；`GET /api/goal/loops` 在有声明时按需计算 gate 摘要，`GET /api/goal/loops/:goalId` 返回完整 `artifactGate`。
- **观测看板 `facet/web/public/observability.html`**：Goal Loop 表格新增“产出物门禁”列，展示 `达标/声明 ✓`、待评审/发布数、缺口数、未检查数；说明文案更新为“证据候选 → 本地 round → CI → Artifact 门禁”。

## ACP 回合结束判定与中断恢复

ACP 的 `end_turn` 不等于任务成功，也不等于任务失败。Goal Loop 对每个 work 任务证据做失败分类（`work evidence.execution.failureClass`、任务字段 `failureClass / failureRetryable / failureReason`）：

| failureClass | 典型来源 | 是否消耗 `localAttempts` | 处理 |
|---|---|---|---|
| `quota_exhausted` | `stopReason` 含 quota/rate_limited/usage_limit/429，或 `end_turn` 文本命中额度提示（如“今日额度已用完，请稍后重试”） | 否 | `harness_blocked`，保持 round `local_converging` / goal `active`，保留同一 `goal:<goalId>` 会话等待后续跑 |
| `infra_failed` | timeout / max_tokens / overloaded / unavailable / worker_lost / 401/403/auth/MCP 错误 | 否（可重试的 infra） | 同上；不可重试的 auth 类停止自动续跑并如实等待 |
| `cancelled` | `stopReason=cancelled` | 否 | 记录 `harness_blocked`，`retryable=false`，不自动重试 |
| `agent_blocked` | ACP 明确收尾 `RESULT: blocked` + `REASON:` | 否 | 记录 `agent_blocked` 并暂停 goal（`pauseReason=agent_blocked`），等待人/上游处理 |
| `agent_incomplete` | ACP 明确收尾 `RESULT: incomplete` / `failed`，或 `refusal / safety / unknown` | 是 | 记录 `local_attempt_failed`，在预算内开下一次尝试 |
| `agent_failed` | 未声明或未分类的普通回合失败 | 是 | 记录 `local_attempt_failed` |

- **不重做已完成工作**：等待重试用新 work 任务 id `...-h<N>`（`execution.harnessRetries`）并复用同一持久会话 `goal:<goalId>`；prompt 提示上一轮是额度/限流/基础设施中断而非任务失败，要求基于已改动继续。
- **结构化收尾约定（辅助，不替代验证）**：round prompt 要求 ACP 在输出末尾写 `RESULT: done|blocked|incomplete|failed` 与可选 `REASON:`。该声明只用于区分“未完成/阻塞”与普通失败，完成与否仍由独立本地验证、CI 与 Artifact 门禁判定。
- **运行上下文持久化（`driveContext`）**：`drive --harness` 会把 `repo / harness / packsDir / space` 以及显式传入的 `--project / --node / --role / --local-command / --ci-command / --timeout-ms / --artifact-tenant` 写入打开 round 的 `round.execution.driveContext`。之后 `continue --goal <id>` 或 `--all` 省略 `--harness / --repo / --packs-dir` 等参数时自动复用该上下文（显式参数覆盖记录值），跨进程、跨目标恢复不同仓库/车道的执行环境；`--work-url / --work-backend` 等存储凭据参数不写入 goal 记录，由调用环境提供。
- **快速模式自动续跑**：`drive --auto-continue`（`--watch` 同义）在 `waiting_harness` 后按 `retryAfterMs` / cooldown 等待再 `drive`，直到完成、暂停、达到 `--harness-max-waits`（默认 8）或 `retryable=false`；返回 `autoContinue: { cycles, waits, exhausted, reason }` 并汇总所有周期动作。**它只在当前进程内有效**：进程退出或等待次数用尽后，goal 保持 `active + local_converging + harnessBlocked`，不会凭空自己醒来，需要下面的 continue 命令或常驻巡守/定时器触发。
- **显式续跑命令 `facet goal continue`**：把等待态变成可被命令/守护进程拉起的恢复入口（重试仍复用同一 `goal:<goalId>` 持久会话，不消耗 `localAttempts`）：
  - `facet goal continue --goal <id> [--harness doubao-acp]`：默认等冷却到点后尝试一次；未到点返回 `action: "not_due"`、`retryAt` 与 `remainingMs`，不会硬刷 ACP。`drive` 已记录 `driveContext` 时可省略 `--harness/--repo/--packs-dir`。同一 goal 通过 PG advisory lock（namespace 7101，key `goal-continue:<goalId>`）跨进程串行化：另一个进程（常驻巡守 / 定时巡检 / 手动命令）正在续跑时返回 `action: "busy"`、`reason: "goal_continue_locked"`，不会重复启动 ACP 回合。
  - `--wait`：等待当前冷却到点后尝试一次；`--force`：忽略冷却（也允许显式重试 `retryable=false` 的中断）立即尝试。
  - `--watch`：持续守护，额度/限流未恢复时按指数退避重试（起始 `retryAfterMs` / cooldown，上限 `--continue-backoff-max-ms`，默认 30 分钟；可用 `--continue-max-waits`、`--continue-max-duration-ms` 设上限），额度恢复后自动续跑直到完成/暂停/不可重试；进程退出后重新执行即继续。
  - `facet goal continue --all --watch [--space <space>] [--poll-ms N] [--watch-cycles N] [--progress]`：常驻巡检守护（无需外部循环）：按 `--poll-ms`（默认 60000）扫描所有 active 等待中的 goal，逐个从 `driveContext` 还原仓库/车道/flag 覆盖，到点（`retryAt` + 目标级指数退避，上限 `--continue-backoff-max-ms`）自动续跑；退避指数会参考已持久化的 `harnessRetries`，重启巡守后不会把长时间额度等待重置回最短冷却；`--progress` 每轮输出一行 JSON 日志，`--watch-cycles` / `--continue-max-duration-ms` 可限界（默认常驻直到进程被终止）。适合 launchd KeepAlive、tmux 或 nohup 常驻运行。
  - **单目标故障隔离与互斥**：`--all` / `--all --watch` 中单个目标续跑抛错（例如 ACP 接线不可用、work store 连接失败）会被隔离为 `action: "error"`（`error: { code, message }`）并按退避重试，不会拖垮其他目标或整个常驻巡守；`errors` 统计失败尝试次数，进度日志也带 `errors`。另一个进程正在续跑同一 goal 时该目标记为 `busy`（计入 `skipped`）跳过，等待下次巡检。
  - `facet goal continue --all --due-only [--space <space>]`：巡检所有 active 且在等待的 goal，只拉起已到 `retryAt` 的目标；幂等，适合放进 cron / launchd `StartInterval` / Tide 定时器（例如每 2 分钟一次），让原进程退出后仍能在额度恢复时被自动拉起。示例：
    - 常驻：`node facet/cli/facet.js goal continue --all --watch --space tide --poll-ms 60000 --progress`
    - 定时：`*/2 * * * * cd <repo> && node facet/cli/facet.js goal continue --all --due-only --space tide`
    - launchd：可仿照 `cloud.finddata.facet-capability-tick.plist` 用 `StartInterval=120` 调 `--due-only`，或用 `KeepAlive=true` 跑 `continue --all --watch`（都需带上 goal PG 与 work store 的环境变量）。
    - 本机安装器：`scripts/install-goal-continue-launchd.sh --install [--mode watch|interval] --space tide [--interval 120] [--poll-ms 60000] [--harness <lane>] [--repo <checkout>]`（支持 `--print` / `--uninstall`）。`watch` 默认以 KeepAlive 常驻 `continue --all --watch --progress`，`interval` 用 StartInterval 调 `--due-only`；日志在 `~/.finddata/logs/cloud.finddata.facet-goal-continue.log` 与 `.err.log`。
  - 输出带 `schema: "goal-continue/1"`、`continued`、`action`（`not_due / not_waiting / not_retryable / missing_context / busy / waiting_harness / completed / paused / exhausted`，`--all` 为 `continue_sweep` / `continue_watch`，单目标异常在巡守内为 `error`）与 `continue: { watched, waited, waitedMs, attempts, waits, exhausted?, reason? }`；轮询结果带 `errors`。
- **进程中断恢复**：`drive --harness` 自动执行遇到 `working/leased` 且租约过期的任务时调用 `workEngine.recoverStale(now)`，记录 `recover_stale_work` 并以 `infra_failed/retryable=true` 进入等待重试，而不是当作 agent 失败消耗预算。
- **可调项**：`--harness-cooldown-ms`、`--harness-max-waits`、`--harness-retry-max-attempts`、`--harness-retry-base-ms`、`--harness-retry-max-delay-ms`，或 env `FACET_GOAL_HARNESS_COOLDOWN_MS / MAX_WAITS / RETRY_MAX_ATTEMPTS / RETRY_BASE_MS / RETRY_MAX_DELAY_MS`。
- **测试**：`test/facet-harness-failure-classes.test.mjs` 覆盖分类矩阵、额度文本、`RESULT/REASON` 解析与执行器；`scripts/install-goal-continue-launchd.sh` 已用 `--print` + `plutil -lint` + `--install` 实测（本机 `cloud.finddata.facet-goal-continue` 常驻巡检首轮输出 `continue_watch_tick`）；`test/facet-goal-loop-drive-pg.test.mjs` 覆盖 quota 等待续跑、blocked/incomplete、stale 租约恢复、spawned CLI `--auto-continue`，以及 `continue` 的 `not_due → --force`（省略 `--harness/--repo/--packs-dir` 从 `driveContext` 恢复）、`--watch` 连续多次额度失败后自动恢复、`--all --due-only` 进程退出后巡检续跑、`--all --watch` 常驻巡守（逐轮退避 + `--progress`）、PG advisory lock 冲突返回 `busy` 不启动 ACP、巡守单目标异常隔离为 `error` 并继续轮询端到端。

## 共享新鲜度探测

`lib/artifact-freshness.js` 抽出 `probeArtifactPath(filePath, { baseDir })`，供 `facet/artifact-routes.js` 与 `lib/goal-loop-artifacts.js` 共用；保持 Artifact 纯核心不依赖文件系统。

## 测试与真实验证

```bash
node --test lib/goal-loop.test.mjs lib/goal-loop-scanner.test.mjs lib/goal-loop-artifacts.test.mjs \
  facet/goal-routes.test.mjs lib/artifact-ledger.test.mjs facet/artifact-routes.test.mjs \
  facet/cli/artifact-commands.test.mjs test/artifact-goal-loop-drive-pg.test.mjs \
  test/facet-goal-loop-drive-pg.test.mjs test/facet-harness-failure-classes.test.mjs
```

覆盖：

- `lib/goal-loop-artifacts.test.mjs`：契约校验、missing/in_review/approved/published/changes_requested/stale/missing_file 门禁、缺口候选、停机语义（`artifact_gaps` / `wait_artifacts` / `artifacts_verified`）、自动登记 revision 推进与保留已发布态。
- `test/artifact-goal-loop-drive-pg.test.mjs`（真实 PG 临时库 + 内存 Artifact Ledger + fake work session）：
  1. round 本地/CI 绿但产出物 `in_review` → 目标保持 `active` 并 `awaiting_artifacts`；人工 approve+publish 后再 `drive` 才 `completed`（`artifacts_verified`），不重开轮次；
  2. 对已发布产出物 `request_change` → `artifact_scan` 生成缺口候选并重开 round 2，自动登记 revision 2 为 `in_review`（等待新评审，不自动通过）；
  3. 缺失声明文件 → `artifact_register_failed`，不记录 `local_green`、不完成、不伪造 Artifact；
  4. 真实 PG Artifact Ledger + spawned `facet goal status/scan/add-candidate/tick/event`：`ci_green` 遵守未达标门禁，发布后 `tick` 才 `complete`。