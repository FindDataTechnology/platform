# 特殊处置：Fast Sprint 可持续化 + 接入 Tide 泵（2026-12-27）

依据 `docs/development-lanes.md` §十（发布 × 快修联用）：用户要求走一次特殊处理，把 Fast Sprint / `facet sprint` 上一轮无法持续执行的问题与待迭代项一次处理掉，随后交给 Tide 泵（launchd 单入口）常驻运行快速实现模式。本轮只改仓库脚本与 CLI（不涉及服务镜像），按 fix 车道直接落 `gitee/main`，不建 change；泵专属树每 50 拍同步 `gitee/main`，重启 launchd 后生效。

## 上一轮真实阻塞（症状与根因）

第二轮真实跑 `facet sprint loop --limit 200 --capacity 18`（`sprint-full-20261227-2131`）时：

1. **磁盘写满（ENOSPC）**：每个 git worktree ~240MB（本仓 2.6 万跟踪文件）；200 个包不回收会占 ~48GB，且 180 个包 `git worktree add` 直接报 `No space left on device`，记录里半数被误标 `failed`，数据盘一度 100%。
2. **18 路冷启动偶发 MCP readiness 超时**：`facet: ACP Internal error: MCP servers did not become ready in time.` 被直接记为包 `failed`，没有重试。
3. **崩溃/被杀后 `running` 卡死**：旧 runner 遗留的 `running` 包不会被下一次 `run`/`loop` 接管（默认只跑 `queued` / `interrupted`），且无 runner 单实例锁，可能重复启动。
4. **只到集成分支，没有自动落 main**：`auto-integrate` 合到 `sprint/<id>/integration` 后没有 `fetch 远端 main + 合并 + push` 的常驻流程。
5. **未接入 Tide 泵**：`facet sprint loop` 只是手动后台进程；旧泵（`tide-launch.sh` + `tide-slot-supervisor.sh`）仍按历史 `changes` / `task_ledger` 派发，历史清空后 `pull-plan` 为 0，18 个 legacy slot worker 存活但 0 派发；也没有模式切换。

## 本轮修复

### 1. `facet sprint` 生产化（`facet/cli/sprint-commands.mjs`）

- **磁盘水位闸 + worktree 自动回收**：
  - 创建 worktree 前检查可用磁盘，低于 `FACET_SPRINT_MIN_FREE_MB`（默认 3000MB）→ sprint 进入 `paused_low_disk`，暂停建树且不把 `queued` 误标失败（重新运行时续跑）。
  - 包合入集成分支（`integrated`）后异步回收该包 worktree（不阻塞槽位补位），`blocked` / `no_changes` 结算后同步回收；分支与 commit 保留，记录 `worktreeRemovedAt`；新增 `facet sprint cleanup --id <id>` 兜底回收已终态包与孤儿 workbench 目录。
- **瞬态 ACP/MCP 失败重试**：`MCP servers did not become ready in time` / `ACP Internal error` / 429 / ECONNRESET 等默认退避重试 3 次（`FACET_SPRINT_TRANSIENT_RETRIES`、`FACET_SPRINT_RETRY_DELAY_MS`）；已有 session 时下一次用「继续」（同 `sessionId`），不再一遇冷启动抖动就永久 `failed`。
- **崩溃恢复 + 单实例锁**：
  - `run` / `loop` 启动时在 `<sprintRoot>/runner.lock` 做单实例锁；持锁后把记录里遗留的 `running` 包转为 `interrupted`，保留 worktree 与 sessionId，本轮用「继续」续跑。
  - 超时同样落 `interrupted`（而不是 `failed`）；`interrupted` 包在下次 run/loop 默认恢复（`defaultStatuses` 已含 `interrupted`）。
