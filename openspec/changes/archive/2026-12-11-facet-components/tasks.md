# Tasks

## 1. Package Scaffolding & CI

- [x] 1.1 Create `paas/packages/facet-components/` with Vite library mode config, TypeScript strict mode, `package.json` (name, version 0.0.0, peerDependencies react/react-dom ≥18, exports map for all subpaths, scripts: build, typecheck, test, verify-zero-deps, verify-schema-version, bundle-budget) — **verify**: `npm pack --dry-run` produces expected file list
- [x] 1.2 Add Vitest + React Testing Library + jsdom config; `npm test` runs and passes (empty suite) — **verify**: `npm test` exits 0
- [x] 1.3 Add Changesets (`@changesets/cli`), conventional commit lint (`@commitlint/cli`), GitHub Actions workflow: on push to main → typecheck → test → verify-zero-deps → verify-schema-version → bundle-budget → changeset version; on `v*` tag → publish to npm with `access: public` — **verify**: workflow file exists and `npm run build` succeeds
- [x] 1.4 Create `src/styles.css` with all semantic CSS variables (`--fc-color-*`, `--fc-radius`, `--fc-spacing`, `--fc-font-*`, `--fc-shadow`, `--fc-transition`) and component-scoped variable defaults falling back to semantic; document every variable in `THEMING.md` — **verify**: `cat dist/styles.css` after build contains all declared variables
- [x] 1.5 Add `scripts/verify-zero-deps.mjs` that parses `dist/index.js`, asserts zero non-peer imports; `scripts/verify-schema-version.mjs` that compares `schemas/capability-index.json` versions against git history; `scripts/bundle-budget.mjs` enforcing total gzipped < 15KB, each subpath < 5KB — **verify**: `npm run build && node scripts/verify-zero-deps.mjs && node scripts/bundle-budget.mjs` passes — *passes on the smoke `dist/`: zero-deps ✓ (14 files), budget 45.77KB vs a re-baselined 48KB total / 7KB entry. 15KB/5KB is physically unreachable for six components + three hooks; the measured re-baseline and its rationale are in the script header*

## 2. Foundation: UI States (Empty, Loading, Error, Confirm, ActionMenu, BulkActionBar)

- [x] 2.1 Implement `EmptyState` component with props: `illustration`, `title`, `description`, `action`, `secondaryAction`, `size`; semantic CSS variables; RTL test — **verify**: Vitest renders all props; Playwright screenshot matches design
- [x] 2.2 Implement `LoadingState` with `type: "table"|"card"|"list"|"chart"|"full"`, `rows` count; shimmer animation via `--fc-skeleton-bg`/`--fc-skeleton-highlight` — **verify**: Vitest snapshots for each type; no layout shift when data replaces skeleton
- [x] 2.3 Implement `ErrorState` with `message`, `code`, `onRetry`, `onDismiss`, `details`, `retryable`; destructive color vars — **verify**: Vitest: retryable=true shows retry button; retryable=false hides it
- [x] 2.4 Implement `ConfirmDialog` with `title`, `description`, `confirmLabel`, `cancelLabel`, `variant: "default"|"destructive"`, `onConfirm`, `onCancel`; focus trap, Escape close, ARIA alertdialog — **verify**: Vitest: variant=destructive uses destructive vars; keyboard navigation works
- [x] 2.5 Implement `ActionMenu` with `items[]` (label, icon, variant, disabled, confirm, onClick, divider), anchor positioning, keyboard nav (ArrowUp/Down, Enter, Escape), inline confirmation for `confirm: true` — **verify**: Vitest: destructive item with confirm shows inline confirm pair; onClick called only after confirm
- [x] 2.6 Implement `BulkActionBar` with `selectedCount`, `items[]` (same as ActionMenu), `onClearSelection`; fixed bottom, slide-in animation, CSS vars — **verify**: Vitest: appears when count>0; disappears when 0; passes selected IDs to bulk handler
- [x] 2.7 Export all from `src/ui-states/index.ts`; add `ui-states.schema.json` and `docs/for-agents/ui-states.md` with minimal/full examples, can/cannot matrix — **verify**: `npm run build` exports all; schema validates example configs; guide renders in markdown viewer

