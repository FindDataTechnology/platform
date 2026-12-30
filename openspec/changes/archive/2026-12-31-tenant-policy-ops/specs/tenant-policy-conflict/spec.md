# tenant-policy-conflict Specification

## Purpose
租户配额策略的跨副本冲突以 POLICY_CONFLICT 显式拒绝并可机读，冲突有台账，运维可用 `facet fleet tenant-quota` 查看与覆盖。

## ADDED Requirements

### Requirement: 租户配额策略有管理入口：快照、声明、冲突拒绝与 force 覆盖

运维 MUST 能用 `facet fleet tenant-quota`（连接串/schema 与 runner 一致）查看共享配额账本快照（租户策略、冲突、统计）并声明/覆盖租户策略；声明 MUST 幂等；冲突声明 MUST 以结构化 `POLICY_CONFLICT` 拒绝、退出码 3、且 MUST NOT 改写账本；`--force` MUST 覆盖并回报 previous 策略；缺 URL 或缺 `--max-concurrent` MUST 以用法错误退出 2。

#### Scenario: A1 快照/幂等/冲突退出 3/force 回报 previous

- **GIVEN** 一个可写的共享配额 schema
- **WHEN** 运行 A1 探针（`node scripts/test-wanxing-runtime-stories.mjs --story `us-wxr-tenant-policy-ops` --scenario A1`）
- **THEN** 退出 0：快照与幂等声明成功；冲突声明退出 3 且 stderr 为结构化 POLICY_CONFLICT（existing/requested/conflictId）；快照可见冲突且策略未变；`--force` 退出 0 并回报 previous；用法错误退出 2

### Requirement: 退出码在真实 CLI 进程边界上不丢失

`facet fleet tenant-quota` 的退出码 MUST 在真实进程（argv 解析 → 分发 → 退出）上原样成立：声明 0、冲突 3、缺 URL 的用法错误 2、`--force` 0；冲突的 `error.code` MUST 可机读。

#### Scenario: A2 真实进程退出码 0/3/2/0

- **GIVEN** 运维在真实终端执行 `facet fleet tenant-quota`
- **WHEN** 运行 A2 探针（`node scripts/test-wanxing-runtime-stories.mjs --story `us-wxr-tenant-policy-ops` --scenario A2`）
- **THEN** 退出 0：四次调用的进程退出码依次 0/3/2/0，冲突 `error.code=POLICY_CONFLICT`，覆盖后快照读到新配额
