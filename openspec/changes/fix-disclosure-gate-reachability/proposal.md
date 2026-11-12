## Why

对外披露闸（`add-principal-disclosure-gate`）的裁决通道在生产上**从来没能通过一次**。
2026-11-11 实测（凭据铸好后、两端指纹一致、两端 env 都是 48 字节）：

```
POST http://127.0.0.1:3100/api/actions/mandate-verdict
  无凭据   → 401 {"error":"Authentication required"}
  错误凭据 → 401
  正确凭据 → 401 {"error":"Authentication required"}   ← 期望 200
```

三层各自都"看起来没问题"，合起来不通：

| 层 | 事实 | 判定 |
|---|---|---|
| cell 内 | `server/auth.js` 的 `AUTH_EXEMPT_PREFIXES` 包含该路径 | ✅ |
| 网关 | `gateway/index.js:1350` 兜底 `app.use` 先 `resolveUser`，无用户即 401 | ❌ **机器调用者死在网关** |
| runner | `agent-runner/index.js` 要求 URL 与 TOKEN 都齐；`MANDATE_VERDICT_URL` 从未配置 | ❌ 客户端根本没构造出来 |

网关兜底要的是**用户身份**（Logto cookie / MP JWT），裁决通道拿的是**机器凭据**（部署注入 bearer）。
两者不是一回事，所以这条路径天生过不了兜底——cell 内的豁免规则在网关这一层完全无效。

**衍生的第二个问题（更要紧）**：体检项 `verdict-token` 的判据只是
`Boolean(process.env.MANDATE_VERDICT_TOKEN)`。凭据一注入，这一项就从 `blocked` 变 `ok`、
标题写着「对外裁决通道已配置」，而通道其实调不通。这是本仓记过的
「一个启用两个开关、一个达标两个口径」——**假绿比不配置更危险**：有人会以为对外车道通了，
授权 `external-comms` 之后静默发不出去，再把「没发」读成「没触发」。

## What Changes

- **网关新增一个机器门**：在兜底 catch-all **之前**注册 `/api/actions/mandate-verdict`，
  用部署注入的 bearer 鉴权（常数时间比较，复用唯一实现），不要求用户身份，失败关闭。
- **cell 路由键由部署点名，不由调用方自述**：机器门从请求头的 owner 声明解析出目标 cell，
  再把请求转发给该 cell。形状照抄既有的 `x-input-request-owner`（runner 的 descriptor
  今天不带部署者邮箱，owner 只能由部署环境点名）。**禁止**从请求体读取邮箱。
- **runner 补 `MANDATE_VERDICT_URL`**（以及 owner 声明），manifest 里加 env；
  两者齐全才构造客户端（现有逻辑不变）。
- **体检改成探可达性**：`verdict-token` 项不再只看 env 非空，要看"问一次能拿到裁决"。

## Capabilities

### Modified Capabilities

- `auth`：`Trust boundary and scope` 补一扇**网关层机器门**（现在的台账只记 cell 层的
  `AUTH_EXEMPT_PREFIXES`，网关兜底这扇门没记——这正是它能静默挡人的原因），
  并规定它的凭据、路由键来源与失败姿态。

## Impact

- 代码：`gateway/index.js`（新增机器门，位置必须在 catch-all 之前）、`agent-runner/config.js` 与
  `agent-runner/index.js`（URL + owner 声明）、`lib/personal-agent-readiness.js`（探可达）。
- 部署：`agent-runner-serving.yaml` 加两个 env（URL 非凭据可内联；token 仍走 Secret 带外）。
- 数据：无迁移。
- 安全面：**这是一次信任边界扩张**（新增一扇不需要用户身份的门）。缓解见 design D3/D4。

## 回滚点（硬约束②）

- **开关**：不配 `MANDATE_VERDICT_URL` 即回到今天的状态（客户端不构造，闸门以
  `no_verdict_client` 失败关闭）；网关机器门本身在拿不到 bearer 时也是 401，不改变任何既有行为。
- **代码**：`git revert` 单笔；机器门是纯新增路由，移除即恢复兜底拦截。
- 无数据迁移、无 Secret 变更（凭据仍是带外）。
