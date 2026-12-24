# Tasks: ops-cluster-hygiene-reclaim-20261224

- [x] 1.1 集群对象清理（2026-12-24 已执行）：删 1793 个终态/卡死 pod + 1115 个终态 Job；pod ~1900→155、Job 1275→177；`liuliangth1zdmvyyvr0` 恢复 Ready
- [x] 1.2 孤儿 PVC 校正：7 个仍被引用不删、只删真空卷 `sub2api-data-ch7`；cheap-7 镜像 prune 释放约 2G
- [x] 1.3 共享 PG 回收（2026-12-24 已执行）：`platform.main.trace_events` + 12 个测试/恢复库逐库 dump+sha256+恢复演练后删除；`max_wal_size` 256MB；44 库 7100 MB→32 库 6263 MB
- [x] 1.4 登记：`product-blueprints/ops.yaml` v14 新增 `us-shared-pg-space-reclaim`，`us-cluster-object-hygiene` 挂本 change
- [x] 1.5 证据：`notes/evidence-2026-12-24.md`（含同日复核漂移：157 CronJob 全未设 historyLimit → 残余缺口另案）
- [x] 2.1 机检：`node scripts/check-product-blueprint.mjs --strict` 通过；`npx openspec validate ops-cluster-hygiene-reclaim-20261224 --strict` 通过

## 另案（不在本 change，未做）

- CronJob historyLimit 治理（us-cluster-object-hygiene A2）：157 个 CronJob 全未设 → 清理后数小时又生成 154 个 Error/Completed pod
- 两台 NotReady 节点（cheap-4 / liuliangjkiimypbdzxa）待服务商控制台开机
- 灰色大表 `fd_daas_mcp.observations`（518 MB）/ `law_bench.authoring_events`（230 MB）待判
- 真孤儿 PVC 9 个（多在失联节点）未删；cheap-8 的 postgres-data 7.1GB 未搬迁