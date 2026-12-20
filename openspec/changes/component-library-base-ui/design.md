# Design: component-library-base-ui

## 背景事实（2026-12-19 核）

- `packages/facet-components` v1.0.0：零 runtime 依赖，peer react>=18；6 范式组件 + 6 状态 + 3 hooks，样式只走 `--fc-*`；schema/guide/skill 齐；**未发 npm（404）**；`web/vite.config.ts:26-31` 有源码 alias、`web/src/facet-components.d.ts` 是手写垫片；归档 change 欠 16 项。
- `packages/chat-kit` v0.1.3 已发布（fd-lex/fd-zhengxin/fd-wanxing 在用），样式变量 `--fd-chat-*`，色值是字面量。
- `web/src/styles/globals.css`：Tailwind v4 `light-dark()` 语义 token（shadcn 同名 `--color-*`），`scripts/test-palette-contrast.mjs` 守对比度，`scripts/design-lint.mjs` 是颜色棘轮门；`web/src/components/ui` 19 个本地原语。
- 开源侧：shadcn/ui 2026-07 默认 Base UI（`@base-ui/react` 现 1.10.0）；shadcn CLI 4.24.1 支持 `--preset`、`registry:base`、skills、`components.json` 的 `registries`（`npx shadcn add <url>`）；React Aria 2026-07 起是一等 base（本项目不加，只备选记录）。

## D1 共享 token：`packages/facet-tokens`

- 新包 `@finddatatechnology/facet-tokens`（CSS-only + JSON）：
  - `tokens.css`：`:root` 下声明 shadcn 语义名（`--background`、`--foreground`、`--card`、`--primary`、`--muted-foreground`、`--border`、`--ring`、`--destructive`、`--radius`…）成对 `light-dark()` 默认值，以及状态/序列色；`color-scheme` 同 `web/src/styles/globals.css` 的写法。
  - `tokens.json`：token 名 → 值 → 用途，供机检与 preset 生成器共用。
- 别名层：facet-components `styles.css` 里 `--fc-color-primary: var(--primary, #2563eb)` 等（保留 fallback 以免宿主未引 tokens.css 时裸色）；chat-kit `styles.css` 里 `--fd-chat-*` 同理映射到语义 token。宿主既有覆写（`--fc-*`、`--fd-chat-*`）继续生效。
- 机检：`scripts/check-design-tokens.mjs`（解析两包 styles.css，禁止十六进制/rgb 字面色值与未登记 token 名）；`scripts/test-design-tokens.mjs`（对 tokens.json 的每对 on/contrast 配对比 WCAG AA，light/dark 两态）。
- 复用：色值数学可 reuse `scripts/test-palette-contrast.mjs` 的实现拆到 `scripts/lib/color-contrast.mjs`（如无则新建），不造第二套。

## D2 Base UI 交互原语

- `packages/facet-components/package.json`：`dependencies: { "@base-ui/react": "^1.10.0" }`（唯一 runtime dep；peer 仍只有 react/react-dom）。
- 替换面：
  - Dialog（FormDialog、ConfirmDialog、移动端抽屉）→ `@base-ui/react/dialog`（焦点圈定、Esc 关闭并归还焦点、Portal 由库提供）。
  - Menu（ActionMenu）→ `@base-ui/react/menu`（方向键、typeahead、aria）。
  - Select / Combobox（FilterBar 的 select 与多选/搜索控件）→ `@base-ui/react/select`、`@base-ui/react/combobox`。
  - Tooltip（如有）→ `@base-ui/react/tooltip`。
  - 删除 `src/internal/portal.tsx`、`src/internal/interaction.ts` 中自研 focus-trap；保留 `motion.tsx` 的 prefers-reduced-motion 包裹。
- `scripts/verify-zero-deps.mjs` 改为白名单：`react`/`react-dom`/`react/jsx-runtime`（peer）+ `@base-ui/react`（+ 子路径）。白名单之外的 import 非零退出并点名。
- 测试：`test/dom/a11y.test.tsx` 用 RTL + user-event + axe-core（devDep），对 FormDialog/ActionMenu/FilterBar 测 Tab 圈定、Esc 关闭并归还焦点、方向键选值、axe serious=0。

## D3 发布与拆源码桥

- `packages/facet-components` 版本 `1.0.0 → 1.1.0`（新增 dep + registry/presets/llms.txt 属 minor）。补 `files`（dist/schemas/docs/skills/registry/presets/llms.txt）、`CHANGELOG.md`；`scripts/check-publish-manifest.mjs` 校验 `npm pack --dry-run` 清单。
- `.github/workflows/facet-components-publish.yml`：tag `facet-components-v*` 触发；若 Trusted Publisher 未就绪，维护者本机 `npm publish --access public` 作为 bootstrap（卡片 `cls: env-gated`）。
- paas/web 拆桥：`web/package.json` 依赖 `"@finddatatechnology/facet-components": "^1.1.0"` + `"@finddatatechnology/facet-tokens": "^1.0.0"`；删 `web/vite.config.ts` 的两个 alias、`web/tsconfig.json` 的 `../packages/facet-components` paths、`web/src/facet-components.d.ts`。

