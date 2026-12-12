# facet-core-distribution Specification

## Purpose
定义 facet 核心进发布物的构建契约：esbuild 双入口（CLI + board）、board 资源随包、express 进依赖声明、构建后起服 smoke——使「一条命令起完整能力面」（蓝图 ac-lzd-1/ac-lzd-2 的入口段）在**打包产物**上成立，而不只是源码树。

## Requirements

### Requirement: board 入口随包

构建 SHALL 产出 `dist/board/index.js`（`facet/index.js` 可达图的 esbuild 入口二）；`boardServerEntry` 在 dist 形态 SHALL 解析到它（既有查找顺序：`dist/board/index.js` → `../index.js`，不新增逻辑）。

#### Scenario: 打包产物含 board 入口

- **WHEN** 跑 `scripts/build-facet-cli.mjs`
- **THEN** `dist/board/index.js` 存在且 `node --check` 通过；`npm pack --dry-run` 的文件清单含它

#### Scenario: 解析命中 dist

- **WHEN** `boardServerEntry()` 在 dist 形态调用（无 FACET_BOARD_ENTRY）
- **THEN** 返回 `{entry: <dist>/board/index.js, origin: "bundle"}`

### Requirement: 依赖声明完整

`facet/cli/package.json` 的 `dependencies` SHALL 含 express（board 面的运行时依赖），版本与仓内 lockfile 同 major。核心其余模块 MUST 经 esbuild bundle 携带（不要求各自发包）。

#### Scenario: 干净安装可起服

- **WHEN** 临时目录 `npm i <tgz>` 后运行 `facet board --port 0`
- **THEN** 进程起服、`GET /api/config` 返回 200

#### Scenario: 缺依赖即构建期失败

- **WHEN** 从 bundle 图剔除一个核心模块（模拟遗漏）
- **THEN** 构建后 smoke 起服失败，构建非零退出

### Requirement: 构建后起服 smoke

构建脚本 SHALL 在打包后真起一次 `dist/board/index.js`（随机端口、临时数据根），对 `/api/config` expect 200，失败即构建失败。该 smoke 与既有三条 tide exec smoke 同级（在 CI 的 packaging job 跑）。

#### Scenario: smoke 真红真绿

- **WHEN** 正常构建
- **THEN** smoke 绿、构建产物完整；人为破坏核心模块 → smoke 红并指名

### Requirement: 一条命令的验收以打包产物为准

本 change 的完成判据 SHALL 是「对 npm pack 产物跑起服 + 目录面非空 + 零外部请求」，对照蓝图 ac-lzd-1 的五步（pack 列表非空、安装退出码 0、聚合面出现 MCP、出口调用成功、看板读数出现）——不拿源码树冒充。

#### Scenario: tgz 真跑

- **WHEN** 安装 tgz 后执行 board 与目录面查询
- **THEN** 五步各有可观察结果且无对 `*.finddatatech.cloud` 的请求；证据进 change notes
