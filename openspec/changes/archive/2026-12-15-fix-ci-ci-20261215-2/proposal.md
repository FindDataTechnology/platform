---
story: none
story_exempt_reason: "CI 判官修复——机制面，skip_specs"
---

# Proposal: fix-ci-ci-20261215-2

## Why

自动归档（tide-ci-reader）：公开仓最新快照的 `CI` workflow 失败，且首轮
rerun 未能转绿。CI 是全部 tide 卡片 `ci` 判据的唯一来源——判官红而无人拥有，
所有等待 ci 的卡会无限饿死。

失败证据（自动记录）：
- workflow: `CI`
- run: 49444331148
- workflow file: `.github/workflows/ci.yml`
- snapshot commit: `a2bcf1368e24b7e85f546e47cd8dc884870806fe`
- failed jobs:
  - (job list unavailable)
- filed at: 2026-12-15T02:33:48.922Z (tide-ci-reader, automatic)

## What Changes

1. 复现并定位 `CI` 的失败根因（先读该 run 的 `--log-failed`，本地按同一
   命令复现；CI 与本地差异先装 CI 同版本工具）。
2. 最小改动修复；改动面限定在使该 workflow 转绿所必需的文件。
3. 不许靠改 workflow 的重试/超时参数「绕过」失败——除非证据表明失败本身就是
   超时/资源类。

## 判据

- `CI` 在公开仓对含本修复的快照跑绿（verify 卡的接受证据）。