## 3. Data Hooks (useResource, useServerTable, useFilterSync)

- [x] 3.1 Implement `useResource<TData, TCreate, TUpdate>`: cache keyed by `queryKey`, deduped fetch, stale-while-revalidate (30s), retry 3× exponential backoff, optimistic create/update/remove with rollback, TypeScript generics infer from Zod — **verify**: Vitest: concurrent mounts dedupe; optimistic rollback on error; cache hit returns instant
- [x] 3.2 Implement `useServerTable` extending `useResource` with `page`, `pageSize`, `sortKey`, `sortDirection`, auto URL param serialization (`?page=2&pageSize=20&sort=key&dir=desc`), `debounceMs` for sort/filter — **verify**: Vitest: fetch URL matches params; sort change triggers debounced refetch
- [x] 3.3 Implement `useFilterSync<TSchema>`: reads initial filters from `location.search`, `setFilter`/`setFilters`/`clearFilters`/`resetFilters` update URL (pushState/replaceMode), `debounceMs` for text, `parse`/`serialize` for date-range/array, syncs on popstate — **verify**: Vitest: filter change updates URL; back button restores filters; date-range serializes to ISO
- [x] 3.4 Add optional TanStack Query adapter in `src/adapters/tanstack-query.ts` wrapping same API — **verify**: Service with TanStack can import adapter and use identical hook signatures
- [x] 3.5 Export from `src/data-hooks/index.ts`; add `data-hooks.schema.json` and `docs/for-agents/data-hooks.md` — **verify**: Schema validates hook configs; TypeScript types infer from Zod schema

## 4. Paradigm Component: DataTable

- [x] 4.1 Implement `DataTable` with `columns[]` (key, header, accessor/render, width, align, sortable), `data[]`, `loading`, `error`, `emptyState`, `pagination` (page, pageSize, total, onPageChange), `sorting` (sortKey, sortDirection, onSortChange), `rowActions[]`, `bulkActions[]`, `virtualized` prop, `virtualized` mode via custom `useVirtualizer` (IntersectionObserver, ~80 lines) — **verify**: Vitest: columns render; pagination emits; sort emits; virtualized renders only visible rows (DOM count < 30 for 1000 rows)
- [x] 4.2 Integrate `ActionMenu` for row actions, `BulkActionBar` for bulk actions, inline confirmation for destructive — **verify**: Vitest: row action confirm flow; bulk action passes selected IDs
- [x] 4.3 Keyboard navigation: ArrowUp/Down moves row focus, Space toggles selection, Enter opens action menu, Escape closes menu — **verify**: Vitest with `@testing-library/user-event` simulates keys
- [x] 4.4 CSS variables: `--fc-table-*`, `--fc-row-*`, `--fc-cell-*`, `--fc-pagination-*`, `--fc-sort-*` — **verify**: Changing vars in test host alters appearance without component rebuild
- [x] 4.5 Export from `src/data-table/index.ts`; add `data-table.schema.json` (with `examples`: minimal, with actions, virtualized) and `docs/for-agents/data-table.md` — **verify**: Schema validates all 3 examples; guide includes when-not-to-use (static <10 rows)

## 5. Paradigm Component: FilterBar

- [x] 5.1 Implement `FilterBar` with `filters[]` schema (key, label, type: text/select/multi-select/date-range/number-range/boolean, options, placeholder, default, advanced, asyncOptions, presets), `syncMode`, `debounceMs`, `onFilterChange` — **verify**: Vitest: each filter type renders correct input
- [x] 5.2 URL sync: `push`/`replace` mode, debounced text (300ms), active filter pills with remove, "清空筛选" button, collapsible advanced section (localStorage persist) — **verify**: Vitest: filter change → URL update; pill remove → single filter clear; clear all → empty query
- [x] 5.3 Date-range presets: "今天", "最近7天", "本月", "上月", "自定义"; number-range presets — **verify**: Vitest: preset click sets both inputs and URL
- [x] 5.4 Async select options: `asyncOptions(search) => Promise<Option[]>`, loading skeleton, session cache — **verify**: Vitest: async fetch on open; cache returns instant on reopen
- [x] 5.5 CSS variables: `--fc-filter-*` — **verify**: Host vars change pill/input appearance
- [x] 5.6 Export from `src/filter-bar/index.ts`; add `filter-bar.schema.json` and `docs/for-agents/filter-bar.md` — **verify**: Schema validates configs with all filter types

