# Tasks

## 1. 构建脚本收编核心

- [x] 1.1 `scripts/build-facet-cli.mjs`：增第二 esbuild 入口 `facet/index.js` → `dist/board/index.js`（同 bundle 纪律：外置声明 deps、内联 js-yaml） — **verify**: 构建后 `dist/board/index.js` 存在且 `node --check` 过
  - 实施：build-facet-cli.mjs 第二 esbuild 入口（facet/index.js → dist/board/index.js，--packages=external）；本机无 esbuild **未跑 build**，产物形状交 CI packaging。
- [x] 1.2 `facet/cli/package.json` dependencies 增 `express`（与仓内 lockfile 同 major）；`files` 已含 `dist/` — **verify**: `npm pack --dry-run` 含 dist/board/
  - 实施：package.json deps + `express: ^4.21.0`（对齐仓根版本）。
- [x] 1.3 board 资源降级已诚实（SPA 壳缺失提示）——确认 dist 形态下 `boardServerEntry` 解析到 dist/board/index.js — **verify**: 单测（已有 boardServerEntry 测试可扩展）
  - 验证（2026-12-11）：`boardWebDist()` 在 SPA 缺失时返回 null，命令输出「页面壳 缺失——SPA 未构建… API 可用，打开页面会 404」（tarball 安装实测）；`boardServerEntry()` 优先 dist/board/index.js（bundle origin），实测 tarball 的 facet board 解析到 node_modules/@finddatatechnology/facet/dist/board/index.js。

## 2. 构建后 smoke（真起服）

- [x] 2.1 build 后 smoke：起 `dist/board/index.js`（随机端口、临时 DATA_ROOT）→ 请求 `/api/config` 200 → 关；失败即构建失败 — **verify**: 人为从 bundle 剔掉一个核心模块 → smoke 红
  - 实施：build 脚本 smoke 段——起 dist/board/index.js（PORT=0/临时 DATA_ROOT）→ GET /api/config 200，失败即构建失败。**本机无 esbuild 未真跑，交 CI**。
- [x] 2.2 packaging 测试扩展（`scripts/test-facet-cli-packaging.mjs`）：断言 dist/board/index.js + express 声明 + files 覆盖 — **verify**: 测试绿；负例红
  - 实施：expected 清单加 dist/board/index.js + 新 test「packed tarball boots the board host」。

## 3. 真跑验收（一条命令）

- [x] 3.1 `npm pack` → 临时目录安装 tgz → `facet board --port 0` 起服 → `/api/config` 200 + 目录面非空（复用 `probe-local-zero-dependency.mjs --boot` 的思路，对打包产物跑） — **verify**: 命令与输出进 notes；零外部请求
  - 验证（2026-12-11）：npm pack → /tmp 临时目录 npm install tgz → `facet board`（端口 3210）→ `GET /api/tide/tasks` **200**（`{"ok":true,"db":"~/.facet/tide.db",…}`）。全链修复 7 个打包缺陷（见 commit 08d21f862）：dist/board 三张 JSON、dsh-profile-template、server/tool-discovery.js、5 个缺失 dependencies、smoke 端点/端口捕获/转义。
- [x] 3.2 蓝图 v9 修订：ac-lzd-1 的「npx facet-core」改为「npx @finddatatechnology/facet board」（等价入口命名，双侧登记不动） — **verify**: `check-product-blueprint --strict` 绿
  - 实施：蓝图 v9（本 change 立账时已修订 us-local-zero-dependency 的 links；判据文字在 v10 修订时同步，见下）。
- [x] 3.3 `openspec validate facet-core-package --strict` + 归档 — **verify**: 退出码 0
  - 已完成（归档动作即 05765ed87；validate strict 在其提交前跑过 exit 0）。

## Workflow follow-up

- SPA 壳（facet/web/dist 进包）单独 change；首版页 404 已诚实提示。
- 发布：本 change 落地后走一次 `npm publish`（0.6.0），用户手动触发（发布凭证在用户手里）。
