# industry-chain-analysis 技能补齐与 dry-run 证据（ability-layer fast sprint · pkt-003）

- 日期：2026-12-30
- 工作包：`pkt-003`（故事 `us-ability-investment-industry-chain`，domain `investment-research`，ability `industry-chain-analysis`）
- 仓库基线：`8f2fa5c0df0aa69302c060a216bac156aac8cc01`
- 证据范围：本包新增的 4 个技能与本地导入器 dry-run；线上 `--apply` / `resolve` 留待集成后按 `docs/ability-layer.md` §6 统一执行

## 1. 新增的四个技能（`docs/vertical-packs/skills/`）

| 技能目录 | SKILL.md 路径 | 数据范围与只读边界要点 |
| --- | --- | --- |
| `securities-quote-whitelist-read` | `docs/vertical-packs/skills/securities-quote-whitelist-read/SKILL.md` | 只读取白名单内标的的行情（代码 + 交易所精确准入，无白名单不取数，白名单外标的跳过并说明）；每个报价带数值、单位/币种、交易日期、复权口径、来源工具；**禁止越出白名单或编造/估算报价**；缺数据写「未取得」+ 原因 + 复核路径 |
| `corporate-business-composition-read` | `docs/vertical-packs/skills/corporate-business-composition-read/SKILL.md` | 按**业务（行业）/ 产品 / 地区**三个维度读取收入与毛利构成；逐表逐行标注**报告期**（报告期末 + 年报/半年报/季报）与**口径**（合并/母公司、营业收入/主营业务收入、分部口径、审计状态、币种单位、可比性提示）；合计交叉核对；缺数据如实说明并给复核路径，不摊派、不估算 |
| `corporate-financial-indicators-read` | `docs/vertical-packs/skills/corporate-financial-indicators-read/SKILL.md` | 每个指标必须给出**指标定义**（公式、分子/分母、口径版本）、**报告期**（年报/半年报/季报、单季/累计、时点/期间）与**来源**（来源工具 + 规则集/变量名 + 数据期数）；先定义后取数；多来源冲突并列展示；缺数据如实说明并给复核路径 |
| `corporate-financial-statements-read` | `docs/vertical-packs/skills/corporate-financial-statements-read/SKILL.md` | **三表联动**核对（净利润 ↔ 经营现金流、收入 ↔ 应收/合同负债、成本 ↔ 存货/应付、资本开支 ↔ 长期资产、财务费用 ↔ 有息负债、净利润 ↔ 未分配利润、表内恒等式）；**同比/环比**口径（含累计↔单季换算算式、基期为负/零处理、季节性提示）；**异常与局限**说明（逐条线索 + 依据 + 复核路径）；缺数据如实说明并给复核路径 |

四个 SKILL.md 的 front matter：`name` 与目录名一致、`description` 非空，全文无占位符标记（与对象模板 `no-placeholder-markers` 同口径，脚本校验见 §3）。

## 2. dry-run 命令与实际结果

新增技能前（同一命令基线）：`industry-chain-analysis` 为 `status=blocked`，`missingSkills` 恰为 `["securities-quote-whitelist-read","corporate-business-composition-read","corporate-financial-indicators-read","corporate-financial-statements-read"]`，`skills` 为 7 项。

新增技能后实际执行（在 `pkt-003` 工作树根目录）：

```bash
node scripts/ability-domain-import.mjs \
  --skills-dir docs/vertical-packs/skills \
  --skills-dir "$HOME/finddata/docs/wire-presets/skills" \
  --report /tmp/ability-investment-industry-chain-import-report.json
```

stdout 摘要（exit code 0，dry-run 无写副作用）：

```json
{
  "schema": "ability-import-summary/1",
  "mode": "dry-run",
  "totals": { "declared": 33, "ready": 15, "blocked": 18, "missingSkills": 64 },
  "report": "/tmp/ability-investment-industry-chain-import-report.json"
}
```

报告 `items[]` 中目标项（`/tmp/ability-investment-industry-chain-import-report.json`）：

```json
{
  "id": "industry-chain-analysis",
  "domain": "investment-research",
  "packId": "egaYyOaZVTf0FWlLvaGAQA",
  "version": "1.0.0",
  "status": "ready",
  "missingSkills": [],
  "skills": [
    "industry-chain-analysis",
    "panel-econometrics",
    "corporate-fundamental-analysis",
    "chain-mapping",
    "chain-transmission",
    "chain-beneficiary",
    "chain-watch",
    "securities-quote-whitelist-read",
    "corporate-business-composition-read",
    "corporate-financial-indicators-read",
    "corporate-financial-statements-read"
  ],
  "digest": "1068e05983806d2ea5b0bbcbf634d9e1ea42f5664c0ea74d5dbef378c6852ef8"
}
```

- `status=ready`、`missingSkills=[]`、`skills` 含全部 11 项（7 项 wire-presets 既有 + 4 项本次新增）。
- 报告全局 `ready 15 / blocked 18`：其它仍缺技能的 ability 如实保持 `blocked`，未生成占位技能，不属于本包验收范围（例如 investment-research 的 `info-source-dashboard` 仍 blocked）。

## 3. 判定与验证记录

| 检查 | 命令 | 真实结果 |
| --- | --- | --- |
| dry-run 报告 | `node scripts/ability-domain-import.mjs --skills-dir docs/vertical-packs/skills --skills-dir "$HOME/finddata/docs/wire-presets/skills" --report /tmp/ability-investment-industry-chain-import-report.json` | exit 0；`industry-chain-analysis` status=ready、missingSkills=[]、skills 11 项、digest `1068e059…` |
| manifest 校验 | 导出 ready manifests（`--out /tmp/ability-investment-industry-chain-manifests.json`）后调用 `validateAbilityManifest` | `{ ok: true, errors: [] }`；manifest id=`industry-chain-analysis`、version=`1.0.0`、skills 11 项；digest 与报告一致（导入器生成时也调用同一校验，失败会非零退出） |
| front matter / 占位符 | 对四个 SKILL.md 解析 front matter 并扫描占位符标记（与 `no-placeholder-markers` 同口径） | 四项 `name` 均与目录一致、`description` 非空（144–160 字符）、`placeholder=false` |
| 导入器回归单测 | `node --test scripts/test-ability-domain-import.mjs` | `tests 8 / pass 8 / fail 0`（约 2.2s，exit 0） |

## 4. 线上 apply 状态

- 按 fast-sprint 并行边界，本包**未执行** `--apply`，不写生产凭据、不改线上状态。
- 线上导入与 `POST /api/abilities/resolve` 抽验留待集成后统一按 `docs/ability-layer.md` §6 的流程执行（只对 ready 项发布）。

## 5. 改动范围

- 新增四个技能目录（各含 `SKILL.md`）：
  - `docs/vertical-packs/skills/securities-quote-whitelist-read/SKILL.md`
  - `docs/vertical-packs/skills/corporate-business-composition-read/SKILL.md`
  - `docs/vertical-packs/skills/corporate-financial-indicators-read/SKILL.md`
  - `docs/vertical-packs/skills/corporate-financial-statements-read/SKILL.md`
- 新增本证据文档：`docs/tide/sprints/fast-sprint-ability-layer/evidence/industry-chain-analysis.md`
- 补全 Tide 必选 change-summary 对象：`docs/tide/sprints/run-ability-layer-rollout-20261230-015425-1/pkt-003-change-summary/instance.json`
- 未修改 `web/public/domains.json`、`objects/skills-catalog.json`、`product-blueprints/`、其它技能目录或共享文档。