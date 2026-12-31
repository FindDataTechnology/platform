# cross-machine-expose Specification

## Purpose

给开源平台（FACET）一套平台级「跨机资源接入 / 对外可达」机制：把某台机器上登记过的本地 HTTP 端口，按目录 + 授权裁决暴露到 `<slug>.<domain>`；机器侧只跑常驻出站节点代理（不需要入站端口/公网 IP）；人类身份鉴权可插拔（默认零依赖 `local`，`oidc`/`forward-auth`/`tailscale`/`none` 可配），Logto 只是 `oidc` 的 preset。

## ADDED Requirements

### Requirement: 可插拔人类鉴权 provider 与缺省 local

系统 MUST 用 `FACET_AUTH_MODE` 选择人类鉴权 provider（`local` / `oidc` / `forward-auth` / `tailscale` / `none`）；未设置时，配置了 `OIDC_ISSUER`+`OIDC_CLIENT_ID`（或 `LOGTO_ENDPOINT`+`LOGTO_APP_ID`）MUST 选 `oidc`（preset=logto），否则 MUST 选 `local`；未知模式 MUST 启动 fail-fast。所有 provider MUST 归一成同一身份形状 `{email, groups, name, provider, via}`。`local` MUST 在首次启动生成一次性 bootstrap 令牌文件（0600、24h），首登（scrypt 口令）建管理员后删除；会话 MUST 为 HMAC 签名 HttpOnly cookie。`forward-auth` MUST 只信 `FACET_AUTH_TRUSTED_PROXIES`（空=仅回环）来源，配置了共享密钥时 MUST 校验密钥头。`tailscale` MUST 只信本机回环转发的 `Tailscale-User-Login` 头并支持 allow 列表。`none` MUST 只在本机直连（回环连接+回环 Host）放行。

#### Scenario: 缺省不走 Logto；企业可换 OIDC/反代

- **WHEN** 空环境启动 / 仅配 `LOGTO_ENDPOINT`+`LOGTO_APP_ID` / 显式 `FACET_AUTH_MODE=forward-auth`
- **THEN** 分别得到 `local` / `oidc(preset=logto)` / `forward-auth`；未知模式抛错；`GET /api/expose/auth/config` 暴露模式与各 provider 可用性但不含密钥

### Requirement: 目录三对象与节点一次性密钥

系统 MUST 用 `machine {id, account, name, agentVersion, lastSeenAt}`、`service {id, machineId, account, name, slug, upstream, mode, pathPrefixes, ttlSec, expiresAt, enabled}`、`grant {id, serviceId, sub, scope, issuedBy, expiresAt, revokedAt}` 管理对外入口。机器注册 MUST 只返回一次 `exn_` 节点密钥，落盘只存 sha256；`slug` MUST 全局唯一且只允许小写字母/数字/连字符；`upstream` MUST 只接受 `host:port`（http、显式端口、无路径/凭据）；`public-anonymous` MUST 显式登记非空 `pathPrefixes`。

#### Scenario: 非法登记被拒

- **WHEN** 登记 `public-anonymous` 服务未带 `pathPrefixes` / slug 重复 / upstream 带路径
- **THEN** API 返回 400 与具体错误，不写目录

### Requirement: 授权裁决默认拒绝、三模式、撤销即时

边缘 MUST 在读取请求 body 之前完成授权裁决（纯函数，每次现读目录、不缓存），默认拒绝：`private` 无登录 401、非归属账号 403、路径越出 service `pathPrefixes` 404；`granted` 无令牌 401、验签失败 401、服务不匹配/过期/撤销/越 scope 403、正常放行且同时受 service `pathPrefixes` 约束；`public-anonymous` 仅 `pathPrefixes` 内放行（其余 404）、超限 429、service TTL 到期 410、停用 404。grant 撤销 MUST 在下一请求立即生效（`grant-revoked`）。

#### Scenario: 撤销即时

- **WHEN** 持有效 grant 访问 200 后立即 `POST /api/expose/grants/:id/revoke`
- **THEN** 同一令牌的下一请求返回 403 `grant-revoked`

### Requirement: 边缘不是开放代理，逐次审计

