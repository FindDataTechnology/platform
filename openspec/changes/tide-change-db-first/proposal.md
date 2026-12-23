---
stories: [us-tide-change-db-first]
lane: deep
---

# Proposal: tide-change-db-first

## Stories

- us-tide-change-db-first

## Why（2026-12-23，change 事务化 P4）

change 的「存在性」现在由 git 里的 `openspec/changes/<id>/` 目录决定，带来三类空转
（`docs/tide-change-batch-design.md` §7）：

- 立案必须先 commit 到 main、泵才看得见（12-23 fix-ci 立案事故：未 commit → 泵看不见）；
- `change dir missing`：09:49 巡检实测仍有 6 个活跃 change（`expose-tide-merge-admission`、
  `facet-task-conversations`、`snapshot-lineage-second-source`、`tide-no-orphan-subprocesses`、
  `tide-worktree-ownership`、`yizuo-story-evidence`）的卡挂在台账里但工作树找不到目录；
- 归档 sweep / pull-plan 从文件与 change-level mode 派生，状态源不唯一。

change 状态单一真源应是 PG：`changes(change_id, phase, blueprint_id, intent, acceptance,
files_union, created_at, updated_at, landed_sha)`；`openspec/changes/<id>/*` 是对该行的渲染
产物，不参与存在性判定（I4 不变量）。

## What Changes

1. **PG `changes` 表与存取层（新增 `lib/tide-change-store.js`；`scripts/tide-pg-migrate.sql`）**：
   状态机 `draft → planned → executing → verifying → landing → landed → archived`（旁路
   `cancelled`）；启动/首次读时从现有 `openspec/changes/*/`（含 archive）幂等回填，双写过渡期
   以 PG 为准。
2. **openspec 渲染（新增 `scripts/tide-change-render.mjs`）**：
   从 `changes` 行渲染 `openspec/changes/<id>/{proposal.md,tasks.md,tasks.yaml,.openspec.yaml}`，
   内容与现有文件等价且幂等；立案（planner / ci-reader / 人）只写 PG，不必先 commit 到 main，
   下一拍即可调度。
3. **调度读面切 PG（`scripts/tide-drive.mjs` / `scripts/tide-run-backlog.mjs`）**：
   change 发现、phase、卡面、`pull-plan.json` 均从 PG 派生；文件目录缺失不再等于 change
   不存在（消除 change dir missing 空转）；去掉 change-level mode 特判（first_dispatch /
   rework 并入 plan 派生）。
4. **回归测试 `scripts/test-tide-change-db-first.mjs`**（含旧实现红对照）：
   - 正例：仅写 PG 行（无 git 文件/未 commit），下一拍泵能发现该 change 并进入 first_dispatch，
     同时渲染出 `proposal.md/tasks.md/tasks.yaml` 等价内容；
   - 正例：回填幂等（跑两次结果一致）、旧文件缺失不影响调度、pull-plan 从 PG 派生且无
     change-level mode 判定；
   - 对照：恢复「只读 openspec 目录」旧实现，正例变红。
5. 不改语义：不拆 change、不做批内并行 / 合并队列（P2/P3）；`task_ledger` 继续承载卡。

## 判据（详见 acceptance.yaml）

- A1：`changes` 表为单一真源、openspec 由行渲染、立案免 commit（下一拍即可调度）。
- A2：去掉 change-level mode，pull-plan 从 PG 派生；旧 change 迁移幂等、行为等价。