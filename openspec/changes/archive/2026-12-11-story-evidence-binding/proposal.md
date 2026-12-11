---
stories:
  - us-stories-climb-to-verified
---

# Proposal

## Stories

- `us-stories-climb-to-verified` — 故事能凭真实证据爬到 verified（蓝图 v8 已登记，双侧）

## Why

蓝图聚合器（`lib/story-verdict.js`）的设计里，gate 的 acceptance 证据要挂到**蓝图场景 id**（`<storyId>.<scenarioId>`）上，故事才能从 ready 爬到 verified。但 2026-12-11 实测：四个故事的 `scenarios[].covered` 全 false，原因是**没有任何 producer 按这个格式产出 acceptance 项**——tide 派发时自动生成的 acceptance 只有 `ticks`（tasks.md 勾选），而 `evidenceFromGate` 只认 `storyId.scenarioId` 点号格式的 id。

后果：**故事级 verdict 永远停在 ready，跑得再绿也 verified 不了**。这不是判据没过的诚实判定，是证据管道的形状断裂——聚合器存在、证据存在、格式约定存在，但两端没接。

## What Changes

- **change 侧可声明的场景证据**：proposal frontmatter（或单独的 `acceptance.yaml`）允许声明 `scenarios: [{ story, scenario, kind, target, expect }]`；派发时桥接进 tide 卡片的 acceptance 列表，项 id 统一为 `<story>.<scenario>`。
- **gate 验收的映射**：`evidenceFromGate` 已认点号格式——桥接层只要保证 id 形状，不改聚合器。
- **文档与校验**：`check-product-blueprint changes` 校验声明里的 story/scenario id 在蓝图里真实存在（引用不存在即红，与既有的 uses 校验同款纪律）；技能 `tide-product-blueprint`（或新技能位）补一节「写 change 时如何声明场景证据」。
- **真跑验收**：本 change 自身把四条既有故事至少各绑一条真实场景证据（ac-pad-1/ac-pad-2 可由 audit-ledger-plugin 的 pass gate 直接产出），验证 `tide blueprint list` 的 verified 计数首次 > 0。

## Capabilities

### New Capabilities

- `story-evidence-binding`: change→story 场景证据的声明格式、派发桥接、校验红线——使故事级 verdict 可真实爬升。

### Modified Capabilities

- `user-story-acceptance`: 补一段「证据 producer 的契约」（原有聚合逻辑不动）。

## Impact

- 代码：`scripts/tide-run-backlog.mjs`（或卡片构建处）读 change 的 scenarios 声明并合并进 acceptance；`lib/blueprint-rules.js` 增声明侧校验；测试。
- 与聚合器：`evidenceFromGate` 不改（它等的格式已定义）——本 change 只补 producer。
- **Non-goals**：不做 UI 变化（面板自动吃到）；不重定 gate 四检。
- 风险：声明格式是新的契约面——用「引用不存在即红」的校验兜住，防第三份真源漂移。
