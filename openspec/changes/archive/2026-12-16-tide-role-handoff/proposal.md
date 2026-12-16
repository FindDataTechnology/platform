---
stories: [us-tide-role-handoff-carries-context]
---

## Stories

- us-tide-role-handoff-carries-context — 岗位交接带上下文：打回原因/审核判词/交付摘要进下一岗的 prompt

# Proposal: tide-role-handoff — 岗位间任务交接机制（记忆/判词/交付文档三层）

> 用户 2026-12-15 goal：「优化 tide 岗位之间的任务交接机制，包括记忆交接和
> handoff 类的、蓝图类的、proposal 类的文档交接」。

## Why（交接缺口实测，2026-12-15）

现役 prompt 构造面（scripts/tide-run-backlog.mjs）逐岗检查后，三层交接各有一个洞：

1. **打回原因不进重做回合**：rework/force-redo 重派实施卡时，prompt 是
   `promptForSpec(spec)`——上一轮 reviewer 的 BLOCK reasons（wave_reviews 行，
   含 文件:行号）完全不出现在 prompt 里。重做岗盲跑，今晚实测多张 rework 卡
   重复踩同一个打回原因（如 role-write-fac 2.3 两轮同因）。
2. **审核判词不进验证岗**：verifier prompt 要求「逐条对拍」，但 reviewer 的
   wave_reviews 行（verdict/reasons）没有注入——验证岗要自己重新发现审核岗
   已经指出的问题面。
3. **交付摘要不进审核/验证岗**：review/verify 卡被 offer 时，实施卡的交付
   （改了哪些文件、gate 四检各自结果、convergence 声明）没有结构化通道——
   `card.source.tide.inputs` 字段存在（prompt 会原样打印）但**无人自动填充**，
   目前只能靠 plan 作者手写。
4. **会话级记忆无出口**：lane worker 的收敛声明（deliverable_observed /
   opening_only）只落台账事件，不形成「这个 change 我做到了哪、还差什么」
   的可读交接——escalation 换人时只有「上一轮末尾输出」的原始截断。fd-memory
   的 memory_handoff 协议（摘要/未决/下一步/动过文件）没有任何 tide 环节消费。

## What（四个交接面，各自可独立裁决）

### A. 判词回流：打回原因与审核判词进下游 prompt

- rework 重派实施卡时，自动从 `latestReviewFor(taskId)` 取最近 BLOCK 行，
  把 verdict+reasons（逐条 文件:行号）注入 prompt 的「上一轮打回原因」节。
- verifier 卡 prompt 自动注入同 change 的 reviewer 判词摘要（若存在）。
- 纯读注入，不改 gate 判据；env `TIDE_HANDOFF=0` 关闭作字节等价负例。

### B. 交付摘要自动填 inputs

- review/verify 卡被 offer 时，runner 自动把上游实施卡的交付摘要（changedFiles
  从 task.gate evidence、gate 四检汇总、convergence 声明）写成
  `card.source.tide.inputs` 的条目（已存在的 inputs 追加不覆盖）。
- 现役 `inputs` 字段与 prompt 打印逻辑复用，不新建通道。

### C. 会话收尾交接（handoff 协议接进 lane 生命周期）

- lane worker 收尾时（settle 前），runner 从台账合成一份结构化交接
  （做了什么/未决/下一步/动过文件——对齐 fd-memory 的 memory_handoff 形态），
  落 `openspec/changes/<change>/notes/handoff-<taskId>-<ts>.md`。
- 下一岗（review/verify/rework/escalation）prompt 自动带该文件路径
  （复用 rowLines 的 READ THESE FIRST 面）。
- 失败回合也落（BLOCKED + 解除条件），供接续者第一分钟进入情境。

### D. 蓝图/proposal 文档交接（change 树内的交接面）

- dispatch 时若 change 的 proposal.md 有未决问题节（`## Open Questions` 或
  蓝图 links），把该节内容注入所有卡 prompt 的「上游未决」节。
- 交付完成时（change 全 done 前最后一张卡），把「本 change 对蓝图故事的
  兑现状态」写进 notes/ 并登记进归档注释（archive-sweep 已有提交面）。

## 验收判据

1. A：构造一个 task 有 BLOCK 判词的台账 fixture，重派后 prompt 含 reasons
   原文（文件:行号）；`TIDE_HANDOFF=0` 时 prompt 字节等价于现役。
2. B：review 卡被 offer 后 `card.source.tide.inputs` 非空且含上游 changedFiles
   路径；手写 inputs 不被覆盖（追加）。
3. C：任一卡 settle 后 `openspec/changes/<change>/notes/handoff-*` 存在且含
   四节（做了什么/未决/下一步/动过文件）；下一岗 prompt 引用该路径。
4. D：proposal 含 `## Open Questions` 的 change 派发后，每张卡 prompt 含该节
   内容；无该节时 prompt 字节等价。
