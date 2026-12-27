---
lane: fix
stories:
  - us-single-point-freedom
---

# Change: ops-single-point-freedom-evidence

## Why

`us-single-point-freedom` 的部署侧修复已经落地在兄弟部署仓（2026-12-26 `platform-single-node-unpin`：`platform.yaml` 的 `nodeSelector` 从 `kubernetes.io/hostname: <单节点>` 改为 `fd-role: platform-host`，两台带标签节点可调度，公网 `/api/config` 200；执行记录见归档 change 的 `notes/2026-12-26-executed.md`），但本仓蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 仍把它列为 story gap；原 ops 故事探针把 A1/A2 写成「全 prod 清单 hostname 钉死数 ≤5 / =0」，既不是 platform 专属判据，部署仓不在时还会空集合放绿（假绿）。

本 change 只补故事证据载体与可复跑判据，不改已经生效的部署仓清单，不改既有故事正文与 ready 状态（不把故事标成 verified）。

## Stories

- `us-single-point-freedom` — platform 部署不再钉死单一 hostname，任一节点出局可调度到其他节点，公网 `/api/config` 保持 200。

## What Changes

- 在 `product-blueprints/ops.yaml` 的 `us-single-point-freedom` 故事上登记 `links.changes: [ops-single-point-freedom-evidence]` 并追加蓝图 history v18（不改故事正文与 ready 状态）。
- 新增纯逻辑模块 `lib/platform-unpin.js`：解析未注释的 `nodeSelector`，拒绝 `kubernetes.io/hostname` 单值钉死；按 selector 标签统计打标签节点与可调度 Ready 节点，校验 platform pod 在匹配节点 Running、原节点出局后仍有可接管节点、公网 HTTP 200。
- 新增 `scripts/check-platform-unpin.mjs`：离线 fixture 模式与只读 `--live` 模式（kubectl deploy/nodes/pods + curl `/api/config`，缺 kubectl/清单时判不出并返回 2/1，不放绿）。
- 修正 `scripts/test-ops-stories.mjs` 的 `us-single-point-freedom.A1/A2`：绑定部署仓 `all-services/prod/platform.yaml`（可用 `FD_INFRA_DEPLOY_DIR` 覆盖，部署仓缺失直接判红），A1 追加真实活体探针与夹具测试。
- 修正 `scripts/probe-ops-cluster.mjs`：A2 从「全 deploy 钉死数」收窄为 `platform` deploy 的 `nodeSelector`；新增 A1 活体判据（selector 可调度节点 ≥2、pod Running、可接管节点、`/api/config` 200）。
- 新增 `scripts/test-platform-unpin.mjs` 夹具测试（钉死红 / 标签选择器绿 / cordon 或 disk-pressure taint 后迁移绿 / 单节点红 / Pending 红 / 非 200 红）。
- 新增 `specs/ops-single-point-freedom-evidence/spec.md` 锁住判据口径与探针真实执行要求。

## Non-goals

- 不改兄弟部署仓的 `all-services/prod/platform.yaml` / Caddy 配置（2026-12-26 已改并生效）；
- 不执行会扰动生产的 taint/cordon 破坏性演练（活体探针只读；实际 DiskPressure 迁移记录在 2026-12-26 归档备注）；
- 不改 `product-blueprints/ops.yaml` 的故事正文与 ready 状态。

## Impact

- 文档：`product-blueprints/ops.yaml`（仅 links.changes + history v18）、`openspec/changes/ops-single-point-freedom-evidence/*`。
- 代码/测试：`lib/platform-unpin.js`、`scripts/check-platform-unpin.mjs`、`scripts/test-platform-unpin.mjs`、`scripts/test-ops-stories.mjs`、`scripts/probe-ops-cluster.mjs`。
- 依赖：A2 静态判据需要兄弟部署仓检出（默认 `../fd-infra-deploy`，或用 `FD_INFRA_DEPLOY_DIR` 指定）；A1 活体判据需要可读集群的 kubectl context 与公网 `/api/config` 可达，缺失时探针报红（判不出）。