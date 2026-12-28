# law-workbench-industry-packs Specification

## Purpose
锁定 `us-lw-industry-packs`（垂直行业包一键安装并建事项）故事的验收场景判据：`law-bench-internal` 的 `/packs` 页面与 `GET /api/workspace/packs` 按 key 顺序列出 6 个垂直行业包（construction/ecommerce/education/medical/hr/finance）且技能口径完整（acc-lw-indpack-1）；行业包安装幂等不重复建同名技能，一键建事项沿用行业案由并预置对应行业专属技能（acc-lw-indpack-2）；两条判据由 `scripts/test-law-workbench-industry-packs.mjs` 经探针真实加载兄弟仓 `src/workspace/packs.py` 与 `src/web/routes/workspace.py` 执行，兄弟仓或运行依赖缺失时具名报红。

## Requirements

### Requirement: 6 个垂直行业包可列出且技能口径完整
`law-bench-internal` 的 `/packs` 页面与 `GET /api/workspace/packs` SHALL 列出 6 个垂直行业包，key 依次为 `construction`、`ecommerce`、`education`、`medical`、`hr`、`finance`，每个包 MUST 带 `name`、`description`、非空 `causes`、非空 `questions` 与不少于 2 个行业专属 `skills`（每项含 `name` / `kind` / `description` / `prompt`）；`GET /packs/{key}` SHALL 返回 200 并展示该行业的案由、默认审查问题与全部专属技能（名称/类型/说明/审阅要求），未知行业包 MUST 返回 404。

#### Scenario: 打开 /packs 与 /api/workspace/packs
- **GIVEN** 已登录并具备 `content:read` 权限
- **WHEN** 访问 `/packs`、`GET /api/workspace/packs` 与 `/packs/construction`
- **THEN** 页面与 API 均返回 200 并列出 6 个行业包（key 依次 construction/ecommerce/education/medical/hr/finance），每个包带名称/说明/案由/审查问题/行业技能；`/packs/construction` 返回 200 并逐项渲染「建筑工程施工」的 3 个专属技能；未知行业包 `/packs/nope` 返回 404

### Requirement: 行业包安装幂等且不重复建同名技能
`POST /api/workspace/packs/{pack_key}/install` SHALL 为当前用户安装该行业包的全部技能（`owner=当前用户`、`shared=false`，`name` / `description` / `kind` / `prompt` 与行业包定义一致）；首次安装 `construction` MUST 返回 `installed` 3 条、`skipped` 0 条；再次安装同一包 MUST 幂等返回 `installed` 0 条、`skipped` 3 条且不新增或替换同名技能；未知行业包 MUST 返回 404 且不落库。表单入口 `POST /packs/{pack_key}/install` SHALL 以 303 跳转到 `/skills?installed={n}&skipped={k}`。

#### Scenario: POST /api/workspace/packs/construction/install 两次
- **GIVEN** `/packs` 或 `GET /api/workspace/packs` 可列出行业包清单
- **WHEN** POST `/api/workspace/packs/construction/install` 两次
- **THEN** 首次返回 200 且 `installed` 3 条 / `skipped` 0 条，3 个技能按行业包定义落库（`施工合同审查`、`工程价款结算审查`、`工期索赔研究`）；第二次返回 200 且 `installed` 0 条 / `skipped` 3 条（列出这 3 个技能名），库中仍只有 3 条且技能 id 保持不变、无同名重复；未知包 `/api/workspace/packs/nope/install` 返回 404 且不落库

### Requirement: 行业包一键建事项并预置对应行业技能
安装行业包后，`POST /api/workspace/packs/{pack_key}/matters` SHALL 为当前用户创建 `cause` 为该行业包首个案由的事项；`construction` 默认标题 MUST 为「建筑工程施工·新事项」、`cause="建设工程施工合同纠纷"`、`owner=当前用户`，且该行业包的 3 个专属技能 MUST 已预置在该用户名下 Skills 中；未知行业包 MUST 返回 404 且不落库。表单入口 `POST /packs/{pack_key}/matters` SHALL 沿用提交标题并以 303 跳转到 `/workspace/{matter_id}`。

#### Scenario: POST /api/workspace/packs/construction/matters 并打开 /packs/construction
- **GIVEN** 行业包 `construction` 可见（列表 API 含之且 `/packs/construction` 返回 200）
- **WHEN** 安装 construction 行业包并 POST `/api/workspace/packs/construction/matters`，再打开 `/packs/construction`
- **THEN** 返回 200 并创建 `title="建筑工程施工·新事项"`、`cause="建设工程施工合同纠纷"`、`owner=alice` 的事项并按真实 store SQL 形状落库；`construction` 的 3 个专属技能已预置在 alice 名下且与行业包定义一致（无同名重复）；`/packs/construction` 返回 200 且逐项渲染 3 个行业专属技能；未知包返回 404 不落库；表单入口 `POST /packs/construction/matters` 返回 303 跳 `/workspace/{matter_id}` 并沿用提交标题

### Requirement: 故事场景判据以兄弟仓真实实现执行为证据
`scripts/test-law-workbench-industry-packs.mjs` SHALL 通过 `scripts/law-workbench-industry-packs-probe.py` 加载兄弟仓 `law-bench-internal` 的真实 `packs.py` 与 `routes/workspace.py`，以最小 FastAPI 应用 + 内存假 DB 经 TestClient 走真实 HTTP 路由执行两场景判据；兄弟仓或运行依赖缺失时 MUST 报红（非零退出），不得放绿或改用静态文案断言。

#### Scenario: 两条场景判据可复跑
- **WHEN** 运行 `node scripts/test-law-workbench-industry-packs.mjs --story us-lw-industry-packs --scenario acc-lw-indpack-1` 与 `--scenario acc-lw-indpack-2`
- **THEN** 两条命令均退出 0 并输出 `pass us-lw-industry-packs.acc-lw-indpack-N`；任一断言不成立或兄弟仓不可用时带具名 fail 非零退出
