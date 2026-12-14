# Proposal

## Why

蓝图正本与实现/既有裁定两处背离，需对齐（避免后续读者按过时「正本」误改）：

1. **F0 生命周期状态机未实现。** 蓝图 F0 写 `draft→gated→listed→deprecated→retired`（版本不可变快照、订阅者跟新）。实际 pack 只有 `unlisted INTEGER` + `visibility TEXT`，**无 status 列、无 gated/listed/deprecated/retired 状态与转移闸**（`gateway/packs.js:81-92`）；spine `gateway/supply-store.js` 同样无生命周期状态。
2. **伞文档 D3/D4 已过时。** `paas/docs/supply-domain-roadmap.md:106-107,134` 仍写「`agent.finddatatech.cloud` 升格为正门、`facet.` 退役重定向」；但归档裁定 `2026-11-21-front-door-on-facet`（D1 明确「被否：保持 agent. 为正门」）、现行 spec `agent-materials-plaza/spec.md:247,251`（facet 为正门、agent. 是兼容门）、线上（agent.301→facet.）三方一致相反。D3「动态服务挂了读路径仍可用/进程独立」亦被 `2026-11-21-unify-supply-spine-lineage` 改为「机器面由 facet 进程直供」。

## What Changes（择一并记录依据）

- **生命周期**：二选一——(a) 实现五态机 + 转移闸（`unlisted/visibility` 映射为 listed/deprecated 等）；或 (b) 把蓝图 F0 改为实际模型（list/unlist + visibility），删掉未实现的五态承诺。产品裁定。
- **伞文档**：在 `supply-domain-roadmap.md` D4/§4 与 D3 加「已被 front-door-on-facet / unify-supply-spine-lineage 取代」头部注记并改写，避免按过时正本把正门改回 agent.。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无（文档/裁定同步；若选实现五态机则另立行为 change；`.openspec.yaml` 设 `skip_specs: true`）。

## Impact

- `paas/docs/supply-domain-roadmap.md`、`openspec/specs/supply-catalog`（生命周期若实现）、`gateway/packs.js`/`supply-store.js`。
- 影响人群：后续读者/实现者（被过时正本误导）、订阅者跟新语义。

**Non-goals**：不在本 change 内实现五态机（若选 a，行为实现另立）；不改域名（已由 front-door-on-facet 定案）。
