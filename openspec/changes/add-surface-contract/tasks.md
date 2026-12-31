# Tasks

## 1. 契约层进仓

- [x] 1.1 以 git subtree 把 `.ds-tooling/ds` 迁入 `packages/ds`（保留历史；该仓无远端，只能本地迁移），
      迁移后 `packages/ds` 的 `ds verify --full` 在仓内可跑（依赖复用根 `node_modules` 或独立 `npm ci`）
      — 上游本地仓在 `/Users/chengsishi/finddata/.ds-tooling/ds`（paas 仓外、无 remote，main=`001c2c2f`，23 条历史）；
      pkt-001 以 git subtree 双亲合并（merge `da0cbf27c9`，第二父提交 = 上游 `001c2c2f`）把上游 284 个文件落到
      `packages/ds`：17 个已演进路径取本仓版本（surface/conventions 契约、package.json、cli.mjs、lint-ast.mjs 等），
      225 个上游独有文件新增，42 个内容相同无冲突。迁入后清掉上游遗留 lint（`atoms/observe.ts`、`packs/*/observe*`
      赋值表达式；`generated/tokens.ts` 三处 `-ink` 标识符 + `scripts/gen.mjs` 的 `camel()`；examples 未声明变量；
      `packs/ds-migrate/bin/dsm.mjs`、`packs/ds-observe/bin/dso.mjs`；`biome.json` 排除 esbuild 预构建
      `packages/ds/behavior/ds-behavior{,.min}.js`）。验证：`node packages/ds/scripts/cli.mjs verify --full` →
      `3/3 specs valid`；`npm --prefix packages/ds test` → 18/18；`npm run verify` → 0 violation；biome
      `check packages/ds` → 0 error。
- [x] 1.2 退路：若 subtree 受工作树状态阻塞，则只 vendor `contract/*.json` + `styles/ds.css` + `scripts/lint-*`
      到 `packages/ds-contract`，新增 `scripts/check-ds-contract-drift.mjs`（digest 对齐 `.ds-tooling/ds`，漂移即红）
      — `.ds-tooling/ds` 本机不存在，契约落 `packages/ds/contract/{surfaces,conventions,baseline,digest}.json`；
      `scripts/check-ds-contract-drift.mjs` 校验 vendored digest（`--update` 生成），上游存在时同时比对上游。
- [x] 1.3 `packages/ds/package.json` 暴露 `bin: ds` 与 `ds verify` / `ds lint` / `ds lint:imports` / `ds contract`

## 2. 表面契约

- [x] 2.1 `contract/surfaces.json` 新增 `workbench` / `dashboard` / `entry` / `object` 四类（title / allowed / maxRung / antiPatterns）
- [x] 2.2 `detail` 标 deprecated 并指向 `object`；`contract/conventions.json` 补 `priorAliases` 说明
- [x] 2.3 `scripts/lint-ast.mjs` 增 `SURFACE_COMPONENT_NOT_ALLOWED` 与 `SURFACE_UNKNOWN` 两个错误码
- [x] 2.4 单测：四类表面的 allowed/maxRung 完整性；越界组件与未知表面各一条红对照

## 3. 前端接线（FD components 唯一实现）

- [x] 3.1 `facet/web/package.json` 加 `@finddatatechnology/facet-components`，vite/tsconfig 加别名与 `@ds` 契约产物
- [x] 3.2 `web/src/components/ui/*.tsx`（18 件）改为 re-export；`page-shell` / `states-kit` / `status-pill` /
      `toast` / `confirm-dialog` / `route-skeleton` 进共享组合层 `packages/core/src/shared/ds/blocks`
      （`web/src/ds/blocks/*` 保留同实现符号链接；atoms 同处 `packages/core/src/shared/ds/atoms`，供两个宿主共用）
- [x] 3.3 `facet/web/vite.config.ts` 删除 `WEB_SRC`（`../../web/src`）别名，改为依赖 `@platform/core` + 组件包：
      266 个 `web/src` 依赖闭包文件（含 `styles/globals.css`）迁入 `packages/core/src/shared/`，原路径为符号链接；
      `facet/web` 的 `@/`、`@ds/*` 导入全部改为 `@platform/core/shared/*`，vite/tsconfig 不再有 `WEB_SRC`/`@`/`@ds` 别名
- [x] 3.4 两个前端 `npm run build` / `build:budget` 通过；facet 启动后 `#/dashboards/builtin:observability` 渲染 18 个 widget（DOM 留证）

## 4. 导入闸门

- [x] 4.1 新增 `packages/ds/scripts/lint-imports.mjs`（三个错误码 + 修复建议 + `--json`）
- [x] 4.2 接入 `npm run verify` 与 CI（`.github/workflows/ci.yml`「Component supply + surface budgets」步骤）；对两个前端真实代码跑负对照（零误报）
- [x] 4.3 负向自测：三类违规各一条，断言退出码与错误码

## 5. 验证（交付前必跑）

- [x] 5.1 `npx ds verify --full` exit 0；`npx ds contract` 判定 minor
- [x] 5.2 `npx ds lint:imports` 对真实代码 519 文件 exit 0；三个负向样例 exit 非零
- [x] 5.3 `node scripts/check-product-blueprint.mjs --strict product-blueprints/interaction-surface.yaml` exit 0
- [x] 5.4 `openspec validate add-surface-contract --strict` exit 0

## 6. 现状备注（2026-12-31）

- 全部任务完成：
  - 契约 JSON + `ds verify --full` / `ds lint` / `ds lint:imports` / `ds contract` + 18 条 ds 单测全绿。
  - `web/src/components/ui/*` 全部 18 个 `.tsx` 均为纯 re-export；六块 `ds/blocks` 与 `ds/atoms` 统一落在
    `packages/core/src/shared/ds/`，`web/src/ds/*` 为指向同一实现的符号链接（单实现双宿主）。
  - `facet/web` 已去 `WEB_SRC`：266 个 `web/src` 共享文件迁入 `packages/core/src/shared/`，两宿主共用一套
    Tailwind token/组件；`ds lint:imports` 519 文件 0 违规并接入 `npm run verify` 与 CI。
  - 构建实测：`npm --prefix web run build`、`npm --prefix facet/web run build`、`build:budget` 均 exit 0
    （yizuo-web 397.4/420KB，facet-web 743.1/760KB）；`npm --prefix web run typecheck` exit 0；
    `npm --prefix packages/ds test` 18/18；`npm run verify` exit 0；`openspec validate add-surface-contract --strict` exit 0。
  - 运行时：3223 启动 facet，`#/dashboards/builtin:observability` headless 渲染出 18 个 widget（3 kpi-card / 2 dashboard-grid / 10 data-table）。
