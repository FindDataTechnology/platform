# 投资研究 · info-source-dashboard 补全 securities-market-structure-read 技能证据

- 蓝图故事：`us-ability-investment-info-source`（`product-blueprints/ability-layer.yaml`）
- 领域 / ability：`investment-research` / `info-source-dashboard`（「信息源与数据看板」，pack `柏讯 · 数据自助分析`，`packId=50Tp176hW0HYTTWXZbarKA`）
- 执行工作包：`pkt-004`（Tide Fast Sprint · `ability-layer` 分组，sprint `run-ability-layer-rollout-20261230-021737-1`）
- 仓库基线：`d176b347702ba7660e564dc4e1a2072b120ef618`

## 1. 新增技能路径

| 技能 | 路径 | front matter |
|---|---|---|
| `securities-market-structure-read` | `docs/vertical-packs/skills/securities-market-structure-read/SKILL.md` | `name: securities-market-structure-read`，`description` 非空（156 字符），无占位符 |

技能正文与 `web/public/domains.json` 中 `investment-research.abilities[info-source-dashboard].skills` 声明的第 15 项 `securities-market-structure-read` 一一对应，其余 14 项已存在于 `$HOME/finddata/DAAS/.claude/skills`（`fd-daas-based-data-fetch`、`fd-daas-fetch-data`、`fd-datasource-akshare`、`fd-daas-research`、`fd-daas-brainstorm`、`fd-daas-dashboard`、`fd-daas-pdf`、`fd-daas-entities-collection`、`research-workflow`、`fd-daas-entities-collection-creator`、`fd-daas-indicators-creator`、`fd-daas-indicators-collection-creator`、`fd-daas-rules-creator`、`fd-daas-dashboard-creator`）。

技能正文要点（对照验收场景 `acc-ability-investment-info-source-2`）：

- **适用问题与触发词**：明确列出市场结构、市场宽度、涨跌家数与分布、成交额/换手、涨停/跌停与连板、板块轮动、指数估值分位等适用问题及中英触发词；并写明不适用问题（白名单行情、公司业务/财务阅读、看板搭建、自助取数等）各自路由。
- **口径 / 时间窗 / 来源三件套**：每条读数都要给出数据集 + 指标/字段 + 口径定义 + 样本范围 + 单位，明确交易日（`YYYY-MM-DD`）或区间起止 + 对比基期，并附来源工具名、调用参数、`as_of` 与返回关键字段原文；元数据未给口径时显式标注「口径未说明」，跨口径/跨数据集标注「不可比」。
- **只读边界**：只调用 `wire-ops-mcp` 只读数据面（`wire_datasets_list`、`wire_market_browse`、`wire_dataset_query`、`wire_dataset_aggregate`、`wire_dataset_rows`）与 `fd-daas-mcp` 只读查询；不写库、不改写/回填源数据、不新建或修改数据集与看板、不调用写工具（需求单、订阅/退订、主体声明等），不预测涨跌、不荐股。
- **缺数据与接口不可用**：统一写「未取得」并给原因与复核路径（工具面未连接/未授权、无匹配数据集、接口报错、字段不在数据集、时间窗内无数据/休市、分页非全量），禁止编造、估算、插值或以记忆/上一期数据充数；多来源冲突并列展示。
- **与 `fd-daas-*` 数据技能的分工衔接**：单列分工表与衔接规则——`fd-daas-fetch-data` / `fd-daas-based-data-fetch` / `fd-datasource-akshare` / `fd-daas-entities-collection` 负责基础取数与实体/集合，`fd-daas-indicators-*` / `fd-daas-rules-creator` / `fd-daas-dashboard*` 负责指标/规则/看板搭建，`fd-daas-research` / `fd-daas-brainstorm` / `fd-daas-pdf` 负责研究检索；本技能只读取并解释结构观察数据，看板创建编辑由 `fd-daas-dashboard-creator` 负责。

## 2. 导入器 dry-run 命令与实际结果

新增技能前（同一命令基线，报告 `/tmp/ability-investment-info-source-import-report-baseline.json`）：

- 全局 totals：`declared=33 / ready=1 / blocked=32 / missingSkills=121`
- `info-source-dashboard`：`status=blocked`、`missingSkills=["securities-market-structure-read"]`、`skills` 14 项

新增技能后实际执行（在 `pkt-004` 工作树根目录）：

