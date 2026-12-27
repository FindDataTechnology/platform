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
- **自动落 main**：
  - 新增 `landIntegration` / `facet sprint land --id <id> [--remote gitee] [--verify-command ...] [--no-push]`：准备集成分支 worktree → 可选验收 → `git fetch <remote> main` → 若远端 main 领先则 `merge --no-ff --no-edit <remote>/main`（冲突时 abort 并记录 `integration.lastLandError`）→ `git push --no-verify <remote> HEAD:refs/heads/main`；记录 `landedSha` / `landedAt` / 每包 `landedAt`。
  - `run` / `loop` 支持 `--auto-integrate --auto-land --land-remote gitee`：每包合入集成分支后立即尝试落 main（失败只记 `lastLandError`，不丢集成分支、不影响后续包）；循环结束再兜底 land 一次。
  - `sprint loop` 复用已有记录时会补集成/补 land 上一轮已提交但未集成的 `awaiting_integration` 包（后处理 `postIntegrate` / `postLand`）。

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

- `docs/tide/fast-sprint.md` 更新命令、磁盘保护、瞬态重试、崩溃恢复、自动落 main、泵模式切换与当前边界。
- `test/facet-sprint.test.mjs` 新增 4 个测试：瞬态 ACP/MCP 失败同会话重试、stale `running` 转 `interrupted` 并用「继续」、低磁盘闸暂停建树、`auto-integrate + auto-land` 推远端 main 并回收 worktree（另把 loop 补位测试的慢包时长从 500ms 调到 1500ms 降低抖动）。
- 新增 `test/tide-sprint-supervisor.test.mjs`：验证 supervisor 拉起 18 槽 loop（含 `--auto-integrate --auto-land`）、写心跳、切 `tide` 模式后不再新建 sprint。

## 验证

```bash
node --test test/facet-sprint.test.mjs          # 9/9 pass
node --test test/tide-sprint-supervisor.test.mjs # 1/1 pass
node scripts/tide-slot-supervisor.test.mjs      # pass（既有测试）
node scripts/check-no-workspace-absolute.mjs    # 0 new findings
node node_modules/@biomejs/biome/bin/biome check facet/cli/sprint-commands.mjs test/facet-sprint.test.mjs scripts/tide-sprint-supervisor.mjs test/tide-sprint-supervisor.test.mjs  # 0 errors
bash -n scripts/tide-launch.sh && bash -n scripts/tide-slot-supervisor.sh  # OK
```

真实泵接管验证见下方「部署与实证」。

## 部署与实证

（执行后补：gitee/main 提交、pump 树同步、launchd 重启、sprint.heartbeat / runner 进程 / 新 sprint 记录 / 磁盘水位 / 首个包落 main 结果。）