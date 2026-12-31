# design — cross-machine-expose

## 四层与数据流

```
[外部请求] --Host: <slug>.<domain>--> FACET 进程内 expose 边缘 (lib/expose-edge.js)
                                          │ 1) parseHostSlug → 目录 service
                                          │ 2) 授权前解析身份（private=whoami / granted=验 grant）
                                          │ 3) decideExposeAccess（纯函数、默认拒绝、现判）
                                          │ 4) 未授权直接 4xx + 审计（不读 body）
                                          │ 5) 已授权且节点在线 → 组 http-request 帧
                                          ▼
                                   node agent (lib/expose-node-agent.js)  ← 出站 WS /agent
                                          │ 转发 http://<upstream>（只允许目录登记的地址）
                                          ▼
                                   本机 127.0.0.1:<port> 应用
```

## 关键决策

1. **传输可替换、授权不绑传输**：node agent 主动出站连接 FACET 的 `/agent`（WS over TCP），
   不要求公网 IP/入站端口；Tailscale/反代/CF Tunnel 只是「谁把外部流量送到 FACET」的传输选择，
   授权永远在 `decideExposeAccess` 里按 grant/登录态/前缀/限流裁决。
2. **复用 FACET 进程而非再造一个服务**：边缘挂在现有 `facet/index.js` 上（`mountEdge` 必须在
   `express.json` 之前，否则代理 body 被 JSON 解析吃掉；`/api/expose/*` 路由在 json 之后）。
   `FACET_EXPOSE_DOMAIN` 决定对外域名后缀（默认 `apps.localhost`，生产可设
   `apps.finddatatech.cloud`）；非该域名的请求直接 `next()`，不改 FACET 既有行为。
3. **鉴权 provider 可插拔 + 身份归一**：人类身份统一成 `{email, groups, name, provider, via}`；
   机器身份（节点密钥 sha256 hash、`exn_` 明文只在注册时返回一次）与任务授权（Ed25519 `exg1.`
   令牌）独立于人类 IdP。`FACET_AUTH_MODE` 缺省：有 OIDC/Logto 配置 → `oidc`，否则 `local`。
   `local` 的 bootstrap 后本机直连隐式 owner = 第一个（唯一）本地管理员账号，保证「CLI 本机直连」
   与「浏览器登录」看到同一份资源。
4. **grant 两段式校验**：边缘验 Ed25519 签名 + exp（证明令牌未被伪造/未过期），再查目录 grant
   记录（`revokedAt`、`expiresAt`、`serviceId`）与 scope 路径前缀；记录每次现读 JSON 文件，
   不缓存 → 撤销下一请求即生效。
5. **Host → slug 与「不是开放代理」**：`parseHostSlug` 只接受单级子域；service 的 upstream 来自
   目录（请求方不能指定 host）；不支持 CONNECT；`public-anonymous` 必须显式 `pathPrefixes`；
   授权通过后才读 body（上限 `maxBodyBytes` 默认 2MB）。
6. **WS upgrade 共存**：expose 的 `/agent` 监听先注册，成功接管后 `socket.__facetExposeHandled = true`；
   chat 代理对非 `/` 路径只在「无标记」时销毁（保持旧行为），expose 对 `/` 只在存在其它 upgrade
   监听器时放行，否则自行销毁（不悬挂）。
7. **存储**：`<DATA_ROOT>/expose/catalog.json`（原子写 tmp+rename，0600）、`audit.jsonl`（append-only）、
   `signing-key.json`（Ed25519，0600）；`<DATA_ROOT>/auth/users.json`、`session-secret`（0600）、
   `bootstrap-token.txt`（0600，首登后删除）；`FACET_AUTH_SECRET` 可覆盖会话密钥。

## 配置（全部环境变量）

| 变量 | 默认 | 说明 |
|---|---|---|
| `FACET_EXPOSE_DOMAIN` | `apps.localhost` | 对外域名后缀：`<slug>.<domain>` |
| `FACET_EXPOSE_SCHEME` | `https` | 返回 URL 的协议（本地验收设 `http`） |
| `FACET_AUTH_MODE` | 见上（有 OIDC→oidc，否则 local） | `local` / `oidc` / `forward-auth` / `tailscale` / `none` |
| `FACET_AUTH_OWNER_EMAIL` | `owner@local` | local/none 的隐式 owner（显式设了就不跟随首管理员） |
| `FACET_AUTH_SESSION_TTL_SEC` | `43200` | 会话有效期 |
| `FACET_AUTH_SECRET` | 自动生成落盘 | 会话 HMAC 密钥 |
| `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` / `OIDC_SCOPES` / `FACET_AUTH_REDIRECT_URI` | — | 通用 OIDC |
| `LOGTO_ENDPOINT` / `LOGTO_APP_ID` / `LOGTO_APP_SECRET` | — | Logto（`oidc` preset=logto） |
| `FACET_AUTH_TRUSTED_PROXIES` / `FACET_AUTH_FA_SECRET` | 空（=仅回环） | forward-auth 可信代理 CIDR 列表与共享密钥头值 |
| `FACET_AUTH_TS_ALLOW` | 空（不限） | tailscale 登录名/`@domain` 允许列表 |
| `FACET_EXPOSE_MAX_BODY_BYTES` / `FACET_EXPOSE_RATE_PER_MIN` | `2097152` / `120` | 边缘上限 |

## 失败模式

- 未知 `FACET_AUTH_MODE` 或 `oidc` 缺配置：启动 fail-fast（不静默降级成开放）。
- 节点离线：503 `machine-offline` + `Retry-After: 5`，审计记 reason。
- 节点超时：504 `agent-timeout`；上游报错：agent 回 502 `upstream-error:*`。
- 目录文件损坏：`JSON.parse` 抛错 → 500（不猜、不放行）。
- 限流：`public-anonymous` 每 `(slug, ip)` 每分钟 `rateLimitPerMin` 次，超限 429 `rate-limited`
  + `Retry-After`。
