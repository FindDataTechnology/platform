# Design

## Context

动机见 `proposal.md - Why`。塑造方案的现状事实（均实读代码）：

| 事实 | 证据 |
|---|---|
| 蓝图生产者经 `validateBlueprint`（内部 `parseFleetTemplate`）判定 | `server/blueprint-author.js:16,52`；`blueprint-validate.js:411` |
| 现役架构师用自有 `validateFleetDraft`，未走 `parseFleetTemplate` | `server/fleet-architect.js`（ops 规则）；翻转归变更 ① 3.x（待 CI e2e） |
| 智能体作者产单专家 pack，走 `validatePackManifest` | `server/pack-author.js` |
| 分身产 facade pack，走 facade 校验 | `server/principal-facade.js` / `wanxing-facade` |
| 四员命名与分工已在既有 spec 钉住 | `builder-team-templates`、`official-starter-teams` |
| 非团队包必须呈现 `undeclared`，不得当空编制 | `team-derivation`（ROSTER_STATE.UNDECLARED） |
| IR 正本与归一工具已就绪 | `lib/team-structure.js`（22/22）：`membersFromLive`、`validateTeamStructure`、`diffTeamStructure` |

## Goals / Non-Goals

**Goals**

- 有一张**可机检**的产物分类真源：四型产物、各自唯一生产者、各自产物对象类别、以及「是/否团队」。
- 两个**团队**生产者在「同一支团队」上收敛到同一个 `TeamStructure` core（可被收敛测试证明）。
- 专家/分身**显式**是非团队，不被 `TeamStructure` 误吞、不被要求声明 `fleet`、不被当空编制。

**Non-Goals**

- 不合并四个生产者为一个新服务（它们仍是四个 builder pack）。
- 不重复变更 ① 的 3.x：`fleet-architect` 的校验代码翻转成 `validateTeamStructure` 仍归 ① 3.x（需 CI e2e），本变更只钉契约与测试。
- 不新建正门 UI；只钉「按类型分诊到唯一生产者」的契约（现有 `builder-team-templates` 四员 / `team-building-first-run` 门卡承接）。
- 不改任何产物的校验语义与写面。

## Decisions

### D1 · 分类真源是一张常量表，不是散落的条件

**选择**：`lib/builder-taxonomy.js` 导出冻结表 `BUILDER_PRODUCT_TYPES`：
```
team-live      → producer: fleet-architect   artifact: "live-fleet"   isTeam: true
team-template  → producer: blueprint-architect artifact: "blueprint"  isTeam: true
expert-pack    → producer: pack-author        artifact: "pack-manifest" isTeam: false
facade-pack    → producer: facade-builder     artifact: "facade-pack"  isTeam: false
```
加纯函数 `classifyArtifact(kind)`、`isTeamType(kind)`、`producerForType(kind)`。

**为什么**：分类若写成散落 if/else，就又会分叉。一张冻结表让它可被测试穷举（完备性 + 互斥 + 每型恰一生产者）。沿用 `team-derivation` 的 `ROSTER_STATE` 冻结常量的同一纪律。

**否决**：把分类塞进每个 producer 内部（无处可核、必然漂移）。

### D2 · 两个团队生产者收敛到同一 core；代码翻转留 ① 3.x

**选择**：收敛判据 = 同一支团队分别以「模板蓝图」与「现役成员」描述时，经 `TeamStructure` 归一后 **core 逐字段相等**：
- 模板侧：`parseFleetTemplate(assembleManifest(blueprint))`（即 `validateBlueprint` 的内部路径）。
- 现役侧：`membersFromLive(liveRows)` 得 core-shaped members，与上面同形比较。
收敛以**测试**钉住（`scripts/test-builder-structure-convergence.mjs`）。

**为什么**：变更 ① 已证明 `validateBlueprint` 的 fleet 判定 === `parseFleetTemplate`（单源）。本变更把这个单源**扩展到现役侧**：证明现役架构师描述的团队与蓝图描述的团队，归一后是同一 core。`fleet-architect` 实际校验代码改走 `validateTeamStructure` 属 ① 3.x（改文案需 e2e），本变更不重复——只证明「两侧可归一到同一 core」。

**否决**：在本变更里改 `fleet-architect` 校验（会与 ① 3.x 撞车、且需 e2e）。

### D3 · 专家/分身显式非团队

**选择**：`expert-pack`/`facade-pack` 的 `isTeam=false`；它们 MUST NOT 被要求声明 `fleet` 段；读面按 `team-derivation` 的 `undeclared` 呈现「本包不声明团队编制」，MUST NOT 呈现「0 个岗位」或伪造空编制。

**为什么**：单专家包和分身包本就无编制；把「非团队」误当「空团队」会让「团队结构 IR」变成对所有包强制塞编制的暴政。这是 `team-derivation` 已立的规则，本变更把它与分类表对齐并加测试。

### D4 · 一个产物类型只由一个生产者承接

**选择**：分类表保证每型映射恰好一个 producer；测试断言 producer 集合内「一个 producer 不承接两个不同类型」「一个类型不被两个 producer 承接」。正门按类型路由到该唯一 producer；类型判定用一句话（一次性用完→`expert-pack`；一直盯着→团队；团队再看可不可复用→`team-template` vs `team-live`）。

**为什么**：原始痛点就是「不知道找哪个架构师」。唯一映射让「找谁」有确定答案，可机检「无歧义」。

## Risks / Trade-offs

- **新生产者出现却不登记** → 分类表加一条测试：任何被 builder 正门引用的 producer 不在表内即红（负例自证）。
- **非团队被塞 fleet** → D3 测试：给 expert/facade 加 `fleet` 段是否被拒（或至少 isTeam=false 时不进 IR 编制渲染）。
- **收敛测试用真 cP 描述对不上**（模板用了 pack-preset 自引用、现役用 existing-persona）→ 测试对「同一支团队」用**同一组 target 语义**构造两侧，明确说明这是归一后的 core 相等，不比较 target.kind 的字面差异（那是两侧合法差异，不是收敛失败）。

## Migration Plan

1. 新增 `lib/builder-taxonomy.js`（冻结表 + 纯函数）+ `scripts/test-builder-structure-convergence.mjs`；零调用方改动。
2. 收敛测试覆盖：分类完备/互斥、模板↔现役 core 相等、非团队不被塞 IR。
3. 回滚：纯加，无迁移、无写面改动；revert 即回。

## Open Questions

- 正门 UI 落点：复用 `builder-team-templates` 四员分诊，还是 `team-building-first-run` 门卡。本变更不实现 UI，只钉契约；落点可延后，不影响本批断言。
