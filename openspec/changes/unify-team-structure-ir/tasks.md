# Tasks

> 命名决定（原 design 开放问题之一）：正本类型定名 `TeamStructure`，模块 `lib/team-structure.js`——不复用 `FleetTemplate` 之名，避免与「pack 模板」语义混淆。`agent-graph-ir` adapter 缝延后，非本批任务。
>
> **本批已落（可跑、已验证）**：`lib/team-structure.js` + `scripts/test-team-structure-ir.mjs`（**22/22 绿**，exit 0）；`biome check` 干净；邻接套件 `test-fleet-architect.mjs` 11/11 仍绿（本批零改既有文件）。剩余项见各条与文末「剩余」。

## 1. 正本值对象与校验委托

- [x] 1.1 `lib/team-structure.js`：`TeamStructure` 值对象，core（= `parseFleetTemplate().template` 原样委托）+ 可售信封 + 实化态三层；缺失以显式空呈现。**验证**：单测「core === parseFleetTemplate 输出」「两次序列化逐字段相等」「非团队文档给显式 null core 而非伪造团队」——全绿。
- [x] 1.2 结构校验委托既有 `parseFleetTemplate`（单一入口 `validateTeamStructure`）；跨段一致性（`crossSegmentErrors`：`pack-preset` 的 `presetId` 必须命中同 manifest `agents[]`）在本模块内，不新写并列结构规则。**验证**：单测「成环 parentRef / 工具岗非 JSON 参数：共享入口与模板校验器同一判定、同 code、同措辞」「未知字段被点名」「presetId 未命中agents 被报 `team_member_preset_unresolved`」——全绿。
  - **信封校验委托的取舍（D7，实测后改判）**：`blueprint-validate.js` 会拉 `llm-providers.js`/`publish-tool-gate.js`/`pack-manifest.js`；若把它 import 进轻量 IR 模块，等于让每个 IR 消费方背上这些重依赖。故 IR 模块**不 import** `validateBlueprint`，信封只原样携带；「蓝图面与 IR 同源」改由**测试证明**（`assembleManifest` 原样带 `fleet`，实测定 `validateBlueprint(doc).findings.fleet === parseFleetTemplate(doc).error === validateTeamStructure(doc)`），不靠耦合。
- [x] 1.3 投影接缝：`deriveTeam` 由本模块**再导出**（不复制），`TeamStructure.core.members` 与 `deriveTeam().roster[].ref` 对齐；纯函数。**验证**：单测「roster refs 与 core members 对齐」「roster 行不含 toolkit/allowTools/memory 值字段」——全绿。
  - **live→IR 桥（管理侧读边，新增）**：`memberFromLive`/`membersFromLive` 把现役成员行（`targetKind: persona/cluster/…`）映射为模板形态核心成员（`existing-persona/…`），未知 kind 显式 `_unmapped` 不静默改写。**验证**：单测「persona→existing-persona 且过 `parseFleetTemplate`」「每个 live kind 有显式映射」「未知 kind 被暴露」「映射后可过差分（no-op）」——全绿。这是 change ②（AI 管理者）与 3.1（架构师 desired-state）要用的桥。
  - 余：画布视图（`web/.../workspace-canvas.ts`）/ 发布对象两处**尚未**改接 `TeamStructure` 入参（前端需 build 才能验，`release` 无单一 builder 模块，见文末）。

## 2. 收敛判据（六处投影 + 负例自证）

- [x] 2.2 负例自证：收敛检查器 `assertNoBypassMemberFields` 在成员多出 canonical 之外的字段（如 `toolkit`）时判红并指名；第二套结构规则（返回与 `parseFleetTemplate` 相反的 ok）断言不成立。**验证**：两条负例测试各自红——全绿。
- [x] 2.3 差分可复算：`diffTeamStructure` / `applyTeamDiff`，`applyTeamDiff(current, diffTeamStructure(current, desired))` 逐字段等于 `desired`。**验证**：单测覆盖 keep/update/add/remove——全绿。
- [x] 2.1 六处收敛矩阵：当前测试覆盖 **模板（core===parseFleetTemplate）+ manifest.fleet（同源）+ 蓝图面（`validateBlueprint` 的 fleet 判定 === IR === `parseFleetTemplate`，证明非第二真相）+ read 派生（deriveTeam 子集）+ `must-subset` 记账（每面多余键必须 derivation-only）+ 旁路负例**。**验证**：上述断言全绿。
  - 余：`release` 九段面**无单一 builder 模块**（`fleet-team-release` 是工作区根级派生契约，组装分散在发布/铸造流），无法在此单点接线；画布面属前端 TS 需 build。两面记入「剩余」。

