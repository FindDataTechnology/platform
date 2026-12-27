---
lane: fix
stories:
  - us-dp-edit-in-place
---

# Change: document-processing-edit-in-place-evidence

## Why

`us-dp-edit-in-place` 的原生能力已经落地在 `lib/office-doc-model.js`、
`lib/office-sheet-xlsx.js`、`lib/office-deck-pptx.js` 与 `server/routes/office-docs.js`
（模型受控操作、xlsx/pptx 双向映射、保存前结构校验与断链定位），但蓝图故事没有
`links.changes`，也没有承载它的 change 与 `acceptance.yaml`，Goal Loop 因此持续把它
列为 story gap，两条验收场景没有可复跑的声明式证据。

本 change 只补故事证据载体与可复跑场景判据，不改故事正文与 `ready` 状态（不把故事
标成 verified），也不改已经生效的文档编辑行为。

## Stories

- `us-dp-edit-in-place` — 原地修改并校验结构：改完之后格式与结构仍校验通过（样式、图表、公式都在）。

## What Changes

- 在 `product-blueprints/document-processing.yaml` 的 `us-dp-edit-in-place` 故事上登记
  `links.changes: [document-processing-edit-in-place-evidence]`，并追加蓝图 history v2。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 绑定两条验收场景 `A1` / `A2`
  到可复跑探针。
- 新增 `scripts/test-document-processing-stories.mjs`：直接调用真实实现（模型操作、
  表格 ↔ 工作簿映射、幻灯片导入/导出、文档仓库落盘、REST 路由保存）执行两条场景——
  - `A1`：含样式/公式/图表的 xlsx 与含文本/图表的 pptx 原地修改并保存后，结构校验
    通过，样式、公式、图表及其引用仍在且可解析；
  - `A2`：引用不存在的样式、不存在的工作表公式或非法图表引用时，保存被拒并给出精确
    断链位置，磁盘上的已有文档保持原样且不留下 tmp 文件。
- 新增 `specs/document-processing-edit-in-place/spec.md` 规格增量，锁住两条场景判据。

## Non-goals

- 不改 `product-blueprints/document-processing.yaml` 的故事正文与 `ready` 状态；
- 不把故事状态改成 verified（由 Tide gate/verdict 按证据判定）；
- 不在本机引入 exceljs / pptxgenjs 外部依赖：映射层沿用仓库既有的注入式假件边界
  （真库在 CI/镜像里跑同一份逻辑）。

## Impact

- 文档：`product-blueprints/document-processing.yaml`、`openspec/changes/document-processing-edit-in-place-evidence/*`。
- 测试：`scripts/test-document-processing-stories.mjs`（纯 Node 内置模块 + 仓内实现，无外部依赖）。