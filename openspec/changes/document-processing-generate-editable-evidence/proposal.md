---
lane: fix
stories:
  - us-dp-generate-editable
---

# Change: document-processing-generate-editable-evidence

## Why

`us-dp-generate-editable` 的原生能力已经落地在 `lib/office-doc-generate.js`
（结构化内容 → `lib/office-ooxml.js` 零依赖写出真实 docx/xlsx/pptx，表格为真实
单元格/表格结构）与 `server/routes/office-docs.js` 的 `/api/office/docs/generate`
路由，但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，
实时缺口扫描因此持续把它列为 story gap，两条验收场景没有可复跑的声明式证据。

本次收口只补故事证据载体与可复跑场景判据，并在逐条核验验收场景时最小修复两处
“降级报告/内容保留”缺口（pptx 图表降级表格丢失标题与描述、pptx 表格公式降级未
报告、`chartDescriptionText` 不含 `range`），不改故事正文与 `ready` 状态（不把故事
标成 verified）。

## Stories

- `us-dp-generate-editable` — 生成可编辑的三类文档：一次生成 docx/xlsx/pptx，产物打开即可编辑。

## What Changes

- 在 `product-blueprints/document-processing.yaml` 的 `us-dp-generate-editable` 故事上登记
  `links.changes: [document-processing-generate-editable-evidence]`，并追加蓝图 history v3。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 绑定两条验收场景 `A1` / `A2`
  到可复跑探针。
- 扩展 `scripts/test-document-processing-stories.mjs`：新增 `--story us-dp-generate-editable`
  的 `A1` / `A2` 判据，直接调用真实生成器与 REST 路由：
  - `A1`：标题/段落/列表/表格/图表描述 → docx/xlsx/pptx，校验 OOXML 包完整、表格为
    真实单元格/表格结构（非图片化）；产物经标准办公软件 LibreOffice 无头打开并重新保存
    （docx→docx / xlsx→xlsx / pptx→pptx 往返）后文本与表格结构仍在，且模型可继续编辑
    再导出；
  - `A2`：未知内容元素与不支持格式被拒绝（422/400，不落盘、不产出半份文档）；目标格式
    不支持但有落点的元素（docx/xlsx/pptx 的图表与公式等）逐条给出 degradation 报告，
    且降级后的内容实际写进产物（正文/单元格/表格），不静默丢内容。
- 最小修复 `lib/office-doc-generate.js` / `lib/office-ooxml.js` / `lib/office-doc-model.js`
  的降级路径，使 pptx 图表降级表格保留标题/描述/引用、pptx 表格公式降级明确报告、
  `chartDescriptionText` 带 `range`。
- 新增 `specs/document-processing-generate-editable/spec.md` 规格增量，锁住两条场景判据。

## Non-goals

- 不改 `product-blueprints/document-processing.yaml` 的故事正文与 `ready` 状态；
- 不把故事状态改成 verified（由 Tide gate/verdict 按证据判定）；
- 不引入新的外部依赖；标准办公软件检查在 `soffice` 可用时真实执行，缺失时在探针输出中
  如实标注，仅以 OOXML 部件与模型编辑复导出校验为准。

## Impact

- 文档：`product-blueprints/document-processing.yaml`、`openspec/changes/document-processing-generate-editable-evidence/*`、`docs/tide/sprints/sprint-20261229-000715/pkt-005-change-summary/instance.json`。
- 代码：`lib/office-doc-generate.js`、`lib/office-doc-model.js`、`lib/office-ooxml.js`（仅降级路径）。
- 测试：`scripts/test-document-processing-stories.mjs`、`test/office-doc-generate.test.mjs`、`test/office-ooxml.test.mjs`。