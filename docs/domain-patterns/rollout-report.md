# 领域范式跨项目推广报告（Domain Pattern Rollout）

- 生成时间：2026-12-31T08:40:39.841Z
- portfolio：`/Users/chengsishi/finddata/paas-domain-orchestration-wt/docs/domain-patterns/project-portfolio.yaml`
- 模式：dry-run（未写入）

## 汇总

| 指标 | 数值 |
| --- | ---: |
| 项目总数 | 16 |
| 可访问 | 16 |
| 不可访问 | 0 |
| 已接入（adopted） | 7 |
| 未接入（unadopted） | 9 |
| 版本落后（outdated） | 0 |
| 缺失模块文件 | 95 |
| 待实现/待补证据模块 | 148 |
| 已登记实现模块 | 20 |
| 缺平台绑定 | 232 |
| 待验证门 | 124 |
| 本次写入文件 | 0 |

## 按项目

| 项目 | 领域 | 范式 | 接入状态 | 模块已实现/总数 | 缺模块 | 缺平台绑定 | 待验证门 | 缺口数 | 错误 |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `fd-lex` | `serious-text` | `retrieval-catalog@0.4.0` | unadopted | 0/10 | 10 | 16 | 8 | 46 |  |
| `fd-zhengxin` | `gov-politics` | `retrieval-catalog@0.4.0` | adopted | 10/10 | 0 | 0 | 8 | 8 |  |
| `fd-qicai-web` | `education` | `retrieval-catalog@0.4.0` | adopted | 2/10 | 0 | 16 | 8 | 32 |  |
| `fd-industry-data` | `education` | `retrieval-catalog@0.4.0` | unadopted | 0/10 | 10 | 16 | 8 | 46 |  |
| `law-bench-internal` | `law-workbench` | `analysis-workbench@0.4.0` | adopted | 1/10 | 0 | 16 | 8 | 33 |  |
| `fd-ontology-kernel` | `data-ontology` | `analysis-workbench@0.4.0` | adopted | 1/10 | 0 | 16 | 8 | 33 |  |
| `fd-bench-web` | `bench` | `analysis-workbench@0.4.0` | unadopted | 0/10 | 10 | 16 | 8 | 46 |  |
| `paas-invest-consolidation-20261229` | `investment-research` | `analysis-workbench@0.4.0` | unadopted | 0/10 | 10 | 16 | 8 | 46 |  |
| `fd-marketing-web` | `marketing` | `analysis-workbench@0.4.0` | unadopted | 0/10 | 10 | 16 | 8 | 46 |  |
| `fd-paper-trading` | `securities-trading` | `transaction-fulfillment@0.4.0` | unadopted | 0/12 | 12 | 16 | 8 | 50 |  |
| `fd-commitment-registry` | `commitment-market` | `transaction-fulfillment@0.4.0` | adopted | 2/12 | 0 | 16 | 8 | 34 |  |
| `fd-erp` | `erp` | `transaction-fulfillment@0.4.0` | unadopted | 0/12 | 12 | 16 | 8 | 50 |  |
| `fd-erp-vertical-api` | `erp` | `transaction-fulfillment@0.4.0` | unadopted | 0/12 | 12 | 16 | 8 | 50 |  |
| `fd-shop-directory` | `ecommerce` | `transaction-fulfillment@0.4.0` | adopted | 2/12 | 0 | 16 | 8 | 34 |  |
| `fd-official-web-tide` | `serious-social` | `surface-entry@0.4.0` | adopted | 2/9 | 0 | 12 | 6 | 25 |  |
| `fd-wanxing` | `wanxing` | `surface-entry@0.4.0` | unadopted | 0/9 | 9 | 12 | 6 | 38 |  |

## 缺口明细

### `fd-lex`（serious-text）

