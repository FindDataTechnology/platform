---
stories: [us-unified-capability-gateway]
lane: deep
---

# Proposal: registry-retirement-closeout — 旧 fd-mcp-registry 整栈下线与退役台账 v2 收口

## Stories

- us-unified-capability-gateway

## Why

用户 2026-12-24 裁决：**「旧 registry 现在就下线」「全部处理」「我们要有自己的统一平台管 MCP、skills
与契约，必须兼容 Logto 鉴权」**。三件事撞在一起：

- fd-mcp-registry 是四 pod K8s 栈（registry / auth-server / mcpgw / mongodb）+ MongoDB + 人类控制台，
  用户本地起不了，和我们「一个 PG 实例 + role/database/schema 逻辑隔离」的原则相反；
  生产又是单点（`replicas=1`、`Recreate`、钉在控制面节点），2026-12-19 整机离线 37.7h 全栈消失，
  2026-12-24 当天实测被连续 Evicted 两次（exit 137）。
- 自有网关 `fd-mcp-gateway`（单 Node 进程 + 单 PG 库，管 mcp / skills / contracts / bundles，
  Logto 兼容鉴权：JWKS 验签 + scope）已在 `fd-prod` 就绪，`/health` 报
  `{"ok":true,"servers":36,"skills":110,"contracts":0,"bundles":9,"version":"0.1.0"}`，
  公网 6/6 探针 200，旧 mongo 数据已迁入网关 PG。
- 前序 change `2026-12-13-registry-retirement-recon` 只立了六面台账契约与 D6 逐面 7 天观察窗闸门，
  没有「整栈 decommission」路径；schema v1 无法表达「六面随宿主一起下线」。

## What Changes

- **台账 schema v2**（`docs/registry-retirement-ledger.md`）：六面 `decommissioned`；新增顶层
  `decommission` 块（status/decided_at/summary/successor/evidence）与 `base_teardown.evidence`；
  每面 `gates_waived` 写明未兑现闸门；事实 F1–F9 于 2026-12-24 复测（旧 F1–F11 移入 §9 历史快照）。
- **机检 v2**（`scripts/check-registry-retirement.mjs`）：`decommissioned` 面要求
  `consumers_cleared` / `data_export` / `rollback` / `capability_probe` 四闸为真，其余为假必须给
  `gates_waived` 理由；`decommission.status=completed` 必须带齐 6 个证据键
  （cutover_probe / consumers_scan / mongo_export / mongo_sha256 / restore_drill / rollback_anchor）。
  `test/registry-retirement.test.mjs` 25 pass；`node scripts/check-registry-retirement.mjs` rc=0，
  末行自报 `6 faces, 20 routes, 9 facts`。
- **证据档案**：`docs/registry-retirement-evidence-2026-12-24.md`（F1–F9 取证命令与读数 + F8 回滚锚）。
- **整栈下线**（gitops 提交 `9b150456`）：`mcp-registry` 四部署 `replicas: 0`、
  `mongodb-backup` CronJob `suspend: true`；Argo app `mcp-registry` `Synced`；ns 内 pods=0。
- **消费方切换与数据保全**：见下方「证据摘要」。

## 证据摘要（2026-12-24 实测）

- **切流**：边缘全路径切新网关（边缘机 `mcp-gateway.caddy`，gitops 提交 `44b4d8e3`）；
  `wanxing-fleet.registry_url` → `https://mcp.finddatatech.cloud`；`fd-wire-env` / `fd-lex-env`
  旧 mongo 配置清空；`line-token-keys` 复制到 `fd-prod`；`line-token-tracks-reader` CronJob
  改 `--signing-secret-namespace fd-prod`（提交 `f9158e93`）。公网探针 6/6 200：
  `/healthz`、`/api/agents?limit=1`、`/api/servers?limit=1`、`/api/virtual-servers`、
  `/api/skills?limit=1`、`/fd-info/.well-known/line-manifest.json`；
  `POST /virtual/lex-legal/mcp` tools/list 200 带 tools。
- **消费方扫描**：`fd-prod` deploy/sts/ds/cronjob/configmap/secret 全文扫描旧端点
  （`100.64.0.13:18080` / `mcp-registry.svc` / `namespace: mcp-registry`）→ 活引用 0；
  命中 2 条均为 ConfigMap 脚本文本，不是活路由；27 个对象引用 `https://mcp.finddatatech.cloud`。
- **数据保全**：旧 mongo 导出 `mcp_registry-2026-12-24.archive.gz`（96 MB gzip，30 集合，
  sha256 `b805717abd01042fab775f572c9c7e28f5baa23de2d4efcf5c1cebf32de6d2d6`）；
  restore 演练 `mcp_registry_restore_drill` → 2,312,451 docs / 0 failed / 30 集合，演练后 drop。
- **回滚锚**：旧镜像 tag（registry `sha-e57b76e`、auth-server `sha-aa13bde`、mcpgw `1.32.0`、
  mongo `8.2`）、gitops 下线 commit `9b150456`、边缘备份 `mcp-gateway.caddy.bak-cut-*`、F5 dump。
- **回滚窗内保留不删**：`mcp-registry` namespace 对象、`mcp-registry-env*` secret、`mongo-dump`
  PVC（2Gi）、mongo hostPath。

## Non-goals / 已知缺口（不假装已解决）

- `quota_mgmt` 的执行面（auth-server `/validate` inline quota gate）**未迁移**；
  `egress_auth` 的两口径冲突（20 vs 16278）**未定案**——按台账 §6 记为已知缺口。
- 回滚窗内不删 ns / secret / PVC / hostPath；拆底座另案。
- 不改 `fd-mcp-gateway` 本体代码（网关侧契约在 fd-mcp-gateway 仓
  `openspec/changes/2026-12-24-local-first-mcp-gateway`）；不改 facet 侧接线（本仓 change
  `facet-gateway-catalog`）。
- 不做 D6 逐面 7 天零流量观察窗（被用户 2026-12-24 整栈下线裁决取代）。

## Capabilities

### New Capabilities

（无 —— 沿用 `registry-retirement`。）

### Modified Capabilities

- `registry-retirement`：新增整栈 decommission 收口语义（`decommissioned` 状态、`gates_waived`、
  decommission 证据键、base_teardown 证据与保留边界），见 `specs/registry-retirement/spec.md`。

## Impact

- 文档/脚本：`docs/registry-retirement-ledger.md`（v2）、`docs/registry-retirement-evidence-2026-12-24.md`、
  `scripts/check-registry-retirement.mjs`、`test/registry-retirement.test.mjs`。
- 集群：`mcp-registry` ns 四部署 0 副本 + 备份 CronJob 暂停；`fd-prod/fd-mcp-gateway` 接流；
  公网探针 6/6 200；旧端点活引用 0。
- 回滚：见 F8 回滚锚（镜像 tag / gitops commit / 边缘备份 / mongo dump）。
- 公开快照：`docs/registry-retirement-evidence-2026-12-24.md` 含内部节点名与 tailnet IP，
  加入 `scripts/make-public-snapshot.mjs` 的 EXCLUDE_PATHS（与 `registry-retirement-ledger.md` 同类）。