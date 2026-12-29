---
lane: fix
stories:
  - us-rbac-local-directory
---

# Change: agent-rbac-local-directory-evidence

## Why

`us-rbac-local-directory`（岗位声明本地目录读改权限，运行时强制执行）的实现与判据已在基线 `f5cf70fd8d` 落地（首轮实现见 `sprint-20261228-122956/pkt-018`，后续随 `agent-rbac-single-decision-point` 收编 `POST /api/rbac/dir-check` 落统一决策面）：

- `lib/rbac-directory.js`：`DIR_MODES` 把目录模式映射为动作（`ro → ["read"]`、`rw → ["read","update"]`，读≠写）；`dirPolicy()` 生成 `principal × fs:<dir>/*` 的目录声明；`evaluateDirAccess()` 以 `defaultEffect='deny'` 裁决（接受 `path` 或 `resource`，`fs:` 前缀规范化，透传 `context`），显式命中 deny 策略时保留原始理由，无命中带该 action 的策略时点名「覆盖路径但缺少该 action」的 allow 声明（`reason` 写「目录声明 <id> 仅允许 <actions>，不含 <action>（声明已收窄）」且 `policyId=<id>`）；`permissionSurfaceStatus()` 仅在观察到 ACP `session/request_permission`（`sawPermissionRequest === true`）时置 `enforced=true`，否则如实返回 `permissionSurface="none"`、`toolEnforced=false`、`dirEnforced=false`、`enforced=false`、`reason="工具/目录限制未生效（无权限请求面）"`；
- `lib/rbac-acp-gate.js`：`createAcpChatRbac` 每次实时读 `store.livePolicies()` → `evaluateDirAccess()` → `decisionRecord()` 落库并在 `authorize` 返回前 `await` `store.recordDecision()`（审计不丢），`channel` 由 `facet/acp-chat.js` 的 `#fsGate` 传 `acp-fs`；
- `facet/acp-chat.js`：ACP `fs/read_text_file` / `fs/write_text_file` 一律经 `#fsGate` 走目录闸，被拒写入不改文件；`resolveWorkspacePath` 对尚不存在的目标解析最近已存在祖先的真实路径，堵住 `b/to-a -> a` 符号链接逃逸；`snapshot().rbac` 带权限面生效状态与 `RBAC_SURFACE_UNENFORCED` 报警；
- `lib/rbac-surface-alarm.js`：`aggregateSurface()` 把无权限请求面的会话聚合为 `ok=false`、`unenforced>=1` 与同口径 `alarms[]`，`GET /api/rbac/surface` 同面输出；
- 判据已存在：`test/rbac-local-directory.test.mjs`（7 条真子进程 ACP + 真文件 IO 用例，含 A1/A2/A3、符号链接逃逸、慢审计落库、显式 deny/context、宿主接线契约）、`test/rbac-directory.test.mjs`（4 条目录裁决纯函数用例）与 `scripts/test-rbac-local-directory.mjs`（真 PostgreSQL 独立临时 schema + 真 Express loopback HTTP + 真 ACP 子进程的 A1/A2/A3 探针）。

但蓝图故事 `us-rbac-local-directory` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，三条验收场景没有声明到任何可判的 change 上，实时缺口扫描（`lib/goal-loop-scanner.js` 的 no-carrier 判定）因而持续把它列为 story gap，证据链无法闭合。

同时本轮复跑探针时发现一处真实回归：`POST /api/rbac/dir-check` 在 `agent-rbac-single-decision-point` 收编后也会落 `rbac_decisions`（`channel=dir-check`），`GET /api/rbac/decisions` 按 `at DESC, id DESC` 排序时 A1 的 `rows.find(...)` 会先取到更新的 `dir-check` 记录并误报 `deny 记录 principal/channel 不对`。本 change 让探针按 `channel` 分别取 ACP 运行时记录（`acp-fs`）与 `dir-check` 记录，并分别断言两者的 `policyId`/`reason` 同口径，不放松任何断言。

本 change 只补故事证据载体、修探针的记录选择与可复跑验收声明：不改已经生效的目录裁决/降级/权限面语义，不改故事正文与 `status: ready`，不把故事手改成 `verified`（由 Tide gate/verdict 按证据判定）。

## Stories

- `us-rbac-local-directory` — 作为 r-agent，岗位能读哪些目录、能改哪些目录要显式声明并在运行时被执行；越界写入得到明确拒绝，以便「只读岗位」不是 persona 里的一句话，而是跑起来真的写不进去（A1 读≠写、A2 降级/恢复、A3 无权限请求面如实标注未生效）。

## What Changes

