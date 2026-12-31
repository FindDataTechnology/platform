# 验证记录 — facet-interaction-surface-status

跑于 2026-12-31，仓根 `/Users/chengsishi/finddata/mobile-r4-wt`（分支 `mobile/r4-line`）。

## 判据原文

```
$ node openspec/changes/facet-interaction-surface-status/acceptance/facet-interaction-surface-status.mjs
PASS 15 故事：ready 15 / draft 0
PASS 15 个 ready 故事均在证据表点名
PASS check-product-blueprint --strict
PASS 负例：伪改状态 / 证据缺行均判红
facet-interaction-surface-status: ALL PASS
```

## 证据来源（逐条真命令，不是自报）

| 命令 | 结果 |
|---|---|
| `npm --prefix packages/ds run verify` | `ds verify --full: 3/3 specs valid`，7 类 surface 全有 title/allowed/maxRung |
| `node packages/ds/scripts/lint-imports.mjs` | `541 files, 0 violation(s)` |
| `node packages/ds/scripts/workbench-check.mjs packages/facet-components/spec/examples/serious-text-board.json` | exit 0 |
| `node --test packages/facet-components/test/workbench-spec.test.mjs` | 5/5（含 WIDGET_ABILITY_REQUIRED / SPEC_INLINE_RENDER_FORBIDDEN） |
| `node scripts/workbench-parity.mjs --spec <名称> --structure-only` × 3 | 182 / 117 / 251 结构行，两宿主一致 |
| `node scripts/check-product-blueprint.mjs --strict product-blueprints/interaction-surface.yaml` | `OK — 15 story(ies), version 4` |

## 负例（两处，均在本脚本内自证）

1. 把任一 `status: ready` 伪改成 `draft` → `audit()` 返回非空 problems（drafts 必须为空）。
2. 从 `notes/story-change-evidence.md` 抽掉 `us-widget-kit` 一行 → problems 点名该故事。

## 修的判据 bug（这条 change 之前一直判红的原因）

旧脚本用 `/^  - id: .../`（两空格缩进）匹配故事，而 YAML 里 `user_stories` 的列表项是**零缩进** `- id:`，于是 `stories.length` 恒为 0、`assert.equal(stories.length, 12)` 永远失败；即使改对缩进，跨段懒匹配还会把 `outcomes` 的 `- id: O1` 并进故事列表。现在只在 `\nuser_stories:` 之后匹配，并用 `(?!^- id: )` 阻断跨条目吞并。

## 未做（如实）

- `add-surface-contract` 1.1 的 git subtree 历史迁移：`.ds-tooling/ds` 只有 23 个提交、无远端、工作树脏，subtree 无法保留历史；实际以 vendor（54 文件）+ 等价 `ds verify --full` 交付，已在该 change 的 tasks.md 写明。
- `redesign-tide-workbench` 5.3 的 change 归档与 spec delta 合并：需用户确认合入/上线后再执行。
