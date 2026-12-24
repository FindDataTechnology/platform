# agent-rbac-decision-point — Tasks

## 1. 地基（本轮已交付）

- [x] 1.1 统一裁决点 `lib/rbac-decision.js`：主体 × 动作 × 资源 → allow/deny，同 schema 决策记录。
  > 判据：deny 优先压 allow；未知 action fail-closed；缺入参走默认档不抛；撤销（revokedAt）后不命中。
  > 验证：`node --test test/rbac-decision.test.mjs` → 11/11 pass（含 matchResource 三档、validatePolicy 具名拒收、team/owner 归集、影子档语义、decisionRecord 字段齐）。
  > 不缓存策略是「撤销即时生效」的实现前提，写在文件头注释里，不做进程内 memo。

- [x] 1.2 策略/决策 PG 面 `facet/rbac-routes.js`：表 `rbac_policies`（软删）/`rbac_decisions`，四读一写一撤一预演。
  > 判据：保存面复用同一 `validatePolicy`；非法策略 400 带 errors[]；撤销是软删（revokedAt）不物理删行。
  > 验证：`POST /api/rbac/policies` 传 `actions:["purge"]` → 400 `未知 action：purge（可选 read/create/update/delete/call）`。
  > 存储层 `createRbacStore({query})` 注入 query，单测不碰真库（与 lib/dispatch-policy 同一条纪律）。

- [x] 1.3 `/api` 写方法闸 `rbacMiddleware`：POST→create、PUT/PATCH→update、DELETE→delete，排除 `/api/rbac/*`。
  > 判据：默认档 allow 不炸既有链路；`mode=shadow` 记 deny 但放行；`mode=enforce` 才 403；策略读面 800ms 超时熔断 30s 且原因写进 reason。
  > 验证：真服务 3155 上 `POST /api/mypacks` 基线 501 → 建 enforce deny → 403 `RBAC_DENIED`（拦在 501 之前）→ 撤销 → 恢复 501。

- [x] 1.4 可见面 `#/rbac`（`facet/web/src/RbacView.tsx` + App.tsx 路由 + 五语言 `facetShell.entries.rbac`）。
  > 判据：活策略/强制档/影子档计数、新建表单、策略表（切档/撤销）、决策记录（按主体过滤）、顶部常显「当前默认档：放行」。
  > 验证：`node scripts/check-locales.js` → all 7 locale bundles OK；`npm --prefix facet/web run build` → exit 0。

- [x] 1.5 现场实测（运行中的 facet 3155，真 PG `127.0.0.1:5432/tide`）。
  > 验证：`POST /api/rbac/policies` 201 → `POST /api/mypacks` 403 → `GET /api/rbac/decisions?principal=owner%40local` 返回 3 条（含 verdict=deny 与 default-allow）→ `DELETE` 200 → `POST /api/mypacks` 501。

- [x] 1.6 蓝图补 `us-rbac-api-projection`（version 1→2，七故事变八故事）+ 校验通过。
  > 验证：`node scripts/check-product-blueprint.mjs product-blueprints/agent-rbac.yaml` → `OK — 8 story(ies), version 2`。

## 2. 可见面真浏览器实测（2026-12-24 第三轮，运行中 3155 + 系统 Chrome headless）

- [x] 2.1 页面在真浏览器里点通（运行中 facet 3155，local posture `owner@local` 免登录；单页 headless Chrome，不做全量浏览器套件）。
  > 取证脚本：`openspec/changes/agent-rbac-decision-point/notes/browser-check-rbac.mjs`（Playwright 起系统 Chrome，不 mock；自造数据并撤销，跑完活策略 0 条）。
  > 验证：`node openspec/changes/agent-rbac-decision-point/notes/browser-check-rbac.mjs` → `BROWSER_CHECK_OK`（17 条 PASS）：`#/rbac` 深链渲染 h1「权限与决策」、顶部 tab「权限与决策」可见且 `aria-current=page`、顶部常显「当前默认档：放行」、表单建 enforce deny `/api/mypacks` 后策略表出现新行且后端 `GET /api/rbac/policies` 确认落库、档位按钮 enforce↔shadow 切换生效、投影面板（3.6）渲染 Agent/人类双视图与 `MCP 工具数：0`、决策记录按主体过滤输入在位、点「撤销」后活策略行消失且 `?includeRevoked=1` 可见 `revokedAt`（软删）、`pageerror=0`；截图 `/tmp/rbac-browser-check.png`。

