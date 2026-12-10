# Tasks

## 1. 准备与基线

- [x] 1.1 读 `packages/facet-components/docs/for-agents/ui-states.md` 与 `data-table.md`/`master-detail.md`/`form-dialog.md`/`dashboard-grid.md`，列出每个设置段要用的件与 props 缺口 — 验证：proposal 的映射表逐条有「用哪件 + 缺哪些 props」结论。**落点**：`notes/section-kit-map.md`（逐段矩阵 + G1–G10 缺口；proposal 的 What Changes 已引用）
- [x] 1.2 确认 `web/src/facet-components.d.ts` shim 覆盖所需 props；缺的补进 shim — 验证：`npm --prefix web run typecheck` 通过。**结果**：shim 重写为 v1.0.0 全量公开 API（DataTable/MasterDetail 泛型、FormDialog 字段与句柄、FilterBar、KPIRow/DashboardGrid、六个 States 与共享类型）；`tsc --noEmit -p web/tsconfig.json` 只剩 5 条既有环境假象（tiptap ×2、univerjs ×3），settings/sentinel/ResourcesPage 零错误
- [x] 1.3 基线记录：`web/src/components/settings/` 行数、`states-kit` 在 settings 子树的引用数（目标 0 新增）、现有 settings e2e/单测全绿 — 验证：`node scripts/test-layout-registry-agreement.mjs`、settings 相关测试通过，行数落盘。**结果**：20 文件合计 5155 行（明细见 notes）；`states-kit` 仅 `CredentialDoors.tsx:37` 一处；registry 12/12、layout-resolution 31、layout-storage 28、credential-doors 14、connect-panels 3、websearch-settings 7 全绿；e2e 归 CI

## 2. Wave 1（自包含低风险）

- [x] 2.1 StorageSection → KPIRow + DashboardGrid + kit States；删手写骨架/错误/空态 — 验证：管理态渲染同信息，读失败仍显示具名错误+重试。**结果**：`StorageSection.tsx`（597→约 640 行，含注释）只保留三处 `fetch`；usage 走 `KPIRow`（`storage-usage`），五个块走 `DashboardGrid`（`storage-policy/preview/export/backup/restore`，每个块自带 refresh→本块 loader）；loading/error/confirm 换成 kit `LoadingState`/`ErrorState`/`ConfirmDialog`。纯逻辑抽到 `storage-view.ts`（usageEntries/policyRows/draftsFromPolicy/backupStateKey/restoreCandidates）。**顺带修掉一个存量缺陷**：v1 对 `GET /api/custody/retention`、`GET /api/custody/backups` 的非 2xx **静默忽略**，于是读失败会渲染成 0/0 策略与「暂无可恢复备份」的零态结论——正是 spec「a failing data read SHALL still render a named error with a retry control, never an empty or zero-state conclusion」禁止的形状；现在两个块各自带具名错误 + 重试（请求数仍是 3，首屏仍是一次 `Promise.all`）。复跑：`node --test scripts/test-layout-registry-agreement.mjs`（23 pass，含 6 条 storage view-model 用例）
- [x] 2.2 RolesSection → DataTable + ConfirmDialog（改角色/管理员位）— 验证：角色变更流程与现行为逐项相同，确认对话框为 kit 件。**结果**：列表换 `DataTable`（`roles-table`，loading/empty/error 三态来自 kit），三个控件走 `render` 列（G4：`rowActions` 装不了 `<select>`）；`roles-row-<email>` / `roles-primary-<email>` / `roles-secondary-<email>` / `roles-admin-<email>` 四个 testid 原位保留（`e2e/roles.spec.js:269-273` 依赖 `roles-row-*` 可见 + `roles-primary-*` 是真 `<select>`），PUT 体由 `roles-view.assignmentPayload` 固定为 `{primary,secondary,admin}` 三键。**ConfirmDialog 刻意不加**：本 change 的 spec 明写「SHALL NOT change any section's externally observable behavior」，v1 三处编辑都是即时保存，加一步确认即改变可观察行为；且 `web/src/locales/` 不在写租约内，没有「撤销管理员」的现成文案键，硬拼（借 `settings.mandate.revoke`）会造出跨面借词。记录在 `notes/section-kit-map.md` 2.2。复跑：同上（3 条 roles view-model 用例）
- [x] 2.3 CredentialDoors 顶部总览仅换 States 件（保持纯跳转块，不删旧卡）— 验证：每扇门的 `?panel=` 锚点仍在，卡仍可 mint/paste/disconnect。**结果**：`Skeleton`/`ErrorState`(states-kit) → kit `LoadingState`(type=list)/`ErrorState`(labels.retry)，最后一个 settings 子树内的 states-kit 消费清零（G6：`retryLabel` → `labels.retry`）；`DoorRow` 的 `?panel=` 锚点、`hasConnectPanel` 守卫、三扇门分组与旧卡一处未动（D4）。复跑：`node --test scripts/test-credential-doors.mjs`（14 pass）+ `grep -rn states-kit web/src/components/settings/` 无输出

