# Behavior Spec 行为规格：Tide 自举交付闭环

> 审核稿状态：review（开发前阶段材料；所有场景 `status: planned`，只有真实运行通过后才可改为 `passing`）

## 规格摘要

本规格用外部可观察行为定义「版本提案、人在环审批、模式选择与阶段材料包、审批后 Workstream 执行、真实证据回挂」五条主行为。所有场景均从用户/CLI/API 可观察面描述，不约束内部模块细节；当前均为待实现/待验证计划状态。

## 场景

### SCN-001 创建版本提案不修改正式蓝图

- **status**：planned
- **given**：目标蓝图 `tide` 存在，候选故事列表包含已存在的 `us-tide-iteration-proposal` 且其 acceptance 非空；记录当前 `product-blueprints/tide.yaml` 文件内容哈希
- **when**：操作者通过拟议 API `POST /api/tide/iterations` 或 CLI `facet iteration propose` 提交版本提案
- **then**：返回提案 id 与 `status=draft`（可显式提交为 `review`），提案内容包含目标、故事范围、非目标、验收矩阵、风险/回滚和模式推荐；`product-blueprints/tide.yaml` 文件哈希保持不变；没有创建 Workstream 或 Run

### SCN-002 非法提案输入 fail-closed

- **status**：planned
- **given**：提交的提案引用了不存在的故事 id，或某条故事 acceptance 为空，或缺少提案理由
- **when**：调用创建版本提案接口/命令
- **then**：返回结构化错误（明确字段与原因），失败退出码非 0；不产生新的提案记录，不修改蓝图或工作流

### SCN-003 方案审批状态机与审计

- **status**：planned
- **given**：存在一个 `review` 状态的版本提案
- **when**：主理人执行 `approve`（带 `who`、`note`）或 `reject`
- **then**：状态分别变为 `approved` / `rejected`，approvals 追加一条含 `who/at/note/from/to` 的记录；对 `approved` 或 `rejected` 提案再次流转返回结构化错误且状态不变；对 `draft` 提案直接 `approve` 被拒绝

### SCN-004 未批准提案不能创建 Workstream 或启动 Run

- **status**：planned
- **given**：提案状态为 `draft`、`review` 或 `rejected`
- **when**：尝试基于该提案创建 Workstream 或启动真实 Run
- **then**：返回 `ITERATION_NOT_APPROVED` 结构化错误，Workstream 列表和 Run 列表均无新增记录，不占用槽位、不启动 ACP 会话

### SCN-005 模式推荐与人工选定模式

- **status**：planned
- **given**：已创建的版本提案带目标与迭代说明，模式注册表存在 8 个合法内置模式
- **when**：查询模式推荐（拟议 `GET /api/tide/modes/recommend`）并为提案选定 `hybrid`
- **then**：推荐结果返回排序和理由；提案记录所选 `hybrid` 及其版本 `1.1.0`、6 阶段与 5 份必选文档契约；也可人工选择其余 7 个内置模式而不被推荐器强制改写

### SCN-006 阶段材料包生成且模板 pin 对齐

- **status**：planned
- **given**：版本提案已选定 `hybrid@1.1.0`
- **when**：生成阶段材料包（CLI/API 触发或随提案创建）
- **then**：生成 5 份草稿：discovery-brief、domain-model、behavior-spec、test-plan、change-summary；每份带模板 id/version/digest，与对象 registry 中对应 `doc-*@1.0.0` 一致；草稿状态只为 `draft` 或 `review`，不含伪造的 `approved/passing` 值或占位符标记

### SCN-007 材料包字段级诊断与拒绝不完整包

- **status**：planned
- **given**：一份阶段材料包缺少必选文档，或某份文档模板 digest 与 registry 不一致，或引用了不存在的路径
- **when**：运行对象模板/材料包校验
- **then**：返回 ok=false 与字段级诊断（文档 id、字段、原因），不将材料包标记为可审核通过，也不启动 Workstream

### SCN-008 只读 dry-run 预览与证据化创建 Workstream

- **status**：planned
- **given**：存在一个 `approved` 版本提案，其故事范围为 5 条无载体故事
- **when**：主理人请求 Workstream dry-run 预览（拟议 `POST /api/tide/iterations/:id/workstream/dry-run` 或 CLI `sprint plan --dry-run` 关联提案）
- **then**：只读返回候选故事 5 条、modeSnapshot 摘要、scope、maxItems/maxSlots、6 阶段/门禁/5 文档计划；不创建 Workstream、不写运行记录、不占槽位；确认后创建 Workstream 时绑定 `proposalId`，其 modeSnapshot 不可被后续模式更新回改

### SCN-009 真实 Run 证据回挂与 verified 推导

- **status**：planned
- **given**：一个已绑定 approved 提案的 Workstream 完成真实 Run，其中包 A 的 acceptance 场景全部有文档回执、门禁、verify-command 与 integration 真实通过证据；包 B 只完成部分场景证据
- **when**：查询提案详情或蓝图故事状态
- **then**：提案详情返回关联 Run、change、文档台账 `present/invalid` 摘要、门禁结果和逐 acceptance 场景覆盖；包 A 对应故事 verdict 推导为 `verified`；包 B 对应故事保持 `ready`，不出现无证据的 verified；取消包的文档不计入 present

## 边界情况

- 提案引用的故事已有 active change 载体：默认创建提案时给出冲突诊断，或要求显式排除/声明；不允许重复开包。
- 同一条故事被两个已批准提案同时纳入：创建第二个 Workstream 前给出冲突提示或去重，防止重复 Run。
- 模式在提案创建后被更新：已批准的提案保留模式快照，但 dry-run/创建 Workstream 时提示版本差异并需重新确认。
- 模板 registry 中某模板版本被废弃或 digest 变化：材料包校验 fail-closed，提示重新生成草稿。
- 审批与创建 Workstream 并发：以提案状态持久化事务/条件写入保证只有 approved 才能关联 Workstream，冲突请求结构化失败。

## 待确认问题

- 提案默认保存在仓库可追踪路径还是运行态数据库/JSON；若同时支持，两者一致性规则需明确。
- `approve` 后是否在同一次用户确认中允许修改正式蓝图，还是拆成两个确认动作（当前计划拆成蓝图审核 + 启动 Run 两次确认）。
- 是否需要在看板提供提案列表/详情与审批按钮，还是本期先开放 CLI/API + 只读页面展示。