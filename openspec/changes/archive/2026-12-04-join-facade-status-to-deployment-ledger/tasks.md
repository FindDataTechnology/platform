# Tasks

## 1. AgentCard 兜底 join 部署账本

- [x] 1.1 `facet/supply-catalog.js` 的 AgentCard 兜底分支（当前 `:227-228` 硬编码 `state:"undeployed"`）：改用 `deploymentBySlug()` 查 `pack_deployments`，slug 键按 lowercase 归一（与 serving 源循环一致）。命中时 `deployment.state` 不得为 `undeployed`，应取 `unknown`（或账本里的真实态），并保留 `packId/agentId/deployedAt`，`provenance` 同时标明部署账本与 registry。验证：构造「账本有行、serving 源无此行」的夹具，断言 row 的 `deployment.state !== "undeployed"` 且 provenance 含账本来源。
- [x] 1.2 账本也无记录时仍走既有语义：`state:"undeployed"`、`provenance:"registry-agentcard"`。验证：无账本行的 AgentCard 断言不变。
- [x] 1.3 大小写归一：同一 agent 大小写不同的 slug 命中同一条账本记录。验证：大小写混用的夹具命中并只出一条 facade。

## 2. 透传 status_as_of

- [x] 2.1 `projectFacadeEntries` 的 row 增加 `status_as_of`：服务面源给出则原样透传，缺失则不写（不造值）。验证：源带 `status_as_of` 的夹具，row 逐字等于源值；源缺失时 row 无该字段。
- [x] 2.2 契约消费测试字段清单纳入 `status_as_of`（`scripts/test-wanxing-contract-consumer.mjs`），防止再次静默丢字段。验证：测试断言字段清单包含 `status_as_of`。

## 3. 验收

- [x] 3.1 单测红绿对照：先写失败用例（账本有行却 undeployed / status_as_of 丢失），再修到绿。
- [~] 3.2 真机核对：部署后拉 `https://facet.finddatatech.cloud/api/facades-catalog`，断言「`packs.db.pack_deployments` 有行的 slug」不再出现 `deployment.state:"undeployed"`；`status_as_of` 在服务面已报告时出现。 （[~] 待部署后 live 核对：实现 bdcd54828 已在 gitee/main，需部署后拉 /api/facades-catalog 验证）
