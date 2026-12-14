# Proposal

## Why

五处发布/构建闸在「没东西可判」或「少审一批东西」时退出 0，把空集、跳过和窄判据当作通过。
它们都是同一形态：闸有判据，但判据的**域**可以被静默收窄到空，而空域天然全绿。

- `check-memory-vocabulary-parity.mjs`：fd-memory 未构建时只打印 skip，仍以 0 退出并说「agree」。
- `check-rebuild-parity.mjs`：`compared = 0` 时打印 `PARITY OK 0/0` 并退出 0。
- `check-facets-guards.mjs`：`GUARDED_FIELDS` 只有 `lines/domains`，2026-11-25 事故同款的
  `categories/tags` 读取不查。
- `check-tracked-artifacts.mjs`：`FORBIDDEN` 只有 `graphify-out/`，`web/dist/`、
  `dist-opensource/` 等构建产物被提交进 index 时照绿。
- `check-locales.js`：只比「现存的 locale 目录之间是否一致」；整个 `fr/` 删掉后剩余语言
  一致，闸仍绿。

## What Changes

- 契约型检查缺失（fd-memory 未构建）默认失败；只有显式 `--allow-skip` 才降级，且不得再说 agree。
- rebuild parity 的 `compared === 0` 判失败并说明 scope/missing 计数。
- facets 数组字段补齐 `vocabulary/categories/tags`，并补红证。
- tracked-artifacts 的 `FORBIDDEN` 补齐 `web/dist/`、`facet/web/dist/`、`miniapp/dist/`、
  `dist-opensource/`；红证对每个条目各探一次。
- locales 声明 `EXPECTED_LOCALES`，缺语言或 bundle 零键即失败。

## Capabilities

### Modified Capabilities

- `release-gate-integrity`：新增「空集、跳过、窄判据不得判绿」的判据要求。

## Impact

只改 `scripts/` 下五个闸与两个测试；不改任何运行时路径或用户可见行为。
