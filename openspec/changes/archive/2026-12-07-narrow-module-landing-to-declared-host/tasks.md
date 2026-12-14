# Tasks

## 1. 规格收窄（report-declarative-module-host-support §4.1）

- [x] 1.1 delta：`openspec/changes/narrow-module-landing-to-declared-host/specs/harness-library-modules/spec.md` 把「落到订阅者 cell 的对应模块集合」收窄为「落到声明了该 kinds 落点的宿主；未声明落点时如实标 unsupported 并给原因」。
- [x] 1.2 一致性检查 `scripts/test-harness-module-spec-consistency.mjs`：规格不再对 catalog 标记 unsupported 的宿主声称落地；dsh 四个 kinds 全部 unsupported 且 reason 点名 persona 等价。CI unit glob（scripts/test-*.mjs）收录。

## 2. 验收

- [x] 2.1 单文件 `node scripts/test-harness-module-spec-consistency.mjs` 2/2 pass（work /tmp/ct-paas，base gitee/main aa5025250）。
- [ ] 2.2 归档后 `grep -n '订阅者 cell' openspec/specs/harness-library-modules/spec.md` 为空（归档产物验证，主窗口执行）。