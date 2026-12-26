---
name: diagram-as-code
description: 用图即代码产出可复现架构图：按 C4 选视图，用 Mermaid / PlantUML C4 / D2 / Structurizr DSL 编写源码，校验渲染并登记为 diagram 产出物（附 SVG/PNG 证据）。当用户要画 C4、时序、部署或组件图，或把架构图变成可版本化源码时使用。
allowed-tools: Bash(facet:*), Bash(node:*), Bash(mmdc:*), Bash(plantuml:*), Bash(d2:*), Bash(which:*)
license: MIT
metadata:
  author: finddata
  version: "1.0.0"
---

# 图即代码（diagram-as-code）

> 图不是截图附件，而是可 diff、可评审、可重渲染的源码；导出的 SVG/PNG 是证据，不是唯一真源。

## 第 0 步：入口自检

```bash
command -v facet                    # 没有就用 node facet/cli/facet.js
command -v mmdc; command -v plantuml; command -v d2; command -v structurizr
facet artifact list --kind diagram --limit 1
```

- 没有渲染器二进制是合法状态：仍可登记源码为 `diagram` 产出物，并在输出里说明“未渲染，无图片证据”。
- `facet artifact list` 不可达（PG 问题）：停下报告，不要往本地文件假账本写。

## 入口分型：两条进入路径

- **模糊进入**（“画个架构图”“把系统关系画出来”）：先按 C4 选一层——给人看全局选 Context；给工程看服务边界选 Container；讲单服务内部选 Component；讲请求流程选 Sequence。判不准时列候选让用户选。
- **明确点名**（“用 Mermaid 画时序图并登记”“导出 Structurizr DSL”）：按指定工具与视图直接做，不擅自换语言。

## 选工具（按可复现与团队已有栈）

| 工具 | 适合 | 文件 | 渲染/校验 |
|---|---|---|---|
| Mermaid | 时序、流程、简单组件；GitHub/文档原生渲染 | `.mmd` / `.mermaid` | `mmdc -i in.mmd -o out.svg` |
| PlantUML + C4-PlantUML | 严格 C4 分层、部署图；团队已有 Java/PlantUML | `.puml` | `plantuml -tsvg in.puml` |
| D2 | 现代布局、网络/部署图，CLI 友好 | `.d2` | `d2 in.d2 out.svg` |
| Structurizr DSL | 模型驱动 C4：同一模型派生多视图 | `workspace.dsl` | Structurizr CLI / Lite export |
| LikeC4 | 代码即架构模型 + 可交互文档 | `.c4` | `likec4 build` |

不确定时优先 **Mermaid**（零安装、仓库原生）；需要严格 C4 多视图时选 **Structurizr DSL**；更细的取舍见 `references/diagram-tooling.md`。

## 一步步做

1. **定视图与边界**：写清图名、读者、范围（系统内/外）、不画什么。C4 分层见 `references/c4-model-and-diagrams.md`。
2. **写源码进仓**：例如 `docs/architecture/container.mmd`，节点命名用业务语言，边标注协议/方向；不要在图里塞长段说明（说明放正文/ADR）。
3. **校验/渲染**（有工具就做）：

```bash
mmdc -i docs/architecture/container.mmd -o docs/architecture/container.svg
# 或 plantuml -tsvg / d2 / structurizr export
```

4. **登记为产出物**：

```bash
# 源码版（任何机器都能重渲染）
facet artifact register --file docs/architecture/container.mmd \
  --id arch-container-diagram --title "C4 Container：核心服务边界" \
  --kind diagram --audience both \
  --summary "给工程看的容器层边界与调用关系" \
  --source file:docs/architecture/container.mmd --tag architecture --tag c4

# 有 SVG 时：作为图片渲染证据（SVG 内容会内联，看板可直接预览）
facet artifact register --file docs/architecture/container.svg \
  --id arch-container-svg --title "C4 Container 渲染图（SVG）" \
  --kind diagram --renderer image --audience human \
  --source artifact:arch-container-diagram --evidence file:docs/architecture/container.svg \
  --tag architecture --tag exported
```

5. **检查看板**：打开 `/artifacts#artifact=<id>` 确认源码/SVG 预览正常；把源 id 与渲染图 id 用 `--source` / `--evidence` 互相挂上血缘，再走 `artifact-review`。

## Input

- 输入文件缺省按扩展名推断：`.mmd/.mermaid`→Mermaid，`.puml/.plantuml`→PlantUML，`.d2`→D2，`.svg`→图片证据，`workspace.dsl`→Structurizr。
- 未提供文件时，先在对话里贴源码或让用户指定落盘路径；不要只在回答里输出一张“图”而不落盘。
- 工具/视图有多个候选时（比如既想 Mermaid 又想 Structurizr）先询问用户，不猜。

## Handle states

- **If 渲染器不存在**（`command -v mmdc` 为空）：不阻塞——登记源码并明确标注“未渲染”；需要图片时提示安装命令或改用 Mermaid（GitHub 可原生渲染）。
- **If 语法/渲染失败**：保留错误输出，修到 0 退出码再登记；不要把报错图当证据。
- **If 图过大或 SVG 超过 500000 字符**：源码登记 `diagram`，图片改为静态资源链接 `--url`，不要把巨型 base64 塞进 `content`。
- **If 看板预览为空**：检查 `renderer` 是否为 `image`（SVG）或 `diagram`（源码），并确认 `facet artifact show <id>` 返回的 renderer 正确；不要靠改数据库修。
- **If 更新已有图**：同 `--id` 重新 `register`，revision 自动 +1 并回到 `draft`，旧审批失效，需重新评审。

## Output

完成后向用户报告：

- 源码路径与产物 `id`、`renderer`、`version / revision`、状态；
- 用了哪个工具/视图，是否已渲染（SVG/PNG 路径）；
- `/artifacts#artifact=<id>` 入口，以及是否还需要登记渲染图或送评审。

## Guardrails

- **不伪造渲染结果**：没渲染就写“未渲染”，不描述不存在的截图。
- **不把二进制大文件塞进账本**：账本存源码/链接与证据引用，大图放静态资源。
- **不混层**：一张图只画一层 C4 视图，不同层拆成多个图并用 `--source` 关联。
- **不绕过评审**：图为当前版本通过评审前不发布。
- **不提交密钥/内网敏感地址**：对外分享图要脱敏。

## References

- `references/diagram-tooling.md` — Mermaid / PlantUML C4 / D2 / Structurizr / LikeC4 对比与命令
- `references/c4-model-and-diagrams.md` — C4 四层与画法边界
- `references/sources.md` — 开源项目与规范链接