# Design

## Context

动机见 `proposal.md - Why`。塑造方案的现状事实（均实读代码）：

| 事实 | 证据 |
|---|---|
| 模板是声明式骨架，`parseFleetTemplate` 是它的校验器 | `server/fleet-template.js`；`agent-fleet-templates` |
| 蓝图是声明式全量，校验器是 `blueprint-validate.js` | `server/blueprint-validate.js`；`fleet-blueprint-studio` |
| 架构师的 `fleet_draft` 是 **ops 增量**，校验是 `fleet-architect.js` 里的**另一段手写规则** | `members[].op=add\|update\|pause\|resume\|remove`、`targetKind` 存活、唯一岗、`cadence` 形状——`server/fleet-architect.js` |
| 现役舰队是 Member 行 + 物化任务 + presence 派生 | `agent-fleet-core` |
| 编导边有独立声明段与校验 | `agent-fleet-orchestration`；`orchestration{mode,edges}` |
| read 派生已是纯函数，承诺不读安装态/DB | `lib/team-derivation.js`；`team-derivation` |
| 多条 spec 已把「零翻译层 → `parseFleetTemplate`」写成汇聚点 | `vertical-blueprint-constructor`、`fleet-blueprint-studio`、`agent-builder-workspace` |
| 运行时管理者侧不产生可与模板对齐的结构对象，只产生不可复算的 ops | `server/fleet-architect.js` 的 draft 校验路径 |

## Goals / Non-Goals

**Goals**

- 「一支团队」有且只有一个正本值对象 `TeamStructure`，可被序列化、可比较、可校验。
- 结构合法性**只在一处判定**：一个校验入口，委托既有 `parseFleetTemplate` / `blueprint-validate`，不新写第二套。
- 六处声明/读出面都被证明是该对象的投影或差分，且「出现旁路字段集 / 第二套校验」可机检判红。
- 架构师的变更从「ops 直写」翻转为「desired-state 差分」，复用同一校验器。

**Non-Goals**

- 不改建队/编导/实化/调度/计费的任何运行时语义（`agent-fleet-core` / `agent-fleet-orchestration` 行为不变）。
- 不引入 `agent-graph-ir`（typed ports/effects 那套更严的图 IR）——留一条 adapter 缝，不进本批。
- 不新建「AI 运维管理者」岗位（那是下一个 change `ai-manage-on-shared-ir` 的范围）；本变更只让 IR 就位到它能直接消费。
- 不改变 `team-derivation` / `fleet-team-release` 的对外契约（工作区根级能力），只把它们接成投影消费方。
- **不翻转架构师的校验器**（原 plans 3.1/3.2/3.3，2026-11-28 决定不做）。`server/fleet-architect.js` 的 `validateFleetDraft` 继续用自己的规则。理由三条，均已复验：
  1. 它的错误文案被 `scripts/test-fleet-architect.mjs` 以具体子串钉住（`title is required` / `does not match a member` / `already holds a post` / `cycle`），改走 `parseFleetTemplate` 会变成模板措辞（`needs a title`）——这是**驾驶舱与对话里用户能看到的报错文案**，属对外可查契约变更。
  2. 两处 `validateCron` 不等价：`server/fleet-template.js` 用 `cron-parser`，`cron.js` 用自有 `parseRule` 且带时区归因文案。合并会改判定与文案。
  3. 收敛价值已由变更 ③ 的 `convergeTeamCore` 从**外部**证明（同一团队两描述归一后 core 相等），不需要改动在跑的 735 行校验器来换取同一结论。
  
  代价：结构合法性在代码层仍是两处判定。要合并时，是一个独立 change，需同时改那四条断言文案并跑 CI e2e。

## Decisions

### D1 · 正本取「声明式全量」，不取 ops，也不造第三方形状

**选择**：`TeamStructure` 以声明式全量为正本（岗位树 + target + cadence + kpiSlots + 六运行时字段 + 逐岗章程 + 工具面收窄 + 编导边 + 可售信封），`fleet_draft` 的 ops 降格为 `diff(current, desired)` 的有损表示。

**为什么**：五份 spec 已把 `parseFleetTemplate` 钉成零翻译层的汇聚点——正本取声明式，等于给**已存在的 manifest `fleet` 段**正名，改动面最小、复用最多。取 ops 为正本则要「重放增量攒出全量」才能上架/铸造，反向且更贵。新造第三方中性形状（提案里的选项 2）要多写两个适配器，留到接 `agent-graph-ir` 时再付。

**否决**：ops 为正本（重放累加、不可直接铸造成全量）；中性双适配器（更干净但更费，非本批所需）。

### D2 · 校验单一入口，委托既有校验器，禁第二套

**选择**：`validateTeamStructure(structure)` 的结构部分委托 `parseFleetTemplate`（含编导边环检测、唯一岗、目标引用），可售信封部分委托 `blueprint-validate.js`。`team-structure.js` 只做**字段归一化与跨段一致性**（如「成员 `presetId` 必须命中同 `agents[]` 的 id」「逐岗 toolface ⊆ 声明工具集」），不重复结构规则。

**为什么**：约束级理由与 `vertical-blueprint-constructor`「禁止另立第二套校验」逐字同源。若 `team-structure.js` 里出现一条与 `parseFleetTemplate` 并列的结构规则，下一轮就又会分叉——这正是本变更要根除的病。

