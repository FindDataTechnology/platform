---
name: facet-expose
description: 跨机对外入口：把某台机器上的本地端口/看板/ability 端点有条件地授权给其他机器或人访问（facet expose machine/service/grant/node/endpoints/audit）。当用户说「另一台电脑/机器要看到这个看板」「把本机服务开放给别的机器」「别的机器跑 ACP 时怎么调本机的永忆/知库等 ability」「给某台机器或某人临时授权访问本机服务」「检查或撤销对外入口」时使用。
allowed-tools: Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.12.0"
---

# 跨机对外入口（facet-expose）

Facet 的「对外入口（expose）」= 把某台机器上的本地端口登记成 `<slug>.<domain>`，经 FACET 边缘按**默认拒绝**的授权裁决，转发给那台机器上的**出站节点代理**（`facet expose node`，主动出站连 `<hub>/agent`，不需要公网 IP/入站端口）。授权不绑传输：Tailscale / 反代 / CF Tunnel 只是「谁把外部流量送到 FACET」的传输选择，**不要**再手工 `tailscale serve` 或裸反代绕过它。

跨机访问是**转发到那台机器上的原服务**（看板/端口），不是把数据或数据库搬到 hub；不同机器的本地服务各自归各自机器，统一从 FACET 边缘按授权访问。

## 第一站：先体检

```bash
facet doctor                 # 只读环境体检（node / harness / 配置落点）
facet expose status          # 总览：当前账号的机器 / 服务 / grant / 最近审计
facet expose auth            # 当前鉴权 provider 与登录状态
```

本机直连 `http://127.0.0.1:3155` 时，`local` / `none` provider 自动认作本机 owner，不用登录；远程 hub 需要 `facet expose auth login --email … --password …` 并把返回的 `facet_auth=…` 设到 `FACET_EXPOSE_COOKIE`（或每次带 `--cookie`）。

## 控制台网页（#/expose）

FACET 控制台左侧「对外入口」页（`<hub>/#/expose`）与 CLI 同一套 `/api/expose/*`：顶部总览账号/在线机器/服务/生效授权/鉴权模式；`给别的机器用的枢纽地址` 填别的机器可达的 hub 地址（如 `http://chengs-mac:3155`），用于生成目标机安装命令、grant 的枢纽直连链接，以及每个服务的枢纽直连地址（机器调用面 `<hub>/api/expose/x/<slug><path>`、浏览器访问面 `<hub>/api/expose/b/<slug><path>`）。页面上可登记机器（拿到一次性 nodeToken 与目标机 `node install` 命令，密钥只显示一次）、登记/停用/移除服务、签发/撤销 grant，并看最近 20 条访问审计。更多权限的 API 调用未登录会显示登录门（`/api/expose/auth/login`）。

## 一条最小链路（四步）

1. 在 hub 上登记机器，拿**一次性节点密钥** `exn_…`（只显示这一次，记到那台机器的节点代理配置里）：

```bash
facet expose machine add <机器名>       # 返回 machine id 与 nodeToken
```

2. 在**那台机器**上把节点代理装成常驻服务（出站 WS、断线指数退避重连；macOS LaunchAgent / Linux systemd --user，加载即启动、崩溃自拉起）：

```bash
facet expose node install --machine <machineId> --token <exn_…> --hub <FACET 地址>   # 首次布置：写 0600 配置 + 服务文件并立即启动
facet expose node status                     # ● 运行中 / ○ 已安装未运行 / ○ 未安装
facet expose node uninstall [--purge]        # 卸载常驻服务（--purge 连配置一起删）
```

临时前台调试也可以直接跑（Ctrl-C 退出）：

```bash
facet expose node --machine <machineId> --token <exn_…> --hub <FACET 地址>
```

- 令牌只落一份：`~/.facet/expose/node.json`（0600）；plist / unit 只带 `--config <node.json>`，不含明文令牌；日志在 `~/.facet/expose/node.log`。`install` 加 `--dry-run` 只打印将写入的文件。

3. 在 hub 上登记要暴露的本地端口（`--upstream` 只写 `host:port`，如 `127.0.0.1:3155`）：

```bash
facet expose service add --machine <machineId> --name 看板 --slug dash --upstream 127.0.0.1:3155 --mode private
facet expose service list               # 看 url / mode / 在线状态
```

