# video-creation 故事证据：5 条 ready 故事 · 9 场景

## Why

video-creation 的故事有场景描述但没有可执行判据生产者（story-evidence-binding 缺 producer 端）。

## What Changes

1. `scripts/test-video-creation-stories.mjs`：9 条场景判据（TODO 桩先红，逐条换成真实锚）。
2. `acceptance.yaml`：9 条 dotted 声明。
3. 蓝图 5 条 ready 故事双侧登记（links.changes 挂本 change）。

## 待办

- [ ] 探针里 9 个 TODO 桩逐个换成真实断言（`--check` 列出未填）
- [ ] 蓝图双侧登记