## D4 registry / preset / agent 发现

- `packages/facet-components/scripts/build-registry.mjs` → 产出 `packages/facet-components/registry/index.json` + 每组件一条 registry-item JSON（对齐 shadcn registry-item schema：`name`/`type`/`files`/`dependencies`/`cssVars`），可被 `components.json` 的 `registries` 指向；`scripts/check-registry.mjs` 校验每条 item 必填字段与文件存在。
- preset：`packages/facet-components/presets/finddata.json`（颜色、字体、圆角、图标）；`scripts/build-preset.mjs --check` 验证能生成与 `web/src/styles/globals.css` 同名的语义 token 并过对比度。
- 发现入口：`packages/facet-components/llms.txt`（组件名 + registry URL + 版本 + 安装命令）；`schemas/capability-index.json` 增 `registry` 字段；`skills/facet-components/SKILL.md` 补 registry/preset 一节；`scripts/check-agent-discovery.mjs` 校验 llms.txt 与 capability-index 一致。

## D5 全系统清单、冻结门与迁移

- `docs/component-library-adoption.json`：13 个 React + 5 个 Astro 内部系统，字段 `{repo, path, stack, framework, tailwind, status, owner, sentinel}`；`scripts/check-component-adoption.mjs --self-check` 校验 JSON 形状 + 状态计数 + 必填字段，并支持 `--root <finddata 路径>` 与真实目录对拍（负例测试在 `scripts/test-component-adoption.mjs`）。
- 冻结门：`scripts/design-lint.mjs` 增规则 `frozen-old-primitive`——`web/src/pages/**` 与 `web/src/components/**`（`web/src/components/ui/**` 自身豁免）中新增 import `@/components/ui/<x>` 判红并点名文件；旧原语文件顶部加 `@deprecated` 注释。
- 迁移映射：`docs/component-library-migration.md`（19 个旧原语逐项 → 新库组件或「保留原语」）；`scripts/check-migration-map.mjs` 校验覆盖 19/19。
- 首个真实迁移页：`web/src/pages/ResourcesPage.tsx`（830 行，现引 PageShell/toast 旧原语 + facet-components ConfirmDialog/EmptyState/ErrorState/LoadingState）→ 换成新库组件，移除 `@/components/ui/*` 引用；构建 + 相关 test + `/sentinel/facet-components` 通过。

## D6 agent 契约同步与质量门

- 契约版本：`capability-index.json` version、各 `schemas/*.schema.json` 的 version、guide frontmatter/`skills/.../SKILL.md` metadata.version 全等于 `package.json` version（1.1.0）；`verify-schema-version.mjs` 与 `check-agent-contract.mjs` 加硬校验（缺 guide 即红）。
- 视觉门：`packages/facet-components/playwright.config.ts` + `test/visual/*.spec.ts`，为 12 类组件示例截图基线（`test/visual/baseline/*.png`），断言 console error 0；`test:dom` 里 axe serious 0。

## 迁移与逐仓推进（不在本 change 内）

- 本 change 完成后，清单里其余 20 个系统的逐仓迁移各立 change（per-repo worktree / `--repo`），顺序按清单 `status`：第一波 fd-wanxing/wanxing-web、fd-lex/web、fd-zhengxin/web（已用 chat-kit）；第二波 fd-wire/web、fd-zhesi/web、fd-juchuang/web、fd-shilun/web、open-connector-mt/web；第三波 fd-mcp-registry/frontend、lawcraw/frontend、fd-paper-trading/web 与 5 个 Astro 站。
- 非 React 栈（fd-erp/site、sub2api/frontend、paas/app、paas/miniapp）在蓝图 out_of_scope 里，不立 change。

## 风险与回退

- **npm 发布需维护者授权**：3.2 标 `cls: env-gated`；若 Trusted Publisher 未就绪，维护者本机 bootstrap 发布。拆桥（3.3）必须在 3.2 之后。
- **Base UI API 变动**：pin `^1.10.0`；测试门兜底；若替换中发现不可用原语，回退到 Radix（shadcn 仍支持）作为备选，但需在 notes 里写明。
- **视觉基线抖动**：截图容差 + 固定字体（禁用外链字体），避免跨机漂移。
- **冻结门误伤**：design-lint 只有新增引用判红（baseline 计数只减），不触已有引用。