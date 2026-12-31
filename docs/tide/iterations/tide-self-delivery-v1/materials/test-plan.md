# Test Plan 测试计划：Tide 自举交付闭环

> 审核稿状态：review（开发前测试计划；当前尚未执行红灯/绿灯，开发阶段将补充真实命令、退出码、失败摘要与通过记录）

## 测试策略摘要

采用测试驱动（TDD）与分层回归：先编写覆盖 Behavior Spec 场景的红灯测试并留存真实失败输出，再实现直至绿灯；同时回归现有对象模板、开发模式、文档台账与蓝图校验，确保不破坏既有 8 个模式与 Hybrid 真实链路。测试命令统一从仓库根目录运行，测试数据使用临时目录/临时提案文件，不触碰正式蓝图与生产 3155 数据。

## 测试用例

| 用例 | 对应场景 | 行为与预期 | 测试层级 | 拟运行命令 |
|---|---|---|---|---|
| TEST-001 | SCN-001 | 创建版本提案返回 draft/review，提案字段完整，正式 blueprint 哈希不变，未创建 Workstream/Run | 单元 + HTTP 路由 | `node --test test/tide-iteration-proposal.test.mjs facet/iteration-routes.test.mjs` |
| TEST-002 | SCN-002 | 不存在故事、空 acceptance、缺理由三类非法输入返回结构化错误且无新增提案 | 单元 + HTTP 路由 | `node --test test/tide-iteration-proposal.test.mjs facet/iteration-routes.test.mjs` |
| TEST-003 | SCN-003 | draft→review→approved/rejected 合法；终态回退与 draft 直接 approve 被拒；审批记录 who/at/note 落盘 | 单元 + HTTP 路由 | `node --test test/tide-iteration-proposal.test.mjs facet/iteration-routes.test.mjs` |
| TEST-004 | SCN-004 | draft/review/rejected 提案创建 Workstream 或启动 Run 返回 ITERATION_NOT_APPROVED 且无新记录 | 单元 + 集成 | `node --test test/tide-iteration-proposal.test.mjs facet/iteration-routes.test.mjs` |
| TEST-005 | SCN-005 | 模式推荐返回排序理由；为提案选定 hybrid 后快照含 6 阶段/5 文档/版本 1.1.0；可手工选其他内置模式 | 单元 + HTTP 路由 | `node --test test/development-modes.test.mjs test/tide-iteration-proposal.test.mjs` |
| TEST-006 | SCN-006 | 生成 5 份阶段材料草稿，模板 id/version/digest 与 registry 一致，草稿状态仅为 draft/review，无占位符标记 | 单元 + 模板校验 | `node --test test/development-document-ledger.test.mjs test/tide-iteration-proposal.test.mjs` |
| TEST-007 | SCN-007 | 缺文档、digest 不匹配、引用不存在路径均 fail-closed 并返回字段级诊断 | 单元 + 对象模板校验 | `node --test test/development-document-ledger.test.mjs facet/object-routes.test.mjs` |
| TEST-008 | SCN-008 | dry-run 返回 5 个候选/阶段/门禁/文档且不写 Workstream/不占槽；确认创建后 Workstream 绑定 proposalId 与 modeSnapshot | 集成 | `node --test test/tide-workstreams.test.mjs facet/iteration-routes.test.mjs` |
| TEST-009 | SCN-009 | 真实 Run 证据回挂：全场景证据故事推导 verified，部分证据故事保持 ready，取消包不计 present | 集成 | `node --test test/tide-workstreams.test.mjs test/development-document-ledger.test.mjs` |
| TEST-010 | 回归 | 现有 8 模式校验、对象模板深度校验、Tide 蓝图 strict 校验全部通过 | 回归 | `node facet/cli/facet.js object-template validate --all --deep --repo . && node scripts/check-product-blueprint.mjs --strict product-blueprints/tide.yaml` |

## Red-Green 记录

当前处于审核前阶段，以下记录如实标明尚未执行；开发阶段每完成一个测试文件后将回填真实命令、退出码与失败/通过摘要，不预填成功。

| 用例组 | Red（预期失败） | Green（预期通过） | 状态 |
|---|---|---|---|
| TEST-001 ~ TEST-004 | 尚未执行：等待审核通过后先写测试并运行记录真实红灯 | 尚未执行：实现后运行并记录退出码 0 | 计划中 |
| TEST-005 ~ TEST-007 | 尚未执行：等待审核通过后先写测试并运行记录真实红灯 | 尚未执行：实现后运行并记录退出码 0 | 计划中 |
| TEST-008 ~ TEST-009 | 尚未执行：等待审核通过后先写测试并运行记录真实红灯 | 尚未执行：实现后运行并记录退出码 0 | 计划中 |
| TEST-010 | 当前基线已通过：对象模板校验 12 模板/30 实例/8 模式，0 errors；蓝图版本 60 strict 通过 | 实现完成后重跑并记录结果 | 基线通过，待回归 |

## 重构说明

- 实现前先确认真实入口文件与存储路径（提案存储、CLI 命令、HTTP 路由、页面挂载点），不强行复用 `lib/story-proposals.js` 以免混淆单故事提案与版本提案生命周期。
- 先在隔离测试环境验证创建/审批/材料包/证据回挂，再写迁移或接入代码；每次重构保持现有 `/api/tide/stories`、`/api/tide/workstreams`、`/api/tide/document-ledger` 行为不变。
- `verifyCommand` 绑定在受影响测试文件实际创建并通过后执行，避免 Workstream 验证命令引用尚不存在的文件。