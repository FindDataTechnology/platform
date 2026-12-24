# Addendum 2026-12-25 — opt-in merged-orphan cleanup

在 `tide-direction-residue` 首次收口实跑后，仍有 4 个无对应 change/PG 行、但 HEAD 已在主子树祖先链上的历史 drive/fix worktree（`ci-red-20261223`、`fix-env-gated-only-gate-20261224`、`fix-retro-gate-metrics-20261225`、`commitment-chain`）。它们不满足终态 disposition 条件，但分支提交已全部并入 main，只剩工作树和未提交 notes。

为了不在内核里放宽 `unknown_change = skip` 的默认安全边界，追加显式 opt-in：

- `tide direction residue list|plan|apply --include-orphan-merged`：仅当该选项显式出现、且 `git merge-base --is-ancestor <HEAD> <main-tip>` 为真（main-tip 解析顺序 `TIDE_RESIDUE_MAIN_REF` → `gitee/main` → `origin/main` → `main`）时，无主树才判 `archive-remove` / `orphan_merged`。
- 清理动作仍走同一安全链：先写 residue 快照（manifest 记 `orphanMerged`/`mergedIntoMain`）、再钉 `refs/tide-residue/orphan-<slug>/<ts>`、保留分支，最后移除 worktree；PG `direction_residue_events` 记合成 `changeId=orphan:<slug>`。
- plan 与 apply 都必须带 `--include-orphan-merged`，apply 还会重校验 fresh `mergedIntoMain`；选项缺失、fresh 不再 merged、live/locked 时 fail-closed skip。

测试：`node --test lib/direction-residue.test.mjs scripts/test-tide-direction-residue.mjs`（11 pass）。蓝图 `us-tide-direction-residue` 增补 A4，tide 蓝图升 v57。