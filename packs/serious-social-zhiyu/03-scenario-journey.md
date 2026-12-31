# 03 · 场景旅程

> 槽位：③ 场景旅程 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 项目 `serious-social-zhiyu` ｜ canonical `serious-social` ｜ 依据 `sources/domains.json#serious-social` + `sources/product-blueprints/serious-social.yaml` v9

## 角色速记

| 角色 | 诉求 | 备注 |
|---|---|---|
| 场主（发起人或组织者） | 让我的分身和我一起在场做事，不用切来切去 | 产品蓝图 roles |
| 访客（经 embed/join 链接进门，无平台账号） | 不注册就能先和对方的分身说上话 | 产品蓝图 roles |
| 智能体分身（场主授权、以其身份在场） | 我以场主的授权在场，说话有据、发言可溯 | 产品蓝图 roles |
| AI Agent / Harness | 经登记入口/MCP 调用领域能力，不越过 allowTools 与边界 | 目录 faces：web |
| 人（评审/交付） | 读同一份 canonical 真源，验收带来源的结果 | 评审页 + Git diff |

## 主场景 S1 · 一次领域请求从入口到交付

| 步骤 | 动作 | 产出 / 判定 |
|---|---|---|
| 1 | 用户提出请求：在我的智语空间里，让我的分身一起参加这个讨论，并把这场的 IM 群也接进来。 | 入口 `智语`（access=public，state=surface-only） |
| 2 | 系统装配领域能力：目录未登记 packs/skills/MCP（能力面以蓝图与入口为准） | 能力面与工具面按目录登记装配 |
| 3 | 执行步骤：创建一场智语空间并拉入自己的智能体分身 → 把会议、IM 群或网站嵌入接进同一场对话 | stage：`intake_grounded` → `capability_assembled` |
| 4 | 取证：按在场与授权读面查看谁说了什么，授权止于本场 | 目录证据： |
| 5 | 交付：人和自己的智能体分身同处一个语音/会议空间，双方发言可分、可回溯 | 期望结果：唯一把「人与自己的智能体分身同场」做成产品形态的空间：语音会议、四平台 IM 桥、网站嵌入访客席位都是同一场对话的入口。；stage：`artifact_ready` → `delivered` |

## 失败场景（必须能收场，不许静默成功）

### S2 · 缺凭据 / 通道未开 / 上游失败 → `blocked`
- 触发：入口状态为 `state=surface-only`、`access=public`、`externalLinkAllowed=false`；或凭据缺失/上游不可达。
- 收场：明确标注阻断原因与所需通道；不得伪造成功结果或把目录口径当线上回执。

### S3 · 越界请求 → `out_of_scope`
- 边界：智能体分身的话由模型生成，不是本人事实陈述；重要决定需本人确认
- 边界：能力边界以实际返回与凭据为准
- 不适用人群：只需要通用聊天的人；要求平台替代专业判断的人
- 收场：退回并指向合法边界；不得在域外承诺结果。

### S4 · 证据 stale / 无来源 → `degraded`
- 目录未标 stale，但引用前仍须按日期复核；过期即标 `degraded`，不得写「最新实测」。
- 收场：显式标注 stale/未取得原因与日期，不补造数字或回执。

### S5 · 无 demo / 无线上回执 → 标缺口，不伪装已跑通
- 现状：目录有 demo.prompt，但仍只是文档口径，未在本包内复跑。
- 收场：需要端到端回执时，必须实际访问入口/工具并留时间、命令、输出摘要；未跑前只能标「文档口径」。

### S6 · 源漂移 → 重跑提取器再判定
- 触发：`sources/domains.json` 或 `sources/product-blueprints/serious-social.yaml` 快照与当前仓库不一致。
- 收场：运行 `python3 tools/extract_domain_sources.py --check`；不一致时重新提取、重生成 pack 并升 rev。

## 状态与口径引用

- 阶段状态 / 结果状态：`05-glossary-and-rules.yaml` 的 `stage_status` / `outcome_status`。
- 交付图：`02-delivery-map.yaml`（5 站与出口）；评审页：`00-pack-review.html`。
