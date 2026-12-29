# Delta for law-workbench-matter-workspace

## Purpose

us-lw-matter-workspace 的实现已经落地在兄弟仓 law-bench-internal（src/workspace/store.py 的事项/材料/运行/技能数据层、extract.py 的材料文本抽取、run.py 的 execute_run（review_table），以及 packs/legal/web/workspace.py（src/web/routes/workspace.

## ADDED Requirements

### Requirement: 在 /workspace 新建事项并一次上传多份材料
`law-bench-internal` 的 `/workspace` 页面 SHALL 返回 200 并展示「新建事项」表单（`POST /workspace/matters`，字段 `title` / `cause`）；提交合法标题后 MUST 以 303 跳转到 `/workspace/{matter_id}` 并落库事项。`POST /workspace/{matter_id}/materials` SHALL 支持多选 `files` 字段一次上传多份材料，文件文本经 `src/workspace/extract.py` 真实抽取后落库（文本可抽取时为 `text_status=extracted`，保存抽取文本、`size_bytes` 与 `sha256`），上传完成后 MUST 以 303 跳转 `/workspace/{matter_id}#materials`；事项详情页上传表单 MUST 提供 `name="files"` 且带 `multiple` 的文件输入框。

#### Scenario: 新建事项并一次上传 2 份材料
- **GIVEN** 已登录并进入 `/workspace`
- **WHEN** 通过页面表单新建事项，再以多选 `files` 字段一次上传 2 份文本材料
- **THEN** 新建事项返回 303 跳转到 `/workspace/{matter_id}` 并落库；2 份材料一次请求落库 2 条且各带真实抽取文本（`text_status=extracted`，`size_bytes` / `sha256` 与上传内容一致）；详情页返回 200 且上传表单为 `name="files"` + `multiple`

### Requirement: 事项内选技能发起 review_table 运行并在详情页回看审查表与摘要
`POST /workspace/{matter_id}/runs`（`kind=review_table`，可带 `questions` 与 `skill_id`）SHALL 执行材料 × 问题审查并将运行记录落库（`ws_runs.kind=review_table`，`plan` / `result.rows` / `citations` 完整留痕；`result.rows` 每份材料一行、每个问题一个单元格，含 `question` / `answer` / `status` / `citations`）；选中的技能 `prompt` MUST 注入每个单元格的审查提示词。事项详情页 `GET /workspace/{matter_id}` MUST 返回 200 并展示逐条审查表（问题 / 结论 / 状态）与运行摘要（`读取材料：N 份（问题 Q 个，单元格 N×Q）`、逐材料逐问题审查状态、引证核验计数 `ok/warn/fail/unverified`）及引证核验明细表。

#### Scenario: 上传 2 份材料后选技能发起 review_table 并回看详情页
- **GIVEN** 事项下已有 2 份文本抽取成功的材料与一个 `review_table` 技能
- **WHEN** `POST /workspace/{matter_id}/runs` 以 `kind=review_table`、3 个问题与 `skill_id` 发起运行，然后打开 `/workspace/{matter_id}`
- **THEN** 运行记录落库 1 条且 `result.rows` 为 2 行 × 3 格（每格 `status=ok`、结论与材料/问题逐一对应、引证核验 `ok`）；详情页返回 200 并展示 6 条问题/结论审查表与摘要（`读取材料：2 份（问题 3 个，单元格 6）`、`逐材料逐问题审查：全部完成`、`引证核验：共 1 条：ok 1 / warn 0 / fail 0 / unverified 0`）及引证核验表

### Requirement: 抽取文本为空的材料如实说明无文本可审查且不编造审查条目
当材料抽取文本为空（`text_status` 为 `empty` 或 `unavailable`、无抽取文本）时，`review_table` 运行 MUST NOT 调用模型编造结论；该材料每个问题单元格 MUST 落库 `status=unavailable`、`answer=null` 且 `error` 如实说明材料文本未抽取 / 不能审查该材料，运行 `citations` 为空且 `citation_summary` 各计数为 0；事项详情页 MUST 返回 200 并如实展示材料文本状态与不可审查说明，不出现编造审查条目。

#### Scenario: 对抽取文本为空的材料发起审查
- **GIVEN** 事项下有一份抽取文本为空的材料（空白文本文件，`text_status=empty`）
- **WHEN** 对其发起 `review_table` 运行并打开 `/workspace/{matter_id}`
- **THEN** 模型调用 0 次；运行记录落库且每个问题单元格 `status=unavailable`、`answer=null`、`error` 含「文本未抽取」与「不能审查该材料」；`citations=[]` 且 `citation_summary` 全 0；详情页 200 展示 `empty` 文本状态、`unavailable` 标记与说明，无编造审查条目

### Requirement: 故事场景判据以兄弟仓真实实现执行为证据
`scripts/test-law-workbench-matter-workspace.mjs` SHALL 通过 `scripts/law-workbench-matter-workspace-probe.py` 加载兄弟仓 `law-bench-internal` 的真实 `src/workspace/store.py` / `extract.py` / `run.py`、`packs/legal/web/workspace.py`（`src/web/routes/workspace.py` 兼容别名）与 `workspace_detail.html` 模板，以最小 FastAPI 应用 + 内存假 DB 经 TestClient 走真实 HTTP 路由执行两场景判据；兄弟仓或运行依赖缺失时 MUST 报红（非零退出），不得放绿或改用静态文案断言。

#### Scenario: 两条场景判据可复跑
- **WHEN** 运行 `node scripts/test-law-workbench-matter-workspace.mjs --story us-lw-matter-workspace --scenario acc-lw-matter-1` 与 `--scenario acc-lw-matter-2`
- **THEN** 两条命令均退出 0 并输出 `pass us-lw-matter-workspace.acc-lw-matter-N`；任一断言不成立或兄弟仓不可用时带具名 fail 非零退出