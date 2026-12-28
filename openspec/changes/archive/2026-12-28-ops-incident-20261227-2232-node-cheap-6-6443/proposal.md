---
story: none
story_exempt_reason: "自动事故卡：集群外探针 ops-external-probe 发现控制面/公网入口故障自动落盘（us-external-probe-operator-card）"
---

# Proposal: ops-incident-20261227-2232-node-cheap-6-6443

## Why

集群外探针检测到故障（key=6c021610718b，severity=critical）：

- cheap-6:6443 不可达 ×364 轮
- cheap-6:2379 不可达 ×364 轮
- 5xx 域数=3

故障不依赖 k8s 控制面即可被发现；本 change 是给运维岗的可执行卡，不是自动修复。

## What Changes

1. 运维岗按 `notes/probe-20261227-2232.md` 的证据接手排查与处置。
2. 处置完成后写 `notes/op-20261227-2232.md`，记录根因、操作与验证。

## 判据

- `notes/op-*.md` 存在且包含真实处置证据与恢复确认。
- 不自动重启/不改并发/不绕过 gate；所有动作按运维 playbook 留痕。
