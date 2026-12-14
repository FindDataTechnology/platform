# Delta: lex-private-distribution (for lex-private-distribution-full)

> 此 delta 随 `lex-private-distribution-full` 归档时同步至主 spec `specs/lex-private-distribution/spec.md`。
> 仅更新边界注记，不改动既有 REQUIREMENTS。
> **2026-12-08 状态复核**：本 delta 对应 task 3.1 / 3.2 / 2.1 **未交付（PARTIAL_OFFLINE，实测阻塞）**，主 spec 注记在归档前**不得**改为「已交付 / 已验收」。

## 变更说明

承接归档裁剪项：
- 「单机一键安装与重装式升级」（原 task 6.4/6.5，本 change task 3.1/3.2）
- 「隔离环境核心能力可用 / embedding 本地化」（原 task 6.6，本 change task 2.1）

复核结论：三项均**只落地了离线骨架 / 模板**，bundle 未构建、隔离环境未实测、升级演练未做、embedding 未本地化对齐。

## 现状（2026-12-08 台账）

| 对应 task | 现状 | 解除条件 |
|---|---|---|
| 3.1 全栈入包 | **PARTIAL_OFFLINE**：`offline-deliverables/3.1-fullstack-bundle/fullstack-bundle-design.md`（compose 拓扑 / manifest schema / 构建器入口 / CI 守卫 / 安装脚本骨架）；镜像未构建、digest 未锁定、无隔离环境一键安装记录、法条 / 类案 / 合同生成离线可用性未验证。 | 镜像构建 + 隔离（无外网）环境一键安装实测通过 + provenance 三件套离线返回 + 注入云专属依赖的构建用例为红。 |
| 3.2 重装式升级演练 | **PARTIAL_OFFLINE**：`offline-deliverables/3.2-upgrade-drill/upgrade-drill-design.md`（演练主脚本 / 三类对账脚本 / 报告渲染骨架）；无 N 版实例 + 客户数据，演练未执行，无 `reports/3.2-upgrade-drill.md`。 | 装有 N 版本且积累客户数据（语料 / 生成物 / 配置）的实例上完成 N→N+1 升级并三类对账完整保留、旧版可回退。 |
| 2.1 embedding 本地化 | **PARTIAL_OFFLINE**：`offline-deliverables/2.1-embedding-local/embedding-local-design.md`（manifest 字段 / pyproject 可选依赖 / 下载校验脚本 / 适配器骨架 / 一致性校验脚本）；本地权重未随包提供、未做 1024 维 / plain chunk text 向量对齐实测、切换 / 回退路径未实操。 | 无外网环境法条语义检索可用；抽样历史 chunk 重嵌入与库内既有向量一致性记录在案；切换 / 回退可操作。 |

## 修改点（待解除后再同步主 spec）

### 边界说明（主 spec 第 8-11 行附近）

**原文（保持不动）：**
> 边界说明（2026-10-12 归档裁剪）：「单机一键安装与重装式升级」（task 6.4/6.5）
> 与「隔离环境核心能力可用」（依赖 6.4 整机入包与 6.6 embedding 本地化）
> **未交付**，已从本 delta 撤下；由后续 change `lex-private-distribution-full`
> 承接。本 delta 保留的是构建期已实证的机制。

**待对应 task 解除并实测通过后，方可追加：**
> 2026-12-08 复核（`lex-private-distribution-full`）：全栈入包、重装式升级演练、
> embedding 本地化**均未在隔离环境实测**；仅离线骨架就位（见 `offline-deliverables/`
> 2.1 / 3.1 / 3.2 目录）。隔离环境安装后的能力集、host_deltas 实测、向量一致性
> 对齐均待环境解除后补证。

### Scenario: 最小交付包安装后条级引用可用（主 spec 第 37-38 行附近）

**原文（保持不动）：**
> 「最小交付包安装后条级引用可用」随 6.4 整机入包验收（见 follow-up change
> `lex-private-distribution-full`）——本期实证到包内容与确定性重建，未实证安装。

**状态**：隔离环境安装验收**尚未完成**，条级引用离线可用性**未验证**；不得在主 spec 标注已可用。

### 验收口径（主 spec 第 66-67 行附近）

**原文（保持不动）：**
> 验收口径（本期）：本期实证到「制品同源 + 差异标注机制在役」；客户机房宿主
> 安装后的能力集实比对随 6.4 整机入包一并验收（见 follow-up change）。

**状态**：客户机房宿主安装后能力集实比对**未完成**，host_deltas 机制**未经实测验证**。

## 受影响 REQUIREMENTS

- **Requirement: 可私有化不变量（构建期）** — CI 守卫与未解锁云依赖指名机制为骨架，尚未在真实构建 / 隔离环境实测。
- **Requirement: 数据三档分层** — 分层方案在 bundle 设计骨架中，未随实际包落地验证。
- **Requirement: 增量更新通道** — 拉模式增量包 + 离线整包兜底为脚本骨架，未实测。
- **Requirement: 双宿主制品同源** — 同源构建器与 host_deltas 标注为设计方案，未实测验证。
