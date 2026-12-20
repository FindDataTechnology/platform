# Tasks: component-library-base-ui

> 机器可执行计划以 `tasks.yaml` 为准（18 张卡：16 implement + 1 review + 1 verify）。本文件是人类可读投影。

## 1. 共享 design token（us-fc-shared-tokens）

- [ ] 1.1 新建 `packages/facet-tokens`（tokens.css + tokens.json，shadcn 语义名 + light-dark 成对）+ `scripts/check-design-tokens.mjs` + `scripts/test-design-tokens.mjs`
- [ ] 1.2 facet-components `src/styles.css` 与 chat-kit `src/styles.css` 改引用共享 token 并保留 `--fc-*`/`--fd-chat-*` 别名；paas/web `globals.css` 只覆写语义 token，哨兵页 `/sentinel/facet-components` 同步换色；design-lint 0 新增

## 2. Base UI 原语（us-fc-base-ui-primitives）

- [ ] 2.1 facet-components 引入唯一 runtime dep `@base-ui/react@^1.10.0`；Dialog/Menu/Select/Combobox/Tooltip 换 Base UI；删自研 focus-trap；`verify-zero-deps` 改白名单；devDeps 加 axe-core
- [ ] 2.2 `test/dom/a11y.test.tsx`：Tab 圈定 / Esc 关闭归还焦点 / 方向键 / axe serious 0

## 3. 发布与拆源码桥（us-fc-publish-npm）

- [ ] 3.1 版本 `1.1.0` + `check-publish-manifest.mjs` + `CHANGELOG.md` + workflow 更新；`npm ci` 全绿
- [ ] 3.2 `npm publish` 到 `@finddatatechnology/facet-components@1.1.0`（env-gated：维护者 npm 授权或 Trusted Publisher）
- [ ] 3.3 paas/web 拆 `vite.config.ts` 源码 alias、`tsconfig.json` paths、`web/src/facet-components.d.ts`，依赖 npm 版本；build + typecheck 绿

## 4. registry / preset / agent 发现（us-fc-registry-cli）

- [ ] 4.1 `scripts/build-registry.mjs` 产出 shadcn registry-item JSON（registry/index.json + 每组件一条）+ `scripts/check-registry.mjs` + 消费文档
- [ ] 4.2 preset（finddata.json）+ `scripts/build-preset.mjs --check`（生成同名语义 token 并过对比度）
- [ ] 4.3 `llms.txt` + `SKILL.md` + `capability-index.json` registry 字段 + `check-agent-discovery.mjs`

## 5. 全系统清单与冻结门（us-fc-adoption-inventory）

- [ ] 5.1 `docs/component-library-adoption.json`（13 React + 5 Astro 系统）+ `scripts/check-component-adoption.mjs` + `scripts/test-component-adoption.mjs`
- [ ] 5.2 `scripts/design-lint.mjs` 增 `frozen-old-primitive` 规则（新增引用旧 `@/components/ui/*` 判红）+ 19 个旧原语标 `@deprecated`

## 6. 迁移路径（us-fc-migration-path）

- [ ] 6.1 `docs/component-library-migration.md`（19 个旧原语映射）+ `scripts/check-migration-map.mjs`
- [ ] 6.2 `web/src/pages/ResourcesPage.tsx` 迁到新库组件并去掉 `@/components/ui/*` 引用；build 绿

## 7. 契约版本同步（us-fc-agent-contract-sync）

- [ ] 7.1 契约版本（capability-index / schema / guide / SKILL.md）= `package.json` 1.1.0，`contracts` 与 `verify-schema-version` 硬校验

## 8. 视觉门（us-fc-visual-a11y-gate）

- [ ] 8.1 Playwright 配置 + `test/visual/visual.spec.ts` + 12 类组件基线截图；`test:visual` 绿

## 9. 评审与验证

- [ ] 9.1 review（tide-reviewer）→ `notes/review.md` 含 `verdict: pass`
- [ ] 9.2 verify（tide-verifier）→ `notes/verify.md` 含 `verdict: pass` + `npx openspec validate component-library-base-ui --strict`

## 范围外

- 清单里其余 20 个 React/Astro 系统的真实迁移：逐仓另立 change。
- 非 React 栈（fd-erp/site、sub2api/frontend、paas/app、paas/miniapp）：不做。