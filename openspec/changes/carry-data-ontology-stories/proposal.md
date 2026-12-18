---
stories: [us-ont-relations, us-ont-shared-console, us-ont-unit-ladder, us-ont-proposal-intake, us-ont-domain-context, us-ont-actor-spend, us-ont-surface-split, us-ont-declaration-freshness, us-ont-domain-export, us-ont-write-gate, us-ont-cross-domain-link, us-ont-declaration-diff]
---

# Proposal: carry-data-ontology-stories

## Why

蓝图 `data-ontology` 有 12 条故事没有任何承载 change（stories-without-carrier 轴，用户 2026-12-15 点题「发现和管理机制」）——没有载体就没有 gate 证据，故事永远到不了 verified。

## What Changes

为下列故事各挂一个可判的承载 change：`us-ont-relations`、`us-ont-shared-console`、`us-ont-unit-ladder`、`us-ont-proposal-intake`、`us-ont-domain-context`、`us-ont-actor-spend`、`us-ont-surface-split`、`us-ont-declaration-freshness`、`us-ont-domain-export`、`us-ont-write-gate` 等；本 change 在蓝图侧为它们补 links.changes（挂本 change id），proposal 头部 stories: 已做 change 侧登记（双侧一致）。

## 判据

- `node scripts/probe-blueprint-carrier-gap.mjs data-ontology 12`：无载体故事数严格小于立案时的 12（蓝图 strict 今天就是绿的，不能当判词——2026-12-18 实测该骨架一度只判 strict，一条故事不挂也能过）。

## Stories

- `us-ont-relations`（product-blueprints/data-ontology.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-ont-shared-console`（product-blueprints/data-ontology.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-ont-unit-ladder`（product-blueprints/data-ontology.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-ont-proposal-intake`（product-blueprints/data-ontology.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-ont-domain-context`（product-blueprints/data-ontology.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-ont-actor-spend`（product-blueprints/data-ontology.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-ont-surface-split`（product-blueprints/data-ontology.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-ont-declaration-freshness`（product-blueprints/data-ontology.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-ont-domain-export`（product-blueprints/data-ontology.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-ont-write-gate`（product-blueprints/data-ontology.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-ont-cross-domain-link`（product-blueprints/data-ontology.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-ont-declaration-diff`（product-blueprints/data-ontology.yaml）：补 links.changes 挂本 change，作为其证据载体。