## 3. 后续切片（2026-12-24 第二轮，全部落地并实测）

- [x] 3.1 岗位继承与「只许收窄」：团队策略 → 岗位策略，岗位只减不增；超范围保存具名拒收（`us-rbac-role-inheritance`）。
  > 实现：`lib/rbac-decision.js`（`principal.kind=role` 覆盖；`evaluate` 见岗位声明即按允许清单判，声明删光回到团队继承）+ `lib/rbac-roles.js`（`validateRoleDeclaration` 保存期对拍「声明 ⊆ 团队授权」，越界条目逐条点名；`roleScopeReport`）。
  > 验证：`node --test test/rbac-role-inheritance.test.mjs` 3/3；运行中 3155：岗位声明超范围 `POST /api/rbac/policies` → 400 `ROLE_OUT_OF_TEAM_SCOPE` + `violations:[{action:"call",resource:"tool:e2e-z"}]`；声明只含 B 时 `POST /api/rbac/check` 对 A → `verdict=deny`（岗位声明收窄）、对 B → allow；撤销岗位声明后对 A → `verdict=allow`。

- [x] 3.2 packs 与既有四层闸取交集：pack `allowTools`/persona 声明 ∩ 团队授权 ∩ 岗位声明 ∩ 装包组门，不放大（`us-rbac-pack-layering`）。
  > 实现：`lib/rbac-toolface.js`：`effectiveToolFace` 各层求交（交集为空诚实地返回 `[]`，不是「不限制」）、`requiredGroupsGate`（装包组门保持独立）、`evaluateToolCall`（组门 → 工具面 → 统一裁决 call `tool:server.leaf`）。新增只读端 `POST /api/rbac/toolface`。
  > 验证：`node --test test/rbac-pack-layering.test.mjs` 3/3；运行中 3155：persona/pack 给 [legal.search, legal.draft]、团队给 `tool:legal.*`、岗位只声明 legal.search → `face.tools=["legal.search"]`；本人不在 legal 组 + pack `requiredGroups:["legal"]` → `call.stage="install-group"` 被拦。

- [x] 3.3 目录读改运行时强制：文件读写进裁决（默认拒绝、读≠写、降级即拒），且 ACP 无权限请求面时如实呈现「未生效」（`us-rbac-local-directory`）。
  > 实现：`lib/rbac-directory.js`（`dirPolicy` ro→[read]/rw→[read,update]、`evaluateDirAccess` 默认拒绝且降级时 reason+policyId 指向缺动作的那条声明、`permissionSurfaceStatus`）；`facet/acp-chat.js` 的 `fs/read_text_file`/`fs/write_text_file` 进 `#fsGate`（拒时回 JSON-RPC 错误 `RBAC denied: ...` 不再读写文件），`session/request_permission` 计数并可选走 `decidePermission`，`snapshot().rbac` 如实给 `enforced:false, reason:"工具/目录限制未生效（无权限请求面）"`；`facet/index.js` 用同一个 `rbacStore` 组 `acpChatRbac` 注入 `registerAcpChatRoutes`；读面端点 `POST /api/rbac/dir-check`。
  > 验证：`node --test test/rbac-directory.test.mjs` 4/4（真子进程假 ACP agent：读 a 成功、写 b 成功、写 a 被拒且文件未变并留决策记录；/b 降 ro 后写被拒 reason=`目录声明 role-b 仅允许 read，不含 update`、翻回 rw 恢复；从不发权限请求的二进制 → `snapshot().rbac.enforced=false` 且 reason 为「工具/目录限制未生效（无权限请求面）」；收到 request_permission 时 enforced=true）。`node --test facet/acp-chat.test.mjs` 6/6 回归绿。运行中 3155 `POST /api/rbac/dir-check` 读放行/写被拒。
  > 边界：`facet/index.js` 里 ACP 会话主体由 env `FACET_ACP_AGENT_ID/FACET_ACP_ROLE_ID/FACET_ACP_TEAM_ID` 指定（默认 agent `acp-chat`，未配岗位时默认拒绝目录访问）；`tools:` 级权限仍取决于 harness 是否发 `session/request_permission`，不发时读面明示未生效。

