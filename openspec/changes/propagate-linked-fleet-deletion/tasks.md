# Tasks — propagate-linked-fleet-deletion (paas delta)

> 跨仓 change 在根 openspec 仓 `propagate-linked-fleet-deletion`；本文件只记 paas 仓实现。
> 代码已落在 gitee/main；本 delta 记录落点与行为。

- [x] 1.1 `facet/run-bridge-client.js` 增 `deleteFleet({ownerEmail, packId})`（`run-bridge-client.js:221`）：
      解析运行域 id → `DELETE /api/fleets/:id`；404 带 code → `no_run_domain_fleet`；
      解析 404 无 code → `resolution_unavailable`；其它 → `error`/`unreachable`/`unconfigured`。
- [x] 1.2 `run-domain-client.js` 同改 —— superseded：已由 `unify-facet-run-domain-clients`
      删除（commit `1023a8148`），无需同改。
- [x] 2.1 `facet/fleets-routes.js:954` `DELETE /:id` async + linked 判定 + fail-closed
      （仅 `result.status === "ok"` 继续删本地，其余 409 `run_domain_unavailable`）。
- [x] 2.2 手工舰队（无 `sourcePackId`）走纯本地删除。
- [x] 3.1 行为级单测：`test/facet-fleet-delete-fail-closed.test.mjs`（7 例，生产 factory 驱动）
      与 `test/facet-fleet-delete-propagation.test.mjs`（4 例）。红绿对照通过。
- [x] 3.2 解析不可用不放行负例：解析端点 404 无 `no_run_domain_fleet` 码 →
      `resolution_unavailable`，且不发起 DELETE（fail-closed 的根因）。
- [ ] 4.1 上线 ego：需部署到运行域后，以 `aloadtree@gmail.com` 真身份删除一个 linked 舰队 →
      一座确认舰队消失/归档、作业移除、不再计费。（BLOCKED_ENV：须先合并 gitee/main → 公开仓 CI 出片 → 部署。）
