# Tasks

## 1. 智能体子进程环境白名单

- [x] 1.1 `lib/platform-credential-keys.js` 的 `PLATFORM_CREDENTIAL_KEY_NAMES` 加入：`CELL_GATEWAY_SECRET`、`BOTS_EVENTS_TOKEN`、`BOTS_RELAY_TOKEN`、`MANDATE_VERDICT_TOKEN`、`FLEET_RUNNER_BRIDGE_TOKEN`、`INPUT_REQUEST_MCP_TOKEN`、`AGENT_SERVING_REGISTRY_TOKEN`（及审计中发现的同类机器 token）。验证：`platformCredentialKeysIn()` 对含这些键的 env 返回它们。
- [x] 1.2 `dsh-profile.js` 的 `buildScrubbedEnv()` 与 `agent-runner/child.js` 的 `scrubbedChildEnv` 统一走该清单（或改白名单）；子进程 env 中不再出现上述 token。验证：单测断言 scrub 后子进程 env 无这些键；真机 pod 内 `grep -c` 用户智能体 `/proc/<pid>/environ` 为 0。

## 2. 纵深防御：房间归属校验

- [x] 2.1 `gateway/zhiyu/im-bridge.js` 的 `actorFor`：用 `verifyCellCredential` 解析出 `cellId`/owner，`roomGet` 后校验 `room.owner === cellOwner`（或房间绑定的 bot 属于该 owner），否则 403。验证：cell A 凭据读 cell B 的房间返回 403（当前返回 200）。
- [x] 2.2 同样校验写到带/读事件两个端点；补一条「跨 cell 读写 403」的回归测试。

## 3. 纵深防御：跨 cell 写面

- [x] 3.1 `gateway/index.js` 的 `/api/bots/index`：`botIndexPut` 拒绝覆盖已登记为其它 cell 归属的 key。验证：cell B 尝试用同 key 覆盖 cell A 的 bot → 409/403，不改变原登记。
- [x] 3.2 `server/routes/bot-relay.js` 的 `/api/bots/relay/owner` 与 `/api/bots/events`：校验 binding 归属与来源 cell 一致。验证：跨 cell 冒充/群发被拒。

## 4. 轮换与验收

- [x] 4.1 记录一条运维动作：轮换上述已暴露 token（改变量记账，不阻塞代码修复）。
- [~] 4.2 真机：用普通客户 cell 凭据尝试读管理员房间事件 → 403；普通智能体子进程 env 不含机器 token。附证据。（留待部署后真机验证；代码与单测已验，提交 7aae45925）
