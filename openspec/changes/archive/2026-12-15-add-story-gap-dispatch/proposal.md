---
story: none
story_exempt_reason: "故事缺口→派发闭环——提案产线机制面，产品故事由各蓝图承接；本 change 立的是驱动器，不是故事本身"
---
# Proposal: add-story-gap-dispatch

## Why（数据）

- **故事缺口真实存在（2026-12-13 立账；计数 2026-12-14 复跑见 design.md）**：
  `product-blueprints/*.yaml` 里 `storyVerdict` 为 `ready` 且没有任何 linked change
  在 pool 中的故事，在 tide pool 中没有对应 change 卡——故事停在 ready 没有载体。
- **闭环缺口（双端断言）**：蓝图 board（`lib/story-verdict.js` 的 `storyVerdict`）能算出
  故事 verdict，但「ready 且无 linked change」→ 提案建议 → 立卡 → drive 派卡这一环
  从未自动发生。drive 的 `proposal_suggestions` 事件只有 domain 维度（add-blueprint-gap-scan
  已实现），没有 story 维度——故事级缺口不在建议事件里。
- **缺席证明（远端 main）**：`git grep -nE "story.*gap|storyGap|story_gap" 1ffd747d900c936227ca992ce0e2e1054427871c -- scripts/lib scripts/tide-drive.mjs` 零命中（rc=1，2026-12-14 复跑）——story-gap-scan 模块不存在
  于 main；drive 的 proposal_suggestions 事件只含 domain gaps
  （远端 main `scripts/tide-drive.mjs:1129-1170` 的 blueprint gap scan 段）。
- **与 add-blueprint-gap-scan 的关系**：B4 管域级覆盖（domains.json 有但 product-blueprints
  没有），本 change 管故事级进度（blueprint 已批准但故事没有载体）。两层互补：域覆盖
  保证领域有蓝图，故事缺口保证蓝图里的故事被推进。

## What Changes

1. **纯函数 `storyGapScan({ stories, changes })`**（新文件
   `scripts/lib/story-gap-scan.mjs`，无副作用）：输入蓝图用户故事
   （`[{ id, status, links: { changes: string[] }, file }]`）与 pool 中 change 清单
   （`[{ changeId, status, gateVerdict }]`），返回 `{ gaps, total }`——gaps 是
   `storyVerdict` 为 `ready` 且没有任何 linked change 在 pool 中（known=false）的
   故事（`[{ storyId, linkedChanges, file }]`），total 为入参故事总数。
2. **`claimedStoriesFromPlans({ plans })`**（纯函数，同模块）：输入已解析的在途
   change 计划（`[{ changeId, files: string[], stories: string[] }]`，来自
   `tasks.yaml` 文件白名单与 proposal 的 `story:`/`stories:` 声明），返回被认领的
   故事 id 集合——用于把「已立 change 尚未派发/尚未进 pool」的故事从 gaps 中扣除
   （避免重复建议）。文件读取在 drive 包装层做，函数本身不碰 IO。
3. **drive 每轮扫描 → 落事件**：`tide drive` 每轮调
   `storyGapScan`；清单非空且与上一条 `drive.proposal_suggestions`（story 维度）
   事件不同时，向 `wave_events` 写一条 kind=`drive.proposal_suggestions` 且
   `detail.source="story_gap"` 的事件，与 domain 维度复用同一 kind 但 source 区分。
4. **不自动开 change**：与 B4 同口径——只产建议事件，立卡由提案岗回合消费。

## Impact

- 代码面：`scripts/lib/story-gap-scan.mjs`（新）、`scripts/test-story-gap-scan.mjs`（新）、
  `scripts/tide-drive.mjs`（接线：main() 每轮一次只读扫盘，与 domain 扫描并列）。
- 状态面：复用 `wave_events` 表，`detail.source` 字段区分 domain_gap / story_gap；
  无 schema 变更。
- 行为面：drive 多一次只读扫盘（读蓝图 yaml + pool 行），派发决策零变化。
- 基线：远端 main=1ffd747d900c936227ca992ce0e2e1054427871c（`git ls-remote origin refs/heads/main`，2026-12-14）。

## 判据

- `node --test scripts/test-story-gap-scan.mjs` rc=0，覆盖正例与三个负向对照：
  ① 全部故事的 linked change 都在 pool（无论 gate 结果）→ 空清单；② 全部故事
  blocked → 空清单；③ draft 故事不进建议。
- `npx openspec validate add-story-gap-dispatch --strict` rc=0。