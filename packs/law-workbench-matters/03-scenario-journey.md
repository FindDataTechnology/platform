# 03 · 场景旅程

> 槽位：③ 场景旅程 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 项目 `law-workbench-matters` ｜ canonical `law-workbench` ｜ 依据 `sources/domains.json#law-workbench` + `sources/product-blueprints/law-workbench.yaml` v7

## 角色速记

| 角色 | 诉求 | 备注 |
|---|---|---|
| 律师 | 按事项收材料、跑审查表、核验引证并导出报告与修订稿直接交付 | 产品蓝图 roles |
| 企业法务 | 用行业包和合规自查清单批量过合同、做自查，并把清单沉淀成团队技能 | 产品蓝图 roles |
| AI agent | 经 JSON API 调事项/材料/运行/导出/行业包/合规/技能模板，结果可机器消费 | 产品蓝图 roles |
| AI Agent / Harness | 经登记入口/MCP 调用领域能力，不越过 allowTools 与边界 | 目录 faces：web |
| 人（评审/交付） | 读同一份 canonical 真源，验收带来源的结果 | 评审页 + Git diff |

## 主场景 S1 · 一次领域请求从入口到交付

| 步骤 | 动作 | 产出 / 判定 |
|---|---|---|
| 1 | 用户提出请求：新建一个劳动合同审查事项，上传合同，跑试用期合法性审查表并核验法条引用。 | 入口 `法律事项工作台`（access=auth，state=clickable） |
| 2 | 系统装配领域能力：packs 1 / skills 1 / MCP 2 | 能力面与工具面按目录登记装配 |
| 3 | 执行步骤：创建事项并上传合同/材料（支持多文件） → 选择行业包、合规模块或技能模板，跑审查表或批量审查 | stage：`intake_grounded` → `capability_assembled` |
| 4 | 取证：逐条查看审查结论与引证核验，导出报告、Word 修订稿或交付包 | 目录证据： |
| 5 | 交付：一个事项归集材料、审查运行与技能，运行记录可回看，不随会话丢失 | 期望结果：唯一把法律事项材料、审查表、引证核验、行业包/合规模块与可交付 Word 修订稿/交付包收在同一个工作台的法律事项产品面。；stage：`artifact_ready` → `delivered` |

## 失败场景（必须能收场，不许静默成功）

### S2 · 缺凭据 / 通道未开 / 上游失败 → `blocked`
- 触发：入口状态为 `state=clickable`、`access=auth`、`externalLinkAllowed=true`；或凭据缺失/上游不可达。
- 收场：明确标注阻断原因与所需通道；不得伪造成功结果或把目录口径当线上回执。

### S3 · 越界请求 → `out_of_scope`
- 边界：不出具正式法律意见或裁判预测；审查报告与修订稿标注「AI 辅助审查材料，不构成正式法律意见」，引用前须人工复核
- 边界：不做 Office 原生加载项：Word/WPS 以修订稿 docx（修订+批注+引证核验表）导出交付，不是原生 add-in
- 不适用人群：需要正式法律意见或裁判预测的人；需要 Word/WPS 原生加载项的人
- 收场：退回并指向合法边界；不得在域外承诺结果。

### S4 · 证据 stale / 无来源 → `degraded`
- 目录未标 stale，但引用前仍须按日期复核；过期即标 `degraded`，不得写「最新实测」。
- 收场：显式标注 stale/未取得原因与日期，不补造数字或回执。

### S5 · 无 demo / 无线上回执 → 标缺口，不伪装已跑通
- 现状：目录有 demo.prompt，但仍只是文档口径，未在本包内复跑。
- 收场：需要端到端回执时，必须实际访问入口/工具并留时间、命令、输出摘要；未跑前只能标「文档口径」。

### S6 · 源漂移 → 重跑提取器再判定
- 触发：`sources/domains.json` 或 `sources/product-blueprints/law-workbench.yaml` 快照与当前仓库不一致。
- 收场：运行 `python3 tools/extract_domain_sources.py --check`；不一致时重新提取、重生成 pack 并升 rev。

## 状态与口径引用

- 阶段状态 / 结果状态：`05-glossary-and-rules.yaml` 的 `stage_status` / `outcome_status`。
- 交付图：`02-delivery-map.yaml`（5 站与出口）；评审页：`00-pack-review.html`。
