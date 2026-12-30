# Tide 自举交付 v1 — 大版本审核包

> 状态更新（2026-12-29）：用户已批准本审核包；正式 `product-blueprints/tide.yaml` 已按提案更新为 `version 61 / 56 条故事` 并 strict 校验通过；Workstream `tide-self-delivery-v1` 已创建并暂停，只读 dry-run 已确认 5 个候选包；**尚未启动真实 Run**。
>
> 以下为开发前审核稿原文，保留作审核记录。

## 1. 版本主题

**Tide 自举交付 v1**：把「大版本蓝图提案 → 模式选择与阶段材料 → 人在环审批 → Workstream dry-run → 真实 Run → 文档/门禁/验收证据回挂蓝图故事」做成 Tide 的正式能力，并用 Hybrid 模式完成本轮自身迭代。

## 2. 事实基线（2026-12-29 实测）

- Tide 蓝图 `product-blueprints/tide.yaml`：`version 60`，53 条故事，其中 `ready 47 / blocked 4 / draft 2 / verified 0`。
- 刚补的两条故事 `us-tide-dev-modes-workstreams`、`us-tide-mode-document-ledger` 尚无承载 change，会被 `scope=blueprint tide` 的 Workstream 扫描为候选。
- 8 个内置开发模式全部通过 `mode list` 校验（`count=8, validCount=8`）。
- 对象库深度校验通过：12 个模板版本、10 类模板、30 个内置实例、8 个模式声明，0 errors / 0 warnings。
- Hybrid 真实链路已验证过：6 阶段、9 门禁、5 份必选文档全部 present；`requiredClosedByCanceled` 与 `notApplicableByPacketStatus` 已在台账/对象库/页面显式展示。
- 全局并发槽位保持 18，不因本版本调整。

## 3. 本轮纳入的 5 条故事

| 故事 | 类型 | 目标 |
|---|---|---|
| `us-tide-dev-modes-workstreams` | 已有基线补证据 | 已上线模式与 Workstream 机制完成 change 登记与真实运行证据闭环 |
| `us-tide-mode-document-ledger` | 已有基线补证据 | 模式文档台账/模板 pin/字段诊断/取消关闭口径完成真实证据闭环 |
| `us-tide-iteration-proposal` | 本轮新增 | 版本提案对象与人在环审批，未批准不改正式蓝图、不起 Workstream/Run |
| `us-tide-mode-material-package` | 本轮新增 | 按选定模式的契约生成可审核阶段材料草稿，模板 pin 对齐 registry |
| `us-tide-approved-run-evidence-loop` | 本轮新增 | 只有已批准提案可创建 Workstream；先 dry-run 再运行；真实证据回挂并推导 `verified` |

这 5 条故事在 `blueprint=tide` 下正好是无 change 载体的全部 ready 候选；审核通过并写入 3 条新故事后，dry-run 应显示 5 个候选包。

## 4. 明确的非目标

- 不修改 ACP 会话执行内核、不重写 Tide 调度/合并/落地内核。
- 不新增第 9 个开发模式，不改 8 个内置模式的阶段定义。
- 不重做对象模板 registry，不伪造 `approved/passing/present/verified` 回执。
- 不允许绕过人工审批直接写正式蓝图或启动真实 Run。
- 不把取消包关闭的文档计为 `present`，不把缺证据的故事手改为 `verified`。
- 不在本轮要求“每个领域全套文档”；按领域覆盖仍只适用于 `solution-design`。

## 5. 模式与执行形态

- 选定模式：**`hybrid`（1.1.0）**，6 阶段：`discover → model → specify → implement → verify → land`。
- 选择理由：跨问题发现、领域建模、行为规格、TDD 实现、验证与集成交付，正好为本轮新能力和 2 条基线补证据同时产出 5 份阶段文档，并带 `method-review` judge 门禁。
- 与推荐器关系：`mode recommend` 在带历史权重时倾向 fast-sprint、去历史关键词时 ddd/bdd/spec-driven 排前；本轮是跨阶段大版本，人工覆盖为 `hybrid`，理由已记录在 `execution-plan.yaml`。
- 计划：`Workstream tide-self-delivery-v1`，`strategy=batch`、`scope.blueprint=tide`、`maxItems=5`、`maxSlots=1`，全局 18 槽不变；`verifyCommand` 在实现计划确定后绑定受影响测试集。
- 审核通过后先 dry-run 展示 5 个候选包、阶段/门禁/文档计划；再次确认后才启动真实 Run。

## 6. 审核包文件

- `blueprint-proposal.yaml`：拟追加到 `product-blueprints/tide.yaml` 的 3 条新故事及拟升 `version 61` 说明，**尚未写盘**。
- `execution-plan.yaml`：模式选择、Workstream 配置、候选故事、阶段/门禁/文档、风险与回滚。
- `materials/discovery-brief.md`：Hybrid `discover` 阶段材料草稿。
- `materials/domain-model.md`：Hybrid `model` 阶段材料草稿。
- `materials/behavior-spec.md`：Hybrid `specify` 阶段行为规格草稿。
- `materials/test-plan.md`：Hybrid `implement` 阶段测试计划草稿。
- `materials/change-summary.md`：Hybrid `land` 阶段变更摘要**计划稿**（非交付回执，实施后回填真实命令与文件）。

## 7. 请审核的决策点

1. 是否认可 3 条新故事的承诺与 Given/When/Then 验收判据。
2. 是否认可用 `hybrid` 执行，Workstream 范围 `tide` + 5 条无载体故事 + `maxItems=5 / maxSlots=1`。
3. 是否认可提案 API/CLI 命名方向：`facet iteration propose|show|approve|reject`、`GET/POST /api/tide/iterations`（可在实现前调整）。
4. 是否认可阶段材料草稿的范围、假设与测试计划；确认后才更新正式蓝图（version 61）并创建 Workstream 做 dry-run。