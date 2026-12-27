# Tasks: investment-research-agent-wiring-evidence

## 1. 实现与证据载体

- [x] 1.1 [implement / tide-implementer] 在 `openspec/changes/investment-research-agent-wiring-evidence/` 落地本案：`scripts/capture-investment-research-agent-wiring.mjs` 经真实接线 `buildWorkMcpPlan`（`market-catalog.json` 的 fd-daas-mcp `configTemplate.url` + 操作者 Bearer key，绝不拷贝占位符）直连 MCP，连续两次调用 `alerts_list_series` 采集带日期回执 `receipts/agent-direct-alerts-list-series-2026-12-27.json`（386 个系列、observations 320 个，不含密钥）；`scripts/test-investment-research-stories.mjs` 追加 `us-inv-agent-wiring` 两条场景判据（acc-inv-wire-1：fd-daas-mcp 在册 + claude http / doubao stdio 桥的真实接线 + 回执结构与 `demo.expected` 同口径 + 6 条负例自证；acc-inv-wire-2：两次调用 latest_date 逐系列不回退 + 日期改早/丢日期/缺系列负例自证）；`acceptance.yaml` 声明 2 条命令场景；`product-blueprints/investment-research.yaml` 的 `us-inv-agent-wiring` 登记 `links.changes: [investment-research-agent-wiring-evidence]`、version 6→7 追加 history，有带日期回执后 status draft→ready（verified 由 Tide 证据链判定，不手改 verified）；判据：`node scripts/check-story-acceptance-decl.mjs investment-research-agent-wiring-evidence` → `2 scenario declaration(s) valid`

## 2. 验证

- [x] 2.1 [verify / tide-verifier] 复跑 `node scripts/check-story-acceptance-decl.mjs investment-research-agent-wiring-evidence`（`2 scenario declaration(s) valid`）；`node scripts/test-investment-research-stories.mjs --story us-inv-agent-wiring --scenario acc-inv-wire-1` 与 `--scenario acc-inv-wire-2` 均退出 0；`node scripts/test-investment-research-stories.mjs --all` 6 条场景全 pass（含原 us-inv-demo-first-run / us-inv-series-lookup 四条不受影响）；`node scripts/check-product-blueprint.mjs --strict product-blueprints/investment-research.yaml` 与 `node scripts/check-product-blueprint.mjs changes --strict` 通过；`openspec validate investment-research-agent-wiring-evidence --strict` 通过

## Workflow follow-up

- 归档时 `git mv openspec/changes/investment-research-agent-wiring-evidence` 到 `openspec/changes/archive/2026-12-28-investment-research-agent-wiring-evidence/`，并把 `specs/investment-research-agent-wiring-evidence/spec.md` 合并到 `openspec/specs/investment-research-agent-wiring-evidence/spec.md`；`scripts/test-investment-research-stories.mjs` 与 `scripts/capture-investment-research-agent-wiring.mjs` 的回执路径同时兼容 active 与 archive 两处（归档后自动解析 archive 目录）。