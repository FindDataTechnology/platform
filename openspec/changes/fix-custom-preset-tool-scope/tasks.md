# Tasks

## 1. custom preset 成员面走 deriveScope

- [ ] 1.1 `dsh-profile.js:3733-3781` `memberFaceFor`/`faceForPresetFromPacks`：custom preset（非已装 pack agent）回落到 `deriveScope(presetId)`，产出该 preset 的 `mcpServers`/`mcpTools` 面；`face !== null` 时 `writeMemberMcpPatch` 真裁剪。验证：deputy 声明 fleet+fd-memory 时 surface.json servers=2，不再 39。
- [ ] 1.2 翻转 `FULL_MODE_TOOL_SCOPE`（并按第 4 条确保 override 生效），使 custom 分支产出 mcpTools。
- [ ] 1.3 声明工具可用：`decision_resolve` 等在 union/face 内，register-shadow 不丢。验证：deputy 声明工具可调用。

## 2. 验收

- [ ] 2.1 红绿对照：deputy 面 39、声明工具不可用 → 修后 servers 收敛、声明工具可用。
- [ ] 2.2 真机：deputy 席位表面与声明一致；附证据。
