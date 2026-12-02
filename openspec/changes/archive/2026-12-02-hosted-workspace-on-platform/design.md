# Design

## 落点与跨仓依赖（2026-12-01 校正）

- **落点**：新路由落 `server/routes/hosted-workspace.js`，与既有 `POST /api/projects`（在 `server/routes/misc.js`）同目录、同装配（`server.js` 里 `register*Routes`）。**不是** `app/routes/`——`app/` 是移动端 Expo 工程（`app/app.json`/`eas.json`），没有 server 路由。
- **租约实现跨仓**：`fd-workspace-mcp` 是独立 PyPI 包 / 独立仓 `FindDataTechnology/fd-workspace-mcp`，**不在本仓**。本仓 server 侧不 import 其 Python 代码；「复用」是指**协议语义对齐**（claim/renew/release/到期夺取），或经其 HTTP 形态转发。若需在本仓进程内实现，则按同一 `.claims/<unit>` 原子语义落地（`mkdir` 独占），不得另造第二套协议。

## 托管卷

`POST /api/workspaces/hosted` 接受 `{ ownerKind, ownerId }`，服务端在 `WORKSPACE_ROOT`（env，缺省 `<data dir>/workspaces`）下创建 `<ownerKind>/<ownerId>` 目录并入账。与 `POST /api/projects` 的区别：用户不传名字、拿不到绝对路径，路径只在服务端与认领响应中出现。

回滚：`WORKSPACE_ROOT` 不设时路由返回 501，行为回到今天（无托管卷）。

## 认领协议（复用，不重写）

直接复用 `fd-workspace-mcp` 的租约语义：

- `claim(unit)`：`.claims/<unit>` 原子 `mkdir`；已有持有者则 `ok:false, reason:"claimed"`。
- `renew(unit)`：`touch` 心跳；TTL 上限 > 心跳 × N。
- `release(unit)`：删除认领。
- 到期夺取：租约过期后他人可夺，三态读面（在跑 / 疑似停滞 / 已死）。

服务端只做两件事：把请求转发到工作区根的租约实现，并在响应里补身份与计量键。**不实现第二套。**

## 身份与计量

认领者身份取 `agent-principal-plane` 的 caller principal；计量事件在 `claim` 成功时写一条（单位 = 持有秒数 × agent 数），走萬星既有聚合口径，不新增计费表。

## 与产品决定的关系

准入闸（是否自助注册、还是只读演示）在路由入口的中间件里判定，协议层不感知。因此决定变化时只改中间件，不动认领与计量。

## Open Questions

- （2026-12-01 已消解）原先「演示 workspace 的认领是否对外可见」——已定为**自助注册**、租户隔离，无演示 workspace，此项不再适用。
- 托管卷的配额上限（GB·月）是否并入萬星存储计费——待决定。
