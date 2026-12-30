# 03 · 场景旅程

> 槽位：③ 场景旅程 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 项目 `facet-commitment-market` ｜ canonical `commitment-market` ｜ 依据 `sources/domains.json#commitment-market` + `sources/product-blueprints/commitment-market.yaml` v2

## 角色速记

| 角色 | 诉求 | 备注 |
|---|---|---|
| 需求方（立契人：招聘方/发包方） | 把岗位立成可裁承诺，在组合层面看清在险额与期限，按同一判据比较竞价并拍板 | 产品蓝图 roles |
| 供给方（竞契人：个人或团队） | 用可复跑的证据竞一份承诺，让能力被按判据衡量，而不是被简历关键词筛掉 | 产品蓝图 roles |
| 裁决者（非执行者） | 按冻结判据裁决与复跑，遇到异议时由另一位裁决者复核，结论可追溯、可纠正 | 产品蓝图 roles |
| AI Agent / Harness | 经登记入口/MCP 调用领域能力，不越过 allowTools 与边界 | 目录 faces：— |
| 人（评审/交付） | 读同一份 canonical 真源，验收带来源的结果 | 评审页 + Git diff |

## 主场景 S1 · 一次领域请求从入口到交付

| 步骤 | 动作 | 产出 / 判定 |
|---|---|---|
| 1 | 用户提出请求：读取承诺 cm-seed20261206 与裁决 v-seed20261206，说明它为何曾通过、又为何已标陈旧。 | 入口 `承诺市场 · 需求方`（access=public，state=surface-only） |
| 2 | 系统装配领域能力：packs 5 / MCP 7 | 能力面与工具面按目录登记装配 |
| 3 | 执行步骤：需求方把岗位写成承诺：交付、拒收、判据、期限、在险额 → 供给方竞契并附证据；判据派发后冻结，执行者不得自证 | stage：`intake_grounded` → `capability_assembled` |
| 4 | 取证：非执行者裁决入账；判据升版或到期即标陈旧，需复跑才恢复现行 | 目录证据： |
| 5 | 交付：一份承诺写清交付与拒收、判据及其版本、期限与在险额 | 期望结果：把岗位打包变成可裁承诺：判据冻结、执行者不自证、通过会过期——卖的是可复跑的凭证，不是招聘软件。；stage：`artifact_ready` → `delivered` |

## 失败场景（必须能收场，不许静默成功）

### S2 · 缺凭据 / 通道未开 / 上游失败 → `blocked`
- 触发：入口状态为 `state=surface-only`、`access=public`、`externalLinkAllowed=false`；或凭据缺失/上游不可达。
- 收场：明确标注阻断原因与所需通道；不得伪造成功结果或把目录口径当线上回执。

### S3 · 越界请求 → `out_of_scope`
- 边界：不做岗位列表站，也不做简历解析、简历匹配或 ATS 内嵌
- 边界：平台不代赔、不做无限责任，也不保证录用
- 不适用人群：想要岗位列表、简历筛选或 ATS 一体机的人；期待平台代赔、兜底或保证录用的人
- 收场：退回并指向合法边界；不得在域外承诺结果。

### S4 · 证据 stale / 无来源 → `degraded`
- 目录未标 stale，但引用前仍须按日期复核；过期即标 `degraded`，不得写「最新实测」。
- 收场：显式标注 stale/未取得原因与日期，不补造数字或回执。

### S5 · 无 demo / 无线上回执 → 标缺口，不伪装已跑通
- 现状：目录未提供 demo.prompt（或 demo 为空），先记缺口。
- 收场：需要端到端回执时，必须实际访问入口/工具并留时间、命令、输出摘要；未跑前只能标「文档口径」。

### S6 · 源漂移 → 重跑提取器再判定
- 触发：`sources/domains.json` 或 `sources/product-blueprints/commitment-market.yaml` 快照与当前仓库不一致。
- 收场：运行 `python3 tools/extract_domain_sources.py --check`；不一致时重新提取、重生成 pack 并升 rev。

## 状态与口径引用

- 阶段状态 / 结果状态：`05-glossary-and-rules.yaml` 的 `stage_status` / `outcome_status`。
- 交付图：`02-delivery-map.yaml`（5 站与出口）；评审页：`00-pack-review.html`。
