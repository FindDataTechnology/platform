# 跨机对外入口（cross-machine-expose）：机制能力 + 可插拔鉴权 真机纵切

`openspec/specs/cross-machine-expose/spec.md`（2027-01-01 归档自 `openspec/changes/archive/2027-01-01-cross-machine-expose`）。解决的问题：跨机访问此前只有临时特例
（`tailscale serve --http=3155` 把 FACET 裸奔给整个 tailnet、直播二维码指向 `198.51.100.10:8790`、
手写 `ability-endpoints.json`、桌面快捷方式）——网络可达 ≠ 授权、不可撤销、无审计、初次布置与
持续同步全凭手记；且开源项目不能把人类鉴权写死成自家 Logto。

## 结论先行

| 面 | 结果 |
| --- | --- |
| 目录（machine/service/grant + 审计） | 已实现 `lib/expose-catalog.js`（单文件原子写；节点密钥只存 sha256） |
| 授权裁决（三模式、默认拒绝、撤销即时） | 已实现 `lib/expose-authorize.js` + `lib/expose-grants.js`（Ed25519 `exg1.` 签验） |
| 边缘数据面（Host→slug 分流、逐次审计） | 已实现 `lib/expose-edge.js`，挂在既有 `facet/index.js`（`express.json` 之前，不影响既有路由） |
| 节点代理（出站 WS `/agent`、重连、心跳） | 已实现 `lib/expose-node-agent.js` + `facet expose node` |
| 可插拔人类鉴权 | 已实现 `lib/auth-provider.js`：默认 `local`（零外部依赖，bootstrap 令牌 + scrypt + HMAC 会话 cookie）；`oidc`（discovery+PKCE+JWKS 本地验签，Logto 仅 preset）；`forward-auth`（可信代理由 CIDR 白名单 + 共享密钥头）；`tailscale`（只信本机转发头 + allow 列表）；`none`（仅本机直连） |
| 控制面 API / CLI / 控制台 | `facet/expose-routes.js`（`/api/expose/*`、`/api/expose/auth/*`）+ `facet expose status\|machine\|service\|grant\|revoke\|audit\|auth\|node` + FACET 控制台 `#/expose` 页（`facet/web/src/ExposeView.tsx`） |
| 单测 | **32 pass / 0 fail**：`lib/auth-provider.test.mjs`、`lib/expose-catalog.test.mjs`、`lib/expose-authorize.test.mjs`、`facet/expose-routes.test.mjs`（真 loopback e2e）、`facet/expose-upgrade.test.mjs` + 回归 `facet/chat-gateway-proxy.test.mjs` |
| 验收脚本 | `node openspec/changes/archive/2027-01-01-cross-machine-expose/acceptance/cross-machine-expose.mjs` → `ACCEPTANCE cross-machine-expose: PASS` |
| 真机纵切 | **PASS**（2026-12-31，本机 FACET 3231 实例 + 真 PG 库 `facet_expose_live` + 真 CLI 进程 + 真 node agent 进程 + 真 HTTP upstream `127.0.0.1:38799`）：三模式 200/401/403/404、撤销下一请求 403、机器离线 503、服务重启后节点自动重连恢复 200、逐次审计、跨账号隔离 |

## 拓扑（本轮实现）

```
外部请求 --Host: <slug>.<domain>--> FACET 进程内 expose 边缘 (lib/expose-edge.js)
                                      ├─ parseHostSlug → 目录 service（非该域名 next() 回既有 FACET 路由）
                                      ├─ 授权前解析身份（private: auth.whoami / granted: 验 exg1. 令牌）
                                      ├─ decideExposeAccess 纯函数裁决（不缓存；未授权不读 body）
                                      ├─ node 离线 → 503 machine-offline（不转发）
                                      └─ http-request 帧 ──出站 WS /agent──▶ node agent（那台机器上）
                                                                              └─▶ http://127.0.0.1:<upstream>
```

- WS upgrade：`exposeCapability.attachUpgrade(server)` 先于 `attachChatGatewayWs(server)` 注册；
  `/agent` 由 expose 接管并在 socket 打 `__facetExposeHandled` 标记，chat 代理遇标记不再销毁非 `/`
  的 upgrade（旧行为：没标记的非 `/` 路径仍销毁）；expose 对 `/` 只在还有其它 upgrade 监听器时放行。
- 机器无需入站端口/公网 IP：节点代理**出站**连接 `<hub>/agent`（`x-expose-machine` + `Authorization: Bearer exn_…`）。
- 边缘不是开放代理：upstream 只来自目录登记值，不支持 CONNECT；`public-anonymous` 必须显式 `pathPrefixes`。

## 配置（环境变量）

| 变量 | 默认 | 说明 |
|---|---|---|
| `FACET_EXPOSE_DOMAIN` | `apps.localhost` | `<slug>.<domain>`；生产可设 `apps.finddatatech.cloud` |
| `FACET_EXPOSE_SCHEME` | `https` | 返回 URL 协议（本地验收 `http`） |
| `FACET_AUTH_MODE` | 有 `OIDC_ISSUER`+`OIDC_CLIENT_ID`（或 `LOGTO_*`）→ `oidc`，否则 `local` | `local`/`oidc`/`forward-auth`/`tailscale`/`none`；未知值启动 fail-fast |
| `FACET_AUTH_OWNER_EMAIL` | `owner@local` | local/none 隐式 owner（不设时 bootstrap 后即首管理员账号） |
| `FACET_AUTH_SECRET` | 自动生成 `<DATA_ROOT>/auth/session-secret` | 会话 HMAC 密钥 |
| `OIDC_ISSUER` `OIDC_CLIENT_ID` `OIDC_CLIENT_SECRET` `OIDC_SCOPES` `FACET_AUTH_REDIRECT_URI` | — | 通用 OIDC |
| `LOGTO_ENDPOINT` `LOGTO_APP_ID` `LOGTO_APP_SECRET` | — | Logto（`oidc` preset=logto） |
| `FACET_AUTH_TRUSTED_PROXIES` `FACET_AUTH_FA_SECRET` | 空（=仅回环） | forward-auth 可信代理 CIDR / 共享密钥头值 |
| `FACET_AUTH_TS_ALLOW` | 空 | tailscale 登录名或 `@domain` 白名单 |
| `FACET_EXPOSE_MAX_BODY_BYTES` `FACET_EXPOSE_RATE_PER_MIN` | `2097152` / `120` | 边缘上限 |

