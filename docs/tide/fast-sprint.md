# Tide Fast Sprint（facet sprint，facet-sprint/1）

2026-12-27 新增。目标是给项目一个「快速迭代模式」：从实时缺口拆工作包，每个工作包一个独立 git worktree + 一个持久 `doubao-acp` 会话，最多 18 路并发；全部产出先落到各自分支，再通过一个串行集成工作树验收合并。

## 不依赖历史台账

`sprint plan` 调用 `lib/goal-loop-scanner.js` 的实时扫描（`facet goal scan` 同一来源）：

- 扫描哪些来源由开发模式插件声明；内置 `modes/fast-sprint` 同时扫描 `product-blueprints/*.yaml` 的非 verified ready 故事与 `openspec/changes/<id>/` 未勾选任务缺口（无需再传 `--include-changes`），不读取 Tide PG 的历史 `changes` / `task_ledger`；
- 默认按 `planning.groupBy`（fast-sprint 为 `blueprint`）轮转取前 N 个（避免 18 个会话都挤在同一个蓝图上）；fast-sprint 默认 `capacity=18`、`limit=200`，旧的无模式回退仍为 `limit=capacity=18`；
- 仓库存在 `modes/fast-sprint/mode.json` 时，`sprint plan/loop` 默认加载 fast-sprint 模式；`--mode <id>` 指定其它模式，`--mode none` 关闭模式注入回退旧行为。

## 命令

```bash
# 1. 实时盘点 + 生成 sprint（~/.facet/sprint/<id>.json；有 modes/fast-sprint 时默认加载）
node facet/cli/facet.js sprint plan --repo . --mode fast-sprint --limit 18 --capacity 18 [--name "批次名"]

# 2a. 单批次：18 路并发，每包独立 worktree + 持久 doubao ACP 会话
node facet/cli/facet.js sprint run --id <sprintId> --harness doubao-acp --capacity 18

# 2b. 全速模式：实时扫 200 个缺口包，18 槽空一个立刻补一个，完成即自动串行合入集成分支，并可自动落 main
node facet/cli/facet.js sprint loop --repo . --mode fast-sprint --limit 200 --capacity 18 --harness doubao-acp --auto-land --land-remote gitee

# 3. 看每个包的状态 / 会话 / 分支 / 改动
node facet/cli/facet.js sprint status --id <sprintId>
node facet/cli/facet.js sprint show --id <sprintId>

# 4. 串行合并到 sprint/<id>/integration，并跑验收命令（失败回滚该包合并）
node facet/cli/facet.js sprint integrate --id <sprintId> --verify-command 'node --test test/<file>.test.mjs'

# 5. 把集成分支自动落 main（fetch 远端 main → 必要时合并 → push gitee main）
node facet/cli/facet.js sprint land --id <sprintId> --remote gitee

# 6. 回收已集成/blocked/no_changes 的包 worktree（分支保留）
node facet/cli/facet.js sprint cleanup --id <sprintId>
# 全局清扫历史批次终态 worktree（跳过含活跃包/运行中批次）
node facet/cli/facet.js sprint cleanup --all-sprints

# 7. 开发模式插件：列表 / 查看 / 校验 / 切换 active
node facet/cli/facet.js mode list --repo .
node facet/cli/facet.js mode show --id fast-sprint --repo .
node facet/cli/facet.js mode validate --repo .
node facet/cli/facet.js mode recommend --goal "做领域建模和限界上下文" --repo .   # 按目标给 AI/客户排序建议
node facet/cli/facet.js mode use fast-sprint --repo .   # 校验后写 ~/.facet/dispatch/dev-mode；none 关闭
```

调试/重跑：

