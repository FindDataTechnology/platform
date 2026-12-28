# document-processing-generate-editable Specification

## Purpose

锁定 `us-dp-generate-editable` 故事的两条验收场景判据：结构化内容生成 docx/xlsx/pptx 后可被标准办公软件打开编辑且表格保留真实单元格结构，目标格式不支持的内容元素明确报告降级或拒绝且不静默丢内容，作为 `document-processing-generate-editable-evidence` 的声明与执行证据口径。

## ADDED Requirements

### Requirement: us-dp-generate-editable 以真实生成与办公软件往返为场景证据

`document-processing` 蓝图的 `us-dp-generate-editable` SHALL 以仓内真实的结构化内容生成器
（`lib/office-doc-generate.js` → `lib/office-ooxml.js`）、文档模型与 `/api/office/docs/generate`
REST 路由为证据对象；两条 Given/When/Then 场景 MUST 由可执行探针逐条判定，未知元素未被拒绝、
降级未报告或内容静默丢失时 MUST 具名报红。

#### Scenario: A1 结构化内容生成三类可编辑文档且表格为真实单元格

- **WHEN** 运行 `node scripts/test-document-processing-stories.mjs --story us-dp-generate-editable --scenario A1`
- **THEN** 退出 0：标题/段落/列表/表格/图表描述生成的 docx/xlsx/pptx 均为有效 OOXML 容器，
  docx 为 `<w:tbl>`/`<w:tc>` 6 个真实单元格、xlsx 为 3 个工作表（价格表 6 个真实单元格与数值单元格）、
  pptx 为 2 个 `<a:tbl>` / 16 个 `<a:tc>` 真实单元格且无图片化；模型可继续编辑再导出；
  `soffice`（LibreOffice）可用时无头打开并另存同格式往返成功，文本与表格结构仍在；
  `/api/office/docs/generate` 返回真实文件字节、Content-Type 与降级响应头。

#### Scenario: A2 目标格式不支持的元素明确报告降级或拒绝且不静默丢内容

- **WHEN** 运行 `node scripts/test-document-processing-stories.mjs --story us-dp-generate-editable --scenario A2`
- **THEN** 退出 0：未知内容元素（如 video）在三种格式均以 `UNSUPPORTED_ELEMENT` 拒绝、REST 返回 422
  且不落盘；不支持的输出格式（pdf）与空内容/空表格/空图表描述/非法标题层级明确报错；
  docx/xlsx/pptx 对图表、表格公式、文字/列表等目标格式不支持的元素逐条给出
  `action=degraded`、原因与 fallback 的降级报告，且降级后的标题/描述/引用/公式文字实际写进
  正文、真实单元格或真实表格（docx 4 格、xlsx 原生公式保留、pptx 2 个 a:tbl / 14 个 a:tc），无静默丢内容

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs document-processing-generate-editable-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/document-processing.yaml` 的
  `us-dp-generate-editable` 的 `links.changes` 含 `document-processing-generate-editable-evidence`，且 status 仍为 ready