# ability-layer 多领域并行推广证据

## 背景

`ability-layer` 蓝图 v3 把仍 blocked 的 4 个领域 ability 拆成 4 条互不冲突的并行故事，由 Tide Fast Sprint workstream `ability-layer-rollout` 以 4 个独立工作包补齐缺失技能。2026-12-30 首轮 run `run-ability-layer-rollout-20261230-015425-1` 的 3 个包（education、gov-politics、investment-research industry-chain-analysis）已集成落地；investment-research `info-source-dashboard` 的包因会话结束时工作树无改动被标记 `no_changes`，需要单独重跑收口。

## 范围

- `us-ability-education-catalog-watch`：`docs/vertical-packs/skills/edu-watch-sentinel/SKILL.md`
- `us-ability-gov-source-readiness`：`docs/vertical-packs/skills/zx-source-readiness-gate/SKILL.md`、`docs/vertical-packs/skills/zx-timeseries-anomaly-card/SKILL.md`
- `us-ability-investment-info-source`：`docs/vertical-packs/skills/securities-market-structure-read/SKILL.md`
- `us-ability-investment-industry-chain`：`docs/vertical-packs/skills/securities-quote-whitelist-read/SKILL.md`、`corporate-business-composition-read/SKILL.md`、`corporate-financial-indicators-read/SKILL.md`、`corporate-financial-statements-read/SKILL.md`

## 验收目标

每条故事对应的技能目录存在且通过导入器 dry-run 达到 `status=ready`、`missingSkills=[]`；每条故事有独立证据文档 `docs/tide/sprints/fast-sprint-ability-layer/evidence/<ability>.md`；线上 `--apply` 与 `/api/abilities/resolve` 验收记录更新到 `docs/ability-layer.md` §6。