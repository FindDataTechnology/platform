# Delta: lex-mcp-surface (for lex-private-distribution-full)

> 此 delta 随 `lex-private-distribution-full` 归档时同步至主 spec `specs/lex-mcp-surface/spec.md`。
> 仅更新边界注记，不改动既有 REQUIREMENTS。
> **2026-12-08 状态复核**：本 delta 对应 task 4.1（法律域退役）与 task 3.1（LawBench 全量私有面）**均未执行 / 未产出**，主 spec 注记在归档前**不得**改为「已执行 / 已交付」。

## 变更说明

复核以下原归档裁剪项的当前状态：
- 「法律域从 business-mcp 退役」（原 task 7.2，本 change task 4.1）—— **BLOCKED_EXTERNAL，未执行**。
- 「私有化交付面 LawBench 全量工具」（原 task 6.4，本 change task 3.1）—— **BLOCKED_ENV，未产出**。

## 现状（2026-12-08 实测，证据见 `reports/4.1-convergence-baseline.md`）

- **法律域退役未执行**：
  - registry `fd-mcp-registry/faces/wire-customer.yaml` L90/91/95/96/97/98/105/106 仍把 8 个法律工具路由到 `/fd-find-data-business-mcp`；其余 7 个面 0 法律工具映射。
  - business-mcp `tool-surface.json` 4 组 / 8 法律工具仍在册 `commercial`，无 `authority` / `deprecated` 字段。
  - wire 导流名单、下线窗口、会签文档三仓 0 命中；主窗口未 GO 裁决。
- **LawBench 全量私有面未产出**：全栈入包 bundle 未构建、隔离环境未实测（见 `lex-private-distribution.delta.md`），私有面全量工具面不可用；对外 scope 不变。

## 修改点（待解除后再同步主 spec）

### 边界说明（主 spec 第 6-8 行附近）

**原文（保持不动）：**
> 边界说明（2026-10-12 归档裁剪）：法律域从 business-mcp 退役（task 7.2）需
> 跨线协调、本期未执行，已撤至 follow-up change `lex-private-distribution-full`；
> 私有化交付面（LawBench 全量工具）随 6.4 整机入包验收，本期未产出。

**待对应 task 解除并验收通过后，方可追加：**
> 2026-12-08 复核（`lex-private-distribution-full`）：
> - **法律域供给收敛（task 4.1）**：仍处双轨灰度态，退役未执行。阻塞于 wire 线导流名单
>   与下线窗口会签缺失、存量法律客户 / 调用量法律域子集不可拆分、主窗口未裁决。
>   验收目标（新开通仅 lex 入口、business-mcp 法律工具仅存量客户、标识与 provenance 对齐）
>   当前均未满足、未验证。
> - **私有化交付面 LawBench 全量工具（task 3.1）**：私有全量工具面尚未随 bundle 产出，
>   隔离环境安装验收未完成；对外 scope 仍仅含数据读取 / 检索 / 生成 / 评测类工具。

### 边界说明（主 spec 第 56-58 行附近，Requirement: business-mcp 法律域迁入）

**原文（保持不动）：**
> > 边界说明（2026-10-12 归档裁剪）：「观察期通过后从 business-mcp 联邦退役」
> > （task 7.2）涉及 wire 线存量客户导流，需跨线协调，**本期未执行**；该动作与
> > 其验收 scenario 已撤至 follow-up change `lex-private-distribution-full`。

**状态**：退役动作**未执行**，wire 导流名单 / 下线窗口未经会签；不得标注「已按协同窗口执行完成」。

### 边界说明（主 spec 第 47-48 行附近，Requirement: 对外面分级）

**原文（保持不动）：**
> 「私有面提供 LawBench 全量工具」随 6.4 整机入包验收（见 follow-up change
> `lex-private-distribution-full`）——本期私有化交付包尚未产出。

**状态**：私有化交付包**尚未产出**，LawBench 全量工具面在私有面**不可用**；不得标注隔离环境安装验收通过。

## 受影响 REQUIREMENTS

- **Requirement: registry 为对外唯一 API 门面** — 无行为变更。
- **Requirement: 法律检索工具契约** — 无行为变更。
- **Requirement: 对外面分级** — 私有面全量工具**尚未交付**；对外 scope 保持不变。
- **Requirement: business-mcp 法律域迁入** — 灰度双跑观察期未结束，退役**未执行**。
- **Requirement: 同一检索能力只有单一权威实现** — 当前仍双轨并存；退役后 lex 入口才成为唯一权威实现，此状态**尚未达成**。
- **Requirement: 对外商业工具声明输出结构** — 无行为变更。
- **Requirement: 结论性输出携带溯源** — 无行为变更。
- **Requirement: 声明与实返回一致** — 无行为变更。
