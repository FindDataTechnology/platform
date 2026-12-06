# Proposal

## Why

平台把 `CELL_GATEWAY_SECRET`、`BOTS_EVENTS_TOKEN` 等设计成「只有 cell 的 `server.js` 进程持有」的机器通道凭据（`gateway/cell-credential.js`、`harden-cell-isolation`），但实际每个用户智能体的 dsh 子进程环境里都带着这些 token，且 gateway 机器门只验「任一合法 cell 凭据」、不校验资源归属——普通客户可跨租户读管理员房间，**已真机打通**：

- `dsh-profile.js:689` `buildScrubbedEnv()` 只删 `CREDENTIAL_REFS`（仅 `LLM_API_KEY`）与 `platformCredentialKeysIn` 清单；`lib/platform-credential-keys.js:20-29` 的 `PLATFORM_CREDENTIAL_KEY_NAMES` **不含** `CELL_GATEWAY_SECRET`、`BOTS_EVENTS_TOKEN`、`BOTS_RELAY_TOKEN`、`MANDATE_VERDICT_TOKEN`、`FLEET_RUNNER_BRIDGE_TOKEN`、`INPUT_REQUEST_MCP_TOKEN`、`AGENT_SERVING_REGISTRY_TOKEN`。
- 真机：cell 内用户智能体进程 `/proc/<pid>/environ` 同时含上述 7 个 token（值与 gateway 环境一致）。
- `gateway/zhiyu/im-bridge.js` 的 `actorFor(req)` 只做 `cellDoorAuthorized(provided, secret)`（任一 cell token 通过）+ 客户端自报 `x-actor-email`；房间读写只按路径 `roomId`，**不校验该房属于凭证对应租户**。真机用 aloadtree cell token 读 platform-test 的 `zy_863a…` 房事件返回 200；反向亦然。
- 同源写面（代码级）：`gateway/index.js` 的 `/api/bots/index` 只 `verifyCellCredential`，`botIndexPut` 可覆盖其它 cell 的 bot/binding（改回调→消息 410，跨租户 DoS）；`server/routes/bot-relay.js` 的 `/api/bots/relay/owner` 可用 `BOTS_RELAY_TOKEN` 以任意 owner 向其通道群发；`/api/bots/events` 的全局 `BOTS_EVENTS_TOKEN` 可伪造任意 binding 入站消息。

这是产品安全边界缺陷（跨租户读/写），不是运维卫生。

## What Changes

1. **收窄子进程环境**：把上述 7 个机器 token（及同类平台凭据）加入 `PLATFORM_CREDENTIAL_KEY_NAMES`，或把 `buildScrubbedEnv()` / `agent-runner/child.js` 的 `scrubbedChildEnv` 改为**白名单**——智能体子进程一个机器 token 都不需要，只有 cell 的 `server.js` 需要。
2. **纵深防御·房间归属校验**：`im-bridge` 的 `actorFor` 用 `verifyCellCredential` 得到的 `cellId` 反查该 cell 的 owner，房间必须属于该 owner（或其 bot）；否则 403。
3. **纵深防御·跨 cell 写面**：`/api/bots/index` 拒绝覆盖已属其它 cell 的 key；`bot-relay/owner` 与 `/api/bots/events` 校验绑定归属。
4. **轮换**：这些 token 已在每个 cell 的智能体环境暴露过，按已泄漏处理并轮换（运维动作，随本 change 记一条）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复既有 `harden-cell-isolation` 的实现漏洞，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `lib/platform-credential-keys.js`、`dsh-profile.js`、`agent-runner/child.js`、`gateway/zhiyu/im-bridge.js`、`gateway/index.js`、`server/routes/bot-relay.js`、`server/routes/bot-events.js`。
- 影响人群：所有租户（跨租户数据泄漏/冒充/DoS）。

**Non-goals**：不改 `forward_auth`/SSO 头信任（已正确剥客户端身份头）；不动用户自带 provider key 的 scrub。
