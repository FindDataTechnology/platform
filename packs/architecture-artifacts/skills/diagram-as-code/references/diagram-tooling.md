# 图即代码工具对比与命令

| 工具 | 文件类型 | 安装（macOS 参考） | 渲染命令 | 最适合 |
|---|---|---|---|---|
| Mermaid CLI | `.mmd` / `.mermaid` | `npm i -g @mermaid-js/mermaid-cli` | `mmdc -i in.mmd -o out.svg` | 时序、流程、简单组件；GitHub 原生渲染 |
| PlantUML + C4-PlantUML | `.puml` | `brew install plantuml` | `plantuml -tsvg in.puml` | 严格 C4、部署图、企业已有栈 |
| D2 | `.d2` | `brew install d2` | `d2 in.d2 out.svg` | 自动布局、网络/部署图 |
| Structurizr CLI | `workspace.dsl` | 下载 release 或 Docker | `structurizr export -workspace workspace.dsl -format plantuml` | 模型驱动多视图、长期维护 |
| LikeC4 | `.c4` | `npm i -g likec4` | `likec4 build` | 架构模型 + 可交互站点 |
| diagrams (Python) | `.py` | `pip install diagrams` | `python diagram.py`（产出 png） | 云资源部署汇报图（非 C4 标准） |

## 选型建议

1. 默认 Mermaid：零安装、PR 可预览、评审成本最低。
2. 需要一份模型同时出 Context / Container / Component：Structurizr DSL。
3. 已有 PlantUML 流水线：C4-PlantUML，统一 include 版本。
4. 只画单张部署/网络图：D2。

## 登记与预览约定

- 源码登记：`--kind diagram`，renderer 自动推断为 `diagram`，看板以代码块展示源码（可复制重渲染）。
- SVG 登记：`--kind diagram --renderer image`（内容以 `<svg` 开头时 renderer 自动为 `image`），看板直接渲染图片；用 `--source artifact:<source-id>` 挂血缘。
- 图片文件（PNG/JPG/WebP）CLI 默认存路径不内联二进制；再看板只显示路径，需要展示时改用 SVG 或 `--url` 指向静态资源。
- 校验：先用 `facet artifact show <id>` 看 `renderer` 与 `freshness`，再打开 `/artifacts#artifact=<id>` 目视确认。