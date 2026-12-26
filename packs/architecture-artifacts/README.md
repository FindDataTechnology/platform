# architecture-artifacts

把架构工作变成可评审、可追溯、可复用的 **Artifact** 的技能包。

## 技能

| 技能 | 用途 |
|---|---|
| `architecture-artifact` | 按 arc42-lite + C4 + ADR 写架构说明/架构图，补 owner/来源/证据，登记进 Artifact Ledger |
| `diagram-as-code` | 用 Mermaid / PlantUML C4 / D2 / Structurizr DSL 画可复现图，登记 diagram 产出物与 SVG 证据 |
| `artifact-review` | 按检查表评审新鲜度/来源/证据/预览，绑定当前 revision 给结论，发布与归档 |

## 安装/使用

- 作为普通 pack 安装（`facet` pack 目录加载），或直接让 harness 读取对应 `skills/<name>/SKILL.md`。
- 依赖同仓 Artifact Ledger：`facet artifact register|list|show|review|publish|archive|stats` 与 `/artifacts` 看板。

## 校验

```bash
node scripts/check-skill-structure.mjs --pack packs/architecture-artifacts --strict
```

## 参考的开源范式

arc42 / C4 model / Structurizr DSL / C4-PlantUML / ADR / Mermaid / D2 / LikeC4 / Backstage TechDocs；来源与采用边界见 `skills/architecture-artifact/references/sources.md`。