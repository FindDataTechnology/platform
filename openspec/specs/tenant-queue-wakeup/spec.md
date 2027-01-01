# tenant-queue-wakeup Specification

## Purpose
共享租户配额账本的等待队列用 PostgreSQL NOTIFY 事件即时唤醒等待者并按指数退避轮询，降低数据库负载且不牺牲释放后获槽延迟与超时语义。

## Requirements

### Requirement: 配额释放经 PostgreSQL NOTIFY 唤醒等待者获槽

账本 MUST 在有等待者时以专用 LISTEN 连接订阅按 schema 派生的一致性 NOTIFY 通道；槽位释放/等待取消/过期回收提交后 MUST 经 `pg_notify` 发布事件（载荷含租户作用域）；等待者所在副本收到通知 MUST 立即唤醒本地**同租户**等待者重查准入，释放→获槽延迟显著小于退避周期；无通知（如带外删除）时退避轮询 MUST 仍推进并最终获槽，不得永久卡住。

#### Scenario: A1 释放后经 NOTIFY 唤醒较快获槽，无事件时轮询兜底不卡死

- **GIVEN** 该场景的前提见故事 `us-wxr-tenant-queue-wakeup`
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story `us-wxr-tenant-queue-wakeup` --scenario A1`
- **THEN** 退出 0（探针真跑通过）

### Requirement: 无事件时轮询指数退避且超时语义不变

无释放事件期间等待者轮询 MUST 从初始间隔指数退避到上限（默认 25ms→1s，`maxPollIntervalMs` 可注入），同等等待时长内查询次数 MUST 显著低于固定 25ms 轮询；到达超时 MUST 仍准时以 `TENANT_QUEUE_TIMEOUT` 拒绝、标 waiter `timed_out` 且无残留 waiter。

#### Scenario: A2 退避轮询次数显著降低且超时准时拒绝

- **GIVEN** 请求在无任何释放事件的共享账本上排队，超时设有明确上界
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-queue-wakeup --scenario A2`
- **THEN** 退出 0：轮询次数显著低于固定 25ms 轮询（退避生效）；超时准时以 `TENANT_QUEUE_TIMEOUT` 拒绝并记录事件，无残留 waiter

### Requirement: 唤醒按租户作用域，无本地等待者的通知不计为唤醒

收到 NOTIFY 时账本 MUST 按 `payload.tenant` 只唤醒本进程该租户的等待者；该租户没有本地等待者时 MUST 计入 `wakeupsSkippedOtherTenant` 且 MUST NOT 推进任何等待者的「在途重检」epoch；`payload` 缺 tenant（旧发送方/解析失败）MUST 退化为广播并推进全局 epoch。

#### Scenario: A1 释放只唤醒同租户等待者，其他租户的通知计入 skipped

- **GIVEN** 同进程 A/B 两个租户各有等待者，C 租户无本地等待者
- **WHEN** 运行 A1 探针（`node scripts/test-wanxing-runtime-stories.mjs --story `us-wxr-tenant-wakeup-scope` --scenario A1`）
- **THEN** 退出 0：A 的释放只引发 A 的重检；C 的通知计入 `wakeupsSkippedOtherTenant` 且不引发任何重检（pool 级 waiter 探针计数为证）

### Requirement: 等待者轮询上限可经环境配置

`AGENT_RUNNER_TENANT_QUEUE_MAX_POLL_MS` MUST 作为等待者指数退避的上限生效（>0 才生效），账本 `stats()` MUST 报告实际使用的 `maxPollIntervalMs`；未设/空/0/非法值 MUST 回落到文档化的 1000ms 默认，且不影响释放事件触发的即时唤醒。

#### Scenario: A2 env 上限进入账本，未设/非法回落默认

- **GIVEN** `AGENT_RUNNER_TENANT_QUEUE_MAX_POLL_MS=250`
- **WHEN** 运行 A2 探针（`node scripts/test-wanxing-runtime-stories.mjs --story `us-wxr-tenant-wakeup-scope` --scenario A2`）
- **THEN** 退出 0：`loadConfig` 读到 250、账本 `stats().maxPollIntervalMs=250`；空/0/非法值回落 1000ms
