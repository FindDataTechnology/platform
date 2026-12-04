# Proposal

票据: finddata-92

## Why

host-settle 是「谁的钱被扣」的唯一写入口。部署密钥按 `(pack, agent, deployer)` 存（`gateway/packs.js:1334-1342`），但结算路由把 `deployed_by` 当**可选**：

- `gateway/packs-internal-routes.js:112-116`：`typeof body.deployed_by === "string" && body.deployed_by ? body.deployed_by : null`；
- `registry.deploymentKeyForAgent(packId, agentId, null)`（`gateway/packs.js:1366-1374`）在 deployer 为空时**回退到最早创建的那行**。

于是同一 `(pack, agent)` 有多个部署者时，任何一次漏传/未解析出 `deployed_by` 的结算都会扣到**最早部署的那个人（A）**，而不是本次实际服务者（B）。这是静默错扣，不报错、不可见。

## What Changes

1. **`deployed_by` 必填**：host-settle 路由在缺失/空串时返回 400（`code: "DEPLOYER_REQUIRED"`），不再落到「最早一行」的回退。
2. **按正确归属查键**：用必填的 `deployed_by` 调 `deploymentKeyForAgent`；404/409 分类判断也用它，而不是「传了就按它、没传就忽略」。
3. `deploymentKeyForAgent` 的 `deployer = null` 回退保留（其他调用者/历史语义不改），只收口 host-settle 这一条钱路径。

## Impact

- 文件：`gateway/packs-internal-routes.js`。
- 调用方：`gateway/zhiyu/agent-lane.js` 已从 `resolveDeployment` 携带 `deployed_by`；未携带（deployment 无 deployer）时现在会得到 400 并在房间内记为未结算，而不是错扣别人。
- 风险：中——新增必填字段会让漏传的调用方从「错扣」变「显式失败」。要回归：多部署者时传 B 只扣 B；不传 ⇒ 400 且不扣任何人。
- 负例自证：A、B 各部署同一 (pack, agent)，以 B 的 `deployed_by` 结算 ⇒ 只扣 B；不带 `deployed_by` ⇒ 400、余额不变。
