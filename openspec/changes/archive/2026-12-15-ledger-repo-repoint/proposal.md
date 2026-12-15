---
story: none
story_exempt_reason: "台账 repo 字段回落（F1）——机制面"
---

# Proposal: ledger-repo-repoint

## Why

台账 61 行 task_ledger.repo 指向已删除的 worktree（*-wt 路径）。收编后 regate 在
「openspec root missing」上判不出，今晚手改 repo 字段 4 次（F1，见
.scratch/tide-self-findings-2026-12-12/FINDINGS.md）。

根因：repo 字段在派发时固化，worktree 生命周期（rds lane 收编纪律 = worktree remove）
结束后没有任何机制回落。

## What Changes

regate/gate 在 task.repo 目录不存在时回落顺序：① cwd ② 主树检出（开放波的
repo 或 REPO_ROOT），并在 gate detail 标注 `repoFallback`；台账层可选一次性迁移
（本 change 顺手跑一遍 repoint 61 行）。

## 判据

- 单测：repo 指向不存在目录 → gate 用主树跑、detail 有 repoFallback
- 实跑：`node scripts/tide-regate.mjs bl-tide-worker-commit-discipline` 在不手改
  repo 的情况下不再报 openspec root missing
