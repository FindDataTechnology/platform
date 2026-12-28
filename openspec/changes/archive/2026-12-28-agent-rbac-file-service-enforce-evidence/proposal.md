---
lane: fix
stories:
  - us-rbac-file-service-enforce
---

# Change: agent-rbac-file-service-enforce-evidence

## Why

`us-rbac-file-service-enforce` 的实现与可复跑验收已在上一批工作包（`sprint-20261228-122956` pkt-015，提交 `35cf120a42`）落地：`rbac/services/file-service.json` 为 `mode=enforce` / `rollout.stage=enforce` / `identity.require=true` / `guard.unmatched=deny`（10 动作、6 角色），`scripts/rbac-file-service-acceptance.mjs` 真起真实 fd-file-service（8128，临时 SQLite + 本地 S3 桩仅建桶探活）+ 独立 Facet 裁决点（3172）+ rbac-proxy（3208），自动落库 viewer 5 / operator 9 / admin 10 共 24 条核心角色策略并走 shadow → enforce；`test/rbac-file-service-enforce.test.mjs` 锁定清单、24 条策略模板与验收脚本检查项。

但该批次只落地了实现与测试，蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 的实时缺口扫描因此仍把 `us-rbac-file-service-enforce` 列为 story gap，声明覆盖与执行证据链无法闭合。

本 change 只补故事证据载体（change + `acceptance.yaml` + 规格增量 + `links.changes` 登记），复跑既有真实验收与契约测试确认行为未漂移，不改变已经生效的 RBAC 运行时行为，也不把故事状态手改为 verified。

## Stories

- `us-rbac-file-service-enforce` — 文件服务 fd-file-service 上传签名接口复用 RBAC 代理切 enforce，验证只读 allow、未授权上传 403 且不落库、授权上传 200 落库。

## What Changes

- 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-file-service-enforce` 故事上登记 `links.changes: [agent-rbac-file-service-enforce-evidence]`（`status: ready` 保持不变），并追加蓝图 history v47。
- 新增 `acceptance.yaml`，用 `command-succeeds` 绑定 `node --test test/rbac-file-service-enforce.test.mjs`（A1/A2）与 `node --test test/rbac-file-service-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service file-service`（A3），声明覆盖 `us-rbac-file-service-enforce.A1/A2/A3`。
- 新增 `specs/rbac-file-service/spec.md` 规格增量并同步 `openspec/specs/rbac-file-service/spec.md`，锁住 10 动作 / 6 角色、viewer 5 / operator 9 / admin 10 共 24 条核心策略模板、真实上游验收脚本的 13 项检查与 `BLOCKED(needs-environment)` 边界。
- `docs/rbac-service-onboarding.md` §6.9 补充故事证据载体说明；复跑 `node scripts/rbac-file-service-acceptance.mjs` 输出 `FILE_SERVICE_ENFORCE_ACCEPTANCE 13/13 passed`。

## 判据口径

- `node scripts/rbac-file-service-acceptance.mjs` → `FILE_SERVICE_ENFORCE_ACCEPTANCE 13/13 passed`（本机真起 fd-file-service 8128 + 本地 S3 桩 9010 + Facet 3172 + rbac-proxy 3208，临时 SQLite 自动建表，在 tide 库隔离 schema `file_service_acceptance` 落团队授权 + 24 条核心策略并走 shadow → enforce，结束自动 drop schema）。
- `node --test test/rbac-file-service-enforce.test.mjs` → `tests 4 / pass 4 / fail 0`。
- `node scripts/rbac-onboarding.mjs check --service file-service --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=10 errors=0 warnings=0`（`file-service [external/enforce] roles=6 scan=10/10 routes`）；全量 check `services=22 actions=2177 errors=0 warnings=2`（两条 warn 为无关的 facet-host 内部扫描提示与 zhiyantai 扫描仓缺失），`enforce` 覆盖 22/22 含 `file-service`。

## Non-goals

- 不改 `rbac/services/file-service.json`、`scripts/rbac-proxy.mjs`、`scripts/rbac-file-service-acceptance.mjs`、`test/rbac-file-service-enforce.test.mjs` 或上游 `fd-file-service` 的运行时行为；
- 不改动已归档历史 change，不在本轮重新发布生产；
- 不把蓝图故事状态改成 verified（由 Tide gate/verdict 按证据判定）。

## Impact

- 规格/文档：`openspec/changes/agent-rbac-file-service-enforce-evidence/*`、`openspec/specs/rbac-file-service/spec.md`、`product-blueprints/agent-rbac.yaml`（links + history v47）、`docs/rbac-service-onboarding.md`（§6.9 故事证据载体说明）。