数据落盘：`<FACET_DATA_ROOT>/expose/{catalog.json,audit.jsonl,signing-key.json}`（0600）、
`<FACET_DATA_ROOT>/auth/{users.json,session-secret,bootstrap-token.txt}`。

## 真机纵切记录（2026-12-31 UTC+8，本机 Mac）

启动：`PORT=3231 HOST=127.0.0.1 FACET_AUTH_MODE=local FACET_EXPOSE_DOMAIN=apps.localhost
FACET_EXPOSE_SCHEME=http FACET_DATA_ROOT=/tmp/facet-expose-live/data` + 独立 PG 库 `facet_expose_live`
（避免碰 broker 的 3155 生产进程与库）。真实 CLI（`node facet/cli/facet.js expose …`）与真实 node agent 进程：

1. `facet expose auth` → `auth provider: local（env）`，`bootstrapRequired=true`，令牌文件
   `/tmp/facet-expose-live/data/auth/bootstrap-token.txt`。
2. `facet expose auth login --email me@example.com --password password123 --bootstrap-token <fbt_…>` →
   `{"ok":true,"user":{"email":"me@example.com","provider":"local"},"cookie":"facet_auth=fs1.…"}`；
   bootstrap 文件被删除，本机直连（CLI 不带 cookie）与登录同一账号 `me@example.com`。
3. `facet expose machine add mac-live` → 机器 `m_25eba9313287e605` + 一次性 `exn_…`；
   `facet expose node --machine … --token … --hub http://127.0.0.1:3231` → `[expose-node] connected …`；
   `facet expose status`：`mac-live … ● 在线 agent=0.1.0 lastSeen=2026-12-31T01:09:56.979Z`。
4. `facet expose service add` 三个（upstream 都为真 HTTP 服务 `127.0.0.1:38799`）：
   `demo`→private（全部路径）、`g`→granted（`/api/chat,/join`）、`pub`→public-anonymous（`/join,/qr.png`，ttl 3600）。
5. curl（`-H 'Host: <slug>.apps.localhost' http://127.0.0.1:3231/...`）：

| 请求 | 结果 |
|---|---|
| `GET demo/hello` 无登录 | `401 {"error":"login-required"}` |
| `GET demo/hello?x=1` + 登录 cookie | `200 live-upstream:GET:/hello?x=1`（边缘加 `x-expose-service: demo`，upstream 头透传） |
| `GET g/api/chat` 无令牌 | `401 {"error":"grant-required"}` |
| `facet expose grant add g --sub agent:r2 --scope /api/chat --ttl 300` | 返回 `exg1.…` 令牌 + `grantUrl`（`?grant=exg1.…` 一次性链接） |
| `GET g/api/chat?x=1` + `Authorization: Bearer exg1.…` | `200 live-upstream:GET:/api/chat?x=1` |
| `GET g/join` + 同一令牌（scope 外） | `403 {"error":"path-not-in-grant"}` |
| `facet expose grant revoke gr_809c515f9c72d234` 后立即再请求 `g/api/chat` | `403 {"error":"grant-revoked"}`（下一请求即生效，无缓存） |
| `GET pub/join` | `200 live-upstream:GET:/join` |
| `GET pub/admin`（未登记前缀） | `404 {"error":"path-not-exposed"}` |
| 停止 node 后请求 `demo/hello`（e2e 用例） | `503 {"error":"machine-offline"}` |

6. `facet expose audit --limit 8`（真实输出节选）：
   ```
   2026-12-31T01:10:05.015Z  DENY  401  GET /hello      svc=demo  sub=anon           ip=127.0.0.1  reason=login-required  1ms
   2026-12-31T01:10:05.121Z  ALLOW 200  GET /hello      svc=demo  sub=me@example.com ip=127.0.0.1  reason=proxied         11ms
   2026-12-31T01:10:10.434Z  DENY  401  GET /api/chat   svc=g     sub=anon           ip=127.0.0.1  reason=grant-required  0ms
   2026-12-31T01:10:10.951Z  ALLOW 200  GET /api/chat   svc=g     sub=agent:r2       ip=127.0.0.1  reason=proxied         4ms
   2026-12-31T01:10:10.963Z  DENY  403  GET /join       svc=g     sub=agent:r2       ip=127.0.0.1  reason=path-not-in-grant 0ms
   2026-12-31T01:10:11.199Z  DENY  403  GET /api/chat   svc=g     sub=agent:r2       ip=127.0.0.1  reason=grant-revoked   1ms
   2026-12-31T01:10:11.210Z  ALLOW 200  GET /join       svc=pub   sub=anonymous      ip=127.0.0.1  reason=proxied         2ms
   2026-12-31T01:10:11.220Z  DENY  404  GET /admin      svc=pub   sub=anon           ip=127.0.0.1  reason=path-not-exposed 1ms
   ```
7. 断线自动重连：杀 FACET 进程 → 等 2s 重启（同一数据目录）→ node agent 日志
   `disconnected … → connected …`，`GET demo/after-restart` + cookie → `200 live-upstream:GET:/after-restart`
   （首轮发现 `expose node` 断线后因定时器 unref 事件循环清空提前退出，已在 CLI 侧加 keepalive 修复并复测）。
8. 跨账号隔离：向 `auth/users.json` 写入第二个账号 `other@example.com` 登录后访问 `demo` → `403 not-owner`，
   `GET /api/expose/machines` 返回空，`PATCH` 我的服务 → `403`。

## 本轮没做的（后续）

- P0 收口迁移三个历史特例：`tailscale serve --http=3155` 裸入口（仍在本机 tailnet-only 运行，建议迁到本机制
  `private`/`gateway` 或撤掉）、直播二维码 `198.51.100.10:8790`、launchd 反隧道 `com.chengsi-facet-tunnel`。
- FACET 旧 Logto 登录（`createLogtoAuth`）尚未改走 `auth-provider`（当前 `/api/expose/*` 自成账号边界；`oidc` provider 已实现通用 discovery/PKCE/JWKS 与 Logto preset，尚未接真实 IdP 真机验收）。
- `ability-endpoints.json` 改为目录投影 → **已在第 4 轮完成**（见文末）；多边缘/令牌轮换、离线缓存仍待做。
## 分发面迭代（第 2 轮）：CLI 命令目录 + 第一方技能

改动提交：`b967ae0f2f`（origin/main）。