- `facet sprint run/loop` 的 worktree 在槽位启动前**按需异步创建**（本仓 2.6 万文件，`git worktree add` 改为异步并限制小窗口并发 `FACET_SPRINT_WORKTREE_CONCURRENCY`，默认 `min(capacity, 6)`，避免 18 个并发 checkout 抢锁/超时；200 个排队的包也不预先建树）；
- `sprint loop` = 实时扫描排最多 200 个包 + 18 槽队列持续补位 + `--auto-integrate` 默认开启；单包完成立即进集成分支做 `git diff --check` / 可选 `--verify-command`，失败自动回滚该包合并；
- **磁盘保护（2026-12-27 特别处理；2026-12-28 自愈增强；2026-12-29 非阻塞清理）**：每个包只是一个 worktree（~240MB）。集成/blocked/no_changes 后自动回收该包 worktree（保留分支和 commit，`worktreeRemovedAt` 记账）；每次建新 worktree 前检查可用磁盘，低于 `FACET_SPRINT_MIN_FREE_MB`（默认 3000MB）时先立即回收终态/失败干净/孤儿 worktree（`reclaimDiskNow`），有在跑会话时轮询可用空间（默认上限 1h）并在回收后继续派发；无活跃可等仍不足才进入 `paused_low_disk` 保留 `queued` 不误标失败。启动清理仅在磁盘低于阈值时等待，磁盘健康时立即派发、清理在后台串行进行；每个 worktree 删除受 `FACET_SPRINT_WORKTREE_CLEANUP_TIMEOUT_MS`（默认 300000ms）约束，超时会终止子进程、记录 `worktreeCleanupTimedOutAt` 并留待下次回收，不阻塞调度；终态/孤儿 worktree 按 `FACET_SPRINT_WORKTREE_CLEANUP_CONCURRENCY`（默认 4）并发回收，避免集成完成后清理队列追不上产生速度；run 结果带 `cleanup` 统计（`pending/scheduled/started/completed/failed/timedOut`），且每次清理调度/完成时同步写回 sprint 记录，`sprint.heartbeat` 的 `cleanup` 与 `record.cleanup` 实时可见。工作包 worktree 仍按需惰性创建，但 `git worktree add` 改为异步执行并允许小窗口并发（`FACET_SPRINT_WORKTREE_CONCURRENCY`，默认 `min(capacity, 6)`），避免 18 个槽位全部排在一棵 2.6 万文件 worktree 的串行 checkout 后面；事件循环在 checkout 期间继续处理已运行会话与集成。supervisor 在低磁盘时先跑 `facet sprint cleanup --all-sprints` 全局回收历史/当前终态 worktree 再判是否暂停（旧 release 不支持该 flag 时回退 `cleanup --id <latest>`）；手工兜底可用 `facet sprint cleanup --id <id>` 或 `--all-sprints`（跳过 `queued/running/awaiting_integration` 或 `status=running` 的活跃批次）；
- **若 `running` 明显低于 18 的排障顺序**：①看 `df -h /System/Volumes/Data` 与 `sprint.heartbeat.freeMb`，低于阈值先看 `cleanup.pending/timedOut/failed` 与 `facet sprint cleanup --all-sprints`；②看 `sprint.heartbeat.record.byStatus` 与 `cleanup` 判断是清理积压还是 worktree 准备慢；③确认当前 runner 启动的 release 是否包含最新 worktree 并发/清理代码（`ps` 看 `facet sprint loop` 路径；老 runner 不热替换，需等本轮结束或确认后重启）；④最后看 `/tmp/tide-sprint-loop.log` 中 `git worktree add`/磁盘错误。不要手改 sprint JSON 或删除 running/queued 包 worktree。
- **系统级 ACP 故障熔断 + Doubao CLI 本地存储自动修剪（2026-12-28）**：Doubao CLI 账号本地存储 `db_storage.json` 有 4MiB 上限，sprint 大量短会话的 `acp:session/choices/conversation` 键会把文件写满，导致所有 `session/new` 报 `ACP "invalid argument"` / MCP 等待超时；旧逻辑会把整队列逐包烧成 `failed`。现在：①`facet/cli/doubao-storage.mjs` 在 loop 启动 / supervisor 拉起 loop / 熔断时，若 `db_storage.json` ≥ 3MiB（`FACET_DOUBAO_STORAGE_PRUNE_MIN_BYTES`）就备份 `.prune-bak` 并原子修剪未被任何活跃 sprint worktree（`.facet-acp-sessions.json`）引用的 `acp:session:*`、`acp:choices:*`、`acp:conversation:*`、`acp:failed*` 键；②`ACP "invalid argument"` 立即按系统级失败处理，不走 3 次退避；MCP 就绪超时等系统级错误在重试耗尽/熔断后也不标 `failed`，而是重置回 `queued` 并清理干净 worktree 的会话映射；③窗口内（默认 180s）出现 ≥3 次（`FACET_SPRINT_SYSTEMIC_FAILURE_THRESHOLD`）即打开熔断，停止派发、立即尝试修剪存储、sprint 置 `paused_systemic_acp`，supervisor 60s 冷却后复用同一 sprint 重试；队列不再被系统性故障烧掉；
- **瞬态失败重试（2026-12-27）**：18 路同时冷启动偶发 `MCP servers did not become ready in time` 等 ACP 瞬态错误，不再直接 `failed`，默认退避重试 3 次（`FACET_SPRINT_TRANSIENT_RETRIES` / `FACET_SPRINT_RETRY_DELAY_MS`），有 session 时同会话发「继续」；
- **崩溃恢复（2026-12-27）**：`facet sprint run/loop` 自带单实例锁 `workbenches/../runner.lock`；上一 runner 崩溃/被杀后遗留的 `running` 包在下次启动时转为 `interrupted`，保留 worktree 和 sessionId，用「继续」续跑；超时也落 `interrupted` 而不是 `failed`；
- **自动落 main（2026-12-27 修复；2026-12-28 落地失败恢复）**：`--auto-integrate --auto-land` 下每包合入集成分支后先以显式 refspec `+refs/heads/main:refs/remotes/<remote>/main` fetch 远端 main（避免共享仓陈旧本地分支 `refs/heads/gitee/main` 遮蔽），在独立工作树 `workbenches/landing` 基于最新远端 main 合并集成分支再 `push --no-verify <remote> HEAD:refs/heads/main`；main 被并发推进时自动重新 fetch + merge + push（最多 4 次），成功记录 `integration.landedSha/landedAt/landedRemote` 并给本次已集成的包写 `packet.landedAt/landedSha`；失败/冲突记录在 `integration.lastLandError` 不丢集成分支，且未落地的 `integrated` 包不再被当作已落地：sprint 状态保持 `partially_integrated`，下一批规划自动释放这些候选（`prior.landFailed` 注入重做提示，基于当前 main 重新完成）；也可用 `facet sprint land --id <id>` 单独重试；
- **基于最新集成分支建树 + 冲突自动重试（2026-12-27）**：新包工作树优先以当前集成分支 head 为 base（减少 18 路从同一旧基线分叉后的冲突）；`auto-integrate` 合入出现 `merge_conflict` 时默认重新排到队首、从最新集成分支另建 `<branch>-c<n>`/工作树重跑 1 次（`FACET_SPRINT_CONFLICT_RETRIES`，旧分支/错误记入 `conflictHistory`，旧工作树异步回收）；`loop` 启动时也会重试已有 `merge_conflict` 包；重试仍冲突才保留 `merge_conflict`；后续批次仍会按候选有界自动重入（见下），或 `--force --only <pkt>` 手工重跑；
- 上一轮卡死恢复：`facet sprint recover --id <sprintId>` 把结算失败但 worktree 里有改动的包补提交为待集成分支，不重开会话；
- 默认只跑 `queued` / `interrupted`；`--only pkt-001,pkt-002` 或 `--force` 可重跑 `blocked` / `failed` / `no_changes`，也可重跑 `merge_conflict` / `verify_failed`（在最新集成分支上开新分支 `<branch>-r<n>` 和新 worktree，`retryHistory` 记旧分支/错误，`manualRetries` 累加，旧 worktree 回收）；
- **批次去重与自动续批（2026-12-28；落地证明与收口包增强）**：`sprint plan` 默认跳过同一 sprint 库中已被其他记录覆盖的候选（`queued/running/awaiting_integration/integrated/no_changes/blocked/needs_attention`，以及终态失败的 `failed` 候选），去重按 `record.repoRoot` 隔离；`interrupted` 不跳过（下一批用新工作树重跑同一缺口）；`merge_conflict` / `verify_failed` 也允许在后续批次新鲜重跑，但按候选累计失败次数有界（默认最多重入 2 次，`FACET_SPRINT_ATTENTION_REPLAN_RETRIES` 可调，达到上限后停止自动重入等人工处理）；`failed` 按失败原因分类记录 `failureKind`（`infra` 基础设施/依赖/git 锁/工作树/磁盘，`systemic` ACP/MCP 运行时，`transient` 网络/限流/瞬时，`candidate` 候选自身或未识别），可重试类由后续规划自动释放，最多自动重试 `FACET_SPRINT_FAILED_REPLAN_RETRIES` 次（默认 2；超过后不再自动重入），`candidate`/未知保持终态跳过；`--include-planned` 可显式绕过；`--retry-failed` 只额外释放历史 `failed` 候选（不受分类和重试上限限制，用于人工确认后的一次性重试；不会绕过 `blocked/needs_attention`、land/closure 或重入上限等其它去重规则）。**落地证明**：`integrated` 只有带 `packet.landedAt/landedSha` 或记录级成功 `landedSha`（无 `lastLandError`）才算覆盖；`lastLandError` 批次中没有落地证明的 `integrated` 候选会释放回规划，不会永久屏蔽。**收口/验收包**：已落地 `integrated` 或 `no_changes` 但实时扫描仍命中的候选，默认再给最多 1 次收口包（`FACET_SPRINT_CLOSURE_PASSES`，设 0 关闭），packet 带 `prior.closure` 且提示词要求 change 补完/归档、story 补可执行证据 change 并登记 `links.changes`（禁止手改 `status: verified` 或伪造证据）；收口包落地后仍命中则回到跳过，避免无限重跑。`sprint loop` 新建记录时若没有新鲜缺口会返回 `reason: "no gaps"` 且不留下空记录；supervisor 不再把 `interrupted` 当作未完成来永久复用旧 sprint，计划新 sprint 前会先 fetch 并 reset 到远端 main、并带 `--include-changes` 纳入 active change 缺口；
- 同一工作包复用 worktree 和 `sessionId`；额度提示会通过 `scripts/lib/quota-continue.mjs` 在同会话自动发「继续」；执行会话显式 `--mode solo`（不是无岗位包的 coordinator），且对不支持 `_meta.systemPrompt.append` 的 harness（如 doubao）system prompt 只在**新会话首轮**拼入 prompt 文本，`--resume`/「继续」不重复拼接，避免派发任务或续跑时带上「Facet 协调者」前缀；
- 状态：`queued` → `running` → `awaiting_integration`（有提交） / `blocked` / `no_changes` / `interrupted`（额度或超时）/ `failed`；sprint 状态含 `paused_low_disk`、`paused_systemic_acp`；
- `facet sprint integrate` 默认只合并 `awaiting_integration` 的包到 `sprint/<sprintId>/integration` 分支，不改主分支；验收命令通过 `--verify-command` 传入（省略时只做 `git diff --check`）；`--auto-land` / `sprint land` 才推进远端 main。

