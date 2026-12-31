# cross-machine-expose — 跨机资源接入 / 对外可达（expose）机制能力 + 可插拔鉴权（auth provider）

## 为什么

- 多机同步与跨机访问此前只有**临时特例**：`tailscale serve --bg --http=3155` 把本机 FACET
  裸奔给整个 tailnet（任何 tailnet 设备 = 本机 owner）、手写 `ability-endpoints.json`、
  桌面快捷方式、直播二维码指向 `100.64.0.10:8790`。网络可达 ≠ 授权，也不可审计、不可撤销、
  初次布置与持续同步全凭手记。
- 用户要求的是**平台级机制能力**：本机资源如何「有条件的」授权给别的机器/人用；初次布置、
  持续同步（心跳/漂移/重连）、稳定性都要有系统方案；不能绑死 Tailscale（只是可替换的传输层）。
- 项目是**开源的**：鉴权不能写死我们自家的 Logto —— 要做成可配置 provider，默认走零外部
  依赖的 `local`，Logto 只是 `oidc` 的一个 preset。

## 做什么

1. **目录（catalog）** `lib/expose-catalog.js`：machine / service / grant 三对象 + append-only
   审计（`<DATA_ROOT>/expose/catalog.json` + `audit.jsonl` 原子写）。机器接入用一次性 Ed25519 系
   的节点密钥（只存 sha256）；service 绑定 machine + `upstream host:port` + `slug`（决定
   `<slug>.<FACET_EXPOSE_DOMAIN>`，默认 `apps.localhost`）+ `mode` + `pathPrefixes` + TTL。
2. **授权裁决点** `lib/expose-authorize.js`：纯函数、默认拒绝、每次现判不缓存：
   - `private`：同账号登录态（`whoami` 的 email = service.account）；
   - `granted`：短时 delegation grant（`exg1.<payload>.<ed25519 sig>`，默认 600s，scope 路径前缀）+
     目录 grant 记录（撤销 `revokedAt` 一票否决，下一请求即 403 `grant-revoked`）；
   - `public-anonymous`：必须显式登记 `pathPrefixes`（匿名不允许整站），按 IP 固定窗口限流，
     service TTL 到期 410，停用 404。
3. **边缘数据面** `lib/expose-edge.js`：按 `Host: <slug>.<domain>` 分流（非该域名的请求原样
   `next()`，不碰 FACET 既有路由）；授权前不读 body；只转发目录登记过的 service（不是开放代理，
   不接 CONNECT）；未授权不转发；机器离线 503；逐次写审计（谁/从哪/哪个服务/哪条路径/结果/耗时）。
4. **节点代理（出站隧道）** `lib/expose-node-agent.js`：`facet expose node` 常驻那台机器，
   **出站** WS 连 `<hub>/agent`（`x-expose-machine` + `Authorization: Bearer exn_…`），收
   `http-request` → 转发本机 `127.0.0.1:port` → 回 `http-response`；断线指数退避自动重连、周期心跳。
   不需要入站端口/公网 IP。
5. **可插拔人类鉴权** `lib/auth-provider.js`：`FACET_AUTH_MODE` =
   - `local`（开源默认，零外部依赖）：首次启动生成一次性 bootstrap 令牌（0600 文件，24h），
     `auth login` 建管理员（scrypt 口令），HMAC 签名会话 cookie（HttpOnly/SameSite=Lax）；
     本机直连（回环连接 + 回环 Host）隐式 owner（bootstrap 后即管理员账号）；
   - `oidc`（通用 discovery + PKCE + JWKS 本地验签 RS/PS/ES；`LOGTO_*` 配了才 preset=logto）；
   - `forward-auth`（可信代理 CIDR 白名单 + 可选共享密钥头，读 `X-Auth-Request-Email/Groups` 等）；
   - `tailscale`（只信本机 tailscale serve 转进来的 `Tailscale-User-Login`，可 allow 列表）；
   - `none`（仅本机回环直连，绝不对外）。
   未设 `FACET_AUTH_MODE` 时：配了 OIDC/Logto → `oidc`，否则 `local`。所有模式收敛为同一身份形状
   `{email, groups, name, provider, via}`。
6. **管理 API + CLI**：`facet/expose-routes.js`（`/api/expose/*`：machines/services/grants/audit/
   summary；`/api/expose/auth/*`：config/whoami/local login/oidc login+callback）+ `facet/cli/expose-commands.mjs`
   （`facet expose status|machine|service|grant|revoke|audit|auth|node`），早期拦截接入
   `facet/cli/facet.js`。
7. **facet/index.js 接入**：`mountEdge` 在 `express.json` 之前；`registerRoutes` 在其后；
   `attachUpgrade(server)` 先于 `attachChatGatewayWs`（`/agent` 由 expose 接管并在 socket 打标记，
   chat 代理遇标记不再销毁非 `/` 的 upgrade；没标记时保持旧行为销毁）。
8. **控制台可见面 `#/expose`**（`facet/web/src/ExposeView.tsx` + `expose-model.ts`）：消费 `/api/expose/*`，
   在一个页面里完成总览、登记机器（一次性 nodeToken+安装命令）、登记/停用/移除服务、签发/撤销 grant、
   看最近审计，并展示 `<hub>/api/expose/x/...`（机器）与 `<hub>/api/expose/b/...`（浏览器）枢纽直连地址；
   未登录时显示登录门；导航五语标签。

## 不做什么

- 不做原始 L3/L4 转发、不做开放代理（只 HTTP(S)，host+路径前缀+目录三重匹配）。
- 不把 Tailscale 写进裁决逻辑：它是传输层（`tailscale` 只是可选 auth provider，不改变授权语义）。
- 不在本轮改 FACET 旧的 Logto 登录（`createLogtoAuth`）；`/api/expose/*` 自成账号边界，控制台
  `#/expose` 页消费这些 API。
- 不在本变更里迁移三个历史特例（tailnet 裸 3155、直播二维码、launchd 反隧道）——它们登记为
  后续 P0 收口/迁移项，本轮先把机制做真：目录 + 授权 + 边缘 + 节点代理 + 可插拔鉴权 + 控制台页面可跑可验。
