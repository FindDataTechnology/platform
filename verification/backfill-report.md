# Tide 验证补挂审计 / Verification Backfill Audit

- manifest: `verification/verification.yaml`
- schema: `tide-verification-audit/1`
- status: ok

## 总览 / Summary

| 指标 | 数值 |
| --- | ---: |
| 含 user_stories 的蓝图文件 | 65 |
| 蓝图故事总数 | 739 |
| 验收场景总数 | 1669 |
| 已绑定故事 | 29 (3.9%) |
| 已绑定验收场景 | 41 (2.5%) |
| 未绑定故事 | 710 |
| 未绑定验收场景 | 1628 |
| 验证清单绑定总数 | 41（node 38 / playwright 3 / visual 3） |
| 清单引用测试文件 | 34（缺失 0） |
| 仓内候选测试文件 | 1326（被引用 31 / 未引用 1295） |

## 按蓝图覆盖 / Coverage by Blueprint

| 蓝图 | 故事 | 已绑定故事 | 未绑定故事 | 验收场景 | 已绑定场景 | 故事覆盖 | 场景覆盖 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `product-blueprints/ability-decision-model.yaml` | 5 | 0 | 5 | 8 | 0 | 0.0% | 0.0% |
| `product-blueprints/ability-layer.yaml` | 11 | 0 | 11 | 27 | 0 | 0.0% | 0.0% |
| `product-blueprints/ability-training.yaml` | 15 | 1 | 14 | 30 | 2 | 6.7% | 6.7% |
| `product-blueprints/acp-sandbox.yaml` | 6 | 0 | 6 | 12 | 0 | 0.0% | 0.0% |
| `product-blueprints/agent-communication.yaml` | 5 | 0 | 5 | 14 | 0 | 0.0% | 0.0% |
| `product-blueprints/agent-rbac.yaml` | 39 | 4 | 35 | 88 | 5 | 10.3% | 5.7% |
| `product-blueprints/ai-chat-facility.yaml` | 9 | 0 | 9 | 25 | 0 | 0.0% | 0.0% |
| `product-blueprints/ai-native-language.yaml` | 4 | 0 | 4 | 9 | 0 | 0.0% | 0.0% |
| `product-blueprints/artifact-studio.yaml` | 2 | 0 | 2 | 4 | 0 | 0.0% | 0.0% |
| `product-blueprints/bench-observation.yaml` | 5 | 0 | 5 | 10 | 0 | 0.0% | 0.0% |
| `product-blueprints/bench.yaml` | 10 | 0 | 10 | 20 | 0 | 0.0% | 0.0% |
| `product-blueprints/career.yaml` | 23 | 0 | 23 | 46 | 0 | 0.0% | 0.0% |
| `product-blueprints/coding-workspace.yaml` | 2 | 0 | 2 | 4 | 0 | 0.0% | 0.0% |
| `product-blueprints/commitment-market.yaml` | 4 | 0 | 4 | 9 | 0 | 0.0% | 0.0% |
| `product-blueprints/component-supply.yaml` | 5 | 0 | 5 | 13 | 0 | 0.0% | 0.0% |
| `product-blueprints/conversation-outcomes.yaml` | 17 | 0 | 17 | 38 | 0 | 0.0% | 0.0% |
| `product-blueprints/crawl-platform.yaml` | 3 | 0 | 3 | 7 | 0 | 0.0% | 0.0% |
| `product-blueprints/data-intelligence.yaml` | 3 | 0 | 3 | 6 | 0 | 0.0% | 0.0% |
| `product-blueprints/data-ontology.yaml` | 18 | 0 | 18 | 37 | 0 | 0.0% | 0.0% |
| `product-blueprints/deploy-substrate.yaml` | 5 | 0 | 5 | 11 | 0 | 0.0% | 0.0% |
| `product-blueprints/document-processing.yaml` | 2 | 0 | 2 | 4 | 0 | 0.0% | 0.0% |
| `product-blueprints/ecommerce.yaml` | 11 | 0 | 11 | 22 | 0 | 0.0% | 0.0% |
| `product-blueprints/education.yaml` | 18 | 0 | 18 | 35 | 0 | 0.0% | 0.0% |
| `product-blueprints/erp.yaml` | 12 | 0 | 12 | 24 | 0 | 0.0% | 0.0% |
| `product-blueprints/facet-capability-assembly.yaml` | 8 | 0 | 8 | 26 | 0 | 0.0% | 0.0% |
| `product-blueprints/facet-components.yaml` | 9 | 0 | 9 | 17 | 0 | 0.0% | 0.0% |
| `product-blueprints/facet-core.yaml` | 21 | 4 | 17 | 52 | 4 | 19.0% | 7.7% |
| `product-blueprints/facet-infra-observability.yaml` | 5 | 0 | 5 | 20 | 0 | 0.0% | 0.0% |
| `product-blueprints/facet-market.yaml` | 6 | 0 | 6 | 12 | 0 | 0.0% | 0.0% |
| `product-blueprints/facet-steward-team.yaml` | 8 | 0 | 8 | 25 | 0 | 0.0% | 0.0% |
| `product-blueprints/fd-pages.yaml` | 10 | 0 | 10 | 24 | 0 | 0.0% | 0.0% |
| `product-blueprints/goal-driven-self-iteration.yaml` | 6 | 0 | 6 | 15 | 0 | 0.0% | 0.0% |
| `product-blueprints/gov-politics.yaml` | 13 | 0 | 13 | 26 | 0 | 0.0% | 0.0% |
| `product-blueprints/harness-context-control.yaml` | 5 | 1 | 4 | 16 | 1 | 20.0% | 6.3% |
| `product-blueprints/interaction-surface.yaml` | 12 | 0 | 12 | 32 | 0 | 0.0% | 0.0% |
| `product-blueprints/investment-research.yaml` | 10 | 0 | 10 | 20 | 0 | 0.0% | 0.0% |
| `product-blueprints/law-workbench.yaml` | 10 | 0 | 10 | 20 | 0 | 0.0% | 0.0% |
| `product-blueprints/legal-text.yaml` | 2 | 0 | 2 | 4 | 0 | 0.0% | 0.0% |
| `product-blueprints/long-term-collaboration.yaml` | 27 | 8 | 19 | 70 | 8 | 29.6% | 11.4% |
| `product-blueprints/marketing.yaml` | 13 | 0 | 13 | 26 | 0 | 0.0% | 0.0% |
| `product-blueprints/mobile-clients.yaml` | 13 | 0 | 13 | 44 | 0 | 0.0% | 0.0% |
| `product-blueprints/mobile-cloud-dev.yaml` | 4 | 0 | 4 | 11 | 0 | 0.0% | 0.0% |
| `product-blueprints/multi-machine-dev-fleet.yaml` | 7 | 0 | 7 | 15 | 0 | 0.0% | 0.0% |
| `product-blueprints/ops.yaml` | 14 | 1 | 13 | 36 | 1 | 7.1% | 2.8% |
| `product-blueprints/securities-trading.yaml` | 11 | 0 | 11 | 22 | 0 | 0.0% | 0.0% |
| `product-blueprints/sentiment-analysis.yaml` | 16 | 0 | 16 | 32 | 0 | 0.0% | 0.0% |
| `product-blueprints/serious-social.yaml` | 7 | 0 | 7 | 10 | 0 | 0.0% | 0.0% |
| `product-blueprints/serious-text.yaml` | 18 | 0 | 18 | 36 | 0 | 0.0% | 0.0% |
| `product-blueprints/service-desk.yaml` | 2 | 0 | 2 | 4 | 0 | 0.0% | 0.0% |
| `product-blueprints/team-builder.yaml` | 9 | 0 | 9 | 21 | 0 | 0.0% | 0.0% |
| `product-blueprints/tide-dashboard.yaml` | 15 | 2 | 13 | 39 | 2 | 13.3% | 5.1% |
| `product-blueprints/tide-verification.yaml` | 3 | 2 | 1 | 12 | 8 | 66.7% | 66.7% |
| `product-blueprints/tide.yaml` | 61 | 6 | 55 | 156 | 10 | 9.8% | 6.4% |
| `product-blueprints/verification-scaffold.yaml` | 10 | 0 | 10 | 21 | 0 | 0.0% | 0.0% |
| `product-blueprints/video-creation.yaml` | 11 | 0 | 11 | 21 | 0 | 0.0% | 0.0% |
| `product-blueprints/video-generation.yaml` | 2 | 0 | 2 | 4 | 0 | 0.0% | 0.0% |
| `product-blueprints/wanxing-runtime.yaml` | 30 | 0 | 30 | 60 | 0 | 0.0% | 0.0% |
| `product-blueprints/wanxing.yaml` | 63 | 0 | 63 | 127 | 0 | 0.0% | 0.0% |
| `product-blueprints/wire-platform.yaml` | 5 | 0 | 5 | 10 | 0 | 0.0% | 0.0% |
| `product-blueprints/work-narrative.yaml` | 3 | 0 | 3 | 9 | 0 | 0.0% | 0.0% |
| `product-blueprints/yizuo-cluster.yaml` | 2 | 0 | 2 | 4 | 0 | 0.0% | 0.0% |
| `product-blueprints/yizuo.yaml` | 14 | 0 | 14 | 26 | 0 | 0.0% | 0.0% |
| `product-blueprints/yongyi-memory.yaml` | 10 | 0 | 10 | 20 | 0 | 0.0% | 0.0% |
| `product-blueprints/zhiku-knowledge.yaml` | 7 | 0 | 7 | 15 | 0 | 0.0% | 0.0% |
| `product-blueprints/zhiyu-communication.yaml` | 3 | 0 | 3 | 6 | 0 | 0.0% | 0.0% |

## 未绑定故事缺口（按蓝图分组） / Unbound Story Gaps

### `product-blueprints/ability-decision-model.yaml`（5 / 5）

- `us-adm-decision-dataset` — 每次装配都成为可追溯的决策与训练样本 [draft]
- `us-adm-option-scorer-shadow` — 选项打分 ADM 以影子模式接入，规则内核仍是默认与兜底 [draft]
- `us-adm-adapter-registry` — 适配器与 registryDigest 绑定，可灰度可回滚 [draft]
- `us-adm-incremental-retrain` — ability 变更 → 冒烟 → 重训（replay + KL）→ 评测门 → 生效 [draft]
- `us-adm-resource-plan-approval` — 训练资源计划：预估 → 人批 → 封顶 → 对账 [draft]

### `product-blueprints/ability-layer.yaml`（11 / 11）

- `us-ability-versioned-object` — 独立版本化的 ability/1 对象与纯解析内核（不可变版本、生命周期门禁、确定性 rollout bucket） [ready]
- `us-ability-registry-api` — 同一注册表真相：HTTP API、`facet ability` CLI 与 `#/abilities` 可见面 [ready]
- `us-ability-rbac-operator` — 写路径统一 RBAC、契约事件与挂载漂移巡检 [ready]
- `us-ability-upgrade-safety` — 版本差异 diff（ability-diff/1）与通道路移动影响预览（ability-channel-impact/1） [ready]
- `us-ability-runtime-health` — 版本级健康报告（ability-health/1）与契约事件逐版本归因 [ready]
- `us-ability-channel-governance` — 通道晋级门禁、高风险确认、回滚防振荡、灰度分流与 outcome/成本观测 [ready]
- `us-ability-domain-import` — 领域 ability 声明批量导入（dry-run/apply 幂等）与 pack abilityRefs 回写 [ready]
- `us-ability-education-catalog-watch` — 教育领域补全 edu-catalog-watch：edu-watch-sentinel 技能与 dry-run ready [ready]
- `us-ability-gov-source-readiness` — 政务领域补全 source-readiness-monitoring：来源就绪门与异常卡技能 [ready]
- `us-ability-investment-info-source` — 投资研究补全 info-source-dashboard：securities-market-structure-read 技能 [ready]
- `us-ability-investment-industry-chain` — 投资研究补全 industry-chain-analysis：行情白名单与公司业务/指标/财报阅读技能 [ready]

