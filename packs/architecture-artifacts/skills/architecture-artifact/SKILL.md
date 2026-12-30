---
name: architecture-artifact
description: 产出可评审、可发布的架构成果：按 arc42-lite + C4 + ADR 范式写清 what/why/约束，把架构图与说明登记进 Artifact Ledger 并进入人侧看板。当用户要画或更新产品架构图、写架构说明、整理 ADR、给架构成果补 owner/来源/证据并登记/发布时使用。
allowed-tools: Bash(facet:*), Bash(node:*), Bash(which:*)
license: MIT
metadata:
  author: finddata
  version: "1.0.0"
---

# 架构成果（architecture-artifact）

> 人消费的是成果，不是卡片。本技能把架构工作从“画一张图”升级为**可读、可评、可追溯、可复用**的 Artifact：有 owner、有来源、有证据、有新鲜度、有版本与评审。

## 第 0 步：入口自检

```bash
command -v facet                        # CLI 是否在（不在就用 node facet/cli/facet.js）
node --version                          # Node 18+ 才能跑 Artifact Ledger
facet artifact list --limit 1           # 只读探测：账本是否可达（PG-only）
```

- `facet` 不在 PATH：改用 `node facet/cli/facet.js artifact ...` 等价命令。
- `artifact list` 报 `ARTIFACT_PG_REQUIRED` / 连接失败：先读 `~/.facet/tide-pg.env`，确认本机共享 5432 实例在跑；不要落 SQLite 或本地 JSON 假账本。
- `list` 返回空数组是合法状态：继续登记第一份成果，不要报错。

## 入口分型：两条进入路径

- **模糊进入**（用户只说“把架构讲清楚”“更新架构图”“给新人介绍产品”）：先判断读者与视图——对人讲产品价值用产品架构图（Domain Solutions 语境）；对工程讲边界用 C4 Container/Component；只讲一次取舍用 ADR。判不准时先列出 2–3 个候选视图让用户选。
- **明确点名**（用户说“登记成架构产出物”“写 ADR”“更新 architecture-intro 并发布”）：直接走对应章节与登记/评审命令，不再替用户改范围。

## 核心范式（吸收开源实践）

| 开源范式 | 我们吸收的最小纪律 | 参考 |
|---|---|---|
| arc42 / arc42-template | 架构文档按“目标→约束→上下文→构件→运行→决策→质量”组织，不写流水账 | `references/arc42-lite.md` |
| C4 model / Structurizr | 先分层（Context / Container / Component），每层只放该层该有的东西；图与文字同源 | `references/c4-model-and-diagrams.md` |
| ADR（Architecture Decision Record） | 关键取舍单独成篇：Context / Decision / Consequences / Status | `references/adr-template.md` |
| Docs-as-code + Backstage TechDocs | 文档进仓、小步版本化、随代码评审；必须带 owner / review 日期 / freshness | `references/sources.md` |

**原则**：架构图负责“一眼看懂关系”，正文负责“说清为什么”，ADR 负责“记住取舍”。三者不要混成一篇大而全的文档。

## 一步步做

1. **定读者与问题**：这份成果给谁看（人 / 智能体 / 两者）、要回答哪 1–3 个问题、看完应能做什么决定。写进 `--summary`，一行说清。
2. **选视图与文件形态**：
   - 产品/领域架构图：交互式 HTML（`--kind architecture --audience both`，renderer 自动为 `html`）。
   - 工程架构说明：Markdown（`--kind architecture` 或 `spec`，renderer 为 `markdown`）。
   - 图示：优先用 `diagram-as-code` 技能产出可复现源码或 SVG。
3. **写最小但完整的正文**：按 `references/arc42-lite.md` 的 8 个必要小节裁剪；每节两三句，避免堆砌；明确写出边界原则与不做清单。
4. **把取舍写成 ADR**：每个影响长期演进的决策单独一条 ADR（`references/adr-template.md`），状态只写 proposed / accepted / superseded。
5. **补来源与证据**：`--source` 指向权威真源（目标契约、蓝图、规范、设计文件）；`--evidence` 指向可核验材料（截图、测试日志、证据包、变更）。没有证据就空着，**不要编造**。
6. **登记进账本**（内容变化会自动 revision+1，并使旧审批失效）：