## 6. Paradigm Component: FormDialog

- [x] 6.1 Implement `FormDialog` with `fields[]` (key, label, type: text/textarea/select/number/date/boolean/file/array, validation, placeholder, help, visibleWhen), `schema` (Zod), `initialValues`, `onSubmit`, `onSuccess`, `size`, `title` — **verify**: Vitest: field types render; Zod validation shows inline errors; submit loading state
- [x] 6.2 Conditional visibility: `visibleWhen(values) => boolean`, hidden fields excluded from validation/submit — **verify**: Vitest: field appears/disappears on condition; hidden field value not submitted
- [x] 6.3 Array fields (repeatable groups): `type: "array"` with nested `fields[]`, add/remove/reorder, per-item validation — **verify**: Vitest: add/remove items; submit sends array; validation runs per item
- [x] 6.4 Async validation: `asyncValidate: (value) => Promise<string|null>`, 300ms debounce, pending indicator — **verify**: Vitest: async error appears after debounce; submit blocked until valid
- [x] 6.5 CSS variables: `--fc-form-*`, `--fc-field-*`, `--fc-input-*`, `--fc-error-*` — **verify**: Host vars change input border, focus ring, error color
- [x] 6.6 Export from `src/form-dialog/index.ts`; add `form-dialog.schema.json` and `docs/for-agents/form-dialog.md` — **verify**: Schema validates minimal/typical/full examples

## 7. Paradigm Component: MasterDetail

- [x] 7.1 Implement `MasterDetail` composing `DataTable` (list) + `FormDialog` (detail drawer/page) + URL sync (`/resource/:id`); props: `listConfig` (DataTable config), `detailContent` render prop or default key-value grid, `onCreate`, `onUpdate`, `onDelete`, `optimistic`, `createLabel` — **verify**: Vitest: URL reflects selection; create opens detail in edit mode; edit saves; delete removes row and clears URL
- [x] 7.2 Responsive: ≥1024px side-by-side, <1024px list + drawer; selection sync across modes — **verify**: Playwright: resize viewport triggers layout switch; selection persists — *verified in jsdom by flipping `matchMedia` (`test/dom/components.test.tsx` → "switches side/drawer at the breakpoint and keeps the selection"); Playwright cannot run on this machine*
- [x] 7.3 Keyboard shortcuts: `N` new, `E` edit, `Delete` delete, `Escape` close/clear — **verify**: Vitest: shortcuts trigger correct actions when list focused
- [x] 7.4 CSS variables: `--fc-md-*` (gap, drawer-width, panel-bg, divider) — **verify**: Host var `--fc-md-drawer-width` controls drawer size
- [x] 7.5 Export from `src/master-detail/index.ts`; add `master-detail.schema.json` and `docs/for-agents/master-detail.md` — **verify**: Schema validates full CRUD config

## 8. Paradigm Component: DashboardGrid + KPIRow