### `product-blueprints/ability-training.yaml`（14 / 15）

- `us-ability-training-lineage` — 不可变 ability 版本、append-only 谱系与 spawn 挂载快照解耦，训练样本按版本/家族可追溯 [draft]
- `us-ability-training-export` — 从观测事实确定性导出训练视图，支持增量合并、复算校验与内容级回归 diff [draft]
- `us-ability-training-readiness` — 训练就绪门禁与可消费数据包（splits/SFT/数据卡/产物索引） [draft]
- `us-ability-training-agentic-projection` — Agentic/tool SFT 投影按观测事件成对还原工具调用 [draft]
- `us-ability-training-package-integrity` — 新格式训练包完整性收紧：缺失 normalized_leakage/length_profile/readiness 块明确 invalid，legacy 包保持兼容 [draft]
- `us-ability-training-loop` — 训练/评估/适配器注册闭环绑定数据版本，确定性证据链与门禁回滚 [draft]
- `us-ability-training-heldout-eval` — 冻结 held-out 评估集：从训练包 test split 确定性导出，绑定数据版本并拒绝训练/评估泄漏 [draft]
- `us-ability-training-eval-runner` — 外部评估器执行契约：按 run/adapter + 冻结评估集运行 evaluator，记录 eval_run 与报告并防止 adapter 被篡改 [draft]
- `us-ability-training-adapter-provenance` — Adapter 基础模型/格式 provenance：训练配置与 adapter_manifest/注册记录绑定基础模型版本、tokenizer 与 PEFT 格式 [draft]
- `us-ability-training-production-readiness` — 生产级数据准入：显式 production preset、逐 ability 样本与 outcome 标签覆盖诊断，缺标签不被估算或放行 [draft]
- `us-ability-training-eval-robustness` — 多报告评估稳健性与区间门禁：汇总均值/样本标准差/95% 区间，未达重复次数或逐 ability 最小样本不晋级 [draft]
- `us-ability-training-loop-pipeline` — 端到端训练闭环流水线：一条命令串起准备/训练/冻结评估/门禁/注册，阶段失败即停且可安全重跑 [draft]
- `us-ability-training-loop-api` — 训练闭环只读状态面：确定性索引与 HTTP 只读查询同源，不新增写接口或模型注册中心 [draft]
- `us-ability-training-adapter-consumption` — Active adapter 消费解析：按 registry active 与 provenance 解析校验 adapter 目录，回滚即时生效、篡改即拒绝 [draft]

### `product-blueprints/acp-sandbox.yaml`（6 / 6）

- `US-SBX-001` — (untitled)
- `US-SBX-002` — (untitled)
- `US-SBX-003` — (untitled)
- `US-SBX-004` — (untitled)
- `US-SBX-005` — (untitled)
- `US-SBX-006` — (untitled)

### `product-blueprints/agent-communication.yaml`（5 / 5）

- `us-facet-agent-comm` — Facet agent 之间有一份带义务的通讯机制 [ready]
- `us-zc-agent-comm-center` — agent 交流有账本，人和值守有一个能看的面 [ready]
- `us-zc-comm-ledger-first` — 通知先写交流账本，IM 只是出口 [ready]
- `us-ac-native-delivery` — 内部原生投递成为默认，Mattermost 退出通知路径 [ready]
- `us-ac-zhiyu-surface` — 智语房间作为人侧场所消费交流内核的投递 [ready]

### `product-blueprints/agent-rbac.yaml`（35 / 39）

- `us-rbac-single-decision-point` — 工具/目录/业务动作由同一处裁决 [ready]
- `us-rbac-role-inheritance` — 团队授权由岗位继承，岗位只许收窄 [ready]
- `us-rbac-pack-layering` — packs 经 RBAC 管 agent 与团队，且不绕既有四层闸 [ready]
- `us-rbac-local-directory` — 岗位声明本地目录读改权限，运行时强制执行 [ready]
- `us-rbac-business-api` — 传统业务代码接入统一裁决 [ready]
- `us-rbac-crud-generation` — AI 团队从规格生成 CRUD，生来接入统一裁决 [ready]
- `us-rbac-live-revocation-audit` — 授权变更即时生效，判定可审计 [ready]
- `us-rbac-api-projection` — (untitled) [ready]
- `us-rbac-conditions-mcp` — 条件策略与 MCP 执行面统一强制（规则层 v1） [ready]
- `us-rbac-trusted-identity-replay` — 可信身份凭证与规则层离线重放（规则层 P2） [ready]
- `us-rbac-service-manifest-guardrail` — 内部系统按清单构建维护，漏写路由即红 [ready]
- `us-rbac-external-proxy` — 外部系统不改代码经接入代理纳入统一裁决 [ready]
- `us-rbac-onboarding-mode` — 智能体团队按 rbac-onboarding 模式 / Tide 七岗接入与切档 [ready]
- `us-rbac-all-domains` — 全领域解决方案统一接入 RBAC 清单与全量路由覆盖 [ready]
- `us-rbac-erp-enforce-pilot` — ERP 首个真实领域完成 shadow → enforce 闭环 [ready]
- `us-rbac-erp-verticals-enforce` — 农业/餐饮/酒店垂直领域复用 ERP 机制批量切 enforce [ready]
- `us-rbac-shop-directory-enforce` — 独立仓库 fd-shop-directory 复用 RBAC 代理切 enforce [ready]
- `us-rbac-knowledge-enforce` — Node/Express 知识库 fd-knowledge 复用 RBAC 代理切 enforce [ready]
- `us-rbac-juchuang-enforce` — 带业务 Bearer 鉴权的剧创 fd-juchuang 复用 RBAC 代理切 enforce [ready]
- `us-rbac-zhengxin-enforce` — 政心 fd-zhengxin 个人层状态写接口复用 RBAC 代理切 enforce [ready]
- `us-rbac-shilun-enforce` — 实论 fd-shilun 写作项目接口复用 RBAC 代理切 enforce [ready]
- `us-rbac-file-service-enforce` — 文件服务 fd-file-service 上传签名接口复用 RBAC 代理切 enforce [ready]
- `us-rbac-ecommerce-enforce` — 电商店面 fd-erp-vertical-api storefront 复用 RBAC 代理切 enforce [ready]
- `us-rbac-open-data-control-enforce` — open-data 控制面 scope 接口切 enforce [ready]
- `us-rbac-edu-lti-enforce` — edu-lti LTI 入口路由切 enforce [ready]
- `us-rbac-wanxing-enforce` — wanxing Express facade 切 enforce [ready]
- `us-rbac-paper-trading-enforce` — paper-trading 账户接口切 enforce [ready]
- `us-rbac-lex-enforce` — lex 管理面套餐写接口切 enforce [ready]
- `us-rbac-wire-enforce` — wire 公开联系表单写接口切 enforce [ready]
- `us-rbac-erp-business-roles` — ERP 真实业务角色（销售/采购/仓管/财务）按面收窄并本地实证 [ready]
- `us-rbac-host-routes-inventory` — 宿主 facet/platform 路由入清单的盘点基线 [ready]
- `us-rbac-research-enforce` — research 解除 BLOCKED：DAAS SQLite REST façade + enforce + 业务角色隔离实证 [ready]
- `us-rbac-zhesi-enforce` — 最后一个外部 shadow 服务 zhesi 切 enforce 并做业务角色隔离实证 [ready]
- `us-rbac-acp-chat-enforce` — Coding 工作区 acp-chat 切 enforce 并做角色隔离实证 [ready]
- `us-rbac-law-bench-enforce` — law-bench 真实 app 切 enforce 与 facet-host 清单收口 [ready]

### `product-blueprints/ai-chat-facility.yaml`（9 / 9）

- `us-chat-ai-native-turns` — 工具轨迹/分支/版本是会话流的一等公民 [ready]
- `us-chat-one-kit-many-hosts` — 一套组件，宿主注入传输与身份 [ready]
- `us-chat-embeddable-anywhere` — 一行脚本嵌进任何网站 [ready]
- `us-chat-deploy-anywhere` — 本地 / 云上 / 私有化三形态同源 [ready]
- `us-chat-multi-agent-harness-turns` — 多 agent / 多 harness 回答署名与并列展示 [ready]
- `us-chat-role-mentions` — 输入框 @ 一个或多个角色直接回答 [ready]
- `us-chat-composer-turn-details` — 对话框与对话细节——@ 选择器、角色 chip 与回合元信息 [ready]
- `us-chat-token-usage-breakdown` — 对话详情页——token 消耗与分布（opencode 式） [ready]
- `us-chat-shared-surface-facet-yizuo` — facet 与壹座共用一套对话交互（单一真源） [ready]

### `product-blueprints/ai-native-language.yaml`（4 / 4）

- `us-ainl-compile-time-disambiguation` — 歧义在编译期可判定 [ready]
- `us-ainl-legal-golden-samples` — 法律方言 + 黄金样本集 [ready]
- `us-ainl-human-ai-shared-surface` — 人机同面 [ready]
- `us-ainl-kernel-dialect-seam` — 内核/方言分层契约 [ready]

### `product-blueprints/artifact-studio.yaml`（2 / 2）

- `us-as-draft-then-publish` — 草稿随便改，发布是独立一步 [ready]
- `us-as-reviewable-artifact` — 产物可评审，时间戳可核 [ready]

### `product-blueprints/bench-observation.yaml`（5 / 5）

- `us-bench-obs-unified-fact-snapshot` — 统一观测事实与 append-only 快照落独立库，口径可解释可重放 [draft]
- `us-bench-obs-ontology-metric-defs` — 在知验台域资产中定义并发布指标/检查，消费者绑定同一份 catalog release [draft]
- `us-bench-obs-verdict-ledger-bridge` — 观测判定复用 eval-verdict-ledger，不另造 verdict 存储 [draft]
- `us-bench-obs-health-replay` — 采集健康、重放与重建可核验，高量 trace 默认不进事实库 [draft]
- `us-bench-obs-facet-consumer` — FACET/Tide 以薄消费面接入统一观测，双跑对拍后切换 [draft]

### `product-blueprints/bench.yaml`（10 / 10）

- `us-bench-batch-list` — 列出三域评测批次，按域分组说明覆盖 [draft]
- `us-bench-domain-units` — 按领域查看领域单元与指标覆盖 [draft]
- `us-bench-mcp-batch` — agent 经 MCP 批量读评测批次 [ready]
- `us-bench-same-address` — 评测结果与应用入口同址，登录即用 [ready]
- `us-bench-rubric-config` — 按域管理评测配置 [draft]
- `us-bench-cross-domain-view` — 三域评测进度一表对比 [draft]
- `us-bench-batch-compare` — 两批评测基准结果可对照 [ready]
- `us-bench-batch-quarantine` — 异常批次可隔离，不污染领域统计 [draft]
- `us-bench-batch-provenance` — 每个批次带模型版本与提示词指纹 [draft]
- `us-bench-verdict-export` — 批次判定可导出为结构化结论 [draft]

### `product-blueprints/career.yaml`（23 / 23）

