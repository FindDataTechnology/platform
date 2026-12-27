# Delta for law-workbench-deliverable-pack

## Purpose

为 `us-lw-deliverable-pack`（交付包与结构化导出）故事提供契约：`law-bench-internal` 的 `workspace_export` 经 `fmt=zip` 返回含 `manifest.json` 的交付包（manifest 每项 size+sha256 与 summary 计数可校验完整性），单独导出 md/docx/csv 并覆盖无运行 404、未知 fmt 400 分支，以兄弟仓真实实现执行的场景判据为证据。

## ADDED Requirements

### Requirement: fmt=zip 返回交付包
`GET /workspace/{id}/export?fmt=zip`（`law-bench-internal` 的 `src/web/routes/workspace.py::workspace_export` → `src/workspace/deliverable.py::build_delivery_zip`）SHALL 返回状态 200、`application/zip` 的交付包；事项已有审查运行与可抽取材料时，zip 内 MUST 含 `审查报告.md`、`审查报告.docx`、`引证清单.csv`、`修订稿.docx`、`批量审查.csv`、`manifest.json`。

#### Scenario: 已有审查运行请求 fmt=zip
- **GIVEN** 事项下有 3 份材料（2 份已抽取文本 + 1 份 unavailable）并已存在一次 3×2=6 条目的 review_table 运行（4 格 ok + 2 格 unavailable，引证去重 2 条：ok 1 / fail 1）
- **WHEN** 经真实路由 `workspace_export(fmt="zip")` 请求导出
- **THEN** 返回 200 `application/zip` 且含 6 个交付文件

### Requirement: manifest.json 可校验交付包完整性且 summary 计数与实际一致
`manifest.json` 的 `files[]` MUST 逐一覆盖除 `manifest.json` 自身外的全部 zip 文件，每项带 `name` / `size` / `sha256` 且与实际文件字节的 size 和 sha256 一致；`manifest.summary` 的 `materials` / `materials_extracted` / `runs` / `citations_total` / `ok` / `warn` / `fail` / `unverified` MUST 与事项实际落盘数据一致。

#### Scenario: manifest 逐项校验 zip 字节与 summary 计数
- **GIVEN** 同一次已有审查运行事项的 `fmt=zip` 交付包
- **WHEN** 读取 zip 内的 `manifest.json` 并与 zip 成员逐项比对
- **THEN** manifest 每项 `size`+`sha256` 与 zip 实际字节逐项一致且覆盖全部非 manifest 文件；`manifest.summary` 为 materials=3、materials_extracted=2、runs=1、citations_total=2、ok=1、fail=1，与实际落盘一致

### Requirement: 单独导出 CSV 的 BOM 与表头口径及错误分支
`GET /workspace/{id}/export?fmt=csv` SHALL 返回状态 200、`text/csv; charset=utf-8` 且正文以 UTF-8 BOM（`EF BB BF`）开头的 CSV，表头前 3 列 MUST 为 `材料,问题,结论`，数据行数 MUST 等于最近一次审查运行的单元格条目数；`fmt=md` 与 `fmt=docx` SHALL 分别返回 200 的 Markdown 报告（含「## 摘要」段落）与 Word 文档（PK 魔数、docx MIME）。无审查运行的事项请求 `fmt=csv` MUST 返回 404 并说明缺审查运行；未知 `fmt` MUST 返回 400 并在 detail 中列出可选格式 `md|docx|zip|csv|docx-rev`。

#### Scenario: 已有审查运行请求 fmt=csv 与未知 fmt
- **GIVEN** 事项下有 2 份材料并已存在一次 2×1=2 条目的 review_table 运行；另有一个有材料但无审查运行的事项
- **WHEN** 经真实路由 `workspace_export` 分别请求 fmt=csv、fmt=md、fmt=docx、未知 fmt=pdf，以及无运行事项的 fmt=csv
- **THEN** csv 返回 200 与 BOM `efbbbf`，表头前 3 列为 `材料,问题,结论` 且 2 条数据行与运行条目一致；md/docx 返回 200 且类型正确；未知 fmt 返回 400「不支持的导出格式：pdf（可选 md|docx|zip|csv|docx-rev）」；无运行 csv 返回 404「没有审查运行（review_table / batch_review）可导出」

### Requirement: 故事场景判据以兄弟仓真实实现执行为证据
`scripts/test-law-workbench-deliverable-pack.mjs` SHALL 通过 `scripts/law-workbench-deliverable-pack-probe.py` 加载兄弟仓 `law-bench-internal` 的真实 `run.py` / `store.py` / `deliverable.py` / `revisions.py` / 路由模块并以真实路由函数执行两场景判据；兄弟仓或运行依赖缺失时 MUST 报红（非零退出），不得放绿或改用静态文案断言。

#### Scenario: 两条场景判据可复跑
- **WHEN** 运行 `node scripts/test-law-workbench-deliverable-pack.mjs --story us-lw-deliverable-pack --scenario acc-lw-pack-1` 与 `--scenario acc-lw-pack-2`
- **THEN** 两条命令均退出 0 并输出 `pass us-lw-deliverable-pack.acc-lw-pack-N`；任一断言不成立或兄弟仓不可用时带具名 fail 非零退出