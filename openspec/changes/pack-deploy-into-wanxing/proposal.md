---
story: none
story_exempt_reason: "纯工具/测试基建：机制面：产品架构的层次划分（runtime 层 vs 业务层）与能力归属，不产出用户可感知的产品故事；各层产品故事由对应域蓝图承接"
---

# Proposal: pack-deploy-into-wanxing — 层次归位：萬星是 runtime 层，facet 是业务/通用能力层

## Why（用户 2026-12-16 架构裁决，二次修正）

原文：「我的意思是**萬星的定位应该是多 agent 协同的云端基础设施，比如 runtime 等。
业务层的能力其实是 facet 的，通用能力层**」

这是对前一轮（把部署校验/部署记录划给 facet、驻留管理留萬星）的**层次化修正**：
上一轮按「功能职责」分，用户指出应按**层次**分——

| 层 | 归属 | 内容 |
|---|---|---|
| **runtime 层** | **萬星** | 多 agent 协同的云端基础设施：harness runtime（dsh/acp/…）、驻留与调度、工作槽、集群与节点、会话生命周期、计量计费与门面鉴权 |
| **业务 / 通用能力层** | **facet** | pack（技能+persona+MCP 引用+服务契约）、MCP 服务目录与分发、业务能力域、蓝图层、各条产品线（识律/柏讯/智语/…）的领域逻辑 |

CONTEXT.md 的权威定义与之吻合：
- 萬星 = 「agents 的运行管理层：对常驻与短期的 agents 的监控与管理，底座不止 dsh、覆盖主流 harness」
- 谦面 = 「功能集与 MCP 服务经它发布、流转到壹座与其他编辑器」（业务层）

现状断层（取证）：萬星侧 `services/wanxing-facade/` 里混着两层的东西——
`cluster.js`/`lifecycle.js`/`core.js` 是 runtime 层（对），但 `deploy-preflight.js`
（harness/model/凭据校验的是 **pack 声明**）、`store.js` 的部署记录与 pack 版本
管理、`curation-overrides.json`（业务策展）是业务层，按层次归 facet。

## What Changes

1. **确立两层的边界契约**：runtime 层（萬星）只认「agent 运行单元」这一个抽象；
   业务层（facet）拥有 pack 的声明、校验、版本与策展。跨层接口 = facet 把「一个
   已校验的部署单元」交给萬星，萬星只负责把它跑起来并计量。
2. **归位清单**（本 change 只立契约，跨仓迁移每项后续一个 change）：
   | 现位于萬星 | 层次 | 目标 |
   |---|---|---|
   | deploy-preflight.js（harness/model/凭据校验） | 业务（校验 pack 声明）| facet |
   | store.js 的 pack 版本/部署记录 | 业务 | facet |
   | curation-overrides.json（策展） | 业务 | facet |
   | cluster.js / lifecycle.js / 驻留调度 | **runtime** | 萬星（保留） |
   | 计量/计费/门面鉴权/调用键 | **runtime** | 萬星（保留） |
3. **每个 pack 声明其 runtime 需求**：pack manifest 可声明 `runtime: { harness, model, resources }`，
   由 facet 校验完备性后交萬星执行——这是两层之间唯一的数据契约。

## 判据（负例自证）

- 边界校验器：给定 facet 侧一个 pack 的 runtime 声明，缺必填（harness/model）即拒并
  点名；给定萬星侧一个运行单元，其来源必须是「已由 facet 校验的部署单元」（负例：
  直接塞一个未校验 pack → 红）。
- 归位清单可机检：`grep` 确认「迁入 facet」三项在 facet 侧有目标模块/spec 条目。

## 不做

- 本 change 不搬代码（跨仓迁移每项一个 change）
- 不动萬星的 runtime 层（cluster/lifecycle/计量）
