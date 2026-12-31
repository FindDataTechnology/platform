# 01 · 项目一页纸

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 领域 `law-workbench`（知验台（法律事项工作台） · 识律 Lex）｜ 项目 `law-workbench-matters` ｜ canonical domain `law-workbench`
> 产品蓝图 `sources/product-blueprints/law-workbench.yaml`（v7, 2026-12-27）｜ 目录快照 `sources/domains.json#law-workbench`（2026-12-26T21:35:20+00:00）

## 一句话定位
**知验台 · 法律事项工作台**：法律从业者在同一个工作台里按事项收材料、跑审查表、逐条核验引证、导出可交付的 审查报告与 Word 修订稿；批量材料、垂直行业包、企业合规自查与 Skills 模板开箱即用， 每条结论都能回溯到引证核验结果。

- 目录定位：按事项收材料、跑审查表、核引证，导出审查报告与 Word 修订稿
- 差异化：唯一把法律事项材料、审查表、引证核验、行业包/合规模块与可交付 Word 修订稿/交付包收在同一个工作台的法律事项产品面。

## 为什么做（Problem）
法律审查工作散在聊天、Word 与表格里：材料没有事项归档，审查结论不成表，引证核验 要人工回查法条，交付时还要手工拼报告/修订稿/引证清单；B 端批量纠纷与企业合规自查 缺少可复用的行业包与清单。law-bench 原有能力偏合同评测与起草，缺少面向律师日常的 良律工作台（Matter Workspace）产品面（2026-12-25 两轮交付）。

- 目录口径：法律审查工作散在聊天、Word 与表格里：材料没有事项归档，审查结论不成表，引证核验要人工回查法条，交付还要手工拼报告与修订稿；企业法务批量过合同缺少可复用的行业包与合规清单。

## 给谁做（Roles）
| 角色 | 想要什么 |
|---|---|
| 律师 | 按事项收材料、跑审查表、核验引证并导出报告与修订稿直接交付 |
| 企业法务 | 用行业包和合规自查清单批量过合同、做自查，并把清单沉淀成团队技能 |
| AI agent | 经 JSON API 调事项/材料/运行/导出/行业包/合规/技能模板，结果可机器消费 |

- 适合：律师与企业法务；需要批量合同审查与合规自查的团队；通过 JSON API 调事项/材料/运行/导出的 AI agent
- 不适合：需要正式法律意见或裁判预测的人；需要 Word/WPS 原生加载项的人

## 做成什么样（Outcomes）

### 产品蓝图判据

- **O1** 一个事项归集材料、审查运行与技能；运行记录可回看，不随会话丢失
- **O2** 审查表逐条结论 + 引证核验（ok/warn/fail/unverified）统计与风险提示
- **O3** 可交付：审查报告（md/docx）、引证清单 csv、Word 修订稿（w:ins 修订+批注+引证核验表）、交付包 zip（manifest 带 size/sha256）
- **O4** 多文件批量审查（单次上限 120 格）并批量导出 csv
- **O5** 6 个垂直行业包、6 个合规模块（每项带法条依据）、6 个技能模板开箱即用；Skills 可编辑（owner 才可改）

### 目录口径

- 一个事项归集材料、审查运行与技能，运行记录可回看，不随会话丢失
- 审查表逐条结论 + 引证核验（ok/warn/fail/unverified）统计与风险提示
- 导出审查报告（md/docx）、引证清单 csv、Word 修订稿（修订+批注+引证核验表）与交付包 zip（manifest 带 size/sha256）
- 多文件批量审查（单次上限 120 格）并批量导出 csv
- 6 个垂直行业包、6 个合规模块、6 个技能模板开箱即用；Skills 可编辑（owner 才可改）

## 边界（Out of scope）

- 不出具正式法律意见或裁判预测；审查报告与修订稿标注「AI 辅助审查材料，不构成正式法律意见」，引用前须人工复核
- 不做 Office 原生加载项：Word/WPS 以修订稿 docx（修订+批注+引证核验表）导出交付，不是原生 add-in
- 需要登录（匿名访问工作台返回 401）；技能编辑仅 owner 可改，不承诺多租户计费或跨 owner 协作
- 不做 Office 原生加载项（不做 Word/WPS add-in）：文档处理走文件级通用方案——DOCX 按 OOXML 直接读写，输出 w:ins 修订 + 批注 + 引证核验表，任何编辑器可直接打开；PDF/文本走解析，不绑定客户端
- 合规自查清单为通用法律要点（6 模块各带法条依据），不替代审计/认证机构的合规结论，法条现行性由人工确认
- 不新增检索协议或语料：检索/引证核验复用 fd-legal-search-mcp，关系图谱复用 fd-legal-kg，不在本工作台另立数据源

## 关键假设与数字

| 项 | 值 |
|---|---|
| canonical 领域 / 条线 | `law-workbench` · 识律 Lex（`lex`） |
| 可见性 / 状态 / 访问 | public / clickable / auth |
| 入口 | 知验台（web · https://zhiyantai.finddatatech.cloud/workspace） |
| 蓝图版本 / 更新 | v7 / 2026-12-27（product-blueprint/v1） |
| 蓝图 outcomes / roles / 用户故事 | 5 / 3 / 9 |
| 目录能力面 / included | faces 1（web） · packs 1 / skills 1 / MCP 2 |
| 目录 solves 证据 | 3 条（stale 0 条） |
| status.last_verified | 2026-12-26 |
| demo 输入 | 有 prompt |

**关键假设**：本素材包冻结 `sources/domains.json`（快照）与产品蓝图快照，用于人机同读的规划与验收依据；线上实时状态、凭据与入口可用性以源服务实测为准，不把本包当作线上回执。

## 人机同读约定

- **Agent 读**：`index.yaml` → 01/02/03/04/05/06/07/08 的 canonical 文本；路由只看 `index.yaml` 的 `summary/readIf`。
- **人读**：`00-pack-review.html`（单页评审页，含可缩放交付图/能力图）；图/HTML 均由源重建，不可当唯一真源。
- **变更**：改源 → 槽位 rev+1 并登记 `revHistory` → `render-views.mjs` → `check-pack.mjs` → `build-review.mjs`。

## 真源与复跑

```bash
python3 tools/extract_domain_sources.py --check
python3 packs/law-workbench-matters/06-golden-samples/verify-golden.py
node render-views.mjs packs/law-workbench-matters
node build-review.mjs packs/law-workbench-matters
node check-pack.mjs packs/law-workbench-matters
```

来源：`sources/domains.json#law-workbench` · `sources/product-blueprints/law-workbench.yaml`（v7）· sha256 见 `06-golden-samples/source-index.json`。
