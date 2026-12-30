# Tasks

> 状态（2026-12-31 收口）：全部 1.x–5.x 已落地并逐条核对。落地形态与本清单早期
> 写法不同——条目表是 `registry/supply.json`（31 条）+ `registry/kernel-boundary.json`，
> 预算常量外置在 `registry/surface-budgets.json`，版本漂移检测在
> `registry/lib/versions.mjs`，gzip 实测补了独立脚本 `scripts/measure-supply.mjs`。
> 三处曾判为"未实现"的项（lockfile 双版本、build:budget、CI 挂载）核实后其实都在，
> 是核对时找错了文件；真正的缺口是 1.2 的测量脚本与 4 条版本漂移，两者本次都补掉了。

## 1. 登记表

- [x] 1.1 条目表（落成 `registry/supply.json`，31 条；L0 facet-tokens / L1 @base-ui/react / L2 pattern / L3 上游 echarts·@xyflow/react·shiki·react-markdown·@xterm 均在其中）：L0 `facet-tokens`；L1 `@base-ui/react`；
      L2 现有 5 pattern + KPIRow + ui-states + data-hooks；L3 先登记已有上游（echarts / @xyflow/react /
      shiki / react-markdown+remark-gfm / @xterm/xterm）并标注 `pending-wrapper: true`
- [x] 1.2 每条的 `gzipKB` 用同一方法实测：`scripts/measure-supply.mjs`（esbuild bundle + gzip -9，React/react-dom/@base-ui 保持 external，CSS 条目按文件自身 gzip），`measuredAt` 写实测日期 —— 2026-12-31：active 20/20 全部有实测值（本次补齐 8 条：data-table 9.9 / master-detail 17.3 / form-dialog 6.7 / filter-bar 7.4 / dashboard-grid 9.6 / ui-states 6.6 / data-hooks 4.7 / facet-tokens 3.0 KB）
- [x] 1.3 `replaces` 组（`highlight-shiki` ↔ `highlight-prismjs`，prism 已置 banned）：`syntax-highlight`(shiki ↔ prismjs)、`markdown`、`table-kernel`、`theme-util`(cva/clsx/
      tailwind-merge)、`icon`(lucide)、`chat-surface`(chat-kit ↔ fd-conversation-kit ↔ assistant-ui)、
      `chart`(echarts 整包 ↔ 按需)

## 2. 闸门

- [x] 2.1 `scripts/check-component-registry.mjs`（扫 3 个 root：未登记 / 禁用 / 双活跃 / 坏条目四类判定）：扫两个前端与 facet-components 的 import 图，判
      `UNREGISTERED_DEPENDENCY` / `DUPLICATE_RUNTIME` / `MISSING_REGISTRY_FIELD`，支持 `--json`
- [x] 2.2 内置 allowlist（react / react-dom / 类型包 / node 内建）（react / react-dom / 类型包 / node 内建），可配置
- [x] 2.3 双版本检测读各自 lockfile（`registry/lib/versions.mjs`；major 分裂=error，minor/patch=VERSION_DRIFT warn，回退读 node_modules 实际版本；25 包可比、12 unresolved）的 resolved 版本，输出两处引用路径 —— 2026-12-31：初跑报出 4 条真实漂移（react 19.3.1/19.2.7/19.3.0、react-dom 同、react-router-dom 7.18.4/7.18.5、react-i18next 17.0.11/17.0.15），已把两个前端统一到 react 19.3.1 / react-router-dom 7.18.5 / react-i18next 17.0.15，漂移清零，两端重建通过

## 3. 预算

- [x] 3.1 `scripts/check-surface-budget.mjs`（读 vite build.manifest，按表面聚合 gzip）：读 vite `build.manifest` + esbuild metafile，按表面聚合 gzip
- [x] 3.2 预算常量（外置为 `registry/surface-budgets.json`：壹座 420KB / facetHost 760KB）（entry 180 / dashboard 260 / workbench 320 / chat 300 KB）
- [x] 3.3 `HEAVY_DEP_SYNC_IMPORT` 名单与判定：只判该应用的**同步图**（从 `src/main.tsx` 出发、不穿过 `import()` 的静态边，`registry/lib/import-graph.mjs`）；懒加载块里的静态重依赖不算首屏成本。入口解析不出来时退化为保守判定并报 `NO_SYNC_GRAPH`，绝不静默放行 —— 2026-12-31：三条误报（FleetCanvas / KnowledgeGraphView 的 @xyflow/react、WorkspaceTerminal 的 @xterm/xterm）经图核实都在懒加载块内，图 165/107 个文件、负对照（entry 或 App 里静态引 echarts）仍红
- [x] 3.4 两个前端 `build:budget` + 根 `npm run budget` + CI gates job「Component supply + surface budgets」，CI 与 Tide `ci` 各挂一次

## 4. 单测与负对照

- [x] 4.1 `registry/test/gate.test.mjs`：未登记 import（如 `dayjs`）、shiki 与 prismjs 并存、tailwind-merge
      双版本 三条负对照
- [x] 4.2 `registry/test/budget.test.mjs`：预算内、超预算、大件同步引入 三条用例
- [x] 4.3 两个前端真实代码正对照（15 pass / 0 fail，零误报），确认零误报

## 5. 验证（交付前必跑）

- [x] 5.1 `node scripts/check-component-registry.mjs` exit 0（2026-12-31：31 entries / 37 runtime packages / 3 roots，✓ ok）
- [x] 5.2 `node scripts/check-surface-budget.mjs` exit 0 并输出实测值（2026-12-31 末次：壹座 397.3/420KB、facetHost 743.3/760KB；React 统一到 19.3.1 后壹座 +8.3KB，仍在预算内）
- [x] 5.3 `node --test packages/facet-components/registry/test/*.mjs` 全绿（15 pass / 0 fail：gate 与 budget 两套）
- [x] 5.4 `openspec validate add-component-registry --strict` exit 0

## 6. 适配器 peer 供给（2026-12-31 补）

- [x] 6.1 `scripts/link-adapter-peers.mjs`：以 `registry/kernel-boundary.json` 的 `optionalPeers` 为准，把宿主的 echarts / shiki / @shikijs/* 链到 `packages/facet-components/node_modules`；相对链接、可重复跑、越界的绝对旧链接自动重指；`--check` 缺一个就 exit 1，`--unlink` 可整体撤
- [x] 6.2 根 `npm run setup:peers` / `check:peers` / `--prune`；`packages/facet-components/package.json` 把 shiki / @shikijs/langs / @shikijs/themes 声明为 optional peer，echarts 同样标 optional（与 kernel-boundary 口径一致）。**根 devDependencies 直接带上 shiki 家族**，于是根 `npm ci` 就能让 `packages/facet-components` 的 import 解析成功，链接只在"只装了前端、没装根"的本机兜底；脚本同时覆盖 `kernelRuntimeDeps`（@base-ui/react）——它消失时 web 构建会直接报 `@base-ui/react/combobox` 解析失败（本轮真实踩到并已修）
- [x] 6.3 实测（2026-12-31）：7 条（含 @base-ui/react）全部就地解析；echarts 原先指向另一份克隆（`finddata/paas` 的绝对路径）已重指本仓；剪掉 3 条被根安装取代的 shiki 链接后，web（28.0s）与 facet/web（20.5s）都重建通过；`check:peers` exit 0