```bash
# 从文件登记（HTML/MD/SVG/JSON 自动推断 renderer；文本内容内联入账本）
facet artifact register \
  --file path/to/architecture.html \
  --id my-architecture \
  --title "产品架构：一句话价值主张" \
  --kind architecture --audience both \
  --summary "给谁看 + 回答什么问题 + 看完能做什么" \
  --source goal:<goal-id> --source file:<source-file> \
  --evidence file:<screenshot.png> \
  --tag architecture --tag intro

# 或用 JSON 描述文件批量登记（推荐把清单进仓，可复现）
facet artifact register --file artifacts/my-architecture.json

# 查看登记结果与新鲜度
facet artifact show my-architecture
facet artifact list --kind architecture
```

7. **送评审再发布**：把产出物链接交给评审人；评审绑定当前 `version / revision`，内容变更后旧通过自动失效。按 `artifact-review` 技能执行 `review` 与 `publish`。
8. **人侧可见面验证**：打开 `/artifacts#artifact=<id>` 确认列表、预览、来源/证据、评审与事件血缘都能看到；可交互 HTML 在 sandbox iframe 中可滚动。未在页面上验证过的，不宣称完成。

## Input

- `--file` / `--content` / `--url` 至少给一个；省略 `--id` 时从标题生成 ASCII slug 加随机后缀；省略 `--kind` 时按文件名/标题推断（含“架构/architecture”优先判为 `architecture`）；省略 `--summary` 时不要编造，留空并在输出里提示。
- 缺省 `--audience` 为 `human`；面向智能体消费时显式写 `both`，让可读面与可引用面共用一份。
- 出现多个候选（多份架构图、多个目标契约、多个版本文件）属于歧义：先列出候选并询问用户选哪一份，不要猜。

## Handle states

- **If 文件不存在或不可读**：报告具体路径与原因，`exit 1`；不要用 `--content` 凭空补一份“看起来像”的内容顶替。
- **If 内容超过 500000 字符**：不要把巨型 HTML/base64 塞进 `content`；改为登记 `--url` 或放静态资源后登记链接，账本只存摘要与来源。
- **If 未配置 PG 或 PG 不可用**（`ARTIFACT_PG_REQUIRED` / 连接失败）：停下并报告缺什么，不要降级写入本地文件。
- **If 重复 id 且内容变化**：这是新 revision（`rN+1`，状态回 `draft`，旧通过失效）；提醒用户重新评审，不要手工改库绕开。
- **If 重复 id 且内容未变**：保留原 revision/status；不要为了“刷状态”重复登记。
- **If 新鲜度显示 `modified` / `missing`**：说明账本内联内容与磁盘文件不一致或文件已移走；重新 `register` 同 id 更新内容，或修正 `--path`，不要忽略。
- **If 评审未通过就 `publish`**：会返回 `ARTIFACT_APPROVAL_REQUIRED`（exit 1）；转 `artifact-review` 技能先通过评审。

## Output

完成后向用户报告：

- 产出物 `id`、`kind`、`renderer`、当前 `version / revision`、状态（`draft` / `in_review` / `approved` / `published`）。
- 人侧入口：`/artifacts#artifact=<id>` 与（若有）HTML/PNG 文件位置。
- 来源与证据清单、新鲜度状态；下一步是评审还是发布（明确写出下一条命令）。

## Guardrails

- **不编造证据与来源**：没有跑过/看过的截图、日志、链接不写进 `evidence` / `sources`。
- **不把密钥、令牌、个人隐私写进产出物**：分享材料必须可脱敏。
- **不绕过评审与发布门禁**：不直接改 PG 状态列，不用“先发布后补评审”。
- **不写流水账**：架构文档不按时间堆变更记录；变更记录放 events/发布说明，正文只讲当前有效架构。
- **不替用户做范围决策**：读者、视图、是否公开分享不确定时先问，不猜。
- **不把临时工作文件当交付物**：只登记最终成果或明确标记为草稿的版本；中间截图放临时目录。

## References

- `references/arc42-lite.md` — 8 节最小架构文档骨架与裁剪规则
- `references/c4-model-and-diagrams.md` — C4 分层、Structurizr/PlantUML/Mermaid/D2 工具选择
- `references/adr-template.md` — ADR 模板与状态流转
- `references/sources.md` — 开源范式来源与采用边界