# Tasks

## 1. denyTools 下沉 per-preset

- [x] 1.1 `dsh-profile.js:2153`：把 `denyTools` 写进 `byPreset.<presetId>.denyTools`（publicFacing persona 的面），不再写整份文档单字段；如需全局兼容可保留顶层但按 preset 优先。
- [x] 1.2 `dsh-profile-template/platform-tool-scope.js`：`readDeniedToolNames`/guard 按当前 preset 读 deny；内部 agent 不被 public 的 deny 误伤。验证：public persona 禁 bash/read/grep/tool_search，内部 persona 不受影响。
- [x] 1.3 真机：`tool-filter.json` 里 intro personas 的 denyTools 在场且生效；内部岗位不被误禁。

## 2. FULL_MODE 生效

- [x] 2.1 翻转/打开 `FULL_MODE_TOOL_SCOPE`；`packPersonaToolFaces` 产出 face 后删 override server，并在 `unionToolFaces`(`:2149`) 之后**再删一次**。验证：标记 server 在 focused 与 full mode 都恢复完整面。
- [x] 2.2 e2e 扩到 byPreset（现有只断言 top-level）。

## 3. 验收

- [x] 3.1 红绿对照：public persona 未禁本机文件工具、FULL_MODE 无效——先红后绿。
- [x] 3.2 真机：访客 persona 不能读本机文件/枚举工具；完整面开关对 focused 生效。附证据。
