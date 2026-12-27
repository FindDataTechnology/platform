# Tasks: investment-research-story-evidence

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/investment-research.yaml` 为 `us-inv-demo-first-run` 登记 `links.changes: [investment-research-story-evidence]`（status 保持 `ready`，不手改 `verified`），追加 history v5
- [x] 1.2 新增 `acceptance.yaml`，声明 2 条 dotted 场景（`us-inv-demo-first-run.acc-inv-first-1` / `.acc-inv-first-2`），以 `command-succeeds` 绑定 `scripts/test-investment-research-stories.mjs` 可复跑探针
- [x] 1.3 `scripts/test-investment-research-stories.mjs`：首跑载荷结构断言（workspace 登录链接预填 prompt === `demo.prompt`、3 步步骤、`cold_start.typical_sec=120`、`demo.expected` 3 系列、`channel_evidence.workspace` 2026-11-30 回执、fd-daas-mcp 在册）+ `demo.expected` 3 系列 × 4 字段逐项比对（12 项）与负例自证
- [x] 1.4 `web/public/domains.json` 与 `facet/web/public/domains.json` 两处登录链接（`demo.entry.url` / `faces[workspace].url`）预填 `prompt=` 对齐 `demo.prompt`，facet 副本与 web 同源
- [x] 1.5 新增 `specs/investment-research-evidence/spec.md` 锁住两场景口径，并合并进 `openspec/specs/investment-research-evidence/spec.md`

## 2. 验证

- [x] 2.1 通过 `node scripts/check-story-acceptance-decl.mjs investment-research-story-evidence` → 2 scenario declaration(s) valid
- [x] 2.2 复跑 `node scripts/test-investment-research-stories.mjs --story us-inv-demo-first-run --scenario acc-inv-first-1` 与 `--scenario acc-inv-first-2`，两条均 `pass`（`--all` 6 场景全 pass）
- [x] 2.3 通过 `openspec validate investment-research-story-evidence --strict`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/investment-research.yaml` 与 `node scripts/check-product-blueprint.mjs changes --strict`

## Workflow follow-up

- 已归档到 `openspec/changes/archive/2026-12-28-investment-research-story-evidence/` 并同步 living spec，Goal Loop 扫描不再出现 `change:investment-research-story-evidence` 缺口；故事保持 `ready`，由 Tide gate/verdict 按证据判定是否 `verified`。