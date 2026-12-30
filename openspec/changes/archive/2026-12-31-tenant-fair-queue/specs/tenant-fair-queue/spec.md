# Delta for tenant-fair-queue

## Purpose

锁定 `wanxing-runtime` 故事 `us-wxr-tenant-fairness` 的租户公平准入契约：`agent-runner` 的容量槽位按租户配额与权重派发，单租户打满配额只排队不饿死其他租户，超配额有结构化原因，非法声明显式拒绝。

## ADDED Requirements

### Requirement: 租户配额与加权公平队列，单租户打满不阻塞其他租户

`ChildManager` 的槽位准入 SHALL 按部署声明的租户配额（`metadata.tenant_quota.max_concurrent`）与权重（`weight`，默认 1）派发：租户 active 槽位达到配额时该租户的新请求 MUST 排队等待并发出带 `tenant`/`quota`/`active`/`weight`/`reason`/`code` 的 `tenant_quota_exceeded` 结构化事件，MUST NOT 绕过配额、MUST NOT 驱逐或抢占任何忙碌 child；其他配额未满且有空闲容量的租户 MUST 能立即获得槽位；槽位释放后 SHALL 按平滑加权轮转（SWRR）跨租户派发，配额已满租户不累积 credit。

#### Scenario: A1 租户 A 满配额排队，B/C 正常获槽并完成
- **GIVEN** 部署声明了租户配额（A 的 `max_concurrent` 打满）与 B/C 两个未满租户
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-fairness --scenario A1`
- **THEN** 退出 0：A 的请求进入租户队列并产生结构化事件，B/C 立即获得槽位并完成

#### Scenario: A2 部署声明的 tenant_quota 生效、非法声明结构化拒绝
- **GIVEN** 一个带合法 `tenant_quota` 的部署声明与一个非法声明
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-fairness --scenario A2`
- **THEN** 退出 0：合法声明的配额被强制执行；非法声明以 `TENANT_QUOTA_INVALID` 拒绝并记录事件

### Requirement: 未声明配额的旧部署保持兼容

未声明 `metadata.tenant_quota` 的部署 MUST 保持无限配额、权重 1 的旧行为；`tenant` 解析顺序 SHALL 为 `metadata.tenant` → `deployer_email` → `default`；`close()` SHALL 以 `TENANT_QUEUE_CLOSED` 拒绝排队中的请求。

#### Scenario: 声明解析与关闭语义
- **WHEN** 运行 `node --test agent-runner/test/tenant-fairness.test.mjs`
- **THEN** 8/8 通过（含声明解析、超配额事件、SWRR、close 拒绝）