- **CLI 命令目录**：`facet expose` 登记进 `facet/cli/facet.js` 的 `COMMANDS`（summary / usageLines / flags / subcommands / examples / details / exitCodes）。现在顶层 `facet help` 可见 expose 用法，`facet help expose`、`facet expose --help` 都可用；`scripts/test-facet-cli-help.mjs` 11/11 pass。
- **facet-guide 1.6.2 → 1.7.0**：
  - 新增 `packs/facet-guide/skills/facet-expose/SKILL.md`：四步链路（`machine add` 拿一次性 `exn_…` → 目标机 `facet expose node` 出站节点代理 → `service add` 登记端口与模式 → `grant add` 发短时链接）、三种授权模式表、`FACET_AUTH_MODE` 可插拔 provider / bootstrap 说明、排障（401/403/404/503、grant-revoked）与纪律（密钥不落回复、默认不给 public-anonymous、不手工 tailscale serve）；
  - `facet-connect` 增加「跨机对外入口」小节；`facet-core`「典型问题怎么答」加一条指路；六个技能 frontmatter `metadata.version` 统一 1.7.0；
  - `manifest.json`：`skills[]` 新增 `facet-expose`，全部内联 `content` 由磁盘 SKILL.md 重新同步（安装读取的是 manifest 内联正文，两处必须一致），`i18n.en` 补描述；README 技能数/目录树/版本号同步。
- **测试适配**：`facet/cli/capability-guides.test.mjs` 的 `FACET_SKILLS` 改为从 manifest 推导（与 `TIDE_SKILLS` 同法），不再钉死 5 个名字。
- **门禁实测**：
  - `node scripts/check-skill-structure.mjs --pack packs/facet-guide` → 6/6 ✓（rc=0，baseline 0）；
  - `node --test facet/cli/guides-alignment.test.mjs facet/cli/core-alignment.test.mjs facet/cli/capability-guides.test.mjs` → 21 pass / 0 fail；
  - expose 既有单测（auth-provider / expose-catalog / expose-authorize / expose-routes / expose-upgrade / chat-gateway-proxy）→ 32 pass / 0 fail。
- **线上生效（本机真实）**：push 后 `~/.facet/runtime` 自动构建并激活 release `b967ae0f2f971676c32280c321fc530c96d9b9f5`（state.json activatedAt 2026-12-31T01:26:17.727Z）；全局 `facet`（`/opt/homebrew/bin/facet` → `@finddatatechnology/facet` → `~/.facet/runtime/current/facet/cli`）随即带上 expose：`facet help | grep expose`、`facet help expose`、`facet expose --help` 均实测通过。
- **技能落地**：`facet skills sync` → 10 个目标各 21 个第一方技能刷新（facet-guide 6 + tide-guide 15），`~/.agents/skills/facet-expose/SKILL.md`（及 `~/.claude/skills`、`~/.codex/skills` 等）为 1.7.0，与 manifest 内联正文逐字节相等；`~/.agents/skills/facet-connect/SKILL.md` 已含跨机对外入口小节。
- **未动**：`~/.agents/skills/use-facet`、`use-tide` 是 2026-12-10 旧机制留下的副本（不在第一方指南包里、也不在 applied 台账内），内容已过期（如教 `facet chat --harness doubao`），本轮未删，留待确认后清理。（2026-12-31 第 4 轮复查：`~/.agents/skills` 已无 `use-facet`/`use-tide`（37 项，`~/.claude/skills`、`~/.codex/skills` 亦无残留；唯一悬空链接是既有的 `ego-browser` 外链），无需再清理。）
## 第 3 轮：节点常驻服务（首次布置 + 崩溃自拉起）

- **新增** `lib/expose-node-service.js`：纯计划/构建函数（`planNodeService`、`buildLaunchAgentPlist`、`buildSystemdUnit`、XML/引号转义）+ `installNodeService` / `statusNodeService` / `uninstallNodeService`（exec 可注入，便于单测）。
  - 密钥只落一份：`~/.facet/expose/node.json`（0600），plist / systemd unit 只带 `--config <node.json>`，**不含明文令牌**；日志 `~/.facet/expose/node.log`。
  - macOS LaunchAgent：RunAtLoad + KeepAlive；`launchctl bootstrap gui/<uid> <plist>`。Linux systemd --user unit：`Restart=always` + `systemctl --user enable --now`。
- **CLI**：`facet expose node install [--machine <id> --token <exn_…> --hub <url>] [--label <名>] [--dry-run]`、`node status`、`node uninstall [--purge]`；`facet expose node --config <node.json>` 可读配置跑前台；`COMMANDS` 目录与 `facet expose --help` 同步。
- **真实依赖接法修正**：安装器读取 `process.argv[1]`（通过 `/opt/homebrew/bin/facet` 符号链接链调用时即稳定入口，不解析到会被轮换的 release 物理路径）。
- **单测**：`lib/expose-node-service.test.mjs` 11 pass（plist/unit 构建、转义、令牌不落 plist/unit、0600 配置、参数校验、dry-run、darwin/linux 安装编排、bootstrap 失败如实报错、status、uninstall/purge）；expose 全套单测 43 pass / 0 fail；acceptance 脚本补节点常驻服务段落后仍 PASS；guides-alignment/core-alignment/capability-guides 21 pass；`test-facet-cli-help` 11 pass。
- **本机真 launchd 冒烟（macOS，临时 HOME + 独立 label `com.test.facet-expose-smoke` + mock `/agent` WS 服务 127.0.0.1:39411，事后已卸载清理）**：
  - `HOME=/tmp/expose-svc-home facet expose node install --machine m_abc123 --token exn_… --hub http://127.0.0.1:39411` → plist 与 node.json 均 `-rw-------`（0600）；`node status` → `● 运行中`；
  - mock 边缘记录到 `/agent` upgrade，带 `x-expose-machine: m_abc123` 与 `Authorization: Bearer exn_…`；`node.log` 出现 `[expose-node] connected`；
  - `kill -9` 节点进程后 3s：mock 收到第 2 次连接（marker 2 行），`node status` 仍为 `● 运行中`（KeepAlive 生效）；
  - `node uninstall --purge` → plist 删除、配置删除、`launchctl print` 查不到该 label。
- **技能**：facet-expose 升到 1.8.0 写入常驻服务用法（install/status/uninstall、令牌只落 0600 node.json、503 排障分支）；facet-connect 片段改用 `node install`；manifest 内联正文同步、版本 1.8.0。
## 第 4 轮：能力端点目录投影（expose 目录 → ability-endpoints/1）