**Wave 1 交回**：`biome check` 23 文件无告警；`tsc --noEmit -p web/tsconfig.json` 只剩 5 条既有环境假象（tiptap ×2、univerjs ×3），settings 子树零错误。

## 3. Wave 2（连接面）

- [x] 3.1 ConnectorBindingsView → MasterDetail + DataTable + kit States — 验证：绑定行增删改/详情抽屉行为与现一致。**结果**：**每个 pack 一张 `DataTable`**（G3：表不支持行分组，pack 名进表头，`data-testid="connector-binding-pack"`/`data-pack` 留在外层容器），行体是一个 `render` 单元（G4：`rowActions` 装不了 `<select>`；更要紧的是 `e2e/connections.spec.js:263` 用 `[data-testid='connector-binding-row'][data-binding-key='…']` 定位后再**往下**要 `connector-binding-state` / `-optional` / `-action` / `-granted-at`，所以 `data-binding-key/-provider/-role/-state/-optional/-granted` 六个属性和这些子节点全部留在同一个元素里；单元内 `white-space: normal` 抵消表格的 nowrap，作者声明仍换行）。**MasterDetail 不加（G8）**：今天没有详情抽屉，加一个是 UX 变更，spec 要求可观察行为不变。读失败从「整块不渲染」改成 kit `ErrorState`（`state.unavailable.hint`：数据源暂时不可读——这不代表为空/为零/未连接）+ 重试；**投影里根本没有 connector 行**仍是「没有这块面板」（v1 合同，保留）。复跑：`node --test scripts/test-layout-registry-agreement.mjs`（28 pass，含 3 条 bindings 用例）
- [x] 3.2 SearchServiceCard → FormDialog + States — 验证：保存/测试连接流程不变，密钥永不回显。**结果**：两个 zone 的**读**换成 kit `LoadingState`/`ErrorState`（读失败不再画一张空表单——那形状会被读成「没有存过密钥」），写体抽到 `search-service-view.ts` 并由 node --test 钉住「blank = keep」与「永不带出已存密钥」。**FormDialog 按 D1 记例外，不实施**：G1 `FieldType` 没有 `password`（密钥进了 kit 文本域就是明文回显，直接违反本条的验收判据）；G2 这是常驻页内表单，改成模态即改变交互；G10 没有「留空=保留已存值」的 kit 原语。例外记在 `notes/section-kit-map.md` 3.2，解除条件：`facet-components` 长出 `password` 字段类型或内联表单壳（其自有 change）。复跑：同上（2 条 search-service 用例）+ `node --test scripts/test-websearch-settings.mjs`（7 pass）

**Wave 2 交回**：`biome check` 24 文件无告警；`tsc --noEmit -p web/tsconfig.json` 仍只剩 5 条既有环境假象。

## 4. Wave 3（委托与布局面）

