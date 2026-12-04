# Proposal

## Why

蓝图 D5：「发布一条路，注释即门禁」——发布时注释层全物种强制，plaza 的 ai_readable lint 上移为发布门禁。实现里发布门序列（`gateway/pack-publish-gates.js:151` `collectPublishVerdict`）有 `structural / skill / officialEnCoverage / attribution / toolFace / skillCoherence / builderFace / fleetTemplate / files / tools / sellability`，**没有注释或 ai_readable 任何一项**；`displayGaps` 不是门——`gateway/packs.js:1755` 在**发布成功之后**才把 `missingDisplayFields` 塞进响应，非阻断。

照字面「全物种注释层强制」今天不可落地：155/155 在架 pack 的 manifest 里 0 条带 `annotation/whenToUse/canonical` 字段——这些是 plaza 导出期派生的（`scripts/plaza-export.mjs:171-254` 用 category/summary 合成 whenToUse、用 en/zh 回填五语、用 summary 切片 canonical），裸条目在导出器里也能自证全绿。plaza 的 G3 `lintAiReadable` 输入是生成后的 markdown 页面，发布期不存在。因此能搬进发布门的只有**声明面形状**：`promise` 与 i18n en 覆盖等 `DISPLAY_FIELDS`。

真实影响面（2026-12-04 实测 155 公开 pack）：缺至少一个 `DISPLAY_FIELD` 的 **16/155，全部是官方**（含柏讯模拟交易、识律法律自助、团队主理人等），社区 0；`whenToUse` 由导出器合成 129/155。所以一个可落地的门：对官方作者 enforce「展示面字段齐全」，对新包 enforce，存量 version-append 先 warn，社区不误伤。

## What Changes

- 在 `collectPublishVerdict` 内、`structural` 之后新增 `displayFace` 门：对 `officialAuthor === true` 且 `promise`/必需 `DISPLAY_FIELDS`/i18n en 缺失的 manifest 判红并点名缺字段。
- 用开关 `PACK_DISPLAY_FACE_GATE=warn|enforce`（与 `PACK_TOOL_FACE_GATE` 同款）分档：新包（version 1）默认 enforce；存量包的 version-append 默认 warn，避免卡住 16 个官方包的下一次迭代。
- `/api/packs/validate` dry-run 一次性报全。
- **不**把 plaza 六条 ai_readable lint 原样搬进发布门（输入不存在）；只搬字段形状判据（`lintAnnotationShape` 的字段存在性）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。把既有 `pack-display-format` 的字段要求接线到发布门，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `gateway/pack-publish-gates.js`（新增 stage）、`gateway/packs.js`（错误响应）、`PACK_DISPLAY_FACE_GATE` env。
- 影响人群：官方 pack 作者（16 个包需补字段）、未来发布者；社区当前零影响。

**Non-goals**：不做字面「全物种注释层强制」（今日不可落地）；不改导出期合成逻辑；不追溯拒收存量版本。
