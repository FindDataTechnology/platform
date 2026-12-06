# Proposal: scan-personas-in-tool-coherence (paas delta)

## Why

`pack-tool-declaration-coherence` 的判据只约束技能文本（`manifest.skills[].content`），没约束 agent 人格
（`manifest.agents[].persona`）。实现（`lib/publish-tool-gate.js`，2026-12-07 已在 `gitee/main`）已经把
persona 纳入同一扫描器与同一授予面判据，但规范落后于实现：门承诺「文本点名的工具必须授予」，对 persona 不成立，
门在 persona 上红了也没有可校验的规格依据。

## What Changes

- 为 `pack-tool-declaration-coherence` 增加「人格文本点名的工具同样必须在授权面内」要求：与技能共用判据、
  授予面来源、`mcp__<server>__<leaf>` 与 `/ <leaf>` 串联写法、fence 仅警告规则；persona 命中用
  `persona_names_ungranted_tool` / `persona_names_absent_server` / `persona_names_in_fence`，错误点名 `agent[<id>]`。
- 增加「被规格禁止授予的工具只给改文本一条修法」要求：命中 `fleet-meta-line`「元线写面不含发布与实例化」
  禁止项（`fleet_apply` / `fleet_apply_all` / `facet_market_pack_publish` / `facet_market_pack_visibility`）时，
  错误提示只指向改 persona/技能文本，不得建议补 `allowTools`。

## Capabilities

### Modified Capabilities

- `pack-tool-declaration-coherence`: 新增两条要求（ADDED Requirements，不改写现有「技能点名的工具必须在包的授予面内」）。

### New Capabilities

- 无。

## Impact

- 纯规范对齐，无代码改动：`lib/publish-tool-gate.js` 的实现（`textsNamedToolsByServer` / `FORBIDDEN_GRANT_TOOLS`）
  与 `scripts/test-persona-tool-coherence.mjs` 已在 `gitee/main`。
- 跨仓 change 正本（含新能力 `persona-tool-coherence`）在根 `openspec/` 仓的
  `changes/scan-personas-in-tool-coherence/`；本 change 只承载 paas 规格 delta。