- [adoption-manifest-missing] 缺少 domain-pattern.yaml（应 pin retrieval-catalog@0.4.0）
- [module-missing] 缺少模块文件 domains/serious-text/pattern-modules/retrieval-catalog/data-surfaces/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/serious-text/pattern-modules/retrieval-catalog/data-surfaces/implementation.json）
- [module-missing] 缺少模块文件 domains/serious-text/pattern-modules/retrieval-catalog/search-ui/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/serious-text/pattern-modules/retrieval-catalog/search-ui/implementation.json）
- [module-missing] 缺少模块文件 domains/serious-text/pattern-modules/retrieval-catalog/freshness-evidence/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/serious-text/pattern-modules/retrieval-catalog/freshness-evidence/implementation.json）
- [module-missing] 缺少模块文件 domains/serious-text/pattern-modules/retrieval-catalog/write-entry/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/serious-text/pattern-modules/retrieval-catalog/write-entry/implementation.json）
- [module-missing] 缺少模块文件 domains/serious-text/pattern-modules/retrieval-catalog/goal-contract/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/serious-text/pattern-modules/retrieval-catalog/goal-contract/implementation.json）
- [module-missing] 缺少模块文件 domains/serious-text/pattern-modules/retrieval-catalog/packet-partition/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/serious-text/pattern-modules/retrieval-catalog/packet-partition/implementation.json）
- [module-missing] 缺少模块文件 domains/serious-text/pattern-modules/retrieval-catalog/acp-parallel-dispatch/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/serious-text/pattern-modules/retrieval-catalog/acp-parallel-dispatch/implementation.json）
- [module-missing] 缺少模块文件 domains/serious-text/pattern-modules/retrieval-catalog/verification-bindings/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/serious-text/pattern-modules/retrieval-catalog/verification-bindings/implementation.json）
- [module-missing] 缺少模块文件 domains/serious-text/pattern-modules/retrieval-catalog/narrative-memory/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/serious-text/pattern-modules/retrieval-catalog/narrative-memory/implementation.json）
- [module-missing] 缺少模块文件 domains/serious-text/pattern-modules/retrieval-catalog/self-iteration/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/serious-text/pattern-modules/retrieval-catalog/self-iteration/implementation.json）
- [contract-missing] 缺少受管契约 domains/serious-text/pattern-modules/retrieval-catalog/contract.mjs
- [platform-binding-missing] 平台能力 connector-ability 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 credential-resolve 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 rbac-decision 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-runtime 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-contract 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-manifest 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 artifact-ledger 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-i18n 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 domain-pattern-engine 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 orchestration-mode 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 sprint-packetization 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 acp-dispatch-policy 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 verification-bindings 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 work-narrative 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-gap-scan 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-loop 尚无已实现模块的绑定证据
- [verification-pending] 至少 3 条真实查询样例可复跑并命中预期字段（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 每条结果带来源与许可信息（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 无结果与数据源故障分别返回不同状态与文案（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 数据面更新时间可查且与声明一致（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）

### `fd-zhengxin`（gov-politics）

- [verification-pending] 至少 3 条真实查询样例可复跑并命中预期字段（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 每条结果带来源与许可信息（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 无结果与数据源故障分别返回不同状态与文案（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 数据面更新时间可查且与声明一致（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）

### `fd-qicai-web`（education）

- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/freshness-evidence/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/write-entry/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/goal-contract/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/packet-partition/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/acp-parallel-dispatch/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/verification-bindings/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/narrative-memory/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/self-iteration/implementation.json）
- [platform-binding-missing] 平台能力 connector-ability 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 credential-resolve 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 rbac-decision 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-runtime 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-contract 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-manifest 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 artifact-ledger 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-i18n 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 domain-pattern-engine 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 orchestration-mode 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 sprint-packetization 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 acp-dispatch-policy 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 verification-bindings 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 work-narrative 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-gap-scan 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-loop 尚无已实现模块的绑定证据
- [verification-pending] 至少 3 条真实查询样例可复跑并命中预期字段（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 每条结果带来源与许可信息（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 无结果与数据源故障分别返回不同状态与文案（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 数据面更新时间可查且与声明一致（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）

### `fd-industry-data`（education）

