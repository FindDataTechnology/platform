---
story: none
story_exempt_reason: "gate 判据执行环境的方言缺陷——机制面"
---

# Proposal: gate-command-shell-dialect

## Why（F6）

pack-dashboard-lint-fix 卡的判据 `! grep -q ...` 在 gate 里判不了（sh -c 不认 bash 的 `!`
前缀）→ 卡 blocked，而实际交付已满足全部判据。gate 探针的 shell 方言未钉死。

## What Changes

command-succeeds 执行环境钉死为 bash -c（或判据 writer 侧禁止 `!` 前缀并在 tasks.yaml
校验期拒绝）。错误形态该是「显式 unknown（方言不支持）」而非 fail/blocked 混同。

## 判据

- `!`-前缀命令 → 显式 unknown + 提示改写
- 与 pack-dashboard-lint-fix 卡同形命令（node -e 等价物）→ 正常判 pass
