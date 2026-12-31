---
stories: [S-live-hall-public-join]
---

# live-stage-hall-public-join — 入场地址公开可达性如实判定：tailscale/私网可达就判未达成，不假装外网能扫码进场

## Stories

- `S-live-hall-public-join` A1 — 公开基址入场：身份选择 → 方案卡 → 对话 → 留资 全流程在真实 hall 服务上跑通，投屏页/入场页只出现公开基址、不出现内网/tailscale 地址，`/api/stats` 标 `publicReachable: true`（真·外网手机扫码需公网入口与真机 → `env_gated` 标 `BLOCKED`，不伪造）
- `S-live-hall-public-join` A2 — 入场地址只有 tailscale / 私网可达：必须被判为**未达成**（`publicReachable: false`、CLI `PUBLIC_ENTRY NOT_ACHIEVED` exit 1、hall 启动日志与 `/api/stats` 如实标注），这条判据在当前 tailscale 入场地址上应当红

## 为什么

`S-live-hall-public-join` 在蓝图里 `links.changes` 为空。`hall.mjs` 的 `resolveHallBase` 只校验「有没有配置」（`HALL_BASE` / `hall-config.json` 的 `publicBase`），
**不判定地址是否公网可达**：把 tailscale 地址（`100.64/10`）或私网写进去，`/api/stats` 与启动日志没有任何提示，
观众在外网扫码打不开也不会有任何地方说「未达成」。A2 的判据是「只有 tailscale 内网可达 → 该场景必须被判为未达成」，
现场既没有可达性判定，也没有可复跑的判红命令。

## 做什么

1. **`server/hall.mjs` 新增 `classifyHallBase(hallBase)`**（不改 `resolveHallBase` 既有行为，缺配置仍抛错、有配置原样返回）：
   判定 `publicReachable` 与 `kind/reason` —— 公网域名或公网 IPv4/IPv6 → `public`；`100.64/10` CGNAT 与 `*.ts.net` / `*.tailscale.net` → `tailscale`；
   RFC1918（10/8、172.16/12、192.168/16）→ `private`；`127/8`、`localhost`、`*.local` → `loopback`；`169.254/16`/`fe80::` → `linklocal`；
   单标签主机名 → `private`；非法 URL/协议 → `invalid`。
2. **`createHallApp` / 启动日志如实暴露可达性**：`/api/stats` 增加 `publicReachable` 与 `reachability: {kind, reason}`；
   `IS_MAIN` 启动时打印 `hall PUBLIC ENTRY ACHIEVED: …` 或 `hall PUBLIC ENTRY NOT ACHIEVED: <kind> — <reason>（外网手机扫不通，S-live-hall-public-join A2 判未达成）`。
3. **新 CLI `scripts/check-hall-public.mjs`**：`--base <url>` 或读 `HALL_BASE`/`hall-config.json`，输出 `PUBLIC_ENTRY ACHIEVED` exit 0 /
   `PUBLIC_ENTRY NOT_ACHIEVED … :: <kind> — <reason> (S-live-hall-public-join A2 判未达成)` exit 1 / `PUBLIC_ENTRY UNKNOWN` exit 2（支持 `--json`）。
4. **新测试 `live-stage/test/hall-public-join.test.mjs`（2 tests，真跑优先）**：
   - A1（本地可验部分）：真 `createHallApp({root: 临时目录, hallBase:"https://hall.example.test"})` 起真 HTTP 服务——`GET /` 200 含 `https://hall.example.test/join` 与 `/qr.png`、`GET /join` 200 含「先选一下你的身份」「小言 · 寻数」，两页均不含内网/tailscale/localhost 地址；`POST /api/identity {identity:"founder"}` 返回方案卡 `潮汐 Tide · 个人版工作台` + bullets + pct；`POST /api/chat` 两条后 `askLead=true`；`POST /api/lead` 落 `hall-leads.jsonl` 1 行（contact/identity）；`/api/stats` `count=1 leads=1 publicReachable=true reachability.kind=public`。
     （测试把 `LIVE_FOLLOWUPS` 指到临时文件，hall 对话未命中登记待补不写进仓内 `live-stage/`。）
   - A2：`classifyHallBase` 判定 tailscale（`100.64.7.20`）/ private（`192.168.31.40`、`10.8.0.9`）/ loopback（`127.0.0.1`、`localhost`）/ tailscale 域名（`studio.tailnet.ts.net`）/ 单标签主机名 / 非法 URL，公网域名与 `8.8.8.8` 为 public；
     CLI `--base http://<tailscale-ip>:8790` exit 1 stdout 匹配 `PUBLIC_ENTRY NOT_ACHIEVED .*tailscale.*A2 判未达成`，公开基址 exit 0，缺配置 exit 2 `PUBLIC_ENTRY UNKNOWN: … HALL_BASE`；
     真起 `hall.mjs` 子进程（`HALL_BASE=http://<tailscale-ip>:8790`）→ 日志 `hall PUBLIC ENTRY NOT ACHIEVED: tailscale`、`/api/stats` `publicReachable=false`、`reachability.kind=tailscale`、reason 匹配 `CGNAT|tailscale`。
5. **`hall-base.test.mjs` A5** 的 `/api/stats` 深等断言补上新增的 `publicReachable:false, reachability:{kind:"loopback",reason:"回环地址"}`（该用例基址是 `http://127.0.0.1:9/probe`）。

## 验收

- `node --test live-stage/test/hall-public-join.test.mjs` 2/2 绿（约 0.8s）；整套 `node --test live-stage/test/` 34/34 绿（约 12.6s）；`node live-stage/scripts/check-repo-hygiene.mjs` 通过。
- **env_gated（BLOCKED）**：A1 的「一台不在内网的手机 + 公开可访问的入场地址，扫码走完流程」需要真实公网入口与真机，本机无法验证；不伪造公网可达，待在真实公网部署后补真机扫码证据。
