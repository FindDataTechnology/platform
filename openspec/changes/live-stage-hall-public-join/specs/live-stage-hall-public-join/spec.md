# live-stage-hall-public-join Specification

## Purpose

扫码入场的地址到底是不是外网手机真能打开的公网地址，必须被如实判定：只有 tailscale/私网可达就判未达成，不能假装公开可达。

## ADDED Requirements

### Requirement: 公开基址入场流程可真跑，页面只出现公开基址

`server/hall.mjs` 的 `createHallApp({root, hallBase})` MUST 提供 `/`（投屏页展示 `<hallBase>/join` 与 `/qr.png`）、`/join`（身份选择页）、
`/api/identity`（身份 → 方案卡）、`/api/chat`（对话，两条后 `askLead:true`）、`/api/lead`（留资落 `hall-leads.jsonl`）、`/api/stats`；
投屏页与入场页 MUST 只出现公开基址/相对路径，MUST NOT 出现内网、tailscale 或 localhost 地址。

#### Scenario: A1 公开基址下全流程

- **WHEN** `createHallApp` 用 `https://hall.example.test` 起真 HTTP 服务，依次投屏页 → 入场页 → `/api/identity {identity:"founder"}` → 两条 `/api/chat` → `/api/lead` → `/api/stats`
- **THEN** 页面 200 且只含公开基址，方案卡标题 `潮汐 Tide · 个人版工作台`，第二条对话 `askLead=true`，留资落 1 行，`/api/stats` 为 `count=1, leads=1, publicReachable=true, reachability.kind=public`
- 真·外网手机扫码（需公网入口与真机）为 `env_gated`，缺入口标 `BLOCKED`，不伪造

### Requirement: tailscale / 私网可达的入场地址必须被判为未达成

`server/hall.mjs` 的 `classifyHallBase(hallBase)` MUST 把 `100.64/10`（tailscale CGNAT）与 `*.ts.net`/`*.tailscale.net` 判 `kind:"tailscale"`、
RFC1918 判 `private`、回环/localhost/`*.local` 判 `loopback`、`169.254/16`/`fe80::` 判 `linklocal`、单标签主机名判 `private`、非法 URL 判 `invalid`，
以上均 `publicReachable:false`；公网域名与公网 IP 才 `publicReachable:true`。
`createHallApp` MUST 在 `/api/stats` 输出 `publicReachable` 与 `reachability:{kind,reason}`，`IS_MAIN` 启动 MUST 打印
`hall PUBLIC ENTRY NOT ACHIEVED: <kind> — <reason>（外网手机扫不通，S-live-hall-public-join A2 判未达成）`。
`scripts/check-hall-public.mjs` MUST 对非公开基址以 exit 1 输出 `PUBLIC_ENTRY NOT_ACHIEVED … :: <kind> — <reason> (S-live-hall-public-join A2 判未达成)`，
公开基址 exit 0 `PUBLIC_ENTRY ACHIEVED`，缺配置/用法错 exit 2 `PUBLIC_ENTRY UNKNOWN`。

#### Scenario: A2 tailscale 地址判未达成

- **WHEN** 入场基址为 tailscale 地址（`100.64.7.20`）或私网/回环地址，运行 `check-hall-public.mjs` 或真起 `hall.mjs`
- **THEN** CLI exit 1 且 stdout 点明 `NOT_ACHIEVED` 与 `tailscale`；hall 启动日志打 `PUBLIC ENTRY NOT ACHIEVED: tailscale`；`/api/stats` `publicReachable:false`、`reachability.kind=tailscale`
