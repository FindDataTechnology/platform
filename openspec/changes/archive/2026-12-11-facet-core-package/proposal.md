---
stories:
  - us-local-zero-dependency
---

# Proposal

## Stories

- `us-local-zero-dependency`

## Why

蓝图 ac-lzd-1 的字面判据是「执行 `npx facet-core` 并安装本地插件清单」——**这条命令不存在**。今天的真实形状（实测）：

- `@finddatatechnology/facet`（v0.5.5）是一个 CLI 包：install/search/chat/board 等子命令，`prepack` 构建 esbuild 单文件 bundle（`scripts/build-facet-cli.mjs`）。它的 `board` 子命令能起 facet 的 HTTP 服务面（`boardServerEntry` 在 dist 里找 `board/index.js`、仓内找 `facet/index.js`），**但**：①dist 里没有 board 资源，发布形态起不来；②`facet/index.js` 依赖 express（CLI 的 deps 里没有）；③2026-12-11 新落的 `facet/plugin-host.js` / `facet/mcp-catalog-local.js` / `facet/pack-dashboard-routes.js` 三个核心模块**不在任何发布物里**——只有源码树有。
- 因此「本地与线上同一份核心」目前在**发布物层面不成立**：线上跑 platform 仓的快照镜像，本地跑仓内源码或一个起不了 board 的 CLI。

不是要新造一个包名；是要让**已有的发布物装得下核心**，一条命令起完整能力面。

## What Changes

- **发布物收编核心模块**：`build-facet-cli.mjs` 的 bundle 增补 `facet/index.js` 可达图——至少 `plugin-host.js` / `mcp-catalog-local.js` / `pack-dashboard-routes.js` 与它们的传递依赖；esbuild 已经会跟 import 走，判据是 bundle 后 `node dist/facet.js board` 能起（CI smoke）。
- **board 资源随包**：`dist/board/index.js` 落地（构建脚本 copy facet/index.js 及其 SPA dist 或给出诚实降级——SPA 壳缺失今天已诚实提示）。
- **express 变声明依赖**：`facet/cli/package.json` dependencies 增加 express（board 的面需要它）；版本与仓内一致。
- **一条命令的判据**：`npx @finddatatechnology/facet board`（或等价入口）在干净机器起服务面：目录面非空、装 pack、聚合可见、看板可开——与蓝图 ac-lzd-1 的五步对齐。
- **命名**：不改包名（`@finddatatechnology/facet` 已是公开契约）；「facet-core」在文档里指这套核心，不新发包。

## Capabilities

### New Capabilities

- `facet-core-distribution`: 核心进发布物的构建契约（bundle 可达图判据、board 资源随包、依赖声明、CI smoke）与「一条命令起完整能力面」的验收。

### Modified Capabilities

（无——`facet-cli-local-host` 的 `facet chat` 不动。）

## Impact

- 代码：`scripts/build-facet-cli.mjs`（bundle 入口/资源 copy/依赖检查）；`facet/cli/package.json`（express）；CI 的 packaging 测试（已有 `scripts/test-facet-cli-packaging.mjs` 可扩展）。
- **Non-goals**：不重命名包；不把 facet/components web SPA 打进 npm 包（页面壳缺失继续诚实提示，是下一版）；不动线上部署。
- 风险：bundle 体积增长（express + 核心模块）——npm 包大小上限 200MB，远不是问题；bundle 后 `better-sqlite3` 仍是 native dep（CLI 已有）。
