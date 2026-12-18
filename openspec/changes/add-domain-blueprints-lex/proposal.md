---
story: none
story_exempt_reason: "纯工具/测试基建：识律线领域蓝图产线载体——产出 product-blueprints/<domain>.yaml 的产品意图文本，不交付任何产品故事；serious-text 的 6 条故事在试点蓝图里已挂真实交付单（add-vertical-sample-packs 等），本 change 不冒充交付"
---
# Proposal: add-domain-blueprints-lex

## Why（载体决策 D8 + 试点产物已就绪）

`web/public/domains.json` 登记 16 个领域，识律线 4 个（`serious-text` :50、`data-ontology` :374、
`serious-social` :623、`bench` :895），但 `product-blueprints/` 今天只有 6 份蓝图、只覆盖 3/16 领域
（`openspec/changes/tide-blueprint-change-impact/notes/2026-12-12-serious-text-blueprint-audit.md` §1 对账表）。

2026-12-12 用户拍板「提案岗本来就该有做蓝图的功能」（载体决策：
`openspec/changes/tide-blueprint-change-impact/notes/2026-12-12-blueprint-authoring-via-proposer.md`），
蓝图工作走载体 change `add-domain-blueprints-<line>`、**每领域一卡**（同 note「载体与边界」）。
识律线是首批：试点已产出 `product-blueprints/serious-text.yaml` v2（commit `0eee5de40`，6 story / 12 场景，
strict rc=0，现状断言逐条带仓内出处）。本 change 把这个产物纳入产线准入，并产出剩余 3 个识律领域
（data-ontology / serious-social / bench）；其余线（wire / constellation / erp）各立各的 `<line>` change。

## What Changes

1. **产线化**：`add-domain-blueprints-lex` 成为识律线领域蓝图的唯一载体 change。每领域一张 implement 卡
   （1.1-1.4），卡的 `files[]` 就是该领域蓝图文件；验收固定两条机检门——
   `node scripts/check-product-blueprint.mjs --strict <file>` 与该命令的 `changes --strict` 全仓模式。
2. **首个产物准入**：`product-blueprints/serious-text.yaml` v2 已在树（试点产出），卡 1.1 只做准入复核与
   基线登记，**不改内容**。
3. **剩余领域首版**：卡 1.2 `data-ontology`、卡 1.3 `serious-social`、卡 1.4 `bench`，各产出一份
   `product-blueprints/<domain>.yaml`，按 `tide-product-blueprint` 字段契约与六判据起草；先审计后新增，
   每条现状断言带仓内路径或外部出处。
4. **质量闸**：卡 2.1 review 按六判据逐条对拍（重点抽查机检管不到的「断言带出处」「out_of_scope 诚实」）；
   卡 3.1 verify 在最终树上复跑全量 `--strict` + `changes --strict`。

## Non-goals

- 不修改任何既有 story 的 id / 语义 / 状态（`tide-blueprint-change-impact/design.md` D8-2：删/改单独立
  change，由主人审）。
- 不在本 change 内实现产品本体（检索服务/前端在 lex 产品仓；本仓只登记领域、套件与工作区入口）。
- 不补登故事↔change 关系：20 条零 change 故事的补登归规划岗回合
  （`tide-blueprint-change-impact/design.md` Migration §5）。
- 不产出其他线（wire / constellation / erp）的蓝图——各自另立 `add-domain-blueprints-<line>`。
- 不改蓝图 schema、不新增字段；不新建 `acceptance.yaml`（理由见 Capabilities）。

## Capabilities

- **无规格 delta**：`.openspec.yaml` 设 `skip_specs: true`。蓝图是产品意图，不是平台行为；它的机检是
  `check-product-blueprint --strict`，不是 openspec 的 Requirement / Scenario
  （`tide-blueprint-change-impact/design.md` D8-3 原文）。
- **acceptance.yaml 不建（诚实留缺）**：本仓 `acceptance.yaml` 的机读契约是故事证据声明
  （`lib/story-evidence-decl.js`），要求 `story` / `scenario` 真实存在，且蓝图侧 `links.changes` 含本 change
  （`validateAcceptanceDecl` 三条硬校验）。本 change `story: none`（产线载体，不交付故事），没有任何可以
  诚实声明的故事场景；若硬写，会把「蓝图产线通过」伪装成「产品故事被交付」，且 `changes --strict` 直接判红。
  因此六判据改由下列卡级 acceptance 承接，不伪造故事证据。
- `openspec validate add-domain-blueprints-lex --strict` 以零 delta（`skip_specs`）通过。

## 六判据映射（acceptance 声明，替代 acceptance.yaml）

判据原文见 `tide-blueprint-change-impact/design.md` D8-2 与载体决策 note「质量判据六条」。

| # | 判据 | 机器承接 |
|---|---|---|
| 1 | strict 必过 | 卡 1.1-1.4 的 `blueprint-strict`（`node scripts/check-product-blueprint.mjs --strict <file>`）；卡 3.1 全量 strict |
| 2 | story 带 `so_that` + 三段式 acceptance | strict 的 `STORY_VALUE_MISSING` / `STORY_ACCEPTANCE_MISSING` / `SCENARIO_SEGMENT_MISSING`（机检兜底） |
| 3 | `uses.domains` 只引 domains.json 真实 id | strict 的 `USES_DOMAIN_UNKNOWN`（id 空间＝`web/public/domains.json`） |
| 4 | `out_of_scope` 非空且诚实 | strict 的 `BLUEPRINT_OUT_OF_SCOPE_EMPTY`（非空）+ 卡 2.1 逐条判「是否车轱辘话」 |
| 5 | 每条现状断言带仓内路径或外部出处 | 机检无此判据——卡 2.1 抽查并记 `path:line`（产出 `notes/2026-12-12-six-criteria-review.md`） |
| 6 | 先审计既有蓝图再补新 | 审计基线＝`tide-blueprint-change-impact/notes/2026-12-12-serious-text-blueprint-audit.md` §1-§2（16 领域 / 6 蓝图对账 + F1-F7）；每张领域卡开工前复跑 `changes --strict` 确认存量 |

## Impact

- 新增（卡 1.2-1.4 产出）：`product-blueprints/data-ontology.yaml`、`product-blueprints/serious-social.yaml`、
  `product-blueprints/bench.yaml`。
- 准入（卡 1.1，不改内容）：`product-blueprints/serious-text.yaml`（v2，`0eee5de40`）。
- 闸：`node scripts/check-product-blueprint.mjs --strict [<file>]`、
  `node scripts/check-product-blueprint.mjs changes --strict`、`openspec validate add-domain-blueprints-lex --strict`。
- 风险：蓝图是产品意图而非已交付能力——未实现的能力必须写 `status: draft` 并在 acceptance 里写明
  「今天不可判过」；本 change 不把任何未实现的检索 / 预设写成 ready（试点 v2 已按此口径修订，见其 history）。
