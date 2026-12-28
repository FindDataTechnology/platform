# 01 · 项目一页纸 · 法律领域解决方案（识律）

> 领域 `legal` ｜ 项目 `legal-solution` ｜ 对应 FACET 领域 `serious-text`（识律）｜ 蓝图 `sources/product-blueprints/serious-text.yaml`（v8, 2026-12-27）｜ 素材包 v2 ｜ 更新 2026-12-28 ｜ 状态 draft

## 一句话

法律领域解决方案 = **2 个 Agent Pack × 8 个 Ability × 27 个 Skill 席位（去重 25）× 1 个 Toolkit**：用户按任务选 ability（7 个专业 + 1 个自助），系统再装配到 `识律 · 法律工作台` 或 `识律 · 法律自助` 的 agent/skill/toolkit/MCP 上，所有引用带出处与效力状态，交付前留人工复核门。

## 为什么做

- **旧模型把「子领域」拆成 8 个套件、把 skill 绑成不同角色 agent**，用户看到 8 个相似入口，不知道选哪个；领域团队维护 8 份重复 agent prompt 与 pack 绑定，难以演进。
- **新模型把任务能力沉淀为 Ability 层**：pack 只保留 2 个交付壳（专业工作台 / 普通人自助），ability 作为可浏览、可筛选、可校验的目录层；skill/MCP/workflow 都归到 ability 下。
- **可信性来自证据链**：法律输出不是「答得像」，而是每条法条 / 类案 / 政策都能回到原文与效力状态（`authority_verify`：`ok/warn/fail/unverified`），重大事项明确交回执业律师。

## 给谁做 / 解决什么

| 角色 | 入口 | 核心诉求 | 对应 ability |
|---|---|---|---|
| 律师 / 企业法务 | FACET 领域页 `#/domains/serious-text`、识律 web、MCP | 检索与效力核查、合同审查、诉讼流程与文书、刑事/劳动、政策解读 | `legal-research`、`contract-review`、`civil-litigation`、`criminal-defense`、`labor-compensation`、`litigation-docs`、`policy-interpretation` |
| 普通用户 | `识律 · 法律自助` pack / 领域入口 | 用口语问消费维权、人身损害、治安应对、婚姻家事、和解与文书草稿 | `legal-selfhelp` |
| AI agent / harness | FACET 能力目录 `#/abilities`、MCP 网关 | 找到唯一可调用的 ability / pack / skill，不猜、不漂移 | 8 个 ability 全部可由目录读模型解析 |
| 复核者 / 运营 | 知验台工作台（`law-workbench` 领域）、领域看板、`/solution` 验证页 | 看事项、运行、引证核验、交付物与证据新鲜度 | `serious-text-board`、`/api/solutions/serious-text/abilities`、`/api/solutions/legal/metrics` |

## Outcomes（可观测判据）

- **O1 · 入口可理解**：`https://facet.finddatatech.cloud/#/domains/serious-text` 展示 8 个 ability（`professional` 7 + `self-service` 1）；`/api/ability-catalog` summary 为 `domains:1, packs:2, packs_ready:2, abilities:8, skills:27, toolkits:1, unassigned_skills:0, unassigned_toolkits:0, issues:0`。
- **O2 · 任务可装配**：任一自然语言法律请求（检索 / 合同 / 民事 / 刑事 / 劳动 / 文书 / 政策 / 自助）能路由到 8 个 ability 之一；8 个 ability 的 `missingSkills`、`missingToolkits` 全为空。
- **O3 · 证据可追溯**：检索/引用输出含 `provenance`（`source` / `stable_id` / `as_of`）与效力状态；`authority_verify` 不是 `ok` 的条目不得写成现行有效；超过 90 天的证据标 `stale` 并可回访原条目。
- **O4 · 复杂事项可产出**：合同审查 → 风险清单 + 审查备忘录 + 修订对比表；诉讼九步 → 阶段清单 + 证据卡 + 文书草稿；批量审查 → 审查表/引证清单（csv）/报告（md/docx）与 Word 修订稿（`w:ins` + 批注 + 引证核验表）；交付包带 `manifest`（尺寸 + sha256）。
- **O5 · 边界可守住**：不出正式法律意见、不做胜诉率/裁判结果预测；重大人身、自由、财产或诉讼风险明确建议执业律师；工具不可用或缺凭据时走技能内降级路径并显式声明，不编造引用或结论。
- **O6 · 可运维可验收**：本包 `check-pack.mjs`（三段校验）、`render-views.mjs`、`build-review.mjs`、`06-golden-samples/verify-golden.py` 均可复跑并全绿；线上能力目录与金样本快照一致；全工作区 `check-workspace.mjs` 受并行包 WIP 影响时不作为本包唯一门槛；任何状态降级（fail / warn / blocked / stale）在材料里如实呈现。

## Out of scope（v0 不做）