## 并行工作流与 Mode 编排（2026-12-29）

- **Mode 是完整的开发哲学/流程契约**：manifest 可声明 `orchestration`（`strategy: batch|per-item|scope-stream|exploration-round`、`label`、`workUnit`、`timebox: sprint|none`、`maxItems`；`per-item` 强制 1）。`fast-sprint`=batch/Sprint/timebox=sprint；`tdd`/`bdd`=per-item（无 Sprint）；`ddd`=scope-stream；`discovery`=exploration-round。未声明时兼容默认 batch（label Sprint/story/sprint）。快照/摘要/digest 包含 orchestration。
- **Workstream 是 Mode 的运行实例**（`tide-workstream/1`，`<dispatch>/workstreams/<id>.json`）：固定 `modeSnapshot`、仓库与 `scope {blueprint, domain, includeChanges}`、`maxSlots`；多个 Workstream 并行且互不覆盖 mode，旧全局 `facet mode use` 仅作为无 Workstream 时单 Sprint 泵的回退。工作项 claim 存 `<dispatch>/claims/*.json` 原子领取（默认 TTL 24h），避免不同 Workstream 重复规划同一 story/change；带 blueprint/domain scope 默认不扫仓库级 changes。
- **Run 复用 `facet-sprint/1` 存储/看板**：附加 `workstreamId`、`runKind`（batch→sprint、per-item→item、scope-stream→stream、exploration-round→round）、`modeLabel`、`orchestration`、`globalSlotPool=true`、`slotPoolLimit=18`；只有 batch 策略的 Run 才叫 Sprint。TDD/BDD 的 per-item Workstream 最多并行 `maxSlots` 个单项 Run，其余策略同时 1 个 Run。
- **共享并发内核**：`lib/tide-slot-pool.js` 提供全局 18 槽租约（`<dispatch>/slots/slot-01..18.lease`，pid 死亡自动回收）与仓库级落地锁（`<dispatch>/locks/land-<hash>.lock`，按 repo+remote+branch 串行）；`facet sprint run/loop --workstream-id` 在 packet 执行前后 acquire/release 槽位，集成落地包在落锁内；不按 Workstream 各开 18 槽。
- **CLI**：`facet workstream create --id <id> --mode <mode> --repo <dir> [--blueprint <id>|--domain <name>] [--strategy ...] [--max-items N] [--max-slots N] [--force]`；`list|status|show|pause|resume|remove|tick --id <id> [--dry-run]`。`facet sprint plan/loop --workstream-id <id>` 固定使用 Workstream 的 mode 快照与 scope。
- **Supervisor**：存在 `<dispatch>/workstreams/*.json` 且泵 mode=sprint 时走多工作流调度：复用/补起每个未完成 Run 的 `facet sprint loop --workstream-id <id>` runner；无活跃 Run 或 per-item 未满 `maxSlots` 时调用 `facet workstream tick --id <id>` 并启动 created Run；心跳写 `workstreamMode/workstreams/runners`，runner 状态 `<dispatch>/workstream-runners.json`，日志 `<dispatch>/logs/<runId>.log`；同时保留低磁盘暂停守卫与 repo 级 sync 去重。没有 Workstream 文件时旧单 Sprint 路径完全保留。
- **HTTP/看板**：`GET /api/tide/workstreams`（`tide-workstreams-view/1`，含 `globalSlots`、`landLocks`、`capabilities.write`）；本地同源 `POST /api/tide/workstreams/create`、`POST /api/tide/workstreams/action`（`pause|resume|remove`）；`GET /api/tide/sprint` 顶层增加 `workstreams` 与 `globalSlots`；`/sprint` 顶部新增「并行工作流（Workstreams）」面板（槽位 active/18、工作流卡片、活跃 Run、创建/暂停/恢复/删除）。模式面板文案改为 active 仅作旧单 Sprint 回退。
- **测试**：`node --test test/tide-workstreams.test.mjs test/tide-sprint-supervisor.test.mjs test/development-modes.test.mjs test/development-mode-extensions.test.mjs`。

## 与 Tide pump 的关系（模式切换，2026-12-27）

泵仍然只有一条 launchd 入口（`cloud.finddata.tide-dispatch.plist` → `scripts/tide-launch.sh`），内部新增模式选择：