4. 访问 `<slug>.<domain>`：域名后缀由 hub 的 `FACET_EXPOSE_DOMAIN` 决定（本机默认 `apps.localhost`，生产可设如 `apps.finddatatech.cloud`）；`FACET_EXPOSE_SCHEME` 决定 URL 协议（默认 `https`）。

## 三种授权模式（默认拒绝，逐次审计）

| mode | 谁能访问 | 备注 |
|---|---|---|
| `private` | 同一账号的登录用户（owner 自己） | 本机直连即 owner；远程浏览器走登录会话 |
| `granted` | 持有效 grant 的人/机器 | `grant add` 签短时令牌；`?grant=<token>` 或 `Authorization: Bearer <token>` |
| `public-anonymous` | 匿名 | **必须**显式 `--path <前缀,…>`（不允许整站），有限流与可选 TTL |

给另一台机器 / 另一个人开临时访问：

```bash
facet expose grant add <服务 id 或 slug> --sub <被授权主体> [--scope /path] [--ttl 600] [--public-hub http://<hub>:3155]
# 返回一次性访问链接 <url>?grant=…、Bearer 令牌，以及枢纽直连链接 hubGrantUrl（别的机器浏览器/智能体可直开）
# --ttl 缺省 600 秒，到期自动失效；--public-hub 指定 hubGrantUrl 里的枢纽地址（如 http://chengs-mac:3155）
facet expose grant list [--service <服务 id>]
facet expose grant revoke <grantId>     # 撤销下一请求即生效
```

## 别的机器浏览器直达看板（枢纽直连人类访问面）

`<slug>.<domain>` 依赖泛域名解析/TLS，别的机器（Windows laptop、手机）通常打不开。跨机看页面走**枢纽直连人类访问面**：`<hub>/api/expose/b/<slug><原路径>`，只要网络能到枢纽（本机 tailnet `http://chengs-mac:3155`）即可，按服务的 `mode` 正常裁决：

- `granted`：把 `grant add ... --public-hub http://chengs-mac:3155` 返回的 `hubGrantUrl` 发给对方浏览器直接打开（`…/api/expose/b/<slug><scope>?grant=<token>`）；越界 403、撤销后 `grant-revoked`。
- `private`：浏览器直接打开 `http://chengs-mac:3155/api/expose/b/<slug>/…`，未登录会 302 到 `/api/expose/auth/login?next=<原地址>` 内置登录页（local provider 填邮箱+口令，首次建管理员填 bootstrap 令牌），登录后跳回原页面；API 调用无 cookie 仍 401 JSON。要让**别的机器**登录，hub 上需已有 local 管理员账号（`facet expose auth login --email … --password … --bootstrap-token …`）；否则用 `granted` 短链更直接。
- `public-anonymous`：`http://chengs-mac:3155/api/expose/b/<slug><scope>` 匿名可开，仍受 `--path` 与限流约束。
- 该通道**不要求** `ability`、不认机器凭据（机器调用仍走 `/api/expose/x/…`）；审计里 `via` 记为 `hub-direct-web`。CLI 人读输出同时给「一次性链接」和「枢纽直连链接（别的机器浏览器/智能体可直开）」两行。

## 跨机能力调用（ability 端点 = expose 目录投影）

别的机器上的 ACP/work 会话要调用跑在本机的 ability（永忆 `fd-memory`、知库 `library` …）时，**不要**再手写每台节点的 `~/.facet/ability-endpoints.json`，而是把能力服务登记进 expose 目录（单一来源），由节点拉取投影：

1. 在 hub 上把能力服务登记为能力端点（`--ability <逻辑名>`；`--path` 给该 MCP 的挂载前缀，作为端点 URL 路径）：

```bash
facet expose service add --machine <machineId> --name 永忆 --slug fd-memory \
  --upstream 127.0.0.1:7391 --mode private --ability fd-memory --path /mcp/fd-memory
facet expose service add --machine <machineId> --name 知库 --slug library \
  --upstream 127.0.0.1:7391 --mode private --ability library --path /mcp/library
facet expose service list     # 带 ability=<名> 的服务即能力端点
```

2. 在执行节点（Windows / 云端 ACP work 节点）上同步投影（节点装过 `node install` 时常驻进程会默认每 300s 自动同步一次，也可手动触发）：

```bash
facet expose endpoints sync                 # 读 ~/.facet/expose/node.json 的节点凭据，写 ~/.facet/ability-endpoints.json（0600）
facet expose endpoints sync --dry-run       # 只看会写入哪些端点（不写盘、不回显令牌）
facet expose endpoints sync --out <path>    # 写到别的注册表路径（缺省 respect FACET_ABILITY_ENDPOINTS_FILE / FACET_ROOT）
```

