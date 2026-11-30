# Proposal

## Why

`collab-dev-workspace`（工作区根 change）把「多会话共享工作区 + 原子认领」在本机与 `fd-workspace-mcp` 上做通并发了 PyPI，但它的 4.1 要求在平台侧立一份对应的 change：平台托管的 workspace 卷、server 端 agent 舰队、同一认领协议。没有这一份，本地 dogfood 的机制就停在开发机上，用户侧拿不到「打开工作区 → 多个 agent 各领一块、互不踩踏 → 用量有账」的能力。

## What Changes

- 平台托管 workspace 卷：`POST /api/workspaces/hosted` 为项目创建托管目录并入账，路径不暴露给用户（区别于 `POST /api/projects` 让用户自己填名字）。
- server 端 agent 舰队：一个托管 workspace 可被多个 agent（同一 owner）共享，成员由 owner 通过既有舰队面配置。
- **认领协议复用**：`claim` / `renew` / `release` / 到期夺取的语义与 `fd-workspace-mcp` 逐条一致（同一 unit 同时只有一个持有者；持有者崩溃后租约过期可夺）。
- 身份与计量复用：认领者身份走 `agent-principal-plane`，用量走萬星既有计量口径（调用者 token + CPU 秒），不新造第二套账。

## 明确的外部依赖

本 change 的执行依赖一个尚未落地的产品决定：**托管 workspace 对谁开放** —— 「自助注册」还是「只读演示 workspace」。两条路的分歧点只在准入闸与写入权限，认领协议、托管卷、计量三段相同。

- 决定为「自助注册」：本 change 按现状执行，准入走租户级权限。
- 决定为「只读演示」：认领仍实现，但写入路径只对演示账号开放，其余账号只读。

在决定落地前，本 change 只完成设计与被 `openspec validate` 认可的契约，不动生产代码。

## Impact

- Code: 新增 `app/routes/hosted-workspace.js`（卷创建 + 认领转发）、复用 `fd-workspace-mcp` 的租约实现作为服务端库；不新增第二个认领协议。
- Specs: `project-workspace` 增加托管卷与认领两条 requirement。
- Depends: `collab-dev-workspace`（工作区根 change，已交付）；`agent-principal-plane`（身份）；萬星计量。
