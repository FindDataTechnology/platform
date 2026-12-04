# Proposal

## Why

tool-scope 文档两处「一个全局字段/开关，被多人覆盖或不生效」：

1. **publicFacing 的 `denyTools` 是整份文档单字段，由「最后一次合成的 preset」决定。** `dsh-profile.js:2153` 只按**当前合成 scope** 的 `scope.publicFacing` 写 `doc.denyTools`；`byPreset` 是多 persona 的、没有按 preset 的 denyTools。fleet 成员路径每回合 `writeMcpPatch` 重写共享 filter doc → 公共/内部岗位**轮流覆盖**这唯一的 denyTools：public 回合全局禁 bash/read/grep/tool_search（内部 agent 被误伤），内部回合一写就把公共面的保护抹掉。真机：cell `1da` 装了 `publicFacing:true` 的「产品介绍（官方种子）」，但 live `tool-filter.json` 顶层只有 `mcpTools/byPreset/operatorFaces`，**没有 denyTools**——intro personas 的 bash/read/grep/tool_search 未被禁（访客可读部署本机文件、枚举内部工具名）。
2. **`FULL_MODE_TOOL_SCOPE` 开关无效。** prod 子进程 env 无该变量（默认 off）；即便打开，`packPersonaToolFaces`(:2019-2058) 不应用 override，top-level `unionToolFaces`(`:2149`) 会把 override 删掉的 server 重新并回；tenant 下 guard/restrict 又直接读 byPreset。所以「设置→MCP 标记的 server 在 every mode 恢复完整面」这个文档化逃生口对 focused persona 与 full mode 都不生效（e2e 只断言 top-level、早于 union 改动）。

## What Changes

- **denyTools 下沉 per-preset**：`byPreset.<presetId>.denyTools`，`readDeniedToolNames`/guard 按 preset 读；不再用整份文档一个字段。
- **FULL_MODE 生效**：翻转/打开 `FULL_MODE_TOOL_SCOPE`；`packPersonaToolFaces` 产出 face 后删 override server，并在 union 之后**再删一次**；补覆盖 byPreset 的 e2e。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现 `fix-external-team-chat-lane` B3 的对外 deny 与 `full-mode-tool-scope`，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `dsh-profile.js`（denyTools 写入、packPersonaToolFaces、union）、`dsh-profile-template/platform-tool-scope.js`（按 preset 读 deny）、e2e。
- 影响人群：访客面向 persona（本机文件/工具名泄漏）、内部 agent（被误禁）、用完整面逃生口的用户。

**Non-goals**：不改三层执行桥本身；不改非 publicFacing 的默认面。