- `us-h-seeker-choose-path` — 求职者按自己手上的资源选择进入方式 [ready]
- `us-h-seeker-confirm-shortlist` — 求职者确认短名单（传统资源路径） [ready]
- `us-h-seeker-approve-outreach` — 求职者审话术并批发送 [ready]
- `us-h-seeker-narrate-experience` — 求职者口述真实经历供简历与试作用 [ready]
- `us-h-seeker-approve-trial` — 求职者拍板试作边界（三件套） [ready]
- `us-h-seeker-decide-offer` — 求职者拍板 offer（依据核验卡） [ready]
- `us-h-recruiter-choose-path` — 招聘方按自己手上的资源选择招聘方式 [ready]
- `us-h-recruiter-write-commitment` — 招聘方立可裁承诺（人定边界与判据） [ready]
- `us-h-recruiter-decide-bid` — 招聘方审议价书与试作并结构化拍板 [ready]
- `us-h-org-choose-channels` — 组织内部为一次招聘选择通道组合 [ready]
- `us-h-arbiter-rerun-verdict` — 仲裁者按判据复跑裁决 [ready]
- `us-a-seeker-search` — 副驾经兼容通道按条件取数（JSON 信封） [ready]
- `us-a-seeker-outreach-execute` — 副驾执行已确认的打招呼（节流+回执） [ready]
- `us-a-seeker-followup-digest` — 副驾聚合会话/投递/面试为跟进数据 [ready]
- `us-a-import-jobposting` — agent 导入岗位即归一化并挂主体锚（兼容入口） [ready]
- `us-a-apply-executor` — 本地执行器代跑投递（云端只存意图，兼容层写路径） [draft]
- `us-a-fetch-truth` — agent 取数走真实登录态、风控结构化报错 [ready]
- `us-a-commitment-ledger` — agent 登记承诺/判据/裁决（幂等+陈旧扫描） [ready]
- `us-a-verdict-evaluate` — agent 按冻结判据求值裁决（非执行者视角） [ready]
- `us-a-trial-produce` — agent 代候选方完成试作交付并留证 [ready]
- `us-a-employer-attestation` — agent 查雇主事实（三源+零命中标注） [ready]
- `us-a-resume-draft` — agent 按 JD 草拟简历（只用已确认素材） [ready]
- `us-a-board-refresh` — agent 生成单文件看板（两通道数据合并） [ready]

### `product-blueprints/coding-workspace.yaml`（2 / 2）

- `us-cw-isolated-workspace` — 独立工作区，互不踩踏 [ready]
- `us-cw-artifacts-persist` — 产物留得住，归属可判 [ready]

### `product-blueprints/commitment-market.yaml`（4 / 4）

- `us-cm-supplier-bid-evidence` — 供给方带可复跑证据竞承诺 [ready]
- `us-cm-buyer-risk-budget` — 需求方为承诺组合设风险预算 [ready]
- `us-cm-arbiter-dispute-escalation` — 裁决异议走二次裁决与合议 [ready]
- `us-cm-lifecycle` — 承诺状态机、幂等提交、账本对账与退款撤销售后可复跑 [ready]

### `product-blueprints/component-supply.yaml`（5 / 5）

- `us-component-registry` — 组件登记表成为唯一准入真相 [draft]
- `us-surface-budget` — 四个表面各有 gzip 体积预算并卡在 CI [draft]
- `us-chart-adapter` — 图表由 echarts 按需注册的适配器提供 [draft]
- `us-theme-bridge` — 所有上游主题从 facet-tokens 派生 [draft]
- `us-ai-surface-kit` — 对话与工具轨迹面收敛为一套 [draft]

### `product-blueprints/conversation-outcomes.yaml`（17 / 17）

- `us-outcomes-first-class` — 对话产出物是一等公民，不是文件树 [ready]
- `us-outcomes-continuous-timeline` — 产出物以时间线呈现改了什么，而不是分支与提交号 [ready]
- `us-outcomes-cost-visible` — 每次产出都带资源与时间代价 [ready]
- `us-outcomes-rules-memory-boundary` — 规则变更与记忆写入各有状态边界 [ready]
- `us-outcomes-noise-collapse` — 高价值产出优先，代码与资产降噪为实现细节 [ready]
- `us-outcomes-rule-review-loop` — 规则变更可看 diff、确认或驳回，并持久记录 [ready]
- `us-outcomes-consumable` — 文档、看板与验证产出可直接消费 [ready]
- `us-outcomes-memory-readable` — 记忆产出可直接阅读，而不是只有“已记录” [ready]
- `us-outcomes-continue-work` — 从产出物一键继续工作，产出成为后续对话的起点 [ready]
- `us-outcomes-digest-export` — 一键复制当前范围的产出简报（Markdown） [ready]
- `us-outcomes-findable-attributed` — 产出可搜索，持续工作可看会话归属 [ready]
- `us-outcomes-freshness-trust` — 产出物状态可核对，不把已删除或已外部修改的产出说成“已产出” [ready]
- `us-outcomes-cost-time-attribution` — 产出物带耗时与所在回合的 Token 归属，持续工作成本按币种合计 [ready]
- `us-outcomes-continue-context-pack` — 继续工作携带可执行的上下文包，并可选择新对话或当前会话 [ready]
- `us-outcomes-change-inbox` — 持续工作有待处理收件箱、自上次查看以来变化与来源回合回链 [ready]
- `us-outcomes-rule-publish-effective` — 已确认规则可发布生效并撤销，随附 RBAC 指令真实落库生效，后续回合自动携带已发布规则 [ready]
- `us-outcomes-rule-review-handoff` — 规则审阅有备注、跨会话待审队列与可导出审阅记录，阶段只到“已确认（待发布）” [ready]

### `product-blueprints/crawl-platform.yaml`（3 / 3）

- `us-cp-manifest-goes-live` — 一份 manifest 上线一个新源 [ready]
- `us-cp-streams-not-buffers` — 抓取流式落库，条数上限封顶 [ready]
- `us-cp-portable-local` — 抓取能力搬到客户本地单机 [ready]

### `product-blueprints/data-intelligence.yaml`（3 / 3）

- `us-di-concept-entity-fetch` — 一句话按概念+实体取数，返回带来源的数据行 [ready]
- `us-di-source-failover` — 坏源自动切走，失败有账 [ready]
- `us-di-schedule-per-concept` — 刷新按概念排程，缓存读穿 [ready]

### `product-blueprints/data-ontology.yaml`（18 / 18）

- `us-ont-domain-inventory` — 按域浏览数据本体实体声明 [ready]
- `us-ont-entity-keys` — 每个实体带主键与显示列，可直接建图 [ready]
- `us-ont-relations` — 实体间关系以关系声明提供，边可直接对齐建图 [draft]
- `us-ont-shared-console` — 法律 KG 与数据本体共用一套域控制台 [draft]
- `us-ont-agent-batch` — agent 经 MCP 批量读本体声明 [ready]
- `us-ont-unit-ladder` — 单元机器判定与升格边界 [draft]
- `us-ont-proposal-intake` — 提案先进收件箱，人确认后才入本体 [draft]
- `us-ont-domain-context` — 开工前先看本域此刻的状态、待办与最近一次发布 [draft]
- `us-ont-actor-spend` — 本域用量按执行者拆账，失败于回答前的回合照实留行 [draft]
- `us-ont-surface-split` — 对外承诺只落在商业面工具上，内部评测与语料工具不算承诺 [draft]
- `us-ont-declaration-freshness` — 实体声明的读数自带来源与时点，消费者能自己判过没过期 [draft]
- `us-ont-quickstart-demo` — quickstart 能列出域并展示指定实体的主键与显示列 [ready]
- `us-ont-domain-export` — 整域本体声明可一次导出给下游建图 [draft]
- `us-ont-write-gate` — 缺主键或显示列的声明在写入时被拒 [draft]
- `us-ont-cross-domain-link` — 同一实体跨域出现时可对齐 [draft]
- `us-ont-declaration-diff` — 两版本体声明可 diff——实体与字段增删改名一眼可查 [draft]
- `us-ont-kg-relation-query` — 法律图谱只读关系查询——related / citing / overruled_by [ready]
- `us-ont-baseline-calibration` — 本体声明以基准快照对照校准，差异清单可复核 [ready]

### `product-blueprints/deploy-substrate.yaml`（5 / 5）

- `us-sub-one-declaration-three-forms` — 一份声明渲染三种形态 [ready]
- `us-sub-shared-substrate` — 领域层与能力层只写自己的 values [ready]
- `us-sub-cost-honest` — 请求与用量对得上 [ready]
- `us-sub-form-drift-visible` — 形态漂移当轮可见 [ready]
- `us-sub-single-database-one-postgres` — 一份数据只进一个 Postgres（客户本地单库） [ready]

### `product-blueprints/document-processing.yaml`（2 / 2）

- `us-dp-generate-editable` — 生成可编辑的三类文档 [ready]
- `us-dp-edit-in-place` — 原地修改并校验结构 [ready]

### `product-blueprints/ecommerce.yaml`（11 / 11）

- `us-ec-anonymous-catalog` — 匿名读商品目录，返回真实在售 SKU [ready]
- `us-ec-tenant-isolation` — 租户按精确路径隔离，读面不泄露他租户 [ready]
- `us-ec-stock-price-same-source` — 商品、价格与库存同源可被 agent 直接调 [ready]
- `us-ec-sku-lookup-by-id` — 按 SKU 号精确取回单品，比价脚本不必拉全目录 [draft]
- `us-ec-quickstart-answerable` — quickstart 一句话能拿到 SKU 的价格与库存 [ready]
- `us-ec-payment-guidance` — 下单后拿到付款指引，资金不出店面 [draft]
- `us-ec-catalog-truthful` — 目录读数忠实于库存，缺货即显示缺货 [draft]
- `us-ec-catalog-freshness` — 目录读数带采集时点，过旧明确标注 [draft]
- `us-ec-search-filter` — 按关键词与价格区间过滤目录 [draft]
- `us-ec-tenant-onboarding` — 新租户开通店面路径，目录立即可读 [draft]
- `us-ec-order-lifecycle` — 订单状态机、幂等下单、账本对账与退款售后可复跑 [ready]

### `product-blueprints/education.yaml`（18 / 18）

- `us-edu-web-license-catalog` — 匿名在启材网页检索素材，每条带许可层与可回访来源 [ready]
- `us-edu-agent-mcp-same-records` — 智能体经只读 MCP 读与网页同一份素材记录 [draft]
- `us-edu-commercial-metadata-only` — 商业平台素材只进元数据与外链，不取正文 [draft]
- `us-edu-subscribe-watch` — 登录建立订阅，新素材入库时盯梢 [draft]
- `us-edu-item-detail-three-fields` — 点开单条素材，三字段齐全并能回访来源 [draft]
- `us-edu-license-gate-before-use` — 按许可层决定能不能用，非公版回原平台判授权 [draft]
- `us-edu-catalog-intake-required-fields` — 编目入库三字段缺一不落库 [draft]
- `us-edu-agent-license-overview` — 智能体先取许可层概况，再按许可层检索 [draft]
- `us-edu-quickstart-subject-search` — quickstart 一句话按学科检索许可素材 [ready]
- `us-edu-source-recheck` — 每条素材的来源可回访，采集时间与当前可区分 [draft]
- `us-edu-license-deny-negative` — 非公版素材被请求正文时明确拒绝 [draft]
- `us-edu-agent-anonymous-readonly` — 匿名 MCP 只读——写入与订阅类调用被拒 [draft]
- `us-edu-teacher-suite-installable` — 教师在壹座装启材教师套件 v5，5 技能 + 3 个 MCP 可见可调 [draft]
- `us-edu-classroom-from-course` — 选好的课一键生成课堂链接，署名与 NC 标注不丢 [draft]
- `us-edu-learner-mastery-state` — 学生答一轮，掌握度、错因与下一步动作可读且可重放 [draft]
- `us-edu-course-to-lms` — 组装课导成 IMSCC 或经 LTI 1.3 挂进 LMS，进 LMS 可见 [draft]
- `us-edu-public-catalog-live` — qicai 公开面 3 只读工具匿名真调，返回带许可层的目录概况 [draft]
- `us-edu-empty-vs-error` — 教育检索空结果与目录通道故障分别返回，不把报错伪装成没有结果 [ready]

