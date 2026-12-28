# Delta for agent-rbac-local-directory

## Purpose

补齐 agent-rbac 故事 `us-rbac-local-directory` 的验收证据载体：锁定「岗位声明本地目录读/改权限（ro=read、rw=read+update）、运行时在 ACP 会话 fs 请求上强制执行（默认拒绝、读≠写）、/b 由 rw 降 ro 后拒绝理由与 policyId 指向降级后的声明、翻回 rw 恢复放行、无权限请求面的 ACP 二进制读面如实呈现『工具/目录限制未生效（无权限请求面）』」的声明口径，并声明自包含判据与真 PostgreSQL 探针的复跑要求。

## ADDED Requirements

### Requirement: 目录声明读/写分离，目录裁决默认拒绝

`lib/rbac-directory.js` 的 `dirPolicy({principal, dir, mode})` SHALL 把 `ro` 映射为 `["read"]`、`rw` 映射为 `["read","update"]`（读≠写），资源为 `fs:<规范化目录>/*`；`evaluateDirAccess()` MUST 以默认拒绝（`defaultEffect='deny'`）裁决 `fs:<abs path>`，接受 `path` 或 `resource` 并透传 `context`。显式命中 deny 策略 MUST 保留「命中 deny 策略 <id>」原始理由；无命中带该 action 的策略时 MUST 点名覆盖该路径但缺少该 action 的 allow 声明，把 `reason` 写为「目录声明 <id> 仅允许 <actions>，不含 <action>（声明已收窄）」且 `policyId=<id>`。

#### Scenario: A2 /b 从 rw 降为 ro → 同写被拒且 reason 指向 role-b；翻回 rw 恢复放行
- **GIVEN** 岗位声明读 /a（`role-a-ro`, `mode=ro`）与读写 /b（`role-b`, `mode=rw`），团队层同向声明；/b 初始为 `rw` 且已成功写入 `b/first.txt`
- **WHEN** 把 `role-b` 由 `rw` 降为 `ro`（同 id upsert），执行同一写 `WRITE b/second.txt::two`，再把 `role-b` 翻回 `rw` 并重复该写
- **THEN** 降级后写被拒（`err:RBAC denied …`），`b/second.txt` 不落盘；决策记录 `action=update`、`decision=false`、`policyId=role-b`，`reason` 匹配「目录声明 role-b 仅允许 read，不含 update」；翻回 `rw` 后同一写恢复放行（`write:ok`，`b/second.txt` 落盘 `two`），决策记录 `decision=true`

### Requirement: ACP 会话 fs 请求经目录闸裁决、拒绝不改文件并留决策记录

`facet/acp-chat.js` 的 `#fsGate` MUST 把 ACP `fs/read_text_file` / `fs/write_text_file` 交给 `lib/rbac-acp-gate.js` 的 `createAcpChatRbac`（`evaluateDirAccess`）裁决；每条 allow/deny MUST 经 `decisionRecord()` 落 `rbac_decisions`（channel=`acp-fs`）并在 `authorize` 返回前 `await` 落盘。被拒写入 MUST NOT 改动文件；`resolveWorkspacePath` MUST 对不存在的目标解析最近已存在祖先的真实路径，符号链接逃逸（`b/to-a -> a`）MUST 仍按 /a 的只读声明判拒。

#### Scenario: A1 读 /a 放行、写 /b 放行；写 /a 被拒且文件不变并留下决策记录
- **GIVEN** 岗位声明读 /a（`role-a-ro`, `mode=ro`）、读写 /b（`role-b`, `mode=rw`），团队层同向声明（`team-a-rw` / `team-b-rw`）；工作区含真目录 /a（`note.txt` 内容 `hello`）与 /b，ACP 假二进制为真子进程，经真 `AcpChatSession` + 真 `createAcpChatRbac` 驱动
- **WHEN** 依次执行 `READ a/note.txt`、`WRITE b/out.txt::written`、`WRITE a/note.txt::hacked`
- **THEN** 读 /a 成功（`read:hello`）；写 /b 成功（`write:ok`，`b/out.txt` 真实落盘 `written`）；写 /a 被拒（`err:RBAC denied …`，`a/note.txt` 仍为 `hello`）并留下 `action=update`、`decision=false`、`policyId=role-a-ro`、`principalId=clerk-bot`、`channel=acp-fs` 的决策记录，`reason` 匹配「role-a-ro 仅允许 read，不含 update」（读≠写，负例自证）；读 /a 与写 /b 各有 allow 决策记录

