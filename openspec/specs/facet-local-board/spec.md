# facet-local-board Specification

## Purpose
TBD - created by archiving change facet-local-board. Update Purpose after archive.

## Requirements

### Requirement: 本地免登录看板入口

CLI SHALL 提供 `facet board [--port <n>] [--no-open]`：起本地 facet 服务并以**免登录单用户**身份打开舰队看板（`#/fleets`）。进程 MUST 绑定 loopback（`127.0.0.1`/`::1`）。

#### Scenario: 一条命令进入看板

- **WHEN** 在未配置登录的机器上跑 `facet board`
- **THEN** facet 服务在 loopback 起好后自动打开 `http://127.0.0.1:<port>/#/fleets`，舰队视图直接可见（无需登录）

#### Scenario: 命令行内可自动发现身份

- **WHEN** 看板已在本地模式运行、前端请求 `GET /api/whoami`
- **THEN** 返回 `email:"owner@local"`（本地单用户身份），使 `#/fleets` 免登录可达

### Requirement: 本地身份回落仅在 loopback 生效

匿名请求回落 `owner@local` 的行为 MUST 只在服务绑定 loopback 时启用；当绑定非 loopback 地址时 MUST 关闭回落（维持匿名/401），MUST NOT 把免登录管理员暴露到非本机可达的地址。

#### Scenario: loopback 启用回落

- **WHEN** 服务绑定 `127.0.0.1` 且未配置登录，匿名请求 `/api/whoami`
- **THEN** 回 `owner@local`

#### Scenario: 非 loopback 关闭回落

- **WHEN** 服务绑定 `0.0.0.0`（非 loopback），匿名请求
- **THEN** 不回落为 `owner@local`，按未认证处理

### Requirement: npm 包携带看板入口

发布的 `@finddatatechnology/facet` 包 SHALL 携带 `facet board` 所需的服务入口与静态资源（或如实声明该入口的可用条件），使 `npx facet board` 在满足前置的机器上可用；若打包受限于无法打入的依赖，CLI MUST 给出明确的前置说明而非静默失败。

#### Scenario: 发布形态能起看板

- **WHEN** 在干净环境里 `npx @finddatatechnology/facet board`（前置满足）
- **THEN** 服务起、看板打开；若前置不满足则报明确原因（缺哪个依赖/需何种安装）