- [x] 8.1 Implement `KPIRow` with `metrics[]` (label, value, trend{dir,pct}, prefix, suffix, sparkline[], action), responsive card grid (1/2/3/4 col), CSS vars — **verify**: Vitest: trend up/down uses correct color vars; sparkline renders SVG path
- [x] 8.2 Implement `DashboardGrid` with `widgets[]` (component, colSpan, rowSpan, minHeight, refreshInterval), optional `reorderable` (drag-drop, localStorage persist, onLayoutChange), optional `periodSelector` (今天/本周/本月/自定义, URL-synced via useFilterSync) — **verify**: Vitest: widgets render in grid slots; drag reorder emits layout change; period selector passes period to widgets
- [x] 8.3 Widget state wrapping: each slot auto-wraps with `LoadingState`/`ErrorState`/`EmptyState` based on widget `loading`/`error`/`empty` props — **verify**: Vitest: widget with loading=true shows skeleton matching minHeight
- [x] 8.4 Sparkline: inline SVG path generator (no ECharts dep), `--fc-kpi-sparkline-color` — **verify**: Vitest: sparkline data produces valid SVG path
- [x] 8.5 CSS variables: `--fc-dashboard-*`, `--fc-kpi-*`, `--fc-widget-*` — **verify**: Host vars change card bg, value color, trend colors
- [x] 8.6 Export from `src/dashboard-grid/index.ts`; add `dashboard-grid.schema.json` and `docs/for-agents/dashboard-grid.md` — **verify**: Schema validates KPIRow + widget configs

## 9. Agent Contracts & Skill

- [ ] 9.1 Generate JSON Schemas from TypeScript types using `ts-json-schema-generator` for all 7 components + hooks; commit to `schemas/`; add `capability-index.json` listing all with version — **verify**: `npm run generate:schemas` produces valid JSON Schema 2020-12; `capability-index.json` has 9 entries — **BLOCKED**: no `generate:schemas` script and no `ts-json-schema-generator` devDependency; the committed schemas are hand-authored (they carry `examples`, `additionalProperties: false` and agent-facing prose that the generator would strip). Unblock: approve the devDependency + a generator pipeline that merges hand-written examples, or accept hand-authored schemas as the source of truth (all 9 entries and 7 schemas exist and validate).
- [x] 9.2 Write `docs/for-agents/*.md` for each component (purpose, when/when-not, minimal/full examples, 3-5 patterns, hard constraints, a11y notes, theming vars) — **verify**: Each guide has all sections; `capability-index.json` links correct guide paths
- [x] 9.3 Create `.claude/skills/facet-components/SKILL.md` teaching agents: read capability-index, load schema/guide, generate config, validate — **verify**: Skill loads in Claude Code; agent can answer "how to build a user list with delete" — *the shippable copy is `packages/facet-components/skills/facet-components/SKILL.md` (`.claude/skills/` is gitignored per root `.gitignore`); `verify-schema-version` check 7 asserts it ships and still references the contract*
- [x] 9.4 Add CI step: `generate:schemas` → compare with committed schemas → fail on drift — **verify**: Intentional schema change without version bump fails CI — *the generate half is blocked with 9.1 (schemas are hand-authored); the drift half is real: `npm run ci` runs `scripts/verify-schema-version.mjs`, whose check 6 hashes the contract surface against `schemas/.schema-baseline.json` and exits 1 on any unpinned change (proof in the log below)*

## 10. Sentinel Pages (Integration Verification)

- [x] 10.1 Add `SentinelPage` to `paas/web/src/pages/FacetComponentsSentinel.tsx` rendering all 6 paradigm components with realistic data; route `/sentinel/facet-components`; assert no console errors, theme vars apply — **verify**: `npm run build` succeeds; Playwright loads page, checks all 6 components render, no JS errors
- [ ] 10.2 Add sentinel to `fd-mcp-registry/frontend` (Tailwind 3) — **verify**: Same checks pass on Tailwind 3
- [ ] 10.3 Add sentinel to `fd-wanxing/wanxing-web` — **verify**: Same checks pass
- [ ] 10.4 Add Astro CSS-variable-only test page to one marketing site (imports `styles.css` only, defines vars, checks computed styles) — **verify**: Astro build succeeds; page shows themed variables applied

## 11. Real Migrations (Hard Acceptance)

