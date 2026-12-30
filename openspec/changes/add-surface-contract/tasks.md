# Tasks

## 1. 契约层进仓

- [ ] 1.1 以 git subtree 把 `.ds-tooling/ds` 迁入 `packages/ds`（保留历史；该仓无远端，只能本地迁移），
      迁移后 `packages/ds` 的 `ds verify --full` 在仓内可跑（依赖复用根 `node_modules` 或独立 `npm ci`）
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
- [ ] 3.2 `web/src/components/ui/*.tsx`（18 件）改为 re-export；`page-shell` / `states-kit` / `status-pill` /
      `toast` / `confirm-dialog` / `route-skeleton` 进 `packages/ds/blocks` 或 facet-components 组合层
- [ ] 3.3 `facet/web/vite.config.ts` 删除 `WEB_SRC`（`../../web/src`）别名，改为依赖 `@platform/core` + 组件包
- [ ] 3.4 两个前端 `npm run build` 通过；facet 启动后首页与 `#/domains/serious-text`（或等价详情页）渲染成功，截图留证

## 4. 导入闸门

- [x] 4.1 新增 `packages/ds/scripts/lint-imports.mjs`（三个错误码 + 修复建议 + `--json`）
- [ ] 4.2 接入 `npm run verify` 与 CI；对两个前端真实代码跑负对照（零误报）
- [x] 4.3 负向自测：三类违规各一条，断言退出码与错误码

## 5. 验证（交付前必跑）

- [x] 5.1 `npx ds verify --full` exit 0；`npx ds contract` 判定 minor
- [ ] 5.2 `npx ds lint:imports` 对真实代码 exit 0；三个负向样例 exit 非零
- [x] 5.3 `node scripts/check-product-blueprint.mjs --strict product-blueprints/interaction-surface.yaml` exit 0
- [x] 5.4 `openspec validate add-surface-contract --strict` exit 0

## 6. 现状备注（2026-12-31）

- 已完成：契约 JSON + `ds verify --full` / `ds lint` / `ds lint:imports` / `ds contract` + 18 条 ds 单测；
  `web/src/components/ui/*` 全部 18 个 `.tsx` 均为纯 re-export（剩余 4 个实现体已移出 `components/ui`）；
  drift 闸门接入 CI「Component supply + surface budgets」步骤；两个前端 build 均 exit 0。
- 仍未完成（真实阻断，不勾选）：
  - 3.2 blocks 的最终归属：`page-shell/states-kit/status-pill/toast/confirm-dialog/route-skeleton` 等仍在
    `web/src/ds/blocks`（`@ds` alias 指向 web/src），尚未迁入 `packages/ds/blocks` 或 facet-components。
  - 3.3 `facet/web` 去 `WEB_SRC`：依赖闭包 239 个 `web/src` 文件（含 `pages/{ChatPage,CommCenterPage,AgentStudioPage}`、
    chat-kit/domain/packs/console 组件），属跨包拆分，未在本轮强行拷贝。
  - 4.2 `ds lint:imports` 尚未接入 CI：真实扫描 519 文件中 `web/src` 0 命中，但 `facet/web/src` 仍有 84 条
    `@/...` 跨应用 alias 引用（即 3.3 的同一笔债），接闸即红，需与 3.3 一起收口。
  - 5.2 同上：`ds lint:imports` 对 `web/src` 子集 exit 0，全量（含 facet/web）exit 1（84 条 IMPORT_CROSS_APP_SOURCE）。
