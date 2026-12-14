---
story: none
story_exempt_reason: "快照 31 shard2 真回归（6c2604503 只补了自己的断言）——测试联动缺失"
---
# Proposal: harness-limit-test-followup

## Why（b7 定性，快照 31 shard2 红）

harnessLimitFor 现在返回 {perHarness, total, perHarnessPerHour}，但 facet/cli/harness-config.test.mjs:85
的既有 deepStrictEqual 仍期望无 perHarnessPerHour 键 → CI 红。6c2604503 声称 12/12 绿，其实只改了
它自己补的那条（另一条既有断言没跟上）——「实现侧修了、消费侧没联动」今晚第四次。

## What Changes

测试侧 expected 补 perHarnessPerHour: null 并注释语义（null=未配置按小时上限，显式区别于
「键不存在」）。不动实现（null 是 F17 配套的显式语义）。

## 判据

- node --test facet/cli/harness-config.test.mjs 全绿。