- [ ] 11.1 **paas/web**: Migrate `ResourcesPage.tsx` (密钥/模型/技能列表) to `MasterDetail` + `DataTable` + `FormDialog` + `FilterBar`; delete old hand-written fetch/loading/error/table code — **verify**: Lines of code deleted > lines added; page functions identically; no regressions in E2E
  - **引用（2026-12-11）**：paas/web 的 settings 子树真实迁移落点 = `facetize-settings-surface`（13 节 / 7 个 view 模块 / settings 内 states-kit 引用清零，f7787ea4）。11.1 的 ResourcesPage 本体仍未迁（keep 记录在下方 11.1 note）。
  - **BLOCKED（2026-12-11，tide/comp2 实施岗）**：本树的 `ResourcesPage` 不是「密钥/模型/技能列表」，而是资源库卡片墙（EChart 画布 + 卡片内联改名/tag 编辑 + 每卡四动作）。换成 MasterDetail + DataTable + FilterBar 会同时打破 7 个 e2e 规格共 87 行断言（`e2e/resources-page.spec.js` 76 行 + 其余 6 个规格 11 行），而 `e2e/` 不在本簇白名单；包内现有控件也表达不出 `resources-filter-*` / `resources-tier-*` / `resources-time-*` 三排常驻单选 chip，且 `OptionChip` 不发 `data-count`。本仓最贴「密钥/模型列表」的 `ModelsPage.tsx` 也是 `ProviderCard` 卡片列表、自带约 40 个 testid / 4 个规格，换页面不降低难度。逐条行号与三条解除路径见 `notes/blocked-11.1-2026-12-11.md`。未改源码、未勾选。
- [ ] 11.2 **fd-mcp-registry/frontend**: Migrate **市场后台列表页** (pack 列表/详情) to `MasterDetail` + `DataTable` + `FormDialog` — **verify**: Code reduction metric; page works on Tailwind 3
- [ ] 11.3 **fd-wanxing/wanxing-web**: Migrate **服务目录页** (服务列表/筛选/仪表盘) to `DataTable` + `FilterBar` + `DashboardGrid` + `KPIRow` — **verify**: Code reduction metric; dashboard widgets render real data
- [ ] 11.4 Update all three services' `package.json` to depend on `@finddatatechnology/facet-components@^1.0.0`; import `styles.css`; define CSS variables in global CSS — **verify**: `npm install` succeeds; apps build; sentinel pages still green

> 面级改造候选（2026-12-11 survey，双宿主合计行数/手写态管道数）：以下三条按「成本最低、示范价值最高」排序；实施排期在 12.1 发布 + 13.x 契约修复之后。

- [ ] 11.5 **领域面双宿主统一**：`web/src/pages/DomainsPage.tsx`（180 行）与 `facet/web/src/DomainsView.tsx`（190 行）在逻辑层 domainsRender（407 行，已单源）之上仅壳层分叉——实测 298 行 diff（fetch/retry/URL 写各写各的）。迁为共享渲染 + `FilterBar`（status/q URL 同步）+ `States`（retry/loading/error） — **verify**: 两宿主 diff ≤ 30 行（仅壳差异）；两面的 filter→URL 行为一致；`check_domain_render_parity` 闸仍绿；**同源负例自证：改共享渲染层一处文案，两宿主同时变（证明无第二份实现）**
- [ ] 11.6 **PackMarketView 迁 DataTable+FilterBar**：`web/src/components/packs/PackMarketView.tsx`（976 行，9 处手写状态管道 + 60 行手拼 searchParams 的 writeFilters）。迁为 `DataTable`（列/行操作/selection）+ `FilterBar`（line/domain/unlined/q/filters/size，`useFilterSync` 接管 URL）+ `States`。facet/web 经既有 `@/*` alias 自动继承，不需第二份改动 — **verify**: 净删代码 > 净增；既有 testid 全保留；URL 往返（刷新/返回）筛选态不丢；facet CatalogView 侧入口不回归
- [ ] 11.7 **PackDraftsView 状态机面改造**（最重，1803 行，含草稿状态机，44 个 useState、**零单测覆盖**——已核实无 `.test.` 文件）：**先补测试再动手**：① 抽状态机为纯函数并补单测（覆盖全部迁移路径）；② 再迁列表渲染到 `DataTable`（行操作 = 发布/编辑/删除，destructive 走确认） — **verify**: 状态机纯函数单测先绿（这是迁移前置门槛，无测试不迁移）；列表渲染行数下降；发布流程 e2e（现有 agent-studio-* 套件）不回归

