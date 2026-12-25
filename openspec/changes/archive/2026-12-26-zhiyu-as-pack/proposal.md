---
stories: [us-zhiyu-coattend-room, us-zhiyu-im-bridge-oneseat, us-zhiyu-guest-embed, us-zhiyu-presence-truth]
---

# Proposal: zhiyu-as-pack — 智语从「显示态壳」升级为真正的 facet pack

## Stories

- us-zhiyu-coattend-room
- us-zhiyu-im-bridge-oneseat
- us-zhiyu-guest-embed
- us-zhiyu-presence-truth

## Why（用户 2026-12-16 架构裁决）

「智语最好是做成 facet 的一个 pack，然后 facet 的所有 packs 都能很好的部署在萬星」

现状取证：
- `packs/zhiyu/manifest.json` 只是**显示态契约**——声明 nav 入口与 `/zhiyu` 路由，
  正文自己写明「入口由本 pack 声明，后端仍由 gateway/zhiyu 提供（不搬实现、不搬数据）」。
  它是「把智语装进壹座」的壳，不是智语本身。
- 智语的真实实现散在 `server/zhiyu-im-bridge.js`、`server/zhiyu-manager-mcp.js`、
  `server/capture-room-messages.js`、`server/routes/zhiyu-im-bridge.js` 与
  gateway 侧——**不是一个 pack 该有的形状**（技能 + persona + MCP 引用 + 服务契约）。
- 蓝图 serious-social v6（同日重写）已按「人机同场」定位重建 4 条 ready 故事，
  它们需要 pack 形态的承载，否则仍是平台内建面而非可分发能力。

## What Changes

1. **zhiyu pack 升格**：`packs/zhiyu/manifest.json` 从「显示态壳」变成真 pack——
   声明智语岗位 persona（场主分身角色）、技能（开会/接话/接待/在场判定）、
   MCP 引用（zhiyu-manager-mcp 的工具面）与 `facade` 块（智语空间作为接待面）。
   保留原显示态契约作为 `surfaces` 一节（安装仍让导航出现）。
2. **后端保持不动**：本 change 不搬 gateway 实现，只让 pack 声明完整（与
   `principal-facade` spec 的「pack 形态经谦面发布」对齐）。
3. **4 条 ready 故事挂到本 change**（links 已在蓝图，此处承接）。

## 判据（负例自证）

- `packs/zhiyu/manifest.json` 通过 `validatePackManifest`，且含 `agents`/`skills`/`mcpServers`
  三类引用（负例：删任一类 → 校验红并点名）。
- `facade` 块引用的 reception 角色与 corpus 技能必须存在于本包（负例：引用不存在 → 红）。
- 原显示态契约保留：卸载 pack 后 nav 入口消失而访客车道仍可用（沿用既有 e2e）。

## 不做

- 不搬 gateway 的智语实现（另立 change）
- 不改 /zhiyu/embed 与 /zhiyu/join 的对外契约
