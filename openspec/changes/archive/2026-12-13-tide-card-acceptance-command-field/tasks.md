# 任务：tide-card-acceptance-command-field

- [ ] 1.1 plan 校验器归一 command → target（同 story-evidence-decl 的既有语义） — **verify**: 单测 + tpo 1.1 重跑三条命令
- [ ] 1.2 存量台账行修复：把已登记行里丢 command 的 command-succeeds 条目按 tasks.yaml 重新同步 — **verify**: `SELECT acceptance FROM task_ledger WHERE task_id='bl-tide-portable-onboarding--1.1'` 含 target
