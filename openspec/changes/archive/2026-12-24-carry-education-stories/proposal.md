---
stories: [us-edu-web-license-catalog, us-edu-agent-mcp-same-records, us-edu-commercial-metadata-only, us-edu-subscribe-watch, us-edu-item-detail-three-fields, us-edu-license-gate-before-use, us-edu-catalog-intake-required-fields, us-edu-agent-license-overview, us-edu-quickstart-subject-search, us-edu-source-recheck, us-edu-license-deny-negative, us-edu-agent-anonymous-readonly]
---

# Proposal: carry-education-stories

## Why

蓝图 `education` 有 12 条故事没有任何承载 change（stories-without-carrier 轴，用户 2026-12-15 点题「发现和管理机制」）——没有载体就没有 gate 证据，故事永远到不了 verified。

## What Changes

为下列故事各挂一个可判的承载 change：`us-edu-web-license-catalog`、`us-edu-agent-mcp-same-records`、`us-edu-commercial-metadata-only`、`us-edu-subscribe-watch`、`us-edu-item-detail-three-fields`、`us-edu-license-gate-before-use`、`us-edu-catalog-intake-required-fields`、`us-edu-agent-license-overview`、`us-edu-quickstart-subject-search`、`us-edu-source-recheck` 等；本 change 在蓝图侧为它们补 links.changes（挂本 change id），proposal 头部 stories: 已做 change 侧登记（双侧一致）。

## 判据

- `node scripts/probe-blueprint-carrier-gap.mjs education 12`：无载体故事数严格小于立案时的 12（蓝图 strict 今天就是绿的，不能当判词——2026-12-18 实测该骨架一度只判 strict，一条故事不挂也能过）。

## Stories

- `us-edu-web-license-catalog`（product-blueprints/education.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-edu-agent-mcp-same-records`（product-blueprints/education.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-edu-commercial-metadata-only`（product-blueprints/education.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-edu-subscribe-watch`（product-blueprints/education.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-edu-item-detail-three-fields`（product-blueprints/education.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-edu-license-gate-before-use`（product-blueprints/education.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-edu-catalog-intake-required-fields`（product-blueprints/education.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-edu-agent-license-overview`（product-blueprints/education.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-edu-quickstart-subject-search`（product-blueprints/education.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-edu-source-recheck`（product-blueprints/education.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-edu-license-deny-negative`（product-blueprints/education.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-edu-agent-anonymous-readonly`（product-blueprints/education.yaml）：补 links.changes 挂本 change，作为其证据载体。