- ❌ 不做正式法律意见、合规意见书签署、胜诉率或裁判结果预测。
- ❌ 不把 skill 绑定成 8 个角色 agent，不再按子领域拆多个 agent pack / 兼容包（旧 8 个套件已删，兼容包不留）。
- ❌ 不做 Word / WPS 原生加载项（add-in）或逐编辑器适配；DOCX 走 OOXML 直接读写（`w:ins` 修订 + 批注 + 引证核验表），任何编辑器可打开。
- ❌ 不替代通用数据取数面（`legal-text` 能力面只做法律与政务文本检索/文书引擎）；识律前端 `lex.finddatatech.cloud` 与检索服务不在本领域 agent pack 内重建。
- ❌ 不把内部凭证、用户材料原文或未脱敏个人信息写入素材包 / 金样本。
- ❌ 不把蓝图 / 看板当唯一事实源：线上状态以 `/api/ability-catalog` + `/api/solutions/serious-text/abilities` + 实际发布记录为准。

## 关键数字（2026-12-28 快照）

| 指标 | 数值 | 口径 |
|---|---|---|
| 领域 | 1 | FACET `serious-text`（识律） |
| Agent Pack | 2 | `识律 · 法律工作台`（`G9yCxgu9RYC1MeR-Ci500g`）、`识律 · 法律自助`（`kIWhSZNDno-jsOk1e5yoNg`） |
| Ability | 8 | professional 7 + self-service 1 |
| Skill 席位 | 27（去重 25） | API `summary.skills` 按 pack 计数：工作台 18 + 自助 9；共享 2：`evidence-card-organizer`、`litigation-drafting` |
| Toolkit | 1 | `legal-research`（法律检索与研究工具包） |
| MCP（工作台） | 4 | `fd-legal-search-mcp`、`fd-find-data-business-mcp`、`zhiyantai`、`fd-zhengxin` |
| MCP（自助） | 2 | `fd-legal-search-mcp`、`fd-find-data-business-mcp` |
| 未分配 / 漂移 | 0 / 0 | `unassigned_skills=0`、`unassigned_toolkits=0`、`issues=0` |

## 关键假设

- **A1**：FACET 的「领域解决方案」使用统一 ability 层，而不是一子领域一 pack；用户可通过 `#/abilities` 跨域找能力、通过 `#/domains/serious-text` 看该领域全部能力。
- **A2**：2 个 pack 是交付壳（agent + skills + MCP + 展示面），ability 是任务视角的聚合，可在不改 pack 的情况下重组（目录读模型生成，不在 pack 里写死）。
- **A3**：所有引用必须带可回访出处与效力状态；人工复核是产品流程的一部分，不是可选项。
- **A4**：当前 `sources/product-blueprints/serious-text.yaml` v8 仍描述旧 8 个 `packBindings` / 3 个面；本素材包以 2026-12-28 实时能力目录（`generated_at 2026-12-27T21:12:28Z`）为基线，蓝图 v9 对齐列入 N1（见 `08-roadmap-and-risks.md`）。
- **A5**：`law-workbench`（知验台 / 良律工作台）在 `sources/domains.json` 仍是独立领域登记（`backing.kind=none`），不纳入 `serious-text` Ability 读模型；v9 已为它单独建素材包 `law-workbench-matters`（`domains/law-workbench.yaml`，canonicalDomain `law-workbench`）。它作为事项工作台与复核面存在，与本包在事项/交付物上衔接但不混读模型。

## 变更

| 日期 | 版本 | 变更 |
|---|---|---|
| 2026-12-28 | v1 | 首版：2 pack / 8 ability / 27 skill / 1 toolkit / 4+2 MCP；对接 FACET ability 目录与 domain dossier。 |
| 2026-12-28 | v2 | 打磨：刷新 21:12Z 能力目录快照；更正 skill 计数（27 席位 / 去重 25，共享 2）；补 `law-workbench-matters` 独立素材包事实；验收陈述改为本包 gate（check-pack + verify-golden）。 |

## 读法（JSON / YAML 为什么手写、为什么短）

`02-delivery-map.yaml`、`05-glossary-and-rules.yaml`、`07-acceptance-rubric.yaml` 是**真源**（机器读 + 校验器读）；`03`、`08` 给人读；`04` 是可校验的能力/系统图模型。图文均由 `render-views.mjs` / `build-review.mjs` 派生，带源文件 hash 与 rev，防止「只改图不改源」。

## source

- 蓝图：`paas-tide@refs/remotes/gitee/main:product-blueprints/serious-text.yaml`（v8, 2026-12-27；快照 `sources/product-blueprints/serious-text.yaml` sha256 `d458a0d936c6…`）
- 能力目录读模型：`paas-tide:facet/domain-abilities.js`、`facet/solution-routes.js`（`GET /api/ability-catalog`、`GET /api/solutions/:id/abilities`）
- 领域目录：`paas-tide:web/public/domains.json`、`facet/web/public/domains.json`（`serious-text`、`law-workbench` 条目；快照 `sources/domains.json` sha256 `4bcb0e709963…`，`generatedAt 2026-12-26T21:35:20Z`）
- 线上快照：`06-golden-samples/golden-ability-catalog.json`（`generated_at: 2026-12-27T21:12:28.783Z`）；`golden-serious-abilities.json`（`2026-12-27T21:12:29.162Z`）
- Pack 快照：`06-golden-samples/golden-pack-manifests-summary.json`（`captured_at: 2026-12-28T05:12:00+08:00`，拉取自 `GET /api/packs/:id`）
- 离线校验：`python3 packs/legal-solution/06-golden-samples/verify-golden.py`
- 验证记录：`06-golden-samples/golden-legal-solution-verify.json`、`golden-legal-workspace-llm-e2e.json`（时间点记录；metrics 接口现需登录，匿名 401）