# erp-gateway-proxy

## Purpose

ERP 纵向 REST 服务面（`/erp/supply-chain/v1/*`）在平台 origin 下的同源入口契约。该服务以「一进程一租户」形态独立部署、只暴露集群内 ClusterIP，身份头此前为客户端自带（演示形态）；本能力把入口收敛为**服务端授信**：转发前缀不变、客户端身份头一律剥离、服务端按会话注入、无会话 fail-closed、未绑定角色不注入。租户同样是授信结果而非客户端可声明的值；上游按租户解析——一租户一实例，多租户共用一套平台时各自发往自己的实例。

## MODIFIED Requirements

### Requirement: 同源前缀转发

平台 SHALL 把 `/erp/supply-chain/v1/*` 的全部方法（GET/POST/PUT/DELETE，含查询串）转发到**该会话租户对应的**上游服务，**路径与请求体保持原样**：不做路径前缀重写，请求体按原始字节转发（该前缀在全局 JSON body parser 之前被跳过）。代理 SHALL 挂在**持有平台 origin 端口的那个进程**里，并早于该进程的静态资源与 SPA 深链兜底。

上游 SHALL 按租户解析：命中该租户的配置则发往它，否则回落到部署缺省上游（`ERP_API_UPSTREAM`）。**该租户无对应上游且无缺省时 MUST 拒绝（503 `UPSTREAM_NOT_CONFIGURED`）并点名该租户**，MUST NOT 回落到别的租户的上游——那会把 A 的单据发给 B 的实例。上游选择与租户解析 SHALL 同源（同一个解析结果），MUST NOT 出现「身份头写租户 A、请求发给租户 B 的实例」。

#### Scenario: GET 页面集清单

- **WHEN** 已登录用户请求 `GET /erp/supply-chain/v1/pagesets`
- **THEN** 平台把该请求原样转发到上游，并把上游状态码与响应体返回给客户端

#### Scenario: POST 请求体原样到达

- **WHEN** 客户端 `POST /erp/supply-chain/v1/ue/cart/lines?x=1` 携带 JSON 请求体
- **THEN** 上游收到的路径仍含完整前缀与查询串，且请求体字节与客户端发送的一致

#### Scenario: 未命中的前端路由不被抢占

- **WHEN** 浏览器直接访问一个 `/erp/supply-chain/v1/...` 路径
- **THEN** 该请求由代理处理，MUST NOT 返回前端 `index.html`

#### Scenario: 挂错进程即视为未实现

- **WHEN** 部署以多租户网关形态运行（origin 端口由网关进程持有，业务进程只是其派生的 cell 子进程）
- **THEN** 代理 MUST 挂在该网关进程内；仅挂在 cell 进程内不构成实现（首轮上产实测：`/erp/*` 返回 SPA `index.html` 1298 字节、POST 302）

#### Scenario: 两个租户各发各的上游

- **WHEN** 会话 A 绑定租户 `a`、会话 B 绑定租户 `b`，且部署为该两个租户各配了一个上游
- **THEN** A 的请求发往 a 的上游、B 的请求发往 b 的上游
- **THEN** 任一租户的请求 MUST NOT 到达另一个租户的上游实例

#### Scenario: 只配了一份上游时行为不变

- **WHEN** 部署没有按租户配上游，只设了 `ERP_API_UPSTREAM`
- **THEN** 所有租户的请求都发往那一份，行为与本次变更前逐字节相同

#### Scenario: 该租户没配上游就拒绝，不借用别人的

- **WHEN** 某租户既没有自己的上游配置，部署也没有缺省上游
- **THEN** 请求被拒绝并返回 503 `UPSTREAM_NOT_CONFIGURED`，消息点名该租户
- **THEN** 请求 MUST NOT 被发往任何其它租户的上游
