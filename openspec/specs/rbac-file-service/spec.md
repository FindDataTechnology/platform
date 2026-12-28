# rbac-file-service Specification

## Purpose

锁定文件服务 `fd-file-service`（S3 对象存储 + SQLite 元数据、无业务鉴权）的上传签名接口 RBAC 代理 enforce 契约：`rbac/services/file-service.json` 保持 enforce + 可信身份，viewer/operator/admin 核心 24 条策略模板可直接落库，`scripts/rbac-file-service-acceptance.mjs` 真起真实上游 + 独立 Facet + `rbac-proxy` 复跑 shadow → enforce → 撤销/恢复全链路，`test/rbac-file-service-enforce.test.mjs` 锁定清单、策略模板与 onboarding 检查。

## Requirements

### Requirement: file-service 清单 enforce 与核心角色策略模板
`rbac/services/file-service.json` SHALL 声明 `mode: enforce`、`rollout.stage: enforce`、`identity.require: true`、`identity.audience: file-service`、`guard.unmatched: deny`，覆盖 10 条动作并保留 `viewer/operator/admin` 核心角色与 3 个业务角色（`uploader` / `file_manager` / `maintenance_operator`）；`rbac-onboarding plan --service file-service --json` MUST 产出 viewer 5 / operator 9 / admin 10 共 24 条可直接落库的核心策略模板，且 viewer 不含 `post-files-upload-url` 写权限。

#### Scenario: A1 真实上游 shadow 轮
- **GIVEN** 真实 `fd-file-service`（8128，临时 SQLite 元数据库，本地 S3 桩仅用于建桶探活）与 `rbac-proxy`（3208）
- **WHEN** 运行 `node scripts/rbac-file-service-acceptance.mjs`（先写入团队授权与 viewer 5 / operator 9 / admin 10 共 24 条核心角色策略并以 `--mode shadow` 起代理）
- **THEN** viewer GET `/files?owner=user_a` 200 allow；viewer POST `/files/upload-url` 转发上游 200 且响应带 `x-rbac-verdict=deny`、`x-rbac-mode=shadow`，SQLite `file_assets` 真实多出 `shadow-blocked.txt`；operator POST 200 allow 落 `shadow-allowed.txt`

### Requirement: file-service 真跑验收脚本与 enforce 闭环
`scripts/rbac-file-service-acceptance.mjs` MUST 真起 `fd-file-service`（8128）+ 独立 Facet 裁决点（3172，策略面落 tide 库隔离 schema `file_service_acceptance`，结束 drop）+ `rbac-proxy`（3208），把 24 条核心策略切 enforce 并按清单重启代理，覆盖未授权写 403 `RBAC_DENIED` 且不落库、operator 写 200 落库、无 RBAC 凭证 401 `RBAC_IDENTITY_REQUIRED`、撤销读策略即拒与恢复同 ID 即放行；缺真实上游、工作树 `node_modules` 或 PostgreSQL 时 MUST 输出 `BLOCKED(needs-environment)` 并 exit 2。

#### Scenario: A2 enforce 闭环与撤销恢复
- **GIVEN** `rbac/services/file-service.json` 为 `mode/rollout.stage=enforce`、`identity.require=true`，24 条核心策略 mode 全切 enforce 并重启 `rbac-proxy`
- **WHEN** 依次跑授权读、未授权写、授权写、无凭证与撤销恢复
- **THEN** viewer GET `/files` 200 allow；viewer POST `/files/upload-url` 403 `RBAC_DENIED` 且 `file_assets` 仍 2 行无 `enforce-blocked.txt`；operator POST 200 allow 落 `enforce-allowed.txt` 后 `file_assets` 为 3 行；无 RBAC 凭证 GET 401 `RBAC_IDENTITY_REQUIRED`；撤销 `file-service-viewer-get-files` 后下一 GET 403、恢复同 ID 后下一 GET 200

### Requirement: file-service 契约测试与 onboarding 检查
`test/rbac-file-service-enforce.test.mjs` MUST 锁定 file-service 清单 enforce/10 动作/6 角色、24 条核心策略模板可通过 `validatePolicy`、验收脚本 8128/3172/3208/9010 端口与 13 项检查证据串；`rbac-onboarding check` MUST 保持 `errors=0`、`enforce` 覆盖 ≥10 且含 `file-service`。

#### Scenario: A3 契约测试与 onboarding 检查
- **GIVEN** 仓库内全部服务清单、`test/rbac-file-service-enforce.test.mjs` 与 `scripts/rbac-onboarding.mjs`
- **WHEN** 运行 `node --test test/rbac-file-service-enforce.test.mjs && node scripts/rbac-onboarding.mjs check --service file-service`
- **THEN** 契约测试 4/4 通过（含 A3：`summary.ok=true`、`errors=0`、`services>=20`、`actions>=1016`、`enforce>=10` 含 `file-service`，本机带 `--repos-root` 时 file-service `scan=10/10` 且 `warnings=0`）；单服务 check 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=10 errors=0`（带 `--repos-root /Users/chengsishi/finddata` 时 `warnings=0`、`scan=10/10 routes`）