# Proposal: 硬化 tide runner 生命周期（3 个可用性缺陷）

## Why（2026-12-11 派发 c1 两条 change 时实测撞出）
派发过程中连续撞 3 个缺陷，都让「实施岗跑不顺」：
1. **runner 被 kill/异常退出 → active claim 不释放 → 拒重派**：`tide-run-backlog` 的 turn 被外部 kill（或崩溃）后，`task_claims` 的 active claim 残留，下次 dispatch 报「旧任务仍有 active claim (claim_active)，拒绝重派」，只能手动 `tide cancel <taskId>` 才清。runner 的退出路径（SIGTERM/异常/超时）应释放自己持有的 claim。
2. **`tide-notify` cancel 路径 NullPointer**：`tide cancel` 时 `notifyTerminal(getDb(), ...)` 在 CLI 上下文 `getDb()` 返 null → `db.prepare` 崩（`Cannot read properties of null (reading 'prepare')`）。best-effort 契约应 guard：`if (!db) return`。
3. **REPO_IN_FLIGHT 误伤刚提交的干净树**：仅凭「recent commit <120s」判 in-flight，而刚 set up 的干净 worktree（proposal 提交）也触发，须 `--allow-in-flight`。应结合「脏文件数」判：recent commit 但 0 脏文件 = 不是活跃编辑。

## What Changes
- runner 生命周期：dispatch 的 turn 进程在 SIGTERM/SIGINT/异常/超时退出前，调用 ledger 的 claim-release（幂等）。
- `notifyTerminal`：db null 时静默 return（best-effort，不崩 cancel）。
- `REPO_IN_FLIGHT` 判定：recent commit + 脏文件数 > 0 才判 in-flight；0 脏文件 + recent commit 放行（干净新树）。

## Impact
纯 tide 自身可用性/健壮性，不动业务路径。每条有单测（claim 释放、notify null、in-flight 脏文件判据）。

## 判据（先红后绿）
1. kill 一个 running turn → 该 task 的 active claim 在 5s 内释放 → 可立即重派（不需手动 cancel）。
2. `tide cancel` 一个无 db 上下文的 task → 不抛 notify 异常，输出正常。
3. 干净但 recent-commit 的 worktree → 不触发 in-flight 拒绝；有脏文件的 recent-commit → 触发。
