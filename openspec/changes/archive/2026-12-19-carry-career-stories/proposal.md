---
stories: [us-h-seeker-approve-trial, us-h-recruiter-choose-path, us-h-recruiter-write-commitment, us-h-recruiter-decide-bid, us-h-org-choose-channels, us-h-arbiter-rerun-verdict, us-a-import-jobposting, us-a-apply-executor, us-a-commitment-ledger, us-a-verdict-evaluate, us-a-trial-produce, us-a-employer-attestation, us-a-resume-draft, us-a-board-refresh]
---

# Proposal: carry-career-stories

## Why

蓝图 `career` 有 14 条故事没有任何承载 change（stories-without-carrier 轴，用户 2026-12-15 点题「发现和管理机制」）——没有载体就没有 gate 证据，故事永远到不了 verified。

## What Changes

为下列故事各挂一个可判的承载 change：`us-h-seeker-approve-trial`、`us-h-recruiter-choose-path`、`us-h-recruiter-write-commitment`、`us-h-recruiter-decide-bid`、`us-h-org-choose-channels`、`us-h-arbiter-rerun-verdict`、`us-a-import-jobposting`、`us-a-apply-executor`、`us-a-commitment-ledger`、`us-a-verdict-evaluate` 等；本 change 在蓝图侧为它们补 links.changes（挂本 change id），proposal 头部 stories: 已做 change 侧登记（双侧一致）。

## 判据

- `node scripts/probe-blueprint-carrier-gap.mjs career 14`：无载体故事数严格小于立案时的 14（蓝图 strict 今天就是绿的，不能当判词——2026-12-18 实测该骨架一度只判 strict，一条故事不挂也能过）。

## Stories

- `us-h-seeker-approve-trial`（product-blueprints/career.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-h-recruiter-choose-path`（product-blueprints/career.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-h-recruiter-write-commitment`（product-blueprints/career.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-h-recruiter-decide-bid`（product-blueprints/career.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-h-org-choose-channels`（product-blueprints/career.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-h-arbiter-rerun-verdict`（product-blueprints/career.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-a-import-jobposting`（product-blueprints/career.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-a-apply-executor`（product-blueprints/career.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-a-commitment-ledger`（product-blueprints/career.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-a-verdict-evaluate`（product-blueprints/career.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-a-trial-produce`（product-blueprints/career.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-a-employer-attestation`（product-blueprints/career.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-a-resume-draft`（product-blueprints/career.yaml）：补 links.changes 挂本 change，作为其证据载体。
- `us-a-board-refresh`（product-blueprints/career.yaml）：补 links.changes 挂本 change，作为其证据载体。
