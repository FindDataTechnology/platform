# proposer-product-blueprint Specification

## Purpose
定义提案岗的产品蓝图画布约定：`tide-product-blueprint` 技能的正文契约（位置/字段/机检/版本/漂移对照）、persona 的写后必验前置、resources 挂载与指针有效性判据——使「提案岗产出可直接过 strict 机检的产品蓝图」从期望变成装配事实。

## Requirements

### Requirement: 提案岗产品蓝图技能存在且绑定

`tide-coding-roles` pack SHALL 含一件 inline 技能 `tide-product-blueprint`，且 `tide-proposer` 的 `resources.skills` MUST 引用它。技能正文 SHALL 为「索引+反射表」形态（不复制 `product-blueprint` spec 正文），且 SHALL 覆盖五节：工件位置、字段契约表、机检三模式与退出码、版本纪律、常见漂移对照。

#### Scenario: 技能挂载可查

- **WHEN** 读 `fleet-packs/tide/tide-coding-roles/manifest.json`
- **THEN** `skills[]` 含 `tide-product-blueprint`，且 `agents[tide-proposer].resources.skills` 含同名

#### Scenario: 其余岗位不被波及

- **WHEN** 对比本 change 前后 manifest
- **THEN** 除 `tide-proposer` 外五岗的 `resources.skills` 逐字段不变

### Requirement: 技能正文以机检为真源

技能正文中的每条字段约束 SHALL 指向机检可判的来源（`lib/blueprint-rules.js` 的对应错误码或 `scripts/check-product-blueprint.mjs` 的运行结果），MUST NOT 自造与机检不一致的 id 形态或字段形态。特别是 `uses.components` SHALL 说明其 id 空间以机检解析（`componentIdsFromIndexText` 的导出名）为准，与 capability-index 的 kebab id 不同。

#### Scenario: 漂移对照带错误码

- **WHEN** 技能正文列出「roles 缺 wants / outcomes 写成对象 / uses 写成数组」三类漂移
- **THEN** 每条附对应错误码（`BLUEPRINT_ROLE_WANTS` / `BLUEPRINT_OUTCOME_ITEM` / `USES_NOT_OBJECT`）

#### Scenario: 组件 id 形态与机检一致

- **WHEN** 按技能正文的写法给 `uses.components` 填 id
- **THEN** `node scripts/check-product-blueprint.mjs --strict` 不对该 `uses` 报 `USES_COMPONENT_UNKNOWN`

### Requirement: 写后必验写进 persona 固定动作

`tide-proposer` persona SHALL 含固定动作句：写/修订 `product-blueprints/*.yaml` 前必读 `tide-product-blueprint`；产出或修订后、交付前 MUST 运行 `node scripts/check-product-blueprint.mjs --strict <file>`，非零退出 MUST NOT 交付。

#### Scenario: persona 可机检

- **WHEN** 读 proposer persona 正文
- **THEN** 同段含技能名 `tide-product-blueprint` 与命令 `check-product-blueprint.mjs`

### Requirement: 指针有效性可机检

技能正文里的每个「文件+章节/符号」指针 SHALL 可由机检核验存在性（复用 `scripts/check-skill-pointer-validity.mjs`，若未落则以独立 grep 兜底）。指针失效 SHALL 非零退出并指名。

#### Scenario: 失效指针即红

- **WHEN** 把技能正文里一处指针改成不存在的章节名
- **THEN** 指针检查非零退出并指名该指针

#### Scenario: 首跑全绿

- **WHEN** 对 `tide-product-blueprint` 技能跑指针检查
- **THEN** 退出 0

### Requirement: 真跑验收以 strict 绿为判据

本 change SHALL 以「同一提案岗、同等 prompt、产出蓝图落仓内 `product-blueprints/` 且 `check-product-blueprint --strict` 退出 0」为完成判据，对照基线为 2026-12-11 狗粮实测的 9 处 strict 错误。环境不具备时（无 fleet 运行时/凭证）SHALL 标 `env_gated_pending`，MUST NOT 勾选完成。

#### Scenario: 前后对照

- **WHEN** 带新技能跑与狗粮同等的提案回合
- **THEN** 产出的蓝图 strict 退出 0，且相对基线 9 错为可量化改善

#### Scenario: 环境缺失诚实

- **WHEN** fleet 运行时或 doubao 凭证不可用
- **THEN** tasks 4.1 标 `env_gated_pending`，附缺什么，不勾选
