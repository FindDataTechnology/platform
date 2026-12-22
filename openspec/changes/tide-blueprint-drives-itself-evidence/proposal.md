---
stories:
  - us-tide-blueprint-drives-itself
---

# Proposal: tide-blueprint-drives-itself-evidence

## Stories

- us-tide-blueprint-drives-itself

## Why

us-tide-blueprint-drives-itself 的 3 个场景（A1/A2/A3）已 ready 但缺场景证据探针，board 里永久停在 ready。三条判据全部可由真命令求值：蓝图 strict 校检、change 双侧登记校检、blueprint list/board 输出面。

## What Changes

1. `scripts/test-tide-stories.mjs`：新增 3 条 tide 探针（A1 含坏蓝图负例、A3 校验 board 写出文件）。
2. 本 change 的 `acceptance.yaml`：3 条 command-succeeds 声明。
3. `product-blueprints/tide.yaml`：us-tide-blueprint-drives-itself 的 links.changes 追加本 change。
4. 顺手补齐三份证据 change 的 stories: 双侧登记（facet-steward-team / facet-market-batch2 / facet-components），让 `check-product-blueprint.mjs changes --strict` 由 18 处违反转 0。

## 不在本 change

- 不改产品实现，不改其它故事状态。
