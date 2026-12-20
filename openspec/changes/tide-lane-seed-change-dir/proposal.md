---
stories: [us-tide-lane-seed-change-dir]
---

## Stories

- us-tide-lane-seed-change-dir

# Proposal: tide-lane-seed-change-dir — lane worktree 缺 change 目录时从派发源树补齐，不再 change dir missing

## Why（2026-12-19 13:37–14:00 巡检 #7 实测）

- 巡检 #5/#6 立项的两个 change（`tide-budget-backfill-task-id`、`tide-story-gate-reads-main`）12:55:52 /
  12:56:03 被 drive first_dispatch 派发后，`tide-run-backlog` 在隔离 worktree
  （`~/finddata/paas-tide-drive-budget-backfill-task-id-wt` / `…-story-gate-reads-main-wt`，HEAD 7c9088b6a）
  里为 4/4 张卡打出 `(⚠ change dir missing)`（`/tmp/drive-budget-backfill-task-id.log`、
  `/tmp/drive-story-gate-reads-main.log`）。同形命中还有 #2 的 `tide-interrupted-task-resume`
  （`/tmp/drive-interrupted-task-resume.log` 4/4 张）与 #4 的 `tide-ghost-change-dispatch-guard`
  （`/tmp/pull-slots.log:10255` 4/4 张）。
- 实查：这两个 change 目录只在主树工作区里、未跟踪——`git -C ~/finddata/paas-tide ls-files
  openspec/changes/tide-budget-backfill-task-id | wc -l` = 0，而主树目录里有 proposal.md / tasks.yaml /
  acceptance.yaml / .openspec.yaml / specs/；隔离 worktree 的 `openspec/changes/<id>/` 下只剩 gate 写的
  `notes/verify-*.md`（`ls -la ~/finddata/paas-tide-drive-budget-backfill-task-id-wt/openspec/changes/tide-budget-backfill-task-id/`
  只有 notes/）。正常已提交进 main 的 change（如 tide-archived-change-readibility，`git ls-files` 5 个文件）不会缺。
- 代码不一致：`scripts/tide-run-backlog.mjs` 3744/3763 行 `planRootRepo`（脚本所属 orchestrator 树）优先读
  tasks.yaml —— 计划读得到、卡也建得出来；但 4216–4217 行 `changeDir = path.join(repoRoot, openspecRoot,
  "changes", change)` / `hasSpec = existsSync(changeDir)` 只看 `--repo`（lane worktree）→ `hasSpec=false`：
  worker 提示词里 `Read openspec/changes/<id>/{proposal,design,tasks,specs} first` 指向不存在的文件、
  `whitelistFor(changeDir)` 派生范围为空、gate 的 openspec 校验在 worktree 里无目录可读。
- 另有连带：在途的 `tide-ghost-change-dispatch-guard` 1.1 一旦合并，`tide-run-backlog` 对
  `change_dir_missing` 要具名拒绝（非 0 退出、不建卡）——未落 main 的新立项 change 会从「降级带警告跑」
  变成「彻底派不动」。
- 已查：无现存 change 覆盖（`openspec/changes` 与 archive 均无 lane seed / change dir 相关条目；
  `tide-ghost-change-dispatch-guard` 管的是「哪都没有目录的幽灵 change」，不解决「源树有、lane 树没有」）。

## What Changes

1. **新增 `lib/lane-change-dir.js`**：`seedLaneChangeDir({ repoRoot, planRootRepo, openspecRoot = "openspec", change })`
   —— 当 `repoRoot/openspec/changes/<change>` 不存在、而 `planRootRepo/openspec/changes/<change>` 存在时，
   把后者「计划面」文件复制进 lane worktree：`.openspec.yaml`、`proposal.md`、`tasks.yaml`、`design.md`、
   `acceptance.yaml`、`specs/`（递归）；`notes/` 不复制。返回 `{ seeded: true, files: [...] }`。
   目标目录已存在 → 不动（`{ seeded: false, reason: "exists" }`）；两处都没有 → `{ seeded: false, reason: "missing" }`
   （不建空目录，不改既有 change_dir_missing 语义）；`repoRoot === planRootRepo` → `{ seeded:false, reason:"same_tree" }`。
2. **`scripts/tide-run-backlog.mjs` 接线**：在 4216 行计算 `hasSpec` 之前对每个 change 调一次
   `seedLaneChangeDir`（`planRootRepo` 已于 3744 行算好）——补齐后 `hasSpec` 自然为 true：提示词里要读的
   proposal/tasks/specs 真实存在、`whitelistFor` 有派生范围、gate 的 openspec 校验读得到；补了就在 stdout 记一行
   `[tide-run-backlog] <change>: change dir 从派发源树补齐（N 个文件）`，没补不吭声（缺失警告照旧）。
3. **新增 `scripts/test-lane-seed-change-dir.mjs`**：临时目录夹具（`mkdtemp`，不碰真实台账/真实仓）
   + 突变自证（去掉复制 / 改成覆盖已有目录 → 用例红）。

## Out of scope

- 不改 gate 判词口径（openspec 检查仍只看 wt 里的 change 目录——补齐之后它就能读到）。
- 不给「两处都没有」的幽灵 change 造目录（那是 tide-ghost-change-dispatch-guard 的拒绝面）。
- 不 `git add/commit`（补齐文件在 lane 树里保持未跟踪，由 steward 合并流程照常处置）。

## 验收口径（可红可绿）

- `node --test scripts/test-lane-seed-change-dir.mjs` 三夹具全绿（A1 补齐且 notes 不复制 / A2 已存在不覆盖 /
  A3 两处都没有不建目录），突变自证红。
- `openspec validate tide-lane-seed-change-dir --strict` 过。