- 模式来源：环境变量 `TIDE_PUMP_MODE`，否则 `~/.facet/dispatch/pump-mode` 文件内容，否则默认 `sprint`；
- `sprint` 模式：launcher 只跑公共维护段（mirror / GC / 巡检等），跳过旧 `tide.mjs drive` / proposer / mergerqueue / archive push；常驻 `scripts/tide-sprint-supervisor.mjs` 负责：
  - 保持**恰好一个** `facet sprint loop`（单实例 lock + 继承式重连）；
  - 有未完成 sprint（`queued` / `running` / `interrupted` / `awaiting_integration`）时复用同一个 sprint id 续跑（同 worktree + 同 session），否则新建 sprint；
  - 低磁盘、空缺口、瞬态快速退出时退避冷却，避免空转；
  - 写心跳 `~/.facet/dispatch/sprint.heartbeat`、runner 状态 `~/.facet/dispatch/sprint-runner.json`、循环日志 `/tmp/tide-sprint-loop.log`；
- `tide` 模式：sprint supervisor 闲置，旧 `tide-launch.sh` 派发段 + `tide-slot-supervisor.sh` 恢复；若还有 sprint runner 存活，旧 slot supervisor 会等它收尾再补 18 个 legacy worker，避免 18+18 同时开；
- 旧 `tide-launch.sh` + 18 个 `tide-slot-worker.mjs` 是**派发制**：读历史 `changes`/`task_ledger`，历史 changes 清空后 0 派发；`facet sprint` 不读 `changes`，走实时蓝图扫描；
- 泵专属树每 50 拍同步 `gitee/main`，因此落进 main 的 sprint 修复会自动被泵吃到；切换模式只需改 `~/.facet/dispatch/pump-mode`（无需重启 launchd）。

## 开发模式插件（tide-development-mode/1，2026-12-28）

把「开发模式」做成仓库内的小插件，共用一套 sprint 内核（slots / worktree / ACP 会话 / 额度续跑 / 自动集成落地 / 看板与 API），模式只声明差异：

- 插件目录：`modes/<id>/mode.json` + 辅助材料文件；内置第一个模式 `modes/fast-sprint/`（快捷开发模式）；
- manifest 字段：
  - `planning.sources`：`blueprints` / `changes`；
  - `planning.selection`：`round-robin` 按 `groupBy` 轮转，或 `priority`；
  - `planning.groupBy`：`blueprint` / `change` / `story` / `source`（决定 story 如何分组进 sprint，并写入 `sprint.storyGroups` 与 `packet.group`）；
  - `planning.capacity` / `planning.limit`：模式默认并发与单批上限；
  - `execution`：`harness` / `autoIntegrate` / `autoLand` / `landRemote` / `timeoutMs`，`sprint run/loop` 未显式传参时按模式默认值执行；
  - `prompt`：角色、约束、结果标记；`materials`：辅助材料（`file` 相对模式目录或 `text` 内联），规划时校验存在性与路径边界，读取后以 sha256 快照进 `sprint.modeSnapshot`，`buildPacketPrompt` 将材料全文注入每个 packet 的提示词，保证同一 sprint 可复现；
  - `documents`（可选）：该模式要求的文档交付物声明，每项含 `id`、可选 `title`、`stage`、`required`、可选 `when` 条件键、可选相对输出路径 `path`（支持 `{sprintId}` / `{packetId}` / `{changeId}` 等占位符，禁止绝对路径与 `..`）、可选 `format: "file"|"object"`（默认 `file`；`object` 必须声明 `path` 且交付物是 `<path>/instance.json` 对象实例）与固定 `template { id, version, digest }`；只接受精确版本与 `sha256:<64hex>` 摘要，不接受 `@latest` 简写、重复 id 或非法字段；声明随 `modeSnapshot` 固定并计入 mode digest。模式校验时若仓库存在 `objects/registry/index.json`，会核对每个 pin 的模板 id/version/digest 与弃用状态（`format=object` 缺 registry 时 fail-closed）；运行时不渲染模板，`file` 文档校验文件存在且非空，`object` 文档通过 object-template 引擎校验实例结构、模板 pin、blocks schema、占位符、refs 与 `review/approved` 状态；公司自定义模板用 `facet object-template init <id> [--version X.Y.Z] [--title ...] [--repo .]` 生成脚手架，`validate <packageDir|id@version>` / `publish <packageDir>` 写入 `objects/registry/index.json`（同版本同内容幂等、同版本不同内容 `TEMPLATE_VERSION_IMMUTABLE`），`show <id@version>` 取 digest 后在模式 `documents[]` 固定 pin，`diff`/`replace` 管理版本差异与旧版本弃用；对象库根解析顺序 `--root` > `<--repo>/objects` > `--runtime` > `FACET_OBJECTS_ROOT` > `<DATA_ROOT>/objects`（已有 registry）> `<cwd>/objects`；`--runtime` 直接使用用户级运行态 overlay，首次 `publish --runtime` 会先从当前 release 内置 `objects/` 种子拷贝再发布，避免遮蔽内置模板；模板包随 Git 管理；
  - `method`（可选）：模式的设计哲学/方法层声明，含 `id`、`name`、可选 `description`、可选 `stageExecution: "single"|"serial"`（默认 `single`；`serial` 时按阶段断点串行执行，每阶段独立会话轮次/提交/阶段门禁，维护 `packet.stageIndex` 与 `stageResults`）、有序 `stages`（`id/title/intent/exitCriteria`，可选 `method/practices/role`，其中 `role` 必须引用 `method.roles[].id`，用于阶段级责任角色注入提示词并进入 `stageProgress`/看板）、可选 `gates`（`id/stage/title/type: auto|manual|judge/required/description`，auto 可带 `check: result-done|documents-required|documents-stage|verify-command|integration-verify` 或 shell `command`；judge 可带 `judge: {command?|harness?, rubric?, timeoutMs?, auto?}`，command/harness 互斥，timeoutMs 1000..3600000）、可选 `roles`（`id/title/responsibility`）与可选 `bindings`（`memory` 绑 fd-memory keyBy/scope/read/write，`a2a` 绑 channel/notifyOn/endpoint/roleEndpoints/ownerEndpoints，其中 `roleEndpoints` 按阶段责任角色路由 A2A 通知且键必须引用 `method.roles[].id`，`ownerEndpoints` 按人工负责人路由（owner id 大小写不敏感、去空白、≤120 字符 → http(s) URL，命中优先于 roleEndpoints，通知结果带 routedBy=owner/owner/roleId/endpoint，payload 带 owner/ownership））。`method.stages` 定义后，`documents[].stage` 必须引用其中一个 stage；`method` 随 `modeSnapshot` 与 digest 固定，`buildPacketPrompt` 把阶段意图、退出标准、门禁、角色、文档交付物路径与记忆/A2A 绑定注入每个 packet 提示词；serial 模式还会注入已完成阶段交接（阶段摘要、commit、文档校验状态）与当前阶段上次阻断上下文；看板/API 的 `modePlugin.method` 暴露同一份声明。方法层支持 `stageExecution: "serial"` 阶段断点执行：每个阶段单独发阶段提示词、单独提交 worktree、只评估当前阶段门禁；中间阶段被阻断时保留 worktree/session 并记录 `stageIndex/stageResults`，审批通过后回 `queued`，下一轮预检阶段结果并跳过已完成阶段进入下一阶段；serial 未完成包跳过 cleanup/磁盘回收/集成，末阶段全量门禁通过后才进入 `awaiting_integration`。方法层不引入第二套调度器，队列/worktree/ACP/集成/落地仍共享 Sprint 内核；
  - 单材料 ≤ 20k 字符、总计 ≤ 40k 字符，缺文件/越出模式目录/非法 schema/documents 未固定模板版本/method 非法 stage 或 gate 均 fail-closed（`DEV_MODE_INVALID` / `DEV_MODE_NOT_FOUND`）。