```bash
node scripts/ability-domain-import.mjs \
  --skills-dir docs/vertical-packs/skills \
  --skills-dir "$HOME/finddata/DAAS/.claude/skills" \
  --report /tmp/ability-investment-info-source-import-report.json
```

stdout 摘要（退出码 0，dry-run 无写副作用）：

```json
{
  "schema": "ability-import-summary/1",
  "mode": "dry-run",
  "totals": { "declared": 33, "ready": 2, "blocked": 31, "missingSkills": 120 },
  "report": "/tmp/ability-investment-info-source-import-report.json"
}
```

报告 `items[]` 目标项（`/tmp/ability-investment-info-source-import-report.json`）：

```json
{
  "id": "info-source-dashboard",
  "domain": "investment-research",
  "packId": "50Tp176hW0HYTTWXZbarKA",
  "version": "1.0.0",
  "status": "ready",
  "missingSkills": [],
  "skills": [
    "fd-daas-based-data-fetch",
    "fd-daas-fetch-data",
    "fd-datasource-akshare",
    "fd-daas-research",
    "fd-daas-brainstorm",
    "fd-daas-dashboard",
    "fd-daas-pdf",
    "fd-daas-entities-collection",
    "research-workflow",
    "fd-daas-entities-collection-creator",
    "fd-daas-indicators-creator",
    "fd-daas-indicators-collection-creator",
    "fd-daas-rules-creator",
    "fd-daas-dashboard-creator",
    "securities-market-structure-read"
  ],
  "mcpServers": [],
  "digest": "8baf5b203516a4ad9696372c1e9d7947fdc6a766381af39849f57363ed4762b5"
}
```

- `status=ready`、`missingSkills=[]`、`skills` 含全部 15 项（14 项 DAAS 既有 + 1 项本次新增）。
- 报告全局 `ready 2 / blocked 31`：除本包补齐的 `info-source-dashboard` 外，仅本工作树基线已有的 `gov-politics/source-readiness-monitoring` 为 ready；其余仍缺技能的 ability 如实保持 `blocked`，未生成占位技能，不属于本包验收范围。

### manifest 校验

同一命令加 `--out /tmp/ability-investment-info-source-manifests.json` 导出 ready manifest，再以 `packages/facet-kernel/src/ability.js` 的 `validateAbilityManifest` 校验：

```text
info-source-dashboard@1.0.0 validateAbilityManifest => { ok: true, errors: [] }
manifest skills 15 项；digest 重算 8baf5b203516a4ad9696372c1e9d7947fdc6a766381af39849f57363ed4762b5 与报告一致
securities-market-structure-read 内嵌内容与 SKILL.md 文件逐字节一致（content matches file: true）
```

### 技能 front matter / 占位符检查

```text
front matter name = "securities-market-structure-read"（与目录名一致）
description 非空（156 字符）
占位符标记扫描（同 no-placeholder-markers 口径）：无命中（placeholder=false）
```

## 3. 导入器回归单测

命令：

```bash
node --test scripts/test-ability-domain-import.mjs
```

实际结果：`tests 8 / pass 8 / fail 0`（退出码 0，约 2.1s）。

## 4. 线上 apply 留待集成后执行

本包只做 dry-run 与仓内验证，**未执行** `--apply`、未发布任何 ability 版本、未改动 `web/public/domains.json` / `objects/skills-catalog.json` / `docs/ability-layer.md` / 历史台账。集成落地后按 `docs/ability-layer.md` §6 与 `docs/tide/sprints/fast-sprint-ability-layer/README.md`「集成后流程」统一执行：

```bash
node scripts/ability-domain-import.mjs --skills-dir docs/vertical-packs/skills \
  --skills-dir "$HOME/finddata/DAAS/.claude/skills" \
  --base-url <facet-url> --token "$TOKEN" --user <email> --groups creators --apply
```

并对 `investment-research/info-source-dashboard` 抽验 `POST /api/abilities/resolve`。

## 5. 改动范围

仅新增：`docs/vertical-packs/skills/securities-market-structure-read/SKILL.md`、本证据文档 `docs/tide/sprints/fast-sprint-ability-layer/evidence/info-source-dashboard.md`、Tide 必选 change-summary 对象 `docs/tide/sprints/run-ability-layer-rollout-20261230-021737-1/pkt-004-change-summary/instance.json`。未改动其他文件（`architecture_changed` 条件不命中，architecture-impact 对象不适用）。