- [adoption-manifest-missing] 缺少 domain-pattern.yaml（应 pin retrieval-catalog@0.4.0）
- [module-missing] 缺少模块文件 domains/education/pattern-modules/retrieval-catalog/data-surfaces/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/data-surfaces/implementation.json）
- [module-missing] 缺少模块文件 domains/education/pattern-modules/retrieval-catalog/search-ui/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/search-ui/implementation.json）
- [module-missing] 缺少模块文件 domains/education/pattern-modules/retrieval-catalog/freshness-evidence/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/freshness-evidence/implementation.json）
- [module-missing] 缺少模块文件 domains/education/pattern-modules/retrieval-catalog/write-entry/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/write-entry/implementation.json）
- [module-missing] 缺少模块文件 domains/education/pattern-modules/retrieval-catalog/goal-contract/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/goal-contract/implementation.json）
- [module-missing] 缺少模块文件 domains/education/pattern-modules/retrieval-catalog/packet-partition/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/packet-partition/implementation.json）
- [module-missing] 缺少模块文件 domains/education/pattern-modules/retrieval-catalog/acp-parallel-dispatch/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/acp-parallel-dispatch/implementation.json）
- [module-missing] 缺少模块文件 domains/education/pattern-modules/retrieval-catalog/verification-bindings/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/verification-bindings/implementation.json）
- [module-missing] 缺少模块文件 domains/education/pattern-modules/retrieval-catalog/narrative-memory/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/narrative-memory/implementation.json）
- [module-missing] 缺少模块文件 domains/education/pattern-modules/retrieval-catalog/self-iteration/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/education/pattern-modules/retrieval-catalog/self-iteration/implementation.json）
- [contract-missing] 缺少受管契约 domains/education/pattern-modules/retrieval-catalog/contract.mjs
- [platform-binding-missing] 平台能力 connector-ability 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 credential-resolve 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 rbac-decision 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-runtime 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-contract 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-manifest 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 artifact-ledger 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-i18n 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 domain-pattern-engine 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 orchestration-mode 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 sprint-packetization 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 acp-dispatch-policy 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 verification-bindings 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 work-narrative 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-gap-scan 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-loop 尚无已实现模块的绑定证据
- [verification-pending] 至少 3 条真实查询样例可复跑并命中预期字段（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 每条结果带来源与许可信息（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 无结果与数据源故障分别返回不同状态与文案（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 数据面更新时间可查且与声明一致（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）

### `law-bench-internal`（law-workbench）

- [module-pending] 模块尚未登记有效实现证据（domains/law-workbench/pattern-modules/analysis-workbench/analysis-abilities/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/law-workbench/pattern-modules/analysis-workbench/workbench-ui/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/law-workbench/pattern-modules/analysis-workbench/calibration/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/law-workbench/pattern-modules/analysis-workbench/goal-contract/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/law-workbench/pattern-modules/analysis-workbench/packet-partition/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/law-workbench/pattern-modules/analysis-workbench/acp-parallel-dispatch/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/law-workbench/pattern-modules/analysis-workbench/verification-bindings/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/law-workbench/pattern-modules/analysis-workbench/narrative-memory/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/law-workbench/pattern-modules/analysis-workbench/self-iteration/implementation.json）
- [platform-binding-missing] 平台能力 connector-ability 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 credential-resolve 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-runtime 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-contract 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-manifest 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 rbac-decision 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 artifact-ledger 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-i18n 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 domain-pattern-engine 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 orchestration-mode 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 sprint-packetization 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 acp-dispatch-policy 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 verification-bindings 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 work-narrative 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-gap-scan 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-loop 尚无已实现模块的绑定证据
- [verification-pending] 至少 2 个可复核样例从原始数据到结论全链路可复跑（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 结论可追到依据与口径（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 基准/校准证据存在且与当前版本一致（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 数据与计算结果的更新时间可查（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）

### `fd-ontology-kernel`（data-ontology）

- [module-pending] 模块尚未登记有效实现证据（domains/data-ontology/pattern-modules/analysis-workbench/analysis-abilities/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/data-ontology/pattern-modules/analysis-workbench/workbench-ui/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/data-ontology/pattern-modules/analysis-workbench/calibration/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/data-ontology/pattern-modules/analysis-workbench/goal-contract/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/data-ontology/pattern-modules/analysis-workbench/packet-partition/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/data-ontology/pattern-modules/analysis-workbench/acp-parallel-dispatch/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/data-ontology/pattern-modules/analysis-workbench/verification-bindings/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/data-ontology/pattern-modules/analysis-workbench/narrative-memory/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/data-ontology/pattern-modules/analysis-workbench/self-iteration/implementation.json）
- [platform-binding-missing] 平台能力 connector-ability 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 credential-resolve 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-runtime 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-contract 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-manifest 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 rbac-decision 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 artifact-ledger 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-i18n 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 domain-pattern-engine 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 orchestration-mode 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 sprint-packetization 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 acp-dispatch-policy 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 verification-bindings 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 work-narrative 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-gap-scan 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-loop 尚无已实现模块的绑定证据
- [verification-pending] 至少 2 个可复核样例从原始数据到结论全链路可复跑（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 结论可追到依据与口径（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 基准/校准证据存在且与当前版本一致（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 数据与计算结果的更新时间可查（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）

### `fd-bench-web`（bench）

