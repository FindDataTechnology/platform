stories:
  - us-ss-batch-score
  - us-ss-audit
  - us-ss-model-version
  - us-ss-not-index

# sentiment-analysis 故事证据：4 条 ready 故事 · 8 场景

## Why

sentiment-analysis 的故事有场景描述但没有可执行判据生产者（story-evidence-binding 缺 producer 端）。

## What Changes

1. `scripts/test-sentiment-analysis-stories.mjs`：8 条场景判据（TODO 桩先红，逐条换成真实锚）。
2. `acceptance.yaml`：8 条 dotted 声明。
3. 蓝图 4 条 ready 故事双侧登记（links.changes 挂本 change）。

## 待办

- [ ] 探针里 8 个 TODO 桩逐个换成真实断言（`--check` 列出未填）
- [ ] 蓝图双侧登记
