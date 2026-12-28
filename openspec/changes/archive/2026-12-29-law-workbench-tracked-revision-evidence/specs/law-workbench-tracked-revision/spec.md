# Delta for law-workbench-tracked-revision

## Purpose

us-lw-tracked-revision 的实现已经落地在兄弟仓 law-bench-internal（src/workspace/revisions.py 的 build_tracked_docx / pick_review_run / pick_material、packs/legal/web/workspace.py（src/web/routes/workspace.py 兼容别名）的 workspace_export fmt=docx-rev 分支，aa6dd68，2026-12-25 随法律域优化上线；2026-12-29 复跑时工作台路由已迁至 packs/legal/web/workspace.

## ADDED Requirements

### Requirement: fmt=docx-rev 导出保留原文、w:ins 修订与首段批注的 Word 修订稿
`law-bench-internal` 的 `GET /workspace/{id}/export?fmt=docx-rev`（`packs/legal/web/workspace.py` 的 `workspace_export` → `src/workspace/revisions.py` 的 `build_tracked_docx`）SHALL 在事项已有审查运行（`review_table` / `batch_review`）且有材料时返回 200 的 `.docx` 附件：原文行 MUST 以普通段落保留在 `w:ins` 之外；审查结论 MUST 写成 `w:ins` 修订（`w:author="良律工作台"`，含「【修订·核心结论】」「【修订·法律依据】」）；原文首段 MUST 挂 `word/comments.xml` 批注（author=良律工作台、initials=律，带 `commentRangeStart` / `commentReference` 锚点）。

#### Scenario: 已有审查运行且带材料请求 fmt=docx-rev（可带 material_id）
- **GIVEN** 事项有 3 份材料（1 份 unavailable 扫描件 + 2 份 extracted 文本）并已跑过一次 2 问题 `review_table` 运行（产生 ok 1 / warn 1 共 2 条去重引证）
- **WHEN** 经真实路由 `workspace_export(fmt="docx-rev")` 请求默认导出，再带 `material_id=<补充协议.txt 的 id>` 请求导出
- **THEN** 两次均返回 200 docx（`revisions.docx`），均含 `word/document.xml` 与 `word/comments.xml`：默认导出选中第一份 extracted 材料「买卖合同.txt」（不混入「补充协议.txt」），指定 `material_id` 导出选中「补充协议.txt」（不混入「买卖合同.txt」）；所选材料原文行全部作为普通段落保留；各有 2 条 `w:ins` 修订（author=良律工作台，含【修订·法律依据】与所选材料名）；原文首段各挂 1 条 author=良律工作台 / initials=律 的批注且锚定该首段

### Requirement: fmt=docx-rev 附「引证核验」表且选材规则明确
`GET /workspace/{id}/export?fmt=docx-rev` 在审查运行有引证时 MUST 附「引证核验」表，表头为 `引证 / 判定 / 状态 / 说明` 并逐条列出引证判定（ok/warn 行与实际引证一致）；未带 `material_id` 时 MUST 选第一份 `text_status=extracted` 的材料（跳过 `unavailable` 扫描件）；带 `material_id` 时 MUST 选该材料并只输出该材料的原文、修订与批注。

#### Scenario: 引证核验表与 material_id 选材
- **GIVEN** 同一 review_table 运行产生 ok 1（《中华人民共和国民法典》第五百七十七条 有效 现行有效）/ warn 1（《中华人民共和国行政处罚法》第三十七条 需复核 条号待人工复核）共 2 条引证
- **WHEN** 对同一事项分别默认导出与带 `material_id=<补充协议.txt id>` 导出 fmt=docx-rev
- **THEN** 两份 docx 均含表头「引证/判定/状态/说明」的「引证核验」表与上述 ok/warn 两行；默认导出只含「买卖合同.txt」的原文、修订与批注，指定导出只含「补充协议.txt」的原文、修订与批注

### Requirement: 无审查运行或无材料时 404 说明原因且不输出伪造修订稿
`GET /workspace/{id}/export?fmt=docx-rev` SHALL 在事项没有审查运行（`review_table` / `batch_review`）时返回 404，说明「没有审查运行（review_table / batch_review），无法生成修订稿」；在事项没有材料（含 `pick_material` 选不到材料）时返回 404，说明「事项没有材料，无法生成修订稿」。两种错误分支 MUST NOT 返回 docx 字节或编造修订稿内容。

#### Scenario: 无审查运行或无材料请求 fmt=docx-rev
- **GIVEN** 事项 A 有 1 份材料但 0 条运行；事项 B 有 1 条 `review_table` 运行但 0 份材料
- **WHEN** 分别经真实路由 `workspace_export(fmt="docx-rev")` 请求导出
- **THEN** 事项 A 返回 404「没有审查运行（review_table / batch_review），无法生成修订稿」，事项 B 返回 404「事项没有材料，无法生成修订稿」，两者均不输出 docx 字节，不输出伪造修订稿

### Requirement: 故事场景判据以兄弟仓真实实现执行为证据
`scripts/test-law-workbench-tracked-revision.mjs` SHALL 通过 `scripts/law-workbench-tracked-revision-probe.py` 加载兄弟仓 `law-bench-internal` 的真实 `revisions.py` / `store.py` / `run.py` / `workspace_export` 并以真实路由函数执行两场景判据；兄弟仓或运行依赖缺失时 MUST 报红（非零退出），不得放绿或改用静态文案断言。

#### Scenario: 两条场景判据可复跑
- **WHEN** 运行 `node scripts/test-law-workbench-tracked-revision.mjs --story us-lw-tracked-revision --scenario acc-lw-docx-1` 与 `--scenario acc-lw-docx-2`
- **THEN** 两条命令均退出 0 并输出 `pass us-lw-tracked-revision.acc-lw-docx-N`；任一断言不成立或兄弟仓不可用时带具名 fail 非零退出