- [adoption-manifest-missing] 缺少 domain-pattern.yaml（应 pin analysis-workbench@0.4.0）
- [module-missing] 缺少模块文件 domains/bench/pattern-modules/analysis-workbench/data-sources/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/bench/pattern-modules/analysis-workbench/data-sources/implementation.json）
- [module-missing] 缺少模块文件 domains/bench/pattern-modules/analysis-workbench/analysis-abilities/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/bench/pattern-modules/analysis-workbench/analysis-abilities/implementation.json）
- [module-missing] 缺少模块文件 domains/bench/pattern-modules/analysis-workbench/workbench-ui/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/bench/pattern-modules/analysis-workbench/workbench-ui/implementation.json）
- [module-missing] 缺少模块文件 domains/bench/pattern-modules/analysis-workbench/calibration/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/bench/pattern-modules/analysis-workbench/calibration/implementation.json）
- [module-missing] 缺少模块文件 domains/bench/pattern-modules/analysis-workbench/goal-contract/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/bench/pattern-modules/analysis-workbench/goal-contract/implementation.json）
- [module-missing] 缺少模块文件 domains/bench/pattern-modules/analysis-workbench/packet-partition/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/bench/pattern-modules/analysis-workbench/packet-partition/implementation.json）
- [module-missing] 缺少模块文件 domains/bench/pattern-modules/analysis-workbench/acp-parallel-dispatch/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/bench/pattern-modules/analysis-workbench/acp-parallel-dispatch/implementation.json）
- [module-missing] 缺少模块文件 domains/bench/pattern-modules/analysis-workbench/verification-bindings/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/bench/pattern-modules/analysis-workbench/verification-bindings/implementation.json）
- [module-missing] 缺少模块文件 domains/bench/pattern-modules/analysis-workbench/narrative-memory/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/bench/pattern-modules/analysis-workbench/narrative-memory/implementation.json）
- [module-missing] 缺少模块文件 domains/bench/pattern-modules/analysis-workbench/self-iteration/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/bench/pattern-modules/analysis-workbench/self-iteration/implementation.json）
- [contract-missing] 缺少受管契约 domains/bench/pattern-modules/analysis-workbench/contract.mjs
- [platform-binding-missing] 平台能力 connector-ability 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 credential-resolve 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-runtime 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-contract 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-manifest 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 rbac-decision 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 artifact-ledger 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-i18n 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 domain-pattern-engine 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 orchestration-mode 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 sprint-packetization 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 acp-dispatch-policy 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 verification-bindings 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 work-narrative 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-gap-scan 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-loop 尚无已实现模块的绑定证据
- [verification-pending] 至少 2 个可复核样例从原始数据到结论全链路可复跑（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 结论可追到依据与口径（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 基准/校准证据存在且与当前版本一致（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 数据与计算结果的更新时间可查（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）

### `paas-invest-consolidation-20261229`（investment-research）

- [adoption-manifest-missing] 缺少 domain-pattern.yaml（应 pin analysis-workbench@0.4.0）
- [module-missing] 缺少模块文件 domains/investment-research/pattern-modules/analysis-workbench/data-sources/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/investment-research/pattern-modules/analysis-workbench/data-sources/implementation.json）
- [module-missing] 缺少模块文件 domains/investment-research/pattern-modules/analysis-workbench/analysis-abilities/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/investment-research/pattern-modules/analysis-workbench/analysis-abilities/implementation.json）
- [module-missing] 缺少模块文件 domains/investment-research/pattern-modules/analysis-workbench/workbench-ui/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/investment-research/pattern-modules/analysis-workbench/workbench-ui/implementation.json）
- [module-missing] 缺少模块文件 domains/investment-research/pattern-modules/analysis-workbench/calibration/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/investment-research/pattern-modules/analysis-workbench/calibration/implementation.json）
- [module-missing] 缺少模块文件 domains/investment-research/pattern-modules/analysis-workbench/goal-contract/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/investment-research/pattern-modules/analysis-workbench/goal-contract/implementation.json）
- [module-missing] 缺少模块文件 domains/investment-research/pattern-modules/analysis-workbench/packet-partition/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/investment-research/pattern-modules/analysis-workbench/packet-partition/implementation.json）
- [module-missing] 缺少模块文件 domains/investment-research/pattern-modules/analysis-workbench/acp-parallel-dispatch/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/investment-research/pattern-modules/analysis-workbench/acp-parallel-dispatch/implementation.json）
- [module-missing] 缺少模块文件 domains/investment-research/pattern-modules/analysis-workbench/verification-bindings/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/investment-research/pattern-modules/analysis-workbench/verification-bindings/implementation.json）
- [module-missing] 缺少模块文件 domains/investment-research/pattern-modules/analysis-workbench/narrative-memory/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/investment-research/pattern-modules/analysis-workbench/narrative-memory/implementation.json）
- [module-missing] 缺少模块文件 domains/investment-research/pattern-modules/analysis-workbench/self-iteration/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/investment-research/pattern-modules/analysis-workbench/self-iteration/implementation.json）
- [contract-missing] 缺少受管契约 domains/investment-research/pattern-modules/analysis-workbench/contract.mjs
- [platform-binding-missing] 平台能力 connector-ability 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 credential-resolve 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-runtime 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-contract 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-manifest 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 rbac-decision 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 artifact-ledger 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-i18n 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 domain-pattern-engine 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 orchestration-mode 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 sprint-packetization 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 acp-dispatch-policy 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 verification-bindings 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 work-narrative 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-gap-scan 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-loop 尚无已实现模块的绑定证据
- [verification-pending] 至少 2 个可复核样例从原始数据到结论全链路可复跑（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 结论可追到依据与口径（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 基准/校准证据存在且与当前版本一致（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 数据与计算结果的更新时间可查（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）

