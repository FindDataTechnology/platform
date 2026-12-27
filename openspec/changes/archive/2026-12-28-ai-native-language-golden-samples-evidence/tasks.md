# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/ai-native-language.yaml` 为 `us-ainl-legal-golden-samples` 登记 `links.changes: [ai-native-language-golden-samples-evidence]`，蓝图 version 2→3 并追加 history v3（不改故事正文与 `status: ready`）
- [x] 1.2 新增 `acceptance.yaml`（`A1` / `A2` 两条 `command-succeeds` 声明绑定 `scripts/test-ai-native-language-golden-stories.mjs`）与 `specs/ai-native-language-legal-golden-samples/spec.md`
- [x] 1.3 在 `research/ai-native-language/samples/README.md` 补法律方言规格（`legal/`）与公开黄金样本集（`golden/`）的来源、覆盖范围与 CLI 复跑方式

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-ai-native-language-golden-stories.mjs --story us-ainl-legal-golden-samples --scenario A1` 与 `A2`，两条均 `pass`
- [x] 2.2 通过 `node scripts/check-story-acceptance-decl.mjs ai-native-language-golden-samples-evidence` → `2 scenario declaration(s) valid`
- [x] 2.3 通过 `node scripts/check-product-blueprint.mjs --strict product-blueprints/ai-native-language.yaml`（4 story / version 3）与 `node scripts/check-product-blueprint.mjs changes --strict`
- [x] 2.4 通过 `openspec validate ai-native-language-golden-samples-evidence --strict`，并归档本 change、合并 spec 到 `openspec/specs/ai-native-language-legal-golden-samples/spec.md`，Goal Loop 扫描不再出现该 change 缺口

## Workflow follow-up

- 归档时同步合并 `specs/ai-native-language-legal-golden-samples/spec.md` 到 `openspec/specs/ai-native-language-legal-golden-samples/spec.md`，并确认 goal-loop 扫描的 `change:ai-native-language-golden-samples-evidence` 缺口消失。