- [x] 3.4 传统业务 API 动作级接入：403 跨系统可记，不只是进程内（`us-rbac-business-api`）。
  > 实现：`lib/rbac-business-api.js`（`decideBusinessAction` 资源 `api:<service>/<action>`；`businessApiGate` express 中间件；`createFacetAuthzClient` 跨进程客户端）；`facet/rbac-routes.js` 新增 `POST /api/rbac/authorize`（默认 `defaultEffect=deny` fail-closed，裁决与留痕都在 facet 单一裁决点，写 `rbac_decisions` 带 channel）。
  > 验证：`node --test test/rbac-business-api.test.mjs` 3/3（只读凭据 query_balance 200 返回余额并记 allow；post_journal 403 且账簿 JSON 深比较不变、deny 记录可按 principal 查到；无主体 401 不进 handler；客户端 POST `/api/rbac/authorize` 带 `defaultEffect:"deny"`）；运行中 3155：`POST /api/rbac/authorize` 读 allow / 写 deny，`GET /api/rbac/decisions?principal=e2e-ro-bot` 两条都在（channel=`business-api:erp-ledger`）。

- [x] 3.5 AI 生成 CRUD 内嵌裁决：生成的资源与动作默认接入统一裁决，无独立角色表（`us-rbac-crud-generation`）。
  > 实现：`lib/rbac-crud-gen.js`：`normalizeCrudSpec` 具名拒收；`generateCrudRouterSource(spec)` 产出 ESM 路由（资源 `crud:<name>`、归属字段强制写当前主体、每个动作经 `decide()` 唯一出口调 `evaluate(..., defaultEffect:"deny")`，归属不符回 `RBAC_OWNER_DENIED`，`onDecision` 旁路记录）。
  > 验证：`node --test test/rbac-crud-gen.test.mjs` 2/2（真 express + 真生成文件：alice 创建/读/改/删自己的行通过且 owner 被强制写 alice；bob 读/改 alice 的行 403 `RBAC_OWNER_DENIED`、列表看不到他人行；agent 未获写授权 POST 403 `RBAC_DENIED` 行数不变、读 200；决策日志按 `crud:invoice` 过滤出 create deny/update allow/delete allow；源码 grep 无 roleTable/role_permissions/CREATE TABLE）。

- [x] 3.6 双视图投影：同一策略渲染 Human 视图与 Agent 能力视图（资源 × 动作 + schema），MCP 工具由投影生成（`us-rbac-api-projection`）。
  > 实现：`lib/rbac-resource-catalog.js`（资源 × 动作 × schema 单一事实来源，含真实 `/api/mypacks`、`/api/rbac/policies`、ledger 工具、`fs:/srv/data/*`、ERP 业务动作）+ `lib/rbac-projection.js`（`projectHuman` 全资源标 allowed；`projectAgent` 只回允许的 R×A 带 schema；`mcpToolsForPrincipal` 由 Agent 视图派生、name/inputSchema 来自资源动作定义、`serverName` 只作 `x-mcp-server` 标签；默认 `defaultEffect=deny`）。端点：`GET /api/rbac/views`、`GET /api/rbac/mcp-tools`、`GET /api/rbac/catalog`。可见面：`RbacView.tsx` 新增「视图投影」面板（Agent 视图 vs 人类视图 + MCP 工具数）与岗位主体/团队 id 输入。
  > 验证：`node --test test/rbac-projection.test.mjs` 3/3；运行中 3155：`GET /api/rbac/views?principal=agent:e2e-ro-bot&teamId=e2e-tenant&view=agent` 只含 query_balance(read) 与 ledger 工具，不含 post_journal/rbac policies；human 视图全资源且 post_journal 全 allowed=false；`GET /api/rbac/mcp-tools` 得 `erp_query_balance` 且 `inputSchema` 等于 catalog schema，换 `server=other-server` 仅 `x-mcp-server` 变；撤掉工具授权后下一次请求视图即少掉它。前端在运行态副本构建 exit 0，dist 资产 `index-DcD3JnTj.js` 已含「视图投影」并被 3155 提供（真浏览器点击仍属 2.1）。

- [x] 3.7（补）`facet/index.js` RBAC 接线修回主干：改用 `facetPgUrl() || TIDE_PG_*` 拼 URL + `new pg.Pool`（原先 `pgQuery` 默认 30432 旧台账库，在本机 3155 会连错库）。
  > 验证：补丁写入 `paas-tide-rbac-wt/facet/index.js` 并同步到 local-wt；3155 重启后 `/api/rbac/policies`、`/api/rbac/authorize` 等全部实测 200。
