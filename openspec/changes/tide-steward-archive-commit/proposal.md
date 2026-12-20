---
story: none
story_exempt_reason: "纯工具/测试基建：tide steward 合并回合收尾（openspec archive 后不 commit、tasks.md 勾选、archive 残留清理）——机制面，产品故事由 tide 蓝图另行承接"
---

# Proposal: tide-steward-archive-commit — steward 归档后把 archive 状态提交掉并把 tasks.md 勾完

## Why（2026-12-20 09:37–09:55 巡检 #28 实测）

`bl-add-facet-pack-dashboard-ia--merge` 与 `bl-add-agent-harness-layer--merge` 两张 merge 卡进入死循环（09:27 / 09:33 / 09:44 反复重建波次：created → offered → gate=block → wave_forced_closed → `tide inspect` `stale_merge_unblocked` → ready → 再派）。

- 两张卡 worktree 都停在「已归档、未提交」状态：`git status --porcelain` = 92~184 个 ` D openspec/changes/<CH>/…` + 2 个 `??`（`openspec/changes/archive/2026-12-20-<CH>/`、`openspec/specs/<cap>/`）。
- gate `openspec` 判 fail，证据（task.gate detail）：
  `archived entry 2026-12-20-add-facet-pack-dashboard-ia is invalid`，
  `output: [{"level":"ERROR","path":"tasks.md","message":"6 incomplete tasks (0/6 completed)"}]`。
- 根因一：steward 一次性脚本（`scripts/tide-run-backlog.mjs` `stewardOneShotScript` 6/8 → 7/8）在 `openspec archive "$CH" -y` 之后**没有 commit**：
  归档产生的 change 目录删除 / archive 目录 / specs 改动全留在工作树里未跟踪，下一次 gate 读到半套状态 → `openspec` fail。
  对比 `scripts/tide-archive-sweep.mjs:271-275`：archive 之后 `git add openspec/changes/<cid> openspec/changes/archive/<archName>` + `git commit`。
- 根因二：openspec 的 `validate --archived` 把「tasks.md 全部勾完」当 valid 条件，而 tide 流程的完成判据是 tasks.yaml 的卡（tasks.md 的 `- [ ]` 没人勾）：
  归档后 `6 incomplete tasks (0/6 completed)` → archived entry 永远 invalid。
- 根因三（#25 热补的 2/8 clean guard）：只滤 `?? …/notes/`、`[AM?]{1,2} +openspec/changes/<CH>/` 等，
  不覆盖 ` D openspec/changes/<CH>/…` 与 `?? openspec/changes/archive/<date>-<CH>/`、`?? openspec/specs/<cap>/` → 上一次归档残留会把下一回合 2/8 直接 STOP(pre_existing_dirt)。
- 巡检 #27 已手工清理过这两张卡的 worktree（abort merge + checkout + mv 残留），不到 1 小时又回到同态 → 必须机制修。

## What Changes

1. `scripts/tide-run-backlog.mjs` `stewardOneShotScript`：
   - 6/8 `openspec archive "$CH" -y` 成功后：把归档 change 的 `tasks.md` 里未勾的 `- [ ]` 勾成 `- [x]`（归档前在 `$CHDIR/tasks.md` 上做，保证 archive 搬走的是勾完的版本）；
   - 新增 6.5/8：`git -C "$REPO" add openspec/changes/$CH openspec/changes/archive/<date>-$CH openspec/specs` + `git -c user.name=tide-steward -c user.email=steward@local commit -q -m "tide(<changeId>--merge): archive <CH>"`（只 stage 本 change 的路径，绝不 `-A`）。
2. 2/8 clean guard 正则补两条：容忍 ` D openspec/changes/${CH}/` 与 `?? openspec/changes/archive/*-${CH}/`、`?? openspec/specs/` 的历史残留（视为「上一回合归档残留」，由 6.5 提交吸收）。
3. `scripts/test-steward-probe.mjs` 增用例：脚本含 commit 步与 tasks.md 勾选步；guard 对 ` D openspec/changes/<CH>/`、`?? archive/…-<CH>/` 不 STOP。

## Acceptance

- 既有 `node --test scripts/test-steward-probe.mjs` 全绿，并新增上述断言（改前必红）。
- `openspec validate tide-steward-archive-commit --strict` 通过。