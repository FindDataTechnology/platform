# Proposal

## Why

plaza 机器面的注释字段两处内容错位（判据干净、真机取证）：

1. **pack 的 es/fr/ja `human` 槽实为中文。** `scripts/plaza-export.mjs:219` `summary: (p.display?.promise ?? "").trim() || (p.description ?? "")` 选了**单语** `display.promise`，忽略了 API 按 locale 返回的多语 `description`。真机 `catalog.json` 155 个 pack 中 **73 个 es/fr `human.summary` 含汉字**；`counts.json` 预览 `blurb.es/fr` 同样中文。spec `agent-materials-plaza` 要求非中文 locale 用该 locale 渲染、页面上不得出现与兄弟条目语言不同的条目。
2. **`whenToUse` 不是「何时用」。** `:220` `whenToUse: p.category ? "Browse under \"<cat>\" in the market." : undefined`；`:303` 回退 `zh.summary?.slice(0, 120)`。155 个 pack：129 个是「去哪个分类找」（不是何时用）；26 个恰等于摘要硬切，其中 23 个在句中截断（`…长期执行交给平台定时器，`、`…robots 一律`）。spec 要求每条带 whenToUse hint。

## What Changes

- `annotatePack` 逐 locale：`display.promise` 仅在该 locale 与 zh 不同（真被翻译）时用，否则回退该 locale 的 `description`（按句读截断）；非 zh 槽不得出现中文当本地化文本。
- 非分类回退改为整句（首个句读边界或完整 promise），不 120 字硬切；分类模板要么写成真实使用场景，要么改名为「取用路径」并在 spec 明确。
- lint 加负例：非 zh 槽与 zh 同串中文即红；whenToUse 半年句截断即红。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现 `agent-materials-plaza` 的五语槽与 whenToUse 要求，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `scripts/plaza-export.mjs`（annotatePack、counts 预览、lint）。
- 影响人群：按 locale 取数的机器面消费方（拿到错语言/碎片）。

**Non-goals**：不缺的上游 description（36 个）不机翻；不改数据源。
