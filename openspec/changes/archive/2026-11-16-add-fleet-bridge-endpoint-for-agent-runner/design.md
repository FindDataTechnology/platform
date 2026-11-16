# Design — add-fleet-bridge-endpoint-for-agent-runner

## 测量（1.1，2026-11-14 全部在线上实测，不是读代码猜的）

| 事实 | 怎么测的 | 结果 |
|---|---|---|
| runner 镜像里有没有舰队 MCP | `kubectl exec agent-runner-serving… -- ls -l /app/server/fleet-mcp.js` | **有**（23666 B），`@modelcontextprotocol/sdk` 也可 `require.resolve` |
| runner pod 能不能到 platform | 在 runner pod 里 `fetch("http://platform:3100/api/health")` | **能到，但 401** —— 是鉴权挡的，不是网络不通 |
| 卫星现在听在哪 | platform pod `/proc/net/tcp` 监听表 | 全部 **127.0.0.1**（8891+；提案里那台 cell 的 41335 同形）。跨 pod 不可达 |
| 舰队桥的信任是什么 | `server/auth.js:126` `isInternalChild` | **loopback 且不带 `x-forwarded-email`**，两半缺一不可。runner 两半都不满足 |
| 舰队身份现在怎么送 | `cron-runner.js:1371-1376` | **按回合写进提示行的 `turn_token=…`**，要求 agent 原样填进工具参数；令牌由服务端 `fleet-runs.js:146` 生成、只送到那一轮运行时，**与 carrier 无关** |
| 平台会不会把回合派给 runner 承载的岗 | `cron-runner.js:66-99` `runnerEntryFor` | **会**：按 catalog a2a 条目的 agent key 匹配，`pack_id` 消歧，歧义则 fail-open 回主链 |
| 线上有没有真的 runner 承载岗 | platform pod 里直读 `fleets.db` | `carrier='runner'` **2 条**，都在一次性验收舰队（`runner探针`/`reception@runner`，owner 是测试账号）；`target_kind='runner'` 0 条 |
| runner 上的实际情况 | `exec` 数 mcp.patch.yml | 19 份 patch、**0** 份含 `fleet`（提案症状成立） |

## 决策（1.2 身份通道、1.3 失败可见性）

### 1.2 身份 = 回合令牌，不用 env / header

原提案倾向「`X-Fleet-*` 由谁写」。测下来这条路在 runner 车道上**会造成错误归属**，必须否掉：

- runner 的 patch 是**按 pack 共享**的（同一台 runner 上 49 个 home 只有 19 份 `mcp.patch.yml`），
  一个 pack 里只要有一个舰队成员，把 `FLEET_MCP_MEMBER_ID` 写进该 patch 的 env，就会让**同 pack 的
  非成员 home 也自称是那个成员**。这不是「弱一点的身份」，是**给别人的报数签名**。
- `resolveAttribution` 的自报身份三关（pair 存在 / fleetId 一致 / persona 归一一致，
  `server/fleet-reports.js:120-131`）拦不住这一形态：三关用的坐标正是被污染的 env。

所以 runner 车道唯一正确的通道是**已经存在的**回合令牌：服务端按回合生成、只送到那一轮运行时
（`AGENT_RUNNER_*` 无关、carrier 无关），随提示行的 `turn_token=` 进到工具参数，服务端
`turnByToken` 反查回 fleet/member。**这条通道今天就已经能用，缺的不是身份，是端点。**

### 1.3 失败可见性 = 三处信号，不接受 `failOnStartupError:false` 的静默

`mcpEntry()` 里 `failOnStartupError: false` 会让「行在、端点死」的表现变成**工具只是不在**，
与「这个 pack 本来就没声明」不可区分——这正是本次要修的形态。落地三条：

1. **组装期探针**：runner 在写这一行之前，对桥做一次带令牌的 `GET`（只读面、小 deadline）。
   失败就**不写行**（写了也只是给模型一个必败工具），并落一条可判事实。
2. **可判事实**：`<homeRoot>/.fleet-bridge-status.json` 写 `{state:"missing", reason, at, url}`，
   成功写 `{state:"ok", at}`。判据读文件，不靠翻日志。
3. **调用期如实**：真调到时若 401/503，`fleet-mcp.js` 把服务端的错误原样交回模型
   （现有 `bridgePost` 已经这么做），而不是抛一个空工具列表。

### 端点形状（2.1 的依据）

选**同实现双前缀**，不新建服务、不动网关：

- 平台已有 `/api/fleets/*`（报数/上报/常务岗/审计官）与 `/api/fleet-architect/*`（舰队编排读面）。
  runner 车道需要的是前者；后者只在 architect 岗上给。
- 新前缀 `/api/runner-fleet/*`：**自带部署注入 bearer**（`FLEET_RUNNER_BRIDGE_TOKEN`，常量时间比较，
  未配置即 503、错令牌 401），与 `/api/actions/mandate-verdict` 同一套先例
  （`server/auth.js:71-77` 已写明「runner 不是 cell 的 loopback，放宽 internal child 会造出最弱的门」）。
- 路由挂载改为可传前缀，**同一份 handler 挂两次**（loopback 一次、bearer 一次），
  避免第二份编排实现分叉。
- runner 侧：行仍是**每个 pod 一条**（不需要 per-home，因为身份随回合走，见上）。
- **凭证走 header → 保留参数，不进卫星的 env（落地时改了）**：`fleet`/`fleet-architect` 在
  `SHARED_SATELLITE_SERVERS` 里，一个 cell 只有一份子进程服务所有 runtime，而
  `scripts/test-mcp-satellite-sharing.mjs` 会用 `TOKEN|SECRET|_KEY|…` 扫这些卫星源码的
  `process.env.*` 读取——第一版把 `FLEET_MCP_BRIDGE_TOKEN` 读在 `fleet-mcp.js` 里，当场把它打红，
  且它红得有道理：那种 env 在容器里对**每个成员的进程**都可读。改成与 `__fleetIdentity` 同一条
  既有通道：runner 的行在 `config.headers` 里带 `x-fleet-bridge-base` + `x-fleet-bridge-token`，
  卫星主机按请求读出并注入保留参数 `__fleetBridge`（调用方在 arguments 里自带的同名键先剥掉），
  子进程只从参数取值——**共享卫星的 env 里一个 secret 都不读**。cell 车道没有这些 header ⇒
  保留参数为 null ⇒ 仍走环回与旧路径，逐字节不变。

## 为什么这一轮只到决策、不动手（留给 2.x 的记录）

高风险面在 `server/auth.js` —— 给共享发布线开一道新门，且当前线上只有 2 个一次性验收岗在 runner 上，
真有需求的舰队还没出现。**决策与测量先落纸**，实现按下述边界做，避免下一个人重新量一遍
（这次量的三个数——49/19、401、`turn_token`——都不是读代码能得到的）。
