# 任务：tide-worker-commit-discipline

- [x] 1.1 design 裁决（A/B/C 三选一，建议 A：collector 自动提交 + 白名单过滤先于提交）— **verify**: design.md 落定并写明对 merge-steward 收编流程的影响
- [x] 1.2 按裁决实现 — **verify**: 集成测试：worker 只改文件不 commit → gate pass 后 worktree 有白名单内的 commit（A）/ 或 gate 刀红（C）
- [x] 1.3 b7 的三条事实链作回归背景写进 notes — **verify**: notes 存在且引用 295d77b/0955c12/bbfb156

## 注意

- 自动提交（A）必须先按 file_whitelist 过滤：把越界文件补进 commit 是比「不提交」更坏的形态。

## 证据

1.1 裁决 = **A**，落在 `openspec/changes/tide-worker-commit-discipline/design.md`
（「裁决」节判 B/C 为什么不够，「对 merge-steward 收编流程的影响」5 条：收编者拿到
分支上的 commit / steward 不再代提交 / 越界文件成为显式证据 / subject 可追溯 / 不动
merge 准入的四项判据）。

1.2 实现全部在 `scripts/tide-run-backlog.mjs`（`server/tide-gate.js` 未改——C 被否）：

- `parsePorcelainZ` :133（`-z` 解析：中文路径与改名都不丢）
- `readDirtyEntries` :154（真 git 读 worktree）
- `shouldCommitDelivery` :175（pass / env_gated_pending+codeableVerified；block/unknown 不提交）
- `planDeliveryCommit` :190（**白名单过滤先于提交** + 基线脏 + 脚手架 + 改名 + change 目录恒在范围内）
- `commitDelivery` :232（`git add -A -- <pathspec>` → `git commit -- <pathspec>`；署名
  `tide-collector`，`commit.gpgsign=false --no-verify`；detached HEAD 拒提交 :249）
- `dirtyNow` :1182（基线改用同一 `-z` 解析器——否则中文名基线串与提交规划的原串永不相等）
- 回滚开关 :1223（`--auto-commit off` / `TIDE_AUTOCOMMIT=off`）
- 基线在 worker 动手**之前**取样 :1263（lazy 取样会把 worker 自己的文件算成
  `pre_existing_dirt`，实测一整个 run 一个 commit 都建不出来）
- 调用点 :1295（gate 之后、`claims.release` 之前）

验收测试（白名单不含 `test/`，故落在 change 自己的目录）：
`openspec/changes/tide-worker-commit-discipline/verify/auto-commit.test.mjs`

```
$ node --test openspec/changes/tide-worker-commit-discipline/verify/auto-commit.test.mjs
✔ 白名单先于提交：越界文件绝不进 commit 计划，且逐条记原因
✔ 基线脏（并行会话的在途改动）不算本卡交付——即便它在白名单里
✔ collector 自己的脚手架（.facet* / .e2e-store / node_modules）不进 commit
✔ change 自己的目录（tasks.md 勾选面）恒在范围内
✔ 改名：pathspec 带原路径（否则 commit 里留副本）；原路径越界就整条不动
✔ subject 带 taskId，可追溯到卡
✔ 只有 pass / env_gated_pending(codeable 已验) 允许提交
✔ porcelain -z 解析：中文路径与改名都不丢
✔ 真 git：越界文件不进 commit，白名单文件进 commit，worktree 不留脏
✔ 真 git：gate 未 pass → 一个 commit 都不建（失败/未判的交付不洗白）
✔ 真 git：worktree 干净 → 不建空 commit；只有越界改动 → 同样不建
✔ 真 git：另一会话已 git add 的文件不被本卡顺手带走（只 commit 点名路径）
✔ 真 git：detached HEAD → 不建 commit（不挂在分支上的提交等于没交付）
✔ 真 CLI：worker 改文件不 commit → gate pass 后分支上是白名单内的 commit
ℹ tests 14 / pass 14 / fail 0
```

红绿对照（把「自动提交」关掉 = b7 的形态，真 CLI 那条必须红）：

```
$ TIDE_AUTOCOMMIT=off node --test openspec/changes/tide-worker-commit-discipline/verify/auto-commit.test.mjs
✖ 真 CLI：worker 改文件不 commit → gate pass 后分支上是白名单内的 commit
ℹ tests 14 / pass 13 / fail 1
```

受影响既有集成测试（run-backlog 派发/预算面，确认未被带坏）：

```
$ node --test test/tide-budget-enforcement.test.mjs
✔ 超限拒绝：--limit 4 + maxLive 3 → 第 4 条留 offered，refusal 入表
✔ 成功路径：每条任务 open 后终态关闭（无 open 行残留）
✔ 宽预算：既有派发行为不变——全部任务派发、零拒绝
ℹ tests 3 / pass 3 / fail 0
```

真 CLI 用例的真跑面：真 `scripts/tide-run-backlog.mjs` 进程、真 temp git 仓、真 gate
（四项判据）、真 `git commit`，并断言开跑前 `HEAD == base`；只把外部工具打桩
（facet = worker 本体、openspec = strict 判据、CI = verdict 文件）——与本仓既有
`test/tide-budget-enforcement.test.mjs` 的 fixture 手法一致。

1.3 notes：`openspec/changes/tide-worker-commit-discipline/notes.md` 引用
`295d77b` / `0955c12` / `bbfb156` 三条事实链（并注明它们属 b7 的 jobseeker 仓，
在本仓 `git log` 解析不到，属预期）。
