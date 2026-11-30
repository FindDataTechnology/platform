# Proposal

## Why

`follow-dsh-0-2-2` 把 dsh 钉版翻到 `0.2.2-rc.5`，同一次调研还列出一批**上游已经长出来、与我们自有面重叠**的能力：动态 MCP 注册、官方连接器插件（飞书/企微/钉钉/Notion/Linear/腾讯文档）+ MCP OAuth 统一账号、常驻终端、Computer Use、跨会话检索、DeepSeek 聊天记录导入、官方 Claude Code/Codex 组合包与 `subagent_oar`。

今天这些能力要么没有，要么由我们自己实现了一份（`connector-credentials`/`connector-bindings`、`session-share`、`bash` 一次性执行）。**风险不是「没跟上」，而是继续在正在下沉的层上加厚**：半年内上游把设备配对、连接器账号、会话状态都长了出来，与我们的自研面一一对上。本变更把「借不借、怎么借」变成一个有账可查的决定，而不是每次临时判断。

## What Changes

- **建一份采纳台账**：每个候选上游面写四件事——上游提供什么、我们自有的是什么、结论（采纳替换 / 采纳并存 / 明确不采纳）、回滚方式。台账是评审对象，不是文档装饰。
- **采纳必须走既有供给与合同两道门**：进 `dsh-matrix` / `plugin-supply` 白名单（供应链评审点），且被一份合同或探针覆盖；SHALL NOT 以「装上就好」的方式静默启用。
- **禁止双写**：决定采纳某面后，先冻结自有实现（只读、不再加功能），再接入上游；两套并行写入本变更视为未完成。
- **明确不采纳项写进台账并给理由**（官方插件市场、个性化推荐、LiveShare、代码审阅页、Office 原生工具、Python PTC），避免下一个人重新提。

**非目标**

- **不在本变更里改钉版**：代际跟随归 `follow-dsh-*`。
- **不重做已决定的自研面**（facet 市场、session-share、自有 python office 层）——除非台账明确写了「采纳替换」。
- **不改 WS/事件词表**：采纳面必须复用既有事件链（`tool_start/update/end` 等）。

## Capabilities

### New Capabilities

- `runtime-surface-adoption`: 上游运行时能力进入产品的唯一通道——采纳台账的字段与评审要求、供给白名单与合同覆盖作为准入条件、以及「先冻结自有再加厚」的双写禁令。

### Modified Capabilities

（无）

## Impact

- **代码**：`dsh-profile.js`（新行/新 gate）、`platform.bundle.json` / `dsh-matrix/package.json`（bundle 供给）、`scripts/lib/dsh-contracts/`（合同或探针）、`web/`（若上游面带来新面板）、`DEPLOY.md`。
- **规格**：新增 `runtime-surface-adoption`。
- **部署**：新增 bundle 会改变镜像体积与启动插件表，须与 `prune.json` 证据同轨评审。
- **证据来源**：`openspec/changes/follow-dsh-0-2-2/notes/adopt-candidates.md`（候选清单与排序）。
