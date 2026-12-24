# Proposal

## Why

`cell-mcp-scoped-isolation` 已于 2026-12-02 归档（`4df9f5bdd`，归档件在 `openspec/changes/archive/2026-12-02-cell-mcp-scoped-isolation/`，spec 已并入 `openspec/specs/cell-mcp-scoped-isolation/spec.md`）。归档之后，围绕同一能力面又攒了三处**硬化缺口**，它们不属于「重新打开已归档 change」，而是归档后生产反馈驱动的补强：

1. **off 逐字节基线漂移。** 归档时 1.6 的 golden 是在 cell 分支自己的父提交 `c133d686` 上捕获的。此后 trunk 先后落了远端 MCP 的 `reconnect` 块与 `startupTimeoutMs` 钉定（deferred-mount/预算那条线），off 组合的输出因此**合法地**变了字节——再拿旧 golden 比对，失败原因与 scope 无关，1.6 这道门事实上失效（`test-mcp-compose-off-snapshot` 三输入全红）。
2. **坏掉的 per-preset 面被放大成并集。** `tool-filter.json` 整份不可读时 guard 已降级为「只放 shared」；但**文档可读、某个 preset 的 `mcpTools` 段损坏**（截断写入/手改）时，`resolvePresetFace` 落到 closed face，该 face 的 server 集取自 `mcpTools` 的键——于是 shared 基线被一并挡掉，而跨 preset 的私有键反而成了「可见 server」。方向错了：损坏应当收窄到 shared，而不是滑向并集或全拒。
3. **私有面预算不认档位。** 归档版裁剪只按名字序；同一 cell 里在跑回合的 preset 私有面与闲置 preset 的私有面同权重，超硬限 30 时可能先丢掉**正在服务**的会话所需的私有 server。

## What Changes

- 1.6 的 golden 改为在「硬化合入的 trunk」`cc47583c5` 上重捕，并在 fixture 注释里写清为何重捕（trunk 侧的 reconnect/预算改动），不再声称与 `c133d686` 逐字节一致。
- guard 的 per-preset 段损坏判定前移：`mcpToolGuardReasonFor` 在解析 face 之前先看 `byPreset[preset].mcpTools` 是否可读；不可读 → 走既有 `degradedGuardReason`（有 `scope.shared` 只放 shared，没有则全拒）。
- 裁剪优先级接通档位：`streaming session` 的 preset = 3，默认 preset = 2，其他活跃 = 1（显式 `presetPriorities` 覆盖默认值），同档按名字；shared 永不参与裁剪。
- 组合期把 `scope.shared` 写进 `tool-filter.json`（`dsh-profile.js`），供降级路径判定 shared 基线。

## Impact

- 代码：`dsh-profile.js`（组合/裁剪/写 `scope.shared`）、`dsh-profile-template/platform-tool-scope.js`（损坏降级）、`server/agent-session.js`（把 `streamingPresets` 与 `presetPriorities` 一起传进 `writeMcpPatch`）、`lib/cell-mcp-budget.js`（归档版已有 `prunePrivateToBudget`，本次只消费其 `priorities`）。
- 测试：`scripts/test-mcp-compose-off-snapshot.mjs`、`scripts/test-mcp-closed-world-guard.mjs`、`scripts/test-mcp-scope-compose-union.mjs`、`scripts/test-cell-mcp-budget-scoped.mjs`。
- 不改 `openspec/specs/cell-mcp-scoped-isolation/spec.md` 的既有语义，只补三条更严的约束（见 delta）。