**判定**：删 `server/fleet-architect.js` 中与 `parseFleetTemplate` 重复的结构分支；保留它独有的**运行时判定**（target 存活、漂移拒绝、唯一岗占位冲突），因为那些依赖实时状态、不属于纯结构。

### D3 · 管理面变更是 `diff(live, desired)`，ops 成为差分输出

**选择**：`fleet_draft` 的入参从「一份 ops 列表」翻成「一份 desired `TeamStructure`」（或同时对既有队做 patch，但语义是 desired 片段）；服务端算 `diff(live, desired) → ops`，先 `validateTeamStructure(desired)`，再落 ops。`fleet_apply` 沿用既有 revalidate + 漂移拒绝。

**为什么**：正本翻转后，管理者与构建师说同一种话——一样是「团队该长什么样」，只是管理者多了「与现状的差」。这样 AI 管理者的结构修订提案天然就是一份 `TeamStructure` diff，不需要第七套表示。

**兼容**：旧 `members[].op` 形态仍接受（走「把 ops 应用到 live 得到 desired，再 diff」），使现有对话/驾驶舱调用逐字节不变；但**新代码路径**只认 desired。

### D4 · 六处投影 + 负例收敛测试（防未来漂移）

**选择**：收敛测试对六处（模板 / 蓝图 / manifest.fleet / 现役读面 / 编导边 / read 派生）各断言「其字段集 ⊆ `TeamStructure` 的投影」或「其变更可由差分复算」。负例：在任一处塞一个 `TeamStructure` 之外的旁路字段或第二套结构校验，测试必须判红。

**为什么**：对应工作区约束 `criterion-must-fire-on-real-data`——判据必须有负例自证「会在真实数据上触发」。没有负例，「收敛」是空话，谁都能再加一处。

**分档**：测试分 `must-equal`（结构等价的位置必须逐字段相等）与 `must-subset`（语义只取子集的投影允许缺、但不允许出现正本没有的字段），把「今天本就不一致」的地方**显式记账**，而不是假装全绿。

### D5 · `TeamStructure` 是纯值对象，投影是纯函数

**选择**：正本不读安装态、DB、运行时；投影 `team-derivation(IR)` / `canvas-view(IR)` / `release(IR)` 沿用 `team-derivation` 已有的纯函数纪律（同 manifest 两次派生逐字段相同）。

**为什么**：纯值才能被构建师、管理者、读面同时安全消费；一旦 IR 里掺运行态，就退化成又一个需要同步的真相。

### D6 · 信封分层：core / 可售信封 / 实化态

**选择**：`TeamStructure` 分三层——`core`（所有团队都有：岗位树+节奏+编导+章程+工具面）；`market` 信封（可售才有：boundary/dataSources/board/monitoring/acceptance/pricing）；`live`（实化才有：state/instances/lastTurn）。缺省以**显式空值**呈现，不以省略表达「没有」（沿用 `agent-role` / `team-derivation` 的显式空纪律）。

**为什么**：不是每支团队都可售，也不是每支都已实化；三层让同一对象既喂构建师（写 core+market）又喂管理者（读 live、写 core 差分），又不必给单技能包伪造编制。

## Risks / Trade-offs

- **`parseFleetTemplate` 撑不住运行时 ops 语义（pause/resume 无结构对应）** → 缓解：ops 保留为 diff 的有损表示；pause/resume 视为 `live` 层的状态位，不进 core 结构（停/复本就不是编制变化）。
- **六处今天本就不完全一致，收敛测试一开始就红** → 缓解：D4 分档 + 显式记账，先让「已存在的不一致」可读，再逐条收；不把首批验收拖成「必须一次性全绿」。
- **`team-derivation` 是工作区根级能力、跨仓** → 缓解：本变更 paas-local，`team-derivation` 入参向后兼容（旧 manifest 形状仍可传），跨仓投影只做「接入不改契约」。
- **架构师调用方（对话/驾驶舱/e2e）依赖旧 ops 回执形状** → 缓解：D3 的兼容路径保留旧入参 → desired → diff；回执 diff 形状与旧 `renderDraft` 对齐。

## Migration Plan

1. 新增 `lib/team-structure.js`（正本 + `validateTeamStructure` 委托 + 六投影骨架）+ 收敛测试；此步**只读、不改任何调用方行为**，测试允许分档红。
2. 把 `server/fleet-architect.js` 的 ops 校验改嫁到 `diff + validateTeamStructure`；保留运行时专属判定；旧入参走兼容路径。
3. 删掉被接管后重复的结构校验分支；跑收敛测试至 `must-equal` 全绿、`must-subset` 记账项列清。
4. 回滚：本变更是纯代码收敛、无迁移无新表；回滚 = revert 提交，运行时无残留状态。

## Open Questions

- 命名：正本类型叫 `TeamStructure` 还是沿用既有 `FleetTemplate` 直接升格？（倾向于新增 `TeamStructure` 以免与 pack 模板语义混淆，落 linter/导出时再定。）
- `agent-graph-ir` adapter 的接缝放 `team-structure.js` 内还是单开 `team-structure.graph.js`？（可延后，不影响本批断言。）