### `fd-marketing-web`（marketing）

- [adoption-manifest-missing] 缺少 domain-pattern.yaml（应 pin analysis-workbench@0.4.0）
- [module-missing] 缺少模块文件 domains/marketing/pattern-modules/analysis-workbench/data-sources/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/marketing/pattern-modules/analysis-workbench/data-sources/implementation.json）
- [module-missing] 缺少模块文件 domains/marketing/pattern-modules/analysis-workbench/analysis-abilities/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/marketing/pattern-modules/analysis-workbench/analysis-abilities/implementation.json）
- [module-missing] 缺少模块文件 domains/marketing/pattern-modules/analysis-workbench/workbench-ui/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/marketing/pattern-modules/analysis-workbench/workbench-ui/implementation.json）
- [module-missing] 缺少模块文件 domains/marketing/pattern-modules/analysis-workbench/calibration/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/marketing/pattern-modules/analysis-workbench/calibration/implementation.json）
- [module-missing] 缺少模块文件 domains/marketing/pattern-modules/analysis-workbench/goal-contract/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/marketing/pattern-modules/analysis-workbench/goal-contract/implementation.json）
- [module-missing] 缺少模块文件 domains/marketing/pattern-modules/analysis-workbench/packet-partition/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/marketing/pattern-modules/analysis-workbench/packet-partition/implementation.json）
- [module-missing] 缺少模块文件 domains/marketing/pattern-modules/analysis-workbench/acp-parallel-dispatch/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/marketing/pattern-modules/analysis-workbench/acp-parallel-dispatch/implementation.json）
- [module-missing] 缺少模块文件 domains/marketing/pattern-modules/analysis-workbench/verification-bindings/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/marketing/pattern-modules/analysis-workbench/verification-bindings/implementation.json）
- [module-missing] 缺少模块文件 domains/marketing/pattern-modules/analysis-workbench/narrative-memory/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/marketing/pattern-modules/analysis-workbench/narrative-memory/implementation.json）
- [module-missing] 缺少模块文件 domains/marketing/pattern-modules/analysis-workbench/self-iteration/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/marketing/pattern-modules/analysis-workbench/self-iteration/implementation.json）
- [contract-missing] 缺少受管契约 domains/marketing/pattern-modules/analysis-workbench/contract.mjs
- [platform-binding-missing] 平台能力 connector-ability 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 credential-resolve 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-runtime 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-contract 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-manifest 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 rbac-decision 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 artifact-ledger 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-i18n 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 domain-pattern-engine 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 orchestration-mode 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 sprint-packetization 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 acp-dispatch-policy 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 verification-bindings 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 work-narrative 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-gap-scan 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-loop 尚无已实现模块的绑定证据
- [verification-pending] 至少 2 个可复核样例从原始数据到结论全链路可复跑（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 结论可追到依据与口径（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 基准/校准证据存在且与当前版本一致（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 数据与计算结果的更新时间可查（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）

### `fd-paper-trading`（securities-trading）

