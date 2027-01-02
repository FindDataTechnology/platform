# 03 · 场景旅程 · 法律领域解决方案（识律）

> 领域 `legal` ｜ 项目 `legal-solution` ｜ 更新 2026-12-28 ｜ 状态 draft ｜ 对应 `02-delivery-map.yaml` 主链路

## 角色速记

| 角色 | 是谁 | 常见入口 | 默认 care 的事 |
|---|---|---|---|
| **律师 / 企业法务** | 专业用户，日常查法条、审合同、跑诉讼流程 | 千面（FACET）领域页、识律 web、MCP、法律事项工作台 | 出处、效力状态、效率、可导出复核 |
| **普通用户** | 遇到消费、人身、治安、婚姻家事问题的非专业人士 | 领域页 → `识律 · 法律自助` | 说人话、步骤清楚、何时找律师 |
| **AI agent / harness** | 通过能力目录发现并调用能力的调用方 | `#/abilities`、MCP 网关 | 能力稳定可枚举、语义不漂移 |
| **复核者 / 运营** | 领域 owner、合规与运营 | 法律事项工作台、领域看板、`/solution` | 引证可回访、失败可见、数据新鲜 |

## 主场景 A · 律师查一条法条的现行效力（`legal-research`）

| 步骤 | 角色动作 | 系统动作 | 产物 | 异常分支 |
|---|---|---|---|---|
| 1 | 在领域页/识律问：「行政处罚法第三十二条关于从轻、减轻处罚的规定」 | 路由到 `legal-research`，装配工作台 pack（agent `lex-legal-workbench` + toolkit `legal-research`） | 能力选择记录 | 意图模糊 → `need_clarification` 追问 |
| 2 | — | 调 `fd-legal-search-mcp`：`law_search` / `law_reference` / `law_semantic_search`；必要时 `fd-find-data-business-mcp.law_search` | 法条全文与出处 | 工具未连接 → `degraded_no_tool`，声明并停 |
| 3 | — | `authority_verify` 核验效力，回填 `provenance`（`source` / `stable_id` / `as_of`）与 `ok / warn / fail / unverified` | 带效力状态的法条卡 | 核验 `warn/fail/unverified` → 标注风险，不写成现行有效 |
| 4 | 律师读结论并点击回访原条目 | 返回结构化答案 + 出处；若超过 90 天标 `stale` | 可回访引用 | 原文打不开 → `blocked`，说明原因 |
| 5 | — | 进入交付/复核状态 | `done`（信息完整）或 `needs_human_review` | 效力有争议 → 建议人工复核 |

> 冒烟判据：demo prompt「查《中华人民共和国行政处罚法》第三十二条关于从轻、减轻处罚的规定，给出来源与效力状态。」应返回来源 `fd-legal-search-mcp/law_reference` 与 `as_of`；`domains.json` 的 `solves[0]` 记录了 2026-09-09 的旧读数（截至 2026-12-06 已 88 天，故标 `stale`）。

## 主场景 B · 法务审查一份合同并导出 Word 修订稿（`contract-review` / `litigation-docs`）

| 步骤 | 角色动作 | 系统动作 | 产物 | 异常分支 |
|---|---|---|---|---|
| 1 | 进入法律事项工作台 `law-workbench`（`/workspace`）建事项「买卖合同审查」 | 生成 matter（例：`mt_04efdd40e9a04e11`，title「内部验收 · 线上 LLM 端到端验证」） | 事项记录 | 未登录 → 401，提示登录 |
| 2 | 上传合同文本（≤ 2 份起测） | 抽取文本，检查 `materials_extracted` | 材料抽取记录 | 材料缺失 → 不进入审查，提示补材料 |
| 3 | 发起 `review_table` / `batch_review`（批量上限 120 格） | 调工作台 pack：`contract-review-cn`、`litigation-drafting`、`evidence-card-organizer` 等 | 审查表（风险点 + 依据 + 引证） | 依赖服务超时 → 运行 `error`，不伪造结果（见反例 R1） |
| 4 | 在审查表里看逐条风险、回访法条、勾选修改建议 | 引证核验 + 生成修订对比 | 修订建议 + 引证清单 | 引证失败 → `needs_human_review` |
| 5 | 导出 | 生成 md/docx 报告、csv 引证清单、zip 交付包（manifest: 尺寸 + sha256）、Word 修订稿（`w:ins` + 批注 + 引证核验表） | 交付物包 | 导出失败 → 保留事项内状态，可重试 |

## 主场景 C · 普通人被消费者纠纷 / 治安纠纷卡住（`legal-selfhelp`）

| 步骤 | 角色动作 | 系统动作 | 产物 | 异常分支 |
|---|---|---|---|---|
| 1 | 在领域页选 `法律自助`，用口语描述：商家不退款、被殴打、交通/人身损害、婚姻家事等 | `selfhelp-router` 路由到自助 pack（agent `lex-selfhelp-advisor`） | 自助接待回复 | 问题明显需要执业律师 → 说明边界并建议找律师（`out_of_scope`） |
| 2 | 补充金额、时间、聊天记录、票据等 | `consumer-penalty-calculator` / `injury-compensation-calculator` / `public-security-response` / `assault-liability` / `marriage-family-workflow` 选相应技能 | 计算口径、应对步骤、取证清单 | 金额/日期缺失 → 追问（`need_clarification`），不猜 |
| 3 | 需要时生成和解协议或文书草稿 | `settlement-agreement` / `litigation-drafting` + `evidence-card-organizer` | 可编辑草稿 + 证据卡 | 超出自助范围 → 明确告知，不硬给结论 |
| 4 | 决定自行处理或找律师 | 汇总建议 + 风险提示 | 自助行动清单 | — |

## 失败场景 D · 线上 LLM 端到端运行超时（真实发生）

**背景**：`legal-workspace-llm-e2e.json`（as_of `2026-12-26T18:16:18+00:00`，status `fail`）记录：事项 `mt_04efdd40e9a04e11`「内部验收 · 线上 LLM 端到端验证（2026-12-27）」、因由「买卖合同」、2 份文本已抽取；`review_table` 与 `batch_review` 两次运行均 `error: The read operation timed out`；`materials_extracted` 一项通过。

| 步骤 | 发生什么 | 系统行为 | 应当的终态 |
|---|---|---|---|
| 1 | 材料抽取成功 | 继续 | 通过 |
| 2 | 调 LLM 审查接口超时 | 运行记 `error`，不写回假审查表 | `failed`（可重试） |
| 3 | 上层展示 | 看板/事项显示未完成与失败原因；`/solution` 验证页 `overall=attention`，`counts pass 4 / fail 1 / warn 1 / blocked 1` | 不应报成功，不应把旧结果当新结果 |

**修复方向**：见 `08-roadmap-and-risks.md` R1（LLM 队列 429 / 读超时 → 重试与队列容量治理；评测证据需新日期重跑）。

## 跨场景的边界动作

- **不猜**：法条、金额、时限、裁判结果不给「凭印象」的答案；必须工具取证。
- **不越权**：正式法律意见、胜诉率预测、代签文书 → `out_of_scope`。
- **不静默降级**：工具不可用、缺凭据、原文打不开 → 显式声明并给用户可执行的下一步。
- **不把内部件交出去**：材料原文、凭证、作者邮箱、内部跑批细节只留在内部系统；交付物只给脱敏后的结果与证据链。