# Proposal

## Why

`facet/supply-catalog.js` 的第二循环（AgentCard 兜底）把 `card.deploymentState` **完全忽略**，凡是账本 join 不到的就硬写 `state: UNDEPLOYED, provenance:"registry-agentcard"`（`:231-238`）。而 `registry-bridge.js:483-516` 的 `mapAgent` 只在「无 url」时才置 `deploymentState="undeployed"`，有 url（即在服务）时不置（null）。于是 null 被这条兜底一律当成 undeployed。

真机：萬星公开面不可达时（如现在 registry pod 0/1 CrashLoop，`GET /api/wanxing/v1/agents` 503），`payload.agents` 为空、只剩 AgentCard，全部落进第二循环。`facet.finddatatech.cloud/api/facades-catalog` 返回 32 条，**全部 `deployment.state:"undeployed"、provenance:"registry-agentcard"、status:"unknown"`**（其中含 `packs-...-wx-alpha` 等验收已部署 agent）。前端 `catalog-model.ts:267` 据此置 `notRunning=true`，`CatalogView.tsx:527` 渲染「未上线 / Not running」（i18n `common.json:6358`）。供给面容灾期间目录对外宣称 32 个真实在跑的服务「未上线」，直接影响发现与下单。

第一循环（萬星公开目录源）正确用 `state = joined?.state ?? a.deploymentState ?? (reported && a.status ? a.status : UNDEPLOYED)`（`:155`）——同律理应复用。

## What Changes

第二循环（AgentCard 兜底）改为：
- `state` = `card.deploymentState === "undeployed" ? UNDEPLOYED : FACADE_STATUS_UNKNOWN`（与第一循环同律：有 url 的卡不置 deploymentState，即 null → unknown，绝不臆造 undeployed）。
- `provenance` 同既有 `deployment-ledger+registry-agentcard`（账本命中）或 `registry-agentcard`（账本无行）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 `supply-catalog` / `unify-supply-spine-lineage` 的「状态绝不臆造」需求，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `facet/supply-catalog.js`：第二循环的 `state`/`provenance` 计算。
- 影响人群：所有逛谦面「分身/facade」页的访客；供给面容灾期间目录对外宣称真实在跑的服务「未上线」。
