# ability-v2-operator Specification

## Purpose
Ability 层 v2 的运维与治理面：写操作统一 RBAC 裁决、持久化授权与契约事件可观测、领域导入 pack abilityRefs 幂等回写、挂载漂移确定性巡检，以及覆盖通道/生命周期/挂载刷新的轻量 CLI。

## Requirements

### Requirement: Ability 写操作统一走 RBAC 裁决并向后兼容

Ability 的发布、通道移动、生命周期、谱系、挂载刷新、授权配置写操作 SHALL 统一调用 `decideAbilityWrite`：显式 allow 策略放行，enforce deny 返回 `403 rbac_denied`，无匹配策略回退 creators/platform/admin 组检查（否则 `403 forbidden`），策略加载失败 fail-closed 返回 `403 rbac_error`，未登录返回 `401 authentication_required`。

#### Scenario: 非 creator 用户经由显式 allow 策略写入 grants

- **WHEN** 用户组为 `reader` 但存在针对其邮箱与 `api:ability/grants-set` 的 update allow 策略
- **THEN** `PUT /api/abilities/grants` 返回 200 并持久化授权，`updatedBy` 为该用户邮箱

#### Scenario: 显式 deny 压过 creator 组且策略故障不放行

- **WHEN** creators 组用户在 `api:ability/grants-set` 命中 enforce deny 策略，或策略读取抛错
- **THEN** 前者返回 `403 rbac_denied` 并带 policyId，后者返回 `403 rbac_error`

### Requirement: 运行时授权可持久化且契约事件可观测

运行时 SHALL 按「记录/任务卡显式权限 > 持久化 grant（agent/pack）> 环境变量 > none」解析 `grantedPermissions`，记录 `grantedPermissionsSource`，并把成功与阻断都写入 `ability_contract_events`；统计 SHALL 聚合 stale 挂载、契约事件与授权数量。

#### Scenario: 持久化 grant 放行、记录级权限覆盖 grant、显式空 grant 压过环境变量

- **WHEN** ACP 或 spawn 会话声明权限 `legal:read`，分别处于无授权、持久化授予 `legal:read`、记录显式 `other:perm`、显式空 grant + env `legal:read`
- **THEN** 结果依次为不评估权限通过（source none）、通过（source grant）、`ABILITY_CONTRACT_VIOLATION`（source record）、`ABILITY_CONTRACT_VIOLATION`（source grant），且事件列表可按 ability/ok/code/mount 过滤

### Requirement: 领域导入可幂等回写 pack abilityRefs 且不写 blocked

`--write-pack-refs` SHALL 按 ready-only `packRefPlan` 合并本地 pack manifest：保留既有 ref 原顺序/range/channel 仅追加缺失 ready id；默认 dry-run 不写盘；与 `--apply` 同用才原子写回且重复运行 unchanged；blocked 项绝不写；找不到 manifest 返回 `pack_manifest_not_found`。

#### Scenario: 法律领域导入 dry-run 与本地 stub apply 幂等写回

- **WHEN** 导入含 ready 与 blocked ability 的声明并提供含对应 `manifest.id` 的 `manifest.json`
- **THEN** dry-run 报 `would_update` 且文件不变；apply 仅追加 ready ref 并保留既有 binding；第二次 unchanged；blocked 不在 abilityRefs 中

### Requirement: 挂载漂移确定性巡检默认零写入

`scripts/ability-mount-patrol.mjs` SHALL 无 LLM/网络运行，默认 dry-run 报告 stale 与将变化挂载且不修改数据库；`--apply` 刷新挂载并写 mount event；`--fail-on-anomaly` 在存在 stale/retained/失败时退出 2。

#### Scenario: dry-run 保持旧快照，apply 后 stale 清零

- **WHEN** 已记录挂载指向 ability 1.0.0 而 stable 已前移到 1.1.0
- **THEN** dry-run 报告 staleBefore=1、staleAfter=1 且挂载仍为 1.0.0；`--apply` 后 staleAfter=0 且挂载变为 1.1.0

### Requirement: 轻量 Ability CLI 覆盖通道、生命周期与挂载刷新

`facet ability` CLI SHALL 在 validate/publish/list/show 之外支持 `channel`、`lifecycle`、`mount list|refresh`：复用 store 语义、输出单行 JSON、错误结构化、mount refresh 有失败时非零退出。

#### Scenario: CLI 回滚 stable 并刷新挂载

- **WHEN** 发布 1.0.0 与 1.1.0 并挂载后，用 CLI 将 stable 回到 1.0.0
- **THEN** `mount list` 标出 stale；`mount refresh --dry-run` 不写库；`mount refresh` 后 stale 清零；`lifecycle` 可追加 deprecate 关系与 replacedBy
