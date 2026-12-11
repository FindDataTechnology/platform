# Design

## Context

见 proposal.md — Why。关键实测事实：

- `facet/cli/package.json` v0.5.5：deps = dsh 三件 + facet-kernel + run-card + better-sqlite3（**无 express**）；`prepack` → `scripts/build-facet-cli.mjs`。
- `build-facet-cli.mjs`：esbuild 单入口 bundle `facet/cli/facet.js`，外置声明 deps，内联 js-yaml；构建后 smoke 三条 tide exec 子命令；dist 只有 `facet.js` + 两个 JSON 表 + `schemas/`。
- `facet/cli/facet.js::boardServerEntry`：dist 找 `board/index.js`（**从不构建**）、仓内找 `../../index.js`（即 facet/index.js，**依赖 express 且不在 bundle 图里**）。
- facet/index.js 静态 import：express + 14 组本地路由模块 + 2026-12-11 新增三模块。
- 已有测试 `scripts/test-facet-cli-packaging.mjs`（打包形状断言）——扩展点。

## Goals / Non-Goals

**Goals:**
- bundle 收编 facet/index.js 可达图（真 `board` 可起）
- board 资源随包（dist/board/index.js）或显式降级
- express 进依赖声明
- CI smoke：打包产物 `board --help`/起服探针

**Non-Goals:**
- 不改包名；不打 SPA 壳；不碰线上

## Decisions

### D1 不新发包名——「facet-core」是文档语义

**选择**：继续用 `@finddatatechnology/facet`。蓝图里的 `npx facet-core` 按「等价入口」验收（`npx @finddatatechnology/facet board`），蓝图判据文字随后修订（v9）。

**理由**：包名是公开契约；npm 上已有 0.5.5 用户；新发包会把「同一份核心」再裂一次——恰是 ADR-0007 要消灭的形态。

### D2 board 资源用「entry 别名 + 静态资产分账」

**选择**：构建脚本把 `facet/index.js` 作为**第二个 esbuild 入口**产出 `dist/board/index.js`（与 CLI 主 bundle 分开，避免 CLI 的 `better-sqlite3` 初始化路径拖慢每次 `facet list`）；`boardServerEntry` 已优先找 dist/board——无需改查找逻辑。SPA 壳（facet/web/dist）首版**不打**：缺失时 board 已诚实提示「API 可用、页面 404」，本 change 判据只要求 API 面 + 数据面可跑。

**理由**：两个入口天然对齐「CLI 不起服务就不加载 express/core」；SPA 打包牵动前端构建链（本机 8GB 禁构建），切出来单独做。

### D3 可达图判据机器化（构建后 smoke）

**选择**：build 后 smoke 增一条：`node dist/board/index.js` 以 `PORT=0`/测试 env 起服 → 请求 `/api/config`（facet 的健康面）expect 200 → 关。跑不动（缺 express 等）= 构建失败，与既有三条 tide smoke 同款纪律。

**理由**：「bundle 里有没有核心」不靠 review，靠构建产物真起一次；这正是 Dockerfile COPY 白名单闸的同类（把「发布物完整性」变成构建时判据）。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| esbuild 跟不进动态 import（`facet/index.js` 里 `await import(...)` 的分支） | smoke 起服会真打 `/api/config` 与插件列表；漏了就红，不会静默 |
| express 版本漂移 | 版本取仓内 lockfile 同 major |
| dist/board/index.js 与 dist/facet.js 重复内联共享模块（体积 ×2） | 首版接受（几十 MB 内）；`--splitting` 优化留下版 |

## Migration Plan

1. 构建脚本第二入口 + 资源 copy + express 依赖声明。
2. build smoke（起服探针）。
3. packaging 测试扩展（断言 dist/board/index.js 存在、`boardServerEntry` 解析到它）。
4. 真跑：`npm pack` → 临时目录 `npm i -g <tgz>` → `facet board` 起服 → `/api/config` 200 → 目录面非空（探针复用零依赖探针的 `--boot` 臂思路）。
5. 蓝图 v9：ac-lzd-1 的 `npx facet-core` 改为 `npx @finddatatechnology/facet board`（等价入口命名）。

## Open Questions

- SPA 壳是否下一版打（取决前端构建能否在 CI 跑——能，CI 不是 8GB 机）。
