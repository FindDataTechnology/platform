# 本地看板（facet dashboard）：开源用户自建指南

`facet dashboard`（别名 `facet board`）是 FACET 的本地看板：起一个只绑 `127.0.0.1` 的服务，免登录（单用户 `owner@local`）进 `#/fleets`。

它是**开源仓库的一部分**，不需要登录寻数的任何服务，也不需要账号：clone 下来在本地自己构建就能用。本文给出从零到打开页面的完整步骤。

## 为什么发布包不能直接开看板

看板 = 本地服务进程 + 一份预先构建好的前端页面壳（SPA dist）。

- 服务入口：发布包是 `dist/board/index.js`，仓内是 `facet/index.js`。
- 页面壳：`dist/board/web/`（发布包布局）或仓库里的 `web/dist` / `facet/web/dist`（vite build 的产物）。

npm 上发布的 `@finddatatechnology/facet` 包**不带页面壳**（发布流水线不跑前端构建），所以对 `npx` 用户，`facet dashboard` 只启 API，打开页面会 404 —— CLI 会先打印一行「页面壳 缺失——SPA 未构建」，不会假装可用。

开源仓里自己构建就有壳。下面就是这条路径。

## 前置条件

| 项 | 要求 | 说明 |
|---|---|---|
| Node.js | ≥ 22 | 仓库根 `package.json` 的 `engines` |
| git | 任意版本 | — |
| PostgreSQL | 16+（含 `pg_trgm`） | 本地 FACET 服务必需后端（见 README「Quick start」）；SQLite 只是离线导入/测试夹具用 |
| 网络 | 能访问 npm 源 | 国内可用 `npm config set registry https://registry.npmmirror.com` |

Windows 建议用 WSL 或 Git Bash。

## 步骤

```bash
git clone https://github.com/FindDataTechnology/platform.git
cd platform

# 1) 后端依赖 + 平台前端（postinstall 会顺带装 web/ 的依赖并构建 web/dist）
npm install

# 2) 看板的页面壳：facet/web → facet/web/dist
npm --prefix facet/web install
npm --prefix facet/web run build

# 3) 本地 PostgreSQL：建 role / 库并跑 schema（只做一次）
export PLATFORM_PG_URI=postgresql://platform:<你的密码>@127.0.0.1:5432/platform
npm run local:pg:init -- --admin-url postgresql://<你的管理员>@127.0.0.1:5432/postgres

# 4) 起看板
node facet/cli/facet.js dashboard --no-open
# 打开 http://127.0.0.1:3210/#/fleets —— 免登录，owner@local
```

说明：

- 第 3 步的 `export` 只对当前终端会话有效；换终端要重新 `export`（或写进仓库根的 `.env`，`PLATFORM_PG_URI=...`）。
- 第 4 步成功时会打印三行前置：服务入口（`facet/index.js`）、数据根（缺省 `~/.facet/board-data`，`--data <dir>` 可改）、页面壳（`facet/web/dist`）。
- 选壳顺序：显式 `FACET_WEB_DIST` → 发布包 `dist/board/web/` → 仓库 `facet/web/dist`（FACET SPA）→ 仓库 `web/dist`（平台 SPA，兜底）。第 1 步的 `npm install` 已顺手构建 `web/dist`，所以第 2 步构建的 `facet/web/dist` 会被优先采用。
- 不需要 `facet login`，也不访问 `facet.finddatatech.cloud`；服务只绑 `127.0.0.1`，绑到非 loopback 地址时免登录回落自动关闭。

## 已经有一份 dist？直接指过去

不想在仓库里构建，或者别人给了你一份构建好的 dist（里面有 `index.html` 和 `assets/`），用同一个变量指过去即可：

```bash
FACET_WEB_DIST=/path/to/dist node facet/cli/facet.js dashboard --no-open
```

`facet dashboard` 的 CLI 与服务读的是同一个 `FACET_WEB_DIST`，显式指定的壳优先于磁盘上的其他候选。

## 常见问题

| 现象 | 原因 / 处理 |
|---|---|
| 打印「页面壳 缺失——SPA 未构建」 | 第 2 步没跑，或跑错目录。确认 `facet/web/dist/index.html` 存在；或用 `FACET_WEB_DIST` 显式指。源码态 `facet/web/index.html`（引用 `/src/main.tsx`）不算壳，会被跳过。 |
| 启动即报 PostgreSQL 未配置 / 连不上 | 先 `export PLATFORM_PG_URI=...`，再 `npm run local:pg:init`（见上第 3 步）；`pg_trgm` 扩展要能在目标库安装。 |
| `npm --prefix facet/web run build` 报缺模块 | 先在仓库根 `npm install`（它装 `web/` 依赖并 link 共享包），再 `npm --prefix facet/web install`。 |
| 端口被占 | `facet dashboard --port 3211`（默认 3210）。 |
| 想看从哪来的壳 | 启动输出第二行的「页面壳」会打印实际采用的目录。 |

## 这条命令在公开仓上是常跑的

GitHub Actions 的 `.github/workflows/facet-web-dist.yml` 就是在公开快照上跑同一条构建：

```bash
npm --prefix facet/web install --ignore-scripts
npm --prefix facet/web run build
```

（产物作为 artifact 上传。）所以「公开仓 + 这两条命令」是持续被验证过的路径，不是文档里的假设。

## 相关文档

- [INSTALL.zh-CN.md](../INSTALL.zh-CN.md) —— FACET CLI 的本地部署（`npx` 用法，不需要本仓库）
- [README.zh-CN.md](../README.zh-CN.md) / [README.md](../README.md) —— 整个平台仓库的本地运行（PostgreSQL、`npm start`）
