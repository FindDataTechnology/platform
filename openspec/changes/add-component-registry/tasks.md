# Tasks

> 状态（2026-12-31 核对）：落地形态已偏离本清单的早期写法 —— 条目表是
> `registry/supply.json`（31 条）+ `registry/kernel-boundary.json`，而不是
> `components.json`；预算常量外置在 `registry/surface-budgets.json`。因此
> 1.x–4.x 保留未勾（其中双版本 lockfile 检测、`build:budget` 脚本、CI 挂载
> 三项确认尚未实现）；5.x 为实测项，已跑并勾选。补齐 1.x–4.x 另开 change。

## 1. 登记表

- [ ] 1.1 `packages/facet-components/registry/components.json`：L0 `facet-tokens`；L1 `@base-ui/react`；
      L2 现有 5 pattern + KPIRow + ui-states + data-hooks；L3 先登记已有上游（echarts / @xyflow/react /
      shiki / react-markdown+remark-gfm / @xterm/xterm）并标注 `pending-wrapper: true`
- [ ] 1.2 每条的 `gzipKB` 用同一方法实测（esbuild bundle + gzip -9），`measuredAt` 写实测日期
- [ ] 1.3 `replaces` 组：`syntax-highlight`(shiki ↔ prismjs)、`markdown`、`table-kernel`、`theme-util`(cva/clsx/
      tailwind-merge)、`icon`(lucide)、`chat-surface`(chat-kit ↔ fd-conversation-kit ↔ assistant-ui)、
      `chart`(echarts 整包 ↔ 按需)

## 2. 闸门

- [ ] 2.1 `scripts/check-component-registry.mjs`：扫两个前端与 facet-components 的 import 图，判
      `UNREGISTERED_DEPENDENCY` / `DUPLICATE_RUNTIME` / `MISSING_REGISTRY_FIELD`，支持 `--json`
- [ ] 2.2 内置 allowlist（react / react-dom / 类型包 / node 内建），可配置
- [ ] 2.3 双版本检测读两份 lockfile 的 resolved 版本，输出两处引用路径

## 3. 预算

- [ ] 3.1 `scripts/check-surface-budget.mjs`：读 vite `build.manifest` + esbuild metafile，按表面聚合 gzip
- [ ] 3.2 预算常量集中在脚本顶部（entry 180 / dashboard 260 / workbench 320 / chat 300 KB）
- [ ] 3.3 `HEAVY_DEP_SYNC_IMPORT` 名单与判定（出现在同步入口依赖图即触发）
- [ ] 3.4 两个前端 package.json 加 `build:budget`，CI 与 Tide `ci` 各挂一次

## 4. 单测与负对照

- [ ] 4.1 `registry/test/gate.test.mjs`：未登记 import（如 `dayjs`）、shiki 与 prismjs 并存、tailwind-merge
      双版本 三条负对照
- [ ] 4.2 `registry/test/budget.test.mjs`：预算内、超预算、大件同步引入 三条用例
- [ ] 4.3 用两个前端真实代码做正对照，确认零误报

## 5. 验证（交付前必跑）

- [x] 5.1 `node scripts/check-component-registry.mjs` exit 0（2026-12-31：31 entries / 37 runtime packages / 3 roots，✓ ok）
- [x] 5.2 `node scripts/check-surface-budget.mjs` exit 0 并输出实测值（2026-12-31：壹座 389.0/420KB、facetHost 743.5/760KB）
- [x] 5.3 `node --test packages/facet-components/registry/test/*.mjs` 全绿（15 pass / 0 fail：gate 与 budget 两套）
- [x] 5.4 `openspec validate add-component-registry --strict` exit 0