- 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-local-directory` 故事上登记 `links.changes: [agent-rbac-local-directory-evidence]`（`status: ready` 保持不变），蓝图 `version: 60 → 61` 并追加 `history` v61。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 把蓝图三条验收场景 `A1`、`A2`、`A3` 绑定到自包含判据命令 `node --test test/rbac-local-directory.test.mjs test/rbac-directory.test.mjs`（真子进程 ACP + 真临时目录文件 IO + 纯函数裁决，不依赖外部数据库/服务，任何 gate 环境可执行）。
- 新增 `specs/agent-rbac-local-directory/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-local-directory/spec.md`，锁住 A1/A2/A3 的目录声明读/写分离、降级声明指向、无权限请求面读面口径、自包含判据与真 PostgreSQL 探针的复跑要求。
- `scripts/test-rbac-local-directory.mjs`：A1 决策记录断言按 `channel` 分别取 `acp-fs`（ACP 运行时）与 `dir-check`（统一裁决读面）记录，二者均断言 `policyId=role-a-ro` 与 `reason` 匹配「role-a-ro 仅允许 read，不含 update」，并把等待条件收紧为 `rows>=5` 且 ACP deny 记录在位（修复与 `agent-rbac-single-decision-point` 收编后的排序冲突）。
- 补全 `docs/tide/sprints/sprint-1798501511565/pkt-013-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）。
- 记录本轮真实验证结果：
  - `node --test test/rbac-local-directory.test.mjs test/rbac-directory.test.mjs` → `tests 11 / pass 11 / fail 0 / skipped 0`；
  - `node scripts/test-rbac-local-directory.mjs --all`（本机 PostgreSQL `127.0.0.1:5432/tide`，独立临时 schema，跑完 DROP）→ `us-rbac-local-directory A1 PASS readA=allow writeB=allow writeA=deny … file=unchanged rows=5`、`us-rbac-local-directory A2 PASS first=write:ok downgraded=deny (目录声明 role-b 仅允许 read，不含 update（声明已收窄）) restored=allow file=two`、`us-rbac-local-directory A3 PASS sawPermissionRequest=false enforced=false dirEnforced=false reason=工具/目录限制未生效（无权限请求面） alarm=RBAC_SURFACE_UNENFORCED` 与末行 `RBAC_LOCAL_DIRECTORY_ACCEPTANCE 3/3 passed`（退出码 0）。

## 判据口径

- A1：岗位声明 `role-a-ro`（/a，`ro` → actions `["read"]`）与 `role-b`（/b，`rw` → `["read","update"]`），团队层 `team-a-rw`/`team-b-rw`；真 ACP 子进程经 `AcpChatSession` → `#fsGate` → `createAcpChatRbac` → `evaluateDirAccess`：读 `a/note.txt` 得 `read:hello`，写 `b/out.txt` 得 `write:ok` 且文件落盘 `written`，写 `a/note.txt` 得 `err:RBAC denied …` 且文件仍 `hello`；统一决策面读回 `acp-fs` 读 allow、写 allow、写 deny 三条记录，deny 记录 `policyId=role-a-ro`、`principalId=clerk-bot`、`reason` 匹配「role-a-ro 仅允许 read，不含 update」；`POST /api/rbac/dir-check` 同口径 `read allowed=true` / `update allowed=false` 并落 `channel=dir-check` 的两条同口径记录。
- A2：`role-b` 由 `rw` 降为 `ro`（同 id upsert，`actions=["read"]`）后同一写 `b/second.txt` 被拒且不落盘，决策记录 `policyId=role-b`、`reason` 匹配「目录声明 role-b 仅允许 read，不含 update」；翻回 `rw`（`actions=["read","update"]`）后同一写恢复 `write:ok` 且文件落盘 `two`，决策记录 `decision=true`（负例对照）。
- A3：假 ACP 二进制从不发 `session/request_permission`：回合结束后 `snapshot().rbac` 为 `sawPermissionRequest=false`、`permissionSurface="none"`、`toolEnforced=false`、`dirEnforced=false`、`enforced=false`、`reason="工具/目录限制未生效（无权限请求面）"`、`alarm.code="RBAC_SURFACE_UNENFORCED"`；`GET /api/rbac/surface` 聚合 `ok=false`、`unenforced>=1`，会话行与 alarms 的 `reason` 同口径；纯函数口径 `sawPermissionRequest=true` 时 `enforced=true`/`dirEnforced=true`，`false` 时即便 `dirGated=true` 也不得声称已生效。
- 自包含判据：`node --test test/rbac-local-directory.test.mjs test/rbac-directory.test.mjs`（11 条：A1、A2、A3、有权限请求面、符号链接逃逸拒写、慢审计等待落库、显式 deny/context 透传、宿主接线契约 + 4 条目录裁决纯函数用例）。
- 真 PG 本机实测：`node scripts/test-rbac-local-directory.mjs --all` → `us-rbac-local-directory A1 PASS …`、`us-rbac-local-directory A2 PASS …`、`us-rbac-local-directory A3 PASS …`、`RBAC_LOCAL_DIRECTORY_ACCEPTANCE 3/3 passed`（2026-12-29，临时 schema 已 DROP）。缺 PG 配置时探针具名 `BLOCKED(needs-environment)` 且退出码 2（需本地 `FACET_PG_URI` 或 `TIDE_PG_*` 与 `express`/`pg` 依赖）。

## Non-goals

- 不改 `lib/rbac-directory.js`、`lib/rbac-acp-gate.js`、`facet/acp-chat.js`、`lib/rbac-surface-alarm.js`、`facet/rbac-routes.js` 的运行时裁决/落库/权限面语义；
- 不改 `product-blueprints/*.yaml` 中故事正文与 `status: ready`，不改历史归档 change；
- 不在本轮重发生产或跑集群端到端。

## Impact

- 文档/规格：`product-blueprints/agent-rbac.yaml`（links + version 61 + history v61）、`openspec/changes/agent-rbac-local-directory-evidence/*`、`openspec/specs/agent-rbac-local-directory/spec.md`、`docs/tide/sprints/sprint-1798501511565/pkt-013-change-summary/instance.json`。
- 测试：`scripts/test-rbac-local-directory.mjs`（A1 记录按 channel 取数并分别断言，修复排序误配）；复用 `test/rbac-local-directory.test.mjs`、`test/rbac-directory.test.mjs`（既有判据，不新增依赖、不改运行时实现）。