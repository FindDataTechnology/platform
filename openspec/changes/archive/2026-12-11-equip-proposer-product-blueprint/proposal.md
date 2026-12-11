---
stories:
  - us-proposer-writes-conforming-blueprint
---

# Proposal

## Stories

- `us-proposer-writes-conforming-blueprint`

## Why

2026-12-11 的产品蓝图狗粮（doubao ACP 提案岗真跑，产出 `facet-core.yaml` v2）暴露了 tide 的真实缺口：

1. **提案岗没有任何技能覆盖产品蓝图工件**。它的五件技能里 `tide-blueprint-map` 教的是**团队蓝图**（`blueprints/<v>/blueprint.json`，描述队伍怎么组成），`tide-platform-map` 教的是能力图谱。产品蓝图（`product-blueprints/<p>.yaml` + `check-product-blueprint.mjs` strict 机检）整套契约没有一处进它的上下文。
2. **结果是 9 处 schema 漂移**：`roles[]` 缺 `wants`（写了 `description`）、`outcomes[]` 写成对象（契约要 `text` 或纯句子）、`uses: []` 写成数组（契约要对象）。蓝图内容质量很高（DNS 层断言、断网复跑、sha256 对比、`git grep hosted` 零命中判据都比人手写的好），但形态全不合规——**"对一个从未被告知过 schema 的 agent 测 schema"是不可判的**。
3. 同轮的另一个断裂：产出的蓝图落在工作区根 `product-blueprints/`，而 strict 机检只在仓内跑（`scripts/check-product-blueprint.mjs` 从仓根解析）。**gate 跑不到它的对象**，等于没有 gate。

这不是模型能力问题是**装配问题**：`story-driven-blueprint` 已把契约落地（spec、checker、coauthoring 协议都在），但没有接进提案岗的技能面与 persona，也没有一处告诉提案岗「蓝图放哪、写完跑什么」。

## What Changes

- **产品蓝图技能进 pack**：`tide-coding-roles` 的 `skills[]` 新增一件 `tide-product-blueprint`（inline 正文，≤80 行）——覆盖：工件位置（`product-blueprints/<p>.yaml`，仓内、MIT NOT 工作区根）、strict 机检命令与其退出码语义、字段契约表（vision/problem/outcomes[].text/roles[].wants/out_of_scope/uses 三物种/user_stories 价值三元组 + Given/When/Then + links.changes 双侧登记）、版本单调纪律、三条进入通道。技能形态遵循已确立的「索引+反射表」纪律（指针到 `lib/blueprint-rules.js` 与 `scripts/check-product-blueprint.mjs`，不复制正文）。
- **提案岗 persona 增蓝图前置**：写产品蓝图/用户故事前必读该技能；产出蓝图后必须跑 `node scripts/check-product-blueprint.mjs --strict` 且非零退出不得交。
- **提案岗 resources.skills 挂载**：+`tide-product-blueprint`（与既有五件并列，不删不改）。
- **自检 gate**：`scripts/check-skill-pointer-validity.mjs`（若 `equip-tide-implementer-knowledge` 先落）覆盖新技能指针；否则在 tasks 里以「对该技能正文的指针逐条 grep 源文件」的独立检查兜底。

## Capabilities

### New Capabilities

- `proposer-product-blueprint`: 提案岗的产品蓝图画布约定——技能正文契约（字段表/机检/位置/版本纪律）、persona 前置句、resources 挂载与指针有效性判据。

### Modified Capabilities

（无——`product-blueprint` / `user-story-acceptance` / `story-change-relation` 的契约不动；本 change 只做**装配**：把既有契约接进提案岗。）

## Impact

- 代码：**跨仓**——`fleet-packs` 仓（`tide/tide-coding-roles/manifest.json` 的 `skills[]` + 该岗 `resources.skills` + persona 正文）。本仓（`paas-tide`）只加本 change 的 openspec 工件。
- 与在途的关系：`equip-tide-proposer-recon`（proposer 侦察技能 +3）与 `platform-blueprint-catalog`（tide-platform-map）同样改 `manifest.json` 的 `skills[]`——**三条 change 同文件，按落库顺序叠加条目（条目零重叠）**，与 `equip-tide-implementer-knowledge` 的 D4 合并策略同款。
- 与 `equip-tide-implementer-knowledge` 的关系：互不阻塞；若两者的指针有效性闸先后落，后到者复用先到者的脚本，不另建。
- **Non-goals**：不改 `product-blueprint` 契约本身；不重写 `tide-blueprint-map`（团队蓝图）；不做蓝图内容质量评审（那是审核岗）；不自动把工作区根的游离蓝图搬进仓（本 change 只把「放哪」写进技能纪律）。
- 风险：manifest 同文件三方并行写 → 以「先落者入库、后到者在其 HEAD 追加」的既有纪律处理（`git add` 单文件、不 `-A`）。
