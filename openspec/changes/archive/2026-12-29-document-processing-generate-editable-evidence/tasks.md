# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/document-processing.yaml` 为 `us-dp-generate-editable` 登记 `links.changes: [document-processing-generate-editable-evidence]` 并追加蓝图 history v3（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/document-processing-generate-editable/spec.md`，以真实可跑命令声明覆盖 `A1` / `A2`
- [x] 1.3 扩展 `scripts/test-document-processing-stories.mjs`：直接调用生成器、模型与 REST 路由执行两条场景，并用 LibreOffice 无头往返验证打开/编辑

## 2. 最小缺口修复

- [x] 2.1 `lib/office-doc-model.js` 的 `chartDescriptionText` 补 `range`，避免仅带范围引用的图表降级说明丢引用
- [x] 2.2 `lib/office-doc-generate.js` / `lib/office-ooxml.js` 的 pptx 图表降级表格保留标题/描述/引用；pptx 表格公式降级写入 `table.formula` degradation
- [x] 2.3 `test/office-doc-generate.test.mjs`、`test/office-ooxml.test.mjs` 同步断言并复跑全绿

## 3. 验证

- [x] 3.1 复跑 `node scripts/test-document-processing-stories.mjs --story us-dp-generate-editable --scenario A1` 与 `A2`
- [x] 3.2 通过 `node scripts/check-story-acceptance-decl.mjs document-processing-generate-editable-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/document-processing.yaml`
- [x] 3.3 复跑 `node --test test/office-*.test.mjs`

## Workflow follow-up

- 归档时合并 `specs/document-processing-generate-editable/spec.md` 到 `openspec/specs/document-processing-generate-editable/spec.md`，并确认 Goal Loop 扫描不再出现 `us-dp-generate-editable` 缺口。