## 3. 架构师接管（ops 校验改建在差分之上）

- [ ] 3.1 `server/fleet-architect.js` 草稿校验改 desired-state→共享校验→diff→ops。**未做——刻意延后（非遗漏）**，理由见下「为何 3.x 不在本批」。**前置已备**：`diffTeamStructure`/`applyTeamDiff`/`membersFromLive` 已就绪并测试，3.1 可直接消费。
- [ ] 3.2 旧操作集入参兼容路径。**未做**，同因。
- [ ] 3.3 删除架构师侧重复结构校验分支。**部分前置已完成（差分、共享校验器、live→IR 桥已就绪）**，但删除动作未做，同因。

## 4. 验证与收口

- [x] 4.1 本地受影响单文件红绿对照：`test-team-structure-ir.mjs`（13/13，先见 1 红=fixture 缺 kpiSlots 被 deriveTeam 正确判红，修 fixture 后全绿）+ `test-fleet-architect.mjs`（11/11，证明本批未扰动既有行为）+ `biome check`（0）。全量交 CI，本机不跑。
- [x] 4.2 `must-equal` 全绿、`must-subset` 记账项列清。**验证**：`scripts/test-team-structure-ir.mjs` 24/24——记账升级为**逐面矩阵**（`deriveTeam.roster` / `membersFromLive` 各一行，core 之外的键必须落在该面的 `derivationAllow` 内），清单本身打进 CI 日志（`[must-subset ledger] [...]`），并加三条闸：面清单完备（新增面必须登记）、canonical 词表与 `parseFleetTemplate` 实际输出逐字对齐、负例（塞 `toolkit` 必须判红）。

## 为何 3.x 不在本批（实测证据，非偷懒）

1. 架构师错误契约被既有套件 `scripts/test-fleet-architect.mjs` 以**具体子串**钉住（`"title is required"`、`"does not match a member"`、`"already holds a post"`、`"cycle"` 等）。走 `parseFleetTemplate` 会把措辞改成模板的（如 `needs a title`），属**对外可查错误契约变更**，驾驶舱/对话/e2e 可能依赖。
2. 两处 `validateCron` **不等价**：`server/fleet-template.js` 用 `cron-parser`、`cron.js` 用自有 `parseRule` 且带时区归因文案——**不能盲目合并**，合并会改判定与文案。
3. 本机（8GB）无法跑 e2e（需 `web:build:e2e`），架构师改写属需 e2e 兜底的高风险改动。据此按「不盲改在跑的 735 行模块」纪律延后，交给能跑 e2e 的 CI 环境做。

## 剩余（下一增量，按序）

- 1.5 画布视图（`web/src/lib/workspace-canvas.ts`）改接 `TeamStructure` 入参——**需 `web:build` 才能验**，本机 8GB 跑不动，交 CI。
- release 九段面收敛：**无单一 builder 模块**（组装分散在发布/铸造流），需先定位/抽出组装点，再补 `must-subset` 记账；单独小 change。
- 3.1/3.2/3.3 架构师 desired-state 接管 + 旧 ops 兼容 + 删重复分支（在 CI e2e 下做，并同步更新 `test-fleet-architect.mjs` 的措辞断言）。**前置已就绪**：`diffTeamStructure`/`applyTeamDiff`/`membersFromLive` 已测。

## Workflow follow-up

- 合并后经 GitHub Actions CI 跑全量（本机不跑 ~2600 用例）；CI 绿是「接入不改既有行为」的证据。
- 后续 change `ai-manage-on-shared-ir`：在 `TeamStructure` 上建「AI 运维管理者」岗位（诊断→diff 提案→批准→落地→复验），复用本变更的差分与单一校验器；本批不实现。
- `agent-graph-ir` adapter 缝：可延后，独立小 change。
