---
story: none
story_exempt_reason: "提案产线机制面（提案岗第四发现轴：场景证据缺口）；产品故事由 tide.yaml/us-tide-blueprint-drives-itself 另行承接"
---

# Proposal: proposer-scenario-evidence-axis

## Why（2026-12-18 实测）

提案岗有三条发现轴（无蓝图领域 / 深度缺口 / 无载体故事），但**「已挂 change 却缺场景证据」这种形态没有泵**：

- board 现状：39 条 ready 故事属于这一类，其中 tide-dashboard 一批 11 条故事 33 个场景完全无证据——`tide-dashboard-story-evidence` change 只声明了 6 个场景就归档了，探针里剩 33 个 TODO 桩没人接；
- tide 第四批 batch3（18 场景）靠人工逐条补，做完即停，没有下一批；
- 提案岗的 `storyGaps` 只数「links.changes 为空」的故事，缺证据的故事不在任何一轴里。

用户 2026-12-18：「你自己盯着他们的实现」「推进到完全处理」——这个缺口会让「完全处理」永远差一截：上一批证据 change 归档后，无人续立下一批。

## What Changes

1. **drive 的 gap scan 增加第四轴 `evidenceGaps`**：按产品统计「已挂 change 但场景 covered=false」的故事数与场景数（读 `tide-blueprint board --json` 的同一判据，`lib/story-verdict.js` 聚合器）。
2. **proposal_suggestions 事件携带 `evidenceGaps`**（与 gaps/depthGaps/storyGaps 同一次写入，单一写者）。
3. **提案岗 `selectEvidenceFromEvents` + `createEvidenceSkeleton`**：为 evidenceGap ≥ 1 的产品建 `<product>-story-evidence-batch<N>` change 骨架（acceptance.yaml 按 `<story>.<scenario>` 声明、探针文件骨架 TODO 桩先红）。
4. launcher 无需改动（同一提案泵消费新字段）。

## 判据

- 正例：构造 board 读数含 3 条缺证据故事的产品，`selectEvidenceFromEvents` 返回该产品，`createEvidenceSkeleton` 生成目录四件齐且 acceptance_strict 通过引用校验。
- 负例：全 verified 的产品不入选；已有同名 batch change 的跳过（幂等）；
- 端到端：一拍提案岗回合后 `evidenceGaps` 里某个产品出现新 change 目录。
