---
stories: [us-fc-shared-tokens, us-fc-publish-npm, us-fc-base-ui-primitives, us-fc-registry-cli, us-fc-adoption-inventory, us-fc-migration-path, us-fc-agent-contract-sync, us-fc-visual-a11y-gate]
---

## Stories

- us-fc-shared-tokens
- us-fc-publish-npm
- us-fc-base-ui-primitives
- us-fc-registry-cli
- us-fc-adoption-inventory
- us-fc-migration-path
- us-fc-agent-contract-sync
- us-fc-visual-a11y-gate

# Proposal: component-library-base-ui

## Why

用户 2026-12-19 拍板：**参考现在的开源方案，用 Base UI/shadcn 体系重建我们的组件库，让组件库能支撑内部所有系统的迭代开发**（全系统清单逐仓推进；facet-components + chat-kit 双包共享 token）。

今天的三处事实让「一套组件库服务所有系统」不成立：

1. **发不出去**：`@finddatatechnology/facet-components` v1.0.0 已写成 8.4k 行零依赖手写实现，但 `npm view` 404；paas/web 只能靠 `vite.config.ts` 的源码 alias 与手写 `web/src/facet-components.d.ts` 桥接，别的系统接不进来；归档 change `2026-12-11-facet-components` 69 项任务还欠 16 项（发布、跨仓哨兵、真实页面迁移、拆桥）。
2. **三套 token 各说各话**：facet-components 用 `--fc-*`、chat-kit 0.1.3 用 `--fd-chat-*`、paas/web 用 shadcn 命名的 `--color-*`（light-dark 成对），互不相通，宿主换肤要改三处。
3. **无障碍原语是手写的**：Dialog/Menu/Select 的焦点圈定与键盘导航自研；而开源侧 shadcn/ui 自 2026-07 起已把 Base UI 设为新项目默认（Base UI 1.6.0 当月起 6M+ 周下载；npm 现版 `@base-ui/react` 1.10.0），2026-03 CLI v4 带来 `--preset`、`registry:base`、skills 分发，组件以 registry / CLI / preset / skills 进入任意项目，并有 MCP 供 agent 安装。

## What Changes

- **共享 design tokens**：新增 `packages/facet-tokens`（CSS + JSON 清单）作为两包唯一 token 源；语义名对齐 shadcn（`--background`/`--primary`/`--border`…，`light-dark()` 成对），`--fc-*` 与 `--fd-chat-*` 保留为别名映射；明暗对比度机器门；paas/web 只覆写语义 token 即可让两包同步换色。
- **Base UI 重建交互原语**：facet-components 引入唯一运行时依赖 `@base-ui/react`，弹层/菜单/选择/提示等交互原语改由 Base UI 提供，删除自研 focus-trap；`verify-zero-deps` 改为依赖白名单门；补键盘与 aria 自动化用例。
- **发布与拆源码桥**：facet-components 发布 `1.1.0` 到 npm（含 dist/schemas/docs/skills）；移除 `web/vite.config.ts` 源码 alias、`web/tsconfig.json` paths 与 `web/src/facet-components.d.ts`，paas/web 改依赖 npm 版本。
- **shadcn 兼容的 registry / preset / agent 发现**：生成 shadcn registry-item JSON（可配进 `components.json` 的 `registries` 用 `npx shadcn add` 安装）；提供主题 preset（短码/JSON）生成同名语义 token；`llms.txt` + capability-index 暴露 registry 入口与版本。
- **全系统清单逐仓推进**：新增机器可校验的接入清单（13 个 React + 5 个 Astro 系统，标 path/栈/状态/owner/哨兵）；旧原语（`web/src/components/ui` 19 个文件）冻结为只减不增（design-lint 棘轮门）；迁移映射表 + 1 个真实页面（`web/src/pages/ResourcesPage.tsx`）完成迁移。
- **契约与质量门**：agent 契约（capability-index / schema / guide / SKILL.md）版本与 `package.json` 同版本机检；6 范式组件 + 6 状态原语示例页加 Playwright 截图基线与 axe 扫描。
- **范围边界**：本 change 落 paas 仓地基 + paas/web 首个真实接入；清单里其余 20 个 React/Astro 系统的真实迁移逐仓另立 change（蓝图 `links.repos` 指到各仓），本轮不改它们代码。非 React 栈（Vue / RN / 小程序）不在范围内。

## Capabilities

### New Capabilities

- `design-tokens`: 家族双包共享的 design token 契约（单一 token 源、shadcn 语义命名与别名、明暗对比度机器门）
- `component-registry`: shadcn 兼容的 registry item、preset 主题还原、agent 发现入口
- `component-adoption`: 全系统接入清单、旧原语冻结棘轮门、迁移映射与真实页面迁移
- `facet-components/base-ui-primitives`: 交互原语由 @base-ui/react 提供，键盘/焦点/ARIA 自动化用例
- `facet-components/visual-gate`: 组件示例页截图基线与 axe 无障碍门

### Modified Capabilities

- `facet-components/package`: 依赖白名单（允许且仅允许 `@base-ui/react` 作为运行时依赖）；npm 发布可用且消费方不得再走源码桥
- `facet-components/agent-contracts`: 契约版本与包版本同步（capability-index / schema / guide / SKILL.md）

## Impact

- **代码**：新增 `packages/facet-tokens/`；改 `packages/facet-components/`（src/internal、styles.css、package.json、scripts、schemas、docs、skills、test、registry、presets、llms.txt）；改 `packages/chat-kit/src/styles.css`；改 `web/vite.config.ts`、`web/tsconfig.json`、`web/src/styles/globals.css`、`web/src/pages/ResourcesPage.tsx`、`web/src/pages/FacetComponentsSentinel.tsx`；删 `web/src/facet-components.d.ts`；新增 `docs/component-library-adoption.json`、`docs/component-library-migration.md`、`scripts/check-design-tokens.mjs`、`scripts/test-design-tokens.mjs`、`scripts/check-registry.mjs`、`scripts/check-component-adoption.mjs`、`scripts/check-migration-map.mjs` 等。
- **依赖**：facet-components 增加 `@base-ui/react@^1.10.0`（唯一 runtime dep）；devDeps 增加 axe-core、Playwright；`@finddatatechnology/facet-tokens` 新包。
- **发布**：`facet-components-publish.yml` 触发 `1.1.0` 发布（需维护者 npm 授权 / Trusted Publisher）；`facet-tokens` 随同首发。
- **跨仓**：清单中其余系统逐仓另立 change；本 change 只建清单、门禁与哨兵样板，不改其它仓代码。