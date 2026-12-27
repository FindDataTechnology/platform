# 产品蓝图（product blueprints）

这个目录里放**产品蓝图**：一份 YAML 说清「为什么造这个产品、给谁、做成什么样、
明确不做什么」，并内嵌用户故事（价值三元组 + Given/When/Then 验收场景）。

## 先分清两种「蓝图」

| | 产品蓝图（本目录） | 团队蓝图（`fleet-packs/blueprints/*.json`） |
|---|---|---|
| 回答 | 为什么造、给谁、做成什么样、不做什么 | 一支队伍怎么组成（成员/分工/轮次） |
| 形态 | YAML，人可直接编辑 | JSON，由 Studio / pack 生成 |
| 生命周期 | 长于 change；change 归档不带走它 | 跟随 fleet/pack |
| 机检 | `scripts/check-product-blueprint.mjs --strict` | pack manifest 校验 |

两者同名不同物，物理上分开放（openspec change `story-driven-blueprint` 的 D1）。
「蓝图」二字单独出现时，先看它在哪个目录。

## 文件结构

```yaml
schema: product-blueprint/v1
version: 1                 # 单调递增：内容改了必须抬版本，否则校验器报出
updated: 2026-12-11        # 判据最后一次变化的时间（故事证据的时间锚点）
vision: 一句话价值
problem: 要解决的真问题
outcomes: [{ id: O1, text: 可被人判的结果 }]
roles: [{ id: R-owner, name: 谁, wants: 他要什么 }]   # wants 必填
out_of_scope: [明确不做的事]                          # 缺它 / 空它 = 硬红
uses: { domains: [], components: [], capabilities: [] }  # 可选，引用平台能力图
user_stories:
  - id: S-xxx
    as_a: 角色
    i_want: 能力
    so_that: 价值            # 必填：没有「为什么做」就不是用户故事
    status: draft|ready|verified|blocked   # 声明值；真实状态由聚合器算
    roles: [R-owner]         # 可选：面板筛选维度
    domains: [yizuo-platform]
    links: { changes: [change-id, ...] }   # blueprints 侧的双向登记
    acceptance:
      - id: A1
        given: 前置状态
        when: 触发
        then: 可判结果        # 三段缺一即红
history: [{ version: 1, date: 2026-12-11, note: 一句话变更理由 }]
```

`uses` 的三个物种各有来源，校验器读来源、不另抄一份：

- `domains` → `web/public/domains.json` 的 `.domains[].id`
- `capabilities` → `site-plaza/capability-domains.json` 的 `.domains[].slug`
- `components` → `packages/facet-components/src/index.ts` 的导出名单

## 三条进入通道（人确认是唯一写门）

1. **共创对话**（主路径）：复用 `conversational-build` 的语法——多轮、每轮产结构化
   草稿、逐字段采用/跳过、草稿带可追溯来源。采用前文件不变。
2. **人直接编辑 YAML**（快捷路径）：改完跑 `--strict` 兜底。
3. **agent 提议**（辅助路径）：提案岗把缺口写成「故事提案」进提案箱，人确认后才写
   进本目录；agent 不直写。提案箱是 `product-blueprints/story-proposals.json`：
   `tide blueprint propose <proposal.json>` 进箱（蓝图不变），`tide blueprint proposals`
   逐条审阅，`tide blueprint approve <id>` / `reject <id>` 批或驳（驳回蓝图不变；
   批准才追加故事并抬 version/updated/history）。

## 命令

```bash
# 蓝图本身（缺字段 / 三元组 / 场景三段 / uses 引用 / 版本单调）
node scripts/check-product-blueprint.mjs --strict

# change 侧登记（stories: 或 story: none + 理由）+ 双侧一致性 + 豁免审计
node scripts/check-product-blueprint.mjs changes --strict
node scripts/check-product-blueprint.mjs audit

# 故事级 verdict 与面板数据（CLI 与 /product-blueprints 面板同一份输出）
tide blueprint list
tide blueprint show S-story-status-one-screen
tide blueprint board --out web/public/blueprint-board.json
```

## change 侧怎么登记

`openspec/changes/<change>/proposal.md` 顶部 frontmatter + 人可读段落两处同集：

```markdown
---
stories: [S-story-status-one-screen]
---

# Proposal

## Stories

- `S-story-status-one-screen` — 一行说明（只写 id，不复述故事内容）
```

没有用户故事的 change（纯基础设施/工具链）走显式豁免，理由会被审计视图全列：

```markdown
---
story: none
story_exempt_reason: 纯基础设施，不直接服务用户故事
---
```

规则从 2026-12-12 起对**新建** change 生效；更早的 change 记为 `legacy`（警告，不判红），
不追溯判死（判据写在 `lib/blueprint-rules.js` 的 `STORY_RELATION_CUTOFF`）。

## 故事状态怎么来的

`verified` 当且仅当：所有关联 change 的 gate 都 `pass`，且每条 Given/When/Then
都有**不过期**的证据。证据过期有两种判法（`lib/story-verdict.js`）：

- 证据带 `criteriaHash`（sidecar probe 用）：判据文本改了，哈希就变，旧证据失效；
- 证据带 `at`（gate 的 acceptance 项用）：gate 跑在蓝图 `updated` 之后才算数。

改一条故事的 `then` 之后必须抬 `version` 与 `updated`——否则校验器报「版本未递增」。