解决「别的机器跑 ACP 时怎么调跑在本机（Mac）的永忆/知库等 ability」的最后一公里：此前每台 Windows 节点手写一份 `~/.facet/ability-endpoints.json`（指向 tailnet 网关 + 手抄 Bearer），目录与凭据各说一套。本轮把 **expose 目录作为能力端点单一来源**，节点用**自己的节点凭据**拉投影。

- **目录**（`lib/expose-catalog.js`）：service 新增可选 `ability` 逻辑名（`ABILITY_NAME_RE=^[a-z0-9][a-z0-9._-]{0,63}$`，`normalizeAbilityName`；同账号唯一；`none`/空清除）；create/update/PATCH 全链路透传。
- **投影**（新 `lib/expose-ability-projection.js`，纯函数）：
  - `machineFromRequest(store, headers)`：与 `/agent` 同一套 `x-expose-machine` + `Authorization: Bearer exn_…`（sha256 比对；移除机器即失效）。
  - `projectAbilityEndpoints`：只投影同账号、带 `ability`、启用、未过期、非 `public-anonymous` 的服务；url = `<scheme>://<slug>.<domain><第一个非根 pathPrefix>`；**响应不含任何令牌**。
  - `buildNodeAbilityEndpointsFile`：节点侧把 url + 自己的调用头（`x-expose-machine` / `Authorization: Bearer <nodeToken>`）合成 `ability-endpoints/1`，带 `projection:{source:"facet-expose",hub,machineId,syncedAt}` 标记。
- **授权/边缘**（`lib/expose-authorize.js`、`lib/expose-edge.js`）：`decideExposeAccess` 新增 `machineCaller` 分支——仅当 `service.ability` 存在时生效：同账号按节点凭据放行（subject `machine:<机器名>`）、跨账号 403 `machine-not-owner`、无效凭据 401 `machine-credential-invalid`、越出 `pathPrefixes` 404 `path-not-exposed`、停用/过期/无 ability 一律回落原模式；无 `ability` 的服务不因机器凭据获得任何特权。边缘转发上游前剥离调用者 `Authorization`（`x-expose-*` 本就剥离），`exn_…` 不外泄给上游。
- **控制面**（`facet/expose-routes.js`）：新增 `GET /api/expose/ability-endpoints`（只认节点凭据，不认登录 cookie）；serviceView 增 `abilityEndpoint`；POST/PATCH 接 `ability`。
- **CLI**（`facet/cli/expose-commands.mjs`、`facet/cli/facet.js`）：`service add/update --ability <逻辑名>|none`；`facet expose endpoints sync [--config <node.json>] [--out <path>] [--dry-run] [--json]`（缺省读 `~/.facet/expose/node.json` 凭据、写 `~/.facet/ability-endpoints.json`，0600 原子写，输出不回显令牌）；`facet expose node` 常驻运行默认每 300s 自动同步（`FACET_EXPOSE_ENDPOINTS_SYNC_SEC=0` 或 `--no-endpoints` 关；空投影只在文件本来就是我们写的投影时才覆盖，不误删手写旧注册表）；`COMMANDS` 目录同步新子命令/flags/示例。
- **门禁实测**：
  - `node --test lib/expose-ability-projection.test.mjs` → 6 pass（ability 校验/唯一；投影范围与挂载路径；机器凭据解析；裁决 machine 分支；节点侧文件可被 `loadAbilityEndpoints` 读回）；
  - expose 全套单测（新增 + node-service + auth-provider + catalog + authorize + routes + upgrade + chat-gateway-proxy）→ **49 pass / 0 fail**；
  - `node openspec/changes/archive/2027-01-01-cross-machine-expose/acceptance/cross-machine-expose.mjs` → `ACCEPTANCE cross-machine-expose: PASS`：第 5 段覆盖 无/错凭据 401 → 投影（无令牌、url 正确）→ 节点凭据经边缘 200 且上游收到 `authorization=undefined`/`x-expose-machine=undefined` → 越界 404 → 普通服务带机器凭据仍 401 → 审计 subject=`machine:win-laptop` → **真实 CLI `expose endpoints sync`** 写到 0600 文件且 stdout 不含令牌 → `--ability none` 后 401 → 重新标记恢复 200 → `machine rm` 后 401 → 跨账号机器投影为空且调用 403 `machine-not-owner`；
  - 指南对齐 21 pass、`scripts/test-facet-cli-help.mjs` 11 pass、`check-skill-structure --pack packs/facet-guide` 6/6 ✓。
- **技能**：facet-guide 1.8.0 → **1.9.0**；`facet-expose/SKILL.md` 新增「跨机能力调用（ability 端点 = expose 目录投影）」小节（登记 `--ability`、`endpoints sync`、生效/撤销条件、401/空投影排障、Output 口径），六个技能 frontmatter 版本对齐 1.9.0，manifest 内联正文/英文描述/README 同步。
- **旧技能副本**：复查 `~/.agents/skills`、`~/.claude/skills`、`~/.codex/skills` 已无 `use-facet`/`use-tide`（无悬挂指向），本轮无需删除。

## 第 5 轮：枢纽直连机器调用面（不依赖泛域名 DNS/TLS 的跨机 ability 调用）

第 4 轮投影出的能力端点 URL 是 `https://<slug>.<domain>/<path>`（缺省 `*.apps.localhost`）——泛域名只在本机解析，另一台机器（Windows / 云端节点）既解析不到、也没有通配 TLS 证书，跨机能力调用实际走不通。本轮补上**枢纽直连**通道：

