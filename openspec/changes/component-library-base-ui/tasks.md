# Tasks: component-library-base-ui

> 机器可执行计划以 `tasks.yaml` 为准（18 张卡：16 implement + 1 review + 1 verify）。本文件是人类可读投影。

## 1. 共享 design token（us-fc-shared-tokens）

- [x] 1.1 新建 `packages/facet-tokens`（tokens.css + tokens.json，shadcn 语义名 + light-dark 成对）+ `scripts/check-design-tokens.mjs` + `scripts/test-design-tokens.mjs` — 验证：`node --test scripts/test-design-tokens.mjs`（14 tests pass，含 8 条负例：字面色值 / 未登记 token / 未成对颜色 / manifest 漂移 / 悬空别名 / 缺 color-scheme / `--muted-foreground` 降到 2.1:1 子进程 exit 1）+ `node scripts/test-design-tokens.mjs`（exit 0，light 34/34、dark 34/34 配对过 AA）+ `node scripts/check-design-tokens.mjs`（共享源 38 色对/13 标量/5 别名自洽；两包 coverage 100%（164/164、107/107）；剩余 36 条 literal-color 落在 facet-components 与 chat-kit 的 styles.css，属 1.2）
- [x] 1.2 facet-components `src/styles.css` 与 chat-kit `src/styles.css` 改引用共享 token 并保留 `--fc-*`/`--fd-chat-*` 别名；paas/web `globals.css` 只覆写语义 token，哨兵页 `/sentinel/facet-components` 同步换色；design-lint 0 新增 — 验证：`node scripts/check-design-tokens.mjs`（共享源 35 色对/4 标量/51 别名，coverage 100% 200/200 与 181/181，62/62 AA，零包内字面色值）+ `node --test scripts/test-design-tokens.mjs`（13 tests pass，负例 8 直接追加 `#2563eb` 字面色值判红）+ `node scripts/design-lint.mjs`（0 新增违例，仅 1 条 hint）

## 2. Base UI 原语（us-fc-base-ui-primitives）

- [x] 2.1 facet-components 引入唯一 runtime dep `@base-ui/react@^1.10.0`；Dialog/Menu/Select/Combobox/Tooltip 换 Base UI；删自研 focus-trap；`verify-zero-deps` 改白名单；devDeps 加 axe-core — 验证：`npm --prefix packages/facet-components run ci`（exit 0：typecheck、37/37 dom tests、build、verify-zero-deps、verify-schema-version、contracts、bundle-budget、pack-check 全过；MasterDetail 抽屉换 Base UI Dialog，filter-bar 文本输入补 `aria-label` 后去掉 `test.fails`；Vite 外置 `@base-ui/react` 后 bundle 回到预算内）
- [x] 2.2 `test/dom/a11y.test.tsx`：Tab 圈定 / Esc 关闭归还焦点 / 方向键 / axe serious 0 — 验证：`npm --prefix packages/facet-components run test:dom`（2 files / 37 tests pass，exit 0；a11y 14 条含 Tab 环 11 次正反向均留在 dialog 内且页外容器 `aria-hidden`、Esc 关闭后焦点回 trigger（FormDialog/ActionMenu）、ArrowDown+Enter 选值（ActionMenu 首项、FilterBar select 提交 `{status:"active"}`）、axe serious 0；负例对照 `describe("the gate itself")`：无名 input 判 `label` serious、带 label 的 input 判空 —— 证明这套断言会红）。另有 `test.fails` 记录已知缺口：FilterBar 自由文本输入无 `aria-label`（`src/filter-bar/index.tsx`，属 2.1 白名单，本卡不可改）；`setup.ts` 补 jsdom 缺的 `PointerEvent`（Base UI 键鼠激活依赖）。

## 3. 发布与拆源码桥（us-fc-publish-npm）

- [ ] 3.1 版本 `1.1.0` + `check-publish-manifest.mjs` + `CHANGELOG.md` + workflow 更新；`npm ci` 全绿
- [ ] 3.2 `npm publish` 到 `@finddatatechnology/facet-components@1.1.0`（env-gated：维护者 npm 授权或 Trusted Publisher）
- [ ] 3.3 paas/web 拆 `vite.config.ts` 源码 alias、`tsconfig.json` paths、`web/src/facet-components.d.ts`，依赖 npm 版本；build + typecheck 绿

## 4. registry / preset / agent 发现（us-fc-registry-cli）

