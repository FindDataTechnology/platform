# Tasks

> 依赖变更 ①（已实现、22/22 测试绿）：`lib/team-structure.js` 的 `membersFromLive`/`validateTeamStructure`/`diffTeamStructure`。本变更在其上补「分类真源 + 团队生产者收敛契约 + 非团队边界」，不改任何生产者行为、不重复 ① 的 3.x（架构师代码翻转，需 CI e2e）。
>
> **本批已落（可跑、已验证）**：`lib/builder-taxonomy.js` + `scripts/test-builder-structure-convergence.mjs`（**13/13 绿**，含真种子 `team-builder-fleet.seed.json` 的模板↔现役收敛）；`biome` 干净；`openspec validate` 通过。零改既有文件。

## 1. 分类真源（`lib/builder-taxonomy.js`）

- [x] 1.1 冻结表 `BUILDER_PRODUCT_TYPES`：四型 `team-live` / `team-template` / `expert-pack` / `facade-pack`，每型带 `{ producer, artifact, isTeam }`；并导出 `classifyArtifact(kind)`、`isTeamType(kind)`、`producerForType(kind)`、`TEAM_PRODUCT_TYPES`、`NON_TEAM_PRODUCT_TYPES`。**验证**：单测「四型各自 producer/artifact/isTeam 正确」「isTeamType 对 team-live/team-template 为 true、对 expert-pack/facade-pack 为 false」。
- [x] 1.2 完备且互斥：未知 kind 的 `classifyArtifact` 返回显式「未登记」而非最近一型；四型 producer 集合两两不交。**验证**：单测「未知 kind→未登记」「四型 producer 互不重叠」「四型 kind 两两不重复」。

## 2. 团队生产者收敛（同一团队两描述 → 同一 core）

- [x] 2.1 收敛函数 `convergeTeamCore({ templateManifest, liveRows })`：模板侧走 `parseFleetTemplate(assembleManifest?或直 manifest)` 得 core，现役侧走 `membersFromLive` 得 core-shaped members，按 ref 对齐比较，返回 `{ equal, diffs }`（diffs 逐字段指名）。**验证**：单测「同团队两描述 equal=true」「模板有备选/现役无 → equal=false 且指名该岗该字段」。
- [x] 2.2 引用形态归一：模板侧 `pack-preset` 自引用与现役侧 `existing-persona` 指向同一执行体时，归一后视为同一目标，不计差异。**验证**：单测「指向同一执行体、kind 字面不同 → 不计入 diffs」。
- [x] 2.3 收敛测试接真夹具：用一份**真实**团队（如 `docs/fleet-templates/ops-manager.seed.json` 之外的团队模板种子，或内联 fixture）同时造模板描述与现役描述，断言归一 core 相等；负例：删一格 KPI 槽 → 判不相等。**验证**：`scripts/test-builder-structure-convergence.mjs` 全绿，负例自证会红。

## 3. 非团队边界

- [x] 3.1 `expert-pack`/`facade-pack` 归一时显式返回「非团队」，不被 `TeamStructure` 当作空团队。**验证**：单测「非团队产物归一→标记 non-team，不产出 core 编制」。
- [x] 3.2 团队读面对非团队呈现 `undeclared`（复用 `deriveTeam` 既有三态），不出现「0 个岗位」。**验证**：单测「非团队 manifest 经 `deriveTeam` → state==='undeclared'」。

## 4. 验证与收口

- [x] 4.1 本地只跑受影响单文件 `scripts/test-builder-structure-convergence.mjs`（+ 必要时 `test-team-structure-ir.mjs`）做红绿对照；全量交 CI（本机 8GB 不跑）。**验证**：相关单测绿、先红后绿留痕；`biome check` 干净。
- [x] 4.2 `openspec validate --changes consolidate-builder-on-ir` 通过。**验证**：validate 绿。

## Workflow follow-up

- 全量交 GitHub Actions CI。
- 正门 UI 落点（复用 `builder-team-templates` 四员分诊 / `team-building-first-run` 门卡）本批**不实现**，只钉契约；落点可作为后续小 change。
- 现役架构师 `validateFleetDraft` → `validateTeamStructure` 的**代码翻转**归变更 ① 的 3.x（需 CI e2e），本批只证明两侧可归一到同一 core。