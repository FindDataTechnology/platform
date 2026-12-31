# Change Summary 变更摘要：Tide 自举交付 v1

> 审核稿状态：review（**计划稿，不是交付回执**）。变更尚未实施，验证结果待在真实 Run 后回填；当前仅记录已实测的基线校验，不预填实现通过结果。

## 变更摘要

本版本计划为 Tide 增加版本提案与人在环审批、按模式生成阶段材料包、审批后 Workstream dry-run 与执行、真实证据回挂与故事 verdict 推导能力；同时把已有两条基线故事 `us-tide-dev-modes-workstreams`、`us-tide-mode-document-ledger` 纳入同一 Hybrid 批次补全 change 与运行证据。审核通过前不改正式蓝图、不创建 Workstream、不启动 Run。

## 计划变更清单

- 蓝图：待审核通过后更新 `product-blueprints/tide.yaml`，version 60 → 61，追加 `us-tide-iteration-proposal`、`us-tide-mode-material-package`、`us-tide-approved-run-evidence-loop` 三条故事，保持状态 `ready`，不伪造 `verified`。
- 版本提案领域：计划新增提案模型/存储、状态机与审批审计（拟议 `facet iteration propose|show|approve|reject`，`GET/POST /api/tide/iterations`）。
- 模式选择与材料包：计划接入模式推荐、选定模式与模板 pin 对齐，生成 Hybrid 五份阶段草稿并支持字段级诊断。
- 审批后执行：计划将 approved 提案接入 Workstream dry-run 与创建门禁；拒绝未批准提案创建 Workstream/Run。
- 证据回挂：计划把文档台账、门禁、verify/integration 与 change 证据回挂提案和故事，按真实 acceptance 证据推导 `verified`。
- 页面/CLI 可见面：提案详情、审核包导出、Workstream 关联与故事证据展示（具体路由在实现前由模型/规格确认）。

## 验证结果

- **审核前基线（已实测）**：
  - Tide 蓝图 `version 60`、53 条故事 strict 校验通过；两条新故事的 `links.changes` 为空，尚无运行证据。
  - `node facet/cli/facet.js mode list --json`：ok=true，count=8，validCount=8。
  - `node facet/cli/facet.js object-template validate --all --deep --repo .`：ok=true，12 模板版本 / 10 类模板 / 30 实例 / 8 模式声明，errors=[]，warnings=[]。
  - 只读 `sprint plan --mode hybrid --blueprint tide --no-changes --limit 10 --dry-run` 扫描到 2 个无载体故事包（本轮新增故事写入后应为 5 条）。
- **实现后待执行验证（当前未执行，不填结果）**：
  - 行为测试 TEST-001 ~ TEST-009 的红灯与绿灯真实记录。
  - TEST-010 回归：对象模板深度校验与 Tide 蓝图 strict 校验重跑。
  - Hybrid 真实 Run 的 6 阶段/9 门禁/5 份文档台账回执与 integration 证据。

## 风险与缓解

- **范围较大**：3 条新故事横跨提案、材料包、执行证据三个能力面；缓解为分阶段落地、每阶段走 Hybrid 文档与 judge 门禁，先保证提案与审批闭环再接入真实 Run。
- **基线故事重复实现风险**：两条已有故事代码已上线，Run 中需明确其任务是补证据与回归，不重复造机制。
- **包间依赖**：验证命令引用的新测试文件由实现包创建；未落地前不绑定 verifyCommand，避免假失败或假通过。
- **审批被绕过风险**：用状态机与 API 条件检查强制未批准提案不能创建 Workstream/Run，并保留审计记录。

## 后续事项

- 用户审核本审核包后，确认是否按 `blueprint-proposal.yaml` 更新正式蓝图（version 61）。
- 蓝图更新并 strict 校验通过后，创建 `tide-self-delivery-v1` Workstream 并做只读 dry-run，展示 5 个候选包与阶段/门禁/文档计划。
- 用户确认 dry-run 后才启动真实 Run；Run 完成后由证据回填本变更摘要的验证结果部分，并更新提案/故事证据。