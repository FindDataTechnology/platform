# Tasks

## 1. 准备与基线

- [ ] 1.1 读 `packages/facet-components/docs/for-agents/ui-states.md` 与 `data-table.md`/`master-detail.md`/`form-dialog.md`/`dashboard-grid.md`，列出每个设置段要用的件与 props 缺口 — 验证：proposal 的映射表逐条有「用哪件 + 缺哪些 props」结论
- [ ] 1.2 确认 `web/src/facet-components.d.ts` shim 覆盖所需 props；缺的补进 shim — 验证：`npm --prefix web run typecheck` 通过
- [ ] 1.3 基线记录：`web/src/components/settings/` 行数、`states-kit` 在 settings 子树的引用数（目标 0 新增）、现有 settings e2e/单测全绿 — 验证：`node scripts/test-layout-registry-agreement.mjs`、settings 相关测试通过，行数落盘

## 2. Wave 1（自包含低风险）

- [ ] 2.1 StorageSection → KPIRow + DashboardGrid + kit States；删手写骨架/错误/空态 — 验证：管理态渲染同信息，读失败仍显示具名错误+重试
- [ ] 2.2 RolesSection → DataTable + ConfirmDialog（改角色/管理员位）— 验证：角色变更流程与现行为逐项相同，确认对话框为 kit 件
- [ ] 2.3 CredentialDoors 顶部总览仅换 States 件（保持纯跳转块，不删旧卡）— 验证：每扇门的 `?panel=` 锚点仍在，卡仍可 mint/paste/disconnect

## 3. Wave 2（连接面）

- [ ] 3.1 ConnectorBindingsView → MasterDetail + DataTable + kit States — 验证：绑定行增删改/详情抽屉行为与现一致
- [ ] 3.2 SearchServiceCard → FormDialog + States — 验证：保存/测试连接流程不变，密钥永不回显

## 4. Wave 3（委托与布局面）

- [ ] 4.1 MandateSection → DataTable + FormDialog — 验证：授权矩阵各列编辑与现行为一致
- [ ] 4.2 DelegationSection → FormDialog — 验证：PUT /api/fleets/delegation-policy 的归一化硬闸不变
- [ ] 4.3 LayoutSection → DataTable + 多选 — 验证：预设/按角色/按面隐藏语义不变

## 5. 收口

- [ ] 5.1 settings 子树内 `states-kit` 引用清零（其他页面不动）— 验证：`git grep -l states-kit -- web/src/components/settings` 无输出
- [ ] 5.2 settings-surface spec 十→十三节 delta 已并入（本 change 的 delta 即真源）— 验证：`openspec validate facetize-settings-surface --strict` 通过
- [ ] 5.3 保留 sentinel 页回归：`/sentinel/facet-components` 渲染件全绿，主题变量生效 — 验证：sentinel 页无 console error
- [ ] 5.4 全量交 CI：`web` build + typecheck + biome + 受影响测试 — 验证：公开仓 CI run 全绿（本机不跑全量）
- [ ] 5.5 通知 `facet-components` 在途 change：11.1「paas/web 真实迁移」以本 change 的落点收口 — 验证：在该 change tasks 记一笔引用
