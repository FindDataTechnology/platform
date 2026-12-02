# Proposal

## Why

谦面已有「分身工坊」包能把知识变成可发布的 AI 分身，但市场里没有以「数智分身」为名的领域方案入口：用户想给自己做一个分身时，只能从一堆创作者工具里猜哪个是入口。本次以独立官方包把这个入口显式化，让「装包 → 对话造分身 → 发布部署 → 访客聊」成为一条可订阅、可试用的完整路径。

## What Changes

- 在 `paas/packs/` 新增 `digital-twin/` 官方包：中文名「数智分身」，面向「给自己做一个分身」的普通用户，不是给分身工坊换皮。
- 包内容是两份内联技能（采访与生成流程、可直填 manifest 骨架）+ 一个服务面接待角色（数智分身导师）+ `facade` 块（纯接待、`hosted`）+ 三步 `guide` + 英文 i18n 副轨。
- 不改平台代码、不改发布门、不改市场 UI；只复用现有 `principal-facade` / `pack-authoring` / `pack-marketplace` 能力。
- 发布后完成真跑验收：装包 → 真聊一轮产出 manifest → 从清单发布 → 部署为服务 → 访客从目录直达对话页；不只验 manifest 过校验。

## Capabilities

### New Capabilities

无。这是一个内容包（manifest + 技能正文），不引入新的平台行为。

### Modified Capabilities

无。`facade` 块语义、`guide` 三段结构、市场门面呈现、发布与部署流程均已由 `principal-facade`、`pack-authoring`、`pack-marketplace` 覆盖；本次只按既有契约新增一份内容，不改需求。

> 本变更的 `.openspec.yaml` 设置 `skip_specs: true`（零 spec 增量）。

## Impact

- `paas/packs/digital-twin/`：新增 `manifest.json`（草稿见本 change 的 `drafts/pack-manifest.json`）。
- 发布目标：`https://facet.finddatatech.cloud`（`POST /api/packs`），发布者需在 creators 组。
- 依赖：registry 无需新增 server（本包零 MCP 引用）；无新外部依赖。
- 验收：真跑一轮端到端（装包 → 生成 → 发布 → 部署 → 访客对话），并核对包详情三步 `guide` 与「分身」徽标可见。
