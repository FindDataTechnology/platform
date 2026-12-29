# ability-layer 多领域并行推广（Tide Fast Sprint）

本目录记录 `ability-layer` 蓝图 v3 之后的并行执行方式：把仍然 blocked 的 4 个领域 ability 拆成互不冲突的独立故事，由 Tide **Fast Sprint** 的同一批工作包并行补齐技能并验证到 `ready`，而不是继续逐项手工推进。

## 为什么选 Fast Sprint

| 选项 | 取舍 |
| --- | --- |
| `spec-driven` | 已有基线 workstream `ability-layer` 使用，serial 阶段、先写规格再实现；适合契约/架构变化，但本次只是补独立技能正文，逐阶段串行会放大等待 |
| `bdd` / `tdd` | per-item，每次只在 1 个 feature-slice / 测试闭环上推进；不适合同一批 4 个独立 ability 的批量并行 |
| **`fast-sprint`** | `batch` + `workUnit: story`；按蓝图故事一次规划多个工作包，独立 worktree 隔离、共享全局 18 槽，自动集成与落地；与本次「4 个互不冲突的 ability 工作包」匹配 |

Fast Sprint 的落地门禁仍要求每个包写必选 `change-summary` 对象文档，验收场景与真实命令输出由工作包执行会话在独立 worktree 里跑出，不伪造完成。

## 蓝图故事与工作包范围

蓝图：`product-blueprints/ability-layer.yaml` v3（11 条故事 = 7 条既有已实现 + 4 条并行推广）。

| 故事 | ability（domain） | 新增技能目录（`docs/vertical-packs/skills/`） | 证据文档 |
| --- | --- | --- | --- |
| `us-ability-education-catalog-watch` | `edu-catalog-watch`（education） | `edu-watch-sentinel` | `evidence/edu-catalog-watch.md` |
| `us-ability-gov-source-readiness` | `source-readiness-monitoring`（gov-politics） | `zx-source-readiness-gate`、`zx-timeseries-anomaly-card` | `evidence/source-readiness-monitoring.md` |
| `us-ability-investment-info-source` | `info-source-dashboard`（investment-research） | `securities-market-structure-read` | `evidence/info-source-dashboard.md` |
| `us-ability-investment-industry-chain` | `industry-chain-analysis`（investment-research） | `securities-quote-whitelist-read`、`corporate-business-composition-read`、`corporate-financial-indicators-read`、`corporate-financial-statements-read` | `evidence/industry-chain-analysis.md` |

### 为什么可以并行

- 4 条故事只新增各自独立的 `<skill>/SKILL.md` 目录和独立 `evidence/<ability>.md`，没有共享文件写冲突；
- 不修改 `web/public/domains.json`、`objects/skills-catalog.json`、共享的 `docs/ability-layer.md` 或其它技能目录；
- 每个包只依赖本机已有的其它技能目录来做导入器 dry-run，不依赖其它包尚未集成的改动；
- 线上 `--apply` / `resolve` 验收留到集成后统一按 `docs/ability-layer.md` §6 执行，不让并行工作包各自写生产凭据或争用线上状态。

## Workstream 配置

创建命令（本机 repo 的 `HEAD` 已包含蓝图 v3 与本目录）：

```bash
node facet/cli/facet.js workstream create \
  --id ability-layer-rollout \
  --name "ability-layer 多领域并行推广" \
  --mode fast-sprint \
  --repo "$HOME/finddata/paas-abilities-visible-20261229" \
  --blueprint ability-layer \
  --strategy batch \
  --max-items 4 \
  --max-slots 18
```

- `scope.blueprint = ability-layer`，不设 `scope.domain`（当前 `goal-loop-scanner --domain` 只匹配蓝图级 `uses.domains`，按 story domain 过滤还不生效；所有并行故事统一在本 workstream 内由 `maxItems=4` 成批取样）。
- `maxItems=4`：同一批只取 4 条 draft 故事，正好对应 4 个独立工作包。
- `maxSlots=18`：不降低 Tide 全局 18 槽并发；本批实际只有 4 个工作包，所以自然并行 4 个会话。
- 原 `ability-layer`（spec-driven，paused）保留为地基基线与场景证据历史，不在其上混跑 fast-sprint。

## 工作包验收命令

每个包在独立 worktree 里跑对应 dry-run，报告项必须为 `status=ready` 且 `missingSkills=[]`：

```bash
# education
node scripts/ability-domain-import.mjs --skills-dir docs/vertical-packs/skills \
  --report /tmp/ability-education-import-report.json

# gov-politics
node scripts/ability-domain-import.mjs --skills-dir docs/vertical-packs/skills \
  --report /tmp/ability-gov-politics-import-report.json

# investment-research / info-source-dashboard
node scripts/ability-domain-import.mjs --skills-dir docs/vertical-packs/skills \
  --skills-dir "$HOME/finddata/DAAS/.claude/skills" \
  --report /tmp/ability-investment-info-source-import-report.json

# investment-research / industry-chain-analysis
node scripts/ability-domain-import.mjs --skills-dir docs/vertical-packs/skills \
  --skills-dir "$HOME/finddata/docs/wire-presets/skills" \
  --report /tmp/ability-investment-industry-chain-import-report.json
```

并运行导入器回归 `node scripts/test-ability-domain-import.mjs`。报告里其它仍缺技能的领域如实保持 blocked，不属于本批验收范围。

## 集成后流程

1. 查看 Tide 集成与落地结果（RUN_ID 与各包 `change-summary` 对象文档会出现在 `docs/tide/sprints/run-ability-layer-rollout-*/`）。
2. 对照集成后 repo 的新 `docs/vertical-packs/skills` 重跑 4 条 dry-run，确认目标 ability 全部 ready。
3. 按 `docs/ability-layer.md` §6 的线上流程对 `education`、`gov-politics`、`investment-research` 执行 `ability-domain-import.mjs --apply`（只发布 ready 版本），并抽验 `POST /api/abilities/resolve`。
4. 更新 `docs/ability-layer.md` §6 与 `docs/tide/sprints/spec-driven-ability-layer/README.md` 的线上状态，再决定是否用 Tide gate 桥为这 4 条故事补验收场景判词。