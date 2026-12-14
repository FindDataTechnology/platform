# Delta: fd-find-data-business-mcp (for lex-private-distribution-full)

> 此 delta 随 `lex-private-distribution-full` 归档时同步至主 spec `specs/fd-find-data-business-mcp/spec.md`。
> 仅更新边界注记，不改动既有 REQUIREMENTS。
> **2026-12-08 状态复核**：本 delta 对应 task 4.1（法律域从 business-mcp 联邦退役）**未执行（BLOCKED_EXTERNAL）**，主 spec 注记在归档前**不得**改为「已退役 / 已执行」。

## 变更说明

复核「法律域从 business-mcp 联邦退役」（原 task 7.2，本 change task 4.1）。结论：**退役未执行**；迁移期双轨态延续，8 个法律工具仍在册服务存量客户。

## 现状（2026-12-08 实测，证据见 `reports/4.1-convergence-baseline.md`）

- **工具仍在册**：`fd-find-data-business-mcp/tool-surface.json` 法律域 4 组 / 8 工具
  （`law`：`law_search`, `law_read`；`legal_docs`：`legal_docs_search`, `legal_docs_read`；
  `guide_cases`：`guide_cases_search`, `guide_cases_read`；`wenshu`：`wenshu_search`, `wenshu_read`），
  均 `level: commercial`；无 `deprecated` / `authority` 标注。
- **网关面未切**：registry `wire-customer.yaml` 仍将上述 8 工具后端指向 `/fd-find-data-business-mcp`。
- **存量客户仍在服务**：prod wire-api 计量库 business-mcp 服务级 6369 条（customer 轨，2026-11-04 → 2026-11-21）；可关联存量外部客户 `aloadtree@gmail.com`（id 5，active）。法律域分工具 / 分客户子集因 `tool_name` 缺失不可拆分。
- **跨线协同缺失**：导流名单、下线窗口、会签文档在 wire / registry / business-mcp 三仓 0 命中；主窗口未裁决。

## 修改点（待解除后再同步主 spec）

### 边界说明（主 spec 第 142-146 行附近，Requirement: 工具标识与注册目录对齐）

**原文（保持不动）：**
> > 边界说明（2026-10-12 归档裁剪）：「法律域从 business-mcp 联邦退役」（task 7.2）
> > 需与 wire 线协调导流与下线，**本期未执行**——本期仅完成灰度双跑期的职责承接与
> > 等价验证（task 7.1）。退役及其验收已撤至 follow-up change
> > `lex-private-distribution-full`。迁移期 business-mcp 法律域工具仍在册服务其
> > 存量客户，属有意保留的双轨态。

**待 task 4.1 解除并验收通过后，方可追加：**
> > **2026-12-08 复核（`lex-private-distribution-full`）**：法律域退役**尚未执行**。
> > 阻塞于 wire 线导流名单 / 下线窗口会签缺失、存量法律客户与调用量法律域子集不可拆分、
> > 主窗口未 GO 裁决。退役前 business-mcp 法律域工具继续在册服务存量客户；新客户开通路径
> > 是否仅走 lex 入口当前不可证（baseline §4）。退役验收（新开通仅 lex、在册调用仅剩存量、
> > 标识与 provenance 迁移不回归）待协同窗口执行后补证。

## 受影响 REQUIREMENTS

- **Requirement: 工具标识与注册目录对齐** — 无行为变更；法律域工具标识**尚未**迁移至 lex 入口，business-mcp 仍向 wire 客户面暴露法律工具。
- 其余 REQUIREMENTS 无行为变更（brand isolation、truthful miss handling、Logto JWT auth、full catalog visibility、fd-open-data-mcp library dependency、canonical store 等均保持不变）。
