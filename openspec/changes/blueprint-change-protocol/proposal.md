---
stories: [us-tide-blueprint-drives-itself]
---

## Stories

- us-tide-blueprint-drives-itself

# Proposal: blueprint-change-protocol

## Why（用户 2026-12-14 深夜点题）

「蓝图如果变化了，change 和后续过程的变化，到底应该走什么机制，或者进行大范围的
蓝图变更的时候，怎么处理合适」。

现状盘点（已建的 / 缺的）：

**已有半截**：
- `lib/blueprint-impact.js`（tide-blueprint-change-impact 1.1/2.1/2.3 已交付）：
  纯函数 `impactReport`——两份蓝图之间的 added/removed/changed/rename 候选、
  悬空关系、哪些 change 的证据因此失效。**只算只报，这是对的**。
- 双侧登记 `changes --strict`（RELATION_ONE_SIDED / RELATION_STORY_UNKNOWN 红）。
- 故事证据哈希：story 的 scenarios 变了 → `criteriaHash` 不匹配 → 挂它的
  change 的证据自动失效（story-verdict.js 已实现，但**没人主动触发复判**）。
- storyGaps 计量进 drive 日志 → proposer pump 消化「无载体故事」。

**缺的（本 change 补）**：
1. **处置协议**：story 被删/改后，挂它的 change 现在只会被 `changes --strict`
   报红——没有「复审并三选一（重挂 / 豁免 / 退役）」的机制，红着红着就被无视。
2. **分档**：增补（A）/ 修订（B）/ 重写（C）需要的处置完全不同，但没有任何
   机器判据区分它们；career v1→v4 三次重写（v1-v3 只在 history 里作废声明）
   就是无协议状态下的历史样本。
3. **重写硬门**：大范围重写（删 >0 条 story 或改动比例 ≥30%）应当**由
   openspec change 携带**并附影响面报告——蓝图变更本身走 tide 流水线，而不是
   直接改文件。这是「以后依靠 tide 迭代」闭环的一块。

## What Changes

- **分档判据（纯函数 `blueprintTriage`）**，输入 impactReport：
  - **A 增补**：removed=0 ∧ changed=0 → 无需任何 change 处置（新故事进
    storyGaps 泵，已有机制接手）。
  - **B 修订**：removed=0 ∧ changed>0 ∧ (changed/总量)<30% → 每个受影响载体
    change 标 `recheck`（复判其证据；哈希失效会自动红 ci 面，复审=重跑 verify）。
  - **C 重写**：removed>0 ∨ 改动比例≥30% ∨ jaccard<0.5 → 每个受影响载体标
    `reattach | exempt | retire` 三选一（**必须显式裁决**，不可默认通过），
    且蓝图改动必须由 openspec change 携带（proposal 附影响面报告）。
- **`tide blueprint triage --from <ref> --to <ref>`**：CLI 面——读两版蓝图 →
  impactReport → blueprintTriage → 人读版（档位 + 每个受影响 change 的一行
  处置要求）+ `--json`；exit 0=A 免处置，2=B/C 有待裁决项（判不出不是通过）。
- 与既有 change 的边界：impact 命令本体（渲染 impactReport）归
  tide-blueprint-change-impact 2.2；本 change 只交付分档与处置协议，不重复
  其实现——triage 直接消费 lib 的纯函数。

## 判据

1. 单测：A/B/C 三档的正负例（career v1→v4 形态= C；只加故事= A；改一条
   scenario= B）；处置动作与载体 change 一一对应，无遗漏无重复。
2. 真跑：对真实仓跑 `tide blueprint triage --from gitee/main~N --to gitee/main`
   输出可解析；空 delta 时 exit 0 且无输出噪声。

## 不做

- 不自动改 change/蓝图：triage 只产出**处置要求**，执行仍走 tide 的
  implement/review 卡片（蓝图变更不例外）。
- 不做 rename 自动映射：renameCandidates 仍是候选（impactReport D2 的纪律）。
