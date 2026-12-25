# facet-work-fleet delta — project routing & mobile control plane

## ADDED Requirements

### Requirement: 项目维度路由（requires.project / requires.node）与 pack 无关

`normalizeRequires` MUST 接受可选的 `requires.project` 与 `requires.node`（非空字符串；空串或非字符串 MUST fail `INVALID_CARD`）。`dispatch()` MUST 在能力过滤同一处把任务与节点声明比对：`requires.project` 只落到心跳声明了该 project 的节点，`requires.node` 只落到该 node id；不匹配的节点 MUST 跳过该任务（不结算、不记 no_executor）。节点项目的声明格式非法 MUST fail closed（`INVALID_PROJECTS`）。路由代码 MUST NOT 出现按 pack 名或 tide 名写的分支。

#### Scenario: 只有承载项目的节点领取

- **WHEN** 共享账本里有 `requires.project="fd-wire"` 的任务，节点 A 声明 `projects={facet:...}`、节点 B 声明 `projects={"fd-wire":...}`，两节点同时 tick
- **THEN** 只有 B 领取并结算（`lastHolder` 记为 B），A 跳过且 `triggers` 为空

#### Scenario: 显式钉住节点即使两台都承载同一项目

- **WHEN** 节点 A 与节点 B 都声明承载 `facet`，任务为 `requires={project:"facet", node:"node-b"}`
- **THEN** 只有 `node-b` 领取执行；`node-a` 跳过

#### Scenario: 无节点承载的项目返回具名错误

- **WHEN** 经手机控制面为没有任何在线节点声明承载的 project 派任务
- **THEN** 返回 409 且 `code="project_unhosted"`，不静默改派本机、不创建任务

### Requirement: 节点心跳声明 projects 与 harness，按项目 cwd 开 harness 会话

`facet work up --node <id>` 的手写心跳 MUST 带该节点的 `projects`（project id 列表）与 `harness` 名（取 `FACET_WORK_ACP_SPEC` 或 `--harness`）；`nodes()` 读面旧记录 MUST 默认 `projects: []` 并带 `harness`。节点领取 `requires.project` 任务后，开 harness 会话 MUST 用该节点为该 project 声明的目录作为 `cliCwd`（未声明目录时回退 `--cwd`）。结算清掉 `leaseHolder` 时 MUST 保留 `lastHolder`，使终态任务仍能读出执行机器。

#### Scenario: 按项目目录执行

- **WHEN** 节点声明 `projects={facet:"C:\\facet\\ws\\facet"}` 并领取一条 `requires.project="facet"` 的 harness 任务
- **THEN** `openSession` 收到的 `cliCwd` 是项目映射目录；任务结算为 committed 后 `task.lastHolder` 为该节点 id、`task.leaseHolder` 为空

#### Scenario: 旧心跳记录兼容

- **WHEN** 读面读到不含 `projects` 字段的旧节点行
- **THEN** 该节点 `projects` 返回 `[]` 且不承载任何项目卡（不会因缺字段被误判为可跑项目卡）

### Requirement: 手机控制面 API 与 /mobile-work.html 页面

facet host MUST 注册 `/api/facet/mobile/machines`、`/projects`、`/work`（GET 列表 / POST 派单）、`/work/:taskId`（GET 详情 / POST cancel），全部走 facet `resolveUser` 鉴权（未登录 401）。POST `/work` MUST 只接受 `project` / `node` / `prompt` 等字段并对未知 harness、harness 不匹配、指定节点离线分别返回 400 `harness_unknown` / 400 `harness_mismatch` / 409 `project_node_offline`；未知任务 404 `NO_TASK`、终态取消 409 `TERMINAL_STATE`、缺 prompt 400 `INVALID_PROMPT`。`/mobile-work.html` MUST 在 390×844 手机视口下无横向溢出，按项目派任务后轮询详情到终态并显示执行机器与模型输出，终态隐藏取消按钮，空字段不渲染成 `null`。

#### Scenario: 手机上按项目派一单到真机

- **WHEN** 在 390×844 真 Chrome 打开 `/mobile-work.html`，对承载在 win-chengsi 的 `fd-wire` 项目点「发任务」并提交
- **THEN** 详情轮询到「已完成」，显示执行机器 `win-chengsi`、harness `marvis-cdp` 与模型输出令牌；关闭详情后最近任务列表出现该单；无 pageerror、无横向溢出

#### Scenario: 未登录不可读控制面

- **WHEN** 未认证请求 GET `/api/facet/mobile/machines`
- **THEN** 返回 401（`loginUrl`），不泄露机器、项目或任务数据
