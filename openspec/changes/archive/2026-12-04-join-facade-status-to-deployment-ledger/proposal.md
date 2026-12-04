# Proposal

## Why

`supply-catalog` spec 要求 facade 物种由实例真源喂养、状态缺失时如实标 unknown，永不编造 `serving` 或抹掉已部署事实。AgentCard 兜底路径违背了这条：

- `facet/supply-catalog.js:227-228` 的 AgentCard 兜底循环直接写 `deployment: { state: "undeployed", provenance: "registry-agentcard" }`，**从不查部署账本**。于是只要萬星公开目录某一刻没吐某一行（私有/暂停/被过滤，或 registry 抖动导致源为空），已在 `pack_deployments` 里的 agent 就被橱窗/门厅/机器面显示为「从未部署」。
- 真机（2026-12-04）：`facet.finddatatech.cloud/api/facades-catalog` 32 条里有 5 条 `status:"unknown", deployment.state:"undeployed", provenance:"registry-agentcard"`（如 `packs-4FHjSKpibRr2d0_9BXaCqQ-wx-alpha`、`packs-KkCie7NlrHluo4LiKPnn0w-spider-heal`），而同 pod 的 `packs.db` `pack_deployments` 有 45 行且包含这些 slug——「undeployed」是事实错误。服务面源返回的 27 条能正确 join，说明坏在兜底路径独有。
- 投影还丢掉了 `status_as_of`：萬星契约逐条带它（让消费方区分刚确认的 idle 与冻结的 unknown），但 `projectFacadeEntries` 只产出 `status`，消费方无法判断状态新鲜度。

## What Changes

- AgentCard 兜底复用账本 join：用 `deploymentBySlug()`（键按 lowercase 归一，现有 serving 源循环已这样做）查 `pack_deployments`；命中则 `deployment.state` 取 `unknown`（或账本态）、保留 `packId/agentId/deployedAt`，provenance 标明账本 + registry 双源；只有账本也无记录时才 `undeployed + registry`。
- `projectFacadeEntries` 把服务面源报告的 `status_as_of` 原样透传到 facade row（报告了就透传、缺失不编），与 `status` 同一条规则。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 `supply-catalog` 的「facade fed by instance truth」「status missing renders unknown」需求，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `facet/supply-catalog.js`：`projectFacadeEntries` 的 registrations 兜底分支与 row 字段。
- 相关测试夹具：`facet` 目录下的 supply-catalog 单测。

**Non-goals**：不改萬星目录在源不可达时的降级形态（另立 fd-wanxing change）；不发明 serving 状态。
