---
story: none
story_exempt_reason: "一次性事故修复：CI 判官红自动立案（tide-ci-reader 自动，skip_specs）"
---

# Proposal: fix-ci-image-20261219

## Why

自动归档（tide-ci-reader）：公开仓最新快照的 `image` workflow 失败，且首轮
rerun 未能转绿。CI 是全部 tide 卡片 `ci` 判据的唯一来源——判官红而无人拥有，
所有等待 ci 的卡会无限饿死。

失败证据（自动记录）：
- workflow: `image`
- run: 50477506221
- workflow file: `.github/workflows/image-publish.yml`
- snapshot commit: `f49e3eb5408ba1c8767d29ebdc3eda49ccf773da`
- failed jobs:
  - (job list unavailable)
- filed at: 2026-12-19T11:04:20.420Z (tide-ci-reader, automatic)

## What Changes

1. 复现并定位 `image` 的失败根因（先读该 run 的 `--log-failed`，本地按同一
   命令复现；CI 与本地差异先装 CI 同版本工具）。
2. 最小改动修复；改动面限定在使该 workflow 转绿所必需的文件。
3. 不许靠改 workflow 的重试/超时参数「绕过」失败——除非证据表明失败本身就是
   超时/资源类。

## 判据

- `image` 在公开仓对含本修复的快照跑绿（verify 卡的接受证据）。
