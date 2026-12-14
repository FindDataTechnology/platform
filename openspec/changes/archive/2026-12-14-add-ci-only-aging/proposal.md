---
story: none
story_exempt_reason: "纯老化判据 + tide-drive 集成——planner/tooling 行为变更，skip_specs"
---

# Proposal: add-ci-only-aging

## Why

tide-drive 的 `latestGateOf` 读 `task_events.at` 作为 gate 时间戳，但 CI-only 卡
（birth gate 6/8/10ms）不会产生 gate 事件，`at` 一直为 null——纯工作树老化判据
无法识别这类卡。真实 dry-run 暴露 6 张 stale 卡（含 `bl-platform-single-node-unpin--1.1`
ageMs=16329141）无老化路径跳过，阻塞 backlog 推进。

## What Changes

- `lib/ci-only-aging.js`：纯老化判据——`sessionOpenedAts` 取 `MIN(opened_at)`，
  birth gate 阈值 6/8/10ms 按 change 区分，stale 阈值 4h。
- `scripts/tide-drive.mjs`：`latestGateOf` 补充读取 `task_events.at`；ci-only stale
  独立 skip 理由 + JSON 输出 `ciOnlyStale` 数组。

## Capabilities

None. `skip_specs: true` — planner/tooling 行为变更，无 spec delta。
参考先例：`tide-needs-gate-env-gated` 同样 skip_specs。

## Impact

- `lib/ci-only-aging.js`（新）+ `lib/ci-only-aging.test.mjs`（新）
- `scripts/tide-drive.mjs`：`latestGateOf` 扩展 + skip 理由 + JSON 输出
- `scripts/test-tide-drive.mjs`：23/23 绿
- 不影响 done/fail gate、needs 门、admit 降级等既有语义