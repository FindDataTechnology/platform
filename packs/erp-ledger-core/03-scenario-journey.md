# 03 · 场景旅程

> 槽位：③ 场景旅程 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 项目 `erp-ledger-core` ｜ canonical `erp` ｜ 依据 `sources/domains.json#erp` + `sources/product-blueprints/erp.yaml` v6

## 角色速记

| 角色 | 诉求 | 备注 |
|---|---|---|
| 财务与对账人员 | 月底直接查账本回答「三方对没对上」，不用三张表手工追 | 产品蓝图 roles |
| 业务运营（订单/库存侧） | 下单与出入库动作自动过账，不用另建财务表 | 产品蓝图 roles |
| AI agent | 经 fd-erp-ledger-mcp 查余额与对账口径，全链可脚本化 | 产品蓝图 roles |
| AI Agent / Harness | 经登记入口/MCP 调用领域能力，不越过 allowTools 与边界 | 目录 faces：gateway_mcp、web、workspace |
| 人（评审/交付） | 读同一份 canonical 真源，验收带来源的结果 | 评审页 + Git diff |

## 主场景 S1 · 一次领域请求从入口到交付

| 步骤 | 动作 | 产出 / 判定 |
|---|---|---|
| 1 | 用户提出请求：查一下演示租户的科目余额，并解释订单、收款、库存三方如何对上。 | 入口 `ERP 板块`（access=public，state=surface-only） |
| 2 | 系统装配领域能力：packs 2 / skills 2 / MCP 2 | 能力面与工具面按目录登记装配 |
| 3 | 执行步骤：订单与外部事实进入事件流，缺过账规则就挂待补 → 规则确认后生成复式分录，借贷平衡由数据库约束 | stage：`intake_grounded` → `capability_assembled` |
| 4 | 取证：余额由分录重算，对账滩头只读对齐三方 | 目录证据： |
| 5 | 交付：行业无关的复式账本内核，科目余额可查 | 期望结果：demo 返回结构化结果（字段与样例见 06-golden-samples/source-index.json）；stage：`artifact_ready` → `delivered` |

## 失败场景（必须能收场，不许静默成功）

### S2 · 缺凭据 / 通道未开 / 上游失败 → `blocked`
- 触发：入口状态为 `state=surface-only`、`access=public`、`externalLinkAllowed=false`；或凭据缺失/上游不可达。
- 收场：明确标注阻断原因与所需通道；不得伪造成功结果或把目录口径当线上回执。

### S3 · 越界请求 → `out_of_scope`
- 边界：不提供资金池、代收代付或分账执行；资金走持牌通道
- 边界：开票/税务申报不自研、当前不提供
- 不适用人群：只需要开票/报税工具的团队；期望平台代收代付或执行资金的团队
- 收场：退回并指向合法边界；不得在域外承诺结果。

### S4 · 证据 stale / 无来源 → `degraded`
- 目录未标 stale，但引用前仍须按日期复核；过期即标 `degraded`，不得写「最新实测」。
- 收场：显式标注 stale/未取得原因与日期，不补造数字或回执。

### S5 · 无 demo / 无线上回执 → 标缺口，不伪装已跑通
- 现状：目录有 demo.prompt，但仍只是文档口径，未在本包内复跑。
- 收场：需要端到端回执时，必须实际访问入口/工具并留时间、命令、输出摘要；未跑前只能标「文档口径」。

### S6 · 源漂移 → 重跑提取器再判定
- 触发：`sources/domains.json` 或 `sources/product-blueprints/erp.yaml` 快照与当前仓库不一致。
- 收场：运行 `python3 tools/extract_domain_sources.py --check`；不一致时重新提取、重生成 pack 并升 rev。

## 状态与口径引用

- 阶段状态 / 结果状态：`05-glossary-and-rules.yaml` 的 `stage_status` / `outcome_status`。
- 交付图：`02-delivery-map.yaml`（5 站与出口）；评审页：`00-pack-review.html`。