- **路径口径**：`<hub>/api/expose/x/<slug><原路径>`（`HUB_DIRECT_PREFIX=/api/expose/x`，`parseHubDirectUrl` 拆出 `slug / restPath / restUrl` 并保留查询串）。边缘在 `express.json` 之前识别该前缀：把请求改写成原路径 `<rest>`，`Host` 仍指向登记 upstream，沿同一条 node-agent 隧道回源——与泛域名口径完全同一套裁决/转发/审计。
- **只放能力服务 + 只认同账号节点凭据**：无 `ability` 的服务走直连一律 404 `service-not-found`；无/错节点凭据 401（带 `WWW-Authenticate: Bearer realm="expose-machine"`）；跨账号 403 `machine-not-owner`；越出 `pathPrefixes` 404 `path-not-exposed`；同账号放行 subject=`machine:<名>` 且回源前剥离 `Authorization`/`x-expose-machine`。审计新增 `via: "hub-direct" | "host"`。
- **投影 URL 改成直连**（`lib/expose-ability-projection.js`、`facet/expose-routes.js`、`facet/expose-capability.js`）：`projectAbilityEndpoints` 接 `hubBaseUrl`（规范化去尾斜杠）→ `endpoints[name].url = <hub>/api/expose/x/<slug><mountPath>`，同时给 `publicUrl`（`<slug>.<domain><path>` 给人用浏览器）。hub 基址优先 `FACET_EXPOSE_HUB_URL`，否则取节点拉投影这次请求实际到达的 `x-forwarded-proto` + `host`（节点用 tailnet 主机名 `http://chengs-mac:3155` 拉，投影出的就是 tailnet 直连 URL）。`buildNodeAbilityEndpointsFile` 只落 `url` + 节点调用头。
- **单测/验收**：`lib/expose-ability-projection.test.mjs` 8 pass（新增 parseHubDirectUrl/normalizeHubBaseUrl 与 hubBaseUrl 投影 2 例）；expose 全套 51 pass / 0 fail；`test-facet-cli-help` 11 pass；`facet-guide` 升 1.10.0，6/6 skill 结构 ✓、指南对齐 21 pass；acceptance `PASS`，第 5 段新增：直连无/错凭据 401、直连带 query 200 且上游见 `/mcp/fd-memory?x=1` 但无凭据、越界 404、非能力服务 404、取消 ability 后直连 404、恢复后 200、移除机器后 401、跨账号直连 403 `machine-not-owner`、审计 `via=hub-direct`，以及投影/CLI `endpoints sync` 落盘的 url 均为 `<hub>/api/expose/x/fd-memory/mcp/fd-memory`。

### 第 5 轮真实上线与生产目录 dogfooding（2026-12-31 10:19 CST）

- **上线**：`b4a4a98ba6` 推到 origin/main（随后被并入 `fc61140b0cd2`）；`~/.facet/runtime` 自动构建并激活 release `fc61140b0cd2f07bfa47436ad0172616b90785ac`（`GET http://127.0.0.1:3155/api/health` 实测 buildSha 一致，builtAt 2026-12-31T02:19:30Z）。全局 `facet expose --help` 已有 `--ability` / `endpoints sync`；`facet skills sync` 刷 10 个目标，`~/.agents/skills/facet-expose/SKILL.md` 为 1.10.0 且与 manifest 内联正文逐字节相等。
- **生产目录（3155 真实数据，非测试桩）**：`facet expose machine add chengs-mac` → `m_ed6af32fa8ca145e`；`facet expose node install --machine m_ed6af… --hub http://127.0.0.1:3155` → LaunchAgent `com.finddata.facet-expose-node` ● 运行中（node.log：`connected machine=m_ed6af32fa8ca145e`，周期自动同步投影）；登记两个能力服务：
  - 永忆 `fd-memory`（`svc_99f9827c860e8aca`）：`127.0.0.1:7391`，`--ability fd-memory --path /mcp/fd-memory`，`mode=private`，● 在线；
  - 知库 `library`（`svc_3d7c0340d070ef36`）：`127.0.0.1:7391`，`--ability library --path /mcp/library`，`mode=private`，● 在线。
- **投影落地**：`facet expose endpoints sync --dry-run` / `sync` → `~/.facet/ability-endpoints.json`（0600，722B，`projection.source=facet-expose`、`hub=http://127.0.0.1:3155`）：
  - `fd-memory → http://127.0.0.1:3155/api/expose/x/fd-memory/mcp/fd-memory`
  - `library → http://127.0.0.1:3155/api/expose/x/library/mcp/library`
  - 两个端点 headers 都是 `x-expose-machine` + `Authorization: Bearer …`（节点自己的凭据，文件 0600）。
- **真实跨机地址验证**（本机就是枢纽，经 Tailscale serve 的 tailnet 入口 `http://chengs-mac:3155` 与 `http://chengs-mac.mesh.finddata.cn:3155` 走真实网络路径，再用节点凭据 POST MCP `initialize`）：
  - `fd-memory`、`library` 两个能力端点经 `chengs-mac:3155`、`chengs-mac.mesh.finddata.cn:3155`、`127.0.0.1:3155` 全部 **200**，`serverInfo.name` 分别为 `fd-mcp-gateway:fd-memory` / `fd-mcp-gateway:library`；
  - 节点凭据从 tailnet 地址拉 `GET /api/expose/ability-endpoints` → 200，url 为 `http://chengs-mac:3155/api/expose/x/...`（+ `publicUrl` 泛域名口径）；
  - 无凭据 401 `machine-credentials-required`；`/api/expose/x/fd-memory/other` 404 `path-not-exposed`；
  - `facet expose audit --json` 记录 `via: "hub-direct"`、`slug`、`status`、`subject=machine:chengs-mac`。
- **Windows / 其他机器接入只需两步**（本机未从 Mac 远程安装：`ssh windows-laptop` 为 `Permission denied (publickey)`，另一台 Windows 机同样未开放公钥登录）：在枢纽 `facet expose machine add <机器名> --json` 拿 `machineId` + 一次性 `nodeToken`；在目标机执行 `facet expose node install --machine <id> --token <exn_…> --hub http://chengs-mac:3155`（常驻节点自动 `endpoints sync`，或马上手动 `facet expose endpoints sync`）。之后该机 `~/.facet/ability-endpoints.json` 的 url 形如 `http://chengs-mac:3155/api/expose/x/fd-memory/mcp/fd-memory`，ACP 会话启动时按逻辑名直接挂载永忆/知库。

## 第 6 轮：枢纽直连的人类访问面（别的机器浏览器直达看板 + 登录页 + hubGrantUrl）

第 5 轮解决了机器调用，但人在另一台机器（Windows laptop）用浏览器打开 `https://<slug>.<domain>` 仍受泛域名 DNS/TLS 限制。本轮补上**人类访问面的枢纽直连**：

