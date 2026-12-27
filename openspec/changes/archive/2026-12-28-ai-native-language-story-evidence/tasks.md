# Tasks: ai-native-language-story-evidence

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/ai-native-language.yaml` 为 `us-ainl-human-ai-shared-surface` 登记 `links.changes: [ai-native-language-story-evidence]`（status 保持 `ready`，不手改 `verified`），追加 history v2
- [x] 1.2 新增 `acceptance.yaml`，以 `command-succeeds` 将故事场景 `A1` / `A2` 绑定到 `scripts/test-ai-native-language-stories.mjs` 可复跑探针
- [x] 1.3 新增 `scripts/test-ai-native-language-stories.mjs`：真实加载 `research/ai-native-language/` 的 `equivalence.mjs` / `diff.mjs` 与真实法条样本，逐场景断言（含 CLI 与真实磁盘裁定记录）；修 `diff.mjs` / `equivalence.mjs` 末尾 `--json` 布尔标志解析，并补 `diff.test.mjs` / `equivalence.test.mjs` 的 `cli-json` / `equivalence-cli` 单测
- [x] 1.4 新增 `specs/ai-native-language-human-ai-shared-surface/spec.md`，锁住两场景口径与判据可执行性，并合并进 `openspec/specs/ai-native-language-human-ai-shared-surface/spec.md`

## 2. 验证

- [x] 2.1 通过 `node scripts/check-story-acceptance-decl.mjs ai-native-language-story-evidence`，2 条 dotted 场景声明 valid
- [x] 2.2 复跑 `node scripts/test-ai-native-language-stories.mjs --story us-ainl-human-ai-shared-surface --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.3 通过 `node --test research/ai-native-language/diff.test.mjs research/ai-native-language/equivalence.test.mjs`（9/9 pass）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/ai-native-language.yaml` 与 `node scripts/check-product-blueprint.mjs changes --strict`

## Workflow follow-up

- 已归档到 `openspec/changes/archive/2026-12-28-ai-native-language-story-evidence/` 并同步 living spec，Goal Loop 扫描不再出现 `change:ai-native-language-story-evidence` 缺口；故事保持 `ready`，由 Tide gate/verdict 按证据判定是否 `verified`。