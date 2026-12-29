# ability-layer 多领域并行推广（Tide Fast Sprint）

本目录记录 `ability-layer` 蓝图 v3/v5 之后的并行执行方式：把仍然 blocked 的 4 个领域 ability 拆成互不冲突的独立故事，由 Tide **Fast Sprint** 的同一批工作包并行补齐技能并验证到 `ready`，而不是继续逐项手工推进。

## 为什么选 Fast Sprint

| 选项 | 取舍 |
| --- | --- |
| `spec-driven` | 已有基线 workstream `ability-layer` 使用，serial 阶段、先写规格再实现；适合契约/架构变化，但本次只是补独立技能正文，逐阶段串行会放大等待 |
| `bdd` / `tdd` | per-item，每次只在 1 个 feature-slice / 测试闭环上推进；不适合同一批 4 个独立 ability 的批量并行 |
| **`fast-sprint`** | `batch` + `workUnit: story`；按蓝图故事一次规划多个工作包，独立 worktree 隔离、共享全局 18 槽，自动集成与落地；与本次「4 个互不冲突的 ability 工作包」匹配 |

Fast Sprint 的落地门禁仍要求每个包写必选 `change-summary` 对象文档，验收场景与真实命令输出由工作包执行会话在独立 worktree 里跑出，不伪造完成。

## 蓝图故事与工作包范围

蓝图：`product-blueprints/ability-layer.yaml`（当前 v5；11 条故事 = 7 条既有基线 + 4 条并行推广，全部 ready 并经 gate receipt 判为 verified）。v3 为拆分时的版本，v4 记录前 3 条首次落地，v5 收口 info-source 并全部转 ready。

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

## 运行结果（2026-12-30）

- **run 1** `run-ability-layer-rollout-20261230-015425-1`：4 个工作包并行启动；pkt-001（education）、pkt-002（gov-politics）、pkt-003（investment-research industry-chain）集成并 landed 到 `gitee/main`（`d176b34770` / `21c2791cb2` 系列）；pkt-004（info-source）会话结束时工作树无改动被标 `no_changes`，run 结果为 `partially_integrated`（3 integrated / 1 no_changes）。运行中一度因宿主磁盘可用 <3000MB 被 supervisor 暂停，清理 `~/Library/Caches/go-build` 与 `~/Library/Caches/node-gyp` 后恢复。
- **run 2** `run-ability-layer-rollout-20261230-021737-1`：workstream 仍 active 导致自动启动第二轮，4 条 draft 故事全部重扫并 4/4 integrated（含 pkt-004 commit `59179acd8bc69e3fd4698f28371cccec7703b585`：`docs/vertical-packs/skills/securities-market-structure-read/SKILL.md`、`docs/tide/sprints/fast-sprint-ability-layer/evidence/info-source-dashboard.md` 与 `pkt-004-change-summary/instance.json`）。land 阶段因主线已前进到 `00e7abd078` 且前 3 包重复生成触发 add/add 冲突，run 仍为 `partially_integrated`；人工在本地 main cherry-pick `59179acd8b` 得到 `1d51052bb0` 完成 pkt-004 集成。随后已将 `ability-layer-rollout` 与临时创建的 `ability-layer-rollout-info` 都 pause，不再自动触发。
- **dry-run / 线上**：4 条故事 dry-run 全部 ready；拼接全量技能目录时 `education 3/3`、`gov-politics 2/2`、`investment-research 13/13`，`missingSkills=[]`，0 blocked。线上 `ability-domain-import.mjs --apply` 后 `/api/abilities` 29→**33**；新增四条 ability 经 RBAC `viewer + teamId=finddata` agent 凭证 `POST /api/abilities/resolve` 均 **200**（详见 `docs/ability-layer.md` §6「Fast Sprint 落地结果」）。
- **验收与看板**：`openspec/changes/ability-layer-rollout-evidence/acceptance.yaml` 声明 4 条故事 × 3 场景 = 12 场景，命令均为 `node scripts/check-ability-rollout-story.mjs <storyId> <acc-1|acc-2|acc-3>`（校验技能 front matter/无占位符/关键词与不编造边界、领域切片导入器 dry-run ready、证据文档存在 + `node scripts/test-ability-domain-import.mjs`）。`node scripts/tide-gate-record.mjs --change ability-layer-rollout-evidence` → **12/12 pass**；因蓝图 `updated` 变更为 2026-12-30，旧 `ability-layer-evidence` receipt 场景证据变旧，重跑 `tide-gate-record --change ability-layer-evidence` → **15/15 pass**。最终 `node scripts/tide-blueprint.mjs list --product ability-layer --json` 得到 `kpis {total:11, verified:11, blocked:0, ready:0, draft:0, verifiedRatio:1}`（`gateSource: ledger+receipts`），27/27 场景均已声明；蓝图 v5 中 `us-ability-investment-info-source` 已由 draft 置 ready 并挂 `links.changes=[ability-layer-rollout-evidence]`。
- **遗留说明**：`ability-layer-rollout-info` 为暂停的空 workstream（0 runs），保留无副作用；后续若继续用 Fast Sprint，请先按 doc 更新蓝图 `updated` 并重跑对应 change 的 gate receipt，避免场景证据因日期变旧回退为 ready。