- **自动落 main（显式远端 ref + 独立 landing 工作树）**：
  - 新增 `landIntegration` / `facet sprint land --id <id> [--remote gitee] [--verify-command ...] [--no-push]`：每次 land 先以显式 refspec `+refs/heads/main:refs/remotes/<remote>/main` fetch 远端 main，在独立工作树 `workbenches/landing` 基于最新远端 main checkout，把集成分支 `merge --no-ff` 进去（可选验收）再 `git push --no-verify <remote> HEAD:refs/heads/main`；main 被并发推进时自动重新 fetch + 重新 merge + push，最多 4 次。成功记录 `integration.landedSha` / `landedAt` / `landedRemote` 与各 integrated 包的 `landedAt` / `landedSha`；失败只记 `integration.lastLandError`，不丢集成分支、不影响后续包。
  - 根因修复：共享 git 仓存在陈旧的本地分支 `refs/heads/gitee/main`（遮蔽 `refs/remotes/gitee/main`），旧实现用裸名 `gitee/main` 且 `git fetch gitee main` 不按显式 refspec 更新，导致跳过合并远端 main、push 被拒（non-fast-forward），并让 `tide-launch.sh` 的泵树同步回落旧提交；`sprint-commands.mjs` 与 `tide-launch.sh` 所有解析统一改为 `refs/remotes/<remote>/main`，fetch 一律带显式 refspec。
  - `run` / `loop` 支持 `--auto-integrate --auto-land --land-remote gitee`：每包合入集成分支后立即尝试落 main（失败只记 `lastLandError`，不丢集成分支、不影响后续包）；循环结束再兜底 land 一次。
  - `sprint loop` 复用已有记录时会补集成/补 land 上一轮已提交但未集成的 `awaiting_integration` 包（后处理 `postIntegrate` / `postLand`）。
- **降低冲突率 + 冲突自动重试**：
  - `ensurePacketWorktree` 新建包工作树时优先以当前集成分支 head 为 base（`refs/heads/<integrationBranch>`，不存在才退回 `sprint.baseSha`），让后续包基于已经合入的代码开工，而不是全部从同一个旧基线分叉。
  - `auto-integrate` 下合入集成分支出现 `merge_conflict` 时，默认自动重排重试 1 次（`FACET_SPRINT_CONFLICT_RETRIES`）：记录原 branch/commit/error 到 `conflictHistory` 与 `conflictRetries`，从最新集成分支创建新分支 `<branch>-c<n>` 与新工作树 `workbenches/<id>-c<n>`（清空旧 session/commit，旧工作树异步回收），重试仍冲突才保留 `merge_conflict`；`loop` 启动时也会把已有 `merge_conflict` 包排到队首重试。
  - 运行结束状态汇总把 `merge_conflict` / `verify_failed` 也视为未完全集成（`partially_integrated`），避免误报 `integrated`。

### 2. 接入 Tide 泵（单入口 + 模式切换）

- 新增 `scripts/tide-sprint-supervisor.mjs`（常驻单实例）：
  - 模式：`TIDE_PUMP_MODE` 环境变量 > `~/.facet/dispatch/pump-mode` 文件 > 默认 `sprint`；
  - `sprint`：保持恰好一个 `facet sprint loop --repo <pump-wt> --limit 200 --capacity 18 --harness doubao-acp --auto-integrate --auto-land --land-remote gitee`；有未完成 sprint（`queued` / `running` / `interrupted` / `awaiting_integration`）时复用该 sprintId 续跑（同 worktree + session），全部终态后新建下一个 sprint；
  - `tide`：闲置（旧泵派发接管）；
  - 低磁盘 / 零缺口 / 快速退出退避冷却，避免空转刷记录；
  - 心跳 `~/.facet/dispatch/sprint.heartbeat`（含 mode/phase/runnerPid/sprintId/record 统计/freeMb/cooldown）、runner 状态 `~/.facet/dispatch/sprint-runner.json`、循环日志 `/tmp/tide-sprint-loop.log`；supervisor 重启会通过 `sprint-runner.json` 重连存活 runner，不重复开 18 路。
- `scripts/tide-launch.sh`：
  - 增加 `pump_mode()`；启动/重启 `tide-sprint-supervisor.mjs`（与旧 slot supervisor 相同单实例纪律）；
  - `sprint` 模式下跳过旧 `tide.mjs drive` / rework / steward / first-dispatch / proposer / dispatchinspect / operatorpatrol / mergequeue / archive push，只保留公共维护段（mirror、landscape、GC、巡检等）与心跳；泵树每 50 拍同步 gitee/main 保留；
  - `tide` 模式保持旧行为。
- `scripts/tide-slot-supervisor.sh`：每拍读模式；非 `tide` 模式暂停补 legacy slot worker；切回 `tide` 时若检测到存活的 sprint runner（`sprint-runner.pid`）先等待其收尾，避免 18 legacy + 18 sprint 同时开。

### 3. 文档与测试

