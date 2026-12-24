# 内置开发流程模板（Tide Flow Templates）

三车道（deep / demo / fix）回答「目标怎么走」；内置流程模板回答「一个 change 用哪套执行拓扑、按什么顺序交给哪些岗位」。流程模板是版本化的纯数据声明，选择由任务事实确定性决定，不由 AI 临时组织。

查看当前内置模板：

```bash
tide flow list            # 列出全部内置流程（--dev 只看开发流程，--json 结构化）
tide flow show tide-simple  # 节点、角色、模式、门禁
tide flow summary         # 活跃 change 的流程分布（按 phase 分组 + 未知显式模板）
tide flow resolve <changeId> # 按 PG change 行算出它会选哪个流程及原因
```

## 内置流程一览

| 用途 | 推荐写法 `flow_template` | 模板 id（别名） | 节点链 | 何时用 |
| --- | --- | --- | --- | --- |
| 完整开发流程 | `tide-full` | `tide-standard`（`tide-full`、`full`，默认） | implement → review → verify → merge → closeout | 核心能力、跨模块、调度/合并闸门/判据/公开接口；不写 `flow_template` 时的默认 |
| 简易开发流程 | `tide-simple` | `tide-fast-fix`（`tide-simple`、`simple`） | implement → review-verify → merge → closeout | 中小改动、单点修复：审核+验证合并成一个 judge 节点，仍保留合并与收口 |
| 环境依赖流程 | `tide-env` 或 `tide-env-gated` | `tide-env-gated`（`tide-env`、`env-gated`） | implement → env-round → verify → merge → closeout | 验收依赖真机、集群、线上或外部环境证据；tasks 全部 `cls: env-gated` 时自动命中 |
| 快速修复流程 | `tide-hotfix` | `tide-quick`（`tide-hotfix`、`hotfix`、`quick`） | quick-implement → closeout | 极小范围快速修复（`tier: quick` 薄路径，单 implement 卡、无 merge 卡）；不要用于调度/合并/判据面 |
| 确定性收口 | 不选作开发流程 | `tide-closeout`（`closeout`） | closeout | 已 landed 的 change 由 `tide closeout --apply` 确定性归档，不开 LLM 会话 |
| 方向演进治理 | 不自动匹配，仅显式 `tide-direction` | `tide-direction`（`tide-direction-evolution`、`direction`，`kind: governance`） | direction-plan → direction-apply → direction-verify | 蓝图 story 退役/替代导致存量 change 批量失配：`tide align`、`tide direction plan/apply` 批量处置（keep/quarantine/superseded/cancelled） |

> 快修（fix 车道）仍按 `docs/development-lanes.md` 处理：不立 change、直接修 + 定向测试 + 提交。`tide-hotfix` 是给已经立了 `tier: quick` change 的薄路径，不是快修车道的替代品。

## 怎么选（确定性优先级）

`flowSelectionFromChangeRow()` 按以下顺序裁决，AI 不参与模板选择：

1. **显式 `flow_template`**：可写 proposal frontmatter 或 `tasks.yaml` 顶层；支持模板 id 或别名，也支持 `id@version`。未知值 fail-closed（不派发、不静默回退），在 pull-plan / runner 报 `explicit-unknown`。
2. **`landed`**：已落地 change → `tide-closeout`（确定性收口）。
3. **`tier: quick`** → `tide-quick`。
4. **`review_verify: combined`** → `tide-fast-fix`（简易流程）。
5. **tasks 全部 `cls: env-gated`** → `tide-env-gated`。
6. 其余 → 默认 `tide-standard`（完整流程）。

`pull-plan` 的每个条目会带上 `flowId / flowVersion / flowNode / ownerRole / releaseCondition`，调度按同一裁决执行。

监控面同口径：`GET /api/tide/runtime` 的 `changes.flows` 与 `?view=summary` 的 `summary.flows` 由 `summarizeFlowSelections()` 生成（`counts` / `byPhase` / `explicit` / `unknown` / `unknownChanges`）；`pull-plan` 摘要带 `flows`（`counts` + 缺少 flowId 的条目数）。有未知显式模板时快照 issues 会带 `flow_template_unknown:<n>`，看板顶层显示流程 pill。

## Tide 自己开发怎么用

- **默认（不写）= 完整流程**：调度、合并闸门、判据、公开接口、跨模块能力切片都走 `tide-standard`，审核与验证分开取证。
- **中小改动/单点修复**：在 `proposal.md` frontmatter 写 `flow_template: tide-simple`（或在 `tasks.yaml` 顶层写 `review_verify: combined`），走简易流程；只有一个 `review-verify` judge 卡，仍要 merge 与 closeout。
- **依赖环境证据**：把 tasks 都标 `cls: env-gated`（自动命中），或显式写 `flow_template: tide-env-gated`。
- **极小快速修复且已立 change**：`flow_template: tide-hotfix` / `tier: quick`；不要用于调度、合并、判据、公开接口改动。
- **收口**：`tide closeout`（默认 dry-run）→ `tide closeout --apply`；只处理已 landed 且在 main 祖先链上的 change。

## 示例：proposal.md frontmatter 显式选简易流程

```yaml
---
stories: [us-tide-example]
lane: deep
flow_template: tide-simple
---
```

若同时在 `tasks.yaml` 顶层写 `flow_template: ...`，它优先于 proposal frontmatter；两者都写入 `changes.acceptance.meta.flow_template`，由同一裁决点读取。

## 边界与当前限制

- 模板目前编排节点、默认角色、执行模式与门禁；任务状态事实口径不变（`lib/task-state.js`），模板不替代任务状态。
- `tide-quick` 拓扑只有 `quick-implement → closeout`（无 merge 节点），仅适用于确实不用合并闸门的极薄路径；常规开发优先完整/简易流程。
- `flow_template` 未知时一律 fail-closed，不派发也不降级回默认。
