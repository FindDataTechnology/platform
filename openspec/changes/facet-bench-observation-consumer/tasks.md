# Tasks

## 1. P0 蓝图、契约与映射（本 change）

- [x] 1.1 新增 `product-blueprints/bench-observation.yaml`（version 1）：4 条知验台侧 story（`links.repos: [zhiyantai-internal]` / `links.changes: [add-bench-observation]`）+ 1 条 FACET 消费 story（`links.changes: [facet-bench-observation-consumer]`），全部 `status: draft`
- [x] 1.2 新增 `docs/bench-observation-facet-map.yaml`：FACET/Tide 源表→`obs.fact/v1` schema/collector/tier/phase 映射、四套目录 canonical 迁移规则、空表阻塞项、双跑对拍与读面开关计划
- [x] 1.3 新增本 change `proposal.md`（frontmatter `stories` + P0 边界）、`design.md` 与 `specs/facet-bench-observation-consumer/spec.md`
- [x] 1.4 运行 `openspec validate facet-bench-observation-consumer --strict` 并记录结果（结果：`Change 'facet-bench-observation-consumer' is valid`）
- [x] 1.5 运行 `node scripts/check-product-blueprint.mjs --strict` 与 `node scripts/check-product-blueprint.mjs changes --strict --repo zhiyantai-internal=<path>` 并记录结果（`bench-observation.yaml: OK — 5 story(ies), version 1`；`changes --strict` → `✔ strict 通过`，`check-story-acceptance-decl` → `2 scenario declaration(s) valid`）
- [x] 1.6 核对 YAML 解析（蓝图 + map）与 `git diff --stat` 仅蓝图/文档/openspec（无 `server/*`、`lib/*`、`scripts/*` 业务改动）

## 2. 后续 change（不在本 change 实现）

- [x] 2.1 P1 消费侧：已落 `openspec/changes/facet-bench-observation-client/`（`lib/bench-obs-client.js` 薄只读客户端 + 响应契约校验、`lib/bench-obs-read-switch.js` 默认 legacy/按组启用、`scripts/bench-obs-dual-run.mjs` 双跑、两份报告：12-18..12-27 90/90 通过，12-16..12-27 96/108 与 12-16/17 legacy 陈旧差异具名落盘）；默认切读面与停写 legacy 快照留待策略确认后另行切换，本 change 未启停
- [ ] 2.2 P2 扩展：collab 35 指标（先修 catalog v4–v7/无 launchd/断流/维度校验）、solution-ops 5 域转快照、platform host.*/facet.* 指标、成本/token 与空表补采集；逐域过统一验收门
- [ ] 2.3 P3 清理：FACET 旧采集/旧读面停用，看板与日报统一消费知验台读面/MCP；确认无租户/无 owner 旧脚本下线

## Workflow follow-up

- 归档时合并 `specs/facet-bench-observation-consumer/spec.md` 到 `openspec/specs/facet-bench-observation-consumer/spec.md`；P0 期间不把 `us-bench-obs-*` 标 ready/verified，P1 实测后再更新 acceptance/状态。