边缘 MUST 只按 `Host: <slug>.<FACET_EXPOSE_DOMAIN>` 路由到目录登记过的 service 的 upstream；非该域名请求 MUST 原样交给 FACET 既有路由；MUST NOT 支持 CONNECT/任意 host 转发。每次访问 MUST 追加审计记录（时间、slug、serviceId、machineId、mode、method、path、subject、ip、allow、status、reason、durationMs）。目标机器离线 MUST 返回 503 `machine-offline`（带 `Retry-After`），节点超时 504 `agent-timeout`。

#### Scenario: 未授权与越界都有审计

- **WHEN** 匿名访问 private 服务，或凭 token 访问 scope 外路径
- **THEN** 分别 401 `login-required` / 403 `path-not-in-grant`，`GET /api/expose/audit` 可查到对应 deny 记录

### Requirement: 节点代理出站连接与重连

节点代理 MUST 以出站 WebSocket 连接 `<hub>/agent`（`x-expose-machine` + `Authorization: Bearer exn_…`），无/错密钥 MUST 401；连接后 MUST 发送 `hello`（带 agentVersion）并周期心跳；断线 MUST 指数退避重连；收到 `http-request` 帧 MUST 仅转发到帧指定的、登记过的 `host:port` upstream 并把 `http-response` 回传。`/agent` 的 upgrade MUST 与同进程其它 upgrade 监听器（chat 代理）共存：接管后打标记，其它监听器不得销毁；无 chat 监听器时非 `/agent` 的 upgrade MUST 被销毁而非悬挂。

#### Scenario: 机器离线与恢复

- **WHEN** 节点进程停止后访问其服务，或节点重启（重连）后再访问
- **THEN** 停止后 503 `machine-offline`；重连后恢复 200 且机器 `online=true`、`agentVersion` 上报

### Requirement: 能力端点由 expose 目录投影（ability-endpoints/1）

系统 MUST 允许在 service 上登记同一账号内唯一的 `ability` 逻辑名（`^[a-z0-9][a-z0-9._-]{0,63}$`，如 `fd-memory` / `library`），把 expose 目录作为跨机 ability 端点的单一来源。`GET /api/expose/ability-endpoints` MUST 只接受节点凭据（`x-expose-machine` + `Authorization: Bearer <nodeToken>`；无/错/已移除机器一律 401），并 MUST 只返回同账号、带 `ability`、启用且未过期的非 `public-anonymous` 服务的 `{name: {url}}`（url 为 `<scheme>://<slug>.<domain><第一个非根 pathPrefix>`），**响应 MUST NOT 含任何节点密钥或令牌**。边缘 MUST 对带 `ability` 的服务识别同账号机器凭据（`machineFromRequest` → `decideExposeAccess` 的 machine 分支）：同账号放行（审计 subject=`machine:<机器名>`）、跨账号 403 `machine-not-owner`、无效凭据 401 `machine-credential-invalid`、越出 `pathPrefixes` 404 `path-not-exposed`；无 `ability` 的服务 MUST 不给机器凭据任何特权；转发上游前 MUST 剥离调用者 `Authorization` 与 `x-expose-machine`。取消 `ability`、停用/移除服务、移除机器 MUST 在下一请求立即生效（回落原模式或 401）。节点侧 `facet expose endpoints sync` MUST 用节点凭据拉投影并与本机凭据合成为 `ability-endpoints/1` 写 `~/.facet/ability-endpoints.json`（0600，原子写，输出不回显令牌），`facet expose node` 常驻运行时 MUST 周期性自动同步（默认 300s，空投影不覆盖非投影手写文件）。

#### Scenario: 目录登记 → 投影 → 机器凭据经边缘调用 → 撤销即时

- **WHEN** 服务登记 `--ability fd-memory --path /mcp/fd-memory`，同账号机器用节点凭据拉 `GET /api/expose/ability-endpoints` 并调用 `http://fd-memory.apps.localhost/mcp/fd-memory`
- **THEN** 投影只含 `fd-memory.url`（无令牌），调用 200 且上游看不到 `Authorization`/`x-expose-machine`；取消 ability 或移除机器后下一请求 401；另一账号机器调用 403 `machine-not-owner`

