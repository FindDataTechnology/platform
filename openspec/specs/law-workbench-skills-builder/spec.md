# law-workbench-skills-builder Specification

## Purpose
锁定 `us-lw-skills-builder`（Skills 模板安装与编辑）的故事证据口径：实现在兄弟仓 `law-bench-internal`（`src/workspace/packs.py` 的 6 个技能模板与 `install_skill_template`、`src/workspace/store.py` 的 skills 读写、`packs/legal/web/workspace.py` 的 `/skills` 页面与 `/skills/from-template`、`/skills/{id}/edit` 路由、`skills.html` 模板），本仓以 `scripts/test-law-workbench-skills-builder.mjs` + `scripts/law-workbench-skills-builder-probe.py` 真跑该实现取证，并登记 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## Requirements

### Requirement: 6 个技能模板可列出且口径完整
`law-bench-internal` 的 `/skills` 页面与 `GET /api/workspace/skill-templates` SHALL 列出 6 个技能模板，key 依次为 `contract_risk`、`liquidated_damages`、`labor_contract`、`privacy_compliance`、`loan_review`、`evidence_check`，名称依次为「合同风险审查」「违约金条款审查」「劳动合同审查」「个人信息合规审查」「借贷合同审查」「证据与引证核查」，每个模板 MUST 带 `kind=review_table`、非空 `description` 与非空 `prompt`；`/skills` 页面 MUST 逐项渲染模板名、`template_key` 隐藏字段与 `POST /skills/from-template` 启用表单。

#### Scenario: 访问 /skills 或 GET /api/workspace/skill-templates
- **GIVEN** 已登录并具备 `content:read` 权限
- **WHEN** 访问 `/skills` 与 `GET /api/workspace/skill-templates`
- **THEN** 页面与 API 均返回 200：`/skills` 展示「技能模板库（6 个，一键启用）」及 6 个模板的启用表单；API 返回 6 个模板（key 顺序与名称如上，各带 kind/description/prompt）

### Requirement: 模板安装幂等且不产生重名技能
`POST /skills/from-template`（表单字段 `template_key`）SHALL 为当前用户安装该模板对应的技能（`owner=当前用户`、`shared=false`，`name` / `description` / `kind` / `prompt` 与模板定义一致，id 形如 `sk_<16位hex>`）；首次安装某模板 MUST 以 303 跳转 `/skills?installed=1&skipped=0` 并落库 1 条技能；重复安装同一模板 MUST 幂等跳过（303 `/skills?installed=0&skipped=1`），不新增或替换技能记录、不产生重名技能；未知模板 MUST 303 跳转 `/skills?err=template` 且不落库。安装后的 `/skills` 页面 SHALL 展示已启用提示与已安装技能。

#### Scenario: POST /skills/from-template 安装同一模板两次
- **GIVEN** `/skills` 与 `GET /api/workspace/skill-templates` 可列出 6 个模板
- **WHEN** `POST /skills/from-template`（`template_key=contract_risk`）连续执行两次，再以未知模板 `no_such_template` 调用一次
- **THEN** 首次返回 303 跳 `/skills?installed=1&skipped=0` 且落库 1 条「合同风险审查」（字段与模板一致、`shared=false`、`owner=alice`）；第二次返回 303 跳 `/skills?installed=0&skipped=1`，库中仍只有这 1 条且技能 id 保持不变、无重名；`/skills?installed=1&skipped=0` 返回 200 并展示「已启用 1 个技能（跳过已存在 0 个）」与已安装技能；未知模板返回 303 跳 `/skills?err=template` 且不落库

### Requirement: owner 编辑技能持久化，非 owner 被拒绝且不修改
`POST /skills/{id}/edit` SHALL 仅允许技能 owner 修改 `name` / `description` / `kind` / `prompt` / `shared`：owner 调用 MUST 以 303 跳转 `/skills?updated=1`，修改 MUST 持久化并经 `GET /api/workspace/skills` 与 `/skills?updated=1` 页面回读一致；非 owner 调用同一路由 MUST 以 303 跳转 `/skills?err=forbidden`，且技能记录 MUST NOT 被修改。

#### Scenario: owner 与非 owner 调 POST /skills/{id}/edit
- **GIVEN** alice 名下已存在一个技能（经 `POST /skills` 创建）
- **WHEN** owner（alice）调 `POST /skills/{id}/edit` 修改名称/说明/类型/prompt/shared，随后非 owner（bob）调同一路由
- **THEN** owner 收到 303 跳 `/skills?updated=1`，库中技能 id 不变且名称/说明/类型/prompt/shared 更新为新值，`GET /api/workspace/skills` 与 `/skills?updated=1` 页面回读一致（展示「已保存修改。」与更新后内容）；bob 收到 303 跳 `/skills?err=forbidden`，技能记录与 owner 编辑后完全一致（未被修改）

### Requirement: 故事场景判据以兄弟仓真实实现执行为证据
`scripts/test-law-workbench-skills-builder.mjs` SHALL 通过 `scripts/law-workbench-skills-builder-probe.py` 加载兄弟仓 `law-bench-internal` 的真实 `packs.py` / `store.py` / `routes/workspace.py`（兼容别名到 `packs/legal/web/workspace.py`）与 `skills.html` 模板，以最小 FastAPI 应用 + 内存假 DB 经 TestClient 走真实 HTTP 路由执行两场景判据；兄弟仓或运行依赖缺失时 MUST 报红（非零退出），不得放绿或改用静态文案断言。

#### Scenario: 两条场景判据可复跑
- **WHEN** 运行 `node scripts/test-law-workbench-skills-builder.mjs --story us-lw-skills-builder --scenario acc-lw-skill-1` 与 `--scenario acc-lw-skill-2`
- **THEN** 两条命令均退出 0 并输出 `pass us-lw-skills-builder.acc-lw-skill-N`；任一断言不成立或兄弟仓不可用时带具名 fail 非零退出
