# Proposal: serve-tree-skill-bodies

## Why

带辅助文件（`files`）的技能目前**无法让所在 pack 部署**。`lib/agent-serving.js` 部署时把每个
技能注册到 registry，`skill_md_url` 指向市场的单文档路由
`/api/packs/:id/versions/:v/skills/:name.md`；registry 匿名回源校验该 URL，而市场对树技能
按 `pack-marketplace`「Tree skills are never served as a degraded single document」返回 400，
注册因此失败（实测 `Invalid SKILL.md URL: HTTP 400`，2026-11-30）。

生态包几乎全部带 `LICENSE.txt`（Anthropic 系 20+ 个），所以这个边界不是边角：整类 pack 停在
「可浏览、不可部署」。

## What Changes

- 市场的单文档原始 markdown 路由对树技能**不再拒绝**，改为返回合成的 SKILL.md 正文，
  并在响应头 `X-Skill-Auxiliary-Files: <n>` 明示辅助文件数量。
- 每文件读取端点、可见性规则不变；辅助文件仍留在 pack 里可逐个读取。
- registry 侧不改：部署时下发的 `skill_md_content` 仍是正文真源，URL 只用于注册校验。

## Impact

- `gateway/packs.js` 的单文档路由；
- `pack-marketplace` 一条 requirement 与两个 scenario；
- `scripts/test-pack-files-market.mjs` 的树技能断言（400 → 200 + 头 + 正文）。

## Non-goals

- 不实现 registry 的多文件技能形状（文件不进 registry，运行时也只用 SKILL.md）；
- 不改 registry 的 URL 校验逻辑；
- 不改 pack 的发布/校验闸。