- [adoption-manifest-missing] 缺少 domain-pattern.yaml（应 pin transaction-fulfillment@0.4.0）
- [module-missing] 缺少模块文件 domains/securities-trading/pattern-modules/transaction-fulfillment/state-machine/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/securities-trading/pattern-modules/transaction-fulfillment/state-machine/implementation.json）
- [module-missing] 缺少模块文件 domains/securities-trading/pattern-modules/transaction-fulfillment/channel-adapters/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/securities-trading/pattern-modules/transaction-fulfillment/channel-adapters/implementation.json）
- [module-missing] 缺少模块文件 domains/securities-trading/pattern-modules/transaction-fulfillment/ledger-idempotency/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/securities-trading/pattern-modules/transaction-fulfillment/ledger-idempotency/implementation.json）
- [module-missing] 缺少模块文件 domains/securities-trading/pattern-modules/transaction-fulfillment/after-sales/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/securities-trading/pattern-modules/transaction-fulfillment/after-sales/implementation.json）
- [module-missing] 缺少模块文件 domains/securities-trading/pattern-modules/transaction-fulfillment/transaction-ui/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/securities-trading/pattern-modules/transaction-fulfillment/transaction-ui/implementation.json）
- [module-missing] 缺少模块文件 domains/securities-trading/pattern-modules/transaction-fulfillment/state-machine-tests/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/securities-trading/pattern-modules/transaction-fulfillment/state-machine-tests/implementation.json）
- [module-missing] 缺少模块文件 domains/securities-trading/pattern-modules/transaction-fulfillment/goal-contract/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/securities-trading/pattern-modules/transaction-fulfillment/goal-contract/implementation.json）
- [module-missing] 缺少模块文件 domains/securities-trading/pattern-modules/transaction-fulfillment/packet-partition/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/securities-trading/pattern-modules/transaction-fulfillment/packet-partition/implementation.json）
- [module-missing] 缺少模块文件 domains/securities-trading/pattern-modules/transaction-fulfillment/acp-parallel-dispatch/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/securities-trading/pattern-modules/transaction-fulfillment/acp-parallel-dispatch/implementation.json）
- [module-missing] 缺少模块文件 domains/securities-trading/pattern-modules/transaction-fulfillment/verification-bindings/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/securities-trading/pattern-modules/transaction-fulfillment/verification-bindings/implementation.json）
- [module-missing] 缺少模块文件 domains/securities-trading/pattern-modules/transaction-fulfillment/narrative-memory/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/securities-trading/pattern-modules/transaction-fulfillment/narrative-memory/implementation.json）
- [module-missing] 缺少模块文件 domains/securities-trading/pattern-modules/transaction-fulfillment/self-iteration/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/securities-trading/pattern-modules/transaction-fulfillment/self-iteration/implementation.json）
- [contract-missing] 缺少受管契约 domains/securities-trading/pattern-modules/transaction-fulfillment/contract.mjs
- [platform-binding-missing] 平台能力 connector-ability 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 credential-resolve 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 rbac-decision 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-runtime 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-contract 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-manifest 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 artifact-ledger 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-i18n 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 domain-pattern-engine 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 orchestration-mode 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 sprint-packetization 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 acp-dispatch-policy 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 verification-bindings 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 work-narrative 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-gap-scan 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-loop 尚无已实现模块的绑定证据
- [verification-pending] 状态机全迁移路径有测试，非法迁移被拒（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 重复提交/重复回调不产生重复扣减或重复状态（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 对账任务可跑并产出差异清单（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 退款/售后主路径有端到端样例（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）

### `fd-commitment-registry`（commitment-market）

- [module-pending] 模块尚未登记有效实现证据（domains/commitment-market/pattern-modules/transaction-fulfillment/ledger-idempotency/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/commitment-market/pattern-modules/transaction-fulfillment/after-sales/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/commitment-market/pattern-modules/transaction-fulfillment/transaction-ui/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/commitment-market/pattern-modules/transaction-fulfillment/state-machine-tests/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/commitment-market/pattern-modules/transaction-fulfillment/goal-contract/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/commitment-market/pattern-modules/transaction-fulfillment/packet-partition/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/commitment-market/pattern-modules/transaction-fulfillment/acp-parallel-dispatch/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/commitment-market/pattern-modules/transaction-fulfillment/verification-bindings/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/commitment-market/pattern-modules/transaction-fulfillment/narrative-memory/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/commitment-market/pattern-modules/transaction-fulfillment/self-iteration/implementation.json）
- [platform-binding-missing] 平台能力 connector-ability 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 credential-resolve 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 rbac-decision 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-runtime 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-contract 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-manifest 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 artifact-ledger 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-i18n 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 domain-pattern-engine 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 orchestration-mode 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 sprint-packetization 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 acp-dispatch-policy 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 verification-bindings 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 work-narrative 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-gap-scan 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-loop 尚无已实现模块的绑定证据
- [verification-pending] 状态机全迁移路径有测试，非法迁移被拒（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 重复提交/重复回调不产生重复扣减或重复状态（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 对账任务可跑并产出差异清单（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 退款/售后主路径有端到端样例（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）

