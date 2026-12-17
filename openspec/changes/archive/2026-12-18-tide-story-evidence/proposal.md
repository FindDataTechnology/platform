# tide 故事证据：39 条 ready 故事 · 94 场景

## Why

tide 的故事有场景描述但没有可执行判据生产者（story-evidence-binding 缺 producer 端）。

## What Changes

1. `scripts/test-tide-stories.mjs`：94 条场景判据（TODO 桩先红，逐条换成真实锚）。
2. `acceptance.yaml`：94 条 dotted 声明。
3. 蓝图 39 条 ready 故事双侧登记（links.changes 挂本 change）。

## 待办

- [ ] 探针里 94 个 TODO 桩逐个换成真实断言（`--check` 列出未填）
- [ ] 蓝图双侧登记
