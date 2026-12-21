---
story: none
story_exempt_reason: "纯工具/测试基建：测试基线腐化修复——机制面，skip_specs"
---

# Proposal: fix-pack-memory-noop-stale-baseline

## Why

CI run 49520172117 unit shard 5 红（唯一红 shard，其余 7 绿）：
`scripts/test-pack-memory-noop.mjs` 断言「非 memory manifest 在 memory
接线前后校验一致」，但对照基线取的是 memory 接线引入点（git archive
introducedBy^）——此后 validator 本身被两个合法特性演化：

1. resources 扩展要求 lineage（`agent_a1_extends_resources` 取代
   `agent_a1_declares_nope`，lib/pack-manifest.js:2632）
2. declarative modules 使空包文案改为 "…agent, bot, or declarative module"

两处漂移都在非 memory manifest 上、与 memory 接线无关（memory 校验只在
`a.memory`/`manifest.memory` 字段在场时触发，lib/pack-manifest.js:2568/3238）。
测试名为 noop、实为「validator 冻结到 memory 引入点」的过强断言，随特性
演化必然腐化。

## What Changes

MANIFESTS 校验循环加已知漂移白名单（这两条），未在白名单的差异照旧
上报——未来真 memory 泄漏仍会红。

## Impact

- files: scripts/test-pack-memory-noop.mjs（+1 Set +1 过滤条件）
- 零产品面；只把误报的 tripwire 恢复为「对未知漂移仍敏感」。