- `facet sprint plan/loop` 记录：`sprint.mode`、`sprint.modePlugin`（摘要，含 `materials`、`documents` 与 `method`）、`sprint.modeSnapshot`（含材料全文、documents 声明、method 与 digest）、`sprint.storyGroups`（按模式的 `groupBy` 聚合 `key/count/storyIds/changeIds/packetIds`）；每个 packet 带 `group`、`materials`、已解析路径的 `documents`、`documentResults`（含 `format`，对象文档含 `object` 校验详情）、`gateResults` 与 `memoryBinding`；`run` 在会话前为适用的对象文档初始化 draft `instance.json` 骨架（已存在则跳过，不覆盖）；`sprint plan --mode recommend --goal "..."`（或 `--mode auto`）会按目标推荐并选用最匹配模式，输出 `modeRecommendation`；
- supervisor 通过 `TIDE_DEV_MODE` / `TIDE_SPRINT_DEV_MODE` 或 `~/.facet/dispatch/dev-mode` 选择开发模式（默认 `fast-sprint`），拉起 `sprint loop --mode <id>` 并写进 `sprint.heartbeat.devMode`；
- **批次名称（2026-12-28）**：`sprintId` 仍是不可变机器主键；`sprint plan/loop --name "<label>"` 可写入显式 `sprint.name`（压缩空白、上限 80 字）。未显式命名时在 API/看板/CLI 读取时按 `storyGroups` 动态生成：≤3 组用 `、` 拼接标题（单标题最多 28 字），>3 组取前两个 + ` 等 N 个分组`，无分组时回退 `<模式名> · MM-DD HH:mm`；历史记录无需迁移。`plan/list/show/status` 与只读 API 返回 `name` 与 `nameSource`（`explicit` / `auto`）；`/sprint` 以 `name` 为主标题、`sprintId` 放副标题元信息与下拉 title。
- 只读 API / 看板：`selected.mode` / `selected.modeName` / `selected.modePlugin`（含材料、documents 与 method 摘要）/ `selected.storyGroups` / `packet.group` / `packet.documents` / `packet.stageProgress`（含 stage `method`、`practices`、`role`，以及阶段结果投影 `marker/summary/commitSha/gateBlocking/detail`）/ `packet.responsibility`（当前或阻断阶段的责任角色与职责）/ `packet.gateResults` / `packet.documentResults`（含 `gateProgress` / `documentProgress` 汇总）；`runtime.devMode`；`/sprint` 顶部元信息显示开发模式、开发方法（阶段/门禁数）、辅助材料份数、文档计划与 Story 分组数，卡片显示每包阶段/门禁/文档进度，卡片显示文档 `present/required` 与 `invalid` 计数，任务详情显示阶段进度（阶段方法标签与实践要点）、方法门禁（含 check/detail）、文档产出（路径与 present/missing/invalid/unverified，对象文档标注“对象实例”并显示 `instance.json` 与校验失败原因）、记忆绑定与 A2A 上报结果，运行脉搏显示开发模式；
- 内置 `modes/fast-sprint/mode.json` 的 `method` 为 `scrum`（Scrum 敏捷交付）：`plan → implement → verify → land` 四阶段、`acceptance`（result-done）/ `delivery-docs`（documents-required）/ `integration`（integration-verify）三道自动门禁、`worker` / `integrator` 两个角色；`documents` 绑定到 `land`、`format=object` 并带对象实例目录输出路径（`docs/tide/sprints/{sprintId}/{packetId}-change-summary`、`...-architecture-impact`），`bindings` 绑定 fd-memory（key_by=change）与 A2A（channel=tide.sprint，`packet_blocked`/`packet_failed`/`verify_failed`/`packet_ready`/`packet_integrated` 生命周期事件；网络/408/429/5xx 默认最多重试 2 次，`FACET_A2A_RETRY_ATTEMPTS`/`FACET_A2A_RETRY_DELAY_MS` 可调）；其他六个内置模式 `bdd` / `ddd` / `discovery` / `spec-driven` / `tdd` / `hybrid` 同样把文档声明为 `format=object`，并各自固定专用模板 `doc-bdd-scenarios` / `doc-ddd-domain-model` / `doc-discovery-brief` / `doc-spec-driven-spec` / `doc-tdd-test-plan`（另共享 `doc-change-summary`），模式文档差异由模板 schema 约束而不是把方法差异塞回共享内核；`tdd`/`bdd`/`ddd`/`discovery`/`spec-driven` 与 `hybrid`（混合方法工程模式，按阶段组合 Discovery→DDD→BDD→TDD→持续验证→DevOps）均已声明 `method.stageExecution: "serial"` 逐阶段执行（TDD 的 red→green→refactor→verify→land 真正逐阶段循环；BDD/DDD/Discovery/Spec-Driven 通过各自阶段级 `documents-stage` 门禁卡住行为规格/领域模型/探索简报与决策摘要/规格与交付摘要对象，阶段被阻断后审批/补齐并从断点续跑），绑定探索简报/领域模型/行为规格/测试计划/变更摘要五个必选对象文档，并在行为规格后设置 `method-review` judge 审批门禁；`hybrid` 用五个 `documents-stage` 门禁（`discover-docs`/`model-docs`/`specify-docs`/`implement-docs`/`delivery-docs`）把文档缺失归因到对应阶段，`method-review` 保留为 specify 阶段 judge 门禁，并在模式中默认声明 `judge: { harness: "doubao", rubric: "检查探索简报、领域模型与行为规格一致…", timeoutMs: 600000, auto: true }`，`sprint run/loop` 门禁评估时用异步 runner 自动评审（`FACET_SPRINT_AUTO_JUDGE=0` 可关闭，拒绝/失败停在 `verify_failed` 并写 `gateJudgeRuns`），也可用 `facet sprint judge` 手动重评或人工批准；`mode recommend` 基于目标关键词给 bdd / spec-driven / ddd / discovery / tdd / fast-sprint / hybrid 排序，并默认读取 sprint 历史做效果加权（`finished>=3` 生效，±2 上限，候选带 `keywordScore`/`historyScore`/`history` 与 `historySummary`，候选 `history.stages` 给出规范化阶段证据并在 reason 追加最低通过阶段/阻断率/平均耗时/高频阻断门禁，阶段证据只解释不改分，`--no-history` 关闭，`--sprint-dir` 指定目录）；`facet mode stats` 与 `GET /api/tide/sprint` 的 `modeStats` 输出按模式聚合的完成率/重试率/平均耗时/文档问题/门禁失败与阶段级 `stages` 效果（按 packet 的 `stageResults` 及 `stageHistory[].stageResults` 聚合 attempts/passed/blocked/failed/resolved/passRate/blockRate/failRate/avgDurationSec/topGateBlocking，阶段标题/方法/角色来自 method.stages；无 `mode` 字段的旧 `facet-sprint/1` 记录自动归入 `fast-sprint`），`/sprint` 看板展示模式历史与阶段效果；自定义模式可用 `facet mode init <id> --from <base>` 生成 `extends` 最小 manifest：继承基础模式的 planning/execution/prompt/materials/documents/method（按 id 覆盖或追加，bindings 递归合并），快照带 `extends`/`lineage` 并在提示词、`modePlugin`/API 与看板显示继承链；继承环、缺基础模式与越界材料在 `mode validate` 阶段 fail-closed；；A2A 投递失败进入持久 `packet.a2aOutbox` 由 run/loop 自动补偿（`FACET_A2A_OUTBOX_MAX_ATTEMPTS` 默认 3、`FACET_A2A_OUTBOX_MAX_PER_CYCLE` 默认 5，超过标记 dead），响应支持 `tide-a2a-receipt/1` 结构化回执，`facet sprint notify` 与看板 `POST /api/tide/sprint/notify` 均可手工补发
- 内置模式库（2026-12-28）：`fast-sprint`（Scrum 敏捷交付）、`bdd`（Given/When/Then 行为驱动）、`spec-driven`（规格/契约驱动）、`ddd`（领域建模与限界上下文）、`discovery`（探索取证与决策）、`tdd`（红→绿→重构）、`hybrid`（阶段级方法组合）；所有模式共用 Sprint 内核，均声明阶段/门禁/角色、必选文档输出路径、记忆与 A2A 绑定；阶段可声明 `method` 与 `practices`，Prompt 与看板会展示阶段级方法；
- 验证：`node --test test/development-modes.test.mjs test/development-gates.test.mjs`（含 mode CLI、非法 manifest/材料/documents/method 校验、模板 pin 摘要/弃用校验、documents 与 method 固定进 modeSnapshot 与 digest、story→sprint 分组、材料/方法/文档/绑定注入提示词、对象实例初始化与 draft/invalid 阻断、有效对象实例通过、运行时会话门禁与集成门禁更新、模式推荐、`--mode none` 回退、未知模式报错）。

