# tenant-queue-wakeup Specification

## Purpose

共享租户配额账本的等待队列用 PostgreSQL NOTIFY 事件即时唤醒等待者并按指数退避轮询，降低数据库负载且不牺牲释放后获槽延迟与超时语义。

## ADDED Requirements

### Requirement: 配额释放经 PostgreSQL NOTIFY 唤醒等待者获槽

账本 MUST 在有等待者时以专用 LISTEN 连接订阅按 schema 派生的一致性 NOTIFY 通道；槽位释放/等待取消/过期回收提交后 MUST 经 `pg_notify` 发布事件；等待者所在副本收到通知 MUST 立即唤醒本地等待者重查准入，释放→获槽延迟显著小于退避周期；无通知（如带外删除）时退避轮询 MUST 仍推进并最终获槽，不得永久卡住。

#### Scenario: A1 释放后经 NOTIFY 唤醒较快获槽，无事件时轮询兜底不卡死

- **GIVEN** 两个账本实例共享真实 PostgreSQL schema，请求 A 在副本 2 排队并已退避
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-queue-wakeup --scenario A1`
- **THEN** 退出 0：副本 1 释放槽位后 A 经 NOTIFY 唤醒获槽（wakeups≥1、notificationsReceived≥1、延迟 <250ms、释放后仅 1–2 次重查）；无通知场景中退避轮询仍推进并获槽

### Requirement: 无事件时轮询指数退避且超时语义不变

无释放事件期间等待者轮询 MUST 从初始间隔指数退避到上限（默认 25ms→1s，`maxPollIntervalMs` 可注入），同等等待时长内查询次数 MUST 显著低于固定 25ms 轮询；到达超时 MUST 仍准时以 `TENANT_QUEUE_TIMEOUT` 拒绝、标 waiter `timed_out` 且无残留 waiter。

#### Scenario: A2 退避轮询次数显著降低且超时准时拒绝

- **GIVEN** 请求在无任何释放事件的共享账本上排队，超时设有明确上界
- **WHEN** 运行 `node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-tenant-queue-wakeup --scenario A2`
- **THEN** 退出 0：轮询次数显著低于固定 25ms 轮询（退避生效）；超时准时以 `TENANT_QUEUE_TIMEOUT` 拒绝并记录事件，无残留 waiter
