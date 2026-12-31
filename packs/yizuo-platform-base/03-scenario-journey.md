# 03 · 场景旅程

> 槽位：③ 场景旅程 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 项目 `yizuo-platform-base` ｜ canonical `yizuo-platform` ｜ 依据 `sources/domains.json#yizuo-platform` + `sources/product-blueprints/yizuo.yaml` v5

## 角色速记

| 角色 | 诉求 | 备注 |
|---|---|---|
| 产品拥有者（owner-developer） | 用一份蓝图说清产品为什么存在，不被执行细节淹没 | 产品蓝图 roles |
| 主理人（合并与发布） | 只合并有证据的 change，并能一眼看到故事级验收状态 | 产品蓝图 roles |
| 实施岗 | 拿到 change 就知道它服务哪条用户故事、验收判据是什么 | 产品蓝图 roles |
| 验证岗 | 证据能挂回具体场景，unknown 不被当成 pass | 产品蓝图 roles |
| AI Agent / Harness | 经登记入口/MCP 调用领域能力，不越过 allowTools 与边界 | 目录 faces：— |
| 人（评审/交付） | 读同一份 canonical 真源，验收带来源的结果 | 评审页 + Git diff |

## 主场景 S1 · 一次领域请求从入口到交付

| 步骤 | 动作 | 产出 / 判定 |
|---|---|---|
| 1 | 用户提出请求：在壹座里用「法律」角色开一个 workspace，看看首配装了什么。 | 入口 `壹座`（access=login，state=surface-only） |
| 2 | 系统装配领域能力：packs 1 | 能力面与工具面按目录登记装配 |
| 3 | 执行步骤：提出一句该领域的请求 → agent 调用该领域登记的工具 | stage：`intake_grounded` → `capability_assembled` |
| 4 | 取证：返回带出处/来源的结果 | 目录证据： |
| 5 | 交付：按角色装配 workspace：套装、专家与首屏 | 期望结果：唯一能按角色装配 workspace（套装+专家+首屏）、实例化智能体团队值守、权限由统一 RBAC 裁决且工作面与运行记录可查可结算的 AI 执行底座。；stage：`artifact_ready` → `delivered` |

## 失败场景（必须能收场，不许静默成功）

### S2 · 缺凭据 / 通道未开 / 上游失败 → `blocked`
- 触发：入口状态为 `state=surface-only`、`access=login`、`externalLinkAllowed=false`；或凭据缺失/上游不可达。
- 收场：明确标注阻断原因与所需通道；不得伪造成功结果或把目录口径当线上回执。

### S3 · 越界请求 → `out_of_scope`
- 边界：内部试用，需邀请；没有公开 demo
- 边界：能力边界以实际返回与凭据为准
- 不适用人群：只需要通用聊天的人；要求平台替代专业判断的人
- 收场：退回并指向合法边界；不得在域外承诺结果。

### S4 · 证据 stale / 无来源 → `degraded`
- 目录未标 stale，但引用前仍须按日期复核；过期即标 `degraded`，不得写「最新实测」。
- 收场：显式标注 stale/未取得原因与日期，不补造数字或回执。

### S5 · 无 demo / 无线上回执 → 标缺口，不伪装已跑通
- 现状：目录未提供 demo.prompt（或 demo 为空），先记缺口。
- 收场：需要端到端回执时，必须实际访问入口/工具并留时间、命令、输出摘要；未跑前只能标「文档口径」。

### S6 · 源漂移 → 重跑提取器再判定
- 触发：`sources/domains.json` 或 `sources/product-blueprints/yizuo.yaml` 快照与当前仓库不一致。
- 收场：运行 `python3 tools/extract_domain_sources.py --check`；不一致时重新提取、重生成 pack 并升 rev。

## 状态与口径引用

- 阶段状态 / 结果状态：`05-glossary-and-rules.yaml` 的 `stage_status` / `outcome_status`。
- 交付图：`02-delivery-map.yaml`（5 站与出口）；评审页：`00-pack-review.html`。