- `docs/tide/fast-sprint.md` 更新命令、磁盘保护、瞬态重试、崩溃恢复、自动落 main（显式 ref + 独立 landing 工作树 + 并发重试）、基于最新集成分支建树、冲突自动重试、泵模式切换与当前边界。
- `test/facet-sprint.test.mjs` 共 11 个测试（新增 6 个：瞬态 ACP/MCP 失败同会话重试、stale `running` 转 `interrupted` 并用「继续」、低磁盘闸暂停建树、`auto-integrate + auto-land` 推远端 main 并回收 worktree、本地存在陈旧 `gitee/main` 分支时 `sprint land` 仍拉最新远端 main 合并、`merge_conflict` 自动从最新集成分支重试一次并成功）。
- 新增 `test/tide-sprint-supervisor.test.mjs`：验证 supervisor 拉起 18 槽 loop（含 `--auto-integrate --auto-land`）、写心跳、切 `tide` 模式后不再新建 sprint。

## 验证

```bash
node --test test/facet-sprint.test.mjs          # 11/11 pass
node --test test/tide-sprint-supervisor.test.mjs # 1/1 pass
node scripts/tide-slot-supervisor.test.mjs      # pass（既有测试）
node scripts/check-no-workspace-absolute.mjs    # 0 new findings
node node_modules/@biomejs/biome/bin/biome check facet/cli/sprint-commands.mjs test/facet-sprint.test.mjs scripts/tide-sprint-supervisor.mjs test/tide-sprint-supervisor.test.mjs  # 0 errors
bash -n scripts/tide-launch.sh && bash -n scripts/tide-slot-supervisor.sh  # OK
```

真实泵接管验证见下方「部署与实证」。

## 部署与实证

- **已推送 gitee/main 提交（特殊处置 fix 车道）**：
  - `2d51be5fe8` feat(facet-sprint): make fast sprint resumable and pump-managed（磁盘闸、worktree 回收、瞬态重试、单实例锁、stale running 恢复、`--auto-integrate --auto-land`、`tide-sprint-supervisor`、`tide-launch.sh` 模式切换、slot supervisor 暂停）
  - `175036c3e3` fix(facet-sprint): land against latest remote main from a dedicated worktree（显式 refspec + 独立 landing 工作树 + 并发 land 重试）
  - `ffaaf640eb` fix(tide-pump): resolve remote main ref explicitly when syncing pump tree（`tide-launch.sh` 6 处裸 `gitee/main` 改 `refs/remotes/gitee/main`）
  - `890b096885` feat(facet-sprint): branch packets from latest integration and auto-retry merge conflicts（基于最新集成分支建树、`merge_conflict` 自动重试 1 次、状态汇总修复）
- **泵运行态（2026-12-27 23:58 CST 观测）**：
  - launchd 单入口 `scripts/tide-launch.sh` pid 82224 存活；`~/.facet/dispatch/pump-mode` = `sprint`；`tide-sprint-supervisor.mjs` pid 82235 存活；泵树 `paas-tide-pump-wt` 已同步到 `890b096885`（含全部上述修复）。
  - 真实 sprint `sprint-20261227-222603`：旧 loop pid 82267（旧内存代码）在 14:26Z 拉起，因磁盘水位曾接近阈值触发 `paused_low_disk`，在跑完最后一个 running 包后于 15:46Z 退出（统计 42 integrated / 12 merge_conflict / 1 interrupted / 2 no_changes / 2 blocked / 141 queued）；supervisor 冷却 180s 后于 15:49:06Z 以 `reuse=true` 拉起新 loop pid 875，加载新代码复用同一记录、同一批包工作树与 session。
  - 新 loop 启动后自动把 12 个 `merge_conflict` 包排到队首重试一次：11 个重试成功转为 integrated，1 个（pkt-031，冲突在共享文件 `rbac/services/facet-host.json`）重试 1 次后仍冲突保留 `merge_conflict`；15:58:51Z 记录统计 49 integrated / 17 running / 129 queued / 1 merge_conflict / 2 blocked（pkt-025 缺在线 Windows 微信开发者工具、pkt-059 缺真实 LMS 挂载回执，均为真实外部阻塞并已记录原因）/ 2 no_changes。
  - 新 loop 的原生自动落 main 已生效：15:58:26Z 首次落入 `0e2d28f1e2201748976ba4d287b8ca2802b8333b`（`integration.landedSha` 与 `git ls-remote gitee refs/heads/main` 一致，`lastLandError=null`），此后远端 main 持续随完成包前进（15:58:50Z 起观测到 `f868c374bb`）。
  - 临时 land bridge（pid 35661）在旧 loop 阶段负责同步共享仓 `refs/heads/gitee/main` 并兜底 land；新 loop 原生 land 生效后已通过 stop 文件 + SIGTERM 停止，避免与原生 landing 工作树竞争（曾因并发操作同一 `workbenches/landing` 目录留下一条瞬时 `lastLandError`，桥退出后已恢复并清空）。
  - 磁盘：清除 12 个 merge_conflict 旧工作树后释放到 9502MB；新 loop 18 槽运行时 15:56 CST 可用 5901MB、15:58 CST 可用 5776MB（阈值 3000MB），integrated 包 worktree 继续自动回收；心跳 `~/.facet/dispatch/sprint.heartbeat` 持续更新（`phase=running`，`runnerPid=875`）。
