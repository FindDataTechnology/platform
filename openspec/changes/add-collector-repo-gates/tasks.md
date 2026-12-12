# 任务：add-collector-repo-gates

> 本文件是 `tasks.yaml` 的人读投影；派发只读 `tasks.yaml`。

- [ ] 1.1 collector 提交前过仓库门（lint-changed --files + check-locales，纯函数决策） — **verify**: node --test scripts/test-collector-gates.mjs
- [ ] 2.1 review：判据与 memo B5 对拍 — **verify**: notes/review.md 含「判据」
- [ ] 3.1 verify：openspec validate --strict