### Requirement: 枢纽直连的机器调用面（不依赖泛域名）

跨机能力调用 MUST 在不需要 `<slug>.<domain>` 泛域名解析或通配 TLS 的条件下可用：边缘 MUST 识别 `<hub>/api/expose/x/<slug><rest>`（`rest` 可为根路径并保留查询串）为枢纽直连机器通道，并把它改写成该服务原路径 `<rest>` 后经同一条节点隧道转发（上游 `Host` 仍为登记的 `upstream`）。枢纽直连 MUST 只放带 `ability` 的服务（无 `ability` → 404 `service-not-found`）、只认同账号节点凭据（无/错凭据 → 401 并带 `WWW-Authenticate: Bearer realm="expose-machine"`、跨账号 → 403 `machine-not-owner`）、受 `pathPrefixes` 约束（越界 → 404 `path-not-exposed`），且 MUST 同样剥离调用者 `Authorization`/`x-expose-machine` 再回源。投影（`GET /api/expose/ability-endpoints`）在 `FACET_EXPOSE_HUB_URL` 设置时 MUST 以它为枢纽基址，否则 MUST 用该请求实际到达的 `x-forwarded-proto`/`host` 推导基址；此时 `endpoints[name].url` MUST 为 `hubBaseUrl + "/api/expose/x/" + slug + mountPath`，并可附带 `publicUrl`（`<slug>.<domain><path>`）供人类浏览器使用；`ability-endpoints/1` 节点文件 MUST 使用该直连 `url`。审计记录 MUST 带 `via: "hub-direct" | "host"`。

#### Scenario: 别的机器只凭枢纽地址与节点凭据调用永忆

- **WHEN** 节点用 `http://127.0.0.1:<hubPort>`（或 tailnet `http://100.64.0.2:3155`）拉投影，再带节点凭据 `GET <hub>/api/expose/x/fd-memory/mcp/fd-memory?x=1`
- **THEN** 投影 `url` 以该枢纽基址开头（含 `publicUrl` 泛域名口径）；直连请求 200、上游收到路径 `/mcp/fd-memory?x=1` 且看不到机器凭据；无凭据/错凭据 401；非能力服务 404；取消 ability 后直连 404；移除机器后 401；审计 `via=hub-direct`

### Requirement: 枢纽直连的人类访问面与浏览器登录页

跨机打开看板/页面 MUST 在不需要 `<slug>.<domain>` 泛域名解析或通配 TLS 的条件下可用：边缘 MUST 识别 `<hub>/api/expose/b/<slug><rest>`（保留查询串，供 `?grant=` 使用）为枢纽直连人类访问通道，并按服务原 `mode` 走同一套裁决（`private` 用 provider cookie、`granted` 用 `?grant=` 或 `Authorization`、`public-anonymous` 走 `pathPrefixes` 与限流）；该通道 MUST NOT 要求 `ability` 或机器凭据。`private` 失败且请求 `Accept` 含 `text/html` 时 MUST 返回 302 到 `/api/expose/auth/login?next=<原地址>`（非 HTML/API 调用仍 401 JSON）；`GET /api/expose/auth/login` MUST 返回内置登录页（local provider 表单提交 `/api/expose/auth/local/login` 后回到 `next`；`next` 只接受 `/` 开头且非 `//` 的站内路径，否则回落 `/`；非 local 模式提示对应登录入口）。`POST /api/expose/services/:id/grants` MUST 额外返回 `hubGrantUrl = <hubBase>/api/expose/b/<slug><firstScope>?grant=<token>`，`hubBase` 可由请求 body `hubBaseUrl`（仅 http/https）覆盖，否则取 `FACET_EXPOSE_HUB_URL` 或请求实际 `proto+host`。审计 MUST 用 `via: "hub-direct-web"` 区分人类直连面。

#### Scenario: Windows 浏览器用枢纽直连链接打开 Mac 上的 granted 看板

- **WHEN** 在枢纽 `grant add --public-hub http://chengs-mac:3155` 后，别的机器浏览器打开返回的 `hubGrantUrl`
- **THEN** 200 且上游收到原路径与查询串；越界 403、撤销后 403 `grant-revoked`；private 服务无 cookie 的 HTML 请求 302 到登录页、带 cookie 200、无 cookie 的 API 调用 401；审计 `via=hub-direct-web`