## 模式流程接入（skills / docs / CLI / pump，2026-12-28）

开发模式插件不只是代码内核：对应流程、技能与泵读面同步接线。

- **Tide skill**：`packs/tide-guide/skills/tide-sprint/SKILL.md`（人读面）+ `references/sprint-internals.md`（agent 全表）；`tide-flow` / `tide-dispatch` / `tide-status` / `tide-merge` / `tide-goal` / `tide-onboard` 均写明何时转 `tide-sprint`、以及 fast-sprint 与 backlog 波次 / change admit 的边界；`tide-guide` manifest 升 `1.18.0`（14 skills + capability + i18n）。装完同步：`node scripts/check-tide-skill-sync.mjs --fix`。
- **流程文档**：`docs/development-lanes.md` §十一「开发模式插件：快捷开发模式」与 `docs/development-flows.md`「开发模式插件（与流程模板的分工）」说明三车道、flow_template 与开发模式插件的分工与边界；`docs/tide/development-philosophy.md` 是开发哲学与模式选择手册的 canonical 入口，`docs/tide/development-modes-tutorial.md` 是快速上手教程。
- **CLI 切换与帮助**：`facet mode use <id|none> --repo .` 校验后原子写 active 模式文件（默认 `~/.facet/dispatch/dev-mode`，支持 `TIDE_DISPATCH_DIR` / `--file`），`facet mode list/show` 返回 `active`；`facet help mode` / `facet help sprint` 补全 `--mode`、`--auto-land`、`--land-remote`、`cleanup`、`land` 等参数与示例。
- **泵与看板读面**：`tide-launch.sh` 启动日志打印 `dev-mode=...`；`tide-sprint-supervisor.mjs` 读取 `TIDE_DEV_MODE` / `TIDE_SPRINT_DEV_MODE` > `~/.facet/dispatch/dev-mode` > 默认 `fast-sprint`，传 `sprint loop --mode <id>` 并写 `heartbeat.devMode` / `sprint-runner.json`；`/sprint` 看板的「CLI 等价命令」含 `mode list` / `mode use` / `mode validate`，只读 API `guide.cli` 同步给出 `modeUse` / `modeValidate`。

## 扩展：能力装配 / 对照实验 / 阶段覆盖 / 模式市场（2026-12-29）