- 投影内容来自 `GET <hub>/api/expose/ability-endpoints`（请求头 `x-expose-machine: <machineId>` + `Authorization: Bearer <nodeToken>`）：**只有 url**，不含任何令牌；节点侧把 url 与自己的节点凭据合成 `ability-endpoints/1` 的 `headers` 后落盘（0600）。ACP 会话启动时 `loadAbilityEndpoints()` 读它，`platformMcpObligationRows` 把逻辑名解析成 `session/new` 的 MCP 行（每次调用经 expose 边缘，审计里 subject 是 `machine:<机器名>`、`via` 记 `hub-direct` 或 `host`）。
- **投影 url 是枢纽直连形式**：`<hub>/api/expose/x/<slug><path>`（hub 取节点实际访问枢纽的地址，如 tailnet `http://chengs-mac:3155`；要固定成别的对外地址设 `FACET_EXPOSE_HUB_URL`）。这样另一台机器不需要解析 `<slug>.<domain>` 泛域名/TLS，只要网络能到枢纽、带同账号节点凭据即可调用；响应里的 `publicUrl`（`<slug>.<domain><path>`）只是给人用浏览器打开的口径。
- 生效条件：调用方必须是**同账号**已登记的机器（节点凭据有效）、服务带 `--ability`、启用且未过期、路径落在 `--path` 内；edge 不会把节点凭据透传给上游。调用可走 Host 泛域名（`<slug>.<domain><path>`）或枢纽直连（`<hub>/api/expose/x/<slug><path>`）两种口径，都只认节点凭据；直连路径对非能力服务一律 404、无/错凭据 401、跨账号 403 `machine-not-owner`。取消 `--ability`（`service update <id|slug> --ability none`）、`machine rm`、`service rm` 或停用服务后下一请求立刻被拒（401/403/404）。
- 只投影 `mode` 为 `private` / `granted` 的能力服务（`public-anonymous` 不参与能力投影）。`ability` 在同一账号内唯一；同一逻辑名换机器/端口用 `service update` 改，不重复登记。

## 排障与收口

```bash
facet expose service update <id|slug> [--mode …] [--path …] [--ttl …] [--upstream …] [--enabled true|false]
facet expose service rm <id|slug>       # 下线某个服务
facet expose machine rm <machineId>     # 吊销该机节点密钥
facet expose audit --limit 50           # 谁、从哪、访问哪个服务哪条路径、ALLOW/DENY、原因
```

- 机器离线 → 503；服务/域名不匹配 → 404；未授权 → 401/403；grant 已撤销 → 下一请求 403 `grant-revoked`。
- 收口顺序：`grant revoke`（收回个人/单次）→ `service rm`（整体下线）→ `machine rm`（吊销节点）。

## 鉴权 provider（开源可配置）

`FACET_AUTH_MODE` 决定「谁来登录」：缺省有 OIDC/Logto 配置 → `oidc`，否则默认 `local`（首个管理员 bootstrap + HMAC 会话 cookie `facet_auth`）；也支持 `forward-auth` / `tailscale` / `none`。`facet expose auth` 看当前 provider 与是否待 bootstrap。bootstrap 时在 hub 机器上读一次性令牌文件，再：

```bash
facet expose auth login --email <邮箱> --password <密码> --bootstrap-token <令牌>
```

## 纪律

- 不把节点密钥 `exn_…`、grant 令牌、登录密码写进回复、日志或技能文件；`nodeToken` 只在 `machine add` 时显示一次，回复里用 `<exn_…>` 占位。
- 默认不给 `public-anonymous`；非用不可时用 `--path` 收窄前缀并设短 `--ttl`。
- 授权裁决永远在 FACET 边缘（`decideExposeAccess` 纯函数、现读目录不缓存），不把「在 tailnet 里 / 能连到端口」当成已授权。
- 不手工 `tailscale serve`、不裸反代本机端口绕过 expose；不把跨机访问做成复制数据库/明文共享令牌。

## Input

