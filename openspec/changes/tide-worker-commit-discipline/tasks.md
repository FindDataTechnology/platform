# 任务：tide-worker-commit-discipline

- [ ] 1.1 design 裁决（A/B/C 三选一，建议 A：collector 自动提交 + 白名单过滤先于提交）— **verify**: design.md 落定并写明对 merge-steward 收编流程的影响
- [ ] 1.2 按裁决实现 — **verify**: 集成测试：worker 只改文件不 commit → gate pass 后 worktree 有白名单内的 commit（A）/ 或 gate 刀红（C）
- [ ] 1.3 b7 的三条事实链作回归背景写进 notes — **verify**: notes 存在且引用 295d77b/0955c12/bbfb156

## 注意

- 自动提交（A）必须先按 file_whitelist 过滤：把越界文件补进 commit 是比「不提交」更坏的形态。