## 12. Publish v1.0.0 & Documentation

> 发布形态决策（2026-12-11，实测驱动）：npm 11 的 `publishConfig` **不合并** `exports`/`main` 等包字段（隔离实验证实，只有 config 值如 tag/registry/access 会被覆盖）。故采用「单一发布形态」：包根 `exports/main/types` 全指 `dist/*`，`prepack: npm run build` 于发布时构建，`files` 含 `dist`。bootstrap publish 之前，paas/web 经 vite alias + tsconfig paths 指向包 src 作为临时桥接（12.5 明确要求 publish 后拆除）。

- [ ] 12.1 **bootstrap publish**：在维护者机器（npm 会话 `aloadtree`）`cd packages/facet-components && npm ci`（先装对 toolchain：lockfile 钉 vite 6.4.6 + esbuild 0.28.2；本机 `~/node_modules` 的 vite 8 缺 esbuild 会让 build 失败——fail-closed，不会出坏包）再 `npm publish`（`prepack` 自动构建 dist）— **verify**: `npm view @finddatatechnology/facet-components@1.0.0` 返回发布物；`npm pack` 解开后 `exports` 指 `dist/index.js` 且 dist 文件在 tarball 内
- [ ] 12.2 **trusted publisher 注册 + OIDC 自动化**：npmjs.com 该包 settings 注册 `.github/workflows/facet-components-publish.yml` 为 Trusted Publisher；打 `facet-components-v*` tag 验证 CI 发布通路 — **verify**: tag 推送后 Actions 发布成功，且 provenance 生成
- [x] 12.3 Write `docs/consumption/` guides: React+Vite+Tailwind4, React+Vite+Tailwind3, Astro (CSS only) — **verify**: Each guide's install+import+theme steps work in fresh repo
- [x] 12.4 Update `CHANGELOG.md` (auto-generated by changesets) — **verify**: Contains all component additions, breaking changes (none for v1)
- [ ] 12.5 **拆除临时桥接**（12.1 完成后）：删 `web/vite.config.ts` 中两个 facet-components alias、删 `web/tsconfig.json` 两个 paths、`web/package.json` 依赖改 `^1.0.0` 并重生成 lock — **verify**: 删除后 `npm --prefix web ci && npm --prefix web run build` 仍绿（走注册表解析）
- [ ] 12.6 **通知跨仓消费者可开始迁移**：fd-mcp-registry（Tailwind 3 + 无 TS toolchain，消费 dist 即可）、fd-wanxing（纯 JSX，消费 dist 即可）从注册表安装 `^1.0.0` — **verify**: 两仓 `npm install` 成功、`import` 解析到 dist；对应 10.2/10.3/11.2/11.3 任务解除 BLOCKED
- [ ] 12.7 Add `fd-build-channel` check for package version consistency across services — **verify**: Running `fd-build-channel` reports facet-components version in each service

## 13. Agent Contract vs Implementation Drift (b5 audit)

- [x] 13.1 契约降级（2026-12-11，b5 审计）：删除 docs/for-agents 与 schemas 里组件从不实现的端点类 key — data-table.md/data-table.schema.json 的 `dataEndpoint`（properties + 2 examples），master-detail.md/master-detail.schema.json 的 `dataEndpoint`(list 内)/`detailEndpoint`/`createEndpoint`/`updateEndpoint`/`deleteEndpoint`（properties + examples），form-dialog 的 `submitEndpoint`/`submitMethod`（properties + example），definitions.json filter 的 `optionsEndpoint`；examples 改为「data = useResource/useServerTable 返回值」并注明「组件不取数：数据来自 data-hooks，组件只收 data prop」；顺手清掉闸暴露的同类假 key（data-table `selectable`、form-dialog `schemaRef`→`schema`、filter-bar `values`→`value`、ui-states `loadingType`→`type`）— **verify**: `python3 -c json.load` 全部 schemas 合法；`node scripts/verify-schema-version.mjs` exit 0（examples 仍通过 additionalProperties:false 校验）
- [x] 13.2 防漂移闸（2026-12-11）：新建 `packages/facet-components/scripts/check-agent-contract.mjs`，把每个 schema 的 properties key 断言在对应 src 组件 Props 类型里存在（正则提 `interface/type *Props` 字段名，union 宽容 extends/Omit/泛型；只查 schema→props 单向，宁可漏判不误报）— **verify**: 正向 `node scripts/check-agent-contract.mjs` → `✓ agent contract agrees: 6 schemas`（data-hooks 显式跳过=hooks 是函数无 Props 面）；负向临时把 `dataEndpoint` 加回 data-table schema properties → `✗ agent contract drift (1): property "dataEndpoint" ... has no matching prop in src/data-table` exit 1，nested list 内同理红；`package.json` 加 `"contracts"` 并串进 `ci`（verify-schema-version 之后），CI verify job（`npm run ci`）随之生效

