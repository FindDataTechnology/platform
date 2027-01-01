# 03 · 场景旅程

> 槽位：③ 场景旅程 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 项目 `constellation-video-creation` ｜ canonical `video-creation` ｜ 依据 `sources/domains.json#video-creation` + `sources/product-blueprints/video-creation.yaml` v4

## 角色速记

| 角色 | 诉求 | 备注 |
|---|---|---|
| 内容创作者 | 一句剧本进、一段真实视频出；中途能看到分镜与提示词，不用自己串服务 | 产品蓝图 roles |
| AI agent | 经 vaas-wanxing MCP 提交生成任务、轮询状态、取回产物，全链可脚本化 | 产品蓝图 roles |
| 平台运营 | 生成额度与车道状态可控可查，探测不花钱 | 产品蓝图 roles |
| AI Agent / Harness | 经登记入口/MCP 调用领域能力，不越过 allowTools 与边界 | 目录 faces：web、web、gateway_mcp、web |
| 人（评审/交付） | 读同一份 canonical 真源，验收带来源的结果 | 评审页 + Git diff |

## 主场景 S1 · 一次领域请求从入口到交付

| 步骤 | 动作 | 产出 / 判定 |
|---|---|---|
| 1 | 用户提出请求：把这个剧本拆成分镜和生成提示词，并渲染一段短视频取回产物 | 入口 `剧创`（access=login，state=surface-only） |
| 2 | 系统装配领域能力：packs 1 / MCP 1 / tools 24 | 能力面与工具面按目录登记装配 |
| 3 | 执行步骤：提出一句该领域的请求 → agent 调用该领域登记的工具 | stage：`intake_grounded` → `capability_assembled` |
| 4 | 取证：返回带出处/来源的结果 | 目录证据： |
| 5 | 交付：剧创经 MCP 调 24 个生成工具（图/视频/渲染） | 期望结果：分镜 2 镜；对每镜调 POST /api/v1/pipeline/generate 真实出图（asset fda63304…、a6eabf44…，1024×1024 PNG）。再调 POST /api/v1/pipe…；stage：`artifact_ready` → `delivered` |

## 失败场景（必须能收场，不许静默成功）

### S2 · 缺凭据 / 通道未开 / 上游失败 → `blocked`
- 触发：入口状态为 `state=surface-only`、`access=login`、`externalLinkAllowed=false`；或凭据缺失/上游不可达。
- 收场：明确标注阻断原因与所需通道；不得伪造成功结果或把目录口径当线上回执。

### S3 · 越界请求 → `out_of_scope`
- 边界：生成需要登录与额度；不是所有车道都常开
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
- 触发：`sources/domains.json` 或 `sources/product-blueprints/video-creation.yaml` 快照与当前仓库不一致。
- 收场：运行 `python3 tools/extract_domain_sources.py --check`；不一致时重新提取、重生成 pack 并升 rev。

## 状态与口径引用

- 阶段状态 / 结果状态：`05-glossary-and-rules.yaml` 的 `stage_status` / `outcome_status`。
- 交付图：`02-delivery-map.yaml`（5 站与出口）；评审页：`00-pack-review.html`。
