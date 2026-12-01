# Proposal

## Why

一个 pack 的内联技能总数被卡在 10 条（`PACK_LIMITS.maxSkills`），于是 pack 里任何 agent 能绑定的技能池最多也只有 10 —— 即使 agent 数量上限早已是 50。这个 10 不是结构约束，而是 2026-09-29 `add-pack-marketplace` 的 v1 市场默认值；后来 `enable-wire-content-fleet` 已把同类计数重新定性为「市场策略」并给了 `PACK_MAX_*` 覆盖，但 `maxSkills` 一直没重估，线上也没设 `PACK_MAX_SKILLS`。结果是一个自相矛盾的形状：一个 50 岗位的自足团队，全员共享的技能库只有 10 条；而真正最贵的能力面（6 个 MCP 引用 × 每个最多 64 个工具）反而没有对应的数量焦虑。

技能是 agent↔skill 解耦的能力面，限制它扩散的应该是**体积**，不是**条数**。当前代码把两者混在一起：`add-packaged-skills` 明确以「maxSkills=10 × 单技能上限 ≈21MiB 天然封顶」为由不加聚合上限 —— 一旦调高条数，这个「天然封顶」就漏了，超限会变成发布端一个不具名的 413。

## What Changes

- `PACK_LIMITS.maxSkills` 默认 **10 → 200**；仍是可运维覆盖的策略值（`PACK_MAX_SKILLS`），逐次读取、非法值回落默认。
- 新增 **pack 级技能内容聚合闸**（发布侧，纯函数）：一个 pack 全部技能条目（正文 + 附属文件 + frontmatter）合计字符数超额时，以具名原因拒绝，独立于条数。条数继续是市场策略，体积是固定的 abuse guard。
- 聚合闸作为发布/预检判定的一项（`collectPublishVerdict`），不进入共享的 manifest 形状校验 —— 已发布版本的安装路径行为不变。
- 同步规格文本（`agent-cluster-core` 的数字与定性、`pack-marketplace` 的 pack 级体积限制）与 `facet-pack-builder` 技能文档里的「≤10」表述。
- 不改：agent `resources.skills` 的「子集 / 缺省即继承全部」语义、单技能正文/附属上限、MCP 引用上限、任何 UI 交互。

**非目标**：把技能改为 registry 按引用分发。pack 的自足分发（离线可装、版本钉死）是刻意设计，按引用分发是另一条独立的架构变更，本 change 不做。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `agent-cluster-core`: pack 级计数默认值从 `skills ≤10` 改为 `skills ≤200`（agents 默认值同步更正为代码实际的 50），并明确条数是策略、体积是 abuse guard 的分工。
- `pack-marketplace`: `Manifest validation and limits` 增加「pack 级技能内容聚合上限」这一具名拒绝条件与场景，明确它只作用于发布/预检，不改变安装路径对已发布版本的判定。

## Impact

- `lib/pack-manifest.js` — `maxSkills` 默认值与注释、聚合计数的纯函数（复用 `validateSkillFiles` 已有的逐技能计数口径）。
- `gateway/pack-publish-gates.js` — `collectPublishVerdict` 新增一项 pack 级聚合判定（发布与 `/api/packs/validate` 共用）。
- `scripts/test-pack-validate.mjs` — 200 收 / 201 拒、聚合超限拒、env 覆盖仍生效。
- `openspec/specs/{agent-cluster-core,pack-marketplace}/spec.md` — 经本 change 的 delta 同步。
- 仓外：`~/.claude/skills/facet-pack-builder/{SKILL.md,references/suite-schema.md}` 的「≤10」表述。
- 部署：默认值变更无需改 env；已有 override 的部署保持自己的策略。安装路径不新增拒绝条件，已发布 pack 不受影响。