- **能力装配**：模式 `method.bindings.abilities` 声明 `packs/skills/note`；`sprint plan` 检查 `packs/<id>/manifest.json` 写入 packet `abilityBinding` 并生成缺失提示，提示词提示不得伪造缺失能力，`sprint run` 子进程注入 `FACET_SPRINT_ABILITY_PACKS` / `FACET_SPRINT_ABILITY_SKILLS` / `FACET_SPRINT_ABILITY_NOTE`。
- **跨 Sprint 模式实验**：`facet mode experiment start <id> --modes bdd:1,tdd:1 --min-samples 3 --fallback-mode fast-sprint [--activate]`；`facet mode use auto` 让泵走实验/推荐器、`status --sprint-dir <dir>`、`stop [<id>] [--auto-apply]`、`apply [<id>]`、`report [<id>] [--out file]`；`sprint plan --mode auto` 在实验运行中按 sprintId 确定性分配并写 `modeExperiment`，统计按实验隔离，护栏（completionRate/attentionRate/retryRate）触发后自动回退；`evaluateExperiment` 输出 `verdict`（`collecting`/`prefer`/`inconclusive`/`guardrail_breached`/`fallback`），stop 保存 `result`，report 输出 `tide-mode-experiment-report/1`；仅 `stop --auto-apply` / `apply` 显式写回 active 模式（无裁决 fail-closed `MODE_EXPERIMENT_NO_DECISION`）；`/sprint` 看板展示实验面板（目标/样本/护栏/分配/裁决/回退）并可直接发起实验、停止并保存结论、按裁决应用（仅本地同源写面；托管只读），阶段覆盖表单同样在详情抽屉；HTTP 接口 `GET /api/tide/modes/experiments`、本地同源 `POST /api/tide/modes/experiments/start|stop|apply`（start 支持 `modes/goal/minSamples/fallbackMode/guardrail/activate`，stop 支持 `note/autoApply`，apply 无 decision fail-closed 409 `MODE_EXPERIMENT_NO_DECISION`）；`/api/tide/sprint` 顶层 `modeExperiments` 与 `capabilities.modeExperiment` 同步透出 verdict/result/recentAssignments 与写面能力；报告导出 `GET /api/tide/modes/experiments/report?id=<exp>&download=1`（返回 `tide-mode-experiment-report/1`，download=1 带 `Content-Disposition` 附件名，未知实验 404）；模式历史统计 `GET /api/tide/modes/stats`（`tide-mode-stats/1`，返回 `totalSprints` 与按模式聚合的完成率/关注率/重试率/均耗/文档问题/高频门禁/A2A/阶段统计）；`/sprint` 看板新增「模式效果对比」面板展示各模式横向对比与阶段明细；默认文件 `~/.facet/dispatch/mode-experiments.json`，可用 `--experiments-file` / `FACET_MODE_EXPERIMENT_FILE` 覆盖。
- **阶段级动态覆盖**：`facet sprint stage-override --id <sprintId> --packet <pkt> --stage <stageId> [--method text] [--role roleId] [--practices 'a;b'] [--exit-criteria 'a;b'] [--note text] [--clear]` 或 `POST /api/tide/sprint/stage-override`；写 `packet.stageOverrides`/`stageOverrideLog`，下一阶段提示词、责任与阶段进度按覆盖值投影，门禁仍按原模式声明执行；`integrated/landed` 冻结。
- **能力声明与校验**：8 个内置模式均在 `method.bindings.abilities` 声明默认 packs/skills；`facet mode validate` 返回每个模式的解析结果与 `abilityWarnings`，`--strict-abilities` 将缺失能力升级为失败（`ok:false` 退出码 1）。开发哲学与模式选择矩阵见 `docs/tide/development-philosophy.md`。
- **模式市场**：`facet mode market publish <id> --out-dir dir [--key private.pem --key-id id]` 生成 `bundles/*.tide-mode.json` 与 `index.json`；`list/install/check/update --registry <url|file>` 支持 semver 范围、sha256、Ed25519 签名校验（`--public-key`/`--key-id`/`--require-signature`）、继承模式与对象模板依赖解析及备份回滚。看板与 `/api/tide/sprint` 暴露 `abilityBinding`、`stageOverrides`、`stageOverrideLog`、`modeExperiment` 与 `capabilities.stageOverride`。
- **看板模式选择与 HTTP 读写面**：`/sprint` 顶部提供「开发模式选择」面板：模式目录卡片（阶段链、门禁/文档/角色数、能力缺失、当前 active 标记）、按目标/策略（`balanced|reliability|speed`）推荐前 5 个候选并显示分数/原因、一键切换 active 模式。API：`GET /api/tide/modes`（`tide-development-modes/1`，含 `active/ephemeralFile/modes[].abilityBinding/capabilities.use`）、`GET /api/tide/modes/recommend?goal=...&strategy=balanced&noHistory=1`（`tide-mode-recommendation/1`）、本地同源 `POST /api/tide/modes/use`（body `{id, repo?}`，校验后原子写 `~/.facet/dispatch/dev-mode`；`auto/recommend` 归一化 `auto`；`none` 关闭模式注入；托管只读 `capabilities.use=false` 且写路由 404）；`/api/tide/sprint` 的 `guide.modeSelection` 与 `capabilities.modeUse` 同步透出。切换只影响下一次规划，已开始 sprint 的 `modeSnapshot` 与 `stageOverrides` 不变。

## 当前 v0 边界

