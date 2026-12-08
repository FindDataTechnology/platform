# Proposal

## Why

undeploy 只做 drain + forget，磁盘上的 home 永不删除也从不测量（`reclaim-orphaned-agent-homes` 的根因核对已证实）。长期服务的 runner 上每个曾部署过的 agent 留一份永久 home；`storage_sample` 只遍历被服务的分组，这部分占用对运维完全不可见。本 delta 把它接进既有测量与回收通道。

## What Changes

- `agent-runner/orphan-homes.js`：纯函数列量孤儿 home（homeRoot 与 ws/ 两处，served/retained 白名单保护）。
- `#emitStorageSample` 同节拍 emit `orphan_home`（key/bytes/age_days）。
- `config.orphanHomeRetainDays`（默认 0 = 只测量）；>0 时日节拍二次确认服务集后 `rmSync` 超龄孤儿，emit `orphan_home_reclaimed` 审计。
- fd-wanxing observer 的 `EVENT_KINDS` 收两种 kind（raw 事件可查）。

## Capabilities

`agent-residency`（新增要求：孤儿 home 先量化、回收过保留期）。