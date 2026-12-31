---
name: artifact-review
description: 评审并发布人侧产出物（Artifact）：检查新鲜度/来源/证据与读者匹配度，按当前 revision 给出通过/修改/驳回意见，通过后发布并归档旧版。当用户说评审产出物、审一下架构图/文档、通过后发布或归档成果时使用。
allowed-tools: Bash(facet:*), Bash(curl:*), Bash(which:*)
license: MIT
metadata:
  author: finddata
  version: "1.0.0"
---

# 产出物评审与发布（artifact-review）

> 审批绑定**当前版本 revision**；内容变化会自动产生新 revision 并使旧审批失效。评审人的工作是给出可执行的结论，不是点个赞。

## 第 0 步：入口自检

```bash
command -v facet                         # 没有就用 node facet/cli/facet.js
facet artifact list --status in_review   # 只读探测：当前待评审队列
facet artifact list --status draft       # 草稿也常需要先看
```

`facet artifact list` 报 PG 错误：停下报告，不假装已评审；看板入口 `/artifacts`（筛选状态 = 待评审 / 草稿）。

## 入口分型：两条进入路径

- **模糊进入**（“帮我看看有哪些成果要审”“审一下最近的架构图”）：先 `facet artifact list --limit 50` 列候选，按更新时间/状态挑出待审的，列出让用户确认或直接选最需要的一份。
- **明确点名**（用户给了 artifact id 或链接 `/artifacts#artifact=<id>`）：直接 `facet artifact show <id>` 进入检查清单，不换对象。

## 评审清单（逐项看，缺项写进评审意见）

1. **读者匹配**：`kind` / `audience` 与内容是否一致（给人看的要能直接读懂，不堆内部术语）。
2. **新鲜度**：`freshness.state`——`ok` 才可直接通过；`modified` 要重新登记内容并产生新 revision；`missing` 要修路径或补文件；`external` 可接受但要在意见里写明外部依赖。
3. **来源与证据**：`sources` 是否指向权威真源；`evidence` 是否可核验；缺证据可以「要求修改」，不要替作者补造。
4. **渲染可见面**：打开 `/artifacts#artifact=<id>` 看预览是否正确——HTML 可滚动、Markdown 清晰、SVG/图片可见、链接可点；预览失败不能通过。
5. **内容红线**：无密钥/隐私/误导性声明；对外分享材料确认可脱敏。
6. **版本与结论**：确认评审的是当前 `version / revision`；写明通过 / 要求修改 / 驳回 + 一句可执行意见。

## 一步步做

```bash
# 1 读详情（含 renderer、新鲜度、评审历史、事件血缘）
facet artifact show <artifactId>

# 2 给结论（绑定当前 revision；不要传错 --revision）
facet artifact review <artifactId> --decision approve --note "架构边界清晰、证据可核验，可发布"
facet artifact review <artifactId> --decision request_change --note "补 C4 Container 图并关联 SVG 证据"
facet artifact review <artifactId> --decision reject --note "与当前产品方向冲突，退回重写"
# 只留评论不改状态
facet artifact review <artifactId> --decision comment --note "请确认第三段边界是否仍是当前口径"

# 3 通过后发布当前 revision
facet artifact publish <artifactId> --note "发布 r2"

# 4 被新版替代后归档（归档后不能再发布）
facet artifact archive <artifactId> --note "被 r3 替代"
```

## Input

- `<artifactId>` 缺省时从最近的 `facet artifact list` 或 `/artifacts#artifact=` 链接推断；推不出就停下询问，不猜对象。
- `--decision` 必填，只能是 `approve | reject | request_change | comment`；`--note` 强烈建议写清依据；`--revision` 省略按当前 revision，显式传旧 revision 会得到 `ARTIFACT_REVISION_STALE`。
- 存在多个候选或歧义时（同名/相似成果）先列出候选并询问用户，不擅自评审。

## Handle states

- **If 当前版本已经有修改意见 / 被驳回**（状态 `changes_requested`）：不要重复要求修改；等作者更新出新的 revision 后再按清单重审。
- **If 作者改了内容**：revision 会 +1、状态回 `draft`、旧通过失效；必须对新 revision 重新评审，不能拿旧 approval 去发布。
- **If `publish` 返回 `ARTIFACT_APPROVAL_REQUIRED`**（exit 1）：当前 revision 还没有通过评审——回到评审步骤，不是改命令重试。
- **If 产出物已归档**（`publish` 返回 `ARTIFACT_ARCHIVED`）：不能发布；需要的话由作者登记新版本，不复用归档物。
- **If 新鲜度 `modified` / `missing`**：给 `request_change` 并在 note 写明期望动作（重新 register 同 id / 修正路径），不要直接 approve。
- **If 越权或跨租户**（401/403）：说明需要对应身份；不要冒用他人。

## Output

完成后向用户报告：

- 对象 `id`、`version / revision`、评审结论与说明；
- 当前状态（`approved` / `changes_requested` / `published` / `archived`）；
- 人侧入口 `/artifacts#artifact=<id>` 与下一动作（如“已发布”“请作者更新后重审”“已归档”）。

## Guardrails

- **不伪造评审**：没有实际看过内容/预览/证据不点通过；不替别人签 actor。
- **不跳过门禁**：不直接改 PG 状态列，不绕过 publish 的审批校验。
- **不替作者改内容**：发现缺证据/缺图，给明确意见让作者改；除非用户明确要求你修，否则不改。
- **不和稀泥**：意见要可执行（补什么、改哪段、验证什么），不写“再优化一下”。
- **不把评审当发布**：`approve` 只是通过评审，发布还要显式 `publish`。

## References

- `references/review-checklist.md` — 可打印的评审检查表与常见退回原因