# 03 · 场景旅程

> 槽位：③ 场景旅程 ｜ rev: 2 ｜ 更新：2026-12-28 ｜ 状态：draft
> 项目 `facet-market` ｜ canonical `facet` ｜ 一级依据 `sources/research/facet.md`（2026-12-28）+ 核心蓝图群 / `docs/facet-work-nodes.md`

## 角色速记

| 角色 | 诉求 | 备注 |
|---|---|---|
| 个人用户 / 任务负责人 | 写一次目标就能持续推进；看懂进展、待拍板项；主理人团队帮统筹与建议 | `long-term-collaboration` / `facet-steward-team` |
| Agent 团队 / 岗位 | 拿到目标匹配的最小能力集与同源上下文；跨 harness 执行、留证据、可归因 | `facet-capability-assembly` / `team-builder` |
| 企业管理员 / 权限负责人 | 权限可收窄、可撤销、可审计；企业/角色交互 profile 可配置 | `agent-rbac` / `long-term-collaboration` |
| 任何已安装的 harness | 经 ACP 接入，拿到模型/上下文/能力与 work 卡；接手长期任务时有同源 context pack | `harness-context-control` v3 |
| Pack 作者 / 供给方 | 把 skill/MCP/knowledge/tool 声明为能力原子并上架；装配结果可解释 | `facet-capability-assembly` / `facet-market` |
| AI Agent / Harness（执行侧） | 按工作卡执行、回填证据；不越过 RBAC 与验证门 | 目录 faces / 蓝图 |
| 人（评审/交付） | 读同一份 canonical 真源与调研档案，验收带证据的结果 | 评审页 + Git diff |

## 主场景 S1 · 一个跨月目标，由 FACET 编排多 harness / 多 agent 持续完成

触发：用户写下一个跨月目标（例：「把 FACET 的能力装配链路补齐并持续迭代到可验收」），提供完成定义、非目标、预算与允许动作。

| 步骤 | 动作 | 产出 / 判定 |
|---|---|---|
| 1 | 用户写目标契约（`goal-loop/1`）或工作卡（`run-card/1`）：目标、完成定义、非目标、预算、允许动作（不可逆/部署默认拒绝） | 阶段 `intake_grounded`：目标/边界/预算明确；缺字段或未知字段 fail-closed |
| 2 | FACET 从统一资源库把相关 pack 的 skill/MCP/knowledge/tool 变成能力原子，按目标+岗位+权限+预算装配最小充分能力集；权限逐项经 agent RBAC 裁决 | 阶段 `capability_assembled`：输出确定、可复现、带摘要的 `capability-set/1` 快照，逐条说明选中/延后/排除原因；工作卡携带快照入账 |
| 3 | Facet work 把工作卡派给有对应能力的 harness 节点；harness 经真实 ACP 握手拿到模型/思考力度/上下文；工作卡附带同源 context pack（目标、阶段、决策、标准生效版本、证据、记忆） | 阶段 `execution_grounded`：执行节点/租约/心跳可见；harness 真实握手（不是静态猜）；RBAC 越权尝试在同一处被拒并留 decision 记录 |
| 4 | 执行者提交结果 → 独立本地验证命令 → CI 裁决；失败回流修复/重试；无进展/超预算/不可逆操作停止并产出决策包；证据与账本归因到能力集 | 验证门：执行者结束≠绿；只有独立验证+CI 通过才 verified；失败/暂停都有结构化 `goal-loop-decision/1` 决策包 |
| 5 | 权威事实自动投影为工作叙事（人看驾驶舱/智语话题，带 `[ev:<eventId>]` 证据引用）与 context pack（机器按角色/预算裁剪）；人处理待拍板项；任何新 harness 接手可拿同源上下文 | 阶段 `artifact_ready` → `delivered`：交付物 + 验证证据 + 叙事/上下文包；标准版本与决策可追溯 |

## 失败场景（必须能收场，不许静默成功）

### S2 · harness 不可用 / 缺凭据 / 未握手 → `blocked`（或降级切换）
- 触发：目标要求的 harness 未安装、ACP 握手失败、凭据缺失、上游不可达或额度耗尽。
- 收场：明确标注阻断原因与所需 harness/凭据；可切换到已安装且有能力的 harness，但必须如实记录切换与能力差异；不得伪造已执行/已完成。

### S3 · 越界 / 不可逆 / 超预算 → `out_of_scope` 或 `blocked`
- 边界：要求 FACET 替代 Tide 调度/通用 IM/第二套权限或记忆；要求自动部署/不可逆操作；目标超出 FACET 领域。
- 收场：`autonomy.allowIrreversible/allowDeploy` 为 true 直接拒绝；超预算/无进展产出决策包并 paused 交人；不越界承诺。

### S4 · 能力装配失败 / 权限拒绝 → `blocked` 或 `degraded`
- 触发：能力原子声明缺失、装配器无法得到最小充分集、RBAC 拒绝某能力/动作、岗位权限收窄后能力不可用。
- 收场：列出缺失能力/被拒动作及原因；不得绕过 RBAC 或临时放开权限；可交人补授权/补能力声明后重试。

### S5 · 执行者自判绿 / 无独立验证证据 → `blocked`
- 触发：执行者声称完成但缺少独立本地验证命令输出、CI 未绿、证据为空或由执行者自己判绿。
- 收场：停在验证门并标注缺失证据；不得把模型自述/执行者结束当作 green；由独立验证/CI 裁决后再流转。

### S6 · 标准/源漂移 / 叙事滞后 → `degraded`，重投影/重建快照
- 触发：长期标准版本变化、能力清单变化、工作叙事投影失败或滞后、目录/蓝图快照与源仓库不一致。
- 收场：按 05 D-08 处理：重跑 `extract_domain_sources.py --check` / 重新投影叙事 / 重建能力快照并升 rev；未重跑前只写快照口径，不写最新实测。

## 状态与口径引用

- 阶段状态 / 结果状态：`05-glossary-and-rules.yaml` 的 `stage_status` / `outcome_status`。
- 交付图：`02-delivery-map.yaml`（5 站与出口）；评审页：`00-pack-review.html`。
- 调研档案：`sources/research/facet.md`（一级依据）。