# Proposal

## Why

tide 有三个相关但互不统一的「并行度/容量」参数：
1. `--fleet <lane>` 开并行道（每个 lane 一个独立 wave）
2. `--limit` / wave `capacity`（单 lane 同时跑多少任务，默认 4）
3. session budget `maxChildrenPerSession: 4`（conductor 单 session 可派子任务数，默认 4，可通过 `TIDE_SESSION_MAX_CHILDREN` env 覆盖）

这三个 4 在代码里**恰好相等**，但三个不同语义面、三个不同配置点（CLI flag / wave 字段 / env var）。没有任何文档、技能、CI 校验它们的对齐关系。一旦有人想把并行度从 4 改到 8，必须同时改三处（flag 默认、env 默认、wave 创建时的 capacity），漏改一面即产生「fleet 开了 8 个 lane 但 session budget 还是 4 → 只能跑 4 个」或「wave capacity 8 但 budget 只给 4 → 任务排队不跑」的隐性 Bug。这是典型的「隐性契约未显性化」导致的规模化隐患。

## What Changes

- 新增 spec `tide-fleet-capacity`：显性化三者的对齐契约 —— wave capacity == session budget maxChildrenPerSession == 默认 `--limit`；fleet lane 数不受限但总并行度受 session budget `maxLive` 约束
- 技能：tide-dispatch / tide-status 技能补「并行度三要素对齐」段（默认值、env 覆盖名、改其中一项必须同步改其余）
- CI：`fd-build-channel` 或 tide 相关 test 加一条校验：`--limit` 默认值 == `sessionBudgetLimits().maxChildrenPerSession`，不一致即红

## Capabilities

### New Capabilities
- `tide-fleet-capacity-spec`: tide 并行度三要素的显性契约与校验——fleet lane / wave capacity / session budget 三者对齐规则写入 spec、技能、CI，防止隐性漂移。

### Modified Capabilities

（无——底层参数不动，只补契约与校验）

## Impact

- `openspec/specs/tide-fleet-capacity/spec.md`：新增 spec（显性契约）
- `skills`：tide-dispatch / tide-status 技能补对齐段（并入 skills-alignment change）
- CI：tide 相关 test 或 `fd-build-channel` 加一条默认值一致性校验