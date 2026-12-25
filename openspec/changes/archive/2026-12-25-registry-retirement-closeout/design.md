# Design: registry-retirement-closeout

## D8 整栈 decommission 取代逐面退役观察窗（用户 2026-12-24 裁决）

前序 change `2026-12-13-registry-retirement-recon` 的 D1–D7 定了逐面退役：每面六项闸门、7 天零流量
观察窗、等价物逐个落地。2026-12-24 用户裁决「旧 registry 现在就下线、全部处理」——前提是
`fd-mcp-gateway` 在**同 URL**（`https://mcp.finddatatech.cloud`）接住目录读面与 MCP 调用面，
消费方已切流、数据已导出并演练恢复、回滚锚齐备。

所以 schema v2 引入 `decommissioned` 状态与顶层 `decommission` 块：

- `decommission.status = completed` 必须带 `decided_at` / `summary` / `successor` /
  `evidence.cutover_probe` / `consumers_scan` / `mongo_export` / `mongo_sha256` / `restore_drill` /
  `rollback_anchor`；
- `decommissioned` 面仍要求四闸为真：`consumers_cleared` / `data_export` / `rollback` /
  `capability_probe`；其余（`equivalence` / `seven_day_zero`）为假时必须有 `gates_waived` 文字理由。

不是「降低门槛」，是把门槛改成与整栈下线相匹配的一组：等价物不再要求插件形态，而是
`capability_probe`（新网关同 URL 接住的探针）+ `consumers_cleared`（旧端点活引用 0）。

## D9 `gates_waived` 只写未兑现的事实，悬案不葬

- 六面的 `equivalence` 多数没有「插件等价物」——随宿主下线，逐面在 `gates_waived` 写明；
- `quota_mgmt` 的**执行面**（auth-server `/validate` inline quota gate）未迁移 → 允许在
  `decommissioned` 下丢弃 execution_face，但必须 `execution_face.gap_recorded=true`（§6 记为已知缺口）；
- `egress_auth` 的两口径冲突（20 vs 16278）未定案 → 记为悬案，不假装已解决；
- `seven_day_zero` 没有走 7 天窗（用户裁决不等）→ `gates_waived` 写明「不等观察窗」。

## D10 证据档案与台账分离

台账（`docs/registry-retirement-ledger.md`）是机器块 + 人读表的单一事实源；每个事实的取证命令、
观测窗口、采集时间在表内一行，完整读数与回滚锚落 `docs/registry-retirement-evidence-2026-12-24.md`
（F1–F9）。事实超过 7 天未重测由闸判红（`E_STALE_FACT`）——这是设计，不是提醒：收口后事实必须
在 2027-01-01 前重测或明确转为历史快照。

## D11 事实 F1–F9（2026-12-24 复测）与旧快照

旧 F1–F11（2026-12-11）移入 §9 历史快照，不参与判读。新 F1–F9 覆盖：新网关在岗（F1）、公网切流
探针 6/6（F2）、旧栈 0 副本 + Argo Synced（F3）、旧端点活引用 0（F4）、mongo 导出（F5）、
restore 演练（F6）、`line-token-tracks-reader` 迁移后验证（F7）、回滚锚（F8）、27 个对象指向
`mcp.finddatatech.cloud`（F9）。

## D12 回滚窗边界

下线完成后仍保留：`mcp-registry` namespace 清单对象、`mcp-registry-env*` secret、`mongo-dump`
PVC、旧 mongo hostPath、边缘 `mcp-gateway.caddy.bak-cut-*` 备份。台账建议 2027-01-24 后再评估
是否删 ns；`base_teardown.decision = allowed` 只表示「拆底座的证据门槛已满足」，不等于现在就删。

## D13 公开快照边界

`docs/registry-retirement-ledger.md` 早已在 `scripts/make-public-snapshot.mjs` 的 EXCLUDE_PATHS
（含节点名 / tailnet IP）。新增的 `docs/registry-retirement-evidence-2026-12-24.md` 属同一类，
必须一并排除，否则公开快照禁品扫描会红（`cheap-N` / `100.64.x.y` / 私有仓名）。

## 验收判据

- `node scripts/check-registry-retirement.mjs` → rc=0，末行 `[scan] … 6 faces, 20 routes, 9 facts`；
- `node --test test/registry-retirement.test.mjs` → 25 pass；
- 公网探针 6/6 200（F2）；旧端点活引用 0（F4）；`mcp-registry` ns pods=0（F3）。