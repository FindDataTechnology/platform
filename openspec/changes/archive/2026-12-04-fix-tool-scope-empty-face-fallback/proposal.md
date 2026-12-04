# Proposal

## Why

空 per-preset 面 `{}` 被当成「无 section」，回落到整机并集——声明不声明工具的 persona 都失去自己的边界：

- 写侧 `dsh-profile.js:2019 packPersonaToolFaces`：scope 模式下 `:2047 if (!scoped && !Object.keys(tools).length) continue;`，scoped 时连 `{}` 也写进 `byPreset`（`:2049`/`:2062`）。
- 读侧 `dsh-template/platform-tool-scope.js:121/195`：`normalizeMcpTools(section?.mcpTools) ?? normalizeMcpTools(doc?.mcpTools)`——`normalizeMcpTools({})` 返回 null，于是空面回落整机 union。
- 真机（cell `1da519d4c1c0bf89` 的 live `tool-filter.json`）：148 个 byPreset 中 **56 个空面**，28 个 server 并集。对真 doc 调 bridge：`intro-guide`（publicFacing、manifest `mcpServers: []`）的 `readMcpToolFilterFor` 返回 29 server 全并集，`mcpToolGuardReasonFor("intro-guide","mcp__fd-open-data-mcp__read")` → undefined（放行），`mcp__chatwoot__contacts_list` 同样放行。对照 `inv-grade-auditor` 非空面正确拒绝。

后果：所有「没声明工具」的 persona（现网 56/148）MCP 边界失效；publicFacing 包越权到 fd-open-data/chatwoot/fleet 内部工具，模型看得到；也违背上下文经济学。

## What Changes

- 读侧用 `Object.hasOwn(byPreset ?? {}, presetId)` 判 section 存在；存在即以其 `mcpTools` 为准（显式空面语义定义为 deny/闭包，绝不回落别人的人）；只有 section 缺失才回落 doc。
- 修 `normalizeMcpTools` 对 `{}` 的语义区分（present-empty vs absent）。
- 加 present-but-empty 负例单测：空面 preset 不得拿到并集工具。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现 `pack-agent-scoping` 的「显式空与未声明必须区分」，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `dsh-profile-template/platform-tool-scope.js`、`dsh-profile.js`（写侧语义）。
- 影响人群：所有未声明工具的 persona；publicFacing 包的越权。

**Non-goals**：不改 guard/shadow/restrict 三层本身（存在且有效）；不改非空面。