### Requirement: 控制台对外入口页面（#/expose）

FACET 控制台 MUST 提供 `#/expose`「对外入口」可见面（导航「控制台 → 对外入口」，五语标签 `facetShell.entries.expose`），直接消费 `/api/expose/*`：展示账号、在线机器数、服务数、生效授权、鉴权模式与泛域名；可登记机器（一次性展示 `nodeToken` 与目标机 `facet expose node install … --hub <枢纽地址>` 命令）、移除机器；可登记/停用/启用/移除服务；可签发 grant（提交 `hubBaseUrl` 并展示 `hubGrantUrl` 与 `grantUrl`）与撤销 grant；展示当前仍存在服务的最近 20 条审计。页面 MUST 提供「给别的机器用的枢纽地址」输入（默认当前 origin，可改并持久化）并据此为每个服务展示枢纽直连机器调用地址 `<hub>/api/expose/x/<slug><path>` 与浏览器访问地址 `<hub>/api/expose/b/<slug><path>`。管理 API 返回 401 时页面 MUST 显示登录门并指向 `/api/expose/auth/login?next=%2F%23%2Fexpose`；local provider 未 bootstrap 时提示执行 `facet expose auth login … --bootstrap-token` 与令牌文件路径（不显示令牌内容）。纯表单/链接模型 MUST 由独立无 DOM 模块导出并有 `node --test` 单测。

#### Scenario: 在控制台登记机器、发 grant、撤销并清理

- **WHEN** 打开 `http://chengs-mac:3155/#/expose`，填写枢纽地址为 `http://chengs-mac:3155`，登记机器 `win-laptop`，登记服务并点击「签发链接」，再点「撤销」与「移除」
- **THEN** 页面显示一次性 `nodeToken` 与含 `--hub http://chengs-mac:3155` 的安装命令；每个能力服务显示 `http://chengs-mac:3155/api/expose/x/<slug><path>` 与 `/api/expose/b/<slug><path>`；签发的 `hubGrantUrl` 以 `http://chengs-mac:3155/api/expose/b/<slug>` 开头；撤销后授权表不再显示可撤销按钮；移除后服务/机器立即从列表消失

### Requirement: 节点令牌轮换与多边缘接入

系统 MUST 支持节点令牌轮换：`POST /api/expose/machines/:id/rotate-token`（需登录且机器属于当前账号，否则 403；机器不存在 404）MUST 生成新的一次性 `exn_` 节点密钥（响应只返回一次、盘上只存 sha256、记 `keyRotatedAt`），MUST 立即断开该机器用旧密钥建立的 `/agent` 连接，并让旧密钥在下一请求 / 下一次 `/agent` 握手 401；CLI `facet expose machine rotate <id|name>` MUST 输出新密钥与重装常驻服务的命令。节点 MUST 支持多边缘接入：`createExposeNodeAgentPool({edges})` MUST 为每个边缘（各自 `edgeUrl` + `machineId` + `nodeToken`）维护独立出站 agent 并给出聚合 `stats`（`total`/`connectedCount`/`connected`/`edges[]`）与 `waitForConnection`，空 `edges` MUST 抛错；`node.json` 的 `edges[]`（或 `--hub a,b`）MUST 让 `facet expose node` 同时接入多个枢纽，`endpoints sync` 与常驻节点周期同步 MUST 逐个枢纽拉投影并按逻辑名合并（各端点保留自己枢纽的调用头）。

#### Scenario: 轮换旧密钥立即失效、多边缘同时在线

- **WHEN** 机器持旧密钥连着 `/agent` 时调用 `machine rotate`，或节点配置两个枢纽边缘后启动
- **THEN** 旧连接被踢断（`disconnected=true`）、轮换后 `isOnline=false`、旧密钥重连 401、新密钥重连 200 且代理恢复、他人轮换 403、不存在机器 404；两个枢纽各自 `online=true` 且经各自枢纽直连通道访问 200，交叉凭据 401