- **路径口径与裁决**（`lib/expose-ability-projection.js`、`lib/expose-edge.js`）：新增 `HUB_WEB_PREFIX=/api/expose/b` 与 `parseHubWebUrl`（`<hub>/api/expose/b/<slug><rest>?query` → 原路径 `<rest>` 保留 query）。边缘同时识别机器直连（`/api/expose/x/…`）与人类直连（`/api/expose/b/…`）：后者**不要求 ability、不认机器凭据**，按服务原 `mode` 走同一套 `decideExposeAccess`（private 用 provider cookie、granted 读 `?grant=` / Bearer、public-anonymous 走 pathPrefixes + 限流），审计 `via: "hub-direct-web"`。`private` 失败且 `Accept` 含 `text/html` 时 302 到 `/api/expose/auth/login?next=<原地址>`，API 调用仍 401 JSON。
- **内置登录页**（`facet/expose-routes.js`）：`GET /api/expose/auth/login` 返回单页 HTML（local provider：邮箱/密码 + 可选 bootstrap 令牌，fetch POST `/api/expose/auth/local/login` 成功后 `location.href = next`）；`next` 只接受 `/` 开头且非 `//` 的站内路径，否则回落 `/`；非 local provider 提示对应登录入口。
- **grant 枢纽直连链接**（`facet/expose-routes.js`、`facet/cli/expose-commands.mjs`、`facet/cli/facet.js`）：`POST /api/expose/services/:id/grants` 响应新增 `hubGrantUrl = <hub>/api/expose/b/<slug><firstScope>?grant=<token>`；hub 基址由 body `hubBaseUrl`（仅 http/https）覆盖，否则 `FACET_EXPOSE_HUB_URL` 或请求实际 proto+host。CLI `facet expose grant add … --public-hub http://chengs-mac:3155` 传入并在人读输出同时打印「一次性链接」与「枢纽直连链接（别的机器浏览器/智能体可直开）」；`facet help expose` 与 `EXPOSE_USAGE` 已同步 `--public-hub` 与直连通道说明。
- **门禁**：`lib/expose-ability-projection.test.mjs` 9 pass（新增 parseHubWebUrl 7 断言）；expose 全套 52 pass / 0 fail；acceptance `PASS`（第 6 段：grant hubBaseUrl→hubGrantUrl 精确 URL、`/api/expose/b/g/api/chat?grant=…` 200 且上游收到原路径、越界 403、无 grant 401、撤销即 403 `grant-revoked`；非回环 Host 下 private 无 cookie HTML 302 登录页、API 401、带 cookie 200、原路径+query 保留；登录页 200 含表单、`next` 注入 `//evil.example` 被回落；public 直连 200/404；审计 `via=hub-direct-web`）；指南对齐 21 pass、`test-facet-cli-help` 11 pass、`check-skill-structure --pack packs/facet-guide` 6/6 ✓。
- **技能**：facet-guide 1.10.0 → **1.11.0**；`facet-expose/SKILL.md` 新增「别的机器浏览器直达看板（枢纽直连人类访问面）」小节，grant 示例补 `--public-hub`；六个技能 frontmatter 版本对齐 1.11.0，manifest 内联正文/README 同步。

### 第 6 轮真实上线与生产验证（2026-12-31 11:07–11:08 CST）

- **上线**：`917993f21e` 推 origin/main（随后并入并行会话的 `6fe385c03e`）；`~/.facet/runtime` 激活 `6fe385c03e`（`GET http://127.0.0.1:3155/api/health` buildSha=`6fe385c03e`，builtAt 2026-12-31T03:07:01Z）。全局 `facet expose --help` 已列出 `grant add … [--public-hub <url>]`；`facet skills sync` 刷 10 个目标，`~/.agents/skills/facet-expose/SKILL.md` 为 1.11.0 且与 manifest 内联正文逐字节相等。
- **生产 tailnet 实测**（走 `http://chengs-mac:3155`，非回环）：
  - `GET /api/expose/auth/login?next=/api/expose/b/x` → 200 `text/html`（内置登录页）；
  - private 能力服务 `fd-memory` 经人类直连面：`Accept: text/html` 无 cookie → 302 到 `/api/expose/auth/login?next=%2Fapi%2Fexpose%2Fb%2Ffd-memory%2Fmcp%2Ffd-memory`；无 cookie API 调用 → 401；审计 `via=hub-direct-web`、`reason=login-redirect` / `login-required`；
  - 临时 granted 服务 `webprobe`（upstream `127.0.0.1:3155`，path `/api/health`）执行 `facet expose grant add webprobe --sub probe --scope /api/health --ttl 120 --public-hub http://chengs-mac:3155 --json` → `hubGrantUrl=http://chengs-mac:3155/api/expose/b/webprobe/api/health?grant=…`；经 tailnet 打开 `hubGrantUrl` → **200**，响应体 `/api/health` buildSha=`6fe385c03e`（证明请求经枢纽→节点隧道→本机 upstream 回到 FACET 自身）；`grant revoke` 后同一链接立即 **403**；审计记录 `via=hub-direct-web`、`slug=webprobe`、`subject=probe`、`allow=true/200` 与 `allow=false/403`。验证后已 `service rm webprobe`，生产目录恢复为 `fd-memory`、`library` 两个能力服务。

## 第 7 轮：控制台「对外入口」页面（#/expose）

第 4–6 轮把机制做到了 CLI/API/节点代理，但用户可见面还缺一个页面：本轮在 FACET 控制台（`facet/web`）补上「控制台 → 对外入口」入口与完整页面。

