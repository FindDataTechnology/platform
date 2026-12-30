# 03 · 场景旅程

> 槽位：③ 场景旅程 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 项目 `wire-securities-trading` ｜ canonical `securities-trading` ｜ 依据 `sources/domains.json#securities-trading` + `sources/product-blueprints/securities-trading.yaml` v5

## 角色速记

| 角色 | 诉求 | 备注 |
|---|---|---|
| 模拟盘交易者 | 下市价单、看成交与持仓、随时复位重来，不占真实资金 | 产品蓝图 roles |
| 量化开发者 | 拿到带计算证据的确定性量化结果，能复核指标口径 | 产品蓝图 roles |
| 模拟交易套件维护者 | 把演示账户、账户隔离与复位路径保持在可用状态 | 产品蓝图 roles |
| AI Agent / Harness | 经登记入口/MCP 调用领域能力，不越过 allowTools 与边界 | 目录 faces：facet_pack、gateway_mcp、product |
| 人（评审/交付） | 读同一份 canonical 真源，验收带来源的结果 | 评审页 + Git diff |

## 主场景 S1 · 一次领域请求从入口到交付

| 步骤 | 动作 | 产出 / 判定 |
|---|---|---|
| 1 | 用户提出请求：登录模拟盘演示账户，查出账户摘要、持仓与最近成交。 | 入口 `模拟盘交易`（access=public，state=surface-only） |
| 2 | 系统装配领域能力：packs 1 / MCP 2 / tools 52 | 能力面与工具面按目录登记装配 |
| 3 | 执行步骤：注册或登录模拟账户，资金与持仓隔离 → 市价单进入撮合，返回成交与 fills | stage：`intake_grounded` → `capability_assembled` |
| 4 | 取证：量化工具按确定性口径计算并返回证据 | 目录证据： |
| 5 | 交付：注册即得模拟账户，市价单真实成交并返回成交价 | 期望结果：demo 返回结构化结果（字段与样例见 06-golden-samples/source-index.json）；stage：`artifact_ready` → `delivered` |

## 失败场景（必须能收场，不许静默成功）

### S2 · 缺凭据 / 通道未开 / 上游失败 → `blocked`
- 触发：入口状态为 `state=surface-only`、`access=public`、`externalLinkAllowed=false`；或凭据缺失/上游不可达。
- 收场：明确标注阻断原因与所需通道；不得伪造成功结果或把目录口径当线上回执。

### S3 · 越界请求 → `out_of_scope`
- 边界：当前没有实时行情，下单会返回 no_quote；只读账户/持仓/成交可用
- 边界：不接真实券商、不动真实资金
- 不适用人群：需要真实券商交易或实盘资金的团队；依赖实时行情做高频决策的团队
- 收场：退回并指向合法边界；不得在域外承诺结果。

### S4 · 证据 stale / 无来源 → `degraded`
- 目录未标 stale，但引用前仍须按日期复核；过期即标 `degraded`，不得写「最新实测」。
- 收场：显式标注 stale/未取得原因与日期，不补造数字或回执。

### S5 · 无 demo / 无线上回执 → 标缺口，不伪装已跑通
- 现状：目录有 demo.prompt，但仍只是文档口径，未在本包内复跑。
- 收场：需要端到端回执时，必须实际访问入口/工具并留时间、命令、输出摘要；未跑前只能标「文档口径」。

### S6 · 源漂移 → 重跑提取器再判定
- 触发：`sources/domains.json` 或 `sources/product-blueprints/securities-trading.yaml` 快照与当前仓库不一致。
- 收场：运行 `python3 tools/extract_domain_sources.py --check`；不一致时重新提取、重生成 pack 并升 rev。

## 状态与口径引用

- 阶段状态 / 结果状态：`05-glossary-and-rules.yaml` 的 `stage_status` / `outcome_status`。
- 交付图：`02-delivery-map.yaml`（5 站与出口）；评审页：`00-pack-review.html`。
