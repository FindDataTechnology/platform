# Design: add-story-gap-dispatch

## Context

- 蓝图故事有四个 verdict（`lib/story-verdict.js`）：`verified` / `blocked` / `ready` / `draft`。
  `ready` 意为「已批准但尚未验证」——故事可以开始但没有 change 正在推进它。
- drive 的 `proposal_suggestions` 已实现 domain 维度（`add-blueprint-gap-scan`），
  本 change 补 story 维度：扫描所有蓝图的 `user_stories[]`，找出 `storyVerdict`
  为 `ready` 且没有任何 linked change 在 pool 中（含「不在台账里」的 change）的故事。
- 故事与 change 的关联路径：蓝图 `user_stories[].links.changes[]` 列出该故事
  对应的 change id。drive pool（`task_ledger`）里有每个 change 的当前状态。
  判据真源是 `lib/story-verdict.js::storyVerdict`（verified/blocked/ready/draft），
  本 change 不重写它的算法，只消费它的输出。

## 复跑（2026-12-14，HEAD `83c8a046a00231500814176ca554d49fb71afd67`，工作树 `drive/optimization-c`）

```bash
node -e '
const fs = require("fs");
const bpDir = "product-blueprints";
let totalStories = 0, withLinks = 0, readyNoLinks = 0;
const samples = [];
for (const f of fs.readdirSync(bpDir).filter(f => f.endsWith(".yaml"))) {
  const t = fs.readFileSync(bpDir + "/" + f, "utf8");
  // user_stories/outcomes/acceptance 都有 id: 行；按缩进块切分，取其中 status 行。
  const blocks = [...t.matchAll(/^\s+-?\s*id:\s*(\S+)[\s\S]*?(?=^\s+-?\s*id:\s*\S+|^\w|\Z)/gm)];
  for (const b of blocks) {
    const body = b[0];
    totalStories++;
    const status = (body.match(/^\s*status:\s*(\S+)/m) || [])[1] || "none";
    const hasLinks = body.includes("links:") && body.includes("changes:");
    if (hasLinks) withLinks++;
    if (!hasLinks && status !== "draft") {
      readyNoLinks++;
      if (samples.length < 5 && status === "ready") samples.push(`${b[1]} from ${f}`);
    }
  }
}
console.log("Total stories:", totalStories);
console.log("Stories with links.changes:", withLinks);
console.log("Ready stories without links.changes:", readyNoLinks);
samples.forEach(s => console.log("  ", s));
'
```

真实输出（2026-12-14，HEAD `83c8a046a00231500814176ca554d49fb71afd67`）：

```
Total stories: 461
Stories with links.changes: 41
Ready stories without links.changes: 396
   us-bench-mcp-batch from bench.yaml
   us-bench-same-address from bench.yaml
   us-h-seeker-confirm-shortlist from career.yaml
   us-h-seeker-approve-outreach from career.yaml
   us-h-seeker-narrate-experience from career.yaml
```

三点趋势（同日 12-14）：
- 基线 `0dc87a98b0`：366 / 39 / 316
- HEAD `edc333f236`：406 / 41 / 349
- HEAD `83c8a046a0`：461 / 41 / 396

故事总数 +95、无链接故事 +80——缺口持续扩大，不是一次性存量。
注意：这里只统计「无 links.changes」的故事（最保守的载体缺席）；有链接的故事里
change 已不在 pool（known=false）的也属缺口，由 `storyGapScan` 对拍 pool 判定，
本脚本不计入。349 里多数 `status` 字段缺省（本脚本按非 draft 计入），实现时
`storyGapScan` 必须用 `lib/story-verdict.js` 的 `storyVerdict` 而非裸字符串比较。

## Goals / Non-Goals

**Goals**

- 每轮 drive 产出「故事 ready 但无 change 载体」的建议清单，落
  `wave_events`（kind=`drive.proposal_suggestions`，detail.source=`story_gap`）。
- 决策逻辑纯函数化，`node --test` 可直接覆盖。
- 与 domain 维度建议事件共存，同 kind 不同 source。

**Non-Goals**

- 不自动生成 change skeleton（提案岗的写面；drive 只产建议事件）。
- 不改任何既有蓝图的故事/内容。
- 不新增事件表/数据库表。
- 不改故事 verdict 算法（`lib/story-verdict.js` 已成熟，本 change 不碰）。

## Decisions

**D1：纯函数 `storyGapScan({ stories, changes })` 放新文件**
`scripts/lib/story-gap-scan.mjs`。
输入 `stories: [{ id, status, links: { changes: string[] }, file }]`、
`changes: [{ changeId, gateVerdict }]`；输出
`{ gaps: [{ storyId, linkedChanges, file }], total: number }`。
判定内部复用 `lib/story-verdict.js` 的 `storyVerdict`（不重写 verdict 算法）。
同模块配纯伴随函数 `claimedStoriesFromPlans({ plans })`：输入已解析的在途计划
`[{ changeId, files: string[], stories: string[] }]`，输出被认领的故事 id 集合；
文件读取由 drive 包装层做。
理由与 `add-blueprint-gap-scan` D1 一致：纯函数便于测试，驱动层不碰。

**D2：载体存在与否只看 pool 里有没有 change，不看 gate 结果。**
缺口 = `storyVerdict` 为 `ready` 且没有任何 linked change 在 pool 中（`known: false`，
即「不在台账里——未派发或已归档」）。linked change 只要在 pool 中，无论
gateVerdict 是 pass、fail 还是 unknown，都算已有载体：blocked 需人处理而非新建，
unknown 是在途未判，均不进建议清单。draft 与 verified 由 `storyVerdict` 自带过滤。
在途计划已认领的故事（`claimedStoriesFromPlans`）再从 gaps 中扣除。
这样与 `add-blueprint-gap-scan` 的 `claimed` 语义（有 change 在管即不算缺口）同构。

**D3：事件复用 `drive.proposal_suggestions`，detail.source 区分维度。**
domain 维度：`detail.source="domain_gap"`；story 维度：
`detail.source="story_gap"`。同一 kind 事件可并存多条不同 source。
幂等比较按 source + gaps 内容双重比较。

**D4：drive 每轮扫一次，best-effort。**
在 domain 扫描之后、与 domain 扫描并列。任何异常只打警告。

## Risks

| Risk | Mitigation |
|------|------------|
| 故事没有 links.changes 段 | 解析失败时跳过该故事并打印警告，不把「读不到」当「无载体」 |
| 与 domain 建议事件混淆 | detail.source 字段严格区分；proposal 里点名两个维度互不替代 |
| 重复建议同一故事 | 幂等：与上一条同 source 事件比较 gaps |

## Migration

无迁移：新增文件 + drive 接线一行。复用现有 wave_events 表，无 schema 变更。