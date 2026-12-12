# 任务：add-ci-flake-rerun

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。

- [ ] 1.1 快照 CI 真红前先自动 rerun 失败 job 一次（读面守卫 + 纯函数决策） — **verify**: node --test scripts/test-tide-ci-rerun.mjs
- [ ] 2.1 review：判据与 memo B2 对拍 — **verify**: notes/review.md 含「判据」
- [ ] 3.1 verify：openspec validate --strict