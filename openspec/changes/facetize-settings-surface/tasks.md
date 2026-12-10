# Tasks

## 1. 准备与基线

- [x] 1.1 读 `packages/facet-components/docs/for-agents/ui-states.md` 与 `data-table.md`/`master-detail.md`/`form-dialog.md`/`dashboard-grid.md`，列出每个设置段要用的件与 props 缺口 — 验证：proposal 的映射表逐条有「用哪件 + 缺哪些 props」结论。**落点**：`notes/section-kit-map.md`（逐段矩阵 + G1–G10 缺口；proposal 的 What Changes 已引用）
- [x] 1.2 确认 `web/src/facet-components.d.ts` shim 覆盖所需 props；缺的补进 shim — 验证：`npm --prefix web run typecheck` 通过。**结果**：shim 重写为 v1.0.0 全量公开 API（DataTable/MasterDetail 泛型、FormDialog 字段与句柄、FilterBar、KPIRow/DashboardGrid、六个 States 与共享类型）；`tsc --noEmit -p web/tsconfig.json` 只剩 5 条既有环境假象（tiptap ×2、univerjs ×3），settings/sentinel/ResourcesPage 零错误
- [x] 1.3 基线记录：`web/src/components/settings/` 行数、`states-kit` 在 settings 子树的引用数（目标 0 新增）、现有 settings e2e/单测全绿 — 验证：`node scripts/test-layout-registry-agreement.mjs`、settings 相关测试通过，行数落盘。**结果**：20 文件合计 5155 行（明细见 notes）；`states-kit` 仅 `CredentialDoors.tsx:37` 一处；registry 12/12、layout-resolution 31、layout-storage 28、credential-doors 14、connect-panels 3、websearch-settings 7 全绿；e2e 归 CI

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
- [x] 5.2 settings-surface spec 十→十三节 delta 已并入（本 change 的 delta 即真源）— 验证：`openspec validate facetize-settings-surface --strict` 通过。**结果**：`Change 'facetize-settings-surface' is valid`；十三节 canonical 集合另由 `scripts/test-layout-registry-agreement.mjs` 双向钉住（registry ↔ sections.ts ↔ 分组连续性 ↔ labelKey/testId/admin 位）
- [ ] 5.3 保留 sentinel 页回归：`/sentinel/facet-components` 渲染件全绿，主题变量生效 — 验证：sentinel 页无 console error
- [ ] 5.4 全量交 CI：`web` build + typecheck + biome + 受影响测试 — 验证：公开仓 CI run 全绿（本机不跑全量）
- [ ] 5.5 通知 `facet-components` 在途 change：11.1「paas/web 真实迁移」以本 change 的落点收口 — 验证：在该 change tasks 记一笔引用

## Run note — 2026-12-11（tide/settings-a，基线 dac92b7b1）

本次运行的写租约（只允许改这些文件）：`scripts/check-locales.{js,ts,tsx,jsx}`、
`web/src/facet-components.d.ts`、`web/package.{json,js,ts,tsx,jsx}`、
`scripts/test-layout-registry-agreement.mjs`、`openspec/changes/facetize-settings-surface/`。

- **BLOCKED 2.1–2.3、3.1–3.2、4.1–4.3、5.1** — 都要重写 `web/src/components/settings/*`（以及删
  `states-kit` 消费），不在本租约内。解除条件：把对应 Wave 交给组件切片，或放宽租约到
  `web/src/components/settings/**`。
- **3.2 另有 kit 缺口** — `FieldType` 没有 `password`，密钥输入若走 kit 会明文回显（G1）；即使有写权限，
  也需先在 `facet-components` 加 `password` 字段或按 `notes/section-kit-map.md` 记录例外（保留宿主输入）。
- **BLOCKED 5.3、5.4** — sentinel 页 console error 与全量 build/typecheck/biome 由 CI（公开仓）判定；
  本机 8GB 规则不跑全量。
- **BLOCKED 5.5** — 需改 `openspec/changes/facet-components/tasks.md`，不在本租约内。解除条件：由该 change
  的 owner 在 11.1 记一笔「paas/web 真实迁移落点 = facetize-settings-surface」。
