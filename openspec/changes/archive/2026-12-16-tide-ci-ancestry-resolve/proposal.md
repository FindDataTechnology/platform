---
stories: [us-tide-verify-evidence-not-verdict]
---

# Proposal: tide-ci-ancestry-resolve

## Why（2026-12-14 实测量化）

卡级 `ci` 判据只认「**恰好被某刀快照 commit message 提及**」的 commit
（`server/tide-gate-probes.js` 的 `mapThroughSnapshot` 用 commit message 前缀匹配）。
当夜实测：**67 张卡同一轮判 `ci: unknown`**，原因全部是「卡的交付 commit 在已切快照
的基线之后 / 从未被快照 message 提及」——每次都要等下一刀快照才能解，而下一刀又
产生新的同类卡。这是系统性的判定饥饿，不是偶发。

本地 git 历史（`git fetch gitee` 后）完整拥有这些 commit，`git merge-base --is-ancestor`
能确定性回答「该 commit ⊆ 某已绿快照基线」。判据源本来就在本机，只是 gate 没用它。

## What Changes

`server/tide-gate-probes.js` 的 ci 判定加**本地 ancestry 回落**（在现有
snapshot-message 映射之后、unknown 之前）：

1. 取「最近一个**已绿**快照的基线 commit」（快照仓 BUILD-INFO.baseCommit 或
   commit message 里的 gitee sha——两者都已在现有代码路径上可读）。
2. 若卡交付 commit 是该基线的祖先（`git merge-base --is-ancestor`，在 gate 的
   仓库 cwd 执行），按该快照的 CI 结果给 verdict，detail 标注 `resolvedVia: ancestry`。
3. 非祖先（真没进快照）仍判 unknown——绝不把「没测过」说成「过了」。

## 判据

- 负例：交付 commit 不在任何已绿快照基线内 → 仍 unknown（守卫 criterion-must-fire）。
- 正例：当夜实测的一张 ci:unknown 卡（其 commit 是快照基线祖先）→ verdict 按绿快照给出。
- 不得改变 snapshot-message 主路径的行为（先映射后回落）。