- **遗留观察项（非阻塞）**：pkt-031 需后续以独立工作包/手工解决 `rbac/services/facet-host.json` 冲突；`blocked` 包（pkt-025、pkt-059）需外部依赖就绪后用 `--only` / `--force` 重跑。

## 2026-12-28 追补：低磁盘自愈 + Doubao CLI 本地存储 4MiB 根因

### 1. 低磁盘不再粘性暂停

- `6b0f3fda0d`：`facet sprint run/loop` 在磁盘低于水位时先走 `reclaimDiskNow()` 回收终态/失败干净/孤儿 worktree（修复 `worktreeChain` 一次 reject 永久毒化、cleanup 漏 `merge_conflict`/`verify_failed`/干净 failed），有活跃会话时轮询等其收尾并在回收后继续派发；只有无活跃可等仍不足才置 `paused_low_disk`。
- 2026-12-28 追加：`tide-sprint-supervisor` 在无存活 runner 且低磁盘时不再直接暂停，而是先执行 `facet sprint cleanup --id <latest> --dir <store>` 回收终态/孤儿 worktree，回收成功即继续拉起 loop。

### 2. 2026-12-28 00:00 全队列 ACP 失败的真实根因

- 重启新 loop 后全 18 槽迅速报 `facet: ACP "invalid argument"` 或 `MCP servers did not become ready in time`，67 个包被烧成 `failed`；直连 `doubao acp serve` 也复现 `session/new` 返回 `-32603 "invalid argument"`，而 `doubao -p` 正常。
- 根因：`~/Library/Application Support/doubao_cli/doubao-cli-pc-login/4149969592530720/db_storage.json` 达到 **4 MiB 上限**（4,186,650B，14,950 keys），Doubao CLI 写存储 `storage_error=5` → 每次 `session/new` 失败；其中大量 `acp:session:*` / `acp:choices:*` / `acp:conversation:*` 为历史 sprint 会话残留。
- 处置：备份 `db_storage.json.bak-20261228` 后修剪过期 `acp:*` 键，文件 4,186,650 → 1,765,962B（5,157 keys）；实测直连 ACP `session/new + prompt` 返回 `OK`，`facet chat --harness doubao` 返回 `{"ok":true,"text":"OK",...}`（~9s）。
- 防复发代码（本轮）：
  - 新增 `facet/cli/doubao-storage.mjs`：`db_storage.json` ≥ 3MiB 时备份 `.prune-bak` 并原子修剪未被任何活跃 sprint worktree（`.facet-acp-sessions.json`）引用的 `acp:session:*`、`acp:choices:*`、`acp:conversation:*`、`acp:failed*` 键；在 `sprint run/loop` 启动、supervisor 拉起 loop、熔断触发时调用。
  - `facet sprint` 系统级 ACP 故障熔断：`ACP "invalid argument"` 立即重排为 `queued` 不重试；`MCP servers did not become ready in time` 等瞬态重试耗尽/熔断时也重置 `queued`（清 attempts/sessionId 及干净 worktree 的会话映射）而不是 `failed`；窗口内默认 3 次即打开熔断，停止派发、立即修剪存储、sprint 置 `paused_systemic_acp`，supervisor 60s 后复用同一 sprint 续跑。
  - 队列恢复：真实 sprint `sprint-20261227-222603` 的 67 个系统性 `failed` 包（全部 worktree 已回收、无提交）重置为 `queued`（备份记录），待新 loop 加载修复后 18 槽重跑。