---
stories: [us-cluster-object-hygiene, us-shared-pg-space-reclaim]
lane: fix
---

# Proposal: ops-cluster-hygiene-reclaim-20261224 — 集群对象卫生一次清 + 共享 PostgreSQL 陈数据回收

## Stories

- us-cluster-object-hygiene
- us-shared-pg-space-reclaim

## Why

2026-12-24 在排查「十几台机器为什么不够用 / pod 起不来」时实测到两类卫生欠账（补立案：动作当日已执行，
证据全在 `notes/evidence-2026-12-24.md`）：

- **对象堆积**：集群 pod 对象 ~1900（多数是 `ContainerStatusUnknown` 的尸体，含 kube-system
  coredns-recovery 残留）+ Job 对象 1275；三台节点上挂着 Terminating>2min 的 pod 删不掉；
  22 个 Pending pod 钉在两台 NotReady 节点的 local-path 卷上。容量并不缺，是卫生欠账。
- **共享 PostgreSQL 陈数据**：`ns postgres / postgres-0` 44 库 7100 MB，`platform.main.trace_events`
  728 MB（1,558,154 行，冻结 2.5 个月，无读方无 pruner）+ 12 个测试/恢复库；
  `max_wal_size=1GB` 对 30G 盘过大。

## What Changes

- **集群对象清理**：删 1793 个终态/卡死 pod 对象 + 41 个 Failed/Succeeded/CronJob-pending +
  强制删 54 个挂在失联节点上 Terminating>2min 的 pod；删 1115 个终态 Job 对象（每个 CronJob 留最新 1 个）。
  pod 对象 1900→155、Job 1275→177（清理当刻读数）；节点 `liuliangth1zdmvyyvr0` 恢复
  （机器重启后 k3s-agent disabled → start + enable 恢复 Ready，两个被拖下线的服务重新 Running）。
- **孤儿卷校正**：上一轮说的「16 个孤儿 PVC」逐条反查 CronJob/Job/Deployment 引用后，7 个仍被引用
  （chatwoot-storage、facet-backup-v2、fd-zhengxin-data、lex-esign-files、platform-state-dump、
  sub2api-data-rescue、mcp-registry/mongo-dump）不删；只删真空卷 `sub2api-data-ch7`（0 文件）。
- **镜像 prune**：cheap-7 释放约 2G（82%→77%）；cheap-5/cheap-8 无回收。
- **共享 PG 回收**：
  - 删 `platform.main.trace_events`：先 `pg_dump -Fc`（68,265,399 B）+ sha256，restore 演练
    （1,558,154 行 / 729 MB / max(ts) 一致）后 DROP；
  - 删 12 个测试/恢复库：vscript、verify_full、verify_rt、gov_probe、repro_dz2/3/4/5、
    erp_test_a、erp_test_b、law_bench_restore、debug_dz_1795378777；逐库 dump + sha 核对后
    `DROP DATABASE … WITH (FORCE)`；**未删** `erp_demo`（在每日备份清单）、`appdb`（readiness 探针用）；
  - `max_wal_size` 1GB→256MB（ALTER SYSTEM 写 postgresql.auto.conf + reload）。
  - 结果：44 库 7100 MB → 32 库 6263 MB；platform 2705→1977 MB。
- 登记：`product-blueprints/ops.yaml` v14 新增 `us-shared-pg-space-reclaim`，并给
  `us-cluster-object-hygiene` 挂本 change（双侧登记）。

## 未做的（残余缺口，不假装已解决）

- **CronJob historyLimit**：157 个 CronJob 全都没设 `historyLimit` → 清理后数小时内又生成
  106 Error + 48 Completed pod（复核时总 pod 299）。这是 `us-cluster-object-hygiene` A2 的判据，
  本次只是止血，根因（逐 CronJob 设 historyLimit ≤ 3）另案。
- **两台 NotReady 节点**：cheap-4、liuliangjkiimypbdzxa（tailscale offline）需服务商控制台开机；
  22 个 Pending pod 钉在其 local-path 卷上，未为解卡删 PVC。
- 两个灰色大表未动：`fd_daas_mcp.observations` 518 MB（数据止于 2026-11-27）、
  `law_bench.authoring_events` 230 MB（活服务）；
- 真孤儿 PVC 9 个（多在失联节点）未删；cheap-8 的 7.1GB postgres-data 未搬迁（无节点容得下）。

## Non-goals

- 不改任何应用代码 / 部署清单（纯运维清理 + 蓝图/change 登记）。
- 不删回滚窗内的 mcp-registry 对象（另见 registry-retirement-closeout）。
- 不代替 CronJob historyLimit 治理 change。

## Impact

- 集群：pod / Job 对象大幅下降；一台失联节点恢复；共享 PG 删除 13 个对象（1 表 + 12 库）前均有
  dump + sha256 + 恢复演练，备份落本机 `pg-reclaim-2026-12-24/`（README + manifest.sha256）。
- 文档：`product-blueprints/ops.yaml` v14；本 change 的 notes/evidence-2026-12-24.md。