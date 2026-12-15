---
stories: [us-tide-reader-judges-what-matters, us-tide-ci-verdict-per-delivery]
---

# Proposal: fix-ci-ci-20261214

## Why

自动归档（tide-ci-reader）：公开仓最新快照的 `CI` workflow 失败，且首轮
rerun 未能转绿。CI 是全部 tide 卡片 `ci` 判据的唯一来源——判官红而无人拥有，
所有等待 ci 的卡会无限饿死。

失败证据（自动记录）：
- workflow: `CI`
- run: 49299156471
- workflow file: `.github/workflows/ci.yml`
- snapshot commit: `07e934d944e9a26d696f66043d8a0eae75c7f8c1`
- failed jobs:
  - (job list unavailable)
- filed at: 2026-12-14T14:05:54.767Z (tide-ci-reader, automatic)

## What Changes

1. 复现并定位 `CI` 的失败根因（先读该 run 的 `--log-failed`，本地按同一
   命令复现；CI 与本地差异先装 CI 同版本工具）。
2. 最小改动修复；改动面限定在使该 workflow 转绿所必需的文件。
3. 不许靠改 workflow 的重试/超时参数「绕过」失败——除非证据表明失败本身就是
   超时/资源类。

## 判据

- `CI` 在公开仓对含本修复的快照跑绿（verify 卡的接受证据）。