### `product-blueprints/erp.yaml`（12 / 12）

- `us-erp-ledger-balance` — 演示租户的科目余额可查，借贷自洽 [ready]
- `us-erp-three-way-match` — 订单·收款·库存三方同口径对账 [ready]
- `us-erp-industry-templates` — 换行业用模板，不重做科目与规则 [draft]
- `us-erp-posting-gap-queue` — 缺过账规则的事件挂「待补」，不硬过账 [draft]
- `us-erp-credit-exposure` — 客户额度、AR 与可用额度一眼看清 [draft]
- `us-erp-balance-drilldown` — 余额能下钻到组成它的每一笔分录 [draft]
- `us-erp-readonly-agent-access` — 只读凭据接上账本，agent 全链可脚本化 [draft]
- `us-erp-no-funds-negative` — 资金池/代收代付类请求被明确拒绝 [draft]
- `us-erp-template-switch` — 行业模板切换后科目与规则成套生效 [draft]
- `us-erp-invoicing-out-of-scope` — 开票/税务申报请求被明确指向域外 [draft]
- `us-erp-demo-tenant-replay` — 演示租户从空账本重放初始化 [draft]
- `us-erp-order-lifecycle` — ERP 订单状态机、幂等过账与红冲售后可复跑 [ready]

### `product-blueprints/facet-capability-assembly.yaml`（8 / 8）

- `us-capset-declare` — 能力清单化声明与自动派生 [ready]
- `us-capset-resolve` — 按目标装配最小充分能力集 [ready]
- `us-capset-snapshot-trace` — 装配快照随工作卡固化并在结算记录可追溯 [ready]
- `us-capset-runtime-auto` — 执行面自动装配，权限走 RBAC 统一裁决 [ready]
- `us-capset-team-profile` — 团队与岗位用能力需求档案声明，由 Facet 装配 [ready]
- `us-capset-verify-loop` — 用验证结果反向迭代能力、资源、团队与验证体系本身 [ready]
- `us-capset-exec-context` — 执行会话按能力集注入聚焦上下文 [ready]
- `us-capset-self-iterate-closure` — 自迭代闭环持久可恢复、MCP 真实接线、校准进入执行面 [ready]

### `product-blueprints/facet-components.yaml`（9 / 9）

- `us-fc-shared-tokens` — 两包共享一套 token，系统只覆写语义值 [ready]
- `us-fc-publish-npm` — facet-components 发 npm，拆掉源码桥 [ready]
- `us-fc-base-ui-primitives` — 交互原语切 Base UI，无障碍可测 [ready]
- `us-fc-registry-cli` — shadcn 兼容的 registry/CLI/preset 分发 [ready]
- `us-fc-adoption-inventory` — 全系统接入清单与哨兵，逐仓推进有度量 [ready]
- `us-fc-migration-path` — 旧原语到新库的迁移路径 [ready]
- `us-fc-pilot-zhengxin` — 政心 web 作为首个非 paas 试点接入 npm 组件库 [ready]
- `us-fc-agent-contract-sync` — agent 契约与实现同版本 [ready]
- `us-fc-visual-a11y-gate` — 示例、视觉回归与无障碍门 [ready]

### `product-blueprints/facet-core.yaml`（17 / 21）

- `us-local-zero-dependency` — 干净机器断网也能用完整条链 [ready]
- `us-one-core-two-hosts` — 本地与集群跑同一份核心产物 [ready]
- `us-plugin-add-only-diff` — 加能力只装插件，核心代码不动 [ready]
- `us-proposer-writes-conforming-blueprint` — 提案岗产出的蓝图直接过机检 [ready]
- `us-stories-climb-to-verified` — 故事能凭真实证据爬到 verified [ready]
- `us-facet-acp-conversation` — facet 有 ACP 会话与富对话渲染——参照 Orca/Hermes 的 agent 运行时形态 [ready]
- `us-facet-multi-agent-experience` — 多智能体交互体验——同屏看见所有 agent，Orca/Hermes 级别 [ready]
- `us-facet-task-dashboard` — facet 的 packs 与 lane/任务面可交互——看板不只是读数，能干活 [ready]
- `us-facet-paas-line-boundary` — facet 与 paas 是两个产品，耦合有边界账、可以分开出片 [ready]
- `us-slot-policy-shared-plane` — 槽位是 facet 与 pack 的共有机制——facet 配比例与数量，pack 在其下排准入顺序 [ready]
- `us-facet-team-knowledge-surface` — 团队成员的回合上下文带知库命中——知识页按岗可见 [draft]
- `us-facet-context-surface-landing` — 上下文按 harness 事实标准落位——prompt、skills、MCP 各有其位，落不了就点名 [ready]
- `us-facet-visible-files-surface` — 可见文件一层管——共享盘、私有区、注入的上下文文件同进一份清单，谁能看可判 [ready]
- `us-facet-context-surface-receipt` — 可回答「这个 agent 这一回拿到了哪些上下文与可见文件」——声明、生效、未落位都在一张回执上 [ready]
- `us-facet-context-surface-all-teams` — 所有智能体团队共用同一条上下文面注入链——tide 只是其中一个管开发的团队 [ready]
- `us-facet-work-runtime` — FACET 本地任务执行面——facet work 声明、定时、经 ACP harness 真执行 [ready]
- `us-facet-work-multi-node` — FACET 多节点任务执行面——一本工作账，多台机器按租约领取、各自执行 [ready]

### `product-blueprints/facet-infra-observability.yaml`（5 / 5）

- `us-infra-six-layer-overview` — 六层基础设施一页看清，未配置/空/读不到分开说 [ready]
- `us-infra-agent-view` — 每层展示 Agent 实际看到的声明面、投影面与允许集 [ready]
- `us-infra-same-snapshot-agent-readable` — 人类页面与 Agent 读同一份快照，知库可同源检索核对 [ready]
- `us-infra-capability-registry-views` — 一条装配链四种视角：基础层供给、Pack 装配、Agent 主体与共享能力目录 [ready]
- `us-infra-cloud-remote-provider-views` — 云端作为可禁用 remote provider：只读视图、连接状态、帮助入口与云端来源 [ready]

### `product-blueprints/facet-market.yaml`（6 / 6）

- `us-fm-anonymous-browse` — 免登看全在架 pack，不用先注册 [ready]
- `us-fm-filter-two-axes` — 按物种与分类两轴筛选，先看内容再决定 [ready]
- `us-fm-install-from-listing` — 订阅安装进目标 harness，装完指出下一步 [ready]
- `us-fm-one-listing-rule` — 市场格式与浏览面一份准入规则，不漂移 [ready]
- `us-fm-account-scoped-install` — 插件装给账号，不是装给 pod——每个账号有自己的已装集合，pod 无状态 [draft]
- `us-fm-install-without-repack` — 新插件上线不需要重打镜像或滚 platform [draft]

### `product-blueprints/facet-steward-team.yaml`（8 / 8）

- `us-steward-official-starter` — 「主理人团队」是用户自带的官方 starter 团队种子 [ready]
- `us-steward-team-discovery` — 主理人团队帮用户发现并安装系统已有的智能体团队 [ready]
- `us-steward-team-info` — 主理人团队了解各团队的信息并如实作答 [ready]
- `us-steward-work-plan` — 主理人团队替用户统筹安排工作计划 [ready]
- `us-steward-advice-system-tasks` — 秘书团与智囊团——给带证据的建议，告知系统任务 [ready]
- `us-steward-three-layer-interface` — 三层交互统一入口——对其他智能体团队、对主用户、其他协调事项 [ready]
- `us-steward-digital-twin-brain` — 主理人团队是个人数字分身的大脑（全景记忆 + 偏好 + 委托） [ready]
- `us-steward-cross-machine-dispatch` — 别台机器上的 facet 能直接调度本机的主理人团队 [ready]

### `product-blueprints/fd-pages.yaml`（10 / 10）

- `us-fp-site-publishing` — 站点发布、版本化与受控分享 [ready]
- `us-fp-operations-governance` — 运维治理、可观测性与配额 [ready]
- `us-fp-custom-domain-seo` — 自定义域名验证、Host 路由与搜索引擎收录开关 [ready]
- `us-fp-content-safety-integrations` — 内容安全扫描、WAF 兼容上传与 Git 部署集成 [ready]
- `us-fp-domain-edge-activation-check` — 自定义域名边缘激活自检（DNS/HTTPS/Host 三重探测） [ready]
- `us-fp-site-backup-restore` — 站点全量备份与可移植恢复 [ready]
- `us-fp-domain-self-service-activation` — 自定义域名自助激活与自动 HTTPS 闭环 [ready]
- `us-fp-custom-domain-edge-tls` — 自定义域名边缘按域签发与自动 HTTPS 路由 [ready]
- `us-fp-backup-automation` — 备份外置留存、远端校验与每周恢复演练自动化 [ready]
- `us-fp-observability-alerts` — 指标可观测性与主动告警评估闭环 [ready]

### `product-blueprints/goal-driven-self-iteration.yaml`（6 / 6）

- `us-goal-contract-queue` — 目标契约与证据候选队列持久化 [ready]
- `us-goal-pre-ci-loop` — 本地多轮收敛后再进 CI 的轮次状态机 [ready]
- `us-goal-stop-decision` — 自动停机、决策包与可恢复性 [ready]
- `us-goal-gap-scanner` — 从蓝图故事与活跃 change 自动扫描证据候选 [ready]
- `us-goal-work-adapter` — 经 Facet work 派发轮次任务并回填独立验证事件 [ready]
- `us-goal-drive-surface` — facet goal scan/drive CLI、执行元数据 API 与看板面板 [ready]

### `product-blueprints/gov-politics.yaml`（13 / 13）

- `us-gov-source-streams` — 按来源列出政务信息流与最近水位 [ready]
- `us-gov-source-health` — 实时查询来源健康状态 [ready]
- `us-gov-anomaly-surface` — 指出哪个来源当前水位异常 [ready]
- `us-gov-regime-indicators` — 政体指标经同一工具面取用 [draft]
- `us-gov-entity-dossier` — 实体档案经同一工具面取用 [draft]
- `us-gov-stream-diff` — 两个时点之间信息流的变化可查 [draft]
- `us-gov-alert-routing` — 来源异常按严重度分路通知 [draft]
- `us-gov-export-dataset` — 研究结论可整批导出（带出处的数据包） [draft]
- `us-gov-watermark-api` — 水位可机读——按来源取当前水位与更新时间 [draft]
- `us-gov-dossier-timeline` — 实体档案的时间线可扩读 [draft]
- `us-gov-watermark-regression-guard` — 水位回退不被当成正常推进吞掉 [draft]
- `us-gov-policy-scope-citation` — 政策文件作用面解读逐条带原文出处 [draft]
- `us-gov-empty-vs-error` — 政务信息流空结果与通道/区间故障分别返回，不把故障当无变化 [ready]

### `product-blueprints/harness-context-control.yaml`（4 / 5）

- `us-acp-harness-adaptation` — 已安装的 ACP Harness 都能被正确拉起，握手元数据不再丢弃 [ready]
- `us-acp-live-model-switch` — 同一会话内实时切换模型/思考力度，不丢对话；草稿选择在启动时生效 [ready]
- `us-acp-harness-model-display` — Harness 版本、真实模型选项与会话级模型归属可见 [ready]
- `us-acp-context-control` — 上下文用量透明、可告警、可控制注入，并能触发压缩或新开上下文 [ready]

