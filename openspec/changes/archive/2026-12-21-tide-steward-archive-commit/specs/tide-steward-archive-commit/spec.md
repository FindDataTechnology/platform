# tide-steward-archive-commit delta

## ADDED Requirements

### Requirement: steward 归档后必须把归档结果提交

steward 一次性脚本在 `openspec archive "$CH" -y` 成功之后、push 之前，MUST 把本次归档产生的改动
（`openspec/changes/$CH` 的删除、`openspec/changes/archive/<date>-$CH/`、`openspec/specs/`）用一次 commit 落库；
只 stage 本 change 相关路径，不得 `git add -A`。

#### Scenario: archive 后 commit 落库

- **WHEN** 6/8 `openspec archive "$CH" -y` 成功
- **THEN** 脚本执行 `git add openspec/changes/$CH openspec/changes/archive/<date>-$CH openspec/specs` 并 `git commit`
- **AND** `git status --porcelain` 中不再有该 change 的 ` D` / `??` 残留

#### Scenario: 归档前勾完 tasks.md

- **WHEN** 6/8 归档前 `$CHDIR/tasks.md` 仍有 `- [ ]` 未勾项
- **THEN** 脚本先把 `- [ ]` 勾为 `- [x]`（归档搬走的是勾完的版本），使 `openspec validate --archived` 不因 `incomplete tasks` 判 invalid

### Requirement: 2/8 clean guard 容忍上一回合的归档残留

`scripts/tide-run-backlog.mjs` 的 steward 2/8 clean guard MUST 把
` D openspec/changes/${CH}/…`、`?? openspec/changes/archive/*-${CH}/`、`?? openspec/specs/…`
视为上一回合归档残留（不 STOP(pre_existing_dirt)）。

#### Scenario: 归档残留不再挡住 2/8

- **WHEN** worktree 里只剩 ` D openspec/changes/<CH>/…` 与 `?? openspec/changes/archive/<date>-<CH>/`
- **THEN** 2/8 guard 不触发 `STOP(pre_existing_dirt)`