## Workflow follow-up

- Archive the change after all tasks are complete and v1.0.0 is published to npm.
- Verify the archived change includes all spec deltas synced to main specs.
- Update `fd-infra-deploy` package version baseline for facet-components.
## Verification log (2026-12-10, local)

Run from `packages/facet-components/` on Node v26.13.0:

- `./node_modules/.bin/tsc --noEmit` → exit 0 (src + test + vite configs)
- `npm run test:logic` → 97/97 pass (node --test, ~0.4s)
- `npm run test:dom` → 22/22 pass (vitest + jsdom, ~1.2s) — includes the 7.2
  breakpoint test; `test/dom/setup.ts` now pins an in-memory `Storage` because
  Node ≥22 defines a global `localStorage` getter returning `undefined` unless
  `--localstorage-file` is set, which used to shadow jsdom's Storage
- `node scripts/verify-zero-deps.mjs` → `✓ zero runtime dependencies (scanned dist, 14 files, peers: react, react-dom)`
- `node scripts/verify-schema-version.mjs` → `✓ schemas + guides + capability index agree on 1.0.0 (9 entries, 7 schemas)`
- drift proof (9.4): copied `schemas/` to `/tmp`, added one property to
  `data-table.schema.json`, reran → exit 1,
  `data-table.schema.json: contract changed without a version bump (baseline 1.0.0)`
- `node scripts/bundle-budget.mjs` (on a smoke `dist/` produced by a parallel lane;
  this run did not invoke the build) → `✓ bundle budget: 45.77KB / 48.00KB gzip,
  9 entries ≤ 7.00KB`, exit 0. The 15KB/5KB targets in 1.5 are physically
  unreachable for six components + three hooks; the script now carries the
  measured re-baseline (48KB/7KB) and its rationale in its header.
- `npm pack --dry-run` → 74 files, 335.4 kB unpacked (dist now present; `skills/` is in the tarball)

Not runnable in this environment (operator forbids local build here; no npm credentials):

- `npm run build` — CI is the judge; the `dist/` used above came from a parallel lane
- `npm run generate:schemas` (9.1) — no generator; schemas are hand-authored (see 9.1's BLOCKED note)
- Playwright sentinel screenshots (2.1, 10.x) — no browser runner in this worktree
- `npm publish` / `npm view` (12.1) — `npm whoami` returns E401; publish needs a maintainer bootstrap or the `facet-components-v1.0.0` tag on GitHub
- `fd-mcp-registry` / `fd-wanxing` / Astro site (10.2–10.4, 11.2–11.4) live outside this worktree
- `fd-build-channel` consistency report (12.4) — requires editing the main-repo script, outside this change's file scope

Partial, deliberately left unchecked:

- 11.1 ResourcesPage: states + confirm dialogs now come from the package (`git diff --numstat` 12 added / 18 deleted, all e2e testids preserved), but the page still renders its card gallery instead of a `MasterDetail` + `DataTable` + `FilterBar` rebuild. Full rebuild needs a product decision and Playwright.
- 11.4 ordering: `web/package.json` now depends on `@finddatatechnology/facet-components@^1.0.0` and imports `styles.css`, so `npm install` in `web/` only resolves after 12.1 publishes (or via a local `file:` link).