### `product-blueprints/interaction-surface.yaml`（12 / 12）

- `us-surface-contract` — 表面契约把工作台与看板纳入规范 [draft]
- `us-fd-components-adopted` — FD components 成为唯一实现并被主链路依赖 [draft]
- `us-ui-import-gate` — 界面实现只有一个入口（构建期闸门） [draft]
- `us-workbench-spec-schema` — 工作台与看板由一份 spec 描述 [draft]
- `us-widget-kit` — widget 从代码声明升级为 spec 声明与 provider 注册表 [draft]
- `us-surface-renderer` — 一个 Workbench 表面吃 spec，页面不写布局 [draft]
- `us-dual-host-parity` — 同一份 spec 在 FACET 与壹座一致 [draft]
- `us-ability-interface-decl` — 能力声明自己的界面出口 [draft]
- `us-dashboard-action-rbac` — 看板的看与跑走同一裁决点 [draft]
- `us-widget-ability-trace` — 每个 widget 的取数与动作留痕 [draft]
- `us-dashboard-from-spec` — 看板由 spec 生成，手写 HTML 退场 [draft]
- `us-dashboard-read-honest` — 读面无假零、无假失败 [draft]

### `product-blueprints/investment-research.yaml`（10 / 10）

- `us-inv-series-lookup` — 一句话列出投研数据系列，取三个说明指标、行数与最新日期 [ready]
- `us-inv-alert-subscribe` — 按系列订阅告警，异常先行到达 [draft]
- `us-inv-dashboard-caliber` — 看板数据与取数同口径，可直接引用 [draft]
- `us-inv-agent-wiring` — 把数据系列接进自己的 agent [ready]
- `us-inv-series-registry` — 数据系列有可浏览的登记册（口径、频率、来源） [draft]
- `us-inv-alert-backtest` — 告警规则可先回测历史再启用 [ready]
- `us-inv-caliber-diff` — 同一指标两口径差异可直接对比 [draft]
- `us-inv-alert-delivery-log` — 订阅告警的投递有回执日志 [draft]
- `us-inv-demo-first-run` — 登录演示工作区，三步跑通首个取数请求 [ready]
- `us-inv-readonly-write-guard` — 查询与告警读取只读，写入须单独授权 [draft]

### `product-blueprints/law-workbench.yaml`（10 / 10）

- `us-lw-matter-workspace` — 在一个事项里收材料并跑审查表 [ready]
- `us-lw-citation-verify` — 审查结论逐条附引证核验与风险提示 [ready]
- `us-lw-tracked-revision` — 导出 Word 修订稿（原文+修订+批注+引证核验表） [ready]
- `us-lw-deliverable-pack` — 交付包与结构化导出 [ready]
- `us-lw-batch-review` — 多文件批量审查并导出批量 CSV [ready]
- `us-lw-industry-packs` — 垂直行业包一键安装并建事项 [ready]
- `us-lw-compliance-selfcheck` — 企业合规自查清单与事项 [ready]
- `us-lw-skills-builder` — Skills 模板安装与编辑 [ready]
- `us-lw-solution-observability` — 法律领域解决方案监控指标、验证清单与管理看板 [ready]
- `us-lw-retrieval-baseline` — 检索评测基准快照校准当前发布，快照过期显式告警 [ready]

### `product-blueprints/legal-text.yaml`（2 / 2）

- `us-lt-caliber-retrieval` — 按文书口径检索，结果带口径维度 [ready]
- `us-lt-cited-conclusion` — 结论带出处，引用可回链 [ready]

### `product-blueprints/long-term-collaboration.yaml`（19 / 27）

- `us-collab-auto-projection` — 常驻自动投影、实时工作驾驶舱与失败重试 [ready]
- `us-collab-context-pack` — 智能体可读上下文包与跨 harness 接力 [ready]
- `us-collab-standards-registry` — 长期标准目录、生效版本引用与修订叙事 [ready]
- `us-collab-attention-queue` — 统一审批/拍板队列与决策闭环 [ready]
- `us-collab-interaction-profiles` — 企业/角色交互 profile 与可审计差异 [ready]
- `us-collab-memory-knowledge` — 长期记忆与知识库回写/检索（永忆 fd-memory + 文档库） [ready]
- `us-collab-evolution-metrics` — 分世代/分企业 profile 的长期协作指标、快照与看板 [ready]
- `us-collab-metrics-telemetry` — 长期协作遥测补齐：上下文加载日志、接力成功率与标准引用扫描 [ready]
- `us-collab-notification-center` — 通知中心：投递计划、逐渠道回执、反馈与降噪遥测 [ready]
- `us-collab-metrics-completeness` — 长期协作指标补齐：验证后退回/重开、token 账本、隐式未读与跨租户隔离审计 [ready]
- `us-collab-metrics-regression` — 长期协作指标对比可用性修复与连续窗口回归判定 [ready]
- `us-collab-bdd-acceptance-coverage` — BDD 验收契约覆盖审计、门禁与看板（自迭代验收层） [ready]
- `us-collab-spec-harness-contract` — 规范驱动的 Harness 契约层：开工前装配基础设施与旧设施处置 [ready]
- `us-collab-runtime-enforcement-closure` — 运行时沙箱强制、账本绑定与可恢复执行闭环 [ready]
- `us-collab-capability-precipitation` — 能力候选自主沉淀、复用优先判重与显式晋升闭环 [ready]
- `us-collab-memory-maintenance` — 记忆效果反馈、自主维护计划与过期治理闭环 [ready]
- `us-collab-memory-transfer` — 跨 harness 记忆传递（digest 寻址 bundle、fail-closed 导入规划与事务 apply 审计） [ready]
- `us-collab-memory-conflict-resolution` — 记忆传递冲突收件箱与显式解决（快照、keep/merge/accept 与 stale fail-closed） [ready]
- `us-collab-memory-lineage` — 记忆血缘与跨 harness 溯源审计（supersede / transfer / conflict 图与 fail-closed 异常） [ready]

### `product-blueprints/marketing.yaml`（13 / 13）

- `us-mkt-landing-page` — 打开公开营销落地页并找到客服台入口 [ready]
- `us-mkt-entity-directory` — agent 经 market-public 查询营销实体目录 [ready]
- `us-mkt-overseas-signals` — 经出口层取回境外采购与招标信号 [draft]
- `us-mkt-signal-to-lead-campaign` — 信号转成线索并关联战役复盘 [draft]
- `us-mkt-data-coverage-browse` — 先看「你们有哪些数据」再决定问什么 [draft]
- `us-mkt-name-to-entity` — 把访客说的名字解析成实体（不必先知道实体代码） [draft]
- `us-mkt-verified-value-read` — 读到的数值必须来自已核验概念 [draft]
- `us-mkt-vertical-directories` — 用三个垂类名录与序列做选品与客户开发 [draft]
- `us-mkt-quickstart-signal-search` — quickstart 一句话找最近的境外采购信号 [ready]
- `us-mkt-egress-failure-visible` — 出口层失败可见，不静默吞成空结果 [draft]
- `us-mkt-campaign-review` — 战役可回查——线索按战役归组，复盘有读数 [draft]
- `us-mkt-inquiry-handoff` — 访客咨询从落地页客服台进队列，不落空 [draft]
- `us-mkt-signal-calibration` — 营销信号基准样例校准，状态/条数/线索数可回归 [ready]

### `product-blueprints/mobile-clients.yaml`（13 / 13）

- `S-mobile-shell-one-nav` — (untitled) [ready]
- `S-mobile-control-plane` — (untitled) [ready]
- `S-mobile-chat-parity` — (untitled) [ready]
- `S-mobile-inbox-decide` — (untitled) [ready]
- `S-mobile-control-plane-read` — (untitled) [ready]
- `S-mobile-fleet-status` — (untitled) [ready]
- `S-mobile-touch-and-perf-gate` — (untitled) [ready]
- `S-mobile-tide-debt` — (untitled) [ready]
- `S-mobile-offline-honest` — (untitled) [ready]
- `S-miniapp-ship-ready` — (untitled) [ready]
- `S-app-store-ready` — (untitled) [ready]
- `S-mobile-version-drift-gate` — (untitled) [ready]
- `S-mobile-locale-and-type` — (untitled) [ready]

### `product-blueprints/mobile-cloud-dev.yaml`（4 / 4）

- `us-mcd-ios-sim-evidence` — iOS 模拟器证据链（公开仓 macOS runner，免费） [ready]
- `us-mcd-android-cloud` — Android 云端模拟器回归（公开仓 ubuntu KVM，免费） [ready]
- `us-mcd-miniapp-remote-devtools` — 小程序云端 devtools 远控（自有 Windows 主机 + automator wsEndpoint） [ready]
- `us-mcd-agent-device-layer` — agent 交互式设备层（开源 agent-device，Steel 同款形态） [draft]

### `product-blueprints/multi-machine-dev-fleet.yaml`（7 / 7）

- `us-mm-node-onboard` — Windows 执行节点注册与可达性 [draft]
- `us-mm-workbench-per-node` — workbench_ref 绑到各机本地 worktree [draft]
- `us-mm-code-via-zhiku` — 本地代码经知库开放为 repo@commit 上下文 [draft]
- `us-mm-facet-dispatch` — facet 跨节点派发 tide 卡 [draft]
- `us-mm-central-verdict` — 判词仍由 CI 与 tide reader 统一裁决 [draft]
- `us-mm-lease-reclaim` — 节点租约与掉线回收 [draft]
- `us-mm-project-routing-mobile` — 项目维度多机路由与手机控制面 [ready]

### `product-blueprints/ops.yaml`（13 / 14）

- `us-single-point-freedom` — 关键服务无单点 [ready]
- `us-edge-multi-live` — 公网入口多上游多活 [ready]
- `us-disk-pressure-cycles` — 磁盘压力循环有闸 [ready]
- `us-cluster-object-hygiene` — 集群对象卫生有人管——尸体 pod 与 Job 史不堆积 [draft]
- `us-backup-restore-rehearsed` — 备份恢复演练有周期 [ready]
- `us-node-memory-budget` — 节点承载不超过物理内存预算 [ready]
- `us-workload-evacuable` — 峰谷负载可迁移，小内存节点不硬扛大负载 [ready]
- `us-external-probe-operator-card` — 外部探针把集群故障直接变成运维岗的卡 [ready]
- `us-sentinel-sustained-red` — 外部哨兵持续红不会静默 [ready]
- `us-control-plane-outage-playbook` — 运维岗有控制面/节点整机离线的处置手册 [ready]
- `us-control-plane-not-single-point` — 控制面与 MCP registry 不再单点 [ready]
- `us-operator-proactive-patrol` — 运维岗有常设巡检，主动管理线上事务 [ready]
- `us-shared-pg-space-reclaim` — 共享 PostgreSQL 陈数据按「备份→演练→删」回收 [ready]

### `product-blueprints/securities-trading.yaml`（11 / 11）

- `us-sec-account-summary` — 登录即看到账户摘要、持仓与最近成交 [ready]
- `us-sec-market-order` — 一句话市价单，即时看到成交与持仓变化 [draft]
- `us-sec-quant-evidence` — 量化工具带计算证据，结果可复核 [draft]
- `us-sec-reset-demo` — 试完一键复位，演示账户可复用 [draft]
- `us-sec-limit-order` — 限价单状态机可落单、到价成交、改单与撤单释放冻结 [ready]
- `us-sec-portfolio-breakdown` — 持仓按标的与策略双维度拆解 [ready]
- `us-sec-deterministic-replay` — 同一输入重放同一结果 [draft]
- `us-sec-reject-reasons` — 拒单有明确原因码，不静默失败 [draft]
- `us-sec-fill-receipt` — 成交回执机读可对账 [ready]
- `us-sec-reset-idempotent` — 重置幂等——连点两次复位结果一致 [ready]
- `us-sec-order-history` — 订单生命周期可回查——从提交到成交/撤销全链 [ready]

