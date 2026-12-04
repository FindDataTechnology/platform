# Proposal

## Why

`scripts/locale-coverage-baseline.txt` 的豁免已失守，两处并存：

1. **30 行已陈旧**：这些键现在五语都已补齐，基线仍挂着（`check-locales` 只把陈旧行当提示、不判红）。基线长期不缩水正是该被问的问题。
2. **43 个键五语全缺，却被基线豁免 → 所有用户看到裸键**：`check-locales.js` 只对 en（SOURCE）判、基线里的键一律放行；这 43 个键（2026-11-18 以「在途车道」名义进基线）实际被活组件引用——`BotsPage`（allowedSenders×4/senderBlocked）、`studio/PostDrawer`（studio.post.*）、`MemoryDrawer`（memory.declaration.*）、`InputRequestCard`、MCP 市场（extensions.mcp.advanced）、pack 编辑器（packs.editor.mcpDescription）——它们既不在 zh 也不在 en，i18next 返回 key 本身，于是这些车道对所有语言都显示 `studio.post.title` 之类的裸串。CI 全绿，因为被基线挡着。

判据干净：键被代码引用且五语缺 → 要么补文案、要么删调用；基线陈旧行 → 删除。负例：任一 `t()` 键在五语都缺即红（除非是已登记的在途项，应带日期并定期清理）。

## What Changes

- **缩基线**：删除 30 行陈旧项（键已五语齐全）。
- **解决 43 个裸键**：逐键判断——活组件且在用的补真实文案（五语）；死代码则删掉 `t()` 调用。清单见 tasks。
- **闸的诚实**：`baselineStale` 目前只是 console 提示；改为在 CI 里至少可被看到（或 stale 达阈值判红），避免基线无限膨胀。基线新增项必须带日期与车道、且有清理期限。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复既有 locale 覆盖门与本基线，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `scripts/locale-coverage-baseline.txt`、`web/src/locales/{zh-CN,en,ja,fr,es}/common.json`、相关组件（BotsPage/PostDrawer/MemoryDrawer/InputRequestCard/MCP 市场/pack 编辑器）。
- 影响人群：这些车道上的所有语言用户（当前裸键）。

**Non-goals**：不改 i18n 框架/命名空间；不机翻（补齐按各车道产品文案）。