- [x] 4.1 `scripts/build-registry.mjs` 产出 shadcn registry-item JSON（registry/index.json + 每组件一条）+ `scripts/check-registry.mjs` + 消费文档 — 验证：`node packages/facet-components/scripts/build-registry.mjs`（`registry written: 0 file(s)`，与磁盘逐字一致；`--check` → `registry in sync`）+ `node scripts/check-registry.mjs`（exit 0，`registry 绿：10 条 item / 33 个文件；capability 覆盖 9 个组件`）+ `node --test scripts/check-registry.mjs`（16 tests pass，含 16 条负例：缺 files/name/cssVars、文件不存在、content 漂移、type 不在白名单、registryDependencies 悬空、capability 未覆盖、target 破坏 src 布局、同名重复、生成物漂移与孤儿文件、未归属分节、归属表残留）；真实数据负例：抽掉 `registry/data-table.json` → rc 1（`item-file-missing` + 3 连带）、放孤儿 `registry/ghost-item.json` → rc 1（`orphan-file`）、副本注入未登记分节 → rc 1（`section-unowned Layer 2: new-widget`）且生成器拒绝写盘、副本分节改名 → `section-owner-stale menu` + `section-unowned menu-renamed`
- [x] 4.2 preset（finddata.json）+ `scripts/build-preset.mjs --check`（生成同名语义 token 并过对比度）— 验证：`node packages/facet-components/scripts/build-preset.mjs --check`（exit 0：`preset 绿：finddata —— 颜色 36/36 双态齐、标量 3（宿主 3 条同值）、与 globals.css 31 名同值、宿主 40 条声明全部可判、对比度 62 对过 AA（最低 dark: border on card = 1.27:1 / 门槛 1.2:1）、生成器输出逐 token 对上`）+ `--self-test`（exit 0，13 类判定 + 62 对比对在真 preset 的副本上全部红过）+ 真实数据 CLI 负例（改的是真实 globals.css / preset 的**副本**，`--globals-css` / `--presets-dir` 指过去）：宿主 `--radius` 0.625rem→0.5rem → `scalar-drift … "0.625rem" ≠ "0.5rem"` rc 1；宿主 `--font-sans` 插 `"Inter"` → `scalar-drift` rc 1；preset `--radius`→0.75rem → `scalar-drift` rc 1；dark `--muted-foreground`→0.30 → `contrast-below-aa 1.42:1（需 4.5:1）`+`value-drift` rc 1；dark 删 `--scrim` → `missing-token`+`unpaired-token`+`generate-missing-token` rc 1；宿主加 `--color-brand-new` → `host-token-unknown` rc 1；宿主 `--color-success` 写成单值 → `host-declaration-unparsed` rc 1；preset 加 `--brand` → `unknown-token` rc 1；`--preset nope` → `preset-code-unknown nope: 可用 preset —— finddata` rc 1。本轮补上 5c 标量同名同值（`--radius`/`--font-sans`/`--font-mono` 归一后逐字比；此前只比颜色，宿主调半径 preset 静默变旧）与别名 token 直写 `var(--x)`（不再包 `light-dark(var,var)`），横幅的「最低」改为点名真正取到最低的那一对而非硬编码「分隔线地板」。`npx biome check scripts/build-preset.mjs` 干净。遗留（报回调度岗，非本卡白名单）：`build-preset --check` 不在 `package.json` `ci` 也不在 `scripts/unit-shard.mjs::UNIT_DIRS` 车道，无 CI 读者；`packages/facet-tokens` 与 `scripts/test-design-tokens.mjs` 在本 worktree 与 origin/main 均不存在，故 spec 的「preset 初始化后 `node scripts/test-design-tokens.mjs` 退出 0」在本树无法执行
- [ ] 4.3 `llms.txt` + `SKILL.md` + `capability-index.json` registry 字段 + `check-agent-discovery.mjs`

## 5. 全系统清单与冻结门（us-fc-adoption-inventory）