- **页面**：新增 `facet/web/src/ExposeView.tsx`（约 870 行）与纯模型 `facet/web/src/expose-model.ts`。页面加载 `GET /api/expose/summary` + `GET /api/expose/grants`，展示：账号、机器在线数、服务数、生效授权、鉴权 mode、泛域名；机器表（名称/machineId/在线/agent 版本/最近上线/移除）；服务卡片（mode、ability、在线/停用/过期、upstream、paths、abilityEndpoint、url、**枢纽直连（机器）`/api/expose/x/<slug><path>`** 与 **枢纽直连（浏览器）`/api/expose/b/<slug><path>`**）；服务上「签发链接」内联表单（sub/scope/ttl）→ 一次性展示 `hubGrantUrl` 与 `grantUrl`；授权表（撤销后保留记录但状态非生效）；最近 20 条访问审计（ALLOW/DENY、method path、服务/主体/原因/通道）。
- **写操作**：登记机器 `POST /api/expose/machines` → 一次性显示 `nodeToken` 与 `facet expose node install --machine … --token … --hub <枢纽地址>`（可复制）；登记服务 `POST /api/expose/services`；停用/启用 `PATCH …/services/:id`；移除机器/服务、撤销 grant；所有写入后重新拉取 summary 并以 toast/alert 显示错误。
- **鉴权与地址**：管理 API 401 时显示登录门指向 `/api/expose/auth/login?next=%2F%23%2Fexpose`（并读 `/api/expose/auth/config` 显示 provider）；「给别的机器用的枢纽地址」输入默认当前 origin、持久化 `localStorage["facet.expose.hubBase"]`，用于安装命令、grant 的 `hubBaseUrl` 与枢纽直连地址；local provider 未 bootstrap 时显示提示与 `bootstrapTokenFile` 路径（不显示令牌）。
- **导航与 i18n**：`nav-model.ts` 的 `consoleNav` 新增 `expose`（`facetShell.entries.expose`），`App.tsx` 新增 `#/expose` 路由（未登录回落 intro，页面自身再给出登录门）；`packages/core/src/shared/locales/{zh-CN,en,es,fr,ja}/common.json` 增加五语标签（对外入口 / External access / Acceso externo / Accès externe / 外部公開）；`facet/web/src/local-i18n.en.json` 补约 90 条本页英文文案；`scripts/test-facet-shell-labels.mjs` 的 `ZH_ENTRIES` 补 `expose`（并补回缺失的 `home`）。
- **门禁实测**：
  - `node --test facet/web/src/expose-model.test.mjs` → **5 pass / 0 fail**（新增 `hubDirectUrl` 用例：机器/浏览器直连地址、去尾斜杠、前导斜杠、根路径不拼接、空枢纽/空 slug 返回空）；
  - `npx biome check` 对 `ExposeView.tsx / expose-model.ts / expose-model.test.mjs / nav-model.ts / App.tsx` 5 文件通过；`node scripts/check-locales.js` 通过（全部 7 bundle OK）；
  - `npm --prefix facet/web run build` 通过（worktree 缺 `facet/web/node_modules`，临时链接 runtime release 依赖 + `web/node_modules` 共享依赖后构建成功，产出 `facet/web/dist`）；
  - `node scripts/test-facet-shell-labels.mjs`：10 pass / 1 既有 fail（`zh-CN common.json packPage.abilities.lead` 的“功能集”在 origin/main 同样存在，非本轮引入）；
  - `node scripts/check-skill-structure.mjs --pack packs/facet-guide` → 6/6 ✓；facet-guide 1.12.0（`facet-expose/SKILL.md` 新增「控制台网页（#/expose）」小节；六个技能 frontmatter 版本对齐，manifest 内联正文与 README 同步）。
- **真机页面 e2e（Playwright，针对 3155 生产 API，经本地静态代理提供新构建的 facet/web/dist，127.0.0.1:5399 → 127.0.0.1:3155）**：
  - `#/expose` 渲染成功（标题「对外入口 · 千面 FACET」，`data-testid="facet-expose-page"`，无登录门/无页面 JS 错误）；截图人工核对布局；
  - 把「枢纽地址」改为 `http://chengs-mac:3155` 后，`fd-memory` 服务卡展示 `http://chengs-mac:3155/api/expose/x/fd-memory/mcp/fd-memory` 与 `http://chengs-mac:3155/api/expose/b/fd-memory/mcp/fd-memory`（断言精确相等）；
  - 登记机器 `pw-probe` → 出现 `facet-expose-new-machine`，安装命令含 `--machine m_…`、`--token …`、`--hub http://chengs-mac:3155` → 移除机器 → 列表消失（API 复查仅剩 `chengs-mac`）；
  - 登记服务 `pwprobe`（upstream `127.0.0.1:3155`、`mode=granted`、path `/api/health`）→ 出现服务卡；点「签发链接」填 `pw-tester` / `/api/health` / 600 → 出现一次性结果：`hubGrantUrl` 前缀 `http://chengs-mac:3155/api/expose/b/pwprobe/api/health`、`grantUrl` 前缀 `https://pwprobe.apps.localhost/api/health`；点撤销 → 撤销按钮消失（API 复查 `active=false, revokedAt!=null`）；移除服务 → 服务卡消失；
  - 清理后生产目录复查：机器仅 `chengs-mac`、服务仅 `fd-memory` / `library`、grant 0 / 0。
- **技能**：facet-guide 1.11.0 → **1.12.0**；`facet-expose/SKILL.md` 新增「控制台网页（#/expose）」说明（枢纽地址输入、机器登记、服务/授权/审计、两种枢纽直连地址与登录门）；六个技能 frontmatter 版本统一 1.12.0，manifest 内联正文/README 同步。

### 第 7 轮真实上线与 tailnet 浏览器验证（2026-12-31 11:40–11:45 CST）

- **上线**：`ed3af741e2` 推到 origin/main（基于 `daa06c0d6b` rebase 后单提交）；`~/.facet/runtime` 自动构建并激活 release `ed3af741e2ae0db013408652d9609e85d54cc60d`（`GET http://127.0.0.1:3155/api/health` buildSha 一致，builtAt 2026-12-31T03:40:36Z，webAsset `assets/index-C14DcTIm.js`；本轮 cache miss、宿主机高负载下 web 构建 492s）。`facet skills sync` 刷 10 个目标（各 21 个技能），`~/.agents/skills/facet-expose/SKILL.md`、`~/.claude/skills/...`、`~/.codex/skills/...` 与 manifest 内联正文逐字节相等、版本 1.12.0。
- **线上本机入口**（Playwright 打开 `http://127.0.0.1:3155/#/expose`）：页面直接渲染（local 回环 auto-owner），`facet-expose-page` 可见，机器 1/服务 2/授权 0/在线 1；`fd-memory` 服务卡显示枢纽直连（机器）`http://127.0.0.1:3155/api/expose/x/fd-memory/mcp/fd-memory`（浏览器默认 origin 口径）；无页面 JS 错误（仅既有的 wanxing 资源 404/网络噪声）。
- **线上 tailnet 入口**（Playwright 打开 `http://chengs-mac:3155/#/expose`，非回环 Host，真实 tailscale serve 路径）：`/api/expose/summary` 返回 401 → 页面显示登录门 `facet-expose-login`（provider local，「去登录对外入口」链接 `/api/expose/auth/login?next=%2F%23%2Fexpose`）。
- **管理员 bootstrap + 登录回归**：在 Mac 上通过 broker 的 `POST /api/expose/auth/local/login` 用一次性 bootstrap 令牌创建首个管理员 `owner@local`（与既有目录 owner 账号一致；bootstrap-token.txt 用后已删除），生成随机口令并只落 0600 文件 `~/.facet/expose/admin-credentials.txt`（0600；回复/日志不出现明文）。随后 Playwright 在同一 tailnet 源走完整链路：登录门 → 点「去登录对外入口」→ 内置登录页填邮箱/口令提交 → 302/跳回 `http://chengs-mac:3155/#/expose` → 页面拿到 cookie 后加载 summary 成功（`账号：owner@local`、机器 1 在线 1、服务 2）；`fd-memory` 服务卡 `hub-machine-url = http://chengs-mac:3155/api/expose/x/fd-memory/mcp/fd-memory`，`library` 卡片存在；无 pageerror。
- **已知边界（记入后续）**：local provider 首次 bootstrap 建的管理员邮箱会成为本机回环 owner 身份；若在 bootstrap 前已有 `owner@local` 名下目录条目、且首个管理员用别的邮箱，回环视角会看不到旧条目（本轮按 `owner@local` bootstrap 规避；后续应加「首个管理员 bootstrap 时把占位 owner@local 名下目录条目归属迁到新邮箱」或首用户邮箱约束，并补单测）。

