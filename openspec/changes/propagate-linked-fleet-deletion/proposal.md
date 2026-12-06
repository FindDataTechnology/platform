# Proposal — propagate-linked-fleet-deletion (paas delta)

跨仓 change `propagate-linked-fleet-deletion`（根 openspec 仓）定能力面：谦面删除一个
linked 舰队必须让运行域也停（停作业、归档、回收），而不只是删掉谦面的组织行。本 delta
在 paas 仓记录实现落点与默认失败语义。

## What

- `facet/run-bridge-client.js`：新增 `deleteFleet({ownerEmail, packId})`——经
  `/api/fleet-bridge/run` 解析运行域舰队 id，再 `DELETE /api/fleets/:id`；把
  `no_run_domain_fleet` / `resolution_unavailable` / `unreachable` / `error` / `unconfigured`
  与 `ok` 如实分开上报。
- `facet/fleets-routes.js` 的 `DELETE /:id`：linked 舰队（有 `sourcePackId` 且客户端可用）
  先调 `deleteFleet`；**fail-closed**——仅 `ok` 继续删本地，其余一律 409
  `run_domain_unavailable`，不删本地。手工舰队（无 `sourcePackId`）保持纯本地。
- 测试：`test/facet-fleet-delete-fail-closed.test.mjs`（行为级，生产 factory：解析端点
  404 无 code → `resolution_unavailable` 且不发 DELETE；带 code → `no_run_domain_fleet`；
  未配置零请求；唯一放行路径是解析 ok + DELETE 200）与
  `test/facet-fleet-delete-propagation.test.mjs`（传播/失败/手工舰队）。

## Why fail-closed

「本地没了、运行域还在跑」是最难自查的分叉：主人看不到团队，却仍在计费。因此只有运行域
**明确确认**删除（`ok`）才删本地；查无实体（`no_run_domain_fleet`）与未配置
（`unconfigured`）也拒绝——无法确认运行域里是否有一场仍在跑的舰队时，宁可让 owner 重试。

## Impact

- `paas/facet/fleets-routes.js`、`paas/facet/run-bridge-client.js`、上述两个测试文件。
- `run-domain-client.js` 已由 `unify-facet-run-domain-clients` 删除，无需同改。
