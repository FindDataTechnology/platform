# 任务：ledger-repo-repoint

- [ ] 1.1 regate/gate 的 repo 回落（task.repo 不存在 → cwd → REPO_ROOT，detail 标 repoFallback） — **verify**: 单测 + 对 bl-tide-worker-commit-discipline 实跑
- [ ] 1.2 台账一次性 repoint（61 行 *-wt → 主树） — **verify**: `SELECT count(*) FROM task_ledger WHERE repo LIKE '%-wt'` = 0

## 注意

- 回落必须可见（detail），不许静默改变判据上下文。