- **文件归属是拆包策略，不是内核锁**：v0 靠按蓝图轮转 + worktree 隔离降低冲突；真正冲突在 `integrate` 串行合并时显式暴露为 `merge_conflict`，不会静默覆盖。
- **验收与门禁**：方法门禁现在会在运行时会话结束后执行：`result-done` 检查 DONE 标记，`documents-required` 检查必选文档（`file` 文档存在且非空；`object` 文档通过 object-template 校验并处于 review/approved，否则 `invalid` 阻断），`verify-command` 按配置执行命令，`command` 执行自定义 shell 检查；`integration-verify` 在串行集成后更新通过/失败。required 的 manual/judge 门禁默认 pending 并阻断，用 `facet sprint approve --id <sprintId> --packet <pktId> --gate <gateId> [--by who] [--note text] [--revoke]` 写入带审批人/备注/时间的 `packet.gateApprovals[gateId]` 与 `gateApprovalLog` 审计记录（旧的布尔批准位仍兼容）；批准最后一个阻断门禁后 `verify_failed` 包自动回到 `awaiting_integration`，撤销 required 批准会退回 `verify_failed`，已 `integrated`/`landed` 的包冻结不可改审批。未集成串行包可用 `facet sprint reopen --id <sprintId> --packet <pktId> --stage <stageId> [--by who] [--note text] [--force]` 显式回退到指定阶段：先备份旧 HEAD 到 `refs/facet/reopen/...`，worktree reset 到该阶段前提交，旧阶段结果快照写入 `packet.stageHistory`（经 API 暴露并在看板展示），清空该阶段及后续门禁/审批/文档结果并回到 queued，重跑提示词注入回退原因；默认要求 worktree 干净，integrated/landed 拒绝。`sprint integrate` / 循环后置集成会跳过仍有非 integration 阻断门禁的 `verify_failed` 包，避免人工或文档门禁失败被手工集成绕过。可选 judge/manual 仅记录状态。本地 `/sprint` 看板详情对 manual/judge 门禁直接提供批准/撤销按钮与备注输入，并展示 `gateApprovalLog` 审批记录；该写面走 `POST /api/tide/sprint/approve`（body `{sprintId, packetId, gateId, approved, by?, note?}`），仅在本地 loopback 无登录姿态注册并做同源校验，托管/登录模式不挂写路由且只读投影返回 `capabilities.approve=false`。工作包人工责任同样本地可写：`facet sprint owner --id <sprintId> --packet <pktId> --action <claim|assign|takeover|release> [--to who] [--by who] [--note text]`，或看板详情按钮 / `POST /api/tide/sprint/ownership`（body `{sprintId, packetId, action, to?, by?, note?}`）；`claim` 认领无主包（他人已认领返回 409 `OWNERSHIP_CONFLICT`），`assign` 由当前 owner 转交给 `--to`，`takeover` 接管已有 owner（必须填写 `--note` 理由，原 owner 保留在审计 `from`），`release` 释放回无主；记录 `packet.ownership` 与 append-only `packet.ownershipLog`（API 投影最近 20 条），`integrated/landed/no_changes` 冻结，托管模式 `capabilities.ownership=false` 且不挂写路由。judge gate 现支持可执行自动评审：`method.gates[].judge` 可声明外部 `command` 或模型 `harness`（互斥），通过 `facet sprint judge --id <sprintId> --packet <pktId> --gate <gateId> [--command '...' | --harness doubao] [--rubric text] [--timeout-ms n] [--dir dir]` 执行。command 在 packet worktree 运行，stdin 与 env `TIDE_JUDGE_CONTEXT` 传入 `tide-judge-context/1`（sprint/packet/gate/documents/gates 证据）；harness 通过 `facet chat --json --harness <name> --work <worktree> --prompt <评审 prompt>` 调用本地 ACP 模型。评审输出必须可解析为 `tide-judge-verdict/1` JSON（`approved:boolean` 或 `decision:"approve"|"reject"`，可选 `summary`/`score`/`findings`）；命令非零、超时、harness 失败或无合法裁决一律 fail-closed，只写失败审计 `gateJudgeRuns` 不改审批状态。有效裁决写入 `gateJudgeRuns` 与 `gateResult.judge`，并走同一 `decideSprintGate` 写 `gateApprovals`/`gateApprovalLog`（`by=judge:<harness|command>`），通过后解除阻断并驱动 `verify_failed → awaiting_integration`。内核不内置模型 SDK，模型能力由本地 ACP harness 或外部评审命令提供；人工仍可用 `sprint approve` / 看板覆盖裁决。`method.stageExecution: "serial"` 时门禁按当前阶段评估，中间阶段阻断后 `sprint approve` 把包置回 `queued`（保留 worktree/session 与 `stageIndex/stageResults`），下一轮 `sprint run/loop` 预检并跳过已完成阶段进入下一阶段；末阶段门禁通过/批准后才进入 `awaiting_integration`，未完成阶段包不参与 cleanup/回收/集成。
- **落 main 默认显式开启**：`sprint integrate` 只动集成分支；`--auto-land` 或 `sprint land` 才推远端 main；落 main 用 `--no-verify` 绕过本地 pre-push（每包合并前已在集成分支做过 `git diff --check`/可选 verify；如需全量门禁请把命令传给 `--verify-command`）。
- **dashboard**：独立看板 `/sprint`（也登记在 `#/dashboards` 的「Tide 快速冲刺看板」卡片），读同一份只读 API `/api/tide/sprint`；页面展示全部任务分组（运行中/排队中/已完成/需关注）、筛选搜索、任务详情抽屉、流水线说明、supervisor/runner/心跳/磁盘/日志尾部，以及给智能体的 curl/CLI 用法。`facet sprint status/show/list` 与 `~/.facet/dispatch/sprint.heartbeat` 继续保留。

## 任务看板与只读 API（2026-12-28）

- 页面：`http://127.0.0.1:3155/sprint`（从 `#/dashboards` 进入「Tide 快速冲刺看板」）；5 秒自动刷新，支持批次切换（`?id=<sprintId>`）、状态分组单列、搜索/类型/蓝图筛选、任务详情（objective/evidence/scope/acceptance/changedFiles/原始 JSON）。
- API：`GET /api/tide/sprint`（只读；本地 loopback 直接读，hosted 需登录）。参数：
  - `?id=<sprintId>` 指定批次；缺省取心跳里的当前 sprint，否则最新活跃 sprint；
  - `?status=running,queued` 按 packet 状态过滤；`?column=running|queued|done|attention` 按看板分组过滤；
  - `?view=summary` 返回精简 packet 字段（省略 objective/evidence/scope/acceptance）。
- 响应核心字段：
  - `selected`：当前批次摘要（`sprintId` / `name` / `nameSource` / `total` / `byStatus` / `progress{done,active,queued,attention,percent}` / `avgDurationMs` / `scanStats` / `mode` / `modePlugin` / `storyGroups` / `packets[]`，packet 附带 `statusLabel`、`statusColumn`、`durationMs`、`group`）；
  - `sprints[]`：所有批次摘要（按刷新时间倒序，含 `sprintId` / `name` / `nameSource`）
  - `pipeline[]`：扫描→规划→18 槽并发→集成验证→落地 main 与续批的固定步骤说明，智能体据此知道任务如何运行；
  - `runtime`：`pumpMode`、`devMode`、`heartbeat`、`heartbeatAgeMs/fresh`、`phase`、`capacity`、`freeMb`、`minFreeMb`、`supervisor/runner` 存活、日志尾部；
  - `guide`：接口参数、给智能体的读法与等价 CLI 命令。
- 代码：`facet/sprint-routes.js`（`readSprintSnapshot` 可注入 `dir`/`env` 便于测试）、`facet/web/public/sprint.html`、路由注册在 `facet/index.js`、目录登记在 `facet/dashboard-catalog.js`。

## 验证

```bash
node --test facet/sprint-routes.test.mjs facet/dashboard-routes.test.mjs test/development-modes.test.mjs test/facet-sprint.test.mjs test/doubao-storage.test.mjs test/tide-sprint-supervisor.test.mjs
```