### `fd-erp`（erp）

- [adoption-manifest-missing] 缺少 domain-pattern.yaml（应 pin transaction-fulfillment@0.4.0）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/state-machine/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/state-machine/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/channel-adapters/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/channel-adapters/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/ledger-idempotency/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/ledger-idempotency/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/after-sales/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/after-sales/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/transaction-ui/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/transaction-ui/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/state-machine-tests/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/state-machine-tests/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/goal-contract/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/goal-contract/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/packet-partition/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/packet-partition/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/acp-parallel-dispatch/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/acp-parallel-dispatch/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/verification-bindings/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/verification-bindings/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/narrative-memory/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/narrative-memory/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/self-iteration/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/self-iteration/implementation.json）
- [contract-missing] 缺少受管契约 domains/erp/pattern-modules/transaction-fulfillment/contract.mjs
- [platform-binding-missing] 平台能力 connector-ability 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 credential-resolve 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 rbac-decision 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-runtime 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-contract 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-manifest 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 artifact-ledger 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-i18n 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 domain-pattern-engine 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 orchestration-mode 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 sprint-packetization 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 acp-dispatch-policy 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 verification-bindings 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 work-narrative 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-gap-scan 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-loop 尚无已实现模块的绑定证据
- [verification-pending] 状态机全迁移路径有测试，非法迁移被拒（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 重复提交/重复回调不产生重复扣减或重复状态（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 对账任务可跑并产出差异清单（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 退款/售后主路径有端到端样例（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）

### `fd-erp-vertical-api`（erp）

- [adoption-manifest-missing] 缺少 domain-pattern.yaml（应 pin transaction-fulfillment@0.4.0）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/state-machine/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/state-machine/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/channel-adapters/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/channel-adapters/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/ledger-idempotency/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/ledger-idempotency/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/after-sales/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/after-sales/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/transaction-ui/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/transaction-ui/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/state-machine-tests/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/state-machine-tests/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/goal-contract/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/goal-contract/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/packet-partition/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/packet-partition/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/acp-parallel-dispatch/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/acp-parallel-dispatch/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/verification-bindings/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/verification-bindings/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/narrative-memory/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/narrative-memory/implementation.json）
- [module-missing] 缺少模块文件 domains/erp/pattern-modules/transaction-fulfillment/self-iteration/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/erp/pattern-modules/transaction-fulfillment/self-iteration/implementation.json）
- [contract-missing] 缺少受管契约 domains/erp/pattern-modules/transaction-fulfillment/contract.mjs
- [platform-binding-missing] 平台能力 connector-ability 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 credential-resolve 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 rbac-decision 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-runtime 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-contract 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-manifest 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 artifact-ledger 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-i18n 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 domain-pattern-engine 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 orchestration-mode 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 sprint-packetization 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 acp-dispatch-policy 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 verification-bindings 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 work-narrative 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-gap-scan 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-loop 尚无已实现模块的绑定证据
- [verification-pending] 状态机全迁移路径有测试，非法迁移被拒（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 重复提交/重复回调不产生重复扣减或重复状态（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 对账任务可跑并产出差异清单（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 退款/售后主路径有端到端样例（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）

### `fd-shop-directory`（ecommerce）

- [module-pending] 模块尚未登记有效实现证据（domains/ecommerce/pattern-modules/transaction-fulfillment/ledger-idempotency/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/ecommerce/pattern-modules/transaction-fulfillment/after-sales/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/ecommerce/pattern-modules/transaction-fulfillment/transaction-ui/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/ecommerce/pattern-modules/transaction-fulfillment/state-machine-tests/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/ecommerce/pattern-modules/transaction-fulfillment/goal-contract/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/ecommerce/pattern-modules/transaction-fulfillment/packet-partition/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/ecommerce/pattern-modules/transaction-fulfillment/acp-parallel-dispatch/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/ecommerce/pattern-modules/transaction-fulfillment/verification-bindings/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/ecommerce/pattern-modules/transaction-fulfillment/narrative-memory/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/ecommerce/pattern-modules/transaction-fulfillment/self-iteration/implementation.json）
- [platform-binding-missing] 平台能力 connector-ability 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 credential-resolve 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 rbac-decision 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-runtime 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-contract 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-manifest 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 artifact-ledger 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-i18n 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 domain-pattern-engine 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 orchestration-mode 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 sprint-packetization 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 acp-dispatch-policy 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 verification-bindings 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 work-narrative 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-gap-scan 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-loop 尚无已实现模块的绑定证据
- [verification-pending] 状态机全迁移路径有测试，非法迁移被拒（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 重复提交/重复回调不产生重复扣减或重复状态（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 对账任务可跑并产出差异清单（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 退款/售后主路径有端到端样例（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）

