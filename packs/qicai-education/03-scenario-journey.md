# 03 · 场景旅程

> 槽位：③ 场景旅程 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 项目 `qicai-education` ｜ canonical `education` ｜ 依据 `sources/domains.json#education` + `sources/product-blueprints/education.yaml` v5

## 角色速记

| 角色 | 诉求 | 备注 |
|---|---|---|
| 教师与教研团队 | 检索时直接看到每条素材的许可层与可回访来源，必要时订阅盯梢，不必逐个平台判断版权 | 产品蓝图 roles |
| AI agent | 经只读 MCP 读到与网页同一份素材记录，不复制第二份数据、不触碰订阅写面 | 产品蓝图 roles |
| 目录维护者 | 商业平台只登记元数据与外链的纪律落在编目流程里，订阅表与素材表隔离 | 产品蓝图 roles |
| AI Agent / Harness | 经登记入口/MCP 调用领域能力，不越过 allowTools 与边界 | 目录 faces：product、product、gateway_mcp、gateway_mcp、gateway_mcp、facet_pack、facet_pack |
| 人（评审/交付） | 读同一份 canonical 真源，验收带来源的结果 | 评审页 + Git diff |

## 主场景 S1 · 一次领域请求从入口到交付

| 步骤 | 动作 | 产出 / 判定 |
|---|---|---|
| 1 | 用户提出请求：在启材检索「初中物理」的许可素材，给出来源与许可层。 | 入口 `启材 · 教育素材目录`（access=none，state=surface-only） |
| 2 | 系统装配领域能力：packs 2 / skills 6 / MCP 3 | 能力面与工具面按目录登记装配 |
| 3 | 执行步骤：提出一句该领域的请求 → agent 调用该领域登记的工具 | stage：`intake_grounded` → `capability_assembled` |
| 4 | 取证：返回带出处/来源的结果 | 目录证据： |
| 5 | 交付：每条素材带许可层、可回访来源与采集时间，人与智能体读同一份记录 | 期望结果：你会看到带许可层、来源与采集时间的素材列表。；stage：`artifact_ready` → `delivered` |

## 失败场景（必须能收场，不许静默成功）

### S2 · 缺凭据 / 通道未开 / 上游失败 → `blocked`
- 触发：入口状态为 `state=surface-only`、`access=none`、`externalLinkAllowed=false`；或凭据缺失/上游不可达。
- 收场：明确标注阻断原因与所需通道；不得伪造成功结果或把目录口径当线上回执。

### S3 · 越界请求 → `out_of_scope`
- 边界：商业平台只存元数据与外链，不取正文
- 边界：学习页 /learn 使用匿名 cookie 轻量身份，不是账号体系；掌握度只来自作答证据，不承诺提分或替代教师判断
- 不适用人群：只需要通用聊天的人；要求平台替代专业判断的人
- 收场：退回并指向合法边界；不得在域外承诺结果。

### S4 · 证据 stale / 无来源 → `degraded`
- 目录未标 stale，但引用前仍须按日期复核；过期即标 `degraded`，不得写「最新实测」。
- 收场：显式标注 stale/未取得原因与日期，不补造数字或回执。

### S5 · 无 demo / 无线上回执 → 标缺口，不伪装已跑通
- 现状：目录有 demo.prompt，但仍只是文档口径，未在本包内复跑。
- 收场：需要端到端回执时，必须实际访问入口/工具并留时间、命令、输出摘要；未跑前只能标「文档口径」。

### S6 · 源漂移 → 重跑提取器再判定
- 触发：`sources/domains.json` 或 `sources/product-blueprints/education.yaml` 快照与当前仓库不一致。
- 收场：运行 `python3 tools/extract_domain_sources.py --check`；不一致时重新提取、重生成 pack 并升 rev。

## 状态与口径引用

- 阶段状态 / 结果状态：`05-glossary-and-rules.yaml` 的 `stage_status` / `outcome_status`。
- 交付图：`02-delivery-map.yaml`（5 站与出口）；评审页：`00-pack-review.html`。
