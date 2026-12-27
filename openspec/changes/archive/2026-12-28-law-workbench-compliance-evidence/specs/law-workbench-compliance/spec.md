# Delta for law-workbench-compliance

## Purpose

锁定 `us-lw-compliance-selfcheck` 故事的两条可执行证据判据：`law-bench-internal` 的 `/compliance` 页面与 `GET /api/workspace/compliance` 按 6 个合规模块列出带法条依据的自查清单且 `labor` 6 项逐项渲染（acc-lw-comp-1）；一键建 `cause=合规自查·劳动用工` 事项并预置含模块全部自查项的自查技能（acc-lw-comp-2）。

## ADDED Requirements

### Requirement: 合规自查按 6 个模块展示清单且 labor 含 6 项带法条依据的自查项
`law-bench-internal` 的 `/compliance` 页面与 `GET /api/workspace/compliance` SHALL 列出 6 个合规模块，key 依次为 `labor`、`data`、`contract`、`anticorruption`、`ip`、`advertising`，每个模块 MUST 带 `name`、`description` 与非空 `items`（每项含 `title` / `requirement` / `basis`）；`GET /compliance/{key}` SHALL 返回 200 并逐项渲染该模块清单，未知模块 MUST 返回 404。`labor`（劳动用工）模块 MUST 含 6 项自查项，且每项 `basis` 为带《法规名》与条号的法定依据。

#### Scenario: 打开 /compliance 与 /compliance/labor
- **GIVEN** 已登录并具备 `content:read` 权限
- **WHEN** 访问 `/compliance`、`GET /api/workspace/compliance` 与 `/compliance/labor`
- **THEN** 页面与 API 均返回 200 并列出 6 个模块（key 依次 labor/data/contract/anticorruption/ip/advertising），每个模块带名称/说明/自查项；`/compliance/labor` 逐项渲染 6 项自查项的标题、要求与法条依据（`basis` 含《…》第X条），未知模块 `/compliance/nope` 返回 404

### Requirement: 一键建合规自查事项并预置含模块清单的自查技能
`POST /api/workspace/compliance/{module_key}/matters` SHALL 为当前用户创建 `cause=合规自查·{模块名}` 的事项，并预置名为 `合规自查·{模块名}`、`kind=review_table` 的个人技能，其 `prompt` MUST 包含该模块全部自查项（逐项标题、要求与法条依据）；未知模块 MUST 返回 404 且不落库。表单入口 `POST /compliance/{module_key}/matters` SHALL 以 303 跳转到 `/workspace/{matter_id}?skill={skill_id}#run`。

#### Scenario: POST /api/workspace/compliance/labor/matters
- **GIVEN** 模块 `labor` 可见（页面 200 且 API 列表含 labor 6 项）
- **WHEN** POST `/api/workspace/compliance/labor/matters`（以及表单入口 `POST /compliance/labor/matters`）
- **THEN** 返回 200 并创建 `cause="合规自查·劳动用工"` 的事项，同时预置技能「合规自查·劳动用工」（`kind=review_table`、owner 为当前用户、prompt 含 labor 模块 6 项清单及其法条依据）；事项与技能均按真实 store SQL 形状落库；未知模块返回 404 且不落库

### Requirement: 故事场景判据以兄弟仓真实实现执行为证据
`scripts/test-law-workbench-compliance.mjs` SHALL 通过 `scripts/law-workbench-compliance-probe.py` 加载兄弟仓 `law-bench-internal` 的真实 `packs.py` 与 `routes/workspace.py`，以最小 FastAPI 应用 + 内存假 DB 经 TestClient 走真实 HTTP 路由执行两场景判据；兄弟仓或运行依赖缺失时 MUST 报红（非零退出），不得放绿或改用静态文案断言。

#### Scenario: 两条场景判据可复跑
- **WHEN** 运行 `node scripts/test-law-workbench-compliance.mjs --story us-lw-compliance-selfcheck --scenario acc-lw-comp-1` 与 `--scenario acc-lw-comp-2`
- **THEN** 两条命令均退出 0 并输出 `pass us-lw-compliance-selfcheck.acc-lw-comp-N`；任一断言不成立或兄弟仓不可用时带具名 fail 非零退出