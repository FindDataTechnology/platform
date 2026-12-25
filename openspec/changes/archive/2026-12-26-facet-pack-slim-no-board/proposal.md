---
story: none
story_exempt_reason: "纯工具/测试基建：facet npm 包瘦身——不再内嵌平台 board 服务端（3.0M）与平台 SPA（8.3M），facet 只带核心组件（15M→~3M）"
---

# Proposal: facet-pack-slim-no-board — facet npm 包只带核心组件，不再内嵌平台 SPA 与 board 服务端

## Why（2026-12-20 巡检 #24，用户原话）

用户 12-20 05:4x：

> 「facet 的包为什么会那么大，facet 的插件应该是和用户绑定的啊，他只要有核心的组件就行啊，不可能那么大的体积。
> 在我的设想里面这个智能体和 facet 还有 platform 他们本质上不是一个东西啊，而且他们各有保障的东西都不一样。」

实测 `du -sh facet/cli/dist`（巡检 #24）：

- `dist/facet.js` 2.8M（核心 CLI 打包）
- `dist/board/index.js` **3.0M**（`facet/index.js` 平台 board 服务端 esbuild 打包）
- `dist/board/web` **8.3M**（平台 SPA `web/dist` 拷贝；巡检 #24 热补已剔 domain-demo 5.7M）
- 其余 assets 约 0.4M；合计 **15M**，其中 **11.3M（75%）是平台 board 服务端 + SPA**，不是 facet 核心组件。

巡检 #24 只做了例外热补（`build-facet-cli.mjs` 拷贝 SPA 时过滤 `domain-demo/`，20M→15M）；
「facet 包彻底不带平台 SPA/board 服务端」是架构级改动，按 tide 流程立项。

## What Changes

1. `scripts/build-facet-cli.mjs` 默认不再产出 `dist/board/`（board bundle、web SPA、board 侧 json、
   dsh-profile-template、tool-discovery 拷贝全部跳过）；只有显式设置 `FACET_BUILD_BOARD=1` 时才保持旧行为
   （本地自用/调试）。
2. `scripts/test-facet-cli-packaging.mjs` 同步断言：tarball 里 MUST NOT 有 `dist/board/`；
   解包体积 < 4MiB；`facet board` 在没有 board 资源时给出明确前置提示（已有 `boardServerEntry()` 的
   origin none 分支，保留）；board host 启动 smoke 改为仅 `FACET_BUILD_BOARD=1` 时跑的回归测试。
3. `facet/cli/README.md` 写明：board/看板资源由平台仓或 `FACET_BOARD_ENTRY` 提供，facet 包只带核心组件。
4. 不改 `facet/cli/package.json` 的 `files`（仍是 `dist/`）；`FACET_BOARD_ENTRY` 仍是显式逃生口。

## Non-goals

- 不拆 `@finddatatechnology/facet` 的 npm 包名与依赖。
- 不动 `web/`（平台 SPA 自身）与 `facet/index.js` 源码。
- 不改 `tide` 自身打包（`build-facet-tide.mjs`）。

## Risks

- 已发布的 `facet board` 用户失去内置 board，会看到前置提示（需带 board 资源的完整包 / `FACET_BOARD_ENTRY`）——
  属用户明确意图「facet 只要有核心组件」。
- 若有测试依赖仓内 `facet/cli/dist/board` 存在（`scripts/test-facet-local-board.mjs` 按 bundle layout 找过），
  实施时 grep `dist/board` 确认并同步（必要时该测试构建时传 `FACET_BUILD_BOARD=1`）。
