# Domain Model 领域模型：Tide 自举交付闭环

> 审核稿状态：review（开发前阶段材料；不是运行回执）

## 领域摘要

自举交付闭环属于 Tide 迭代交付子域：主理人把一组蓝图故事组织成可审阅的版本提案，确定开发模式与阶段材料；审批通过后由工作流规划器生成或创建 Workstream，先 dry-run 再真实执行；执行产生的文档、门禁、验证与集成交付证据回流到提案和蓝图故事，按真实证据推导故事 verdict。它与现有 Workstream、模式契约、对象模板库、运行态文档台账协作，不替代 ACP 会话执行内核。

## 限界上下文

- **上下文名称**：Tide 迭代治理与自举交付（iteration-governance）
- **子域类型**：core（Tide 自身迭代与产品交付闭环）
- **范围内**：版本提案（创建、状态机、审批审计）、模式推荐与选择、阶段材料包草稿与模板 pin 对齐、Workstream dry-run 关联、审批门禁、证据回挂与故事 verdict 推导。
- **范围外**：ACP 会话创建与消息执行、Workstream 包级运行状态机与合并/落地内核、对象模板 registry 的 schema 定义、外部第三方 CI 平台接入、自动修改正式蓝图（必须经由审批后的显式动作）。

## 统一语言（Ubiquitous Language）

- **版本提案（IterationProposal）**：一次大版本迭代的可审阅提案，包含目标、纳入/排除的故事、验收矩阵、非目标、风险与回滚、推荐/选定模式、阶段材料包与审批记录，独立于正式蓝图保存。
- **提案状态（proposalStatus）**：`draft`（起草）、`review`（待审核）、`approved`（已批准）、`rejected`（已拒绝）。只有 `approved` 可创建 Workstream 或启动 Run。
- **审批记录（approvalRecord）**：一次状态决策的 `who`、`at`、`note` 以及前后状态，append-only 保存。
- **模式快照（modeSnapshot）**：创建 Workstream 时冻结的模式 id、版本、阶段、门禁与文档契约摘要，后续模式文件变化不回改已创建的工作流。
- **阶段材料包（stageMaterialPackage）**：按模式文档契约生成的各阶段草稿材料，每份带模板 id/version/digest 与所属阶段；草稿状态只能为 `draft` 或 `review`。
- **故事证据（storyEvidence）**：关联到提案与故事的 change、阶段文档回执、门禁结果、verify-command/integration 真实通过记录和 acceptance 场景覆盖。
- **证据化判定（evidenceVerdict）**：只有故事全部 acceptance 场景均有真实通过证据时为 `verified`；否则保持既有 ready 等状态，不允许手改。

## 聚合与不变量

### 聚合根：IterationProposal

- **标识**：提案 id（稳定、可读、可审计；同仓唯一）
- **核心字段**：`id`、`title`、`status`、`targetBlueprint`、`baseVersion`、`proposedVersion`、`storyIds`、`goals`、`nonGoals`、`acceptanceMatrix`、`risks`、`rollbackPlan`、`selectedMode`、`modeSnapshotProposal`、`materialPackage`、`approvals`、`workstreamId`、`evidence`、`createdAt`、`updatedAt`
- **不变量**：
  1. `storyIds` 必须全部存在于目标蓝图，且每条故事带非空 `acceptance`；否则创建或更新 fail-closed。
  2. 未 `approved` 的提案不得关联真实 Workstream 或 Run；任何启动请求返回 `ITERATION_NOT_APPROVED`。
  3. 状态转移只允许 `draft → review`、`review → approved`、`review → rejected`、`draft → rejected`；`approved` 与 `rejected` 为终态，不可回退；状态转移必须带 `who/at/note`。
  4. 审批 `approve` 本身不自动修改正式蓝图；修改蓝图必须是批准的提案关联的独立显式动作并产生审计。
  5. 材料包内每份文档的模板 id/version/digest 必须与对象 registry 中 pin 的一致；草稿不得出现 `approved` 或 `passing` 状态。
  6. 证据回挂只追加不可变记录；故事 `verified` 只能由全部 acceptance 场景真实通过推导，缺证据保持原状态。

### 实体：StageMaterialPackage / StoryEvidence

- `StageMaterialPackage` 归属 `IterationProposal`，包含阶段列表与每阶段文档草稿；同一提案同一模式同一模板版本只有一份有效材料包，修订产生新版本记录。
- `StoryEvidence` 以 `(proposalId, storyId, scenarioId)` 为关联键，记录证据类型、来源 Run/change、命令、退出码、时间与结果；不能覆盖已有通过记录来伪造新结果。

## 领域事件

- `IterationProposalCreated`：版本提案已创建（draft/review），不触发蓝图写入或运行。
- `IterationProposalSubmitted`：提案进入 review 待审。
- `IterationProposalApproved` / `IterationProposalRejected`：审批决策已记录。
- `ModeSelected`：提案选定开发模式并生成模式契约摘要。
- `MaterialPackageGenerated`：阶段材料草稿生成并完成模板 pin 对齐。
- `WorkstreamDryRunViewed`：只读 dry-run 计划被查看，不占用槽位。
- `WorkstreamLinked`：approved 提案绑定到新建 Workstream。
- `RunEvidenceAttached`：真实运行文档/门禁/验证证据回挂到提案。
- `StoryEvidenceVerdictUpdated`：故事 verdict 根据真实证据推导更新。

## 上下文映射

- **上游：对象模板库（Object Template Registry）** 为阶段材料包提供模板 schema、版本与 digest pin；本上下文只消费与校验，不改模板定义。
- **上游：模式契约（Mode Registry）** 提供模式阶段、门禁、文档契约与推荐输入；选定后以 `modeSnapshot` 冻结，后续变更不影响已启动 Workstream。
- **上游：蓝图（Product Blueprint）** 提供故事、验收判据与状态；提案读取蓝图快照，但写入正式蓝图必须经批准后的显式变更动作。
- **下游：Workstream 与 Sprint 规划器** 消费已批准提案的故事范围与模式快照，生成 dry-run 计划并创建 Workstream。
- **下游：运行态文档台账与对象库** 承接阶段文档回执与字段级诊断，向提案和故事提供 `present/invalid/requiredMissing` 等证据。
- **防腐层**：对外只暴露提案领域字段与状态机，不把 Workstream 内部包状态、文件系统路径或 ACP 会话细节直接泄漏到提案 API；通过适配器转换。