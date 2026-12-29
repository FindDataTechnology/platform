# Discovery 探索简报：Tide 自举交付闭环

> 审核稿状态：review（开发前阶段材料；不是运行回执，也未被标记为 approved）

## 探索摘要

Tide 已具备 8 个开发模式、Workstream 并行、模式文档对象契约、运行态文档台账与 Hybrid 真实运行能力；下一步的大版本缺口集中在“大版本蓝图提案—模式选择—阶段材料审核—审批后 Workstream 运行—证据回挂故事”这条自举交付链尚未产品化，Tide 自身蓝图故事也缺少真实 change 与运行证据沉淀。

## 问题陈述

产品拥有者与开发者目前可以通过对话和零散命令推进 Tide 迭代，但无法在开发前用一份结构化提案确认：本轮纳入哪些蓝图故事、选什么开发模式、会产出哪些阶段文档、哪些门禁会拦截、运行后如何把证据结算回蓝图。Tide 蓝图 `version 60` 的 53 条故事中 47 条为 ready、0 条 verified，刚补的 `us-tide-dev-modes-workstreams` 与 `us-tide-mode-document-ledger` 也尚无承载 change，机制上线与蓝图证据闭环脱节。

## 关键发现

- **发现 1：开发模式与 Workstream 机制已可用，但缺少统一的版本提案承载。**
  - 证据：`modes/*/mode.json` 8 个模式均通过 `mode list` 校验；Workstream、阶段串行、judge 门禁、文档台账已上线；当前没有跨故事的“版本提案/审核门”对象。
  - 置信度：high
- **发现 2：Tide 自身蓝图尚未形成 verified 证据闭环。**
  - 证据：`GET /api/tide/stories` 返回 Tide 蓝图 53 条故事，状态分布 ready 47 / blocked 4 / draft 2 / verified 0；两条新增故事 `links.changes` 为空。
  - 置信度：high
- **发现 3：模式文档与对象模板契约已齐，具备在审核前生成材料草稿的基础。**
  - 证据：`object-template validate --all --deep --repo .` 返回 12 个模板版本、10 类模板、30 个实例、8 个模式声明，0 errors / 0 warnings；Hybrid 声明 6 阶段、5 份必选对象文档。
  - 置信度：high
- **发现 4：Hybrid 真实运行台账已经验证，文档证据挂载机制可复用。**
  - 证据：Hybrid 验证 Run 6 阶段、9 门禁全部通过，5 份必选文档 present；台账 summary 已显式区分 `requiredClosedByCanceled`、`notApplicableByPacketStatus` 与 `requiredMissing`。
  - 置信度：high
- **发现 5：现有故事提案箱只覆盖单条故事，不覆盖“大版本提案 + 模式 + 材料 + 执行计划”组合审核。**
  - 证据：`lib/story-proposals.js` 与 `tide blueprint propose/approve/reject` 以单条 story 为提案单元；工作流 dry-run 与 Workstream 创建仍靠人工拼接参数。
  - 置信度：medium

## 备选方案

1. **方案 A：新增版本提案与审核门对象，复用现有模式/对象模板/Workstream/文档台账（推荐）**
   - 优点：审核前不动正式蓝图、不起 Workstream；可把模式选择、材料包、dry-run、运行证据串成一个可审计对象；复用既有机制，不改 ACP 执行内核。
   - 代价/风险：需要新增提案存储、审批状态与只读/写 API/CLI，并接入看板可见面；实现工作量中等偏大。
2. **方案 B：只靠文档流程与人工命令，不做版本提案对象**
   - 优点：零代码实现成本，马上可以按对话执行。
   - 代价/风险：没有机器可查的审批状态和审计，无法阻止未审批偷跑，也无法把运行证据自动回挂到提案/故事。
3. **方案 C：把现有单故事提案箱扩展为多故事提案**
   - 优点：复用提案箱与审批命令。
   - 代价/风险：单故事提案和版本提案生命周期、证据模型不同，强行复用易导致状态与字段语义混杂，影响现有提案箱用户。

## 推荐结论

推荐 **方案 A**：新增 `IterationProposal` 版本提案对象，包含纳入故事、模式选择、阶段材料包、审批记录、Workstream dry-run/启动关联与证据回执；复用现有对象模板校验、Hybrid 阶段执行、文档台账和蓝图 verdict 推导，不重写执行内核。先以本轮自身迭代作为第一个真实案例。

## 待确认问题

- 版本提案的持久化位置选在仓库 `product-blueprints/iterations/` 还是运行态数据目录；是否需要在 `origin/main` 可追踪。
- 提案审批是否需要接入看板页面，还是先 CLI/API + `/sprint` 只读展示。
- 提案纳入的故事是否允许包含带 active change 的故事，还是只允许无载体/显式声明的故事。

## 下一步

1. 审核 `blueprint-proposal.yaml` 的 3 条新故事与验收判据。
2. 审核 `execution-plan.yaml` 的 Hybrid 选型、Workstream 范围与 5 条候选故事。
3. 审核 Domain Model、Behavior Spec、Test Plan 草稿后，进入实现阶段先写红灯测试并留存真实 red/green 记录。