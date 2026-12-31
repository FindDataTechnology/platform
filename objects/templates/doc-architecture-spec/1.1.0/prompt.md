# 生成提示：架构规格（architecture-spec）

你在为一个**有明确边界的机制或子系统**写架构规格，不是整个平台、客户解决方案或领域能力清单。

1. `summary`：一句话写清这个机制负责什么、不负责什么。
2. `invariants`：只写能被验证或能被源码定位的硬约束；每条带 `INV-*` 编号与验证方式。未实际跑过的写“源码审阅”，不要写成已验证。
3. `components`：列组件/模块职责与接口，不写部署细节；部署拓扑属于 solution-spec。
4. `boundaries`：明确 `owns` / `doesNotOwn`，防止后续把别的层的职责塞进来。
5. `decisions`：每条 ADR 写清决策与代价（consequence），不要只写“采用了 X”。
6. `verification`：写真实执行过的命令/结果；没验证的写 pending。
7. 架构图约束：单张 L2 图按阶段拆分，每张只留无回边主链路；图是从结构化关系派生的视图，不是真源。
8. 禁止占位符 `TODO/TBD/FIXME/__REQUIRED__`；`refs` 只放仓库内可解析相对路径。
9. 新增可选块 `risks`（v1.1）：对每条主要风险写清缓解措施与严重度；图视图遵循 `notes/view-policy.md` 的拆分与边数规则。
