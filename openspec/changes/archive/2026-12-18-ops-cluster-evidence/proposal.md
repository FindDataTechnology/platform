# ops 集群证据：判活集群实况

## Why

ops 蓝图的判据全部锚在集群实况（磁盘压力、内存比、OOM、上游数），本地文件探针
只能判「脚本在不在」。本 change 用 `scripts/probe-ops-cluster.mjs` 真跑 kubectl，
把 4 个场景变成可机检的集群断言。

## What Changes

1. `scripts/probe-ops-cluster.mjs`：6 个场景的集群探针（kubectl + Caddyfile + runbook）。
2. 4 场景纳入声明：磁盘压力全 False / 内存请求比 ≤100% / OOM 24h 为 0 / 边缘上游 ≥2。
3. 2 条如实红**不**纳入（真缺口）：14 个 deploy 仍单点钉死、无恢复演练记录。

## Impact

- 判据：`node scripts/probe-ops-cluster.mjs --story <id> --scenario <id>`
- 实测 2026-12-18：4 pass / 2 fail（如实红）
