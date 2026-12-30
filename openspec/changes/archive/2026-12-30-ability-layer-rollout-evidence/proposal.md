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
## 收口结果（2026-12-30）

第二轮 run `run-ability-layer-rollout-20261230-021737-1` 重新生成 4 个包并全部集成（4/4 integrated），其中 pkt-001/002/003 与主线已有产物重复导致自动 land 冲突，pkt-004（`securities-market-structure-read` + 证据 + change-summary）经人工 cherry-pick commit `1d51052bb0` 进入主线；前 3 包代码此前已在 `d176b34770`/`21c2791cb2` 等提交落地。随后在本地补齐 `scripts/check-ability-rollout-story.mjs` 与 `openspec/changes/ability-layer-rollout-evidence/acceptance.yaml`，`tide-gate-record` 12/12 场景通过，并对线上执行 `ability-domain-import.mjs --apply`：`/api/abilities` 29→33，四条 ability 经 RBAC viewer agent 凭证 `POST /api/abilities/resolve` 均 200。两轮 workstream `ability-layer-rollout` 与本 change 验收后已 pause。
