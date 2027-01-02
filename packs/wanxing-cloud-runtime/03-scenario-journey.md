# 03 · 场景旅程

> 槽位：③ 场景旅程 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 项目 `wanxing-cloud-runtime` ｜ canonical `wanxing` ｜ 依据 `sources/domains.json#wanxing` + `sources/product-blueprints/wanxing.yaml` v27

## 角色速记

| 角色 | 诉求 | 备注 |
|---|---|---|
| 服务提供者 / 部署者 | 把自己的 AI 能力（agent、模型端点、工具服务、沙箱或作业）上线运行，驻留、门面、配额与计费不用自己搭 | 产品蓝图 roles |
| 调用方（人 / agent） | 在目录里查到服务、看清定价与调用方式，直接调 | 产品蓝图 roles |
| 平台运营 / 运维 | 所有线上运行的状态、用量、成本、SLA 在一个平面可观察、可管 | 产品蓝图 roles |
| 被管基础设施的主人 | 把自有的 AI 原生基础设施（runner 机群、模型网关、记忆、共享工作区、沙箱）接入万星平面，被统一观测、计量与调度，但产权与实现不变 | 产品蓝图 roles |
| AI Agent / Harness | 经登记入口/MCP 调用领域能力，不越过 allowTools 与边界 | 目录 faces：gateway_mcp、web |
| 人（评审/交付） | 读同一份 canonical 真源，验收带来源的结果 | 评审页 + Git diff |

## 主场景 S1 · 一次领域请求从入口到交付

| 步骤 | 动作 | 产出 / 判定 |
|---|---|---|
| 1 | 用户提出请求：列出万星可用的语音模型，并说明其中一个服务的调用方式。 | 入口 `万星`（access=login，state=surface-only） |
| 2 | 系统装配领域能力：packs 1 / MCP 1 | 能力面与工具面按目录登记装配 |
| 3 | 执行步骤：提出一句该领域的请求 → agent 调用该领域登记的工具 | stage：`intake_grounded` → `capability_assembled` |
| 4 | 取证：返回带出处/来源的结果 | 目录证据： |
| 5 | 交付：上线即运行：任何 AI 能力一次声明即上线——驻留、可达、健康自愈、一个稳定入口 | 期望结果：你会看到「万星 Agent 服务目录官网」这样的产品界面；登录后进入对应工作台。；stage：`artifact_ready` → `delivered` |

## 失败场景（必须能收场，不许静默成功）

### S2 · 缺凭据 / 通道未开 / 上游失败 → `blocked`
- 触发：入口状态为 `state=surface-only`、`access=login`、`externalLinkAllowed=false`；或凭据缺失/上游不可达。
- 收场：明确标注阻断原因与所需通道；不得伪造成功结果或把目录口径当线上回执。

### S3 · 越界请求 → `out_of_scope`
- 边界：控制台需登录；可用性取决于上游账号与配额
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
- 触发：`sources/domains.json` 或 `sources/product-blueprints/wanxing.yaml` 快照与当前仓库不一致。
- 收场：运行 `python3 tools/extract_domain_sources.py --check`；不一致时重新提取、重生成 pack 并升 rev。

## 状态与口径引用

- 阶段状态 / 结果状态：`05-glossary-and-rules.yaml` 的 `stage_status` / `outcome_status`。
- 交付图：`02-delivery-map.yaml`（5 站与出口）；评审页：`00-pack-review.html`。
