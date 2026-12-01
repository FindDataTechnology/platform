# Proposal

## Why

`collab-dev-workspace`（工作区根 change）把「多会话共享工作区 + 原子认领」在本机与 `fd-workspace-mcp` 上做通并发了 PyPI，但它的 4.1 要求在平台侧立一份对应的 change：平台托管的 workspace 卷、server 端 agent 舰队、同一认领协议。没有这一份，本地 dogfood 的机制就停在开发机上，用户侧拿不到「打开工作区 → 多个 agent 各领一块、互不踩踏 → 用量有账」的能力。

## What Changes

- 平台托管 workspace 卷：`POST /api/workspaces/hosted` 为项目创建托管目录并入账，路径不暴露给用户（区别于 `POST /api/projects` 让用户自己填名字）。
- server 端 agent 舰队：一个托管 workspace 可被多个 agent（同一 owner）共享，成员由 owner 通过既有舰队面配置。
- **认领协议复用**：`claim` / `renew` / `release` / 到期夺取的语义与 `fd-workspace-mcp` 逐条一致（同一 unit 同时只有一个持有者；持有者崩溃后租约过期可夺）。
- 身份与计量复用：认领者身份走 `agent-principal-plane`，用量走萬星既有计量口径（调用者 token + CPU 秒），不新造第二套账。

## 产品决定（2026-12-01 已定，非阻塞）

**决定：自助注册。** 托管 workspace 对自助注册用户开放，准入走**租户级权限**（owner=自己的 tenant，租户隔离）。理由：本部署是测试环境、无真实用户包袱；自助注册是「只读演示」的超集（用户各自建 workspace、互不可见），且 2.4 准入中间件最简（不需要演示账号白名单分支）。原「只读演示 / 自助注册」二选一已收敛为前者。

（原两条供留档：「只读演示」=写入只对演示账号开、其余只读；已否决。）

## Impact

- Code: 新增 `server/routes/hosted-workspace.js`（卷创建 + 认领转发），与既有 `POST /api/projects` 同处 `server/routes/`（后者在 `misc.js`）；**不**在 `app/`（那是移动端 Expo 工程，无 server 路由）。租约实现复用 `fd-workspace-mcp`（独立 PyPI 仓 `FindDataTechnology/fd-workspace-mcp`，跨仓依赖）的语义；不新增第二个认领协议。
- Specs: `project-workspace` 增加托管卷与认领两条 requirement。
- Depends: `collab-dev-workspace`（工作区根 change，已交付）；`agent-principal-plane`（身份）；萬星计量。