- [x] 5.1 `docs/component-library-adoption.json`（13 React + 5 Astro 系统）+ `scripts/check-component-adoption.mjs` + `scripts/test-component-adoption.mjs` — 验证：`node --test scripts/test-component-adoption.mjs`（17 tests pass，含真实工作区根对拍与临时根发现器正例）+ `node scripts/check-component-adoption.mjs --self-check`（exit 0，systems 18 = react 13 + astro 5，status adopted 1/pilot 3/planned 14）+ `--root <工作区根>` 对拍 consistent；负例（删 fd-wire/web）在真实目录上 exit 1 并点名 `missing-on-inventory: 磁盘上有系统 fd-wire/web，清单未登记`
- [x] 5.2 `scripts/design-lint.mjs` 增 `frozen-old-primitive` 规则（新增引用旧 `@/components/ui/*` 判红）+ 19 个旧原语标 `@deprecated` — 验证：`node --test scripts/test-design-lint-freeze.mjs`（15 tests pass；负例在真实数据上：拷真实页 `web/src/pages/ResourcesPage.tsx`（pin 2）+ 追加 1 条 `@/components/ui/button` import → CLI rc 1、`frozen-old-primitive found 3, allowed 2` 并点名该文件；对照（原文拷贝）rc 0）+ 红绿对照（抽掉 `toast.tsx` 的 `@deprecated` → 该测例红，还原即绿）+ `node scripts/design-lint.mjs`（rc 0，全树 141 面 397 条既存引用 pin 内，0 新增；`--json` 增 `frozen` 段）+ `node --test scripts/test-design-lint.mjs`（29 pass，既有颜色基线 canary 不受影响）+ `node --test scripts/test-unit-shard-coverage.mjs`（8 pass，新测例在车道内）+ biome 21 文件干净

## 6. 迁移路径（us-fc-migration-path）

- [x] 6.1 `docs/component-library-migration.md`（19 个旧原语映射）+ `scripts/check-migration-map.mjs` — 验证：`node scripts/check-migration-map.mjs`（rc 0，`migration-map 绿：25/25 个旧原语有映射（replace 3 / partial 1 / keep 21）`，并沿 `export * from` / `export {…} from` / `@ds/*` 解析到真实现）+ `node scripts/check-migration-map.mjs --self-test`（14 tests pass，负例全部基于真实文档 + 真实源码做变异：删一行 → `missing-entry`、ConfirmDialog 标 keep → `keep-but-exported`、目的地写成不存在的符号 → `unknown-destination`、子路径写错 → `destination-subpath-mismatch`、符号改名不同步 → `export-not-found`、重复行 → `duplicate-entry`、注入 ghost.tsx → `missing-entry`、目的地清空 → `destination-empty`、备注空/partial 备注太短、计数标记漂移、备注含未转义 `|` → `row-malformed`）+ 真实数据 CLI 红绿对照（拷真实文档到 /tmp 删 `confirm-dialog.tsx` 行 → rc 1 `[missing-entry] confirm-dialog.tsx` + 两条 `marker-drift`；`--ui-dir` 指向只留 `button.tsx` 的真实目录 → rc 1 逐行 `orphan-entry` 点名 card.tsx…；ConfirmDialog 行改 keep → rc 1 `keep-but-exported: ConfirmDialog（子路径 ui-states）`；还原真实文档 → rc 0）+ `node --test scripts/test-design-lint-freeze.mjs`（17 pass，5.2 的 `@deprecated` 头注释指向本映射表断言仍绿）+ `node --test scripts/test-unit-shard-coverage.mjs`（8 pass）+ biome（`check-migration-map.mjs` 干净）。负例内嵌在闸的 `--self-test`：本卡白名单只有这两个文件，`scripts/test-*.mjs` 不在白名单、新建也进不了车道
- [ ] 6.2 `web/src/pages/ResourcesPage.tsx` 迁到新库组件并去掉 `@/components/ui/*` 引用；build 绿

## 7. 契约版本同步（us-fc-agent-contract-sync）

- [ ] 7.1 契约版本（capability-index / schema / guide / SKILL.md）= `package.json` 1.1.0，`contracts` 与 `verify-schema-version` 硬校验

## 8. 视觉门（us-fc-visual-a11y-gate）

- [x] 8.1 Playwright 配置 + `test/visual/visual.spec.ts` + 12 类组件基线截图；`test:visual` 绿 — 验证：`npm --prefix packages/facet-components run test:visual`（12 passed，6 范式 + 6 状态逐一截图、console error/pageerror 必须为 0；`maxDiffPixelRatio=0.002`）；负例把 `--fc-empty-padding` 从 5 改到 30 → 仅 EmptyState 判红并点名（3180 pixels 差异），还原即绿

## 9. 评审与验证

- [ ] 9.1 review（tide-reviewer）→ `notes/review.md` 含 `verdict: pass`
- [ ] 9.2 verify（tide-verifier）→ `notes/verify.md` 含 `verdict: pass` + `npx openspec validate component-library-base-ui --strict`

## 范围外

- 清单里其余 20 个 React/Astro 系统的真实迁移：逐仓另立 change。
- 非 React 栈（fd-erp/site、sub2api/frontend、paas/app、paas/miniapp）：不做。