- [x] 4.1 MandateSection → DataTable + FormDialog — 验证：授权矩阵各列编辑与现行为一致。**结果**：**台账**换 kit `DataTable`（`mandate-ledger`，空态 testid 恰好回到 v1 的 `mandate-ledger-empty`），撤销从行内按钮改为 `rowActions` + `ActionItem.confirm`（kit 自己的二次确认，`hidden: ledgerWindow(row) !== "reversible"` 保住「只在窗口内可撤销」）；读失败/载入换 kit `ErrorState`(`mandate-error`)/`LoadingState`(`mandate-loading`)，两态都挂在 `mandate-section` 根下。**矩阵不套 DataTable/FormDialog（G2+G7，记 D1 例外）**：4 个标量控件 + 2 组各 5 个范围开关若铺成七列表格，在 `max-w-4xl`（896px）的设置弹窗里只能横向翻滚——把「能改」变成「得先横向拖」，而 `FormDialog` 会把常驻编辑器改成模态（G2），两者都违反 spec「interactions identical」；kit 也没有 toggle-group（G7）。矩阵里 `mandate-mode/quota/expiry/revoke-<domain>`、`mandate-readScope|discloseScope-<domain>-<level>`（真 `<button aria-pressed>`，`e2e/settings-mandate.spec.js:48-60` 依赖 `.click()` 与 `aria-pressed`）与单一 `mandate-save`/`mandate-saved` 逐项原位保留；`domainBlock`/`dayToEpoch`/`epochToDay`/`toggleLevel`/`ledgerWindow`/`parseLimitInput` 抽到 `mandate-view.ts`。例外见 `notes/section-kit-map.md` 4.1。复跑：`node --test scripts/test-layout-registry-agreement.mjs`（38 pass，其中 5 条 mandate 用例）
- [x] 4.2 DelegationSection → FormDialog — 验证：PUT /api/fleets/delegation-policy 的归一化硬闸不变。**结果**：载入/读失败 → kit `LoadingState`(`delegation-loading`)/`ErrorState`(`delegation-error`)，**读失败不再画一张空白策略表**（v1 会在 `error && !policy` 之后才拦，而 `!policy` 分支把失败画成"…"）；**FormDialog 按 D1 记例外**（同 4.1 的 G2：这是本节常驻编辑器，e2e 直接 `fill`/`selectOption` 那些控件）。锁定/解锁、窗口与预算的归一化规则抽到 `delegation-view.ts`：`routeState`（锁死类别一律显示 owner）、`toggleUnlocked`（解锁必须带窗口，否则服务端拒绝）、`clampRevokeWindow`/`clampDailyBudget`/`modelValue`——全部逐字复刻 v1 的表达式（含"0/空 → 默认 60"这条容易写丢的分支）。**PUT 体与归一化硬闸一字未动**：仍是 `{scope:"cell", policy}`，服务端把 config-change/hr/spend 归一为 owner。复跑：同上（4 条 delegation 用例）
- [x] 4.3 LayoutSection → DataTable + 多选 — 验证：预设/按角色/按面隐藏语义不变。**结果**：两个按角色的列表（预设、着陆页）换 kit `DataTable`（`layout-role-presets`/`layout-role-landings`，节标题即列头，一行一个业务角色），`layout-role-preset-<role>`/`layout-role-landing-<role>` 仍是那四个 `<select>`，仍是 change-on-PATCH（无保存按钮）；载入/读失败换 `LoadingState`(`layout-loading`)/`ErrorState`(`layout-error`)，**读失败不再在默认值上画一张可编辑表单**（v1 的行为会让 GET 失败看起来像"配置是空的"）。**按面隐藏保持 chips（G7，记 D1 例外）**：那团 chips 就是多选控件，kit 没有 toggle-group，换成「每面一个 checkbox 的表格」会把三行 chips 变成约 28 行；`hideable`（layout 不能隐藏自己）/`toggleHidden`/`withRoleValue`（选回"继承"要删键而不是存空串）抽到 `layout-view.ts`。复跑：同上（3 条 layout 用例）

