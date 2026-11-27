# Proposal

## Why

用户「想造点什么」时有四个 Builder 生产者，各产**不同形状**的产物，且没有一张表说明「我该找谁、产出的到底是什么」：

| 生产者 | 产物对象 | 校验 | 是团队吗 |
|---|---|---|---|
| 蓝图构造师（`server/blueprint-author.js`） | 模板蓝图 | `validateBlueprint`（→`parseFleetTemplate`） | **是**（模板） |
| 团队架构师（`server/fleet-architect.js`） | 现役团队 ops | `validateFleetDraft`（**自有规则**） | **是**（现役） |
| 智能体作者（`server/pack-author.js`） | 单专家 pack manifest | `validatePackManifest` | **否** |
| 分身工坊 | 分身 pack | facade 校验 | **否** |

两个后果：**其一**，两个「团队」生产者的结构判定不同源——蓝图走 `parseFleetTemplate`（变更 ① 的正本），现役架构师走自己一套（变更 ① 的 3.x 才把它翻转过来，尚未做）。同一支团队用「模板」描述和用「现役」描述，合法性由两份代码各判。**其二**，专家/分身这两个**本来就不是团队**的产物，没有被显式划出，容易被「团队结构 IR」误吞（硬塞编制、或把单技能包当成空团队）。

变更 ① 已立起唯一正本 `TeamStructure` 与 `membersFromLive`/`diffTeamStructure`/`validateTeamStructure`；变更 ② 让管理侧读同一 IR。**这一步收建队侧**：用一张可核的分类表把「四种产物 → 各自唯一生产者 → 各自产物对象」定死，并断言两个团队生产者在「同一支团队」上收敛到同一个 IR core——同时明确专家与分身**不是**团队，不许被塞进 IR。

## What Changes

- **新增一张四路产物分类表**（可机检的单一真源）：每种产物类型恰好映射**一个**生产者与**一个**产物对象类别；划分 `team-live`（现役团队）/`team-template`（模板）/`expert-pack`（单专家包）/`facade-pack`（分身包）四型，并标注每型「是/否团队」。
- **两个团队生产者收敛到同一 IR core**：同一支团队分别以「模板蓝图」与「现役成员」描述时，经 `TeamStructure` 归一后 **core 逐字段相等**（蓝图分支已由 `validateBlueprint`→`parseFleetTemplate` 保证；现役分支用 `membersFromLive` 归一到同一 core）。本变更钉**契约 + 收敛测试**；`fleet-architect` 的校验代码翻转到 `validateTeamStructure` 仍归变更 ① 的 3.x（需 CI e2e），本变更不重复它。
- **专家/分身显式排除**：`expert-pack` 与 `facade-pack` MUST NOT 被要求声明 `fleet` 段、MUST NOT 被 `TeamStructure` 当作「空团队」；读面按「非团队」呈现（沿用 `team-derivation` 的 `undeclared` 三态纪律），不得伪造编制。
- **建队正门按类型分诊到唯一生产者**：一个入口按产物类型路由到恰好一个生产者；类型判定用一句话（一次性用完→`expert-pack`；一直盯着→团队，再看可不可复用→`team-template`/`team-live`）。任一类型不得由两个生产者承接。

**BREAKING**：无。既有四生产者、`builder-team-templates` 四员命名、各产物校验语义不变；本变更只补分类真源、收敛契约与收敛测试，并显式划出非团队边界。

## Capabilities

### New Capabilities
- `builder-structure-convergence`: 建队侧的四路产物分类真源、两个团队生产者收敛到同一 `TeamStructure` core 的契约与收敛测试、专家/分身「非团队」的显式边界、以及按类型分诊到唯一生产者的正门契约。

### Modified Capabilities
<!-- 无：四生产者行为不变；fleet-architect 的校验代码翻转归变更 ① 的 3.x（需 e2e），不在此重复。 -->

## Impact

- 代码：新增 `lib/builder-taxonomy.js`（四型→生产者→产物对象的常量表 + 若干纯函数：`classifyArtifact`、`isTeamType`）；新增 `scripts/test-builder-structure-convergence.mjs`（同一团队的模板描述 vs 现役描述 → core 相等；专家/分身 → 非团队；分类表互斥完备）。零执行面/写面改动。
- 契约：`builder-team-templates`（四员分工）、`team-derivation`（非团队 `undeclared`）作为既有面被引用，行为不改。
- 依赖：变更 ① `lib/team-structure.js`（已实现，22/22）。
- 测试：分类表完备性（四型覆盖所有 builder 产物、互不重叠）、团队两侧 core 相等、非团队不被塞 IR。
