# Design

## Context

三要素现状（代码取证）：
- `tide.mjs` / `tide-run-backlog.mjs`：`--limit` 默认 4（tide-run-backlog.mjs:147 `capacity: Number(arg("limit", "4"))`）
- `lib/wave-ledger.js:709`：`maxChildrenPerSession: 4`（`TIDE_SESSION_MAX_CHILDREN` env 可覆盖）
- `--fleet <lane>` 开并行道，每道独立 wave，互不干扰；总并行受 `maxLive: 7` 约束

三者在 4/4/4 上偶然对齐，但无任何显性契约、校验、技能文档。

## Goals / Non-Goals

**Goals**
- 显性化「wave capacity == session budget maxChildrenPerSession」契约
- CI 校验默认值一致
- 技能面补对齐段

**Non-Goals**
- 不改参数默认值（仍是 4）
- 不合并三参数为单一配置（语义不同：fleet=逻辑隔离，capacity=波次宽度，budget=会话额度）
- 不加动态调配（如根据负载自动调 capacity）

## Decisions

**D1：校验脚本读 tide.mjs 默认值 + wave-ledger 导出的 defaults。** 两边都是静态可读，CI 跑一行 `node -e "..."` 即可，无需启动服务。

**D2：技能面只讲「改并行度 = 改三处」**。三处 = 1) tide.mjs/tide-run-backlog.mjs 的 `--limit` 默认 2) `TIDE_SESSION_MAX_CHILDREN` env 3) 部署配置（CI/env 注入）。CI 校验只守 1/2 一致，3 属于部署层不在本 change。

**D3：fleet lane 数不进校验**（受 `maxLive` 约束，另一层）。本 change 只管「单 lane 并行度」。

## Risks / Trade-offs

- [CI 校验读 tide.mjs 文本而非运行时值] → tide.mjs 参数解析是字符串字面量 `arg("limit", "4")`，文本读取稳健；若未来改成变量再升级校验
- [部署层 env 未同步] → CI 只守代码默认值一致；部署 env 的同步属于 `fd-infra-deploy` 发布清单，不在本 change

## Migration Plan

1. 新增 spec `tide-fleet-capacity/spec.md`
2. CI 校验脚本（或复用既有 test 位置）加一条默认值一致性检查
3. 技能：tide-dispatch / tide-status 补对齐段（并入 skills-alignment change tasks 4.2/4.3/4.4 同模式）
4. 收口：validate → archive

## Open Questions

无。