### `product-blueprints/sentiment-analysis.yaml`（16 / 16）

- `us-ss-batch-score` — 批量提交文本，按条返回情感评分 [ready]
- `us-ss-audit` — 每条评分带可回查的逐字证据 [ready]
- `us-ss-batch-review` — 按批次回查历史评分 [draft]
- `us-ss-model-version` — 打分口径版本化，跨版本可比不覆盖 [ready]
- `us-ss-not-index` — 区间聚合是分布统计，不是情绪指数 [ready]
- `us-ss-gold-eval` — 金标评测与置信度校准 [draft]
- `us-ss-economy-online-revoke` — 在线吊销一条评分记录：复核后结论可撤回 [draft]
- `us-ss-calibration-drift-alert` — 口径漂移与置信度漂移的告警 [draft]
- `us-ss-quickstart-guide` — 首跑者 3 步拿到第一条可引用评分 [draft]
- `us-ss-batch-failure-isolation` — 批量评分里单条失败不拖垮整批 [draft]
- `us-ss-batch-progress` — 批量队列的进度可见——排队、进行、完成计数不是盲盒 [draft]
- `us-ss-export` — 评分结果整批导出，带逐条来源 [draft]
- `us-ss-correction-feedback` — 错分可提交纠错，进复核队列而不是直接改分 [draft]
- `us-ss-retention-policy` — 待评分文本的保留期有明文与默认值 [draft]
- `us-ss-score-confidence` — 每条评分带置信度读数，低置信单独可查 [draft]
- `us-ss-language-coverage` — 中英混排文本的评分口径有明示 [draft]

### `product-blueprints/serious-social.yaml`（7 / 7）

- `us-zhiyu-coattend-room` — 人和自己的智能体分身同处一室对话 [ready]
- `us-zhiyu-voice-meeting` — 语音/会议场景里分身旁听并接话 [draft]
- `us-zhiyu-im-bridge-oneseat` — 同一场对话延伸到 IM 群，不串台不重 [ready]
- `us-zhiyu-guest-embed` — 网站嵌入访客席位，不登录也能进门 [ready]
- `us-zhiyu-presence-truth` — 分身在场状态与授权来源可判 [ready]
- `us-zhiyu-message-dedup` — 多渠道消息去重——同一句话只出现一次 [draft]
- `us-zhiyu-room-scope` — 一场一域——空间的内容与权限不越界 [draft]

### `product-blueprints/serious-text.yaml`（18 / 18）

- `us-st-doc-caliber` — 按文书口径检索条文、决定书与公文 [ready]
- `us-st-provenance` — 每条结果都可回溯到出处并可引用 [ready]
- `us-st-presets` — 常用检索预设直接调用 [draft]
- `us-st-role-suites` — 按业务角色组合套件，基础检索始终在场 [ready]
- `us-st-three-faces` — 三个面同一份检索能力 [draft]
- `us-st-credential-lifecycle` — 检索凭据可自查、可吊销 [ready]
- `us-st-citation-export` — 检索结果可整批导出为可引用的引证清单 [draft]
- `us-st-time-validity` — 按时间效力筛选——只取现行有效的条文 [draft]
- `us-st-similar-case` — 类案检索——按事实要点找相似判决 [draft]
- `us-st-cite-graph` — 条文之间的引证关系可追溯 [draft]
- `us-st-quickstart-fine-range` — quickstart 一句话检索罚款幅度段落 [ready]
- `us-st-not-legal-advice` — 结果自带「不是法律意见」边界声明 [draft]
- `us-st-large-result-paging` — 大结果集分页可翻，总量可见 [draft]
- `us-st-saved-search` — 检索式可保存复用并分享给同事 [draft]
- `us-st-citation-validity` — 引证清单每条可单独验真到源 [draft]
- `us-st-credential-scope` — 检索凭据按面分权——吊销即时生效 [draft]
- `us-st-authority-verify` — 一段文本里的法条与指导案例逐条核验现行状态 [ready]
- `us-st-empty-vs-error` — 严肃文本检索空结果与语料通道故障分别返回 [ready]

### `product-blueprints/service-desk.yaml`（2 / 2）

- `us-sd-seamless-handoff` — agent 接待无缝转人工 [ready]
- `us-sd-ticket-ownership` — 工单分工与跟进到底 [ready]

### `product-blueprints/team-builder.yaml`（9 / 9）

- `us-tb-build-domain-bench-ontology-verify` — 建队能力域默认带知验台的本体与验证方案 [ready]
- `us-tb-bench-facet-pack` — 知验台成为 facet 基础 pack，可下载到本地长期使用和管理 [ready]
- `us-tb-member-memory-choice` — 建队时为岗位选择永忆与记忆机制 [ready]
- `us-tb-member-notify-choice` — 建队时为岗位选择消息通知机制 [ready]
- `us-tb-member-knowledge-role` — 建队时为岗位选择知库权限 [ready]
- `us-tb-rbac-by-preference` — 建队时按用户偏好给智能体授予基础设施权限与能力（agent RBAC） [ready]
- `us-tb-self-iteration-usage` — 团队按实际使用情况定期自迭代（只出建议单，人批后生效） [ready]
- `us-tb-build-snapshot-prefetch` — 建队即存构建快照——只依赖内部组件，为以后迭代预存必要信息 [ready]
- `us-tb-interaction-trace-store` — 关键对话与智能体交互结构化留存，可导出供系统迭代与模型微调 [ready]

### `product-blueprints/tide-dashboard.yaml`（13 / 15）

- `us-pack-carries-dashboard` — pack 自带看板，装即托管 [ready]
- `us-dashboard-three-channels` — 同一产物三通道一致 [ready]
- `us-local-pack-dashboards` — 本地 facet dashboard 列出并打开本机已装 pack 的看板 [ready]
- `us-human-attention-queue` — 一屏「我现在该关心什么」 [ready]
- `us-agent-activity-timeline` — 按时间轴的 agent 活动流 [ready]
- `us-human-intervention` — 从看板就地介入（仅 local 模式） [ready]
- `us-board-reads-are-honest` — 每个数字都注明来源与新鲜度 [ready]
- `us-board-per-personal-ledger` — 每个人/小团队一块自己的看板，台账彼此独立 [ready]
- `us-many-pack-dashboards` — 多个 pack 的多个看板并列可管理 [ready]
- `us-board-is-usable` — 看板真的能给人用，不是骨架 [ready]
- `us-card-first-board` — 卡片是一等对象，看板围绕卡片组织而不是表格行 [ready]
- `us-card-carries-context` — 卡片自带关联信息，点开即见全貌 [ready]
- `us-card-manages-work` — 卡片是管理工作的地方（不是只看） [ready]

### `product-blueprints/tide-verification.yaml`（1 / 3）

- `us-tide-verification-historical-backfill` — 历史测试批量补挂到蓝图故事与验收场景，并为关键界面故事补视觉证据 [ready]

### `product-blueprints/tide.yaml`（55 / 61）

- `us-tide-dispatch-opens-wave` — 一条命令把 change 清单开成可读的波次 [ready]
- `us-tide-implement-gate-not-ticks` — 实施在隔离树里干，完成由 gate 判而不是勾选 [ready]
- `us-tide-verify-evidence-not-verdict` — 验证岗产证据，verdict 由确定性 gate 给 [ready]
- `us-tide-steward-three-rows` — 合并只认 implement/review/verify 三行齐备 [ready]
- `us-tide-ledger-answers-anytime` — 任何时刻能从台账答出谁在跑什么、卡在哪 [ready]
- `us-tide-evidence-per-change` — 每张卡的证据按 change 组织、可被合并门读到 [ready]
- `us-tide-budget-and-whitelist` — 并发与配额有闸，白名单外改动有记录 [ready]
- `us-tide-blueprint-drives-itself` — tide 自身演进也走蓝图→故事→change→卡 [ready]
- `us-tide-harness-usage-skill` — 任何 AI harness 会话按随包 skill 就能正确驱动 tide [ready]
- `us-tide-task-pool-decoupled` — 任务池与槽位解耦——任务聚合成批，槽位启动时才占 [ready]
- `us-tide-ci-verdict-per-delivery` — CI 判据按交付面分级——无关模块的红不挡本卡，schedule 面不进判词 [ready]
- `us-tide-aging-no-starvation` — 久未派发的 change 不会被永远挤在容量之外 [ready]
- `us-tide-flow-weight-tiers` — 流程重量分档——小改走快捷卡，模式变更才走全流程 [ready]
- `us-tide-timeout-means-burn-not-clock` — 回合超时是干烧探测，不是钟表处决——有进度就续跑 [ready]
- `us-tide-batch-dispatch` — 同类卡合批进 lane——批的聚合与 harness 选择按批决策 [ready]
- `us-tide-delivery-lands-without-human` — lane 交付自动落在 main 上——合并不再是交付成为事实的前提 [ready]
- `us-tide-roles-measure-themselves` — 每个岗位有可量的质量读数——返工/空转/首轮通过率按岗位算，缺口驱动 persona 迭代 [ready]
- `us-tide-coordinator-schedules` — 有专门岗位协调卡怎么安排——排期决策可读、可回放、先影子模式 [ready]
- `us-tide-cards-carry-prior-knowledge` — 卡带着先验知识出发——前置上下文从 facts/ 记忆库与文档库检索注入 [ready]
- `us-tide-supersede-retires-ghosts` — 被分卡取代的旧形态卡自动退役，且不得误伤活卡 [ready]
- `us-tide-judge-file-reachable` — 判官卡引用的仓内文件必须有实施卡能造出来 [ready]
- `us-tide-browser-evidence-local-and-cloud` — 浏览器验收在本地与云端各跑一遍，截图视频按 owner/run 组织且看板可见 [ready]
- `us-tide-reader-judges-what-matters` — CI 判官按交付面与触发面判——等待不是红，无关面不挡卡 [ready]
- `us-tide-worktree-per-change` — 每条 lane 一棵独立树，slug 不截断、merge 中的树先收尾再交付 [ready]
- `us-tide-fleet-observable` — 舰队健康一屏可读——派发、闸、证据、磁盘都在看板上有读数 [ready]
- `us-tide-env-gated-has-exit` — 环境门卡有确定的出口——真机轮来临时按登记清单兑现，而不是各自挂空 [ready]
- `us-tide-subscribe-not-poll` — 值守是订阅事件——watch --follow 与定时读者，而不是 sleep 后查一次 [ready]
- `us-tide-half-landed-recoverable` — 半落地的交付有确定的修复路径——pair-repair 把对面仓的缺口补齐或明确拒绝 [ready]
- `us-tide-wave-close-recoverable` — 波次收口与异常波次可回收——wave close 有活性判定，孤儿波次可被 inspect 清理 [ready]
- `us-tide-archive-when-done` — 完成的 change 自动归档，不靠人记得——archive-sweep 按「卡全终态 + strict 过」判定 [ready]
- `us-tide-dispatch-log-truthful` — 派发日志说的就是真发生的——launched/planned/skipped 三面一致且可对账 [ready]
- `us-tide-notes-evidence-hygiene` — 证据笔记不无限增殖——lane 的 verify 笔记按卡收敛，归档时留在 change 目录 [ready]
- `us-tide-card-lifecycle-intervention` — 卡的生命周期可人工干预——取消留审计、复活原位、追问续会话、落点可对账 [ready]
- `us-tide-role-handoff-carries-context` — 岗位交接带上下文——判词/交付/会话三层 handoff 进下游 prompt [ready]
- `us-tide-role-private-memory` — 岗位各看各的——独立记忆分区与知识检索域，交接收放按岗位 [ready]
- `us-change-solution-review-gate` — 解决方案先被人审过再写码——蓝图与实现之间的人工方案门 [ready]
- `us-tide-harness-busy-adaptive` — harness 忙时自适应——排队不再吃掉整卡 [ready]
- `us-tide-card-harness-routing` — 卡级 harness/model 路由=数据不是代码——不同情况派不同实现者 [ready]
- `us-tide-dispatch-resilience` — 派发是制度——每种失败都有具名退路，lane 不因单点失败空转 [ready]
- `us-tide-public-surface-fresh` — 公开面（README/领域页）跟着机制演进走，不落后于代码 [draft]
- `us-tide-lane-any-repo` — 工作区任何仓的 change 都能进泵——不止调度仓 [draft]
- `us-tide-landing-truthful` — 交付能前滚到 main，merge 卡不假收口——落地与合并的数据可信 [ready]
- `us-tide-intra-change-parallel` — 同一个 change 的多张卡能并行占多槽——白名单不相交才放行，done 即小步合入 drive 分支 [ready]
- `us-tide-merge-queue-preview-ci` — 合并队列 + 合并预览 CI——每批 rebase 预览判绿才原子落 main，红只退这一批 [ready]
- `us-tide-change-db-first` — change 状态数据库优先——PG 是唯一真源，openspec 文件只是渲染产物 [ready]
- `us-tide-read-surface-truth` — 读面说真话：默认 CLI 与泵读同一本活台账，gate 批量读不被大 detail 打穿 [ready]
- `us-tide-runtime-snapshot` — 运行态一屏一接口——只读聚合快照，working 只认真实 agent 会话/台账 running [ready]
- `us-tide-flow-templates` — 流程模板与岗位解耦——任务状态 × 流程节点 × 角色执行模式可配置 [ready]
- `us-tide-direction-evolution` — BDD 方向演进——蓝图 story 生命周期、change 处置与批量对齐 [ready]
- `us-tide-direction-residue` — 方向变化后的残留代码与 worktree 可追溯清收 [ready]
- `us-tide-dev-modes-workstreams` — 多开发模式与并行工作流——模式可版本化选择，Workstream 固定 mode 快照并行执行 [ready]
- `us-tide-mode-document-ledger` — 模式文档契约与运行态台账——模板 pin、阶段门禁、字段级诊断与取消关闭口径可追溯 [ready]
- `us-tide-iteration-proposal` — 版本提案与人在环审核——从蓝图故事生成可审阅的大版本提案 [ready]
- `us-tide-mode-material-package` — 模式选择与阶段材料包——按选定模式的文档契约生成可审阅草稿 [ready]
- `us-tide-approved-run-evidence-loop` — 审批后执行与证据回挂——从已批准提案创建 Workstream 并把真实证据结算回蓝图故事 [ready]