- **参数缺省**：`--hub` 缺省 `FACET_HUB_URL || FACET_URL || http://127.0.0.1:3155`；`--cookie` 缺省读 `FACET_EXPOSE_COOKIE`；`service add` 的 `--machine` 必给（不给不猜），`--slug` 全局唯一；`grant add` 的 `--ttl` 缺省 600 秒；`node` 的 `--machine/--token` 也可用 `FACET_EXPOSE_MACHINE` / `FACET_EXPOSE_NODE_TOKEN`；`node install` 的 `--label` 缺省 `com.finddata.facet-expose-node`（macOS）/ `facet-expose-node`（Linux）；`endpoints sync` 缺省读 `~/.facet/expose/node.json` 的节点凭据、写 `~/.facet/ability-endpoints.json`（`--config` / `--out` 可改）。
- **歧义**：用户说「让另一台电脑也能看到这个看板」但没说哪台机器、暴露哪个端口、给谁授权——先 `facet expose status` 看已登记的机器与服务，再确认本机要暴露的端口和授权对象；多个候选机器/服务时问用户，不猜，不擅自用 `public-anonymous`。

## Handle states

- **If `facet expose status` 报 401/403**：连的是远程 hub 且未登录——先 `facet expose auth login --email … --password …`，再把 `facet_auth=…` 设进 `FACET_EXPOSE_COOKIE` 或带 `--cookie`。
- **If `facet expose auth` 显示 bootstrap 未完成**：在 hub 机器上读 `bootstrapTokenFile` 的一次性令牌，执行 `facet expose auth login --email <邮箱> --password <密码> --bootstrap-token <令牌>` 创建首个管理员。
- **If 访问返回 503 或服务显示机器离线**：在目标机器上跑 `facet expose node status`；未安装就 `facet expose node install --machine <id> --token <exn_…> --hub <地址>`，已安装未运行则看 `~/.facet/expose/node.log` 的 `[expose-node]` 日志（临时调试可前台 `facet expose node …`）。
- **If `facet expose node install` 报 launchctl/systemctl 失败**：把 stderr 原样报给用户（如 LaunchAgent 未放行 / systemd 无 user 会话），可先用前台 `facet expose node --machine <id> --token <exn_…> --hub <地址>` 验证链路，再让用户处理系统权限。
- **If 访问返回 401/403（grant 无效、过期或已撤销）**：`facet expose grant list` 核对状态；需要就重新 `facet expose grant add …` 换新链接，不复用被撤令牌。
- **If 访问返回 404**：核对请求的 Host 是否是 `<slug>.<FACET_EXPOSE_DOMAIN>`、slug 是否登记，以及路径是否落在 `--path` 前缀内。
- **If `facet expose endpoints sync` 报 401 `machine-credential-invalid` / `machine-credentials-required`**：节点凭据缺失或已被 `machine rm` —— 在 hub 上重新 `facet expose machine add <机器名>` 拿新 `exn_…`，到该机器重新 `facet expose node install --machine <id> --token <exn_…> --hub <地址>`（或重写 `~/.facet/expose/node.json`）后再 `endpoints sync`。
- **If `facet expose endpoints sync` 写出空投影**：hub 上没有该账号带 `--ability` 的能力服务（或都停用/过期了）——`facet expose service list` 核对；不要手编旧的 `ability-endpoints.json` 绕过目录。
- **If `facet expose` 报未知命令**：当前 CLI 还是旧版——升级/重装含 cross-machine-expose 的 facet CLI 后再跑。

## Output

- **完成后报告**：登记了哪台机器（id / 在线）、哪个服务（url / mode / upstream；能力端点加 ability 名与端点 URL）、给谁签了 grant（id / 到期，不回显令牌明文）、目标机器上的常驻服务状态（`facet expose node status`）与 `node install` 命令（token 用 `<exn_…>` 占位）和访问链接；能力投影给出 `facet expose endpoints sync` 的端点名与 URL 及 `~/.facet/ability-endpoints.json` 落盘路径；并给 `facet expose status` / `facet expose audit` 核对方式。
- **失败时**：报 `[expose]` 错误信息与 HTTP 状态，给对应下一条命令（`auth login` / `node` / `grant add` / `service list`）。

## Entry types

- **Vague / 模糊进入**：用户说「另一台电脑/智能体也要能看这个看板或调这个本机服务」没点名命令——先 `facet expose status` 看已有机器/服务，再按「登记机器 → 节点代理 → 登记服务 → 授权」四步补齐。
- **Explicit / 明确点名**：用户说了 `facet expose …`，或点名了 machine / service / grant —— 直接执行对应子命令并按 Output 报告。