## 第 8 轮：令牌轮换与多边缘接入（pkt-002，worktree 内验证）

第 7 轮之后 change 只剩任务 15（「后续（本轮之外）」）。本轮补齐其中可在仓库内实现并验证的两项——**令牌轮换**与**多边缘**；三个历史特例（tailnet 裸 3155、直播二维码、launchd 反隧道）是真实机器上的运维配置，本轮**未执行迁移**，只登记迁移步骤与边界（见下）。

- **令牌轮换**（`lib/expose-catalog.js`、`lib/expose-edge.js`、`facet/expose-routes.js`、`facet/cli/expose-commands.mjs`、`facet/cli/facet.js`）：
  - `store.rotateNodeKey(id, {account})`：生成新的一次性 `exn_` 密钥（只返回一次、盘上只存 sha256、记 `keyRotatedAt`/`updatedAt`），旧密钥立即失效；不存在 404、非本账号 403 且不改密钥。
  - `edge.disconnectMachine(id)`：轮换后立刻 `ws.close(4003, "token-rotated")` 踢掉旧连接（否则旧连接会继续代理请求）；旧密钥再连 `/agent` 在握手处 401。
  - `POST /api/expose/machines/:id/rotate-token`（需登录 + 归属校验）→ `{ok, machine, nodeToken, disconnected}`；CLI `facet expose machine rotate <id|name>` 打印新密钥与 `facet expose node install …` 重装命令；`facet help expose` / `COMMANDS` 目录同步。
- **多边缘**（`lib/expose-node-agent.js`、`lib/expose-node-service.js`、`facet/cli/expose-commands.mjs`）：
  - `createExposeNodeAgentPool({edges})`：每个边缘（各自 `edgeUrl` + `machineId` + `nodeToken`）一条独立出站 agent（重连/心跳/统计各自独立），聚合 `stats {total, connectedCount, connected, edges[]}` 与 `waitForConnection`；空 `edges` 抛错不空跑。
  - 节点配置 `node.json` 新增可选 `edges[]`（`readNodeConfig` 读出，缺省回落顶层凭据），CLI `facet expose node` 也接受 `--hub a,b`（多个边缘地址共用一套凭据）；`endpoints sync` 与常驻节点周期同步改为逐个枢纽拉投影、按逻辑名合并（各端点保留各自枢纽的调用头，projection 记 `hubs[]`/`machineIds[]`）。
- **验证**：
  - `node --test lib/expose-catalog.test.mjs lib/expose-node-agent.test.mjs facet/expose-routes.test.mjs lib/expose-node-service.test.mjs lib/expose-ability-projection.test.mjs lib/expose-authorize.test.mjs facet/expose-upgrade.test.mjs lib/auth-provider.test.mjs` → **49 pass / 0 fail**（新增：catalog 令牌轮换单测；`lib/expose-node-agent.test.mjs` 两枢纽真 loopback 多边缘池 e2e——各自 `/agent` 上线、经各自枢纽直连通道 200、交叉凭据 401、停池后两边离线；`expose-routes.test.mjs` 第 9 段——旧连接被踢 `disconnected=true`、轮换后 `isOnline=false`、旧密钥重连失败、新密钥重连 200 且代理恢复、别人轮换 403、不存在 404）。
  - `node scripts/test-facet-cli-help.mjs` → 11 pass / 0 fail；`node openspec/changes/archive/2027-01-01-cross-machine-expose/acceptance/cross-machine-expose.mjs` → `ACCEPTANCE cross-machine-expose: PASS`。
- **未做 / 诚实边界**：三个历史特例迁移（`tailscale serve --http=3155` 裸入口、直播二维码 `198.51.100.10:8790`、launchd 反隧道 `com.chengsi-facet-tunnel`）是用户 Mac 上的实际运维配置；本工作包只在隔离 worktree 内改仓库代码，**没有改动真实机器上的 tailscale serve / LaunchAgent / 直播进程**，也没有把它们标记为已迁移。建议的迁移路径：
  1. tailnet 裸 3155：先在该机用 expose 目录登记 FACET 自身服务（`facet expose service add --machine <本机> --name facet --slug facet --upstream 127.0.0.1:3155 --mode private`），跨机改用 `<hub>/api/expose/b/facet/…` 或机器直连面，再撤 `tailscale serve --http=3155`；
  2. 直播二维码：把 `live-stage` 的 hall（8790）登记为 `public-anonymous` 且只放 `/join,/qr.png` 等前缀（暴露面显式），二维码改指枢纽直连 `/api/expose/b/<slug>/join`；
  3. launchd 反隧道 `com.chengsi-facet-tunnel`：确认它只服务旧跨机通路后卸载，跨机能力调用改走节点代理 + `ability-endpoints.json` 目录投影（第 4–5 轮已上线）。
  另：令牌轮换目前只有 API/CLI 入口，控制台 `#/expose` 页面尚未加「轮换」按钮（留待后续）；`#/expose` 的 local bootstrap 占位 owner 边界仍是第 7 轮记录的问题。

### 归档与终局复跑（2027-01-01）

- `openspec archive cross-machine-expose --yes`：任务 17/17 完成，change 归档到 `openspec/changes/archive/2027-01-01-cross-machine-expose/`，spec 合并到 `openspec/specs/cross-machine-expose/spec.md`（10 条 requirement）。归档后验收脚本路径与 `root` 相对层级同步修正（`../../../../../`）。
- 归档路径复跑：`node openspec/changes/archive/2027-01-01-cross-machine-expose/acceptance/cross-machine-expose.mjs` → `ACCEPTANCE cross-machine-expose: PASS`；expose 套件 49 pass / 0 fail；`scripts/test-facet-cli-help.mjs` 11 pass / 0 fail；`domain-orchestration.mjs verify --all --strict` → domains=17 ok=17 gap=0 checks=102/102、bindings=261 errors=0；`tide-verification.mjs validate` → ok=true errors=[]；`lib/domain-orchestration.test.mjs` 4 pass / 0 fail；`git diff --check` 无输出。
