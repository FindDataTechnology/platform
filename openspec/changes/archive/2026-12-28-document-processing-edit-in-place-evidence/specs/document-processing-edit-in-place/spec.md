# document-processing-edit-in-place Specification

## Purpose

锁定 `us-dp-edit-in-place` 故事的两条验收场景判据：xlsx/pptx 原地修改后保存仍通过结构校验（样式、公式、图表及引用保留），以及断链引用被拒并给出精确位置且不产出损坏文档，作为 `document-processing-edit-in-place-evidence` 的声明与执行证据口径。

## ADDED Requirements

### Requirement: us-dp-edit-in-place 以真实编辑与保存链路为场景证据

`document-processing` 蓝图的 `us-dp-edit-in-place` SHALL 以仓内真实的文档模型操作、
xlsx/pptx 双向映射、文档仓库落盘与 REST 保存路由为证据对象；两条 Given/When/Then
场景 MUST 由可执行探针逐条判定，校验漏报或断链未定位时 MUST 具名报红。

#### Scenario: A1 含图表与公式的 xlsx/pptx 原地修改后保存仍结构校验通过

- **WHEN** 运行 `node scripts/test-document-processing-stories.mjs --story us-dp-edit-in-place --scenario A1`
- **THEN** 退出 0：xlsx 经工作簿→模型→改单元格→保存→读回→再映射回工作簿后，结构校验通过，
  样式定义、单元格公式与跨表引用、图表及其 range/anchor/样式引用仍在且可解析；pptx 经导入→改文本→保存→读回→导出后，
  文本更新而样式/坐标保留，图表元素及 chartType/range/series/样式引用仍在且未被跳过

#### Scenario: A2 修改引用不存在的样式或引用时保存失败且不产出损坏文档

- **WHEN** 运行 `node scripts/test-document-processing-stories.mjs --story us-dp-edit-in-place --scenario A2`
- **THEN** 退出 0：引用不存在的样式、不存在的工作表公式、非法图表引用（xlsx 与 pptx）均被
  `validateModel` 与保存/替换路由拒绝并返回精确断链位置（如 `sheets[0].cells.A1.style`、
  `slides[0].elements[0].style`），磁盘上的已有文档内容与 rev 保持不变且不留下 tmp 文件

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs document-processing-edit-in-place-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/document-processing.yaml` 的
  `us-dp-edit-in-place` 的 `links.changes` 含 `document-processing-edit-in-place-evidence`，且 status 仍为 ready