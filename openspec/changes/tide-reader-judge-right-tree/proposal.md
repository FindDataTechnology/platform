---
story: none
story_exempt_reason: "纯工具/测试基建：判官树选择缺陷修复——恢复既有故事 us-tide-verify-evidence-not-verdict 已覆盖的判词正确性；测试基建类（不改调度可感知行为，只改一次判官轮的时机选择）"
---

# Proposal: tide-reader-judge-right-tree — 批量重判必须在「交付可达的树」上跑判据

## Why（2026-12-14 17:23 实锤）

tide-ci-reader 的批量重判对 ready 卡取 `mergedSha = git log -1 HEAD -- openspec/changes/<change>/`
即「最后一次碰该 change 目录的提交」——但那只可能是 **plan 提交**（tasks.yaml 改动），
不是交付提交。随后 `tide-regate --merged <sha>` 在主树上跑 acceptance：

- pool 1.5/3.1 的交付（`scripts/tide-pool-shadow-compare.mjs`）在 **lane 分支**、
  从未进主树 → 主树上 `node --test scripts/tide-pool-shadow-compare.test.mjs`
  必然 fail → 判 `block/acceptance`。
- 我在 lane worktree 里复跑同一命令：14/14 全绿。**判据真、树错**。
- 复现：`node scripts/tide-regate.mjs bl-tide-task-pool--1.5 --merged 4f8f62c --dry-run`
  → block/acceptance fail。同一批受影响的还有 tiering 1.x、suite 1.x 等所有
  「交付在 lane、等 ci」的卡。

后果：**每次批量重判会把等待中的卡集体误判为真欠账**，进 rework 白烧返工轮，
并在台账留下假 block 判词——这是「25 张真欠账」里一部分的真实来源。

## What

批量重判的判词树选择规则：

1. **卡在其 lane worktree 仍可达**（worktree 存在且卡交付提交在 lane HEAD 祖先链）
   → 在 lane worktree 上跑 acceptance（worktree 模式，现状路径）；ci 仍用快照判。
2. **lane 已回收但交付已合入主树**（卡交付 commit ∈ 主树 HEAD 祖先链）→ merged
   模式，mergedSha = **卡自己的交付提交**（card.source.tide 的记录），不是
   「最后碰 change 目录的提交」。
3. **两者都不可达**（lane 回收、交付未合并）→ 判 `unknown(judge_tree_unreachable)`
   并留事件，**MUST NOT 判 block**——判不出不是有罪。

## 验收判据（负例先行）

- 正例：pool 1.5 的复现场景——交付在 lane → acceptance 在 lane 上跑，pass。
- 负例：交付在 lane、lane 被回收、主树不含交付 → MUST 出 unknown(judge_tree_unreachable)，
  MUST NOT 出 block/acceptance。
- 负例：真欠账（交付在 lane 且 lane 上测试真红）→ 照常 block。