### `product-blueprints/verification-scaffold.yaml`（10 / 10）

- `us-vs-kernel-tri-state` — (untitled) [ready]
- `us-vs-ability-manifest` — (untitled) [ready]
- `us-vs-provider-contract` — (untitled) [ready]
- `us-vs-label-signature` — (untitled) [ready]
- `us-vs-domain-scan` — (untitled) [ready]
- `us-vs-sample-fan` — (untitled) [ready]
- `us-vs-sample-second-domain` — (untitled) [ready]
- `us-vs-sample-real-engine` — (untitled) [ready]
- `us-vs-sample-domain-health` — (untitled) [ready]
- `us-vs-gate-receipt-identity` — (untitled) [ready]

### `product-blueprints/video-creation.yaml`（11 / 11）

- `us-jc-script-to-shots` — 一句剧本拆成分镜与生成提示词 [ready]
- `us-jc-shot-to-video` — 真出片：分镜经 VAAS 图生视频渲染成 mp4 [ready]
- `us-jc-probe-before-burn` — 能力探测只读，先验车道再烧额度 [ready]
- `us-jc-asset-verifiable` — 每步产物带 asset_id 与 file_path 可核 [ready]
- `us-jc-job-submit-poll` — 生成任务可提交、轮询、取回 [draft]
- `us-jc-lane-preflight` — 出片前先探车道，不通不烧额度 [ready]
- `us-jc-quota-honest` — 缺登录或缺额度时明确拒绝，不产出半成品 [draft]
- `us-jc-script-structured` — 剧本拆解产物结构化可再喂 [draft]
- `us-jc-asset-list` — 产物可按批次回查与重下载 [draft]
- `us-jc-prompt-reproduce` — 提示词与产物成对，可复现同一镜头 [draft]
- `us-jc-facet-video-pack` — 视频任务经 FACET content/video pack 统一派发与验收 [ready]

### `product-blueprints/video-generation.yaml`（2 / 2）

- `us-vg-declarative-cut` — 声明式分镜与字幕，改一处重渲染 [ready]
- `us-vg-self-hosted-render` — 自有算力渲染，成片可取回 [ready]

### `product-blueprints/wanxing-runtime.yaml`（30 / 30）

- `us-wxr-serve-with-facade` — 上线即驻留，一个稳定门面 [ready]
- `us-wxr-metered` — 用量按次可查，归属跟凭据 [ready]
- `us-wxr-connectors` — 外部工具经连接器接入，可重指向 [ready]
- `us-wxr-lease-semantics` — 执行租约语义，僵死可回收、重跑可识别 [ready]
- `us-wxr-tenant-fairness` — 每租户配额与加权队列，单租户饿不死别人 [ready]
- `us-wxr-capacity-truth` — 容量与延迟有真实读数，缺数据不写零 [ready]
- `us-wxr-child-isolation` — 每个子进程有资源边界，故障不连坐 [ready]
- `us-wxr-controller-ha` — 控制面可多副本，单 leader 无重复轮次 [ready]
- `us-wxr-node-placement` — 节点画像与按画像放置 [ready]
- `us-wxr-deploy-convergence` — 部署面收敛到单一数据面与标准探针 [ready]
- `us-wxr-artifact-delivery` — 交付物走对象存储引用，git 不做大对象总线 [ready]
- `us-wxr-lease-durability` — 执行租约跨进程可恢复，a2a 自动携带、周期回收 [ready]
- `us-wxr-tenant-quota-shared` — 跨 runner 副本统一租户配额，排队有超时 [ready]
- `us-wxr-leader-partition` — 网络分区下 leader 快速失效，不双主驱动 [ready]
- `us-wxr-child-isolation-enforced` — 子进程资源边界落到内核级并端到端实测 [ready]
- `us-wxr-node-placement-gate` — 旧节点不得越级领取资源卡，三台节点升级画像能力 [ready]
- `us-wxr-artifact-delivery-locked` — 交付物引用映射跨进程安全，真实对象存储冒烟 [ready]
- `us-wxr-tenant-slot-reclaim` — 崩溃 runner 的租户配额槽位可回收，存活副本不被误收 [ready]
- `us-wxr-tenant-queue-wakeup` — 共享账本等待队列事件唤醒与轮询退避 [ready]
- `us-wxr-tenant-weighted-shared` — 共享账本跨租户按权重公平派发 [ready]
- `us-wxr-tenant-policy-conflict` — 共享账本租户策略冲突显式报错，不静默覆盖 [ready]
- `us-wxr-leader-partition-real-tcp` — 真实 PostgreSQL 加 TCP 冻结代理的分区探针 [ready]
- `us-wxr-leader-observability` — fleet status 暴露 leader 自检与降级快照 [ready]
- `us-wxr-tenant-slot-sweep` — 过期租户槽位由后台周期 sweep 回收（含多进程 kill 演练） [ready]
- `us-wxr-tenant-wakeup-scope` — 队列唤醒按租户作用域且退避上限可配 [ready]
- `us-wxr-tenant-policy-ops` — 租户配额策略的管理入口（fleet tenant-quota） [ready]
- `us-wxr-leader-degrade-visibility` — leader 快照降级显式化、陈旧标记与降级时间线 [ready]
- `us-wxr-metrics-scrape-cache` — 观测面指标抓取短 TTL 缓存与并发合并 [ready]
- `us-wxr-ci-verify` — CI 真跑 PG 往返与借边界契约（不 skip） [ready]
- `us-wxr-exec-plane-decouple` — 能力挂到常驻 harness 槽位、会话按租约调度、运行时镜像按 harness 拆薄 [ready]

### `product-blueprints/wanxing.yaml`（63 / 63）

