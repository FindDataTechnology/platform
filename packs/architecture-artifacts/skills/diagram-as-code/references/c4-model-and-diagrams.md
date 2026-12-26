# C4 分层与图即代码工具选择

## 四层视图（每张只画一层）

| 层 | 读者 | 画什么 | 不画什么 |
|---|---|---|---|
| Context | 所有人 | 系统与外部用户/外部系统的关系 | 内部服务、库、表 |
| Container | 工程/架构 | 可部署单元（服务、前端、库、数据存储）与协议 | 类、函数、私有方法 |
| Component | 开发 | 单个容器内的模块/组件与职责 | 跨系统全局 |
| Code | 实现者 | 类/接口（通常由 IDE 生成，不手绘） | 业务全景 |

补充视图：动态图（一条关键路径的时序）、部署图（节点/环境/网络边界）。

## 工具选择

- **Mermaid**：零安装、GitHub/文档原生；适合时序、流程、简单组件。文件 `.mmd` / `.mermaid`，渲染 `mmdc -i in.mmd -o out.svg`。
- **PlantUML + C4-PlantUML**：严格 C4 标签体系、部署图；依赖 Java。文件 `.puml`，渲染 `plantuml -tsvg in.puml`。
- **D2**：现代自动布局、CLI 友好；适合部署/网络图。文件 `.d2`，渲染 `d2 in.d2 out.svg`。
- **Structurizr DSL**：模型驱动的 C4——一份模型派生 Context/Container/Component 多个视图，适合长期维护的架构。文件 `workspace.dsl`。
- **LikeC4**：代码即架构模型 + 可交互文档，适合想让架构文档可浏览的团队。
- **diagrams（Python）**：用代码画云架构图，输出 PNG/SVG；适合部署拓扑汇报，但需 Python 环境。

## 最小纪律

- 图即源码进仓（可 diff、可评审、可重渲染）；导出 SVG/PNG 只作预览证据。
- 节点命名用业务语言，不用内部代号；边标协议或方向。
- 一张图一个主题；复杂图拆多张并用 Artifact 血缘（`--source` / `--evidence`）关联。
- 变更图后同 id 重新登记，revision 自动 +1 并需重新评审。