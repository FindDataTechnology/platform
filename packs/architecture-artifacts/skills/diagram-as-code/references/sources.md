# 开源范式来源与采用边界

> 调研时间：2026-12-27。只吸收可落地的最小纪律，不引入整套重型文档平台。

## 参考项目 / 规范

- arc42 / arc42-template：https://github.com/arc42/arc42-template · https://arc42.org/
  - 采用：按关注点组织架构文档、明确质量目标与约束、文档即代码。
  - 不采用：全量 12 章逐项交付（裁剪为 arc42-lite 8 节）。
- C4 model：https://c4model.com/
  - 采用：Context / Container / Component / Code 分层；一张图只画一层。
- Structurizr DSL：https://github.com/structurizr/dsl · https://structurizr.com/
  - 采用：模型驱动多视图、图与文档同源。
- C4-PlantUML：https://github.com/plantuml-stdlib/C4-PlantUML
  - 采用：PlantUML 里的标准 C4 标签与图元。
- ADR（Architecture Decision Records）：https://adr.github.io/ · https://github.com/joelparkerhenderson/architecture-decision-record
  - 采用：Context / Decision / Consequences / Status；一决策一文；superseded 不删除。
- Mermaid：https://mermaid.js.org/ · D2：https://d2lang.com/ · LikeC4：https://likec4.dev/
  - 采用：图即代码、可 diff、可重渲染；按团队栈选工具。
- Backstage TechDocs：https://backstage.io/docs/features/techdocs/
  - 采用：docs-as-code、owner / review freshness、文档与组件同仓。
- ISO/IEC 42010 / iSAQB ADOC 课程资料：https://public.isaqb.org/curriculum-adoc/curriculum-adoc-en.html
  - 采用：架构描述要服务读者与关注点；不照搬标准条文。
- 参考文章：
  - https://community.archyl.com/blog/software-architecture-documentation-template
  - https://www.workingsoftware.dev/software-architecture-documentation-the-ultimate-guide/amp/
  - https://bewiseapps.com/software-architecture-wise/documenting-architecture/diagrams-as-code
  - https://repowise.dev/blog/comparisons/best-architecture-documentation-tools

## 我们补上的自有契约

- Artifact Ledger 一等账本：kind / audience / renderer / version+revision / status / sources / evidence / freshness / events。
- 审批绑定当前 revision；内容变化自动作废旧审批；publish 走门禁。
- 人侧看板 `/artifacts`：列表、筛选、按 renderer 预览、评审、发布、血缘时间线。
- 架构图放“领域解决方案”上下文：同一底座支撑多领域 Pack，而非纯内部组件清单。