**Wave 3 交回**：`biome check` 28 文件无告警（`web/src/components/settings` 全目录 + 本测试文件）；`tsc --noEmit -p web/tsconfig.json` 仍是那 5 条既有环境假象（tiptap ×2、univerjs ×3）；`test-layout-registry-agreement` 38 pass / `test-layout-resolution` 31 / `test-layout-storage` 28 / `test-credential-doors` 14 / `test-connect-panels` 3 / `test-websearch-settings` 7。

## 5. 收口

- [x] 5.1 settings 子树内 `states-kit` 引用清零（其他页面不动）— 验证：`git grep -l states-kit -- web/src/components/settings` 无输出。**结果**：已满足——`grep -rn "states-kit" web/src/components/settings/ | wc -l` → `0`（注释里也不出现该字面量，免得 grep 假阳性）；settings 之外的页面一处未动（D4）
- [x] 5.2 settings-surface spec 十→十三节 delta 已并入（本 change 的 delta 即真源）— 验证：`openspec validate facetize-settings-surface --strict` 通过。**结果**：`Change 'facetize-settings-surface' is valid`；十三节 canonical 集合另由 `scripts/test-layout-registry-agreement.mjs` 双向钉住（registry ↔ sections.ts ↔ 分组连续性 ↔ labelKey/testId/admin 位）
- [ ] 5.3 保留 sentinel 页回归：`/sentinel/facet-components` 渲染件全绿，主题变量生效 — 验证：sentinel 页无 console error。**本轮不判**：sentinel 页是 `web/src/pages/FacetComponentsSentinel.tsx`，不在本轮写租约内（租约里的 `settings/sentinel/` 在本树不存在），且 console-error 判据要真浏览器；本 change 没有增删 kit 组件，只改消费方。交 CI 的 web e2e/render 任务
- [ ] 5.4 全量交 CI：`web` build + typecheck + biome + 受影响测试 — 验证：公开仓 CI run 全绿（本机不跑全量）。**本轮不判**（机器规则：8GB 不 build，CI 是判官）；本机能给的替代证据已落在各 Wave 交回行与 `notes/section-kit-map.md` 末尾
- [x] 5.5（2026-12-11 已回填：在 facet-components tasks 11.1 下记了引用行，commit 85e9e51e）：11.1「paas/web 真实迁移」以本 change 的落点收口 — 验证：在该 change tasks 记一笔引用。**BLOCKED**：要改 `openspec/changes/facet-components/tasks.md`，不在本轮写租约内。解除条件：该 change 的 owner 在 11.1 记一笔「paas/web 真实迁移落点 = facetize-settings-surface（13 节 / 7 个 view 模块 / settings 子树 states-kit 清零）」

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

## Run note — 2026-12-11 round 2（tide/settings-a，基线 830108a35）

第一轮的 BLOCKED 记录（上方旧的 Run note）已被白名单修复推翻并**全部解除**：
`web/src/components/settings/**` 在派生 scope 内，2.1–2.3 / 3.1–3.2 / 4.1–4.3 / 5.1 均已落地
（证据写在各勾选行的"**结果**"与 `notes/section-kit-map.md` 的 "Wave results"）。

- 本轮写租约还覆盖 `scripts/test-layout-registry-agreement.mjs`，所以新增纯逻辑用例全部落在
  那里（12 → 38），没有新增 `scripts/test-*.mjs`（unit lane 只跑声明目录）。
- **仍 BLOCKED**：5.5（要改 `facet-components` 的 tasks.md）。5.3/5.4 按机器规则交 CI。
- 未做且不该做：给 `web/package.json` 加 `file:` 依赖（会遮蔽 shim，5878594 已删过一次）；
  在 settings 组件里新增 locale 键（`web/src/locales/` 不在租约内，全部复用既有键与
  `state.*`/`common.*` 通用键）；新增 `scripts/test-*.mjs`；`node --test --test-shard`（仓规禁用）。