### `fd-official-web-tide`（serious-social）

- [module-pending] 模块尚未登记有效实现证据（domains/serious-social/pattern-modules/surface-entry/link-check/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/serious-social/pattern-modules/surface-entry/goal-contract/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/serious-social/pattern-modules/surface-entry/packet-partition/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/serious-social/pattern-modules/surface-entry/acp-parallel-dispatch/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/serious-social/pattern-modules/surface-entry/verification-bindings/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/serious-social/pattern-modules/surface-entry/narrative-memory/implementation.json）
- [module-pending] 模块尚未登记有效实现证据（domains/serious-social/pattern-modules/surface-entry/self-iteration/implementation.json）
- [platform-binding-missing] 平台能力 ability-store 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-manifest 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 artifact-ledger 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-i18n 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 domain-pattern-engine 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 orchestration-mode 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 sprint-packetization 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 acp-dispatch-policy 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 verification-bindings 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 work-narrative 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-gap-scan 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-loop 尚无已实现模块的绑定证据
- [verification-pending] 列出的外链逐一可达或标注不可用及原因（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 对外口径与仓库事实核对一致（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）

### `fd-wanxing`（wanxing）

- [adoption-manifest-missing] 缺少 domain-pattern.yaml（应 pin surface-entry@0.4.0）
- [module-missing] 缺少模块文件 domains/wanxing/pattern-modules/surface-entry/entry-page/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/wanxing/pattern-modules/surface-entry/entry-page/implementation.json）
- [module-missing] 缺少模块文件 domains/wanxing/pattern-modules/surface-entry/copy-consistency/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/wanxing/pattern-modules/surface-entry/copy-consistency/implementation.json）
- [module-missing] 缺少模块文件 domains/wanxing/pattern-modules/surface-entry/link-check/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/wanxing/pattern-modules/surface-entry/link-check/implementation.json）
- [module-missing] 缺少模块文件 domains/wanxing/pattern-modules/surface-entry/goal-contract/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/wanxing/pattern-modules/surface-entry/goal-contract/implementation.json）
- [module-missing] 缺少模块文件 domains/wanxing/pattern-modules/surface-entry/packet-partition/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/wanxing/pattern-modules/surface-entry/packet-partition/implementation.json）
- [module-missing] 缺少模块文件 domains/wanxing/pattern-modules/surface-entry/acp-parallel-dispatch/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/wanxing/pattern-modules/surface-entry/acp-parallel-dispatch/implementation.json）
- [module-missing] 缺少模块文件 domains/wanxing/pattern-modules/surface-entry/verification-bindings/manifest.mjs
- [module-pending] 模块尚未登记有效实现证据（domains/wanxing/pattern-modules/surface-entry/verification-bindings/implementation.json）
- [module-missing] 缺少模块文件 domains/wanxing/pattern-modules/surface-entry/narrative-memory/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/wanxing/pattern-modules/surface-entry/narrative-memory/implementation.json）
- [module-missing] 缺少模块文件 domains/wanxing/pattern-modules/surface-entry/self-iteration/README.md
- [module-pending] 模块尚未登记有效实现证据（domains/wanxing/pattern-modules/surface-entry/self-iteration/implementation.json）
- [contract-missing] 缺少受管契约 domains/wanxing/pattern-modules/surface-entry/contract.mjs
- [platform-binding-missing] 平台能力 ability-store 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-manifest 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 artifact-ledger 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 ability-i18n 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 domain-pattern-engine 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 orchestration-mode 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 sprint-packetization 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 acp-dispatch-policy 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 verification-bindings 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 work-narrative 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-gap-scan 尚无已实现模块的绑定证据
- [platform-binding-missing] 平台能力 goal-loop 尚无已实现模块的绑定证据
- [verification-pending] 列出的外链逐一可达或标注不可用及原因（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 对外口径与仓库事实核对一致（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 长程编排模式快照可解析且绑定了 Tide/Acp/Verify 平台能力（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域蓝图有覆盖长程编排/自迭代/证据验收的 ready 故事（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 ready 故事的场景已登记 verification/bindings 验证绑定（需项目级验收证据/人工或 Tide 验证）
- [verification-pending] 领域 solution-design 实例与确定性巡检闭环健康（需项目级验收证据/人工或 Tide 验证）