### Requirement: 无权限请求面的 ACP 二进制读面如实呈现未生效

`permissionSurfaceStatus({harness, sawPermissionRequest, dirGated})` MUST 仅在 `sawPermissionRequest === true`（观察到 ACP `session/request_permission`）时置 `enforced=true`；为 `false` 时 MUST 返回 `permissionSurface="none"`、`toolEnforced=false`、`dirEnforced=false`、`enforced=false`、`reason="工具/目录限制未生效（无权限请求面）"`，即便 `dirGated=true` 也不得声称已生效。`AcpChatSession.snapshot().rbac` MUST 带该状态与 `RBAC_SURFACE_UNENFORCED` 报警码；`aggregateSurface()` 与 `GET /api/rbac/surface` MUST 聚合 `ok=false`、`unenforced>=1` 与同口径 `alarms[]`。

#### Scenario: A3 假 ACP 二进制从不发权限请求 → snapshot().rbac 与 /api/rbac/surface 如实标注未生效
- **GIVEN** 假 ACP 二进制从不发 `session/request_permission`（无裁决落点），岗位有上述目录声明
- **WHEN** 该会话跑过一回合（`READ a/note.txt`）后查看 `session.snapshot().rbac` 与 `GET /api/rbac/surface`
- **THEN** `sawPermissionRequest=false`、`permissionSurface="none"`、`toolEnforced=false`、`dirEnforced=false`、`enforced=false`、`reason="工具/目录限制未生效（无权限请求面）"`、`alarm.code="RBAC_SURFACE_UNENFORCED"`；surface 聚合 `ok=false`、`unenforced>=1`、该会话行与 alarms 中 `reason` 一致；纯函数口径下有请求面（`sawPermissionRequest=true`）才 `enforced=true` / `dirEnforced=true`

### Requirement: 自包含单测作为场景判据

`test/rbac-local-directory.test.mjs` SHALL 以 `node --test` 直接执行并覆盖 A1/A2/A3（真子进程 ACP 假二进制 + 真临时目录文件 IO + `createAcpChatRbac`；含符号链接逃逸拒写、慢审计等待落库、显式 deny 理由不被改写、context/resource 透传、facet 宿主接线走 `createAcpChatRbac` 的源码契约），`test/rbac-directory.test.mjs` 同命令一并执行；不依赖外部数据库/服务，作为 `acceptance.yaml` 三条 `command-succeeds` 声明的判据命令。

#### Scenario: 自包含判据命令通过
- **WHEN** 运行 `node --test test/rbac-local-directory.test.mjs test/rbac-directory.test.mjs`
- **THEN** `tests 11 / pass 11 / fail 0 / skipped 0`（7 + 4），任一断言不成立时非零退出

### Requirement: 真 PostgreSQL 探针可复跑并在缺配置时报红

`scripts/test-rbac-local-directory.mjs` SHALL 支持 `--story us-rbac-local-directory --scenario A1|A2|A3` 与 `--all`：在真 PostgreSQL 独立临时 schema（跑完 DROP）上起真 `createRbacStore` + `registerRbacRoutes` + 真 Express loopback + 真 ACP 子进程执行 A1/A2/A3，策略经 `POST /api/rbac/policies` 落库、判定从 `GET /api/rbac/decisions` 读回（A1 按 channel 分别校验 `acp-fs` 与 `dir-check` 记录）；缺 PG 配置 MUST 具名 `BLOCKED(needs-environment)` 且退出码 2，断言失败 MUST 具名 `FAIL` 且退出码 1。

#### Scenario: 真 PG 探针输出 PASS A1/A2/A3
- **GIVEN** 本机 PostgreSQL（`FACET_PG_URI` 或 `TIDE_PG_*`）与 `express`/`pg` 依赖可用
- **WHEN** 运行 `node scripts/test-rbac-local-directory.mjs --all`
- **THEN** 输出 `us-rbac-local-directory A1 PASS … file=unchanged rows=5`、`us-rbac-local-directory A2 PASS first=write:ok downgraded=deny (目录声明 role-b 仅允许 read，不含 update（声明已收窄）) restored=allow file=two`、`us-rbac-local-directory A3 PASS sawPermissionRequest=false enforced=false dirEnforced=false reason=工具/目录限制未生效（无权限请求面） alarm=RBAC_SURFACE_UNENFORCED` 与末行 `RBAC_LOCAL_DIRECTORY_ACCEPTANCE 3/3 passed`，退出码 0；缺少 PG 配置时带具名 `BLOCKED(needs-environment)` 非零退出