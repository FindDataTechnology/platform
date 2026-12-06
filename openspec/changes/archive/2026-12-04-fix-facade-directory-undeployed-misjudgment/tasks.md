# Tasks

## 1. 兜底循环改用 deploymentState 同律

- [x] 1.1 `facet/supply-catalog.js` 第二循环（当前 `:231-238`）：`state` 改为 `card.deploymentState === "undeployed" ? UNDEPLOYED : FACADE_STATUS_UNKNOWN`；`provenance` 保持既有逻辑（账本命中则 `deployment-ledger+registry-agentcard`，否则 `registry-agentcard`）。验证：构造「有 url、deploymentState=null、账本无行」的 AgentCard，row 的 `state === FACADE_STATUS_UNKNOWN`、`provenance==="registry-agentcard"`。
- [x] 1.2 负例自证：构造「无 url、deploymentState=undeployed、账本无行」的 AgentCard，row 的 `state === UNDEPLOYED`。这与第一循环同律保持一致。

## 2. 验收

- [x] 2.1 单测红绿对照：先写「有 url 的卡落进兜底被判 undeployed」的失败用例，再修到绿（判 unknown）。
- [~] 2.2 真机（当前萬星 503 是最佳触发态）：`GET https://facet.finddatatech.cloud/api/facades-catalog` 返回的 32 条中，**含 url 的 AgentCard（wx-alpha 等）** 不再出现 `deployment.state:"undeployed"`，而是 `unknown`；前端 CatalogView 不再渲染「未上线」徽标。附证据（响应片段 + 前端截图）。（留待部署后真机验证 facet 目录；红绿单测 2.1 已覆盖，提交 e1f641700）