- `us-wx-run-any-ai-workload` — 任何 AI 能力一次声明即上线运行 [ready]
- `us-wx-one-plane` — 一个平面看清并管住所有线上运行 [ready]
- `us-wx-lease-fair` — 租约与配额：单租户不饿死别人，故障租约可回收 [ready]
- `us-wx-managed-infra` — 纳管其他 AI 原生基础设施（契约接入，不夺产权） [ready]
- `us-wx-deliverable` — 公有云、私有化、多机同形交付 [ready]
- `us-wx-catalog-browse` — 目录里查得到服务，含定价与调用方式 [ready]
- `us-wx-metering-console` — 控制台按角色展示用量与结算 [ready]
- `us-wx-deploy-serve` — 服务部署一次即驻留，凭据即门面 [ready]
- `us-wx-playground-before-buy` — 目录里直接试调一次再决定买不买 [ready]
- `us-wx-retire-service` — 服务下架有确定的退役路径 [ready]
- `us-wx-call-trace` — 每次调用可回查轨迹（谁、何时、花多少） [ready]
- `us-wx-listing-review` — 服务上架有审核闸，未过审不进目录 [ready]
- `us-wx-version-pin` — 服务版本可锁定，调用方不被静默升级 [ready]
- `us-wx-sla-readout` — 每个服务的可用性读数公开可查 [ready]
- `us-wx-billing-dispute` — 用量争议可回查原始调用记录 [ready]
- `us-wx-admission-budget` — 预算与准入：谁能被调、花多少有硬护栏 [ready]
- `us-wx-tenant-budget-alerts` — 租户级花费预算与预算告警：跨 workload 管住总花费，越过阈值提前告警 [ready]
- `us-wx-caller-key-scope` — 调用方凭据作用域权限：只放行约定的方法与路径前缀 [ready]
- `us-wx-managed-infra-ops` — 被管基础设施的容量/用量读数与控制台登记探测 [ready]
- `us-wx-alert-webhooks` — 告警通知 Webhook 与投递留痕 [ready]
- `us-wx-runtime-audit` — 全局运行审计读面 [ready]
- `us-wx-managed-infra-remove` — 被管基础设施移除纳管 [ready]
- `us-wx-tenant-quota-console` — 租户配额控制台管理 [ready]
- `us-wx-runtime-health-alerts` — 运行质量告警 Webhook 事件（健康退化与 SLA 违约） [ready]
- `us-wx-tenant-quota-reset` — 租户配额恢复默认 [ready]
- `us-wx-tenant-audit` — 租户级配置审计读面 [ready]
- `us-wx-version-activate` — 工作负载版本显式激活与回滚 [ready]
- `us-wx-alert-silences` — 告警静默（维护窗口） [ready]
- `us-wx-managed-infra-sla-cost` — 被管基础设施 SLA / 成本读数 [ready]
- `us-wx-alert-delivery-retry` — 告警投递重试、死信与手动重放 [ready]
- `us-wx-canary-rollout` — 工作负载灰度发布与自动回滚 [ready]
- `us-wx-managed-infra-thresholds` — 被管基础设施 SLA / 成本阈值告警 [ready]
- `us-wx-rollout-auto-promote` — 灰度发布到期自动晋级 [ready]
- `us-wx-caller-key-lifecycle` — 调用方凭据有效期与按 key 限速 [ready]
- `us-wx-alert-dead-letter-batch-replay` — 告警死信按 Webhook 批量重放 [ready]
- `us-wx-workload-protection-limits` — 工作负载容量上限护栏 [ready]
- `us-wx-caller-key-rotation` — 调用方凭据无感轮换 [ready]
- `us-wx-alert-webhook-edit-rotate` — 告警 Webhook 编辑、启停与密钥轮换 [ready]
- `us-wx-workload-maintenance-window` — 工作负载维护窗口 [ready]
- `us-wx-caller-key-rotation-grace` — 调用方凭据轮换宽限期 [ready]
- `us-wx-alert-webhook-retry-policy` — 告警 Webhook 单条重试策略 [ready]
- `us-wx-rollout-weight-adjust` — 灰度权重在线调整 [ready]
- `us-wx-alert-webhook-workload-filter` — 告警 Webhook 工作负载过滤 [ready]
- `us-wx-maintenance-alert-silence` — 维护窗口内告警自动静默 [ready]
- `us-wx-sla-target-adjust` — SLA 目标在线调整 [ready]
- `us-wx-lease-admin-reclaim` — 租约管理员强制回收 [ready]
- `us-wx-audit-csv-export` — 审计 CSV 导出 [ready]
- `us-wx-key-policy-update` — 调用方凭据策略在线更新 [ready]
- `us-wx-workload-bulk-lease-reclaim` — 工作负载批量回收活跃租约 [ready]
- `us-wx-invocation-csv-export` — 调用轨迹 CSV 导出 [ready]
- `us-wx-caller-key-bulk-revoke` — 调用方凭据批量吊销 [ready]
- `us-wx-lease-admin-extend` — 租约管理员在线延长 [ready]
- `us-wx-invocation-caller-insights` — 调用轨迹按调用方筛选与调用方/错误码聚合 [ready]
- `us-wx-caller-key-expiring` — 调用方凭据到期预警查询 [ready]
- `us-wx-lease-stale-detection` — 租约心跳停滞检测 [ready]
- `us-wx-caller-error-rate-alert` — 调用方错误率 / 租约停滞 / 凭据到期 Webhook 告警 [ready]
- `us-wx-alert-delivery-filter` — 告警投递记录按事件 / 状态 / Webhook / 时间窗筛选 [ready]
- `us-wx-alert-delivery-stats` — 告警投递健康统计（窗口内按事件与 Webhook 聚合） [ready]
- `us-wx-alert-delivery-csv-export` — 告警投递筛选结果导出 CSV [ready]
- `us-wx-tenant-runtime-overview` — 租户运行总览 [ready]
- `us-wx-tenant-audit-csv-export` — 租户配置审计导出 CSV [ready]
- `us-wx-settlement-csv-export` — 结算明细导出 CSV [ready]
- `us-wx-fleet-scheduler-overview` — 调度账本总览——在万星控制台查看跨机 Fleet 调度器的目标/工作/节点摘要 [ready]

### `product-blueprints/wire-platform.yaml`（5 / 5）

- `us-wp-safe-self-serve-onboarding` — 开户幂等可重入，重跑不换凭据 [ready]
- `us-wp-credential-discipline` — key 只认 Bearer 头，明文仅交付一次 [ready]
- `us-wp-tenant-isolation` — 企业之间互不可见、互不可调 [ready]
- `us-wp-metering-follows-credential` — 计量归属跟凭据走，客户与平台调用分开对账 [ready]
- `us-wp-panel-caliber-visible` — 看板每块面板自带取数时间，陈旧显式可见 [ready]

### `product-blueprints/work-narrative.yaml`（3 / 3）

- `us-narrative-core-store-topic` — 叙事/事件 PG 持久化、未读 delta 与智语长期话题复用 [ready]
- `us-narrative-projectors` — 四类权威台账只读投影成可追溯叙事 [ready]
- `us-narrative-surface` — 叙事 API、CLI、看板与 Goal CLI 自动投影 [ready]

### `product-blueprints/yizuo-cluster.yaml`（2 / 2）

- `us-yzc-compose-team` — 能力域组合成团队 [ready]
- `us-yzc-iterate-without-rebuild` — 增删成员/换域不推倒重来 [ready]

### `product-blueprints/yizuo.yaml`（14 / 14）

- `S-story-status-one-screen` — 一屏看到所有用户故事的状态 [ready]
- `S-story-traceable-to-change` — 故事与 change 可双向反查 [ready]
- `S-blueprint-coauthor-draft` — 蓝图人机共创产草稿，采用前文件不变 [ready]
- `S-story-proposal-inbox` — agent 提议的新故事先进提案箱（未批） [draft]
- `us-yz-role-assembled-workspace` — 按角色开 workspace，首配装好套装、专家与首屏 [ready]
- `us-yz-fleet-from-template` — 智能体团队按模板实例化并值守 [ready]
- `us-yz-runs-and-usage-visible` — 工作面与运行记录可查，用量可结算 [ready]
- `us-yz-invite-gated-entry` — 内部试用按邀请进入，未授权者被明确挡住 [draft]
- `us-yz-fleet-cadence-visible` — 团队值守节奏与最近回合一眼可查 [draft]
- `us-yz-usage-settleable` — 用量按角色与周期可结算出账单读数 [draft]
- `us-yz-workspace-export` — 团队编制可整体导出再导入 [draft]
- `us-yz-workspace-lifecycle` — workspace 归档与恢复——数据不丢、成员可见 [draft]
- `us-yz-member-roles` — workspace 成员按角色分权——查看者不能触发运行 [draft]
- `us-yz-audit-trail` — 团队动作有审计轨迹——谁在何时改了什么 [draft]

### `product-blueprints/yongyi-memory.yaml`（10 / 10）

- `us-ym-cross-session` — 新会话接回上次的结论 [ready]
- `us-ym-handoff` — 会话收尾留结构化交接 [ready]
- `us-ym-agent-private` — 每个智能体有专属记忆区——兄弟互不可见 [ready]
- `us-ym-pack-shared` — 团队层共享记忆——按 grant 读、按 grant 写 [ready]
- `us-ym-temp-share` — 临时开放一段记忆——到期自动失效 [ready]
- `us-ym-admin-surface` — 人和 agent 都能快速管理永忆 [ready]
- `us-ym-temporal-truth` — 记忆有双时态——「什么时候是真的」与「什么时候记下的」分开 [ready]
- `us-ym-links-network` — 记忆是网不是堆——页与页自动链接、按关系召回 [ready]
- `us-ym-recall-quality` — 召回质量可度量——不是「感觉好用」 [ready]
- `us-ym-handoff-closure` — 交接有始有终——滞留的交接被点名，交接健康可度量 [ready]

### `product-blueprints/zhiku-knowledge.yaml`（7 / 7）

- `us-zk-fleet-context` — 团队成员回合带知库命中——知识页按岗可见 [draft]
- `us-zk-review-publish` — 知识写入先审核、对外发布两态 [draft]
- `us-zk-temp-share` — 临时开放知识切片——按过期失效 [draft]
- `us-zk-admin-surface` — 人和 agent 都能快速管理知库 [draft]
- `us-zk-freshness` — 知识会过期——每条知识有复审周期，过期点名而不是静默腐烂 [draft]
- `us-zk-memory-promotion` — 记忆升知识——经过验证的可复用结论从私人记忆晋升为团队知识 [draft]
- `us-zk-agent-draft-write` — 舰队产物落知库——agent 以草稿+来源写入，走审核 [draft]

### `product-blueprints/zhiyu-communication.yaml`（3 / 3）

- `us-zc-one-table` — 站内/IM/网站同一个在场 [ready]
- `us-zc-no-duplicate` — 消息重放不重复处理 [ready]
- `us-zc-comm-surface` — 智语作为人机协作场所消费交流内核 [ready]

## 被验证清单引用的测试文件 / Referenced Tests

| 测试文件 | 类型 | 绑定数 | 磁盘存在 |
| --- | --- | ---: | --- |
| `e2e/tide-verification-evidence.spec.js` | playwright | 1 | yes |
| `e2e/tide-verification-historical-visual.spec.js` | playwright | 2 | yes |
| `facet/acp-chat.test.mjs` | node | 1 | yes |
| `facet/gateway-catalog.test.mjs` | node | 1 | yes |
| `facet/tide-live-board.test.mjs` | node | 3 | yes |
| `facet/tide-verification-route.test.mjs` | node | 2 | yes |
| `facet/verify-evidence-bundle-route.test.mjs` | node | 2 | yes |
| `lib/native-delivery-retirement.test.js` | node | 1 | yes |
| `lib/tide-verification-auto-ingest.test.mjs` | node | 2 | yes |
| `lib/tide-verification.test.mjs` | node | 3 | yes |
| `lib/verify-evidence-bundle.test.mjs` | node | 2 | yes |
| `packages/facet-runtime/src/dispatch.test.mjs` | node | 1 | yes |
| `scripts/test-tide-adopt-guide.mjs` | node | 1 | yes |
| `scripts/test-tide-adopt.mjs` | node | 1 | yes |
| `scripts/test-verifiability-gate.mjs` | node | 1 | yes |
| `scripts/tide.test.mjs` | node | 1 | yes |
| `server/content-pack.test.js` | node | 1 | yes |
| `server/tide-dispatch.test.js` | node | 1 | yes |
| `test/acp-session-continuity.test.mjs` | node | 1 | yes |
| `test/capability-ledger.test.mjs` | node | 1 | yes |
| `test/capability-runtime.test.mjs` | node | 1 | yes |
| `test/context-surface.test.mjs` | node | 1 | yes |
| `test/harness-memory-contract.test.mjs` | node | 1 | yes |
| `test/memory-precipitation.test.mjs` | node | 1 | yes |
| `test/memory-review-queue.test.mjs` | node | 1 | yes |
| `test/memory-review.test.mjs` | node | 1 | yes |
| `test/model-training-pack.test.mjs` | node | 2 | yes |
| `test/perspective-ledger.test.mjs` | node | 1 | yes |
| `test/rbac-business-roles.test.mjs` | node | 1 | yes |
| `test/rbac-entry-identity-routes.test.mjs` | node | 1 | yes |
| `test/rbac-host-wire.test.mjs` | node | 1 | yes |
| `test/rbac-image-manifests.test.mjs` | node | 1 | yes |
| `test/rbac-policy-seed.test.mjs` | node | 1 | yes |
| `test/sprint-central-verify.test.mjs` | node | 2 | yes |

## 候选测试文件统计 / Candidate Tests

| 维度 | 数值 |
| --- | ---: |
| .js | 358 |
| .mjs | 968 |
| 合计 | 1326 |
| 已被验证清单引用 | 31 |
| 尚未挂账 | 1295 |

### 顶层目录分布

| 目录 | 候选测试数 |
| --- | ---: |
| `agent-runner` | 37 |
| `app` | 21 |
| `e2e` | 180 |
| `facet` | 118 |
| `fd-payments` | 20 |
| `gateway` | 2 |
| `lib` | 222 |
| `miniapp` | 13 |
| `openspec` | 18 |
| `opt` | 1 |
| `packages` | 47 |
| `packs` | 4 |
| `research` | 6 |
| `scripts` | 48 |
| `server` | 62 |
| `test` | 501 |
| `tmp` | 20 |
| `tools` | 1 |
| `web` | 5 |
